/** @file
	Parser: OpenSSL primitives for pa_apus_crypto.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "pa_apus_crypto.h"
#include "pa_apus_crypto_openssl.h"

#include <array>
#include <climits>
#include <cstring>

#include <openssl/core_names.h>
#include <openssl/crypto.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/kdf.h>
#include <openssl/params.h>
#include <openssl/rand.h>

namespace pa_apus_crypto {

namespace openssl {

namespace {

constexpr char CIPHER_FAILED[] = "OpenSSL cipher operation failed";
constexpr char MAC_FAILED[] = "OpenSSL HMAC-SHA256 operation failed";
constexpr char KDF_FAILED[] = "OpenSSL HKDF-SHA256 operation failed";
constexpr char ARGON2_FAILED[] = "OpenSSL Argon2id operation failed";

void clear_errors() noexcept {
	ERR_clear_error();
}

[[noreturn]] void openssl_fail(const char *message) {
	clear_errors();
	throw Error(Error::Code::BACKEND_FAILED, message);
}

template <typename T, void (*Release)(T *)>
class OpenSslHandle {
public:
	explicit OpenSslHandle(T *avalue) noexcept: value(avalue) {}
	~OpenSslHandle() noexcept { if(value) Release(value); }
	OpenSslHandle(const OpenSslHandle &) = delete;
	OpenSslHandle &operator=(const OpenSslHandle &) = delete;
	T *get() const noexcept { return value; }
private:
	T *value;
};

using CipherHandle = OpenSslHandle<EVP_CIPHER, EVP_CIPHER_free>;
using CipherContext = OpenSslHandle<EVP_CIPHER_CTX, EVP_CIPHER_CTX_free>;
using MacHandle = OpenSslHandle<EVP_MAC, EVP_MAC_free>;
using MacContext = OpenSslHandle<EVP_MAC_CTX, EVP_MAC_CTX_free>;
using KdfHandle = OpenSslHandle<EVP_KDF, EVP_KDF_free>;
using KdfContext = OpenSslHandle<EVP_KDF_CTX, EVP_KDF_CTX_free>;

const char *aes_cipher_name(std::size_t key_len, bool gcm) noexcept {
	switch(key_len) {
	case 16:
		return gcm ? "AES-128-GCM" : "AES-128-CBC";
	case 24:
		return gcm ? "AES-192-GCM" : "AES-192-CBC";
	case 32:
		return gcm ? "AES-256-GCM" : "AES-256-CBC";
	default:
		return nullptr;
	}
}

EVP_CIPHER *fetch_aes_cipher(std::size_t key_len, bool gcm) noexcept {
	const char *name = aes_cipher_name(key_len, gcm);
	if(!name)
		return nullptr;
	return EVP_CIPHER_fetch(nullptr, name, nullptr);
}

} // namespace

bool constant_time_equal(const void *a, const void *b, std::size_t size) noexcept {
	return CRYPTO_memcmp(a, b, size) == 0;
}

std::string hmac_sha256(const unsigned char *key, std::size_t key_len,
		std::string_view first_part, std::string_view second_part) {
	if((!key && key_len)
			|| (!first_part.data() && first_part.size())
			|| (!second_part.data() && second_part.size()))
		openssl_fail(MAC_FAILED);

	MacHandle mac(EVP_MAC_fetch(nullptr, "HMAC", nullptr));
	if(!mac.get())
		openssl_fail(MAC_FAILED);
	MacContext ctx(EVP_MAC_CTX_new(mac.get()));
	if(!ctx.get())
		openssl_fail(MAC_FAILED);

	std::array<OSSL_PARAM, 2> params{};
	params[0] = OSSL_PARAM_construct_utf8_string(
		OSSL_MAC_PARAM_DIGEST, const_cast<char *>("SHA256"), 0);
	params[1] = OSSL_PARAM_construct_end();
	if(!EVP_MAC_init(ctx.get(), key ? key : (const unsigned char *)"",
			key_len, params.data()))
		openssl_fail(MAC_FAILED);
	if(first_part.size() && !EVP_MAC_update(ctx.get(),
			(const unsigned char *)first_part.data(), first_part.size()))
		openssl_fail(MAC_FAILED);
	if(second_part.size() && !EVP_MAC_update(ctx.get(),
			(const unsigned char *)second_part.data(), second_part.size()))
		openssl_fail(MAC_FAILED);

	std::array<unsigned char, SHA256_BYTES> out{};
	ScopedWipeBytes out_guard(out.data(), out.size());
	std::size_t out_len = 0;
	if(!EVP_MAC_final(ctx.get(), out.data(), &out_len, out.size())
			|| out_len != SHA256_BYTES)
		openssl_fail(MAC_FAILED);
	return std::string((const char *)out.data(), out_len);
}

std::string argon2id_hash(const unsigned char *password,
		std::size_t password_len, const unsigned char *salt,
		std::size_t salt_len, unsigned m_kib, unsigned iterations,
		unsigned lanes, std::size_t hash_len,
		const unsigned char *secret, std::size_t secret_len,
		const unsigned char *ad, std::size_t ad_len) {
	if((!password && password_len) || (!salt && salt_len)
			|| (!secret && secret_len) || (!ad && ad_len))
		openssl_fail(ARGON2_FAILED);
	if(hash_len > static_cast<std::size_t>(INT_MAX))
		openssl_fail(ARGON2_FAILED);

	KdfHandle kdf(EVP_KDF_fetch(nullptr, "ARGON2ID", nullptr));
	if(!kdf.get())
		openssl_fail(ARGON2_FAILED);
	KdfContext ctx(EVP_KDF_CTX_new(kdf.get()));
	if(!ctx.get())
		openssl_fail(ARGON2_FAILED);

	const unsigned char *empty = (const unsigned char *)"";
	unsigned version = 19;
	unsigned threads = 1;
	std::array<OSSL_PARAM, 10> params{};
	params[0] = OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_PASSWORD,
		const_cast<unsigned char *>(password ? password : empty), password_len);
	params[1] = OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_SALT,
		const_cast<unsigned char *>(salt ? salt : empty), salt_len);
	params[2] = OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_SECRET,
		const_cast<unsigned char *>(secret ? secret : empty), secret_len);
	params[3] = OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_ARGON2_AD,
		const_cast<unsigned char *>(ad ? ad : empty), ad_len);
	params[4] = OSSL_PARAM_construct_uint(OSSL_KDF_PARAM_ARGON2_LANES, &lanes);
	params[5] = OSSL_PARAM_construct_uint(OSSL_KDF_PARAM_ITER, &iterations);
	params[6] = OSSL_PARAM_construct_uint(OSSL_KDF_PARAM_ARGON2_MEMCOST,
		&m_kib);
	params[7] = OSSL_PARAM_construct_uint(OSSL_KDF_PARAM_ARGON2_VERSION,
		&version);
	params[8] = OSSL_PARAM_construct_uint(OSSL_KDF_PARAM_THREADS, &threads);
	params[9] = OSSL_PARAM_construct_end();

	std::string result(hash_len, '\0');
	if(!EVP_KDF_derive(ctx.get(), (unsigned char *)result.data(), hash_len,
			params.data())) {
		wipe(result);
		openssl_fail(ARGON2_FAILED);
	}
	return result;
}

std::string hkdf_sha256(const unsigned char *secret, std::size_t secret_len,
		const unsigned char *salt, std::size_t salt_len,
		const unsigned char *info, std::size_t info_len, std::size_t output_len) {
	if((!secret && secret_len) || (!salt && salt_len) || (!info && info_len))
		openssl_fail(KDF_FAILED);
	if(output_len == 0)
		return std::string();

	std::array<unsigned char, SHA256_BYTES> zero_salt{};
	if(!salt || salt_len == 0) {
		salt = zero_salt.data();
		salt_len = zero_salt.size();
	}

	KdfHandle kdf(EVP_KDF_fetch(nullptr, "HKDF", nullptr));
	if(!kdf.get())
		openssl_fail(KDF_FAILED);
	KdfContext ctx(EVP_KDF_CTX_new(kdf.get()));
	if(!ctx.get())
		openssl_fail(KDF_FAILED);

	std::array<OSSL_PARAM, 5> params{};
	params[0] = OSSL_PARAM_construct_utf8_string(
		OSSL_KDF_PARAM_DIGEST, const_cast<char *>("SHA256"), 0);
	params[1] = OSSL_PARAM_construct_octet_string(
		OSSL_KDF_PARAM_KEY,
		const_cast<unsigned char *>(secret ? secret : (const unsigned char *)""),
		secret_len);
	params[2] = OSSL_PARAM_construct_octet_string(
		OSSL_KDF_PARAM_SALT, const_cast<unsigned char *>(salt), salt_len);
	params[3] = OSSL_PARAM_construct_octet_string(
		OSSL_KDF_PARAM_INFO,
		const_cast<unsigned char *>(info ? info : (const unsigned char *)""),
		info_len);
	params[4] = OSSL_PARAM_construct_end();

	std::string result(output_len, '\0');
	if(!EVP_KDF_derive(ctx.get(), (unsigned char *)result.data(), output_len,
			params.data())) {
		wipe(result);
		openssl_fail(KDF_FAILED);
	}
	return result;
}

void gcm_encrypt(const unsigned char *key, std::size_t key_len,
		const unsigned char *plaintext, std::size_t plaintext_len,
		const unsigned char *aad, std::size_t aad_len,
		const unsigned char *nonce, std::size_t nonce_len,
		unsigned char *ciphertext, unsigned char *tag, std::size_t tag_len) {
	if(plaintext_len > (std::size_t)INT_MAX || aad_len > (std::size_t)INT_MAX
			|| nonce_len > (std::size_t)INT_MAX || tag_len > (std::size_t)INT_MAX
			|| (plaintext_len && !plaintext) || (aad_len && !aad)
			|| !nonce || (plaintext_len && !ciphertext) || !tag)
		openssl_fail(CIPHER_FAILED);

	CipherHandle cipher(fetch_aes_cipher(key_len, true));
	CipherContext ctx(EVP_CIPHER_CTX_new());
	if(!cipher.get() || !ctx.get()
			|| !EVP_EncryptInit_ex2(ctx.get(), cipher.get(), nullptr, nullptr, nullptr)
			|| !EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_SET_IVLEN,
				(int)nonce_len, nullptr)
			|| !EVP_EncryptInit_ex2(ctx.get(), nullptr, key, nonce, nullptr))
		openssl_fail(CIPHER_FAILED);

	int out_len = 0;
	if(aad_len && !EVP_EncryptUpdate(ctx.get(), nullptr, &out_len, aad,
			(int)aad_len))
		openssl_fail(CIPHER_FAILED);
	int written = 0;
	unsigned char empty_sink = 0;
	if(plaintext_len && !EVP_EncryptUpdate(ctx.get(), ciphertext, &written,
			plaintext, (int)plaintext_len))
		openssl_fail(CIPHER_FAILED);
	int final_len = 0;
	unsigned char *out = ciphertext ? ciphertext + written : &empty_sink;
	if(!EVP_EncryptFinal_ex(ctx.get(), out, &final_len)
			|| (std::size_t)written + (std::size_t)final_len != plaintext_len)
		openssl_fail(CIPHER_FAILED);
	if(!EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_GET_TAG, (int)tag_len, tag))
		openssl_fail(CIPHER_FAILED);
}

bool gcm_decrypt(const unsigned char *key, std::size_t key_len,
		const unsigned char *ciphertext, std::size_t ciphertext_len,
		const unsigned char *aad, std::size_t aad_len,
		const unsigned char *nonce, std::size_t nonce_len,
		const unsigned char *tag, std::size_t tag_len,
		unsigned char *plaintext) {
	if(ciphertext_len > (std::size_t)INT_MAX || aad_len > (std::size_t)INT_MAX
			|| nonce_len > (std::size_t)INT_MAX || tag_len > (std::size_t)INT_MAX
			|| (ciphertext_len && !ciphertext) || (aad_len && !aad)
			|| !nonce || !tag || (ciphertext_len && !plaintext))
		openssl_fail(CIPHER_FAILED);

	CipherHandle cipher(fetch_aes_cipher(key_len, true));
	CipherContext ctx(EVP_CIPHER_CTX_new());
	if(!cipher.get() || !ctx.get()
			|| !EVP_DecryptInit_ex2(ctx.get(), cipher.get(), nullptr, nullptr, nullptr)
			|| !EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_SET_IVLEN,
				(int)nonce_len, nullptr)
			|| !EVP_DecryptInit_ex2(ctx.get(), nullptr, key, nonce, nullptr))
		openssl_fail(CIPHER_FAILED);

	int out_len = 0;
	if(aad_len && !EVP_DecryptUpdate(ctx.get(), nullptr, &out_len, aad,
			(int)aad_len))
		openssl_fail(CIPHER_FAILED);
	int written = 0;
	unsigned char empty_sink = 0;
	if(ciphertext_len && !EVP_DecryptUpdate(ctx.get(), plaintext, &written,
			ciphertext, (int)ciphertext_len))
		openssl_fail(CIPHER_FAILED);
	if(!EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_SET_TAG, (int)tag_len,
			const_cast<unsigned char *>(tag)))
		openssl_fail(CIPHER_FAILED);
	int final_len = 0;
	unsigned char *out = plaintext ? plaintext + written : &empty_sink;
	if(!EVP_DecryptFinal_ex(ctx.get(), out, &final_len)
			|| (std::size_t)written + (std::size_t)final_len != ciphertext_len) {
		clear_errors();
		return false;
	}
	return true;
}

void cbc_encrypt(const unsigned char *key, std::size_t key_len,
		const unsigned char *iv, const unsigned char *plaintext,
		unsigned char *ciphertext, std::size_t size) {
	if(size % CBC_IV_BYTES != 0 || size > (std::size_t)INT_MAX || !iv
			|| (size && (!plaintext || !ciphertext)))
		openssl_fail(CIPHER_FAILED);

	CipherHandle cipher(fetch_aes_cipher(key_len, false));
	CipherContext ctx(EVP_CIPHER_CTX_new());
	if(!cipher.get() || !ctx.get()
			|| !EVP_EncryptInit_ex2(ctx.get(), cipher.get(), key, iv, nullptr)
			|| !EVP_CIPHER_CTX_set_padding(ctx.get(), 0))
		openssl_fail(CIPHER_FAILED);

	int written = 0;
	if(size && !EVP_EncryptUpdate(ctx.get(), ciphertext, &written,
			plaintext, (int)size))
		openssl_fail(CIPHER_FAILED);
	int final_len = 0;
	unsigned char empty_sink = 0;
	unsigned char *out = ciphertext ? ciphertext + written : &empty_sink;
	if(!EVP_EncryptFinal_ex(ctx.get(), out, &final_len)
			|| (std::size_t)written + (std::size_t)final_len != size)
		openssl_fail(CIPHER_FAILED);
}

void cbc_decrypt(const unsigned char *key, std::size_t key_len,
		const unsigned char *iv, const unsigned char *ciphertext,
		unsigned char *plaintext, std::size_t size) {
	if(size % CBC_IV_BYTES != 0 || size > (std::size_t)INT_MAX || !iv
			|| (size && (!ciphertext || !plaintext)))
		openssl_fail(CIPHER_FAILED);

	CipherHandle cipher(fetch_aes_cipher(key_len, false));
	CipherContext ctx(EVP_CIPHER_CTX_new());
	if(!cipher.get() || !ctx.get()
			|| !EVP_DecryptInit_ex2(ctx.get(), cipher.get(), key, iv, nullptr)
			|| !EVP_CIPHER_CTX_set_padding(ctx.get(), 0))
		openssl_fail(CIPHER_FAILED);

	int written = 0;
	if(size && !EVP_DecryptUpdate(ctx.get(), plaintext, &written,
			ciphertext, (int)size))
		openssl_fail(CIPHER_FAILED);
	int final_len = 0;
	unsigned char empty_sink = 0;
	unsigned char *out = plaintext ? plaintext + written : &empty_sink;
	if(!EVP_DecryptFinal_ex(ctx.get(), out, &final_len)
			|| (std::size_t)written + (std::size_t)final_len != size)
		openssl_fail(CIPHER_FAILED);
}

} // namespace openssl

namespace {

constexpr char RANDOM_FAILED[] = "OpenSSL random generation failed";
using RandFunction = int (*)(unsigned char *, int);

[[noreturn]] void fail_random() {
	ERR_clear_error();
	throw Error(Error::Code::BACKEND_FAILED, RANDOM_FAILED);
}

void fill_random(unsigned char *buffer, std::size_t size, RandFunction function) {
	if(size > static_cast<std::size_t>(INT_MAX) || (size && !buffer))
		fail_random();
	if(function(buffer, static_cast<int>(size)) != 1)
		fail_random();
}

} // namespace

void random_bytes(unsigned char *buffer, std::size_t size) {
	fill_random(buffer, size, RAND_bytes);
}

void random_private_bytes(unsigned char *buffer, std::size_t size) {
	fill_random(buffer, size, RAND_priv_bytes);
}

void cleanse_bytes(void *data, std::size_t size) noexcept {
	if(size)
		OPENSSL_cleanse(data, size);
}

const char *openssl_version() noexcept {
	return ::OpenSSL_version(OPENSSL_VERSION);
}

} // namespace pa_apus_crypto
