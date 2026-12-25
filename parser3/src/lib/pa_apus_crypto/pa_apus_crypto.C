/** @file
	Parser: P3C envelope and AES/HKDF core.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "pa_apus_crypto.h"
#include "pa_apus_crypto_openssl.h"

#include <array>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string_view>

namespace pa_apus_crypto {

constexpr std::array<unsigned char, 3> MAGIC = { 'P', '3', 'C' };
constexpr char BINARY_CHARSET_MESSAGE[] =
	"binary payload must not carry a charset";
constexpr char INVALID_CHARSET_MESSAGE[] = "invalid P3C charset name";

[[noreturn]] static void fail(Error::Code code, const char *format, ...) {
	char buffer[256];
	va_list args;
	va_start(args, format);
	vsnprintf(buffer, sizeof(buffer), format, args);
	va_end(args);
	throw Error(code, buffer);
}

/** PKCS#7 pad to CBC_IV_BYTES. */
static std::string pkcs7_pad(const unsigned char *data, std::size_t size) {
	std::size_t pad = CBC_IV_BYTES - (size % CBC_IV_BYTES);
	std::string padded;
	if(size)
		padded.append((const char *)data, size);
	padded.append(pad, (char)pad);
	return padded;
}

/** Strip PKCS#7 padding in place; false means the padding is invalid. */
static bool pkcs7_unpad(std::string &data) {
	if(data.empty() || data.size() % CBC_IV_BYTES != 0)
		return false;
	std::size_t pad = (unsigned char)data[data.size() - 1];
	if(pad < 1 || pad > CBC_IV_BYTES || pad > data.size())
		return false;
	for(std::size_t i = 0; i < pad; i++) {
		if((unsigned char)data[data.size() - 1 - i] != pad)
			return false;
	}
	data.resize(data.size() - pad);
	return true;
}

/** Validate a raw AES key length (16, 24 or 32 bytes). */
static void check_raw_key_len(std::size_t key_len) {
	if(key_len != AES_BITS_128 / BITS_PER_BYTE
		&& key_len != AES_BITS_192 / BITS_PER_BYTE
		&& key_len != AES_BITS_256 / BITS_PER_BYTE)
		fail(Error::Code::BAD_KEY_LEN,
			"key must be 16, 24 or 32 bytes, got %u", (unsigned)key_len);
}

static void append_be16(std::string &out, unsigned value) {
	out.push_back((char)((value >> 8) & 0xff));
	out.push_back((char)(value & 0xff));
}

static unsigned read_be16(const std::string &data, std::size_t offset) {
	return ((unsigned)(unsigned char)data[offset] << 8)
		| (unsigned)(unsigned char)data[offset + 1];
}

static unsigned char take_byte(std::string_view data, std::size_t &pos) {
	if(pos >= data.size())
		fail(Error::Code::TRUNCATED, "truncated P3C envelope: need 1 more byte");
	return static_cast<unsigned char>(data[pos++]);
}

static std::string take_bytes(std::string_view data, std::size_t &pos,
		std::size_t count) {
	if(count > data.size() - pos) {
		std::size_t missing = count - (data.size() - pos);
		fail(Error::Code::TRUNCATED, "truncated P3C envelope: need %u more byte%s",
			(unsigned)missing, missing == 1 ? "" : "s");
	}
	std::string result(data.data() + pos, count);
	pos += count;
	return result;
}

static bool valid_charset_name(const std::string &name) {
	if(name.empty() || name.size() > MAX_CHARSET_NAME_BYTES)
		return false;
	for(char ch : name) {
		unsigned char c = static_cast<unsigned char>(ch);
		if(!((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-'))
			return false;
	}
	return true;
}

static bool is_dtype(Dtype dtype) noexcept {
	return dtype == Dtype::String || dtype == Dtype::Text
		|| dtype == Dtype::Binary;
}

std::string key_info(AlgoId algo, int bits, const char *purpose) {
	char buffer[64];
	if(algo == AlgoId::AesGcm)
		snprintf(buffer, sizeof(buffer), "P3C-AES-GCM-%d-v1", bits);
	else if(algo == AlgoId::KuznyechikMgm)
		snprintf(buffer, sizeof(buffer), "P3C-GOST-KUZNYECHIK-MGM-256-v1");
	else
		snprintf(buffer, sizeof(buffer), "P3C-AES-CBC-%s-%d-v1",
			purpose ? purpose : "", bits);
	return std::string(buffer);
}

static std::string derive_key(const unsigned char *secret,
		std::size_t secret_len, const unsigned char *iv, std::size_t iv_len,
		AlgoId algo, int bits, const char *purpose) {
	std::string info = key_info(algo, bits, purpose);
	return hkdf_sha256(secret, secret_len, iv, iv_len,
		(const unsigned char *)info.data(), info.size(),
		static_cast<std::size_t>(bits) / BITS_PER_BYTE);
}

std::string hkdf_sha256(const unsigned char *secret, std::size_t secret_len,
		const unsigned char *salt, std::size_t salt_len,
		const unsigned char *info, std::size_t info_len, std::size_t output_len) {
	if((!secret && secret_len) || (!salt && salt_len) || (!info && info_len))
		fail(Error::Code::BAD_INPUT, "null buffer with non-zero length");
	if(output_len > 255 * SHA256_BYTES)
		fail(Error::Code::BAD_INPUT, "HKDF output is too long");
	if(output_len == 0)
		return std::string();

	return openssl::hkdf_sha256(secret, secret_len, salt, salt_len,
		info, info_len, output_len);
}

namespace {

struct Digest_spec {
	Digest_algorithm id;
	const char *name;
	bool gost;
};

constexpr Digest_spec DIGEST_SPECS[] = {
	{ Digest_algorithm::Md5, "MD5", false },
	{ Digest_algorithm::Sha1, "SHA1", false },
	{ Digest_algorithm::Sha256, "SHA256", false },
	{ Digest_algorithm::Sha512, "SHA512", false },
	{ Digest_algorithm::Streebog256, "md_gost12_256", true },
	{ Digest_algorithm::Streebog512, "md_gost12_512", true }
};

const Digest_spec *find_digest_spec(Digest_algorithm algorithm) noexcept {
	for(const Digest_spec &spec : DIGEST_SPECS)
		if(spec.id == algorithm)
			return &spec;
	return nullptr;
}

const Digest_spec &require_digest_spec(Digest_algorithm algorithm,
		const unsigned char *data, std::size_t data_len,
		const unsigned char *key, std::size_t key_len, bool hmac) {
	const Digest_spec *spec = find_digest_spec(algorithm);
	if(!spec)
		fail(Error::Code::BAD_INPUT,
			hmac ? "unknown HMAC algorithm" : "unknown digest algorithm");
	if(data_len && !data)
		fail(Error::Code::BAD_INPUT, "null data with non-zero length");
	if(hmac && key_len && !key)
		fail(Error::Code::BAD_INPUT, "null key with non-zero length");
	if(spec->gost && !gost_available())
		throw Error(Error::Code::PROVIDER_UNAVAILABLE,
			GOST_PROVIDER_UNAVAILABLE_MESSAGE);
	return *spec;
}

} // namespace

std::string digest(Digest_algorithm algorithm,
		const unsigned char *data, std::size_t data_len) {
	const Digest_spec &spec = require_digest_spec(algorithm,
		data, data_len, nullptr, 0, false);
	return openssl::digest(spec.name, data, data_len);
}

std::string hmac(Digest_algorithm algorithm,
		const unsigned char *key, std::size_t key_len,
		const unsigned char *data, std::size_t data_len) {
	const Digest_spec &spec = require_digest_spec(algorithm,
		data, data_len, key, key_len, true);
	return openssl::hmac(spec.name, key, key_len, data, data_len);
}

std::string base64url_encode(const unsigned char *data, std::size_t size) {
	if(!data && size)
		fail(Error::Code::BAD_INPUT, "null buffer with non-zero length");
	static const char alphabet[] =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	std::string result;
	result.reserve((size * 4 + 2) / 3);
	std::size_t i = 0;
	while(i + 3 <= size) {
		unsigned value = ((unsigned)data[i] << 16) |
			((unsigned)data[i + 1] << 8) | data[i + 2];
		result += alphabet[(value >> 18) & 0x3f];
		result += alphabet[(value >> 12) & 0x3f];
		result += alphabet[(value >> 6) & 0x3f];
		result += alphabet[value & 0x3f];
		i += 3;
	}
	if(i + 1 == size) {
		result += alphabet[data[i] >> 2];
		result += alphabet[(data[i] & 0x03) << 4];
	} else if(i + 2 == size) {
		result += alphabet[data[i] >> 2];
		result += alphabet[((data[i] & 0x03) << 4) | (data[i + 1] >> 4)];
		result += alphabet[(data[i + 1] & 0x0f) << 2];
	}
	return result;
}

constexpr std::size_t RANDOM_STREAM_BYTES = 64;
constexpr unsigned BYTE_VALUES = 256;

/** Buffered view of a random byte source: one callback call per 64 bytes. */
class RandomStream {
public:
	RandomStream(RandomBytes afill, void *acontext) noexcept
		: fill(afill), context(acontext) {}
	~RandomStream() { wipe_bytes(buffer.data(), buffer.size()); }

	unsigned char next() {
		if(pos == RANDOM_STREAM_BYTES) {
			fill(buffer.data(), RANDOM_STREAM_BYTES, context);
			pos = 0;
		}
		return buffer[pos++];
	}

private:
	RandomBytes fill;
	void *context;
	std::array<unsigned char, RANDOM_STREAM_BYTES> buffer{};
	std::size_t pos = RANDOM_STREAM_BYTES;
};

/** Uniform index in [0, bound) from the CSPRNG; bound must be 1..256. */
static unsigned random_index_below(unsigned bound, RandomStream &random) {
	if(bound == 0 || bound > BYTE_VALUES)
		fail(Error::Code::BAD_INPUT, "random range must be 1..256");

	unsigned limit = BYTE_VALUES - BYTE_VALUES % bound;
	unsigned char byte;
	do
		byte = random.next();
	while(byte >= limit);

	return (unsigned)byte % bound;
}

std::string genpassword(std::size_t length, RandomBytes fill, void *context) {
	constexpr char alphabet[] =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
		"!@#$%^*()-_=+[]{}:;,.?";
	constexpr std::size_t LETTER_CLASS_LEN = 26;
	constexpr std::size_t DIGIT_CLASS_LEN = 10;
	constexpr std::size_t UPPER = 0;
	constexpr std::size_t LOWER = UPPER + LETTER_CLASS_LEN;
	constexpr std::size_t LETTERS = LOWER + LETTER_CLASS_LEN;
	constexpr std::size_t DIGIT = LETTERS;
	constexpr std::size_t SYMBOL = DIGIT + DIGIT_CLASS_LEN;
	constexpr std::size_t ALPHABET_LEN = sizeof(alphabet) - 1;
	constexpr std::size_t SYMBOL_CLASS_LEN = ALPHABET_LEN - SYMBOL;

	if(!is_password_length(length))
		fail(Error::Code::BAD_INPUT, "password length must be 8..256");
	if(!fill)
		fail(Error::Code::BAD_INPUT, "null random source");

	RandomStream random(fill, context);
	std::string result(length, ' ');
	ScopedWipe result_guard(result);

	// The first character is always a letter, so the password does not look
	// like a command-line option. Letters start the alphabet: A-Z, a-z.
	result[0] = alphabet[random_index_below((unsigned)LETTERS, random)];

	// Guarantee one upper, one lower, one digit and one symbol; the remaining
	// positions are uniform. Position 0 is never shuffled.
	std::size_t pos = 1;
	result[pos++] = alphabet[UPPER + random_index_below((unsigned)LETTER_CLASS_LEN, random)];
	result[pos++] = alphabet[LOWER + random_index_below((unsigned)LETTER_CLASS_LEN, random)];
	result[pos++] = alphabet[DIGIT + random_index_below((unsigned)DIGIT_CLASS_LEN, random)];
	result[pos++] = alphabet[SYMBOL + random_index_below((unsigned)SYMBOL_CLASS_LEN, random)];

	while(pos < length)
		result[pos++] = alphabet[random_index_below((unsigned)ALPHABET_LEN, random)];

	for(std::size_t i = length - 1; i > 1; i--) {
		std::size_t j = 1 + random_index_below((unsigned)i, random);
		char tmp = result[i];
		result[i] = result[j];
		result[j] = tmp;
	}

	result_guard.dismiss();
	return result;
}

static std::string build_header(const Input &input, const Algo_spec &spec) {
	if(!algo_allows_bits(spec, input.bits))
		fail(Error::Code::BAD_KEYBITS,
			"invalid P3C key size %d; expected %s", input.bits,
			spec.keybits_expected);
	if(!is_dtype(input.dtype))
		fail(Error::Code::BAD_DTYPE, "unknown P3C data type %d",
			static_cast<int>(input.dtype));

	const char *charset = input.charset ? input.charset : "";
	std::size_t charset_len = strlen(charset);
	if(charset_len == 5 && strcmp(charset, "UTF-8") == 0)
		charset_len = 0;
	if(input.dtype == Dtype::Binary && charset_len != 0)
		fail(Error::Code::BAD_CHARSET, BINARY_CHARSET_MESSAGE);
	if(charset_len != 0 && !valid_charset_name(std::string(charset, charset_len)))
		fail(Error::Code::BAD_CHARSET, INVALID_CHARSET_MESSAGE);

	if(!input.iv || input.iv_len != spec.iv_bytes)
		fail(Error::Code::BAD_IV,
			"invalid P3C IV length %u; expected %s",
			(unsigned)input.iv_len, spec.iv_expected);
	if(spec.id == AlgoId::KuznyechikMgm
			&& (static_cast<unsigned char>(input.iv[0]) & 0x80) != 0)
		fail(Error::Code::BAD_IV,
			"invalid P3C IV: MGM ICN high bit must be zero");

	std::string header;
	header.append((const char *)MAGIC.data(), MAGIC.size());
	header.push_back(static_cast<char>(P3C_VERSION));
	header.push_back(static_cast<char>(spec.id));
	header.push_back(static_cast<char>(KdfId::HkdfSha256));
	append_be16(header, static_cast<unsigned>(input.bits));
	header.push_back(static_cast<char>(input.dtype));
	header.push_back((char)charset_len);
	header.append(charset, charset_len);
	header.push_back((char)input.iv_len);
	header.append((const char *)input.iv, input.iv_len);
	header.push_back((char)spec.tag_bytes);
	return header;
}

std::string seal(const Input &input,
		const unsigned char *plaintext, std::size_t plaintext_len,
		const unsigned char *secret, std::size_t secret_len) {
	if(!secret || secret_len == 0)
		fail(Error::Code::EMPTY_SECRET, "secret must not be empty");
	if(!plaintext && plaintext_len)
		fail(Error::Code::BAD_INPUT, "null plaintext with non-zero length");

	const Algo_spec *spec = find_algo_spec(input.algo);
	if(!spec)
		fail(Error::Code::BAD_ALGO, "unknown P3C algorithm %d",
			static_cast<int>(input.algo));
	std::string header = build_header(input, *spec);
	const char *info = spec->id == AlgoId::AesGcm ? "GCM"
		: spec->id == AlgoId::AesCbcHmacSha256 ? "ENC" : nullptr;
	std::string enc_key = derive_key(secret, secret_len,
		input.iv, input.iv_len, input.algo, input.bits, info);
	ScopedWipe enc_key_guard(enc_key);

	std::string body;
	std::string tag;
	if(spec->integrity == Integrity::Aead) {
		body.resize(plaintext_len);
		unsigned char dummy = 0;
		std::array<unsigned char, MGM_TAG_BYTES> tag_bytes{};
		if(spec->id == AlgoId::AesGcm)
			openssl::gcm_encrypt((const unsigned char *)enc_key.data(),
				enc_key.size(),
				plaintext ? plaintext : (const unsigned char *)"", plaintext_len,
				(const unsigned char *)header.data(), header.size(),
				input.iv, input.iv_len,
				body.empty() ? &dummy : (unsigned char *)body.data(),
				tag_bytes.data(), tag_bytes.size());
		else
			openssl::mgm_encrypt((const unsigned char *)enc_key.data(),
				enc_key.size(),
				plaintext ? plaintext : (const unsigned char *)"", plaintext_len,
				(const unsigned char *)header.data(), header.size(),
				input.iv, input.iv_len,
				body.empty() ? &dummy : (unsigned char *)body.data(),
				tag_bytes.data(), tag_bytes.size());
		tag.assign((const char *)tag_bytes.data(), spec->tag_bytes);
	} else {
		std::string padded = pkcs7_pad(plaintext, plaintext_len);
		ScopedWipe padded_guard(padded);

		body.resize(padded.size());
		openssl::cbc_encrypt((const unsigned char *)enc_key.data(), enc_key.size(),
			input.iv, (const unsigned char *)padded.data(),
			(unsigned char *)&body[0], padded.size());

		std::string mac_key = derive_key(secret, secret_len,
			input.iv, input.iv_len, input.algo, input.bits, "MAC");
		ScopedWipe mac_key_guard(mac_key);
		tag = openssl::hmac_sha256((const unsigned char *)mac_key.data(),
			mac_key.size(), header, body);
	}

	std::string envelope;
	envelope.reserve(header.size() + tag.size() + body.size());
	envelope.append(header);
	envelope.append(tag);
	envelope.append(body);
	return envelope;
}

namespace {

struct Header_prefix {
	unsigned version = 0;
	AlgoId algo_id = AlgoId::AesGcm;
	KdfId kdf_id = KdfId::HkdfSha256;
	std::size_t pos = 0;
};

Header_prefix read_header_prefix(std::string_view envelope) {
	Header_prefix prefix;
	std::string magic = take_bytes(envelope, prefix.pos, MAGIC.size());
	if(memcmp(magic.data(), MAGIC.data(), MAGIC.size()) != 0)
		fail(Error::Code::BAD_MAGIC, "bad P3C magic");
	prefix.version = take_byte(envelope, prefix.pos);
	if(prefix.version != P3C_VERSION)
		fail(Error::Code::BAD_VERSION, "unsupported P3C version %u; expected %u",
			prefix.version, (unsigned)P3C_VERSION);
	prefix.algo_id = static_cast<AlgoId>(take_byte(envelope, prefix.pos));
	prefix.kdf_id = static_cast<KdfId>(take_byte(envelope, prefix.pos));
	return prefix;
}

Header parse_header_after_prefix(std::string_view envelope,
		const Header_prefix &prefix) {
	Header parsed;
	std::size_t pos = prefix.pos;
	parsed.version = prefix.version;
	parsed.algo_id = prefix.algo_id;
	parsed.kdf_id = prefix.kdf_id;
	const Algo_spec *spec = find_algo_spec(parsed.algo_id);
	std::string keybits = take_bytes(envelope, pos, 2);
	parsed.bits = static_cast<int>(read_be16(keybits, 0));
	if(spec && !algo_allows_bits(*spec, parsed.bits))
		fail(Error::Code::BAD_KEYBITS,
			"invalid P3C key size %d; expected %s", parsed.bits,
			spec->keybits_expected);
	unsigned char dtype_byte = take_byte(envelope, pos);
	parsed.dtype = static_cast<Dtype>(dtype_byte);
	if(!is_dtype(parsed.dtype))
		fail(Error::Code::BAD_DTYPE, "unknown P3C data type %u",
			(unsigned)dtype_byte);
	unsigned char charset_len = take_byte(envelope, pos);
	if(charset_len > MAX_CHARSET_NAME_BYTES)
		fail(Error::Code::BAD_CHARSET, "P3C charset name is too long");
	parsed.charset = take_bytes(envelope, pos, charset_len);
	if(parsed.dtype == Dtype::Binary && !parsed.charset.empty())
		fail(Error::Code::BAD_CHARSET, BINARY_CHARSET_MESSAGE);
	if(!parsed.charset.empty() && !valid_charset_name(parsed.charset))
		fail(Error::Code::BAD_CHARSET, INVALID_CHARSET_MESSAGE);
	if(parsed.charset == "UTF-8")
		fail(Error::Code::BAD_CHARSET, "non-canonical UTF-8 charset name");
	unsigned iv_len = take_byte(envelope, pos);
	if(spec && iv_len != spec->iv_bytes)
		fail(Error::Code::BAD_IV,
			"invalid P3C IV length %u; expected %s", iv_len,
			spec->iv_expected);
	parsed.iv = take_bytes(envelope, pos, iv_len);
	if(spec && spec->id == AlgoId::KuznyechikMgm && !parsed.iv.empty()
			&& (static_cast<unsigned char>(parsed.iv[0]) & 0x80) != 0)
		fail(Error::Code::BAD_IV,
			"invalid P3C IV: MGM ICN high bit must be zero");
	unsigned tag_len = take_byte(envelope, pos);
	if(spec && tag_len != spec->tag_bytes)
		fail(Error::Code::BAD_TAG,
			"invalid P3C tag length %u; expected %s", tag_len,
			spec->tag_expected);
	parsed.header_len = pos;
	parsed.tag = take_bytes(envelope, pos, tag_len);
	parsed.body_len = envelope.size() - pos;
	return parsed;
}

} // namespace

Header parse_header(std::string_view envelope) {
	Header_prefix prefix = read_header_prefix(envelope);
	return parse_header_after_prefix(envelope, prefix);
}

void open_into(const std::string &envelope,
		const unsigned char *secret, std::size_t secret_len, Opened &result,
		Algo_filter filter) {
	if(!secret || secret_len == 0)
		fail(Error::Code::EMPTY_SECRET, "secret must not be empty");

	std::string_view envelope_view(envelope);
	Header_prefix prefix = read_header_prefix(envelope_view);
	const Algo_spec *spec = find_algo_spec(prefix.algo_id);
	bool filter_ok = filter == Algo_filter::Any
		|| (filter == Algo_filter::Aes && is_aes_algo(prefix.algo_id))
		|| (filter == Algo_filter::Gost
			&& prefix.algo_id == AlgoId::KuznyechikMgm);
	if(!spec || !filter_ok)
		fail(Error::Code::BAD_ALGO, "unknown P3C algorithm %u",
			static_cast<unsigned>(prefix.algo_id));
	if(prefix.kdf_id != KdfId::HkdfSha256)
		fail(Error::Code::BAD_KDF, "unknown P3C KDF %u",
			static_cast<unsigned>(prefix.kdf_id));
	Header header = parse_header_after_prefix(envelope_view, prefix);
	AlgoId algo = header.algo_id;
	int bits = header.bits;
	std::string_view header_bytes =
		envelope_view.substr(0, header.header_len);
	const std::size_t body_offset =
		header.header_len + header.tag.size();
	std::string_view body =
		envelope_view.substr(body_offset, header.body_len);
	const unsigned char *iv_bytes =
		reinterpret_cast<const unsigned char *>(header.iv.data());
	const char *info = spec->id == AlgoId::AesGcm ? "GCM"
		: spec->id == AlgoId::AesCbcHmacSha256 ? "ENC" : nullptr;
	std::string enc_key = derive_key(secret, secret_len,
		iv_bytes, header.iv.size(), algo, bits, info);
	ScopedWipe enc_key_guard(enc_key);

	std::string plaintext;
	ScopedWipe plaintext_guard(plaintext);
	if(spec->integrity == Integrity::Aead) {
		plaintext.resize(body.size());
		unsigned char dummy = 0;
		const unsigned char *body_bytes =
			body.empty() ? &dummy : (const unsigned char *)body.data();
		unsigned char *plaintext_bytes =
			plaintext.empty() ? &dummy : (unsigned char *)plaintext.data();
		bool ok = false;
		if(spec->id == AlgoId::AesGcm)
			ok = openssl::gcm_decrypt(
				(const unsigned char *)enc_key.data(), enc_key.size(),
				body_bytes, body.size(),
				(const unsigned char *)header_bytes.data(), header_bytes.size(),
				iv_bytes, header.iv.size(),
				(const unsigned char *)header.tag.data(), header.tag.size(),
				plaintext_bytes);
		else
			ok = openssl::mgm_decrypt(
				(const unsigned char *)enc_key.data(), enc_key.size(),
				body_bytes, body.size(),
				(const unsigned char *)header_bytes.data(), header_bytes.size(),
				iv_bytes, header.iv.size(),
				(const unsigned char *)header.tag.data(), header.tag.size(),
				plaintext_bytes);
		if(!ok)
			fail(Error::Code::AUTH_FAILED, AUTH_FAILED_MESSAGE);
	} else {
		std::string mac_key = derive_key(secret, secret_len,
			iv_bytes, header.iv.size(), algo, bits, "MAC");
		ScopedWipe mac_key_guard(mac_key);
		std::string mac = openssl::hmac_sha256(
			(const unsigned char *)mac_key.data(), mac_key.size(),
			header_bytes, body);
		if(header.tag.size() != mac.size()
				|| !openssl::constant_time_equal(header.tag.data(), mac.data(),
					mac.size()))
			fail(Error::Code::AUTH_FAILED, AUTH_FAILED_MESSAGE);

		if(body.empty() || body.size() % CBC_IV_BYTES != 0)
			fail(Error::Code::AUTH_FAILED, AUTH_FAILED_MESSAGE);
		plaintext.resize(body.size());
		openssl::cbc_decrypt((const unsigned char *)enc_key.data(), enc_key.size(),
			iv_bytes, (const unsigned char *)body.data(),
			(unsigned char *)plaintext.data(), body.size());

		if(!pkcs7_unpad(plaintext))
			fail(Error::Code::AUTH_FAILED, AUTH_FAILED_MESSAGE);
	}

	result.dtype = header.dtype;
	result.charset = header.charset;
	result.plaintext.swap(plaintext);
}

Opened open(const std::string &envelope,
		const unsigned char *secret, std::size_t secret_len) {
	Opened result;
	open_into(envelope, secret, secret_len, result);
	return result;
}

std::string cbc_no_iv_encrypt(const unsigned char *key, std::size_t key_len,
		const unsigned char *plaintext, std::size_t plaintext_len) {
	check_raw_key_len(key_len);
	if(!key || (!plaintext && plaintext_len))
		fail(Error::Code::BAD_INPUT, "null buffer with non-zero length");

	std::string padded = pkcs7_pad(plaintext, plaintext_len);
	ScopedWipe padded_guard(padded);
	std::string ciphertext(padded.size(), '\0');
	std::array<unsigned char, CBC_IV_BYTES> iv{};

	openssl::cbc_encrypt(key, key_len, iv.data(),
		(const unsigned char *)padded.data(),
		(unsigned char *)&ciphertext[0], padded.size());

	return ciphertext;
}

static void cbc_no_iv_decrypt_into(const unsigned char *key, std::size_t key_len,
		const unsigned char *ciphertext, std::size_t ciphertext_len,
		std::string &result) {
	check_raw_key_len(key_len);
	if(ciphertext_len == 0 || ciphertext_len % CBC_IV_BYTES != 0)
		fail(Error::Code::BAD_INPUT,
			"ciphertext length must be a non-zero multiple of %u, got %u",
			(unsigned)CBC_IV_BYTES, (unsigned)ciphertext_len);
	if(!key || !ciphertext)
		fail(Error::Code::BAD_INPUT, "null buffer with non-zero length");

	std::string plaintext(ciphertext_len, '\0');
	ScopedWipe plaintext_guard(plaintext);
	std::array<unsigned char, CBC_IV_BYTES> iv{};

	openssl::cbc_decrypt(key, key_len, iv.data(), ciphertext,
		(unsigned char *)&plaintext[0], plaintext.size());

	if(!pkcs7_unpad(plaintext))
		fail(Error::Code::BAD_PADDING, "bad padding");
	result.swap(plaintext);
}

std::string cbc_no_iv_decrypt(const unsigned char *key, std::size_t key_len,
		const unsigned char *ciphertext, std::size_t ciphertext_len) {
	std::string plaintext;
	cbc_no_iv_decrypt_into(key, key_len, ciphertext, ciphertext_len, plaintext);
	return plaintext;
}

} // namespace pa_apus_crypto
