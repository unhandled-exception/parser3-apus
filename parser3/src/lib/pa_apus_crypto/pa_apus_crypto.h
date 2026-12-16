/** @file
	Parser: P3C envelope and AES/HKDF core.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_APUS_CRYPTO_H
#define PA_APUS_CRYPTO_H

#include <stddef.h>
#include <string>

namespace pa_apus_crypto {

/** Wire-format sizes and shared limits for the core and the Parser class. */
enum {
	AES_BITS_128 = 128,
	AES_BITS_192 = 192,
	AES_BITS_256 = 256,
	BITS_PER_BYTE = 8,
	GCM_IV_LEN = 12,
	CBC_IV_LEN = 16,
	MAX_IV_LEN = CBC_IV_LEN,
	MAX_AES_KEY_LEN = AES_BITS_256 / BITS_PER_BYTE,
	GENPASSWORD_MIN_LENGTH = 8,
	GENPASSWORD_MAX_LENGTH = 256
};

/** True for the AES key sizes accepted by the core. */
inline bool is_aes_bits(int bits) {
	return bits == AES_BITS_128 || bits == AES_BITS_192 || bits == AES_BITS_256;
}

/** True for the password lengths accepted by genpassword(). */
inline bool is_password_length(int length) {
	return length >= GENPASSWORD_MIN_LENGTH
		&& length <= GENPASSWORD_MAX_LENGTH;
}

/** Best-effort zeroing of a fixed-size byte buffer. */
void cleanse_bytes(void *data, size_t size);

/** Fill a buffer from OpenSSL RAND_bytes (public IV/nonce) or RAND_priv_bytes
	(secrets, passwords, salts). Clears the OpenSSL error queue and throws
	Error with a static message on failure. */
void random_bytes(unsigned char *buffer, size_t size);
void random_private_bytes(unsigned char *buffer, size_t size);

/** Best-effort zeroing of an owned buffer. Copies made by earlier
	std::string reallocations, SSO storage of other objects, framework/GC
	copies are out of reach; see ADR 0013. */
inline void wipe(std::string &value) {
	if(!value.empty())
		cleanse_bytes(&value[0], value.size());
	value.clear();
}

inline void wipe_bytes(unsigned char *data, size_t size) {
	cleanse_bytes(data, size);
}

/** Wipe a string buffer when the guard leaves scope. */
class ScopedWipe {
public:
	explicit ScopedWipe(std::string &buffer)
		: fbuffer(buffer), fwipe_on_exit(true) {}
	~ScopedWipe() { if(fwipe_on_exit) wipe(fbuffer); }
	/** Return ownership of the buffer to the caller (normal successful exit). */
	void dismiss() { fwipe_on_exit = false; }
private:
	ScopedWipe(const ScopedWipe &);
	ScopedWipe &operator=(const ScopedWipe &);
	std::string &fbuffer;
	bool fwipe_on_exit;
};

/** Wipe a fixed-size byte buffer when the guard leaves scope. */
class ScopedWipeBytes {
public:
	ScopedWipeBytes(unsigned char *data, size_t size)
		: fdata(data), fsize(size) {}
	~ScopedWipeBytes() { wipe_bytes(fdata, fsize); }
private:
	ScopedWipeBytes(const ScopedWipeBytes &);
	ScopedWipeBytes &operator=(const ScopedWipeBytes &);
	unsigned char *fdata;
	size_t fsize;
};

/** Generic message for authentication failures: no distinction between a
	wrong secret, tampered ciphertext and bad padding. */
extern const char AUTH_FAILED_MESSAGE[];

/** Error codes returned by the core. */
class Error {
public:
	enum Code {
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

	Error(Code acode = OK, const char *amessage = 0)
		: code(acode), message(amessage ? amessage : "") {}

	Code code;
	std::string message;
};

enum Algo {
	ALGO_GCM = 1,
	ALGO_CBC = 2
};

enum Dtype {
	DTYPE_STRING = 1,
	DTYPE_TEXT = 2,
	DTYPE_BINARY = 3
};

/** Input for seal(). `charset` is a canonical Parser charset name; empty
	means UTF-8/default and is required for binary. The adapter must resolve
	unknown charset names; `UTF-8` is canonicalized to empty by seal(). */
struct Input {
	Input()
		: algo(ALGO_GCM), bits(AES_BITS_256), dtype(DTYPE_STRING), charset(""),
		  iv(0), iv_len(0) {}

	int algo;
	int bits;
	int dtype;
	const char *charset;
	const unsigned char *iv;
	size_t iv_len;
};

/** Result of open(). `charset` is empty for UTF-8/default and for binary. */
struct Opened {
	Opened() : dtype(DTYPE_STRING) {}

	int dtype;
	std::string charset;
	std::string plaintext;
};

/** HKDF-SHA256 with an explicit info byte string. */
std::string hkdf_sha256(const unsigned char *secret, size_t secret_len,
	const unsigned char *salt, size_t salt_len,
	const unsigned char *info, size_t info_len, size_t output_len);

/** Runtime OpenSSL version string, e.g. "OpenSSL 3.0.2 15 Mar 2022". */
const char *openssl_version();

/** Encode bytes as base64url without padding. */
std::string base64url_encode(const unsigned char *data, size_t size);

/** Source of cryptographically secure random bytes for genpassword(). */
typedef void (*RandomBytes)(unsigned char *buffer, size_t size, void *context);

/** Build a human-readable password of `length` characters (8..256) from
	`random_bytes`: A-Z, a-z, 0-9 and !@#$%^*()-_=+[]{}:;,.?, at least one
	character of each class, the first character is always a letter.
	Throws Error. */
std::string genpassword(size_t length, RandomBytes random_bytes, void *context);

/** Build and encrypt a P3C envelope. Throws Error. */
std::string seal(const Input &input,
	const unsigned char *plaintext, size_t plaintext_len,
	const unsigned char *secret, size_t secret_len);

/** Parse, authenticate and decrypt a P3C envelope. Throws Error. */
Opened open(const std::string &envelope,
	const unsigned char *secret, size_t secret_len);

/** Same as open(), but writes into result: the decrypted plaintext is swapped
	in instead of copied, so no temporary Opened survives. result is overwritten
	only on success; its previous plaintext is wiped then, and left unchanged on
	error. Throws Error. */
void open_into(const std::string &envelope,
	const unsigned char *secret, size_t secret_len, Opened &result);

/** Canonical P3C info string for an algorithm and key size. */
std::string key_info(int algo, int bits, const char *purpose = 0);

/** Raw AES-CBC/PKCS#7 with a zero IV and no envelope, for legacy
	pgcrypto "cbc-no-iv" data. `key_len` must be 16, 24 or 32 bytes.
	Encrypt pads the plaintext; decrypt accepts only a non-zero multiple of 16
	and rejects bad padding with BAD_PADDING. Throws Error. */
std::string cbc_no_iv_encrypt(const unsigned char *key, size_t key_len,
	const unsigned char *plaintext, size_t plaintext_len);

std::string cbc_no_iv_decrypt(const unsigned char *key, size_t key_len,
	const unsigned char *ciphertext, size_t ciphertext_len);

} // namespace pa_apus_crypto

#endif
