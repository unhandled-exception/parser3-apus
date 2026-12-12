/** @file
	Parser: pure option/value policy for the apus/crypto adapter.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>

	No Parser3 types here: the adapter keeps Value/MethodParams/Request and
	uses this header for the rules that are worth unit testing.
*/

#ifndef PA_APUS_CRYPTO_POLICY_H
#define PA_APUS_CRYPTO_POLICY_H

#include <limits.h>
#include <stdio.h>
#include <stddef.h>
#include <stdint.h>
#include <string>

#include "pa_apus_crypto.h"

namespace apus_crypto_policy {

const char *const INVALID_OPTION = "apus/crypto: called with invalid option";
const char *const BAD_FORMAT = "apus/crypto: only base64 or base64url format is supported";
const char *const BAD_MODE = "apus/crypto: mode must be gcm or cbc";
const char *const BAD_BITS = "apus/crypto: bits must be 128, 192 or 256";
const char *const BAD_LENGTH = "apus/crypto: length must be 8..256";
const char *const CHARSET_WITH_BINARY = "apus/crypto: charset is not applicable to binary data";

enum Option {
	OPTION_UNKNOWN,
	OPTION_MODE,
	OPTION_BITS,
	OPTION_FORMAT,
	OPTION_CHARSET
};

inline Option classify_option(const std::string &key) {
	if(key == "mode")
		return OPTION_MODE;
	if(key == "bits")
		return OPTION_BITS;
	if(key == "format")
		return OPTION_FORMAT;
	if(key == "charset")
		return OPTION_CHARSET;
	return OPTION_UNKNOWN;
}

struct Encrypt_options {
	int algo;
	int bits;
	size_t iv_len;
	bool charset_explicit;
	/// base64url without padding is the default envelope representation.
	bool url_safe;
	bool pad;

	Encrypt_options():
		algo(pa_apus_crypto::ALGO_GCM),
		bits(pa_apus_crypto::AES_BITS_256),
		iv_len(pa_apus_crypto::GCM_IV_LEN),
		charset_explicit(false),
		url_safe(true),
		pad(false) {
	}
};

inline bool apply_mode(const std::string &value, Encrypt_options &options) {
	if(value == "gcm") {
		options.algo = pa_apus_crypto::ALGO_GCM;
		options.iv_len = pa_apus_crypto::GCM_IV_LEN;
		return true;
	}
	if(value == "cbc") {
		options.algo = pa_apus_crypto::ALGO_CBC;
		options.iv_len = pa_apus_crypto::CBC_IV_LEN;
		return true;
	}
	return false;
}

enum Format {
	FORMAT_UNKNOWN,
	FORMAT_BASE64,
	FORMAT_BASE64URL
};

inline Format classify_format(const std::string &value) {
	if(value == "base64")
		return FORMAT_BASE64;
	if(value == "base64url")
		return FORMAT_BASE64URL;
	return FORMAT_UNKNOWN;
}

inline bool valid_bits(int bits) {
	return pa_apus_crypto::is_aes_bits(bits);
}

inline bool valid_length(int length) {
	return pa_apus_crypto::is_password_length(length);
}

/// Strict decimal parse for option values: optional '-', digits only, no
/// whitespace or '+'. On failure (including int overflow) returns false and
/// leaves value intact; the caller reports a static message, so the rejected
/// text never reaches an exception source.
inline bool parse_int(const std::string &text, int &value) {
	if(text.empty())
		return false;
	size_t i = 0;
	bool negative = false;
	if(text[0] == '-') {
		negative = true;
		i = 1;
		if(i == text.size())
			return false;
	}
	const int64_t limit = negative ? (int64_t)INT_MAX + 1 : (int64_t)INT_MAX;
	int64_t result = 0;
	for(; i < text.size(); i++) {
		char c = text[i];
		if(c < '0' || c > '9')
			return false;
		int digit = c - '0';
		if(result > (limit - digit) / 10)
			return false;
		result = result * 10 + digit;
	}
	value = (int)(negative ? -result : result);
	return true;
}

inline bool charset_allowed(bool is_text, bool charset_explicit) {
	return is_text || !charset_explicit;
}

inline bool rejects_nul(int dtype, const std::string &data) {
	return dtype == pa_apus_crypto::DTYPE_STRING
		&& data.find('\0') != std::string::npos;
}

// argon2id: hash string parsing and formatting

const char *const ARGON2_EMPTY_PASSWORD =
	"apus/crypto: password must not be empty";

enum {
	ARGON2_VERSION = 19,
	ARGON2_DEFAULT_M = 65536,
	ARGON2_DEFAULT_T = 3,
	ARGON2_DEFAULT_P = 4,
	ARGON2_DEFAULT_HASH_LEN = 32,
	ARGON2_SALT_LEN = 16,
	ARGON2_MIN_M = 16384,
	ARGON2_MAX_M = 2097152,
	ARGON2_MIN_T = 1,
	ARGON2_MAX_T = 10,
	ARGON2_MIN_P = 1,
	ARGON2_MAX_P = 8,
	ARGON2_MIN_SALT_LEN = 8,
	ARGON2_MAX_SALT_LEN = 64,
	ARGON2_MIN_HASH_LEN = 16,
	ARGON2_MAX_HASH_LEN = 64
};

enum Argon2_status {
	ARGON2_OK = 0,
	ARGON2_BAD_FORMAT,
	ARGON2_BAD_ALGORITHM,
	ARGON2_BAD_VERSION,
	ARGON2_BAD_PARAMS
};

/// What the adapter must compute for one argon2id-crypt call.
struct Argon2_request {
	unsigned m;      ///< memory in KiB
	unsigned t;      ///< iterations
	unsigned p;      ///< lanes, computed sequentially
	size_t salt_len;
	size_t hash_len;
	bool has_salt;   ///< false: generate ARGON2_SALT_LEN random bytes
	std::string salt;

	Argon2_request():
		m(ARGON2_DEFAULT_M), t(ARGON2_DEFAULT_T), p(ARGON2_DEFAULT_P),
		salt_len(ARGON2_SALT_LEN), hash_len(ARGON2_DEFAULT_HASH_LEN),
		has_salt(false) {
	}
};

/// Standard (RFC 4648) and url-safe base64 alphabets for the envelope.
inline int base64_value_loose(char c) {
	if(c >= 'A' && c <= 'Z')
		return c - 'A';
	if(c >= 'a' && c <= 'z')
		return c - 'a' + 26;
	if(c >= '0' && c <= '9')
		return c - '0' + 52;
	if(c == '+' || c == '-')
		return 62;
	if(c == '/' || c == '_')
		return 63;
	return -1;
}

inline bool base64_is_space(char c) {
	return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

enum Base64_status {
	BASE64_OK = 0,
	BASE64_BAD_CHAR,
	BASE64_UNEXPECTED_END
};

/// Encode bytes as base64: url_safe chooses the alphabet, pad appends '='.
inline std::string base64_encode(const std::string &data, bool url_safe, bool pad) {
	static const char standard_alphabet[] =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	static const char url_alphabet[] =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	const char *alphabet = url_safe ? url_alphabet : standard_alphabet;
	std::string out;
	out.reserve((data.size() + 2) / 3 * 4);
	size_t i = 0;
	while(i + 2 < data.size()) {
		uint32_t triple = ((uint32_t)(unsigned char)data[i] << 16)
			| ((uint32_t)(unsigned char)data[i + 1] << 8)
			| (uint32_t)(unsigned char)data[i + 2];
		out += alphabet[(triple >> 18) & 0x3f];
		out += alphabet[(triple >> 12) & 0x3f];
		out += alphabet[(triple >> 6) & 0x3f];
		out += alphabet[triple & 0x3f];
		i += 3;
	}
	size_t rest = data.size() - i;
	if(rest) {
		uint32_t triple = (uint32_t)(unsigned char)data[i] << 16;
		if(rest == 2)
			triple |= (uint32_t)(unsigned char)data[i + 1] << 8;
		out += alphabet[(triple >> 18) & 0x3f];
		out += alphabet[(triple >> 12) & 0x3f];
		if(rest == 2)
			out += alphabet[(triple >> 6) & 0x3f];
	}
	if(pad)
		while(out.size() % 4)
			out += '=';
	return out;
}

/// Decode a P3C envelope: both alphabets, whitespace anywhere, optional
/// trailing padding. bad_position is the 0-based offset for BAD_CHAR (or the
/// text length for UNEXPECTED_END), matching Parser3's base64.format wording.
inline Base64_status base64_decode_loose(const std::string &text,
		std::string &out, size_t &bad_position) {
	out.clear();
	out.reserve(text.size() / 4 * 3 + 2);
	uint32_t buffer = 0;
	int bits = 0;
	size_t data_chars = 0;
	size_t padding = 0;
	size_t first_padding = std::string::npos;
	for(size_t i = 0; i < text.size(); i++) {
		char c = text[i];
		if(base64_is_space(c))
			continue;
		if(c == '=') {
			if(first_padding == std::string::npos)
				first_padding = i;
			padding++;
			if(padding > 2) {
				bad_position = i;
				return BASE64_BAD_CHAR;
			}
			continue;
		}
		if(padding) {
			bad_position = first_padding;
			return BASE64_BAD_CHAR;
		}
		int value = base64_value_loose(c);
		if(value < 0) {
			bad_position = i;
			return BASE64_BAD_CHAR;
		}
		data_chars++;
		buffer = (buffer << 6) | (uint32_t)value;
		bits += 6;
		if(bits >= 8) {
			bits -= 8;
			out += (char)((buffer >> bits) & 0xff);
		}
	}
	if(data_chars % 4 == 1) {
		bad_position = text.size();
		return BASE64_UNEXPECTED_END;
	}
	if(padding && (data_chars + padding) % 4 != 0) {
		bad_position = first_padding;
		return BASE64_BAD_CHAR;
	}
	if(bits > 0 && (buffer & ((1u << bits) - 1)) != 0) {
		bad_position = text.size();
		return BASE64_BAD_CHAR;
	}
	return BASE64_OK;
}

/// Strict base64 for hash string fields: standard alphabet, no padding.
inline int argon2_base64_value(char c) {
	if(c >= 'A' && c <= 'Z')
		return c - 'A';
	if(c >= 'a' && c <= 'z')
		return c - 'a' + 26;
	if(c >= '0' && c <= '9')
		return c - '0' + 52;
	if(c == '+')
		return 62;
	if(c == '/')
		return 63;
	return -1;
}

inline bool argon2_base64_decode(const std::string &text, std::string &out) {
	if(text.empty() || text.size() % 4 == 1)
		return false;
	out.clear();
	out.reserve(text.size() / 4 * 3 + 2);
	uint32_t buffer = 0;
	int bits = 0;
	for(size_t i = 0; i < text.size(); i++) {
		int value = argon2_base64_value(text[i]);
		if(value < 0)
			return false;
		buffer = (buffer << 6) | (uint32_t)value;
		bits += 6;
		if(bits >= 8) {
			bits -= 8;
			out += (char)((buffer >> bits) & 0xff);
		}
	}
	// Reject non-canonical encodings: the unused low bits of the last
	// character must be zero, otherwise the decoded field would re-encode
	// to a different string than the one the caller supplied.
	if(bits > 0 && (buffer & ((1u << bits) - 1)) != 0)
		return false;
	return true;
}

inline std::string argon2_base64_encode(const std::string &data) {
	return base64_encode(data, false, false);
}

/// Strict UTF-8 check for passwords: overlong forms, surrogates, values
/// above U+10FFFF, stray continuation bytes and truncated sequences are
/// rejected. A password is never silently replaced with '?'.
inline bool valid_utf8(const std::string &text) {
	size_t i = 0;
	while(i < text.size()) {
		unsigned char c = (unsigned char)text[i];
		if(c < 0x80) {
			i++;
			continue;
		}
		size_t extra;
		uint32_t code;
		if((c & 0xe0) == 0xc0) {
			extra = 1;
			code = c & 0x1f;
		} else if((c & 0xf0) == 0xe0) {
			extra = 2;
			code = c & 0x0f;
		} else if((c & 0xf8) == 0xf0) {
			extra = 3;
			code = c & 0x07;
		} else {
			return false;
		}
		if(i + extra >= text.size())
			return false;
		for(size_t j = 1; j <= extra; j++) {
			unsigned char next = (unsigned char)text[i + j];
			if((next & 0xc0) != 0x80)
				return false;
			code = (code << 6) | (next & 0x3f);
		}
		if(extra == 1 && code < 0x80)
			return false;
		if(extra == 2 && code < 0x800)
			return false;
		if(extra == 3 && code < 0x10000)
			return false;
		if(code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
			return false;
		i += extra + 1;
	}
	return true;
}

/// Trim ASCII whitespace at both ends; the password is never trimmed.
inline std::string trim_edges(const std::string &text) {
	size_t begin = 0;
	while(begin < text.size()
			&& (text[begin] == ' ' || text[begin] == '\t'
				|| text[begin] == '\r' || text[begin] == '\n'))
		begin++;
	size_t end = text.size();
	while(end > begin
			&& (text[end - 1] == ' ' || text[end - 1] == '\t'
				|| text[end - 1] == '\r' || text[end - 1] == '\n'))
		end--;
	return text.substr(begin, end - begin);
}

/// Strict unsigned decimal: digits only, no sign, no overflow.
inline bool parse_uint(const std::string &text, unsigned &value) {
	if(text.empty() || text.size() > 10)
		return false;
	// Canonical decimal only: leading zeros would re-encode differently and
	// break "a full hash string returns the same string".
	if(text.size() > 1 && text[0] == '0')
		return false;
	uint64_t result = 0;
	for(size_t i = 0; i < text.size(); i++) {
		if(text[i] < '0' || text[i] > '9')
			return false;
		result = result * 10 + (uint64_t)(text[i] - '0');
		if(result > 0xffffffffu)
			return false;
	}
	value = (unsigned)result;
	return true;
}

inline bool parse_argon2_params(const std::string &text, Argon2_request &request) {
	// exactly "m=...,t=...,p=..."
	if(text.compare(0, 2, "m=") != 0)
		return false;
	size_t comma_t = text.find(",t=");
	if(comma_t == std::string::npos)
		return false;
	size_t comma_p = text.find(",p=", comma_t + 3);
	if(comma_p == std::string::npos)
		return false;
	if(text.find(',', comma_p + 3) != std::string::npos)
		return false;
	unsigned m = 0, t = 0, p = 0;
	if(!parse_uint(text.substr(2, comma_t - 2), m))
		return false;
	if(!parse_uint(text.substr(comma_t + 3, comma_p - comma_t - 3), t))
		return false;
	if(!parse_uint(text.substr(comma_p + 3), p))
		return false;
	request.m = m;
	request.t = t;
	request.p = p;
	return true;
}

/// Parse the optional hash string argument of argon2id-crypt. An empty string or a
/// bare "$argon2id$" means "defaults with a random salt".
inline Argon2_status parse_argon2_hash_string(const std::string &raw,
		Argon2_request &request) {
	request = Argon2_request();
	std::string text = trim_edges(raw);
	if(text.empty() || text == "$argon2id$")
		return ARGON2_OK;
	if(text[0] != '$')
		return ARGON2_BAD_FORMAT;
	if(text.compare(0, 10, "$argon2id$") != 0)
		return ARGON2_BAD_ALGORITHM;

	// fields: "argon2id", "v=19", "m=...,t=...,p=...", optional salt, optional hash
	std::string parts[6];
	size_t count = 0;
	size_t start = 1;
	for(size_t i = 1; i <= text.size(); i++) {
		if(i == text.size() || text[i] == '$') {
			if(count == 6)
				return ARGON2_BAD_FORMAT;
			parts[count++].assign(text, start, i - start);
			start = i + 1;
		}
	}
	// A partial string may end with '$' to mark where the salt goes
	// ("...p=4$"), so a trailing empty field is not a field.
	if(count > 1 && parts[count - 1].empty()) {
		// A partial string may end with '$' where the salt goes; a full hash string
		// (five fields) must not.
		if(count - 1 >= 5)
			return ARGON2_BAD_FORMAT;
		count--;
	}
	if(count > 5)
		return ARGON2_BAD_FORMAT;
	if(count < 2 || parts[0] != "argon2id")
		return ARGON2_BAD_ALGORITHM;
	if(count < 3)
		return ARGON2_BAD_FORMAT;
	char version_field[16];
	snprintf(version_field, sizeof(version_field), "v=%u",
		(unsigned)ARGON2_VERSION);
	if(parts[1] != version_field)
		return parts[1].compare(0, 2, "v=") == 0
			? ARGON2_BAD_VERSION : ARGON2_BAD_FORMAT;
	if(!parse_argon2_params(parts[2], request))
		return ARGON2_BAD_FORMAT;

	bool has_hash = count == 5;
	if(count >= 4) {
		request.has_salt = true;
		if(!argon2_base64_decode(parts[3], request.salt))
			return ARGON2_BAD_FORMAT;
		request.salt_len = request.salt.size();
	}
	if(has_hash) {
		std::string stored;
		if(!argon2_base64_decode(parts[4], stored))
			return ARGON2_BAD_FORMAT;
		request.hash_len = stored.size();
	}

	bool memory_ok = request.m >= (unsigned)ARGON2_MIN_M
		&& request.m <= (unsigned)ARGON2_MAX_M;
	bool time_ok = request.t >= (unsigned)ARGON2_MIN_T
		&& request.t <= (unsigned)ARGON2_MAX_T;
	bool lanes_ok = request.p >= (unsigned)ARGON2_MIN_P
		&& request.p <= (unsigned)ARGON2_MAX_P;
	if(!memory_ok || !time_ok || !lanes_ok)
		return ARGON2_BAD_PARAMS;
	bool salt_ok = request.salt_len >= (size_t)ARGON2_MIN_SALT_LEN
		&& request.salt_len <= (size_t)ARGON2_MAX_SALT_LEN;
	if(request.has_salt && !salt_ok)
		return ARGON2_BAD_PARAMS;
	bool hash_ok = request.hash_len >= (size_t)ARGON2_MIN_HASH_LEN
		&& request.hash_len <= (size_t)ARGON2_MAX_HASH_LEN;
	if(has_hash && !hash_ok)
		return ARGON2_BAD_PARAMS;
	return ARGON2_OK;
}

/// Full hash string for a computed salt and hash, in the canonical order.
inline std::string argon2_hash_string_encode(const Argon2_request &request,
		const std::string &salt, const std::string &hash) {
	char header[64];
	snprintf(header, sizeof(header),
		"$argon2id$v=%u$m=%u,t=%u,p=%u", (unsigned)ARGON2_VERSION,
		request.m, request.t, request.p);
	return std::string(header) + "$" + argon2_base64_encode(salt)
		+ "$" + argon2_base64_encode(hash);
}

/// Class-prefixed text for a rejected hash string (ADR 0008).
inline const char *argon2_status_message(Argon2_status status) {
	switch(status) {
	case ARGON2_BAD_ALGORITHM:
		return "apus/crypto: only argon2id is supported";
	case ARGON2_BAD_VERSION:
		// The adapter formats this one with ARGON2_VERSION.
		return "apus/crypto: argon2id version is not supported";
	case ARGON2_BAD_PARAMS:
		return "apus/crypto: argon2id parameters are out of range: m 16384..2097152 KiB; t 1..10; p 1..8; salt 8..64; hash 16..64";
	case ARGON2_BAD_FORMAT:
	default:
		return "apus/crypto: argon2id hash string must start with $argon2id$";
	}
}

} // namespace apus_crypto_policy

#endif
