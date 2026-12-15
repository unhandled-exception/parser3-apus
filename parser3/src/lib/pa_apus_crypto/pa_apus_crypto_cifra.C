/** @file
	Parser: cifra implementation of the pa_apus_crypto backend seam.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "pa_apus_crypto.h"
#include "pa_apus_crypto_backend.h"

#include <string.h>

extern "C" {
#include "aes.h"
#include "hmac.h"
#include "modes.h"
#include "sha2.h"
}

namespace pa_apus_crypto {
namespace backend {

static const size_t SHA256_LEN = 32;

std::string hmac_sha256(const unsigned char *key, size_t key_len,
		const unsigned char *data, size_t data_len) {
	unsigned char out[SHA256_LEN];
	ScopedWipeBytes out_guard(out, sizeof(out));
	cf_hmac(key, key_len, data, data_len, out, &cf_sha256);
	return std::string((const char *)out, SHA256_LEN);
}

std::string hkdf_sha256(const unsigned char *secret, size_t secret_len,
		const unsigned char *salt, size_t salt_len,
		const unsigned char *info, size_t info_len, size_t output_len) {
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

void gcm_encrypt(const unsigned char *key, size_t key_len,
		const unsigned char *plaintext, size_t plaintext_len,
		const unsigned char *aad, size_t aad_len,
		const unsigned char *nonce, size_t nonce_len,
		unsigned char *ciphertext, unsigned char *tag, size_t tag_len) {
	cf_aes_context aes;
	cf_aes_init(&aes, (const uint8_t *)key, key_len);
	unsigned char empty_sink = 0;
	cf_gcm_encrypt(&cf_aes, &aes,
		plaintext ? plaintext : (const unsigned char *)"", plaintext_len,
		(const uint8_t *)aad, aad_len,
		nonce, nonce_len,
		ciphertext ? ciphertext : &empty_sink, tag, tag_len);
	cf_aes_finish(&aes);
}

bool gcm_decrypt(const unsigned char *key, size_t key_len,
		const unsigned char *ciphertext, size_t ciphertext_len,
		const unsigned char *aad, size_t aad_len,
		const unsigned char *nonce, size_t nonce_len,
		const unsigned char *tag, size_t tag_len,
		unsigned char *plaintext) {
	cf_aes_context aes;
	cf_aes_init(&aes, (const uint8_t *)key, key_len);
	unsigned char empty_sink = 0;
	int result = cf_gcm_decrypt(&cf_aes, &aes,
		ciphertext ? ciphertext : (const unsigned char *)"", ciphertext_len,
		(const uint8_t *)aad, aad_len,
		nonce, nonce_len,
		(const uint8_t *)tag, tag_len,
		plaintext ? plaintext : &empty_sink);
	cf_aes_finish(&aes);
	return result == 0;
}

void cbc_encrypt(const unsigned char *key, size_t key_len,
		const unsigned char *iv, const unsigned char *plaintext,
		unsigned char *ciphertext, size_t size) {
	cf_aes_context aes;
	cf_aes_init(&aes, (const uint8_t *)key, key_len);
	cf_cbc cbc;
	cf_cbc_init(&cbc, &cf_aes, &aes, (const uint8_t *)iv);
	cf_cbc_encrypt(&cbc, (const uint8_t *)plaintext,
		(uint8_t *)ciphertext, size / AES_BLOCKSZ);
	cf_aes_finish(&aes);
}

void cbc_decrypt(const unsigned char *key, size_t key_len,
		const unsigned char *iv, const unsigned char *ciphertext,
		unsigned char *plaintext, size_t size) {
	cf_aes_context aes;
	cf_aes_init(&aes, (const uint8_t *)key, key_len);
	cf_cbc cbc;
	cf_cbc_init(&cbc, &cf_aes, &aes, (const uint8_t *)iv);
	cf_cbc_decrypt(&cbc, (const uint8_t *)ciphertext,
		(uint8_t *)plaintext, size / AES_BLOCKSZ);
	cf_aes_finish(&aes);
}

} // namespace backend
} // namespace pa_apus_crypto
