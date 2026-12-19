/** @file
	Parser: OpenSSL primitives for pa_apus_crypto.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_APUS_CRYPTO_OPENSSL_H
#define PA_APUS_CRYPTO_OPENSSL_H

#include <cstddef>
#include <string>
#include <string_view>

namespace pa_apus_crypto {
namespace openssl {

/** Internal OpenSSL failures are reported by throwing pa_apus_crypto::Error
	(declared in pa_apus_crypto.h) with a static message. */

/** Constant-time comparison via CRYPTO_memcmp. */
bool constant_time_equal(const void *a, const void *b, std::size_t size) noexcept;

/** HKDF-SHA256 (RFC 5869). Inputs are validated by the public layer; salt
	may be null/empty (treated as HashLen zero bytes), secret/info may be null
	with zero length. output_len must be 1..255*32. */
std::string hkdf_sha256(const unsigned char *secret, std::size_t secret_len,
	const unsigned char *salt, std::size_t salt_len,
	const unsigned char *info, std::size_t info_len,
	std::size_t output_len);

/** HMAC-SHA256 по двум последовательным частям данных. Возвращает 32-байтовый
	дайджест. */
std::string hmac_sha256(const unsigned char *key, std::size_t key_len,
	std::string_view first_part, std::string_view second_part);

/** AES-GCM encrypt. Writes plaintext_len bytes to ciphertext and tag_len
	bytes to tag. */
void gcm_encrypt(const unsigned char *key, std::size_t key_len,
	const unsigned char *plaintext, std::size_t plaintext_len,
	const unsigned char *aad, std::size_t aad_len,
	const unsigned char *nonce, std::size_t nonce_len,
	unsigned char *ciphertext, unsigned char *tag, std::size_t tag_len);

/** AES-GCM decrypt. Returns false when authentication fails; other failures
	are reported via Error. */
bool gcm_decrypt(const unsigned char *key, std::size_t key_len,
	const unsigned char *ciphertext, std::size_t ciphertext_len,
	const unsigned char *aad, std::size_t aad_len,
	const unsigned char *nonce, std::size_t nonce_len,
	const unsigned char *tag, std::size_t tag_len,
	unsigned char *plaintext);

/** AES-CBC encrypt/decrypt raw blocks (size must be a multiple of 16 bytes).
	Padding is handled by the envelope layer. */
void cbc_encrypt(const unsigned char *key, std::size_t key_len,
	const unsigned char *iv, const unsigned char *plaintext,
	unsigned char *ciphertext, std::size_t size);
void cbc_decrypt(const unsigned char *key, std::size_t key_len,
	const unsigned char *iv, const unsigned char *ciphertext,
	unsigned char *plaintext, std::size_t size);

} // namespace openssl
} // namespace pa_apus_crypto

#endif
