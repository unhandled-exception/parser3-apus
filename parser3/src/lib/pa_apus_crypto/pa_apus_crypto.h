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
void cleanse_bytes(const void *data, std::size_t size) noexcept;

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

/** Constant-time comparison. */
bool constant_time_equal(const void *a, const void *b, std::size_t size) noexcept;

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
		BACKEND_FAILED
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

/** Parsed P3C header plus the envelope slices needed by open() and p3c-info.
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

/** Runtime OpenSSL version string, e.g. "OpenSSL 3.0.2 15 Mar 2022". */
const char *openssl_version() noexcept;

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
	const unsigned char *secret, std::size_t secret_len, Opened &result);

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
