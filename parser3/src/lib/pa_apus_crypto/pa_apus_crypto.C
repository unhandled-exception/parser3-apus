/** @file
	Parser: P3C envelope and AES/HKDF core.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "pa_apus_crypto.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

extern "C" {
#include "aes.h"
#include "hmac.h"
#include "modes.h"
#include "sha2.h"
}

namespace pa_apus_crypto {

static const unsigned char MAGIC[3] = { 'P', '3', 'C' };
static const unsigned char VERSION = 1;
static const unsigned char KDF_HKDF_SHA256 = 1;
static const size_t GCM_TAG_LEN = 16;
static const size_t CBC_TAG_LEN = 32;
static const size_t MAX_CHARSET_LEN = 63;
static const size_t SHA256_LEN = 32;
const char AUTH_FAILED_MESSAGE[] =
	"P3C authentication failed: wrong secret or tampered envelope";
static const char BINARY_CHARSET_MESSAGE[] =
	"binary payload must not carry a charset";
static const char INVALID_CHARSET_MESSAGE[] = "invalid P3C charset name";

static void fail(Error::Code code, const char *format, ...) {
	char buffer[256];
	va_list args;
	va_start(args, format);
	vsnprintf(buffer, sizeof(buffer), format, args);
	va_end(args);
	throw Error(code, buffer);
}

/** PKCS#7 pad to CBC_IV_LEN. */
static std::string pkcs7_pad(const unsigned char *data, size_t size) {
	size_t pad = CBC_IV_LEN - (size % CBC_IV_LEN);
	std::string padded;
	if(size)
		padded.append((const char *)data, size);
	padded.append(pad, (char)pad);
	return padded;
}

/** Strip PKCS#7 padding in place; false means the padding is invalid. */
static bool pkcs7_unpad(std::string &data) {
	if(data.empty() || data.size() % CBC_IV_LEN != 0)
		return false;
	size_t pad = (unsigned char)data[data.size() - 1];
	if(pad < 1 || pad > CBC_IV_LEN || pad > data.size())
		return false;
	for(size_t i = 0; i < pad; i++) {
		if((unsigned char)data[data.size() - 1 - i] != pad)
			return false;
	}
	data.resize(data.size() - pad);
	return true;
}

/** Validate a raw AES key length (16, 24 or 32 bytes). */
static void check_raw_key_len(size_t key_len) {
	if(key_len != AES_BITS_128 / BITS_PER_BYTE
		&& key_len != AES_BITS_192 / BITS_PER_BYTE
		&& key_len != AES_BITS_256 / BITS_PER_BYTE)
		fail(Error::BAD_KEY_LEN,
			"key must be 16, 24 or 32 bytes, got %u", (unsigned)key_len);
}

static void append_be16(std::string &out, unsigned value) {
	out.push_back((char)((value >> 8) & 0xff));
	out.push_back((char)(value & 0xff));
}

static unsigned read_be16(const std::string &data, size_t offset) {
	return ((unsigned)(unsigned char)data[offset] << 8)
		| (unsigned)(unsigned char)data[offset + 1];
}

static unsigned char take_byte(const std::string &data, size_t &pos) {
	if(pos >= data.size())
		fail(Error::TRUNCATED, "truncated P3C envelope: need 1 more byte");
	return (unsigned char)data[pos++];
}

static std::string take_bytes(const std::string &data, size_t &pos, size_t count) {
	if(count > data.size() - pos) {
		size_t missing = count - (data.size() - pos);
		fail(Error::TRUNCATED, "truncated P3C envelope: need %u more byte%s",
			(unsigned)missing, missing == 1 ? "" : "s");
	}
	std::string result(data, pos, count);
	pos += count;
	return result;
}

static bool valid_charset_name(const std::string &name) {
	if(name.empty() || name.size() > MAX_CHARSET_LEN)
		return false;
	for(size_t i = 0; i < name.size(); i++) {
		unsigned char c = (unsigned char)name[i];
		if(!((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-'))
			return false;
	}
	return true;
}

static bool equal_constant_time(const unsigned char *a, const unsigned char *b, size_t size) {
	unsigned char diff = 0;
	for(size_t i = 0; i < size; i++)
		diff |= (unsigned char)(a[i] ^ b[i]);
	return diff == 0;
}

static std::string hmac_sha256(const unsigned char *key, size_t key_len,
		const unsigned char *data, size_t data_len) {
	unsigned char out[SHA256_LEN];
	ScopedWipeBytes out_guard(out, sizeof(out));
	cf_hmac(key, key_len, data, data_len, out, &cf_sha256);
	return std::string((const char *)out, SHA256_LEN);
}

std::string key_info(int algo, int bits, const char *purpose) {
	char buffer[64];
	if(algo == ALGO_GCM)
		snprintf(buffer, sizeof(buffer), "P3C-AES-GCM-%d-v1", bits);
	else
		snprintf(buffer, sizeof(buffer), "P3C-AES-CBC-%s-%d-v1",
			purpose ? purpose : "", bits);
	return std::string(buffer);
}

std::string hkdf_sha256(const unsigned char *secret, size_t secret_len,
		const unsigned char *salt, size_t salt_len,
		const unsigned char *info, size_t info_len, size_t output_len) {
	if((!secret && secret_len) || (!salt && salt_len) || (!info && info_len))
		fail(Error::BAD_INPUT, "null buffer with non-zero length");
	if(output_len > 255 * SHA256_LEN)
		fail(Error::BAD_KEYBITS, "HKDF output is too long");
	if(output_len == 0)
		return std::string();

	unsigned char zero_salt[SHA256_LEN];
	if(!salt || salt_len == 0) {
		memset(zero_salt, 0, sizeof(zero_salt));
		salt = zero_salt;
		salt_len = sizeof(zero_salt);
	}

	std::string prk = hmac_sha256(salt, salt_len,
		secret ? secret : (const unsigned char *)"", secret_len);
	ScopedWipe prk_guard(prk);
	std::string result;
	std::string previous;
	ScopedWipe previous_guard(previous);
	for(unsigned counter = 1; result.size() < output_len; counter++) {
		unsigned char out[SHA256_LEN];
		ScopedWipeBytes out_guard(out, sizeof(out));
		cf_hmac_ctx context;
		cf_hmac_init(&context, &cf_sha256,
			(const uint8_t *)prk.data(), prk.size());
		if(!previous.empty())
			cf_hmac_update(&context, previous.data(), previous.size());
		cf_hmac_update(&context, info ? info : (const unsigned char *)"", info_len);
		unsigned char counter_byte = (unsigned char)counter;
		cf_hmac_update(&context, &counter_byte, 1);
		cf_hmac_finish(&context, out);
		std::string next((const char *)out, SHA256_LEN);
		wipe(previous);
		previous.swap(next);
		size_t take = output_len - result.size();
		if(take > SHA256_LEN)
			take = SHA256_LEN;
		result.append((const char *)out, take);
	}
	return result;
}

std::string base64url_encode(const unsigned char *data, size_t size) {
	if(!data && size)
		fail(Error::BAD_INPUT, "null buffer with non-zero length");
	static const char alphabet[] =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	std::string result;
	result.reserve((size * 4 + 2) / 3);
	size_t i = 0;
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

static const size_t RANDOM_STREAM_SIZE = 64;
static const unsigned BYTE_VALUES = 256;

/** Buffered view of a random byte source: one callback call per 64 bytes. */
class RandomStream {
public:
	// cppcheck-suppress uninitMemberVar -- buffer is filled before the first read
	RandomStream(RandomBytes afill, void *acontext)
		: fill(afill), context(acontext), pos(RANDOM_STREAM_SIZE) {}
	~RandomStream() { wipe_bytes(buffer, sizeof(buffer)); }

	unsigned char next() {
		if(pos == RANDOM_STREAM_SIZE) {
			fill(buffer, RANDOM_STREAM_SIZE, context);
			pos = 0;
		}
		return buffer[pos++];
	}

private:
	RandomBytes fill;
	void *context;
	unsigned char buffer[RANDOM_STREAM_SIZE];
	size_t pos;
};

/** Uniform index in [0, bound) from the CSPRNG; bound must be 1..256. */
static unsigned random_index_below(unsigned bound, RandomStream &random) {
	if(bound == 0 || bound > BYTE_VALUES)
		fail(Error::BAD_INPUT, "random range must be 1..256");

	unsigned limit = BYTE_VALUES - BYTE_VALUES % bound;
	unsigned char byte;
	do
		byte = random.next();
	while(byte >= limit);

	return (unsigned)byte % bound;
}

std::string genpassword(size_t length, RandomBytes random_bytes, void *context) {
	static const char alphabet[] =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
		"!@#$%^*()-_=+[]{}:;,.?";
	static const size_t LETTER_CLASS_LEN = 26;
	static const size_t DIGIT_CLASS_LEN = 10;
	static const size_t UPPER = 0;
	static const size_t LOWER = UPPER + LETTER_CLASS_LEN;
	static const size_t LETTERS = LOWER + LETTER_CLASS_LEN;
	static const size_t DIGIT = LETTERS;
	static const size_t SYMBOL = DIGIT + DIGIT_CLASS_LEN;
	static const size_t ALPHABET_LEN = sizeof(alphabet) - 1;
	static const size_t SYMBOL_CLASS_LEN = ALPHABET_LEN - SYMBOL;

	if(length < GENPASSWORD_MIN_LENGTH || length > GENPASSWORD_MAX_LENGTH)
		fail(Error::BAD_INPUT, "password length must be 8..256");
	if(!random_bytes)
		fail(Error::BAD_INPUT, "null random source");

	RandomStream random(random_bytes, context);
	std::string result(length, ' ');

	// The first character is always a letter, so the password does not look
	// like a command-line option. Letters start the alphabet: A-Z, a-z.
	result[0] = alphabet[random_index_below((unsigned)LETTERS, random)];

	// Guarantee one upper, one lower, one digit and one symbol; the remaining
	// positions are uniform. Position 0 is never shuffled.
	size_t pos = 1;
	result[pos++] = alphabet[UPPER + random_index_below((unsigned)LETTER_CLASS_LEN, random)];
	result[pos++] = alphabet[LOWER + random_index_below((unsigned)LETTER_CLASS_LEN, random)];
	result[pos++] = alphabet[DIGIT + random_index_below((unsigned)DIGIT_CLASS_LEN, random)];
	result[pos++] = alphabet[SYMBOL + random_index_below((unsigned)SYMBOL_CLASS_LEN, random)];

	while(pos < length)
		result[pos++] = alphabet[random_index_below((unsigned)ALPHABET_LEN, random)];

	for(size_t i = length - 1; i > 1; i--) {
		size_t j = 1 + random_index_below((unsigned)i, random);
		char tmp = result[i];
		result[i] = result[j];
		result[j] = tmp;
	}

	return result;
}

static std::string build_header(const Input &input, size_t tag_len) {
	if(input.algo != ALGO_GCM && input.algo != ALGO_CBC)
		fail(Error::BAD_ALGO, "unknown P3C algorithm %d", input.algo);
	if(!is_aes_bits(input.bits))
		fail(Error::BAD_KEYBITS,
			"invalid P3C key size %d; expected 128, 192 or 256", input.bits);
	if(input.dtype != DTYPE_STRING && input.dtype != DTYPE_TEXT
			&& input.dtype != DTYPE_BINARY)
		fail(Error::BAD_DTYPE, "unknown P3C data type %d", input.dtype);

	const char *charset = input.charset ? input.charset : "";
	size_t charset_len = strlen(charset);
	if(charset_len == 5 && strcmp(charset, "UTF-8") == 0)
		charset_len = 0;
	if(input.dtype == DTYPE_BINARY && charset_len != 0)
		fail(Error::BAD_CHARSET, BINARY_CHARSET_MESSAGE);
	if(charset_len != 0 && !valid_charset_name(std::string(charset, charset_len)))
		fail(Error::BAD_CHARSET, INVALID_CHARSET_MESSAGE);

	size_t iv_len = input.algo == ALGO_GCM ? GCM_IV_LEN : CBC_IV_LEN;
	if(!input.iv || input.iv_len != iv_len)
		fail(Error::BAD_IV,
			"invalid P3C IV length %u; expected %u for GCM or %u for CBC",
			(unsigned)input.iv_len, (unsigned)GCM_IV_LEN, (unsigned)CBC_IV_LEN);

	std::string header;
	header.append((const char *)MAGIC, sizeof(MAGIC));
	header.push_back((char)VERSION);
	header.push_back((char)input.algo);
	header.push_back((char)KDF_HKDF_SHA256);
	append_be16(header, (unsigned)input.bits);
	header.push_back((char)input.dtype);
	header.push_back((char)charset_len);
	header.append(charset, charset_len);
	header.push_back((char)iv_len);
	header.append((const char *)input.iv, iv_len);
	header.push_back((char)tag_len);
	return header;
}

std::string seal(const Input &input,
		const unsigned char *plaintext, size_t plaintext_len,
		const unsigned char *secret, size_t secret_len) {
	if(!secret || secret_len == 0)
		fail(Error::EMPTY_SECRET, "secret must not be empty");
	if(!plaintext && plaintext_len)
		fail(Error::BAD_INPUT, "null plaintext with non-zero length");

	bool gcm = input.algo == ALGO_GCM;
	size_t tag_len = gcm ? GCM_TAG_LEN : CBC_TAG_LEN;
	std::string header = build_header(input, tag_len);
	const char *info = gcm ? "GCM" : "ENC";
	std::string key_info_value = key_info(input.algo, input.bits, info);
	std::string enc_key = hkdf_sha256(secret, secret_len,
		input.iv, input.iv_len, (const unsigned char *)key_info_value.data(),
		key_info_value.size(), (size_t)input.bits / BITS_PER_BYTE);
	ScopedWipe enc_key_guard(enc_key);

	std::string body;
	std::string tag;
	if(gcm) {
		cf_aes_context aes;
		cf_aes_init(&aes, (const uint8_t *)enc_key.data(), enc_key.size());
		body.resize(plaintext_len);
		unsigned char dummy = 0;
		unsigned char tag_bytes[GCM_TAG_LEN];
		cf_gcm_encrypt(&cf_aes, &aes,
			plaintext ? plaintext : (const unsigned char *)"", plaintext_len,
			(const uint8_t *)header.data(), header.size(),
			input.iv, input.iv_len,
			body.empty() ? &dummy : (uint8_t *)&body[0], tag_bytes, sizeof(tag_bytes));
		tag.assign((const char *)tag_bytes, sizeof(tag_bytes));
		cf_aes_finish(&aes);
	} else {
		std::string padded = pkcs7_pad(plaintext, plaintext_len);
		ScopedWipe padded_guard(padded);

		cf_aes_context aes;
		cf_aes_init(&aes, (const uint8_t *)enc_key.data(), enc_key.size());
		body.resize(padded.size());
		cf_cbc cbc;
		cf_cbc_init(&cbc, &cf_aes, &aes, (const uint8_t *)input.iv);
		cf_cbc_encrypt(&cbc, (const uint8_t *)padded.data(),
			(uint8_t *)&body[0], padded.size() / CBC_IV_LEN);
		cf_aes_finish(&aes);

		std::string mac_info = key_info(input.algo, input.bits, "MAC");
		std::string mac_key = hkdf_sha256(secret, secret_len,
			input.iv, input.iv_len, (const unsigned char *)mac_info.data(),
			mac_info.size(), (size_t)input.bits / BITS_PER_BYTE);
		ScopedWipe mac_key_guard(mac_key);
		cf_hmac_ctx context;
		cf_hmac_init(&context, &cf_sha256,
			(const uint8_t *)mac_key.data(), mac_key.size());
		cf_hmac_update(&context, header.data(), header.size());
		cf_hmac_update(&context, body.data(), body.size());
		unsigned char tag_bytes[CBC_TAG_LEN];
		cf_hmac_finish(&context, tag_bytes);
		tag.assign((const char *)tag_bytes, sizeof(tag_bytes));
	}

	std::string envelope = header + tag + body;
	return envelope;
}

void open_into(const std::string &envelope,
		const unsigned char *secret, size_t secret_len, Opened &result) {
	if(!secret || secret_len == 0)
		fail(Error::EMPTY_SECRET, "secret must not be empty");

	size_t pos = 0;
	std::string magic = take_bytes(envelope, pos, sizeof(MAGIC));
	if(memcmp(magic.data(), MAGIC, sizeof(MAGIC)) != 0)
		fail(Error::BAD_MAGIC, "bad P3C magic");
	unsigned char version = take_byte(envelope, pos);
	if(version != VERSION)
		fail(Error::BAD_VERSION, "unsupported P3C version %u; expected %u",
			(unsigned)version, (unsigned)VERSION);
	unsigned char algo = take_byte(envelope, pos);
	if(algo != ALGO_GCM && algo != ALGO_CBC)
		fail(Error::BAD_ALGO, "unknown P3C algorithm %u", (unsigned)algo);
	unsigned char kdf = take_byte(envelope, pos);
	if(kdf != KDF_HKDF_SHA256)
		fail(Error::BAD_KDF, "unknown P3C KDF %u", (unsigned)kdf);
	std::string keybits = take_bytes(envelope, pos, 2);
	int bits = (int)read_be16(keybits, 0);
	if(!is_aes_bits(bits))
		fail(Error::BAD_KEYBITS,
			"invalid P3C key size %d; expected 128, 192 or 256", bits);
	unsigned char dtype = take_byte(envelope, pos);
	if(dtype != DTYPE_STRING && dtype != DTYPE_TEXT && dtype != DTYPE_BINARY)
		fail(Error::BAD_DTYPE, "unknown P3C data type %u", (unsigned)dtype);
	unsigned char charset_len = take_byte(envelope, pos);
	if(charset_len > MAX_CHARSET_LEN)
		fail(Error::BAD_CHARSET, "P3C charset name is too long");
	std::string charset = take_bytes(envelope, pos, charset_len);
	if(dtype == DTYPE_BINARY && !charset.empty())
		fail(Error::BAD_CHARSET, BINARY_CHARSET_MESSAGE);
	if(!charset.empty() && !valid_charset_name(charset))
		fail(Error::BAD_CHARSET, INVALID_CHARSET_MESSAGE);
	if(charset == "UTF-8")
		fail(Error::BAD_CHARSET, "non-canonical UTF-8 charset name");
	unsigned char iv_len = take_byte(envelope, pos);
	size_t expected_iv = algo == ALGO_GCM ? GCM_IV_LEN : CBC_IV_LEN;
	if(iv_len != expected_iv)
		fail(Error::BAD_IV,
			"invalid P3C IV length %u; expected %u for GCM or %u for CBC",
			(unsigned)iv_len, (unsigned)GCM_IV_LEN, (unsigned)CBC_IV_LEN);
	std::string iv = take_bytes(envelope, pos, iv_len);
	unsigned char tag_len = take_byte(envelope, pos);
	size_t expected_tag = algo == ALGO_GCM ? GCM_TAG_LEN : CBC_TAG_LEN;
	if(tag_len != expected_tag)
		fail(Error::BAD_TAG,
			"invalid P3C tag length %u; expected %u for GCM or %u for CBC",
			(unsigned)tag_len, (unsigned)GCM_TAG_LEN, (unsigned)CBC_TAG_LEN);

	std::string header(envelope, 0, pos);
	std::string tag = take_bytes(envelope, pos, tag_len);
	std::string body(envelope, pos, envelope.size() - pos);
	const unsigned char *iv_bytes = (const unsigned char *)iv.data();
	const char *info = algo == ALGO_GCM ? "GCM" : "ENC";
	std::string key_info_value = key_info(algo, bits, info);
	std::string enc_key = hkdf_sha256(secret, secret_len,
		iv_bytes, iv.size(), (const unsigned char *)key_info_value.data(),
		key_info_value.size(), (size_t)bits / BITS_PER_BYTE);
	ScopedWipe enc_key_guard(enc_key);

	std::string plaintext;
	ScopedWipe plaintext_guard(plaintext);
	if(algo == ALGO_GCM) {
		cf_aes_context aes;
		cf_aes_init(&aes, (const uint8_t *)enc_key.data(), enc_key.size());
		plaintext.resize(body.size());
		unsigned char dummy = 0;
		int result = cf_gcm_decrypt(&cf_aes, &aes,
			body.empty() ? &dummy : (const uint8_t *)body.data(), body.size(),
			(const uint8_t *)header.data(), header.size(),
			iv_bytes, iv.size(),
			(const uint8_t *)tag.data(), tag.size(),
			plaintext.empty() ? &dummy : (uint8_t *)&plaintext[0]);
		cf_aes_finish(&aes);
		if(result != 0)
			fail(Error::AUTH_FAILED, AUTH_FAILED_MESSAGE);
	} else {
		std::string mac_info = key_info(algo, bits, "MAC");
		std::string mac_key = hkdf_sha256(secret, secret_len,
			iv_bytes, iv.size(), (const unsigned char *)mac_info.data(),
			mac_info.size(), (size_t)bits / BITS_PER_BYTE);
		ScopedWipe mac_key_guard(mac_key);
		cf_hmac_ctx context;
		cf_hmac_init(&context, &cf_sha256,
			(const uint8_t *)mac_key.data(), mac_key.size());
		cf_hmac_update(&context, header.data(), header.size());
		cf_hmac_update(&context, body.data(), body.size());
		unsigned char mac[CBC_TAG_LEN];
		cf_hmac_finish(&context, mac);
		if(tag.size() != sizeof(mac)
				|| !equal_constant_time((const unsigned char *)tag.data(), mac, sizeof(mac)))
			fail(Error::AUTH_FAILED, AUTH_FAILED_MESSAGE);

		if(body.empty() || body.size() % CBC_IV_LEN != 0)
			fail(Error::AUTH_FAILED, AUTH_FAILED_MESSAGE);
		cf_aes_context aes;
		cf_aes_init(&aes, (const uint8_t *)enc_key.data(), enc_key.size());
		plaintext.resize(body.size());
		cf_cbc cbc;
		cf_cbc_init(&cbc, &cf_aes, &aes, iv_bytes);
		cf_cbc_decrypt(&cbc, (const uint8_t *)body.data(),
			(uint8_t *)&plaintext[0], body.size() / CBC_IV_LEN);
		cf_aes_finish(&aes);

		if(!pkcs7_unpad(plaintext))
			fail(Error::AUTH_FAILED, AUTH_FAILED_MESSAGE);
	}

	result.dtype = dtype;
	result.charset = charset;
	result.plaintext.swap(plaintext);
}

Opened open(const std::string &envelope,
		const unsigned char *secret, size_t secret_len) {
	Opened result;
	open_into(envelope, secret, secret_len, result);
	return result;
}

std::string cbc_no_iv_encrypt(const unsigned char *key, size_t key_len,
		const unsigned char *plaintext, size_t plaintext_len) {
	check_raw_key_len(key_len);
	if(!key || (!plaintext && plaintext_len))
		fail(Error::BAD_INPUT, "null buffer with non-zero length");

	std::string padded = pkcs7_pad(plaintext, plaintext_len);
	ScopedWipe padded_guard(padded);
	std::string ciphertext(padded.size(), '\0');
	unsigned char iv[CBC_IV_LEN];
	memset(iv, 0, sizeof(iv));

	cf_aes_context aes;
	cf_aes_init(&aes, (const uint8_t *)key, key_len);
	cf_cbc cbc;
	cf_cbc_init(&cbc, &cf_aes, &aes, iv);
	cf_cbc_encrypt(&cbc, (const uint8_t *)padded.data(),
		(uint8_t *)&ciphertext[0], padded.size() / CBC_IV_LEN);
	cf_aes_finish(&aes);

	return ciphertext;
}

static void cbc_no_iv_decrypt_into(const unsigned char *key, size_t key_len,
		const unsigned char *ciphertext, size_t ciphertext_len,
		std::string &result) {
	check_raw_key_len(key_len);
	if(ciphertext_len == 0 || ciphertext_len % CBC_IV_LEN != 0)
		fail(Error::BAD_INPUT,
			"ciphertext length must be a non-zero multiple of %u, got %u",
			(unsigned)CBC_IV_LEN, (unsigned)ciphertext_len);
	if(!key || !ciphertext)
		fail(Error::BAD_INPUT, "null buffer with non-zero length");

	std::string plaintext(ciphertext_len, '\0');
	ScopedWipe plaintext_guard(plaintext);
	unsigned char iv[CBC_IV_LEN];
	memset(iv, 0, sizeof(iv));

	cf_aes_context aes;
	cf_aes_init(&aes, (const uint8_t *)key, key_len);
	cf_cbc cbc;
	cf_cbc_init(&cbc, &cf_aes, &aes, iv);
	cf_cbc_decrypt(&cbc, (const uint8_t *)ciphertext,
		(uint8_t *)&plaintext[0], plaintext.size() / CBC_IV_LEN);
	cf_aes_finish(&aes);

	if(!pkcs7_unpad(plaintext))
		fail(Error::BAD_PADDING, "bad padding");
	result.swap(plaintext);
}

std::string cbc_no_iv_decrypt(const unsigned char *key, size_t key_len,
		const unsigned char *ciphertext, size_t ciphertext_len) {
	std::string plaintext;
	cbc_no_iv_decrypt_into(key, key_len, ciphertext, ciphertext_len, plaintext);
	return plaintext;
}

} // namespace pa_apus_crypto
