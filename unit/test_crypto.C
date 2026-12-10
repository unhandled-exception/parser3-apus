#include "pa_crypto.h"
extern "C" {
#include "aes.h"
#include "modes.h"
}

#include <stdio.h>
#include <string.h>
#include <string>

using namespace pa_crypto;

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
	} catch(const Error &) {
		threw = true;
	}
	check(threw, "bad bits rejected");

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

int main() {
	test_hkdf_rfc5869();
	test_roundtrip();
	test_empty_and_padding();
	test_header_and_charset();
	test_nist_gcm();
	test_known_envelopes();
	test_validation();
	if(failures) {
		fprintf(stderr, "%d test(s) failed\n", failures);
		return 1;
	}
	printf("crypto unit tests: OK\n");
	return 0;
}
