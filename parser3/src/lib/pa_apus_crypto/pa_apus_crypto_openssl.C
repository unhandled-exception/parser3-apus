/** @file
	Parser: OpenSSL primitives for pa_apus_crypto.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "pa_apus_crypto.h"
#include "pa_apus_crypto_openssl.h"

#include <limits.h>
#include <string.h>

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

static const size_t SHA256_LEN = 32;
static const char CIPHER_FAILED[] = "OpenSSL cipher operation failed";
static const char MAC_FAILED[] = "OpenSSL HMAC-SHA256 operation failed";
static const char KDF_FAILED[] = "OpenSSL HKDF-SHA256 operation failed";

void clear_errors() {
	ERR_clear_error();
}

void openssl_fail(const char *message) {
	clear_errors();
	throw Error(Error::BACKEND_FAILED, message);
}

template <typename T, void (*Release)(T *)>
class OpenSslHandle {
public:
	explicit OpenSslHandle(T *avalue): value(avalue) {}
	~OpenSslHandle() { if(value) Release(value); }
	T *get() const { return value; }
private:
	OpenSslHandle(const OpenSslHandle &);
	OpenSslHandle &operator=(const OpenSslHandle &);
	T *value;
};

typedef OpenSslHandle<EVP_CIPHER, EVP_CIPHER_free> CipherHandle;
typedef OpenSslHandle<EVP_CIPHER_CTX, EVP_CIPHER_CTX_free> CipherContext;
typedef OpenSslHandle<EVP_MAC, EVP_MAC_free> MacHandle;
typedef OpenSslHandle<EVP_MAC_CTX, EVP_MAC_CTX_free> MacContext;
typedef OpenSslHandle<EVP_KDF, EVP_KDF_free> KdfHandle;
typedef OpenSslHandle<EVP_KDF_CTX, EVP_KDF_CTX_free> KdfContext;
typedef OpenSslHandle<EVP_MD, EVP_MD_free> MdHandle;

const char *aes_cipher_name(size_t key_len, bool gcm) {
	switch(key_len) {
	case 16:
		return gcm ? "AES-128-GCM" : "AES-128-CBC";
	case 24:
		return gcm ? "AES-192-GCM" : "AES-192-CBC";
	case 32:
		return gcm ? "AES-256-GCM" : "AES-256-CBC";
	default:
		return 0;
	}
}

EVP_CIPHER *fetch_aes_cipher(size_t key_len, bool gcm) {
	const char *name = aes_cipher_name(key_len, gcm);
	if(!name)
		return 0;
	return EVP_CIPHER_fetch(0, name, 0);
}

} // namespace

bool constant_time_equal(const void *a, const void *b, size_t size) {
	return CRYPTO_memcmp(a, b, size) == 0;
}

std::string hmac_sha256(const unsigned char *key, size_t key_len,
		const unsigned char *data, size_t data_len) {
	if((!key && key_len) || (!data && data_len))
		openssl_fail(MAC_FAILED);

	MdHandle digest(EVP_MD_fetch(0, "SHA256", 0));
	if(!digest.get())
		openssl_fail(MAC_FAILED);
	MacHandle mac(EVP_MAC_fetch(0, "HMAC", 0));
	if(!mac.get())
		openssl_fail(MAC_FAILED);
	MacContext ctx(EVP_MAC_CTX_new(mac.get()));
	if(!ctx.get())
		openssl_fail(MAC_FAILED);

	const char *digest_name = EVP_MD_get0_name(digest.get());
	if(!digest_name)
		openssl_fail(MAC_FAILED);
	OSSL_PARAM params[2];
	params[0] = OSSL_PARAM_construct_utf8_string(
		OSSL_MAC_PARAM_DIGEST, const_cast<char *>(digest_name), 0);
	params[1] = OSSL_PARAM_construct_end();
	if(!EVP_MAC_init(ctx.get(), key ? key : (const unsigned char *)"",
			key_len, params))
		openssl_fail(MAC_FAILED);
	if(data_len && !EVP_MAC_update(ctx.get(), data, data_len))
		openssl_fail(MAC_FAILED);

	unsigned char out[SHA256_LEN];
	ScopedWipeBytes out_guard(out, sizeof(out));
	size_t out_len = 0;
	if(!EVP_MAC_final(ctx.get(), out, &out_len, sizeof(out))
			|| out_len != SHA256_LEN)
		openssl_fail(MAC_FAILED);
	return std::string((const char *)out, out_len);
}

std::string hkdf_sha256(const unsigned char *secret, size_t secret_len,
		const unsigned char *salt, size_t salt_len,
		const unsigned char *info, size_t info_len, size_t output_len) {
	if((!secret && secret_len) || (!salt && salt_len) || (!info && info_len))
		openssl_fail(KDF_FAILED);
	if(output_len == 0)
		return std::string();

	unsigned char zero_salt[SHA256_LEN];
	if(!salt || salt_len == 0) {
		memset(zero_salt, 0, sizeof(zero_salt));
		salt = zero_salt;
		salt_len = sizeof(zero_salt);
	}

	MdHandle digest(EVP_MD_fetch(0, "SHA256", 0));
	if(!digest.get())
		openssl_fail(KDF_FAILED);
	KdfHandle kdf(EVP_KDF_fetch(0, "HKDF", 0));
	if(!kdf.get())
		openssl_fail(KDF_FAILED);
	KdfContext ctx(EVP_KDF_CTX_new(kdf.get()));
	if(!ctx.get())
		openssl_fail(KDF_FAILED);

	const char *digest_name = EVP_MD_get0_name(digest.get());
	if(!digest_name)
		openssl_fail(KDF_FAILED);
	OSSL_PARAM params[5];
	size_t param_count = 0;
	params[param_count++] = OSSL_PARAM_construct_utf8_string(
		OSSL_KDF_PARAM_DIGEST, const_cast<char *>(digest_name), 0);
	params[param_count++] = OSSL_PARAM_construct_octet_string(
		OSSL_KDF_PARAM_KEY,
		const_cast<unsigned char *>(secret ? secret : (const unsigned char *)""),
		secret_len);
	params[param_count++] = OSSL_PARAM_construct_octet_string(
		OSSL_KDF_PARAM_SALT, const_cast<unsigned char *>(salt), salt_len);
	params[param_count++] = OSSL_PARAM_construct_octet_string(
		OSSL_KDF_PARAM_INFO,
		const_cast<unsigned char *>(info ? info : (const unsigned char *)""),
		info_len);
	params[param_count] = OSSL_PARAM_construct_end();

	std::string result(output_len, '\0');
	if(!EVP_KDF_derive(ctx.get(), (unsigned char *)&result[0], output_len,
			params)) {
		wipe(result);
		openssl_fail(KDF_FAILED);
	}
	return result;
}

void gcm_encrypt(const unsigned char *key, size_t key_len,
		const unsigned char *plaintext, size_t plaintext_len,
		const unsigned char *aad, size_t aad_len,
		const unsigned char *nonce, size_t nonce_len,
		unsigned char *ciphertext, unsigned char *tag, size_t tag_len) {
	if(plaintext_len > (size_t)INT_MAX || aad_len > (size_t)INT_MAX
			|| nonce_len > (size_t)INT_MAX || tag_len > (size_t)INT_MAX
			|| (plaintext_len && !plaintext) || (aad_len && !aad)
			|| !nonce || (plaintext_len && !ciphertext) || !tag)
		openssl_fail(CIPHER_FAILED);

	CipherHandle cipher(fetch_aes_cipher(key_len, true));
	CipherContext ctx(EVP_CIPHER_CTX_new());
	if(!cipher.get() || !ctx.get()
			|| !EVP_EncryptInit_ex2(ctx.get(), cipher.get(), 0, 0, 0)
			|| !EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_SET_IVLEN,
				(int)nonce_len, 0)
			|| !EVP_EncryptInit_ex2(ctx.get(), 0, key, nonce, 0))
		openssl_fail(CIPHER_FAILED);

	int out_len = 0;
	if(aad_len && !EVP_EncryptUpdate(ctx.get(), 0, &out_len, aad,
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
			|| (size_t)written + (size_t)final_len != plaintext_len)
		openssl_fail(CIPHER_FAILED);
	if(!EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_GET_TAG, (int)tag_len, tag))
		openssl_fail(CIPHER_FAILED);
}

bool gcm_decrypt(const unsigned char *key, size_t key_len,
		const unsigned char *ciphertext, size_t ciphertext_len,
		const unsigned char *aad, size_t aad_len,
		const unsigned char *nonce, size_t nonce_len,
		const unsigned char *tag, size_t tag_len,
		unsigned char *plaintext) {
	if(ciphertext_len > (size_t)INT_MAX || aad_len > (size_t)INT_MAX
			|| nonce_len > (size_t)INT_MAX || tag_len > (size_t)INT_MAX
			|| (ciphertext_len && !ciphertext) || (aad_len && !aad)
			|| !nonce || !tag || (ciphertext_len && !plaintext))
		openssl_fail(CIPHER_FAILED);

	CipherHandle cipher(fetch_aes_cipher(key_len, true));
	CipherContext ctx(EVP_CIPHER_CTX_new());
	if(!cipher.get() || !ctx.get()
			|| !EVP_DecryptInit_ex2(ctx.get(), cipher.get(), 0, 0, 0)
			|| !EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_SET_IVLEN,
				(int)nonce_len, 0)
			|| !EVP_DecryptInit_ex2(ctx.get(), 0, key, nonce, 0))
		openssl_fail(CIPHER_FAILED);

	int out_len = 0;
	if(aad_len && !EVP_DecryptUpdate(ctx.get(), 0, &out_len, aad,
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
	if(!EVP_DecryptFinal_ex(ctx.get(), out, &final_len)) {
		clear_errors();
		return false;
	}
	if((size_t)written + (size_t)final_len != ciphertext_len) {
		clear_errors();
		return false;
	}
	return true;
}

void cbc_encrypt(const unsigned char *key, size_t key_len,
		const unsigned char *iv, const unsigned char *plaintext,
		unsigned char *ciphertext, size_t size) {
	if(size % CBC_IV_LEN != 0 || size > (size_t)INT_MAX || !iv
			|| (size && (!plaintext || !ciphertext)))
		openssl_fail(CIPHER_FAILED);

	CipherHandle cipher(fetch_aes_cipher(key_len, false));
	CipherContext ctx(EVP_CIPHER_CTX_new());
	if(!cipher.get() || !ctx.get()
			|| !EVP_EncryptInit_ex2(ctx.get(), cipher.get(), key, iv, 0)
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
			|| (size_t)written + (size_t)final_len != size)
		openssl_fail(CIPHER_FAILED);
}

void cbc_decrypt(const unsigned char *key, size_t key_len,
		const unsigned char *iv, const unsigned char *ciphertext,
		unsigned char *plaintext, size_t size) {
	if(size % CBC_IV_LEN != 0 || size > (size_t)INT_MAX || !iv
			|| (size && (!ciphertext || !plaintext)))
		openssl_fail(CIPHER_FAILED);

	CipherHandle cipher(fetch_aes_cipher(key_len, false));
	CipherContext ctx(EVP_CIPHER_CTX_new());
	if(!cipher.get() || !ctx.get()
			|| !EVP_DecryptInit_ex2(ctx.get(), cipher.get(), key, iv, 0)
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
			|| (size_t)written + (size_t)final_len != size)
		openssl_fail(CIPHER_FAILED);
}

} // namespace openssl

namespace {

const char RANDOM_FAILED[] = "OpenSSL random generation failed";
typedef int (*RandFunction)(unsigned char *, int);

void fill_random(unsigned char *buffer, size_t size, RandFunction function) {
	if(size > (size_t)INT_MAX || (size && !buffer)) {
		ERR_clear_error();
		throw Error(Error::BACKEND_FAILED, RANDOM_FAILED);
	}
	if(function(buffer, (int)size) != 1) {
		ERR_clear_error();
		throw Error(Error::BACKEND_FAILED, RANDOM_FAILED);
	}
}

} // namespace

void random_bytes(unsigned char *buffer, size_t size) {
	fill_random(buffer, size, RAND_bytes);
}

void random_private_bytes(unsigned char *buffer, size_t size) {
	fill_random(buffer, size, RAND_priv_bytes);
}

void cleanse_bytes(void *data, size_t size) {
	if(size)
		OPENSSL_cleanse(data, size);
}

const char *openssl_version() {
	return ::OpenSSL_version(OPENSSL_VERSION);
}

} // namespace pa_apus_crypto
