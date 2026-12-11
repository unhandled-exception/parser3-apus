/** @file
	Parser: pure option/value policy for the apus/crypto adapter.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>

	No Parser3 types here: the adapter keeps Value/MethodParams/Request and
	uses this header for the rules that are worth unit testing.
*/

#ifndef PA_APUS_CRYPTO_POLICY_H
#define PA_APUS_CRYPTO_POLICY_H

#include <stddef.h>
#include <string>

#include "pa_apus_crypto.h"

namespace apus_crypto_policy {

const char *const INVALID_OPTION = "apus/crypto: called with invalid option";
const char *const ONLY_BASE64 = "apus/crypto: only base64 format is supported";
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

	Encrypt_options():
		algo(pa_apus_crypto::ALGO_GCM),
		bits(pa_apus_crypto::AES_BITS_256),
		iv_len(pa_apus_crypto::GCM_IV_LEN),
		charset_explicit(false) {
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

inline bool is_base64(const std::string &value) {
	return value == "base64";
}

inline bool valid_bits(int bits) {
	return pa_apus_crypto::is_aes_bits(bits);
}

inline bool valid_length(int length) {
	return pa_apus_crypto::is_password_length(length);
}

/// Upper bound for option values: bits and password lengths are far below it,
/// and it keeps decimal parsing away from int overflow.
const int MAX_OPTION_VALUE = 1000000;

/// Strict decimal parse for option values: optional '-', digits only, no
/// whitespace or '+', value capped at MAX_OPTION_VALUE. On failure returns
/// false and leaves value intact; the caller reports a static message, so the
/// rejected text never reaches an exception source.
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
	int result = 0;
	for(; i < text.size(); i++) {
		char c = text[i];
		if(c < '0' || c > '9')
			return false;
		result = result * 10 + (c - '0');
		if(result > MAX_OPTION_VALUE)
			return false;
	}
	value = negative ? -result : result;
	return true;
}

inline bool charset_allowed(bool is_text, bool charset_explicit) {
	return is_text || !charset_explicit;
}

inline bool rejects_nul(int dtype, const std::string &data) {
	return dtype == pa_apus_crypto::DTYPE_STRING
		&& data.find('\0') != std::string::npos;
}

} // namespace apus_crypto_policy

#endif
