#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include <string>

extern "C" {
#include "aes.h"
#include "modes.h"
}

static int failures = 0;

static void check(bool condition, const char *message) {
	if(!condition) {
		fprintf(stderr, "FAIL: %s\n", message);
		failures++;
	}
}

static std::string hex_string(const std::string &value) {
	std::string result;
	char hex[3];
	for(size_t i = 0; i < value.size(); i++) {
		snprintf(hex, sizeof(hex), "%02x", (unsigned char)value[i]);
		result += hex;
	}
	return result;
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


int main() {
	test_nist_gcm();
	test_nist_cbc();
	if(failures) {
		fprintf(stderr, "%d test(s) failed\n", failures);
		return 1;
	}
	printf("cifra primitive tests: OK\n");
	return 0;
}
