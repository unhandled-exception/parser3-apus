#include "pa_apus_crypto.h"
#ifndef WITH_OPENSSL
extern "C" {
#include "aes.h"
#include "modes.h"
#include "sha2.h"
#include "hmac.h"
}
#endif

#include <stdio.h>
#include <string.h>
#include <string>

using namespace pa_apus_crypto;

static int failures = 0;

static void check(bool condition, const char *message) {
	if(!condition) {
		fprintf(stderr, "FAIL: %s\n", message);
		failures++;
	}
}

static void expect_error(const std::string &token, const unsigned char *secret,
	size_t secret_len, Error::Code code, const char *message);

static std::string hex_string(const std::string &value) {
	std::string result;
	char hex[3];
	for(size_t i = 0; i < value.size(); i++) {
		snprintf(hex, sizeof(hex), "%02x", (unsigned char)value[i]);
		result += hex;
	}
	return result;
}

static Input input(int algo, int bits, const unsigned char *iv, size_t iv_len,
		const char *charset = "", int dtype = DTYPE_STRING) {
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
		memset(ikm, 0x0b, sizeof(ikm));
		const unsigned char salt[] = {
			0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
			0x08, 0x09, 0x0a, 0x0b, 0x0c
		};
		const unsigned char info[] = {
			0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9
		};
		std::string actual = hex_string(hkdf_sha256(ikm, sizeof(ikm),
			salt, sizeof(salt), info, sizeof(info), 42));
		const char *expected =
			"3cb25f25faacd57a90434f64d0362f2a"
			"2d2d0a90cf1a5a4c5db02d56ecc4c5bf"
			"34007208d5b887185865";
		check(actual == expected, "HKDF RFC 5869 A.1");
	}
	{
		unsigned char ikm[80], salt[80], info[80];
		for(size_t i = 0; i < 80; i++) {
			ikm[i] = (unsigned char)i;
			salt[i] = (unsigned char)(0x60 + i);
			info[i] = (unsigned char)(0xb0 + i);
		}
		std::string actual = hex_string(hkdf_sha256(ikm, sizeof(ikm),
			salt, sizeof(salt), info, sizeof(info), 82));
		const char *expected =
			"b11e398dc80327a1c8e7f78c596a4934"
			"4f012eda2d4efad8a050cc4c19afa97c"
			"59045a99cac7827271cb41c65e590e09"
			"da3275600c2f09b8367793a9aca3db71"
			"cc30c58179ec3e87c14c01d5c1f3434f"
			"1d87";
		check(actual == expected, "HKDF RFC 5869 A.2");
	}
	{
		unsigned char ikm[22];
		memset(ikm, 0x0b, sizeof(ikm));
		std::string actual = hex_string(hkdf_sha256(ikm, sizeof(ikm),
			0, 0, 0, 0, 42));
		const char *expected =
			"8da4e775a563c18f715f802a063c5a31"
			"b8a11f5c5ee1879ec3454e5f3c738d2d"
			"9d201395faa4b61a96c8";
		check(actual == expected, "HKDF RFC 5869 A.3");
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
		Input gcm = input(ALGO_GCM, bits, gcm_iv, sizeof(gcm_iv));
		std::string token = seal(gcm, (const unsigned char *)plaintext,
			strlen(plaintext), secret, sizeof(secret) - 1);
		Opened opened = open(token, secret, sizeof(secret) - 1);
		check(opened.plaintext == plaintext, "GCM roundtrip");
		check(opened.dtype == DTYPE_STRING, "GCM dtype");
		check(opened.charset.empty(), "GCM charset");

		Input cbc = input(ALGO_CBC, bits, cbc_iv, sizeof(cbc_iv));
		token = seal(cbc, (const unsigned char *)plaintext,
			strlen(plaintext), secret, sizeof(secret) - 1);
		opened = open(token, secret, sizeof(secret) - 1);
		check(opened.plaintext == plaintext, "CBC roundtrip");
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
	Input gcm = input(ALGO_GCM, 256, gcm_iv, sizeof(gcm_iv));
	std::string gcm_token = seal(gcm, 0, 0, secret, sizeof(secret) - 1);
	Opened gcm_opened = open(gcm_token, secret, sizeof(secret) - 1);
	check(gcm_opened.plaintext.empty(), "GCM empty plaintext");
	const char *lengths[] = { "", "a", "0123456789abcdef", "0123456789abcdefg" };
	for(size_t i = 0; i < sizeof(lengths) / sizeof(lengths[0]); i++) {
		Input cbc = input(ALGO_CBC, 256, iv, sizeof(iv));
		std::string token = seal(cbc, (const unsigned char *)lengths[i],
			strlen(lengths[i]), secret, sizeof(secret) - 1);
		Opened opened = open(token, secret, sizeof(secret) - 1);
		check(opened.plaintext == lengths[i], "CBC padding boundary");
	}
}

static void test_header_and_charset() {
	const unsigned char iv[12] = {
		0x20, 0x21, 0x22, 0x23, 0x24, 0x25,
		0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b
	};
	const unsigned char secret[] = "test-secret";
	Input text = input(ALGO_GCM, 256, iv, sizeof(iv), "WINDOWS-1251", DTYPE_TEXT);
	std::string token = seal(text, (const unsigned char *)"hello", 5,
		secret, sizeof(secret) - 1);
	Opened opened = open(token, secret, sizeof(secret) - 1);
	check(opened.charset == "WINDOWS-1251", "text charset");
	check(opened.dtype == DTYPE_TEXT, "text dtype");
	expect_error(token.substr(0, 10), secret, sizeof(secret) - 1,
		Error::TRUNCATED, "truncated charset");

	Input utf8 = input(ALGO_GCM, 256, iv, sizeof(iv), "UTF-8", DTYPE_STRING);
	token = seal(utf8, (const unsigned char *)"hello", 5,
		secret, sizeof(secret) - 1);
	check((unsigned char)token[9] == 0, "UTF-8 canonical charsetlen");
	opened = open(token, secret, sizeof(secret) - 1);
	check(opened.charset.empty(), "UTF-8 canonical charset");

	Input binary = input(ALGO_GCM, 256, iv, sizeof(iv), "", DTYPE_BINARY);
	token = seal(binary, (const unsigned char *)"\x00\x01\xff", 3,
		secret, sizeof(secret) - 1);
	opened = open(token, secret, sizeof(secret) - 1);
	check(opened.plaintext.size() == 3, "binary roundtrip");
	check(opened.charset.empty(), "binary charset");

	bool threw = false;
	try {
		Input bad = input(ALGO_GCM, 256, iv, sizeof(iv), "WINDOWS-1251", DTYPE_BINARY);
		seal(bad, (const unsigned char *)"x", 1, secret, sizeof(secret) - 1);
	} catch(const Error &) {
		threw = true;
	}
	check(threw, "binary rejects charset");
	Input binary_token = input(ALGO_GCM, 256, iv, sizeof(iv), "WINDOWS-1251", DTYPE_TEXT);
	std::string text_token = seal(binary_token, (const unsigned char *)"x", 1,
		secret, sizeof(secret) - 1);
	text_token[8] = (char)DTYPE_BINARY;
	expect_error(text_token, secret, sizeof(secret) - 1,
		Error::BAD_CHARSET, "open rejects binary with charset");
}

#ifndef WITH_OPENSSL
static void test_nist_gcm() {
	const unsigned char key[32] = {0};
	const unsigned char nonce[12] = {0};
	const unsigned char plain[16] = {0};
	struct GcmVector {
		int bits;
		size_t length;
		const char *cipher;
		const char *tag;
	};
	const GcmVector vectors[] = {
		{128, 0, "", "58e2fccefa7e3061367f1d57a4e7455a"},
		{128, 16, "0388dace60b6a392f328c2b971b2fe78",
			"ab6e47d42cec13bdf53a67b21257bddf"},
		{192, 0, "", "cd33b28ac773f74ba00ed1f312572435"},
		{192, 16, "98e7247c07f0fe411c267e4384b0f600",
			"2ff58d80033927ab8ef4d4587514f0fb"},
		{256, 0, "", "530f8afbc74536b9a963b4f1c4cb738b"},
		{256, 16, "cea7403d4d606b6e074ec5d3baf39d18",
			"d0d1c8a799996bf0265b98b5d48ab919"}
	};
	for(size_t i = 0; i < sizeof(vectors) / sizeof(vectors[0]); i++) {
		const GcmVector &vector = vectors[i];
		cf_aes_context context;
		cf_aes_init(&context, key, vector.bits / 8);
		unsigned char cipher[16];
		unsigned char tag[16];
		cf_gcm_encrypt(&cf_aes, &context, plain, vector.length,
			0, 0, nonce, sizeof(nonce),
			cipher, tag, sizeof(tag));
		check(hex_string(std::string((const char *)cipher, vector.length)) ==
			vector.cipher, "NIST GCM ciphertext");
		check(hex_string(std::string((const char *)tag, sizeof(tag))) ==
			vector.tag, "NIST GCM tag");

		unsigned char decrypted[16];
		check(cf_gcm_decrypt(&cf_aes, &context, cipher, vector.length,
			0, 0, nonce, sizeof(nonce), tag, sizeof(tag),
			decrypted) == 0, "NIST GCM decrypt");
		check(memcmp(decrypted, plain, vector.length) == 0,
			"NIST GCM plaintext");
		cf_aes_finish(&context);
	}
}

static void test_nist_cbc() {
	const unsigned char iv[16] = {
		0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
		0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f
	};
	const unsigned char plain[64] = {
		0x6b, 0xc1, 0xbe, 0xe2, 0x2e, 0x40, 0x9f, 0x96,
		0xe9, 0x3d, 0x7e, 0x11, 0x73, 0x93, 0x17, 0x2a,
		0xae, 0x2d, 0x8a, 0x57, 0x1e, 0x03, 0xac, 0x9c,
		0x9e, 0xb7, 0x6f, 0xac, 0x45, 0xaf, 0x8e, 0x51,
		0x30, 0xc8, 0x1c, 0x46, 0xa3, 0x5c, 0xe4, 0x11,
		0xe5, 0xfb, 0xc1, 0x19, 0x1a, 0x0a, 0x52, 0xef,
		0xf6, 0x9f, 0x24, 0x45, 0xdf, 0x4f, 0x9b, 0x17,
		0xad, 0x2b, 0x41, 0x7b, 0xe6, 0x6c, 0x37, 0x10
	};
	struct CbcVector {
		int bits;
		const char *key;
		const char *cipher;
	};
	const CbcVector vectors[] = {
		{128, "2b7e151628aed2a6abf7158809cf4f3c",
			"7649abac8119b246cee98e9b12e9197d"
			"5086cb9b507219ee95db113a917678b2"
			"73bed6b8e3c1743b7116e69e22229516"
			"3ff1caa1681fac09120eca307586e1a7"},
		{192, "8e73b0f7da0e6452c810f32b809079e562f8ead2522c6b7b",
			"4f021db243bc633d7178183a9fa071e8"
			"b4d9ada9ad7dedf4e5e738763f69145a"
			"571b242012fb7ae07fa9baac3df102e0"
			"08b0e27988598881d920a9e64f5615cd"},
		{256, "603deb1015ca71be2b73aef0857d7781"
			"1f352c073b6108d72d9810a30914dff4",
			"f58c4c04d6e5f1ba779eabfb5f7bfbd6"
			"9cfc4e967edb808d679f777bc6702c7d"
			"39f23369a9d9bacfa530e26304231461"
			"b2eb05e2c39be9fcda6c19078c6a9d1b"}
	};
	for(size_t i = 0; i < sizeof(vectors) / sizeof(vectors[0]); i++) {
		const CbcVector &vector = vectors[i];
		unsigned char key[32] = {0};
		for(size_t j = 0; j < (size_t)(vector.bits / 8); j++) {
			unsigned int byte = 0;
			if(sscanf(vector.key + 2 * j, "%2x", &byte) != 1) {
				check(false, "NIST CBC key parse");
				break;
			}
			key[j] = (unsigned char)byte;
		}
		cf_aes_context aes;
		cf_aes_init(&aes, key, vector.bits / 8);
		cf_cbc cbc;
		unsigned char cipher[64];
		unsigned char decrypted[64];
		cf_cbc_init(&cbc, &cf_aes, &aes, iv);
		cf_cbc_encrypt(&cbc, plain, cipher, sizeof(plain) / 16);
		check(hex_string(std::string((const char *)cipher, sizeof(cipher))) ==
			vector.cipher, "NIST CBC ciphertext");
		cf_cbc_init(&cbc, &cf_aes, &aes, iv);
		cf_cbc_decrypt(&cbc, cipher, decrypted, sizeof(cipher) / 16);
		check(memcmp(decrypted, plain, sizeof(plain)) == 0,
			"NIST CBC plaintext");
		cf_aes_finish(&aes);
	}
}

static std::string cbc_rebuild_tag(const std::string &base,
		const std::string &body, const unsigned char *secret, size_t secret_len) {
	const size_t header_len = 28;
	std::string header = base.substr(0, header_len);
	std::string iv = base.substr(11, 16);
	std::string info = "P3C-AES-CBC-MAC-256-v1";
	std::string mac_key = hkdf_sha256(secret, secret_len,
		(const unsigned char *)iv.data(), iv.size(),
		(const unsigned char *)info.data(), info.size(), 32);
	cf_hmac_ctx context;
	cf_hmac_init(&context, &cf_sha256,
		(const uint8_t *)mac_key.data(), mac_key.size());
	cf_hmac_update(&context, (const uint8_t *)header.data(), header.size());
	cf_hmac_update(&context, (const uint8_t *)body.data(), body.size());
	unsigned char tag[32];
	cf_hmac_finish(&context, tag);
	return header + std::string((const char *)tag, sizeof(tag)) + body;
}

static std::string cbc_body_with_bad_padding(const std::string &base,
		const unsigned char *secret, size_t secret_len) {
	std::string iv = base.substr(11, 16);
	std::string info = "P3C-AES-CBC-ENC-256-v1";
	std::string enc_key = hkdf_sha256(secret, secret_len,
		(const unsigned char *)iv.data(), iv.size(),
		(const unsigned char *)info.data(), info.size(), 32);
	unsigned char plain[16] = {'b', 'a', 'd'};
	unsigned char cipher[16];
	cf_aes_context aes;
	cf_aes_init(&aes, (const uint8_t *)enc_key.data(), enc_key.size());
	cf_cbc cbc;
	cf_cbc_init(&cbc, &cf_aes, &aes, (const uint8_t *)iv.data());
	cf_cbc_encrypt(&cbc, plain, cipher, 1);
	cf_aes_finish(&aes);
	return std::string((const char *)cipher, sizeof(cipher));
}
#endif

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
	for(size_t i = 0; i < value.size(); i++) {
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
	const size_t lengths[] = {16, 24, 32};
	const size_t encoded_lengths[] = {22, 32, 43};
	for(size_t i = 0; i < sizeof(lengths) / sizeof(lengths[0]); i++) {
		unsigned char data[32] = {0};
		for(size_t j = 0; j < lengths[i]; j++)
			data[j] = (unsigned char)(j * 7 + 1);
		std::string encoded = base64url_encode(data, lengths[i]);
		check(encoded.size() == encoded_lengths[i], "base64url length");
		bool alphabet_ok = true;
		for(size_t j = 0; j < encoded.size(); j++)
			if(base64url_value(encoded[j]) < 0)
				alphabet_ok = false;
		check(alphabet_ok, "base64url alphabet");
		std::string decoded = base64url_decode(encoded);
		check(decoded.size() == lengths[i], "base64url decoded length");
		check(base64url_encode((const unsigned char *)decoded.data(),
			decoded.size()) == encoded, "base64url canonical padding bits");
	}
	const unsigned char foo[] = {'f', 'o', 'o'};
	check(base64url_encode(foo, sizeof(foo)) == "Zm9v",
		"base64url RFC 4648 foo");
	const unsigned char f[] = {'f'};
	check(base64url_encode(f, sizeof(f)) == "Zg",
		"base64url RFC 4648 f");

	unsigned char first[32] = {1};
	unsigned char second[32] = {2};
	check(base64url_encode(first, sizeof(first)) !=
		base64url_encode(second, sizeof(second)), "base64url different input");
	bool threw = false;
	try {
		base64url_encode(0, 1);
	} catch(const Error &) {
		threw = true;
	}
	check(threw, "base64url null input");
}

static void test_cbc_etm() {
	const unsigned char iv[16] = {
		0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47,
		0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f
	};
	const unsigned char secret[] = "test-secret";
	Input cbc = input(ALGO_CBC, 256, iv, sizeof(iv));
	std::string token = seal(cbc, (const unsigned char *)"hello", 5,
		secret, sizeof(secret) - 1);
	check(open(token, secret, sizeof(secret) - 1).plaintext == "hello",
		"CBC roundtrip");

	std::string changed = token;
	changed[8] = (char)DTYPE_TEXT;
	expect_error(changed, secret, sizeof(secret) - 1,
		Error::AUTH_FAILED, "CBC header tamper");

	changed = token;
	changed[60] ^= 1;
	expect_error(changed, secret, sizeof(secret) - 1,
		Error::AUTH_FAILED, "CBC ciphertext tamper");

	changed = token;
	changed[28] ^= 1;
	expect_error(changed, secret, sizeof(secret) - 1,
		Error::AUTH_FAILED, "CBC tag tamper");

#ifndef WITH_OPENSSL
	std::string bad_body = cbc_body_with_bad_padding(token, secret,
		sizeof(secret) - 1);
	std::string forged = cbc_rebuild_tag(token, bad_body, secret,
		sizeof(secret) - 1);
	expect_error(forged, secret, sizeof(secret) - 1,
		Error::AUTH_FAILED, "CBC bad padding after valid HMAC");

	forged = cbc_rebuild_tag(token, std::string(15, 'x'), secret,
		sizeof(secret) - 1);
	expect_error(forged, secret, sizeof(secret) - 1,
		Error::AUTH_FAILED, "CBC body not block aligned");
#endif

	Input text = input(ALGO_CBC, 256, iv, sizeof(iv), "WINDOWS-1251", DTYPE_TEXT);
	std::string text_token = seal(text, (const unsigned char *)"hello", 5,
		secret, sizeof(secret) - 1);
	Opened opened = open(text_token, secret, sizeof(secret) - 1);
	check(opened.charset == "WINDOWS-1251", "CBC text charset");
	check(opened.dtype == DTYPE_TEXT, "CBC text dtype");

	changed = token;
	changed[9] = (char)0xff;
	expect_error(changed, secret, sizeof(secret) - 1,
		Error::BAD_CHARSET, "CBC charset too long");

	changed = token;
	changed[10] = 0;
	expect_error(changed, secret, sizeof(secret) - 1,
		Error::BAD_IV, "CBC iv length");

	changed = token;
	changed[27] = 0;
	expect_error(changed, secret, sizeof(secret) - 1,
		Error::BAD_TAG, "CBC tag length");

	changed = token;
	changed[8] = 4;
	expect_error(changed, secret, sizeof(secret) - 1,
		Error::BAD_DTYPE, "CBC dtype");

	expect_error(token.substr(0, 10), secret, sizeof(secret) - 1,
		Error::TRUNCATED, "CBC truncated header");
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

	Input gcm = input(ALGO_GCM, 256, gcm_iv, sizeof(gcm_iv));
	std::string gcm_token = seal(gcm, (const unsigned char *)plaintext,
		strlen(plaintext), secret, sizeof(secret) - 1);
	const char *gcm_expected =
		"503343010101010001000c000102030405060708090a0b"
		"1027363436248723e8b111f6f021d66bed222f4a1e5c62f758f7";
	check(hex_string(gcm_token) == gcm_expected, "P3C GCM known envelope");

	Input cbc = input(ALGO_CBC, 256, cbc_iv, sizeof(cbc_iv));
	std::string cbc_token = seal(cbc, (const unsigned char *)plaintext,
		strlen(plaintext), secret, sizeof(secret) - 1);
	const char *cbc_expected =
		"5033430102010100010010000102030405060708090a0b0c0d0e0f"
		"202d02d2bdda0e21037a20d980da5b5a11e8ecda48676a57ceee"
		"a5c8ac6c65368ed15d3d2ff095176576cd3d4db88943ed";
	check(hex_string(cbc_token) == cbc_expected, "P3C CBC known envelope");

	std::string changed = gcm_token;
	changed[8] = (char)DTYPE_TEXT; // header is authenticated
	expect_error(changed, secret, sizeof(secret) - 1,
		Error::AUTH_FAILED, "GCM header binding");

	changed = cbc_token;
	changed[28] ^= 1; // first HMAC byte
	expect_error(changed, secret, sizeof(secret) - 1,
		Error::AUTH_FAILED, "CBC tag tamper");
}

static void expect_error(const std::string &token, const unsigned char *secret,
		size_t secret_len, Error::Code code, const char *message) {
	bool threw = false;
	try {
		open(token, secret, secret_len);
	} catch(const Error &error) {
		threw = true;
		if(code != Error::OK && error.code != code) {
			fprintf(stderr, "FAIL: %s (code %d, expected %d)\n",
				message, (int)error.code, (int)code);
			failures++;
			return;
		}
	}
	check(threw, message);
}

static void test_validation() {
	const unsigned char iv[12] = {
		0x30, 0x31, 0x32, 0x33, 0x34, 0x35,
		0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b
	};
	const unsigned char secret[] = "test-secret";
	Input gcm = input(ALGO_GCM, 256, iv, sizeof(iv));
	std::string token = seal(gcm, (const unsigned char *)"x", 1,
		secret, sizeof(secret) - 1);

	std::string broken = token;
	broken[0] = 'X';
	expect_error(broken, secret, sizeof(secret) - 1, Error::BAD_MAGIC, "bad magic");
	broken = token;
	broken[3] = 2;
	expect_error(broken, secret, sizeof(secret) - 1, Error::BAD_VERSION, "bad version");
	broken = token;
	broken[4] = 3;
	expect_error(broken, secret, sizeof(secret) - 1, Error::BAD_ALGO, "bad algo");
	broken = token;
	broken[5] = 2;
	expect_error(broken, secret, sizeof(secret) - 1, Error::BAD_KDF, "bad kdf");
	broken = token;
	broken[6] = 0;
	broken[7] = 0;
	expect_error(broken, secret, sizeof(secret) - 1, Error::BAD_KEYBITS, "bad keybits");
	broken = token;
	broken[8] = 9;
	expect_error(broken, secret, sizeof(secret) - 1, Error::BAD_DTYPE, "bad dtype");
	broken = token;
	broken[9] = 1;
	expect_error(broken, secret, sizeof(secret) - 1, Error::BAD_CHARSET, "bad charset len");
	broken = token;
	broken[10] = 13;
	expect_error(broken, secret, sizeof(secret) - 1, Error::BAD_IV, "bad iv len");
	broken = token;
	broken[23] = 15;
	expect_error(broken, secret, sizeof(secret) - 1, Error::BAD_TAG, "bad tag len");
	broken = token;
	broken[broken.size() - 1] ^= 1;
	expect_error(broken, secret, sizeof(secret) - 1, Error::AUTH_FAILED, "tampered body");
	expect_error(token.substr(0, 10), secret, sizeof(secret) - 1,
		Error::TRUNCATED, "truncated header");
	expect_error(token.substr(0, token.size() - 1), secret, sizeof(secret) - 1,
		Error::AUTH_FAILED, "truncated body");
	expect_error(token + "x", secret, sizeof(secret) - 1,
		Error::AUTH_FAILED, "extra body bytes");

	bool threw = false;
	try {
		Input bad = input(ALGO_GCM, 100, iv, sizeof(iv));
		seal(bad, (const unsigned char *)"x", 1, secret, sizeof(secret) - 1);
	} catch(const Error &error) {
		threw = error.message.find("key size 100") != std::string::npos;
	}
	check(threw, "bad bits rejected with the requested size");

	threw = false;
	try {
		seal(gcm, (const unsigned char *)"x", 1, 0, 0);
	} catch(const Error &) {
		threw = true;
	}
	check(threw, "empty secret rejected");

	threw = false;
	try {
		hkdf_sha256(0, 1, 0, 0, 0, 0, 32);
	} catch(const Error &error) {
		threw = error.code == Error::BAD_INPUT;
	}
	check(threw, "HKDF null input rejected");

	threw = false;
	try {
		seal(gcm, 0, 1, secret, sizeof(secret) - 1);
	} catch(const Error &error) {
		threw = error.code == Error::BAD_INPUT;
	}
	check(threw, "null plaintext rejected");
}

static bool message_contains(Error::Code expected, const std::string &token,
		const unsigned char *secret, size_t secret_len, const char *needle,
		const char *message) {
	try {
		open(token, secret, secret_len);
	} catch(const Error &error) {
		if(error.code != expected) {
			fprintf(stderr, "FAIL: %s: wrong code %d\n", message,
				(int)error.code);
			return false;
		}
		if(error.message.find(needle) == std::string::npos) {
			fprintf(stderr, "FAIL: %s: '%s' does not contain '%s'\n",
				message, error.message.c_str(), needle);
			return false;
		}
		return true;
	}
	fprintf(stderr, "FAIL: %s: did not throw\n", message);
	return false;
}

static void test_error_messages() {
	const unsigned char iv[12] = {
		0x30, 0x31, 0x32, 0x33, 0x34, 0x35,
		0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b
	};
	const unsigned char secret[] = "test-secret";
	Input gcm = input(ALGO_GCM, 256, iv, sizeof(iv));
	std::string token = seal(gcm, (const unsigned char *)"x", 1,
		secret, sizeof(secret) - 1);

	std::string broken = token;
	broken[3] = 2;
	check(message_contains(Error::BAD_VERSION, broken, secret,
		sizeof(secret) - 1, "version 2; expected 1", "version message"),
		"version message");

	broken = token;
	broken[4] = 3;
	check(message_contains(Error::BAD_ALGO, broken, secret,
		sizeof(secret) - 1, "algorithm 3", "algo message"),
		"algo message");

	broken = token;
	broken[5] = 2;
	check(message_contains(Error::BAD_KDF, broken, secret,
		sizeof(secret) - 1, "KDF 2", "kdf message"),
		"kdf message");

	broken = token;
	broken[6] = 0;
	broken[7] = 0;
	check(message_contains(Error::BAD_KEYBITS, broken, secret,
		sizeof(secret) - 1, "key size 0; expected 128, 192 or 256",
		"keybits message"), "keybits message");

	broken = token;
	broken[8] = 9;
	check(message_contains(Error::BAD_DTYPE, broken, secret,
		sizeof(secret) - 1, "data type 9", "dtype message"),
		"dtype message");

	broken = token;
	broken[10] = 13;
	check(message_contains(Error::BAD_IV, broken, secret,
		sizeof(secret) - 1, "IV length 13; expected 12 for GCM or 16 for CBC",
		"iv message"), "iv message");

	broken = token;
	broken[23] = 15;
	check(message_contains(Error::BAD_TAG, broken, secret,
		sizeof(secret) - 1, "tag length 15; expected 16 for GCM or 32 for CBC",
		"tag message"), "tag message");

	check(message_contains(Error::TRUNCATED, token.substr(0, 10), secret,
		sizeof(secret) - 1, "truncated P3C envelope", "truncated message"),
		"truncated message");

	check(message_contains(Error::TRUNCATED, "P3C", secret,
		sizeof(secret) - 1, "need 1 more byte", "truncated byte message"),
		"truncated byte message");

	broken = token;
	broken[broken.size() - 1] ^= 1;
	check(message_contains(Error::AUTH_FAILED, broken, secret,
		sizeof(secret) - 1, AUTH_FAILED_MESSAGE, "auth message"),
		"auth message");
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
	static const char allowed[] =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
		"!@#$%^*()-_=+[]{}:;,.?";
	return c != 0 && strchr(allowed, c) != 0;
}

// deterministic LCG state for the genpassword tests
static void genpassword_random_fill(unsigned char *buffer, size_t size,
		void *context) {
	unsigned *state = (unsigned *)context;
	for(size_t i = 0; i < size; i++) {
		*state = *state * 1664525u + 1013904223u;
		buffer[i] = (unsigned char)(*state >> 24);
	}
}

static void test_genpassword() {
	const size_t lengths[] = { 8, 20, 256 };
	for(size_t i = 0; i < sizeof(lengths) / sizeof(lengths[0]); i++) {
		size_t length = lengths[i];
		unsigned state = (unsigned)(length * 17 + 1);
		std::string password = genpassword(length, genpassword_random_fill,
			&state);

		check(password.size() == length, "genpassword length");
		check(is_letter(password[0]), "genpassword first char is a letter");

		bool has_upper = false, has_lower = false, has_digit = false;
		bool has_symbol = false, alphabet_ok = true;
		for(size_t j = 0; j < password.size(); j++) {
			char c = password[j];
			if(!is_password_char(c))
				alphabet_ok = false;
			has_upper = has_upper || is_uppercase(c);
			has_lower = has_lower || is_lowercase(c);
			has_digit = has_digit || is_digit(c);
			has_symbol = has_symbol ||
				(!is_letter(c) && !is_digit(c));
		}
		check(alphabet_ok, "genpassword alphabet");
		check(has_upper, "genpassword has an uppercase letter");
		check(has_lower, "genpassword has a lowercase letter");
		check(has_digit, "genpassword has a digit");
		check(has_symbol, "genpassword has a symbol");
	}

	unsigned state1 = 1, state2 = 2;
	check(genpassword(20, genpassword_random_fill, &state1) !=
		genpassword(20, genpassword_random_fill, &state2),
		"genpassword differs between calls");

	bool threw = false;
	try {
		genpassword(7, genpassword_random_fill, &state1);
	} catch(const Error &error) {
		threw = error.code == Error::BAD_INPUT;
	}
	check(threw, "genpassword rejects too short length");

	threw = false;
	try {
		genpassword(257, genpassword_random_fill, &state1);
	} catch(const Error &error) {
		threw = error.code == Error::BAD_INPUT;
	}
	check(threw, "genpassword rejects too long length");

	threw = false;
	try {
		genpassword(20, 0, 0);
	} catch(const Error &error) {
		threw = error.code == Error::BAD_INPUT;
	}
	check(threw, "genpassword rejects null random source");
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
		const char *what, const std::string &token = std::string()) {
	check(!message.empty(), what);
	check(free_of(message, secret), what);
	check(free_of(message, plaintext), what);
	check(free_of(message, token), what);
	check(free_of(message, hex_string(secret)), what);
	check(free_of(message, hex_string(plaintext)), what);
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

	Input gcm = input(ALGO_GCM, 256, iv, sizeof(iv));
	std::string token = seal(gcm, (const unsigned char *)plaintext.data(),
		plaintext.size(), (const unsigned char *)secret.data(), secret.size());
	Input cbc = input(ALGO_CBC, 256, cbc_iv, sizeof(cbc_iv));
	std::string cbc_token = seal(cbc, (const unsigned char *)plaintext.data(),
		plaintext.size(), (const unsigned char *)secret.data(), secret.size());

	std::string broken = token;
	broken[broken.size() - 1] ^= 1;
	std::string message = open_error_text(broken, secret);
	check_message_is_data_free(message, secret, plaintext, "tampered GCM body",
		token);
	check(message == AUTH_FAILED_MESSAGE,
		"tampered GCM body message is generic");

	broken = cbc_token;
	broken[28] ^= 1; // first byte of the CBC HMAC tag
	message = open_error_text(broken, secret);
	check_message_is_data_free(message, secret, plaintext, "tampered CBC tag",
		cbc_token);
	check(message == AUTH_FAILED_MESSAGE,
		"tampered CBC tag message is generic");

	check_message_is_data_free(open_error_text(token.substr(0, 10), secret),
		secret, plaintext, "truncated envelope", token);
	check_message_is_data_free(open_error_text(token, "wrong-secret"),
		secret, plaintext, "wrong secret", token);

	broken = token;
	broken[1] = 'X';
	check_message_is_data_free(open_error_text(broken, secret), secret,
		plaintext, "bad magic", token);

	broken = token;
	broken[3] = 2;
	check_message_is_data_free(open_error_text(broken, secret), secret,
		plaintext, "bad version", token);

	check_message_is_data_free(seal_error_text(gcm, plaintext, ""), secret,
		plaintext, "empty secret");
	Input bad = input(ALGO_GCM, 100, iv, sizeof(iv));
	check_message_is_data_free(seal_error_text(bad, plaintext, secret), secret,
		plaintext, "bad key size");
	bad = input(ALGO_GCM, 256, iv, 5);
	check_message_is_data_free(seal_error_text(bad, plaintext, secret), secret,
		plaintext, "bad IV length");
	bad = input(ALGO_GCM, 256, iv, sizeof(iv), "WINDOWS-1251", DTYPE_BINARY);
	check_message_is_data_free(seal_error_text(bad, plaintext, secret), secret,
		plaintext, "binary with charset");

	check_message_is_data_free(cbc_encrypt_error_text("short", plaintext),
		"short", plaintext, "legacy key length");
	check_message_is_data_free(cbc_decrypt_error_text(
		"short", "0123456789abcdef"), "short", plaintext,
		"legacy decrypt key length", "0123456789abcdef");
	check_message_is_data_free(cbc_decrypt_error_text(
		"0123456789abcdef", "not-a-block"), "0123456789abcdef", plaintext,
		"legacy ciphertext length");
	std::string bad_padding(16, '\0');
	check_message_is_data_free(
		cbc_decrypt_error_text("0123456789abcdef", bad_padding),
		"0123456789abcdef", plaintext, "legacy bad padding", bad_padding);

	bool threw = false;
	try {
		genpassword(7, genpassword_random_fill, 0);
	} catch(const Error &error) {
		threw = true;
		check_message_is_data_free(error.message, secret, plaintext,
			"genpassword length message");
	}
	check(threw, "genpassword length message is raised");

	threw = false;
	try {
		hkdf_sha256((const unsigned char *)secret.data(), secret.size(),
			0, 0, 0, 0, 255 * 32 + 1); // beyond the HKDF block limit
	} catch(const Error &error) {
		threw = true;
		check_message_is_data_free(error.message, secret, plaintext,
			"hkdf output length message");
	}
	check(threw, "hkdf output length message is raised");

	threw = false;
	try {
		hkdf_sha256(0, secret.size(), 0, 0, 0, 0, 32);
	} catch(const Error &error) {
		threw = true;
		check_message_is_data_free(error.message, secret, plaintext,
			"hkdf null buffer message");
	}
	check(threw, "hkdf null buffer message is raised");
}

int main() {
	test_hkdf_rfc5869();
	test_roundtrip();
	test_empty_and_padding();
	test_header_and_charset();
#ifndef WITH_OPENSSL
	test_nist_gcm();
	test_nist_cbc();
#endif
	test_base64url();
	test_cbc_etm();
	test_known_envelopes();
	test_validation();
	test_error_messages();
	test_errors_carry_no_data();
	test_genpassword();
	if(failures) {
		fprintf(stderr, "%d test(s) failed\n", failures);
		return 1;
	}
	printf("apus/crypto unit tests: OK\n");
	return 0;
}
