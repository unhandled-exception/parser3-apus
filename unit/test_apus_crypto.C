#include "pa_apus_crypto.h"
#include "pa_apus_crypto_openssl.h"

#include <cstddef>
#include <cstring>
#include <string>

#include <openssl/crypto.h>
#include <openssl/err.h>
#include <openssl/opensslv.h>

#include "test.h"
#include "test_hex.h"

using namespace pa_apus_crypto;
using apus_test::from_hex;
using apus_test::to_hex;

template<typename Callable>
static Error::Code error_code(Callable callable) {
	try {
		callable();
	} catch(const Error &error) {
		return error.code;
	}
	return Error::Code::OK;
}

static void expect_error(const std::string &token, const unsigned char *secret,
	std::size_t secret_len, Error::Code code);

static Input input(AlgoId algo, int bits, const unsigned char *iv, std::size_t iv_len,
		const char *charset = "", Dtype dtype = Dtype::String) {
	Input result;
	result.algo = algo;
	result.bits = bits;
	result.dtype = dtype;
	result.charset = charset;
	result.iv = iv;
	result.iv_len = iv_len;
	return result;
}

static void test_hkdf_rfc5869() {
	{
		unsigned char ikm[22];
		std::memset(ikm, 0x0b, sizeof(ikm));
		const unsigned char salt[] = {
			0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
			0x08, 0x09, 0x0a, 0x0b, 0x0c
		};
		const unsigned char info[] = {
			0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9
		};
		std::string actual = to_hex(hkdf_sha256(ikm, sizeof(ikm),
			salt, sizeof(salt), info, sizeof(info), 42));
		const char *expected =
			"3cb25f25faacd57a90434f64d0362f2a"
			"2d2d0a90cf1a5a4c5db02d56ecc4c5bf"
			"34007208d5b887185865";
		CHECK(actual == expected);
	}
	{
		unsigned char ikm[80], salt[80], info[80];
		for(std::size_t i = 0; i < 80; i++) {
			ikm[i] = (unsigned char)i;
			salt[i] = (unsigned char)(0x60 + i);
			info[i] = (unsigned char)(0xb0 + i);
		}
		std::string actual = to_hex(hkdf_sha256(ikm, sizeof(ikm),
			salt, sizeof(salt), info, sizeof(info), 82));
		const char *expected =
			"b11e398dc80327a1c8e7f78c596a4934"
			"4f012eda2d4efad8a050cc4c19afa97c"
			"59045a99cac7827271cb41c65e590e09"
			"da3275600c2f09b8367793a9aca3db71"
			"cc30c58179ec3e87c14c01d5c1f3434f"
			"1d87";
		CHECK(actual == expected);
	}
	{
		unsigned char ikm[22];
		std::memset(ikm, 0x0b, sizeof(ikm));
		std::string actual = to_hex(hkdf_sha256(ikm, sizeof(ikm),
			nullptr, 0, nullptr, 0, 42));
		const char *expected =
			"8da4e775a563c18f715f802a063c5a31"
			"b8a11f5c5ee1879ec3454e5f3c738d2d"
			"9d201395faa4b61a96c8";
		CHECK(actual == expected);
	}
}
static void test_roundtrip() {
	const unsigned char gcm_iv[12] = {
		0x00, 0x01, 0x02, 0x03, 0x04, 0x05,
		0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b
	};
	const unsigned char cbc_iv[16] = {
		0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
		0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f
	};
	const unsigned char secret[] = "test-secret";
	const char *plaintext = "hello P3C";

	for(int bits = 128; bits <= 256; bits += 64) {
		Input gcm = input(AlgoId::AesGcm, bits, gcm_iv, sizeof(gcm_iv));
		std::string token = seal(gcm, (const unsigned char *)plaintext,
			std::strlen(plaintext), secret, sizeof(secret) - 1);
		Opened opened = open(token, secret, sizeof(secret) - 1);
		CHECK(opened.plaintext == plaintext);
		CHECK(opened.dtype == Dtype::String);
		CHECK(opened.charset.empty());

		Input cbc = input(AlgoId::AesCbcHmacSha256, bits, cbc_iv, sizeof(cbc_iv));
		token = seal(cbc, (const unsigned char *)plaintext,
			std::strlen(plaintext), secret, sizeof(secret) - 1);
		opened = open(token, secret, sizeof(secret) - 1);
		CHECK(opened.plaintext == plaintext);
	}
}

static void test_empty_and_padding() {
	const unsigned char iv[16] = {
		0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
		0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f
	};
	const unsigned char secret[] = "test-secret";
	const unsigned char gcm_iv[12] = {
		0x10, 0x11, 0x12, 0x13, 0x14, 0x15,
		0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b
	};
	Input gcm = input(AlgoId::AesGcm, 256, gcm_iv, sizeof(gcm_iv));
	std::string gcm_token = seal(gcm, nullptr, 0, secret, sizeof(secret) - 1);
	Opened gcm_opened = open(gcm_token, secret, sizeof(secret) - 1);
	CHECK(gcm_opened.plaintext.empty());
	const char *lengths[] = { "", "a", "0123456789abcdef", "0123456789abcdefg" };
	for(std::size_t i = 0; i < sizeof(lengths) / sizeof(lengths[0]); i++) {
		Input cbc = input(AlgoId::AesCbcHmacSha256, 256, iv, sizeof(iv));
		std::string token = seal(cbc, (const unsigned char *)lengths[i],
			std::strlen(lengths[i]), secret, sizeof(secret) - 1);
		Opened opened = open(token, secret, sizeof(secret) - 1);
		CHECK(opened.plaintext == lengths[i]);
	}
}

static void test_header_and_charset() {
	const unsigned char iv[12] = {
		0x20, 0x21, 0x22, 0x23, 0x24, 0x25,
		0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b
	};
	const unsigned char secret[] = "test-secret";
	Input text = input(AlgoId::AesGcm, 256, iv, sizeof(iv), "WINDOWS-1251", Dtype::Text);
	std::string token = seal(text, (const unsigned char *)"hello", 5,
		secret, sizeof(secret) - 1);
	Opened opened = open(token, secret, sizeof(secret) - 1);
	CHECK(opened.charset == "WINDOWS-1251");
	CHECK(opened.dtype == Dtype::Text);
	expect_error(token.substr(0, 10), secret, sizeof(secret) - 1, Error::Code::TRUNCATED);

	Input utf8 = input(AlgoId::AesGcm, 256, iv, sizeof(iv), "UTF-8", Dtype::String);
	token = seal(utf8, (const unsigned char *)"hello", 5,
		secret, sizeof(secret) - 1);
	CHECK((unsigned char)token[9] == 0);
	opened = open(token, secret, sizeof(secret) - 1);
	CHECK(opened.charset.empty());

	Input binary = input(AlgoId::AesGcm, 256, iv, sizeof(iv), "", Dtype::Binary);
	token = seal(binary, (const unsigned char *)"\x00\x01\xff", 3,
		secret, sizeof(secret) - 1);
	opened = open(token, secret, sizeof(secret) - 1);
	CHECK(opened.plaintext.size() == 3);
	CHECK(opened.charset.empty());

	CHECK_EQ(error_code([&] {
		Input bad = input(AlgoId::AesGcm, 256, iv, sizeof(iv), "WINDOWS-1251", Dtype::Binary);
		seal(bad, (const unsigned char *)"x", 1, secret, sizeof(secret) - 1);
	}), Error::Code::BAD_CHARSET);
	Input text_input = input(AlgoId::AesGcm, 256, iv, sizeof(iv), "WINDOWS-1251", Dtype::Text);
	std::string text_token = seal(text_input, (const unsigned char *)"x", 1,
		secret, sizeof(secret) - 1);
	text_token[8] = static_cast<char>(Dtype::Binary);
	expect_error(text_token, secret, sizeof(secret) - 1, Error::Code::BAD_CHARSET);
}


static int base64url_value(char c) {
	if(c >= 'A' && c <= 'Z') return c - 'A';
	if(c >= 'a' && c <= 'z') return c - 'a' + 26;
	if(c >= '0' && c <= '9') return c - '0' + 52;
	if(c == '-') return 62;
	if(c == '_') return 63;
	return -1;
}

static std::string base64url_decode(const std::string &value) {
	std::string result;
	unsigned buffer = 0;
	int bits = 0;
	for(std::size_t i = 0; i < value.size(); i++) {
		int digit = base64url_value(value[i]);
		if(digit < 0)
			return std::string();
		buffer = (buffer << 6) | (unsigned)digit;
		bits += 6;
		if(bits >= 8) {
			bits -= 8;
			result.push_back((char)((buffer >> bits) & 0xff));
		}
	}
	return result;
}

static void test_base64url() {
	constexpr std::size_t lengths[] = {16, 24, 32};
	constexpr std::size_t encoded_lengths[] = {22, 32, 43};
	for(std::size_t i = 0; i < sizeof(lengths) / sizeof(lengths[0]); i++) {
		unsigned char data[32] = {0};
		for(std::size_t j = 0; j < lengths[i]; j++)
			data[j] = (unsigned char)(j * 7 + 1);
		std::string encoded = base64url_encode(data, lengths[i]);
		CHECK(encoded.size() == encoded_lengths[i]);
		bool alphabet_ok = true;
		for(std::size_t j = 0; j < encoded.size(); j++)
			if(base64url_value(encoded[j]) < 0)
				alphabet_ok = false;
		CHECK(alphabet_ok);
		std::string decoded = base64url_decode(encoded);
		CHECK(decoded.size() == lengths[i]);
		CHECK(base64url_encode((const unsigned char *)decoded.data(),
			decoded.size()) == encoded);
	}
	const unsigned char foo[] = {'f', 'o', 'o'};
	CHECK(base64url_encode(foo, sizeof(foo)) == "Zm9v");
	const unsigned char f[] = {'f'};
	CHECK(base64url_encode(f, sizeof(f)) == "Zg");

	unsigned char first[32] = {1};
	unsigned char second[32] = {2};
	CHECK(base64url_encode(first, sizeof(first)) !=
		base64url_encode(second, sizeof(second)));
	CHECK_EQ(error_code([&] { base64url_encode(0, 1); }), Error::Code::BAD_INPUT);
}

static void test_cbc_etm() {
	const unsigned char iv[16] = {
		0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47,
		0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f
	};
	const unsigned char secret[] = "test-secret";
	Input cbc = input(AlgoId::AesCbcHmacSha256, 256, iv, sizeof(iv));
	std::string token = seal(cbc, (const unsigned char *)"hello", 5,
		secret, sizeof(secret) - 1);
	CHECK(open(token, secret, sizeof(secret) - 1).plaintext == "hello");

	std::string changed = token;
	changed[8] = static_cast<char>(Dtype::Text);
	expect_error(changed, secret, sizeof(secret) - 1, Error::Code::AUTH_FAILED);

	changed = token;
	changed[60] ^= 1;
	expect_error(changed, secret, sizeof(secret) - 1, Error::Code::AUTH_FAILED);

	changed = token;
	changed[28] ^= 1;
	expect_error(changed, secret, sizeof(secret) - 1, Error::Code::AUTH_FAILED);

	// Valid HMAC over a 16-byte block whose PKCS#7 padding is invalid.
	std::string forged_bad_padding = from_hex(
		"5033430102010100010010404142434445464748494a4b4c4d4e4f"
		"2057ba1faf64fc5cd8b6171fd96a12e5cf7743320e251a71d76874f630aed5773"
		"43f47ca50ca6177a465215e4264cdaf76");
	expect_error(forged_bad_padding, secret, sizeof(secret) - 1, Error::Code::AUTH_FAILED);

	// Valid HMAC over a 15-byte body (not block aligned).
	std::string forged_unaligned = from_hex(
		"5033430102010100010010404142434445464748494a4b4c4d4e4f"
		"20199d22275f6e05469cb392df4ac23de5836ddf91638e772879ff9aeab2972100"
		"787878787878787878787878787878");
	expect_error(forged_unaligned, secret, sizeof(secret) - 1, Error::Code::AUTH_FAILED);

	Input text = input(AlgoId::AesCbcHmacSha256, 256, iv, sizeof(iv), "WINDOWS-1251", Dtype::Text);
	std::string text_token = seal(text, (const unsigned char *)"hello", 5,
		secret, sizeof(secret) - 1);
	Opened opened = open(text_token, secret, sizeof(secret) - 1);
	CHECK(opened.charset == "WINDOWS-1251");
	CHECK(opened.dtype == Dtype::Text);

	changed = token;
	changed[9] = (char)0xff;
	expect_error(changed, secret, sizeof(secret) - 1, Error::Code::BAD_CHARSET);

	changed = token;
	changed[10] = 0;
	expect_error(changed, secret, sizeof(secret) - 1, Error::Code::BAD_IV);

	changed = token;
	changed[27] = 0;
	expect_error(changed, secret, sizeof(secret) - 1, Error::Code::BAD_TAG);

	changed = token;
	changed[8] = 4;
	expect_error(changed, secret, sizeof(secret) - 1, Error::Code::BAD_DTYPE);

	expect_error(token.substr(0, 10), secret, sizeof(secret) - 1, Error::Code::TRUNCATED);
}

static void test_known_envelopes() {
	const unsigned char gcm_iv[12] = {
		0x00, 0x01, 0x02, 0x03, 0x04, 0x05,
		0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b
	};
	const unsigned char cbc_iv[16] = {
		0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
		0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f
	};
	const unsigned char secret[] = "test-secret";
	const char *plaintext = "hello P3C";

	Input gcm = input(AlgoId::AesGcm, 256, gcm_iv, sizeof(gcm_iv));
	std::string gcm_token = seal(gcm, (const unsigned char *)plaintext,
		std::strlen(plaintext), secret, sizeof(secret) - 1);
	const char *gcm_expected =
		"503343010101010001000c000102030405060708090a0b"
		"1027363436248723e8b111f6f021d66bed222f4a1e5c62f758f7";
	CHECK(to_hex(gcm_token) == gcm_expected);

	Input cbc = input(AlgoId::AesCbcHmacSha256, 256, cbc_iv, sizeof(cbc_iv));
	std::string cbc_token = seal(cbc, (const unsigned char *)plaintext,
		std::strlen(plaintext), secret, sizeof(secret) - 1);
	const char *cbc_expected =
		"5033430102010100010010000102030405060708090a0b0c0d0e0f"
		"202d02d2bdda0e21037a20d980da5b5a11e8ecda48676a57ceee"
		"a5c8ac6c65368ed15d3d2ff095176576cd3d4db88943ed";
	CHECK(to_hex(cbc_token) == cbc_expected);

	std::string changed = gcm_token;
	changed[8] = static_cast<char>(Dtype::Text); // header is authenticated
	expect_error(changed, secret, sizeof(secret) - 1, Error::Code::AUTH_FAILED);

	changed = cbc_token;
	changed[28] ^= 1; // first HMAC byte
	expect_error(changed, secret, sizeof(secret) - 1, Error::Code::AUTH_FAILED);
}

static void expect_error(const std::string &token, const unsigned char *secret,
		std::size_t secret_len, Error::Code code) {
	bool threw = false;
	Error::Code actual = Error::Code::OK;
	try {
		open(token, secret, secret_len);
	} catch(const Error &error) {
		threw = true;
		actual = error.code;
	}
	CHECK(threw);
	if(!threw)
		return;
	CHECK_EQ(actual, code);
}

static void test_parse_header() {
	std::string gcm = from_hex(
		"503343010101010001000c000102030405060708090a0b10"
		"27363436248723e8b111f6f021d66bed222f4a1e5c62f758f7");
	Header gcm_header = parse_header(gcm);
	CHECK(gcm_header.version == 1);
	CHECK(gcm_header.algo_id == AlgoId::AesGcm);
	CHECK(gcm_header.kdf_id == KdfId::HkdfSha256);
	CHECK(gcm_header.bits == 256);
	CHECK(gcm_header.dtype == Dtype::String);
	CHECK(gcm_header.charset.empty());
	CHECK(gcm_header.iv.size() == GCM_NONCE_BYTES);
	CHECK(gcm_header.tag.size() == GCM_TAG_BYTES);
	CHECK(gcm_header.header_len == 24);
	CHECK(gcm_header.body_len == 9);

	std::string cbc = from_hex(
		"5033430102010100010010000102030405060708090a0b0c0d0e0f"
		"202d02d2bdda0e21037a20d980da5b5a11e8ecda48676a57ceee"
		"a5c8ac6c65368ed15d3d2ff095176576cd3d4db88943ed");
	Header cbc_header = parse_header(cbc);
	CHECK(cbc_header.algo_id == AlgoId::AesCbcHmacSha256);
	CHECK(cbc_header.iv.size() == CBC_IV_BYTES);
	CHECK(cbc_header.tag.size() == CBC_HMAC_SHA256_TAG_BYTES);
	CHECK(cbc_header.header_len == 28);
	CHECK(cbc_header.body_len == 16);

	// Kuznyechik-MGM header: algo=3, 16-byte IV, 16-byte tag.
	std::string kuz = from_hex(
		"5033430103010100010010000102030405060708090a0b0c0d0e0f"
		"10101112131415161718191a1b1c1d1e1f616263");
	Header kuz_header = parse_header(kuz);
	CHECK(kuz_header.algo_id == AlgoId::KuznyechikMgm);
	CHECK(kuz_header.iv.size() == MGM_IV_BYTES
		&& kuz_header.tag.size() == MGM_TAG_BYTES);
	CHECK(kuz_header.header_len == 28 && kuz_header.body_len == 3);

	// Unknown algo and KDF stay inspectable.
	std::string unknown = from_hex(
		"50334301090701000100020a0b020c0d0102");
	Header unknown_header = parse_header(unknown);
	CHECK(static_cast<unsigned>(unknown_header.algo_id) == 9
		&& static_cast<unsigned>(unknown_header.kdf_id) == 7);
	CHECK(unknown_header.iv.size() == 2 && unknown_header.tag.size() == 2
		&& unknown_header.body_len == 2);

	std::string unknown_bits = unknown;
	unknown_bits[6] = 2;
	unknown_bits[7] = 0; // 512 bits stays inspectable for an unknown algo
	Header unknown_bits_header = parse_header(unknown_bits);
	CHECK(unknown_bits_header.bits == 512);

	CHECK(error_code([&] { parse_header("P3C"); }) == Error::Code::TRUNCATED);

	std::string bad_kuz_iv = kuz;
	bad_kuz_iv[10] = 0;
	Error::Code code = error_code([&] { parse_header(bad_kuz_iv); });
	CHECK(code == Error::Code::BAD_IV);

	std::string bad_kuz_tag = kuz;
	bad_kuz_tag[27] = 0;
	code = error_code([&] { parse_header(bad_kuz_tag); });
	CHECK(code == Error::Code::BAD_TAG);

	std::string bad_kuz_bits = kuz;
	bad_kuz_bits[6] = 0;
	bad_kuz_bits[7] = static_cast<char>(128);
	code = error_code([&] { parse_header(bad_kuz_bits); });
	CHECK(code == Error::Code::BAD_KEYBITS);

	// open() keeps its historical error precedence: algo/kdf errors win over
	// later structural errors.
	std::string bad_algo = gcm;
	bad_algo[4] = 9;
	bad_algo[10] = 0;
	code = error_code([&] { open(bad_algo, (const unsigned char *)"x", 1); });
	CHECK(code == Error::Code::BAD_ALGO);

	std::string bad_kdf = gcm;
	bad_kdf[5] = 7;
	bad_kdf[10] = 0;
	code = error_code([&] { open(bad_kdf, (const unsigned char *)"x", 1); });
	CHECK(code == Error::Code::BAD_KDF);
}

static void test_validation() {
	const unsigned char iv[12] = {
		0x30, 0x31, 0x32, 0x33, 0x34, 0x35,
		0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b
	};
	const unsigned char secret[] = "test-secret";
	Input gcm = input(AlgoId::AesGcm, 256, iv, sizeof(iv));
	std::string token = seal(gcm, (const unsigned char *)"x", 1,
		secret, sizeof(secret) - 1);

	std::string broken = token;
	broken[0] = 'X';
	expect_error(broken, secret, sizeof(secret) - 1, Error::Code::BAD_MAGIC);
	broken = token;
	broken[3] = 2;
	expect_error(broken, secret, sizeof(secret) - 1, Error::Code::BAD_VERSION);
	broken = token;
	broken[4] = 9;
	expect_error(broken, secret, sizeof(secret) - 1, Error::Code::BAD_ALGO);
	broken = token;
	broken[5] = 2;
	expect_error(broken, secret, sizeof(secret) - 1, Error::Code::BAD_KDF);
	broken = token;
	broken[6] = 0;
	broken[7] = 0;
	expect_error(broken, secret, sizeof(secret) - 1, Error::Code::BAD_KEYBITS);
	broken = token;
	broken[8] = 9;
	expect_error(broken, secret, sizeof(secret) - 1, Error::Code::BAD_DTYPE);
	broken = token;
	broken[9] = 1;
	expect_error(broken, secret, sizeof(secret) - 1, Error::Code::BAD_CHARSET);
	broken = token;
	broken[10] = 13;
	expect_error(broken, secret, sizeof(secret) - 1, Error::Code::BAD_IV);
	broken = token;
	broken[23] = 15;
	expect_error(broken, secret, sizeof(secret) - 1, Error::Code::BAD_TAG);
	broken = token;
	broken[broken.size() - 1] ^= 1;
	expect_error(broken, secret, sizeof(secret) - 1, Error::Code::AUTH_FAILED);
	expect_error(token.substr(0, 10), secret, sizeof(secret) - 1, Error::Code::TRUNCATED);
	expect_error(token.substr(0, token.size() - 1), secret, sizeof(secret) - 1, Error::Code::AUTH_FAILED);
	expect_error(token + "x", secret, sizeof(secret) - 1, Error::Code::AUTH_FAILED);

	bool threw = false;
	try {
		Input bad = input(AlgoId::AesGcm, 100, iv, sizeof(iv));
		seal(bad, (const unsigned char *)"x", 1, secret, sizeof(secret) - 1);
	} catch(const Error &error) {
		threw = error.message.find("key size 100") != std::string::npos;
	}
	CHECK(threw);

	CHECK_EQ(error_code([&] {
		seal(gcm, (const unsigned char *)"x", 1, nullptr, 0);
	}), Error::Code::EMPTY_SECRET);

	CHECK(error_code([&] {
		hkdf_sha256(nullptr, 1, nullptr, 0, nullptr, 0, 32);
	}) == Error::Code::BAD_INPUT);

	CHECK(error_code([&] {
		seal(gcm, nullptr, 1, secret, sizeof(secret) - 1);
	}) == Error::Code::BAD_INPUT);

	threw = false;
	try {
		hkdf_sha256((const unsigned char *)secret, sizeof(secret) - 1,
			nullptr, 0, nullptr, 0, 255 * 32 + 1);
	} catch(const Error &error) {
		threw = error.code == Error::Code::BAD_INPUT
			&& error.message == "HKDF output is too long";
	}
	CHECK(threw);
}

static bool message_contains(Error::Code expected, const std::string &token,
		const unsigned char *secret, std::size_t secret_len,
		const char *needle) {
	try {
		open(token, secret, secret_len);
	} catch(const Error &error) {
		return error.code == expected
			&& error.message.find(needle) != std::string::npos;
	}
	return false;
}

static void test_error_messages() {
	const unsigned char iv[12] = {
		0x30, 0x31, 0x32, 0x33, 0x34, 0x35,
		0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b
	};
	const unsigned char secret[] = "test-secret";
	Input gcm = input(AlgoId::AesGcm, 256, iv, sizeof(iv));
	std::string token = seal(gcm, (const unsigned char *)"x", 1,
		secret, sizeof(secret) - 1);

	std::string broken = token;
	broken[3] = 2;
	CHECK(message_contains(Error::Code::BAD_VERSION, broken, secret, sizeof(secret) - 1, "version 2; expected 1"));

	broken = token;
	broken[4] = 9;
	CHECK(message_contains(Error::Code::BAD_ALGO, broken, secret, sizeof(secret) - 1, "algorithm 9"));

	broken = token;
	broken[5] = 2;
	CHECK(message_contains(Error::Code::BAD_KDF, broken, secret, sizeof(secret) - 1, "KDF 2"));

	broken = token;
	broken[6] = 0;
	broken[7] = 0;
	CHECK(message_contains(Error::Code::BAD_KEYBITS, broken, secret, sizeof(secret) - 1, "key size 0; expected 128, 192 or 256"));

	broken = token;
	broken[8] = 9;
	CHECK(message_contains(Error::Code::BAD_DTYPE, broken, secret, sizeof(secret) - 1, "data type 9"));

	broken = token;
	broken[10] = 13;
	CHECK(message_contains(Error::Code::BAD_IV, broken, secret, sizeof(secret) - 1, "IV length 13; expected 12 for GCM or 16 for CBC"));

	broken = token;
	broken[23] = 15;
	CHECK(message_contains(Error::Code::BAD_TAG, broken, secret, sizeof(secret) - 1, "tag length 15; expected 16 for GCM or 32 for CBC"));

	CHECK(message_contains(Error::Code::TRUNCATED, token.substr(0, 10), secret, sizeof(secret) - 1, "truncated P3C envelope"));

	CHECK(message_contains(Error::Code::TRUNCATED, "P3C", secret, sizeof(secret) - 1, "need 1 more byte"));

	broken = token;
	broken[broken.size() - 1] ^= 1;
	CHECK(message_contains(Error::Code::AUTH_FAILED, broken, secret, sizeof(secret) - 1, AUTH_FAILED_MESSAGE));
}

static bool is_uppercase(char c) {
	return c >= 'A' && c <= 'Z';
}

static bool is_lowercase(char c) {
	return c >= 'a' && c <= 'z';
}

static bool is_digit(char c) {
	return c >= '0' && c <= '9';
}

static bool is_letter(char c) {
	return is_uppercase(c) || is_lowercase(c);
}

static bool is_password_char(char c) {
	static constexpr char allowed[] =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
		"!@#$%^*()-_=+[]{}:;,.?";
	return c != 0 && std::strchr(allowed, c) != 0;
}

struct RandomSourceFailure {};

static void genpassword_failing_fill(unsigned char *, std::size_t, void *) {
	throw RandomSourceFailure();
}

// deterministic LCG state for the genpassword tests
static void genpassword_random_fill(unsigned char *buffer, std::size_t size,
		void *context) {
	unsigned *state = (unsigned *)context;
	for(std::size_t i = 0; i < size; i++) {
		*state = *state * 1664525u + 1013904223u;
		buffer[i] = (unsigned char)(*state >> 24);
	}
}

using RandomFiller = void (*)(unsigned char *, std::size_t);

static void check_random_failure(RandomFiller filler) {
	ERR_raise(ERR_LIB_USER, 1);
	CHECK(ERR_peek_error() != 0);
	bool caught = false;
	try {
		filler(nullptr, 1);
	} catch(const Error &error) {
		caught = error.code == Error::Code::BACKEND_FAILED
			&& error.message == "OpenSSL random generation failed";
	}
	CHECK(caught);
	CHECK(ERR_peek_error() == 0);
}

static void test_openssl_wrappers() {
	check_random_failure(random_bytes);
	check_random_failure(random_private_bytes);

	unsigned char a[4] = { 1, 2, 3, 4 };
	cleanse_bytes(a, sizeof(a));
	CHECK(a[0] == 0 && a[1] == 0 && a[2] == 0 && a[3] == 0);

	const unsigned char key[16] = {
		0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
		0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff
	};
	const unsigned char nonce[12] = {
		0x01, 0x02, 0x03, 0x04, 0x05, 0x06,
		0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c
	};
	const unsigned char aad[3] = { 0xaa, 0xbb, 0xcc };
	const unsigned char plaintext[5] = { 'h', 'e', 'l', 'l', 'o' };
	unsigned char ciphertext[sizeof(plaintext)] = {};
	unsigned char tag[16] = {};
	openssl::gcm_encrypt(key, sizeof(key), plaintext, sizeof(plaintext),
		aad, sizeof(aad), nonce, sizeof(nonce), ciphertext, tag, sizeof(tag));
	unsigned char decrypted[sizeof(plaintext)] = {};
	CHECK(openssl::gcm_decrypt(key, sizeof(key), ciphertext, sizeof(ciphertext),
		aad, sizeof(aad), nonce, sizeof(nonce), tag, sizeof(tag), decrypted));
	CHECK(std::memcmp(decrypted, plaintext, sizeof(plaintext)) == 0);
	unsigned char sentinel[sizeof(plaintext)];
	std::memset(sentinel, 0x5a, sizeof(sentinel));
	unsigned char untouched[sizeof(plaintext)];
	std::memcpy(untouched, sentinel, sizeof(sentinel));
	tag[0] ^= 1;
	CHECK(!openssl::gcm_decrypt(key, sizeof(key), ciphertext, sizeof(ciphertext),
		aad, sizeof(aad), nonce, sizeof(nonce), tag, sizeof(tag), untouched));
	CHECK(std::memcmp(untouched, sentinel, sizeof(sentinel)) == 0);
}

static void test_genpassword() {
	constexpr std::size_t lengths[] = { 8, 20, 256 };
	for(std::size_t i = 0; i < sizeof(lengths) / sizeof(lengths[0]); i++) {
		std::size_t length = lengths[i];
		unsigned state = (unsigned)(length * 17 + 1);
		std::string password = genpassword(length, genpassword_random_fill,
			&state);

		CHECK(password.size() == length);
		CHECK(is_letter(password[0]));

		bool has_upper = false, has_lower = false, has_digit = false;
		bool has_symbol = false, alphabet_ok = true;
		for(std::size_t j = 0; j < password.size(); j++) {
			char c = password[j];
			if(!is_password_char(c))
				alphabet_ok = false;
			has_upper = has_upper || is_uppercase(c);
			has_lower = has_lower || is_lowercase(c);
			has_digit = has_digit || is_digit(c);
			has_symbol = has_symbol ||
				(!is_letter(c) && !is_digit(c));
		}
		CHECK(alphabet_ok);
		CHECK(has_upper);
		CHECK(has_lower);
		CHECK(has_digit);
		CHECK(has_symbol);
	}

	unsigned state1 = 1, state2 = 2;
	CHECK(genpassword(20, genpassword_random_fill, &state1) !=
		genpassword(20, genpassword_random_fill, &state2));

	CHECK(error_code([&] {
		genpassword(7, genpassword_random_fill, &state1);
	}) == Error::Code::BAD_INPUT);

	CHECK(error_code([&] {
		genpassword(257, genpassword_random_fill, &state1);
	}) == Error::Code::BAD_INPUT);

	CHECK(error_code([&] {
		genpassword(20, nullptr, nullptr);
	}) == Error::Code::BAD_INPUT);

	bool threw = false;
	try {
		genpassword(20, genpassword_failing_fill, 0);
	} catch(const RandomSourceFailure &) {
		threw = true;
	}
	CHECK(threw);
}

static std::string open_error_text(const std::string &token,
		const std::string &secret) {
	try {
		open(token, (const unsigned char *)secret.data(), secret.size());
	} catch(const Error &error) {
		return error.message;
	}
	return std::string();
}

static std::string seal_error_text(const Input &input, const std::string &plaintext,
		const std::string &secret) {
	try {
		seal(input, (const unsigned char *)plaintext.data(), plaintext.size(),
			(const unsigned char *)secret.data(), secret.size());
	} catch(const Error &error) {
		return error.message;
	}
	return std::string();
}

static std::string cbc_encrypt_error_text(const std::string &key,
		const std::string &plaintext) {
	try {
		cbc_no_iv_encrypt((const unsigned char *)key.data(), key.size(),
			(const unsigned char *)plaintext.data(), plaintext.size());
	} catch(const Error &error) {
		return error.message;
	}
	return std::string();
}

static std::string cbc_decrypt_error_text(const std::string &key,
		const std::string &ciphertext) {
	try {
		cbc_no_iv_decrypt((const unsigned char *)key.data(), key.size(),
			(const unsigned char *)ciphertext.data(), ciphertext.size());
	} catch(const Error &error) {
		return error.message;
	}
	return std::string();
}

static bool free_of(const std::string &text, const std::string &needle) {
	return needle.empty() || text.find(needle) == std::string::npos;
}

static void check_message_is_data_free(const std::string &message,
		const std::string &secret, const std::string &plaintext,
		const std::string &token = std::string()) {
	CHECK(!message.empty());
	CHECK(free_of(message, secret));
	CHECK(free_of(message, plaintext));
	CHECK(free_of(message, token));
	CHECK(free_of(message, to_hex(secret)));
	CHECK(free_of(message, to_hex(plaintext)));
}

static void test_digest_and_hmac() {
	const std::string message = "abc";
	const struct {
		Digest_algorithm algorithm;
		const char *expected;
	} vectors[] = {
		{ Digest_algorithm::Md5,
			"900150983cd24fb0d6963f7d28e17f72" },
		{ Digest_algorithm::Sha1,
			"a9993e364706816aba3e25717850c26c9cd0d89d" },
		{ Digest_algorithm::Sha256,
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" },
		{ Digest_algorithm::Sha512,
			"ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a"
			"2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f" }
	};
	for(const auto &vector : vectors) {
		std::string actual = to_hex(digest(vector.algorithm,
			(const unsigned char *)message.data(), message.size()));
		CHECK(actual == vector.expected);
	}

	// RFC 4231 test case 1: 20-byte 0x0b key, data "Hi There".
	const std::string rfc_key(20, (char)0x0b);
	const std::string rfc_data = "Hi There";
	CHECK(to_hex(hmac(Digest_algorithm::Sha256,
		(const unsigned char *)rfc_key.data(), rfc_key.size(),
		(const unsigned char *)rfc_data.data(), rfc_data.size()))
		== "b0344c61d8db38535ca8afceaf0bf12b"
		   "881dc200c9833da726e9376c2e32cff7");

	// RFC 4231 test case 6: key longer than the SHA-256 block.
	const std::string long_key(131, (char)0xaa);
	const std::string long_data =
		"Test Using Larger Than Block-Size Key - Hash Key First";
	CHECK(to_hex(hmac(Digest_algorithm::Sha256,
		(const unsigned char *)long_key.data(), long_key.size(),
		(const unsigned char *)long_data.data(), long_data.size()))
		== "60e431591ee0b67f0d8a26aacbf5b77f"
		   "8e0bc6213728c5140546040f0ee37f54");

	CHECK(error_code([&] {
		digest(Digest_algorithm::Unknown, (const unsigned char *)"x", 1);
	}) == Error::Code::BAD_INPUT);
	CHECK(error_code([&] {
		digest(Digest_algorithm::Sha256, nullptr, 1);
	}) == Error::Code::BAD_INPUT);
	CHECK(error_code([&] {
		hmac(Digest_algorithm::Sha256, nullptr, 1,
			(const unsigned char *)"x", 1);
	}) == Error::Code::BAD_INPUT);
}

// The public error contract: messages name only fields, lengths and positions.
// Secret, plaintext and the envelope itself must never be echoed.
static void test_errors_carry_no_data() {
	const std::string secret = "data-free-secret-MARKER";
	const std::string plaintext = "data-free-plaintext-MARKER";
	const unsigned char iv[12] = {
		0x30, 0x31, 0x32, 0x33, 0x34, 0x35,
		0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b
	};
	const unsigned char cbc_iv[16] = {
		0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37,
		0x38, 0x39, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f
	};

	Input gcm = input(AlgoId::AesGcm, 256, iv, sizeof(iv));
	std::string token = seal(gcm, (const unsigned char *)plaintext.data(),
		plaintext.size(), (const unsigned char *)secret.data(), secret.size());
	Input cbc = input(AlgoId::AesCbcHmacSha256, 256, cbc_iv, sizeof(cbc_iv));
	std::string cbc_token = seal(cbc, (const unsigned char *)plaintext.data(),
		plaintext.size(), (const unsigned char *)secret.data(), secret.size());

	std::string broken = token;
	broken[broken.size() - 1] ^= 1;
	std::string message = open_error_text(broken, secret);
	check_message_is_data_free(message, secret, plaintext, token);
	CHECK(message == AUTH_FAILED_MESSAGE);

	broken = cbc_token;
	broken[28] ^= 1; // first byte of the CBC HMAC tag
	message = open_error_text(broken, secret);
	check_message_is_data_free(message, secret, plaintext, cbc_token);
	CHECK(message == AUTH_FAILED_MESSAGE);

	check_message_is_data_free(open_error_text(token.substr(0, 10), secret), secret, plaintext, token);
	check_message_is_data_free(open_error_text(token, "wrong-secret"), secret, plaintext, token);

	broken = token;
	broken[1] = 'X';
	check_message_is_data_free(open_error_text(broken, secret), secret, plaintext, token);

	broken = token;
	broken[3] = 2;
	check_message_is_data_free(open_error_text(broken, secret), secret, plaintext, token);

	check_message_is_data_free(seal_error_text(gcm, plaintext, ""), secret, plaintext);
	Input bad = input(AlgoId::AesGcm, 100, iv, sizeof(iv));
	check_message_is_data_free(seal_error_text(bad, plaintext, secret), secret, plaintext);
	bad = input(AlgoId::AesGcm, 256, iv, 5);
	check_message_is_data_free(seal_error_text(bad, plaintext, secret), secret, plaintext);
	bad = input(AlgoId::AesGcm, 256, iv, sizeof(iv), "WINDOWS-1251", Dtype::Binary);
	check_message_is_data_free(seal_error_text(bad, plaintext, secret), secret, plaintext);

	check_message_is_data_free(cbc_encrypt_error_text("short", plaintext), "short", plaintext);
	check_message_is_data_free(cbc_decrypt_error_text(
		"short", "0123456789abcdef"), "short", plaintext, "0123456789abcdef");
	check_message_is_data_free(cbc_decrypt_error_text(
		"0123456789abcdef", "not-a-block"), "0123456789abcdef", plaintext);
	std::string bad_padding(16, '\0');
	check_message_is_data_free(cbc_decrypt_error_text("0123456789abcdef", bad_padding), "0123456789abcdef", plaintext, bad_padding);

	bool threw = false;
	try {
		genpassword(7, genpassword_random_fill, 0);
	} catch(const Error &error) {
		threw = true;
		check_message_is_data_free(error.message, secret, plaintext);
	}
	CHECK(threw);

	threw = false;
	try {
		hkdf_sha256((const unsigned char *)secret.data(), secret.size(),
			nullptr, 0, nullptr, 0, 255 * 32 + 1); // beyond the HKDF block limit
	} catch(const Error &error) {
		threw = true;
		check_message_is_data_free(error.message, secret, plaintext);
	}
	CHECK(threw);

	threw = false;
	try {
		hkdf_sha256(nullptr, secret.size(), nullptr, 0, nullptr, 0, 32);
	} catch(const Error &error) {
		threw = true;
		check_message_is_data_free(error.message, secret, plaintext);
	}
	CHECK(threw);
}

int main() {
	CHECK(OPENSSL_version_major() == (unsigned)OPENSSL_VERSION_MAJOR);
	const char version_prefix[] = "OpenSSL ";
	const std::size_t version_prefix_len = sizeof(version_prefix) - 1;
	const char *version = openssl_version();
	CHECK(version && std::strncmp(version, version_prefix, version_prefix_len) == 0
		&& std::strlen(version) > version_prefix_len);
	test_hkdf_rfc5869();
	test_roundtrip();
	test_empty_and_padding();
	test_header_and_charset();
	test_base64url();
	test_cbc_etm();
	test_known_envelopes();
	test_parse_header();
	test_validation();
	test_error_messages();
	test_errors_carry_no_data();
	test_digest_and_hmac();
	test_openssl_wrappers();
	test_genpassword();
	TEST_DONE("apus/crypto");
}
