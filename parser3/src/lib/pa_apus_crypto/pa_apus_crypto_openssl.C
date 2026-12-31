/** @file
	Parser: OpenSSL primitives for pa_apus_crypto.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "pa_apus_crypto.h"
#include "pa_apus_crypto_openssl.h"

#ifdef HAVE_CONFIG_H
#	include "pa_config_auto.h"
#endif

#include <array>
#include <climits>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#ifdef _WIN32
#	ifndef NOMINMAX
#		define NOMINMAX
#	endif
#	include <windows.h>
#elif defined(__APPLE__)
#	include <mach-o/dyld.h>
#	include <cstdlib>
#	include <limits.h>
#else
#	include <unistd.h>
#endif

#include <openssl/core_names.h>
#include <openssl/crypto.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/kdf.h>
#include <openssl/params.h>
#include <openssl/provider.h>
#include <openssl/rand.h>

namespace pa_apus_crypto {

namespace openssl {

namespace {

#ifndef APUS_GOST_ENGINE_VERSION
#	error "APUS_GOST_ENGINE_VERSION must be defined by the build"
#endif
#define APUS_STRINGIFY_IMPL(value) #value
#define APUS_STRINGIFY(value) APUS_STRINGIFY_IMPL(value)

constexpr char CIPHER_FAILED[] = "OpenSSL cipher operation failed";
constexpr char MAC_FAILED[] = "OpenSSL HMAC-SHA256 operation failed";
constexpr char DIGEST_FAILED[] = "OpenSSL digest operation failed";
constexpr char HMAC_FAILED[] = "OpenSSL HMAC operation failed";
constexpr char KDF_FAILED[] = "OpenSSL HKDF-SHA256 operation failed";
constexpr char ARGON2_FAILED[] = "OpenSSL Argon2id operation failed";
constexpr char GOST_CIPHER_FAILED[] = "OpenSSL Kuznyechik-MGM operation failed";

void clear_errors() noexcept {
	ERR_clear_error();
}

[[noreturn]] void openssl_fail(const char *message) {
	clear_errors();
	throw Error(Error::Code::BACKEND_FAILED, message);
}

[[noreturn]] void provider_fail() {
	clear_errors();
	throw Error(Error::Code::PROVIDER_UNAVAILABLE, GOST_PROVIDER_UNAVAILABLE_MESSAGE);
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
using MdHandle = OpenSslHandle<EVP_MD, EVP_MD_free>;
using MdContext = OpenSslHandle<EVP_MD_CTX, EVP_MD_CTX_free>;
using MacHandle = OpenSslHandle<EVP_MAC, EVP_MAC_free>;
using MacContext = OpenSslHandle<EVP_MAC_CTX, EVP_MAC_CTX_free>;
using KdfHandle = OpenSslHandle<EVP_KDF, EVP_KDF_free>;
using KdfContext = OpenSslHandle<EVP_KDF_CTX, EVP_KDF_CTX_free>;

/** Default provider search directory for the vendored GOST provider. */
std::string default_provider_search_path() {
#if defined(_WIN32)
	std::vector<wchar_t> buffer(MAX_PATH);
	DWORD length = 0;
	for(;;) {
		length = GetModuleFileNameW(nullptr, buffer.data(),
			static_cast<DWORD>(buffer.size()));
		if(length == 0)
			return std::string();
		if(static_cast<std::size_t>(length) < buffer.size())
			break;
		if(buffer.size() >= 32768)
			return std::string();
		buffer.resize(buffer.size() * 2);
	}
	int needed = WideCharToMultiByte(CP_UTF8, 0, buffer.data(),
		static_cast<int>(length), nullptr, 0, nullptr, nullptr);
	if(needed <= 0)
		return std::string();
	std::string full(static_cast<std::size_t>(needed), '\0');
	WideCharToMultiByte(CP_UTF8, 0, buffer.data(),
		static_cast<int>(length), full.data(), needed, nullptr, nullptr);
	std::size_t slash = full.find_last_of("\\/");
	if(slash == std::string::npos)
		return std::string();
	return full.substr(0, slash);
#elif defined(__APPLE__)
	uint32_t size = 4096;
	std::vector<char> buffer(size);
	if(_NSGetExecutablePath(buffer.data(), &size) != 0) {
		buffer.resize(size);
		if(_NSGetExecutablePath(buffer.data(), &size) != 0)
			return std::string();
	}
	char resolved[PATH_MAX];
	const char *path = realpath(buffer.data(), resolved) ? resolved : buffer.data();
	std::string full(path);
	std::size_t slash = full.find_last_of('/');
	if(slash == std::string::npos)
		return std::string();
	return full.substr(0, slash) + "/lib";
#else
	std::vector<char> buffer(256);
	for(;;) {
		ssize_t length = readlink("/proc/self/exe", buffer.data(), buffer.size());
		if(length < 0)
			return std::string();
		if(static_cast<std::size_t>(length) < buffer.size()) {
			std::string full(buffer.data(), static_cast<std::size_t>(length));
			std::size_t slash = full.find_last_of('/');
			if(slash == std::string::npos)
				return std::string();
			return full.substr(0, slash) + "/lib";
		}
		buffer.resize(buffer.size() * 2);
	}
#endif
}

struct Gost_provider_state {
	std::mutex mutex;
	OSSL_PROVIDER *provider = nullptr;
	OSSL_PROVIDER *default_provider = nullptr;
};

Gost_provider_state &gost_provider_state() noexcept {
	static Gost_provider_state state;
	return state;
}

bool gost_provider_load_locked(const char *search_dir) noexcept {
	Gost_provider_state &state = gost_provider_state();
	if(state.provider)
		return true;
	if(!search_dir || !*search_dir)
		return false;
	// Load the default provider before changing the module search path:
	// auto-loading it afterwards looks in the provider directory.
	if(!state.default_provider) {
		state.default_provider = OSSL_PROVIDER_load(nullptr, "default");
		if(!state.default_provider) {
			clear_errors();
			return false;
		}
	}
	if(!OSSL_PROVIDER_set_default_search_path(nullptr, search_dir)) {
		clear_errors();
		return false;
	}
	OSSL_PROVIDER *provider = OSSL_PROVIDER_load(nullptr, "gostprov");
	if(!provider) {
		clear_errors();
		return false;
	}
	EVP_CIPHER *cipher = EVP_CIPHER_fetch(nullptr, "kuznyechik-mgm", nullptr);
	EVP_MD *md256 = EVP_MD_fetch(nullptr, "md_gost12_256", nullptr);
	EVP_MD *md512 = EVP_MD_fetch(nullptr, "md_gost12_512", nullptr);
	bool ok = cipher && md256 && md512;
	EVP_CIPHER_free(cipher);
	EVP_MD_free(md256);
	EVP_MD_free(md512);
	if(!ok) {
		OSSL_PROVIDER_unload(provider);
		clear_errors();
		return false;
	}
	state.provider = provider;
	return true;
}

bool ensure_gost_provider() noexcept {
	try {
		Gost_provider_state &state = gost_provider_state();
		std::lock_guard<std::mutex> lock(state.mutex);
		if(state.provider)
			return true;
		std::string search_dir = default_provider_search_path();
		return gost_provider_load_locked(search_dir.c_str());
	} catch(...) {
		clear_errors();
		return false;
	}
}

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

bool gost_provider_load(const char *search_dir) noexcept {
	try {
		Gost_provider_state &state = gost_provider_state();
		std::lock_guard<std::mutex> lock(state.mutex);
		return gost_provider_load_locked(search_dir);
	} catch(...) {
		clear_errors();
		return false;
	}
}

bool gost_provider_available() noexcept {
	return ensure_gost_provider();
}

bool constant_time_equal(const void *a, const void *b, std::size_t size) noexcept {
	return CRYPTO_memcmp(a, b, size) == 0;
}

std::string hmac_sha256(const unsigned char *key, std::size_t key_len,
		std::string_view first_part, std::string_view second_part) {
	if((!key && key_len)
			|| (!first_part.data() && !first_part.empty())
			|| (!second_part.data() && !second_part.empty()))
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
	if(!first_part.empty() && !EVP_MAC_update(ctx.get(),
			(const unsigned char *)first_part.data(), first_part.size()))
		openssl_fail(MAC_FAILED);
	if(!second_part.empty() && !EVP_MAC_update(ctx.get(),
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

namespace {

std::string evp_digest_parts(const EVP_MD *md, const char *failure,
		const unsigned char *first, std::size_t first_len,
		const unsigned char *second, std::size_t second_len) {
	if(!md || (first_len && !first) || (second_len && !second))
		openssl_fail(failure);
	int digest_size = EVP_MD_get_size(md);
	if(digest_size <= 0)
		openssl_fail(failure);
	MdContext ctx(EVP_MD_CTX_new());
	if(!ctx.get() || !EVP_DigestInit_ex2(ctx.get(), md, nullptr))
		openssl_fail(failure);
	if(first_len && !EVP_DigestUpdate(ctx.get(), first, first_len))
		openssl_fail(failure);
	if(second_len && !EVP_DigestUpdate(ctx.get(), second, second_len))
		openssl_fail(failure);
	std::string out(static_cast<std::size_t>(digest_size), '\0');
	ScopedWipe out_guard(out);
	unsigned int out_len = 0;
	if(!EVP_DigestFinal_ex(ctx.get(), (unsigned char *)&out[0], &out_len)
			|| out_len != static_cast<unsigned int>(digest_size))
		openssl_fail(failure);
	out_guard.dismiss();
	return out;
}

} // namespace

std::string digest(const char *md_name,
		const unsigned char *data, std::size_t data_len) {
	if(!md_name || (data_len && !data))
		openssl_fail(DIGEST_FAILED);
	MdHandle md(EVP_MD_fetch(nullptr, md_name, nullptr));
	if(!md.get())
		openssl_fail(DIGEST_FAILED);
	return evp_digest_parts(md.get(), DIGEST_FAILED, data, data_len, nullptr, 0);
}

std::string hmac(const char *md_name,
		const unsigned char *key, std::size_t key_len,
		const unsigned char *data, std::size_t data_len) {
	if(!md_name || (key_len && !key) || (data_len && !data))
		openssl_fail(HMAC_FAILED);
	MdHandle md(EVP_MD_fetch(nullptr, md_name, nullptr));
	if(!md.get())
		openssl_fail(HMAC_FAILED);
	const int block_size = EVP_MD_get_block_size(md.get());
	const int digest_size = EVP_MD_get_size(md.get());
	if(block_size <= 0 || digest_size <= 0)
		openssl_fail(HMAC_FAILED);

	std::string key_hash;
	ScopedWipe key_hash_guard(key_hash);
	const unsigned char *actual_key = key;
	std::size_t actual_key_len = key_len;
	if(key_len > static_cast<std::size_t>(block_size)) {
		key_hash = evp_digest_parts(md.get(), HMAC_FAILED, key, key_len,
			nullptr, 0);
		actual_key = (const unsigned char *)key_hash.data();
		actual_key_len = key_hash.size();
		if(actual_key_len != static_cast<std::size_t>(digest_size))
			openssl_fail(HMAC_FAILED);
	}

	std::string block(static_cast<std::size_t>(block_size), '\0');
	ScopedWipe block_guard(block);
	std::memset(&block[0], 0x36, block.size());
	for(std::size_t i = 0; i < actual_key_len; i++)
		block[i] = static_cast<char>(static_cast<unsigned char>(block[i])
			^ actual_key[i]);
	std::string inner = evp_digest_parts(md.get(), HMAC_FAILED,
		(const unsigned char *)block.data(), block.size(), data, data_len);
	ScopedWipe inner_guard(inner);

	std::memset(&block[0], 0x5c, block.size());
	for(std::size_t i = 0; i < actual_key_len; i++)
		block[i] = static_cast<char>(static_cast<unsigned char>(block[i])
			^ actual_key[i]);
	return evp_digest_parts(md.get(), HMAC_FAILED,
		(const unsigned char *)block.data(), block.size(),
		(const unsigned char *)inner.data(), inner.size());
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

	// Расшифровываем во временный затираемый буфер: plaintext вызывающего
	// не меняется до проверки tag (тот же контракт, что у mgm_decrypt).
	std::string scratch(ciphertext_len, '\0');
	ScopedWipe scratch_guard(scratch);
	int out_len = 0;
	if(aad_len && !EVP_DecryptUpdate(ctx.get(), nullptr, &out_len, aad,
			(int)aad_len))
		openssl_fail(CIPHER_FAILED);
	int written = 0;
	unsigned char empty_sink = 0;
	unsigned char *out = ciphertext_len
		? reinterpret_cast<unsigned char *>(&scratch[0]) : &empty_sink;
	if(ciphertext_len && !EVP_DecryptUpdate(ctx.get(), out, &written,
			ciphertext, (int)ciphertext_len))
		openssl_fail(CIPHER_FAILED);
	if(!EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_SET_TAG, (int)tag_len,
			const_cast<unsigned char *>(tag)))
		openssl_fail(CIPHER_FAILED);
	int final_len = 0;
	if(!EVP_DecryptFinal_ex(ctx.get(), out + written, &final_len)
			|| (std::size_t)written + (std::size_t)final_len != ciphertext_len) {
		clear_errors();
		return false;
	}
	if(ciphertext_len)
		std::memcpy(plaintext, scratch.data(), ciphertext_len);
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

namespace {

EVP_CIPHER *fetch_gost_cipher() {
	if(!ensure_gost_provider())
		provider_fail();
	EVP_CIPHER *cipher = EVP_CIPHER_fetch(nullptr, "kuznyechik-mgm", nullptr);
	if(!cipher) {
		clear_errors();
		provider_fail();
	}
	return cipher;
}

} // namespace

void mgm_encrypt(const unsigned char *key, std::size_t key_len,
		const unsigned char *plaintext, std::size_t plaintext_len,
		const unsigned char *aad, std::size_t aad_len,
		const unsigned char *nonce, std::size_t nonce_len,
		unsigned char *ciphertext, unsigned char *tag, std::size_t tag_len) {
	if(key_len != KUZNYECHIK_KEY_BYTES || nonce_len != MGM_IV_BYTES
			|| tag_len != MGM_TAG_BYTES
			|| plaintext_len > (std::size_t)INT_MAX
			|| aad_len > (std::size_t)INT_MAX
			|| nonce_len > (std::size_t)INT_MAX
			|| tag_len > (std::size_t)INT_MAX
			|| (plaintext_len && !plaintext)
			|| (aad_len && !aad) || !key || !nonce
			|| (plaintext_len && !ciphertext) || !tag)
		openssl_fail(GOST_CIPHER_FAILED);

	CipherHandle cipher(fetch_gost_cipher());
	CipherContext ctx(EVP_CIPHER_CTX_new());
	if(!ctx.get()
			|| !EVP_EncryptInit_ex2(ctx.get(), cipher.get(), nullptr, nullptr,
				nullptr)
			|| !EVP_EncryptInit_ex2(ctx.get(), nullptr, key, nonce, nullptr))
		openssl_fail(GOST_CIPHER_FAILED);

	int out_len = 0;
	if(aad_len && !EVP_EncryptUpdate(ctx.get(), nullptr, &out_len, aad,
			(int)aad_len))
		openssl_fail(GOST_CIPHER_FAILED);
	int written = 0;
	if(plaintext_len && !EVP_EncryptUpdate(ctx.get(), ciphertext, &written,
			plaintext, (int)plaintext_len))
		openssl_fail(GOST_CIPHER_FAILED);
	int final_len = 0;
	unsigned char empty_sink = 0;
	unsigned char *out = ciphertext ? ciphertext + written : &empty_sink;
	if(!EVP_EncryptFinal_ex(ctx.get(), out, &final_len)
			|| (std::size_t)written + (std::size_t)final_len != plaintext_len)
		openssl_fail(GOST_CIPHER_FAILED);
	if(!EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_AEAD_GET_TAG,
			(int)tag_len, tag))
		openssl_fail(GOST_CIPHER_FAILED);
}

bool mgm_decrypt(const unsigned char *key, std::size_t key_len,
		const unsigned char *ciphertext, std::size_t ciphertext_len,
		const unsigned char *aad, std::size_t aad_len,
		const unsigned char *nonce, std::size_t nonce_len,
		const unsigned char *tag, std::size_t tag_len,
		unsigned char *plaintext) {
	if(key_len != KUZNYECHIK_KEY_BYTES || nonce_len != MGM_IV_BYTES
			|| tag_len != MGM_TAG_BYTES
			|| ciphertext_len > (std::size_t)INT_MAX
			|| aad_len > (std::size_t)INT_MAX
			|| nonce_len > (std::size_t)INT_MAX
			|| tag_len > (std::size_t)INT_MAX
			|| (ciphertext_len && !ciphertext)
			|| (aad_len && !aad) || !key || !nonce || !tag
			|| (ciphertext_len && !plaintext))
		openssl_fail(GOST_CIPHER_FAILED);

	CipherHandle cipher(fetch_gost_cipher());
	CipherContext ctx(EVP_CIPHER_CTX_new());
	if(!ctx.get()
			|| !EVP_DecryptInit_ex2(ctx.get(), cipher.get(), nullptr, nullptr,
				nullptr)
			|| !EVP_DecryptInit_ex2(ctx.get(), nullptr, key, nonce, nullptr))
		openssl_fail(GOST_CIPHER_FAILED);

	// gost-engine writes decrypted bytes during update and verifies the MGM
	// tag on final. Decrypt into a wiped scratch buffer so the caller's
	// plaintext buffer is untouched until the tag is verified.
	std::string scratch(ciphertext_len, '\0');
	ScopedWipe scratch_guard(scratch);
	int out_len = 0;
	if(aad_len && !EVP_DecryptUpdate(ctx.get(), nullptr, &out_len, aad,
			(int)aad_len))
		openssl_fail(GOST_CIPHER_FAILED);
	int written = 0;
	unsigned char empty_sink = 0;
	unsigned char *out = ciphertext_len
		? reinterpret_cast<unsigned char *>(&scratch[0]) : &empty_sink;
	if(ciphertext_len && !EVP_DecryptUpdate(ctx.get(), out, &written,
			ciphertext, (int)ciphertext_len))
		openssl_fail(GOST_CIPHER_FAILED);
	if(!EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_AEAD_SET_TAG, (int)tag_len,
			const_cast<unsigned char *>(tag)))
		openssl_fail(GOST_CIPHER_FAILED);
	int final_len = 0;
	if(!EVP_DecryptFinal_ex(ctx.get(), out + written, &final_len)
			|| (std::size_t)written + (std::size_t)final_len
				!= ciphertext_len) {
		clear_errors();
		return false;
	}
	if(ciphertext_len)
		std::memcpy(plaintext, scratch.data(), ciphertext_len);
	return true;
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

const char *gost_engine_version() noexcept {
	return APUS_STRINGIFY(APUS_GOST_ENGINE_VERSION);
}

bool gost_available() noexcept {
	return openssl::gost_provider_available();
}

} // namespace pa_apus_crypto
