/** @file
	Parser: OpenSSL primitives for pa_apus_crypto.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_APUS_CRYPTO_OPENSSL_H
#define PA_APUS_CRYPTO_OPENSSL_H

#include <stddef.h>
#include <string>

namespace pa_apus_crypto {
namespace openssl {

/** Internal OpenSSL failures are reported by throwing pa_apus_crypto::Error
	(declared in pa_apus_crypto.h) with a static message. */

/** RAND_bytes/RAND_priv_bytes wrappers. Return false and clear the OpenSSL
	error queue when OpenSSL rejects the request. */
bool random_bytes(unsigned char *buffer, size_t size);
bool random_private_bytes(unsigned char *buffer, size_t size);

/** Constant-time comparison via CRYPTO_memcmp. */
bool constant_time_equal(const void *a, const void *b, size_t size);

/** Best-effort zeroing via OPENSSL_cleanse. */
void cleanse(void *data, size_t size);

/** HKDF-SHA256 (RFC 5869). Inputs are validated by the public layer; salt
	may be null/empty (treated as HashLen zero bytes), secret/info may be null
	with zero length. output_len must be 1..255*32. */
std::string hkdf_sha256(const unsigned char *secret, size_t secret_len,
	const unsigned char *salt, size_t salt_len,
	const unsigned char *info, size_t info_len, size_t output_len);

/** HMAC-SHA256. Returns a 32-byte digest. */
std::string hmac_sha256(const unsigned char *key, size_t key_len,
	const unsigned char *data, size_t data_len);

/** AES-GCM encrypt. Writes plaintext_len bytes to ciphertext and tag_len
	bytes to tag. */
void gcm_encrypt(const unsigned char *key, size_t key_len,
	const unsigned char *plaintext, size_t plaintext_len,
	const unsigned char *aad, size_t aad_len,
	const unsigned char *nonce, size_t nonce_len,
	unsigned char *ciphertext, unsigned char *tag, size_t tag_len);

/** AES-GCM decrypt. Returns false when authentication fails; other failures
	are reported via Error. */
bool gcm_decrypt(const unsigned char *key, size_t key_len,
	const unsigned char *ciphertext, size_t ciphertext_len,
	const unsigned char *aad, size_t aad_len,
	const unsigned char *nonce, size_t nonce_len,
	const unsigned char *tag, size_t tag_len,
	unsigned char *plaintext);

/** AES-CBC encrypt/decrypt raw blocks (size must be a multiple of 16 bytes).
	Padding is handled by the envelope layer. */
void cbc_encrypt(const unsigned char *key, size_t key_len,
	const unsigned char *iv, const unsigned char *plaintext,
	unsigned char *ciphertext, size_t size);
void cbc_decrypt(const unsigned char *key, size_t key_len,
	const unsigned char *iv, const unsigned char *ciphertext,
	unsigned char *plaintext, size_t size);

} // namespace openssl
} // namespace pa_apus_crypto

#endif
