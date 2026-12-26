/** @file
	Parser: P3C envelope and AES/HKDF core.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_APUS_CRYPTO_H
#define PA_APUS_CRYPTO_H

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace pa_apus_crypto {

/** Wire-format sizes and shared limits for the core and the Parser class. */
inline constexpr std::uint8_t P3C_VERSION = 1;
inline constexpr int AES_BITS_128 = 128;
inline constexpr int AES_BITS_192 = 192;
inline constexpr int AES_BITS_256 = 256;
inline constexpr unsigned BITS_PER_BYTE = 8;
inline constexpr unsigned GCM_NONCE_BYTES = 12;
inline constexpr unsigned CBC_IV_BYTES = 16;
inline constexpr unsigned MAX_IV_BYTES = CBC_IV_BYTES;
inline constexpr std::size_t MAX_AES_KEY_BYTES =
	static_cast<std::size_t>(AES_BITS_256) / BITS_PER_BYTE;
inline constexpr std::size_t GCM_TAG_BYTES = 16;
inline constexpr std::size_t CBC_HMAC_SHA256_TAG_BYTES = 32;
inline constexpr std::size_t MGM_IV_BYTES = 16;
inline constexpr std::size_t MGM_TAG_BYTES = 16;
inline constexpr std::size_t KUZNYECHIK_KEY_BYTES = 32;
inline constexpr std::size_t MAX_CHARSET_NAME_BYTES = 63;
inline constexpr std::size_t SHA256_BYTES = 32;
inline constexpr unsigned GENPASSWORD_MIN_CHARS = 8;
inline constexpr unsigned GENPASSWORD_MAX_CHARS = 256;

/** True for the AES key sizes accepted by the core. */
constexpr bool is_aes_bits(int bits) noexcept {
	return bits == AES_BITS_128 || bits == AES_BITS_192 || bits == AES_BITS_256;
}

/** True for the password lengths accepted by genpassword(). */
constexpr bool is_password_length(std::size_t length) noexcept {
	return length >= GENPASSWORD_MIN_CHARS
		&& length <= GENPASSWORD_MAX_CHARS;
}

/** Best-effort zeroing of a fixed-size byte buffer. */
void cleanse_bytes(void *data, std::size_t size) noexcept;

/** Fill a buffer from OpenSSL RAND_bytes (public IV/nonce) or RAND_priv_bytes
	(secrets, passwords, salts). Clears the OpenSSL error queue and throws
	Error with a static message on failure. */
void random_bytes(unsigned char *buffer, std::size_t size);
void random_private_bytes(unsigned char *buffer, std::size_t size);

/** Best-effort zeroing of an owned buffer. Copies made by earlier
	std::string reallocations, SSO storage of other objects, framework/GC
	copies are out of reach; see ADR 0013. */
inline void wipe(std::string &value) {
	if(!value.empty())
		cleanse_bytes(value.data(), value.size());
	value.clear();
}

inline void wipe_bytes(unsigned char *data, std::size_t size) noexcept {
	cleanse_bytes(data, size);
}

/** Wipe a string buffer when the guard leaves scope. */
class ScopedWipe {
public:
	explicit ScopedWipe(std::string &buffer) noexcept: fbuffer(buffer) {}
	~ScopedWipe() noexcept { if(fwipe_on_exit) wipe(fbuffer); }
	ScopedWipe(const ScopedWipe &) = delete;
	ScopedWipe &operator=(const ScopedWipe &) = delete;
	/** Return ownership of the buffer to the caller (normal successful exit). */
	void dismiss() noexcept { fwipe_on_exit = false; }
private:
	std::string &fbuffer;
	bool fwipe_on_exit = true;
};

/** Wipe a fixed-size byte buffer when the guard leaves scope. */
class ScopedWipeBytes {
public:
	ScopedWipeBytes(unsigned char *data, std::size_t size) noexcept
		: fdata(data), fsize(size) {}
	~ScopedWipeBytes() noexcept { wipe_bytes(fdata, fsize); }
	ScopedWipeBytes(const ScopedWipeBytes &) = delete;
	ScopedWipeBytes &operator=(const ScopedWipeBytes &) = delete;
private:
	unsigned char *fdata;
	std::size_t fsize;
};

/** Generic message for authentication failures: no distinction between a
	wrong secret, tampered ciphertext and bad padding. */
inline constexpr char AUTH_FAILED_MESSAGE[] =
	"P3C authentication failed: wrong secret or tampered envelope";

/** Error codes returned by the core. */
class Error {
public:
	enum class Code : std::uint8_t {
		OK = 0,
		BAD_MAGIC,
		BAD_VERSION,
		BAD_ALGO,
		BAD_KDF,
		BAD_KEYBITS,
		BAD_DTYPE,
		BAD_CHARSET,
		BAD_IV,
		BAD_TAG,
		AUTH_FAILED,
		TRUNCATED,
		EMPTY_SECRET,
		BAD_INPUT,
		BAD_KEY_LEN,
		BAD_PADDING,
		BACKEND_FAILED,
		PROVIDER_UNAVAILABLE
	};

	Error(Code acode = Code::OK, const char *amessage = nullptr)
		: code(acode), message(amessage ? amessage : "") {}

	Code code;
	std::string message;
};

/** Full algorithm suites from the P3C registry (ADR 0010). */
enum class AlgoId : std::uint8_t {
	AesGcm = 1,
	AesCbcHmacSha256 = 2,
	KuznyechikMgm = 3
};

inline constexpr bool is_aes_algo(AlgoId algo) noexcept {
	return algo == AlgoId::AesGcm || algo == AlgoId::AesCbcHmacSha256;
}

enum class KdfId : std::uint8_t {
	HkdfSha256 = 1
};

/** Алгоритм хеширования для digest() и hmac(). */
enum class Digest_algorithm : std::uint8_t {
	Unknown = 0,
	Md5,
	Sha1,
	Sha256,
	Sha512,
	Streebog256,
	Streebog512
};

/** Описание алгоритма digest(): публичное имя, имя для EVP_MD_fetch и
	признак обязательного GOST-провайдера. */
struct Digest_spec {
	Digest_algorithm id;
	const char *name;
	const char *openssl_name;
	bool gost;
};

inline constexpr Digest_spec DIGEST_SPECS[] = {
	{ Digest_algorithm::Md5, "md5", "MD5", false },
	{ Digest_algorithm::Sha1, "sha1", "SHA1", false },
	{ Digest_algorithm::Sha256, "sha256", "SHA256", false },
	{ Digest_algorithm::Sha512, "sha512", "SHA512", false },
	{ Digest_algorithm::Streebog256, "streebog-256", "md_gost12_256", true },
	{ Digest_algorithm::Streebog512, "streebog-512", "md_gost12_512", true }
};

inline constexpr const Digest_spec *find_digest_spec(
		Digest_algorithm algorithm) noexcept {
	for(const Digest_spec &spec : DIGEST_SPECS)
		if(spec.id == algorithm)
			return &spec;
	return nullptr;
}

/** Optional decrypt filter for the public adapter methods. */
enum class Algo_filter : std::uint8_t {
	Any,
	Aes,
	Gost
};

/** Integrity construction of a complete P3C algorithm suite. */
enum class Integrity : std::uint8_t {
	Aead,
	Mac
};

/** Key-size bit flags used by the algorithm table. */
inline constexpr unsigned KEYBITS_128 = 1u << 0;
inline constexpr unsigned KEYBITS_192 = 1u << 1;
inline constexpr unsigned KEYBITS_256 = 1u << 2;
inline constexpr unsigned AES_KEYBITS =
	KEYBITS_128 | KEYBITS_192 | KEYBITS_256;

/** Everything the core and the adapter need to know about one algorithm id. */
struct Algo_spec {
	AlgoId id;
	const char *name;
	const char *mode;
	const char *decrypt_method;
	unsigned keybits;
	std::size_t iv_bytes;
	std::size_t tag_bytes;
	Integrity integrity;
	const char *keybits_expected;
	const char *iv_expected;
	const char *tag_expected;
};

inline constexpr Algo_spec ALGO_SPECS[] = {
	{ AlgoId::AesGcm, "gcm", "gcm", "aesDecrypt", AES_KEYBITS,
		GCM_NONCE_BYTES, GCM_TAG_BYTES, Integrity::Aead,
		"128, 192 or 256", "12 for GCM or 16 for CBC",
		"16 for GCM or 32 for CBC" },
	{ AlgoId::AesCbcHmacSha256, "cbc", "cbc", "aesDecrypt", AES_KEYBITS,
		CBC_IV_BYTES, CBC_HMAC_SHA256_TAG_BYTES, Integrity::Mac,
		"128, 192 or 256", "12 for GCM or 16 for CBC",
		"16 for GCM or 32 for CBC" },
	{ AlgoId::KuznyechikMgm, "kuznyechik-mgm", "mgm", "gostDecrypt",
		KEYBITS_256, MGM_IV_BYTES, MGM_TAG_BYTES, Integrity::Aead,
		"256 for KUZNYECHIK-MGM", "16 for KUZNYECHIK-MGM",
		"16 for KUZNYECHIK-MGM" }
};

inline constexpr const Algo_spec *find_algo_spec(AlgoId id) noexcept {
	for(const Algo_spec &spec : ALGO_SPECS)
		if(spec.id == id)
			return &spec;
	return nullptr;
}

inline constexpr bool algo_allows_bits(const Algo_spec &spec,
		int bits) noexcept {
	switch(bits) {
	case AES_BITS_128:
		return (spec.keybits & KEYBITS_128) != 0;
	case AES_BITS_192:
		return (spec.keybits & KEYBITS_192) != 0;
	case AES_BITS_256:
		return (spec.keybits & KEYBITS_256) != 0;
	default:
		return false;
	}
}

enum class Dtype : std::uint8_t {
	String = 1,
	Text = 2,
	Binary = 3
};

/** Input for seal(). `charset` is a canonical Parser charset name; empty
	means UTF-8/default and is required for binary. The adapter must resolve
	unknown charset names; `UTF-8` is canonicalized to empty by seal(). */
struct Input {
	AlgoId algo = AlgoId::AesGcm;
	int bits = AES_BITS_256;
	Dtype dtype = Dtype::String;
	const char *charset = "";
	const unsigned char *iv = nullptr;
	std::size_t iv_len = 0;
};

/** Result of open(). `charset` is empty for UTF-8/default and for binary. */
struct Opened {
	Dtype dtype = Dtype::String;
	std::string charset;
	std::string plaintext;
};

/** Parsed P3C header plus the envelope slices needed by open() and tokenInfo.
	Unknown algorithm/KDF ids are preserved; open() rejects unsupported ones. */
struct Header {
	unsigned version = P3C_VERSION;
	AlgoId algo_id = AlgoId::AesGcm;
	KdfId kdf_id = KdfId::HkdfSha256;
	int bits = 0;
	Dtype dtype = Dtype::String;
	std::string charset;
	std::string iv;
	std::string tag;
	std::size_t header_len = 0;
	std::size_t body_len = 0;
};

/** HKDF-SHA256 with an explicit info byte string. */
std::string hkdf_sha256(const unsigned char *secret, std::size_t secret_len,
	const unsigned char *salt, std::size_t salt_len,
	const unsigned char *info, std::size_t info_len,
	std::size_t output_len);

/** Дайджест через OpenSSL EVP_MD_fetch. Для Стрибога нужен вендорный
	GOST-провайдер; если он не загружается, бросает Error с кодом
	PROVIDER_UNAVAILABLE и статическим сообщением «GOST provider is not
	available». При неверном вводе или ошибке OpenSSL бросает Error
	со статическим сообщением. */
std::string digest(Digest_algorithm algorithm,
	const unsigned char *data, std::size_t data_len);

/** HMAC (RFC 2104) по data с ключом key через fetched EVP_MD
	выбранного алгоритма; работает с дайджестами default-провайдера и со
	Стрибогом из gostprov. Проверки и ошибки как у digest(). */
std::string hmac(Digest_algorithm algorithm,
	const unsigned char *key, std::size_t key_len,
	const unsigned char *data, std::size_t data_len);

inline constexpr char GOST_PROVIDER_UNAVAILABLE_MESSAGE[] =
	"GOST provider is not available";

/** Runtime OpenSSL version string, e.g. "OpenSSL 3.0.2 15 Mar 2022". */
const char *openssl_version() noexcept;

/** Build-time version of the vendored gost-engine (without the leading v). */
const char *gost_engine_version() noexcept;

/** True when the vendored GOST provider loads from the default path and
	provides Kuznyechik-MGM and Streebog digests. Never throws. */
bool gost_available() noexcept;

/** Encode bytes as base64url without padding. */
std::string base64url_encode(const unsigned char *data, std::size_t size);

/** Source of cryptographically secure random bytes for genpassword(). */
using RandomBytes = void (*)(unsigned char *buffer, std::size_t size,
	void *context);

/** Build a human-readable password of `length` characters (8..256) from
	`fill`: A-Z, a-z, 0-9 and !@#$%^*()-_=+[]{}:;,.?, at least one
	character of each class, the first character is always a letter.
	Throws Error. */
std::string genpassword(std::size_t length, RandomBytes fill, void *context);

/** Build and encrypt a P3C envelope. Throws Error. */
std::string seal(const Input &input,
	const unsigned char *plaintext, std::size_t plaintext_len,
	const unsigned char *secret, std::size_t secret_len);

/** Parse the P3C header and tag boundaries without a secret. Unknown algorithm
	and KDF ids are kept in the result; malformed magic/version/keybits/dtype/
	charset/lengths and truncation throw Error. */
Header parse_header(std::string_view envelope);

/** Parse, authenticate and decrypt a P3C envelope. Throws Error. */
Opened open(const std::string &envelope,
	const unsigned char *secret, std::size_t secret_len);

/** Same as open(), but writes into result: the decrypted plaintext is swapped
	in instead of copied, so no temporary Opened survives. result is overwritten
	only on success; its previous plaintext is wiped then, and left unchanged on
	error. Throws Error. */
void open_into(const std::string &envelope,
	const unsigned char *secret, std::size_t secret_len, Opened &result,
	Algo_filter filter = Algo_filter::Any);

/** Canonical P3C info string for an algorithm and key size. */
std::string key_info(AlgoId algo, int bits, const char *purpose = nullptr);

/** Raw AES-CBC/PKCS#7 with a zero IV and no envelope, for legacy
	pgcrypto "cbc-no-iv" data. `key_len` must be 16, 24 or 32 bytes.
	Encrypt pads the plaintext; decrypt accepts only a non-zero multiple of 16
	and rejects bad padding with BAD_PADDING. Throws Error. */
std::string cbc_no_iv_encrypt(const unsigned char *key, std::size_t key_len,
	const unsigned char *plaintext, std::size_t plaintext_len);

std::string cbc_no_iv_decrypt(const unsigned char *key, std::size_t key_len,
	const unsigned char *ciphertext, std::size_t ciphertext_len);

} // namespace pa_apus_crypto

#endif
