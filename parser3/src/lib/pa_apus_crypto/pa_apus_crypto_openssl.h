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

/** Argon2id via OpenSSL EVP_KDF ("ARGON2ID"), version 0x13, threads=1,
	lanes=p. Optional secret/ad are intended for known-answer tests and the
	RFC 9106 vectors; production callers pass null/0. Throws Error with a
	static message on OpenSSL failure. */
std::string argon2id_hash(const unsigned char *password,
	std::size_t password_len, const unsigned char *salt,
	std::size_t salt_len, unsigned m_kib, unsigned iterations,
	unsigned lanes, std::size_t hash_len,
	const unsigned char *secret = nullptr, std::size_t secret_len = 0,
	const unsigned char *ad = nullptr, std::size_t ad_len = 0);

/** HMAC-SHA256 по двум последовательным частям данных. Возвращает 32-байтовый
	дайджест. */
std::string hmac_sha256(const unsigned char *key, std::size_t key_len,
	std::string_view first_part, std::string_view second_part);

/** Дайджест через EVP_MD_fetch(md_name). При неверном вводе или ошибке
	OpenSSL бросает Error со статическим сообщением. */
std::string digest(const char *md_name,
	const unsigned char *data, std::size_t data_len);

/** HMAC по RFC 2104 по data с ключом key через EVP_MD_fetch(md_name);
	работает с дайджестами default-провайдера и со Стрибогом из gostprov
	без EVP_MAC. При неверном вводе или ошибке OpenSSL бросает Error
	со статическим сообщением. */
std::string hmac(const char *md_name,
	const unsigned char *key, std::size_t key_len,
	const unsigned char *data, std::size_t data_len);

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

/** Load the vendored GOST provider from search_dir and verify that
	Kuznyechik-MGM and the Streebog digests are available. Production resolves
	search_dir from the executable directory; exposed for tests. Never throws;
	clears the OpenSSL error stack on failure. */
bool gost_provider_load(const char *search_dir) noexcept;
bool gost_provider_available() noexcept;

/** Kuznyechik-MGM encrypt/decrypt via the GOST provider. Header metadata is
	passed as AAD. Decrypt returns false when authentication fails; provider
	failures throw Error with a static message. */
void mgm_encrypt(const unsigned char *key, std::size_t key_len,
	const unsigned char *plaintext, std::size_t plaintext_len,
	const unsigned char *aad, std::size_t aad_len,
	const unsigned char *nonce, std::size_t nonce_len,
	unsigned char *ciphertext, unsigned char *tag, std::size_t tag_len);
bool mgm_decrypt(const unsigned char *key, std::size_t key_len,
	const unsigned char *ciphertext, std::size_t ciphertext_len,
	const unsigned char *aad, std::size_t aad_len,
	const unsigned char *nonce, std::size_t nonce_len,
	const unsigned char *tag, std::size_t tag_len,
	unsigned char *plaintext);

} // namespace openssl
} // namespace pa_apus_crypto

#endif
