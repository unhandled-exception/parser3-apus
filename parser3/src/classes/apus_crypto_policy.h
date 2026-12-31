/** @file
	Parser: pure option/value policy for the apus/crypto adapter.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>

	No Parser3 types here: the adapter keeps Value/MethodParams/Request and
	uses this header for the rules that are worth unit testing.
*/

#ifndef PA_APUS_CRYPTO_POLICY_H
#define PA_APUS_CRYPTO_POLICY_H

#include <array>
#include <climits>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <string_view>

#include "pa_apus_crypto.h"

namespace apus_crypto_policy {

// Типы исключений apus/crypto (ADR 0008).
inline constexpr const char *const TYPE_ARGUMENT_INVALID =
	"apus.crypto.argument.invalid";
inline constexpr const char *const TYPE_P3C_INVALID =
	"apus.crypto.p3c.invalid";
inline constexpr const char *const TYPE_P3C_AUTHENTICATION =
	"apus.crypto.p3c.authentication";
inline constexpr const char *const TYPE_ARGON2ID_INVALID =
	"apus.crypto.argon2id.invalid";
inline constexpr const char *const TYPE_CHARSET_UNKNOWN =
	"apus.crypto.charset.unknown";
inline constexpr const char *const TYPE_BACKEND_FAILED =
	"apus.crypto.backend.failed";
inline constexpr const char *const TYPE_BACKEND_UNAVAILABLE =
	"apus.crypto.backend.unavailable";

/// Где возник код ошибки ядра: от этого зависит тип для ошибок параметров
/// шифрования, которые ядро проверяет при сборке заголовка P3C.
enum class Error_site : std::uint8_t {
	Generic,
	Encrypt_options
};

/// Переводит код ошибки ядра в публичный тип исключения apus/crypto.
/// OK не бросается; коды вне switch (например, новый код ошибки) попадают
/// в backend.failed.
inline const char *error_type(pa_apus_crypto::Error::Code code,
		Error_site site = Error_site::Generic) noexcept {
	using Code = pa_apus_crypto::Error::Code;
	if(site == Error_site::Encrypt_options
			&& (code == Code::BAD_KEYBITS || code == Code::BAD_CHARSET))
		return TYPE_ARGUMENT_INVALID;
	switch(code) {
	case Code::OK:
		return "";
	case Code::EMPTY_SECRET:
	case Code::BAD_INPUT:
	case Code::BAD_KEY_LEN:
		return TYPE_ARGUMENT_INVALID;
	case Code::BAD_MAGIC:
	case Code::BAD_VERSION:
	case Code::BAD_ALGO:
	case Code::BAD_KDF:
	case Code::BAD_KEYBITS:
	case Code::BAD_DTYPE:
	case Code::BAD_CHARSET:
	case Code::BAD_IV:
	case Code::BAD_TAG:
	case Code::TRUNCATED:
		return TYPE_P3C_INVALID;
	case Code::AUTH_FAILED:
	case Code::BAD_PADDING:
		return TYPE_P3C_AUTHENTICATION;
	case Code::BACKEND_FAILED:
		return TYPE_BACKEND_FAILED;
	case Code::PROVIDER_UNAVAILABLE:
		return TYPE_BACKEND_UNAVAILABLE;
	}
	return TYPE_BACKEND_FAILED;
}

inline constexpr const char *const INVALID_OPTION =
	"apus/crypto: called with invalid option";
inline constexpr const char *const OPTIONS_CHANGED =
	"apus/crypto: options hash was changed by an option value";
inline constexpr const char *const BAD_FORMAT =
	"apus/crypto: only base64 or base64url format is supported";
inline constexpr const char *const BAD_DIGEST_ALGORITHM =
	"apus/crypto: algorithm must be md5, sha1, sha256, sha512, streebog-256 or streebog-512";
inline constexpr const char *const BAD_DIGEST_FORMAT =
	"apus/crypto: format must be hex, base64 or file";
inline constexpr const char *const BAD_MODE = "apus/crypto: mode must be gcm or cbc";
inline constexpr const char *const BAD_CHARSET =
	"apus/crypto: charset must be a string";
inline constexpr const char *const BAD_BITS =
	"apus/crypto: bits must be 128, 192 or 256";
inline constexpr const char *const BAD_LENGTH = "apus/crypto: length must be 8..256";
inline constexpr const char *const CHARSET_WITH_BINARY =
	"apus/crypto: charset is not applicable to binary data";

enum class Option : std::uint8_t {
	Unknown,
	Mode,
	Bits,
	Format,
	Charset
};

inline Option classify_option(std::string_view key) noexcept {
	if(key == "mode")
		return Option::Mode;
	if(key == "bits")
		return Option::Bits;
	if(key == "format")
		return Option::Format;
	if(key == "charset")
		return Option::Charset;
	return Option::Unknown;
}

enum class Format : std::uint8_t {
	Unknown,
	Base64,
	Base64Url
};

enum class Digest_format : std::uint8_t {
	Unknown,
	Hex,
	Base64,
	File
};

enum class Digest_option : std::uint8_t {
	Unknown,
	Format,
	Hmac
};

constexpr pa_apus_crypto::Digest_algorithm classify_digest_algorithm(
		std::string_view name) noexcept {
	for(const pa_apus_crypto::Digest_spec &spec
			: pa_apus_crypto::DIGEST_SPECS)
		if(name == spec.name)
			return spec.id;
	return pa_apus_crypto::Digest_algorithm::Unknown;
}

constexpr Digest_format classify_digest_format(
		std::string_view value) noexcept {
	if(value == "hex")
		return Digest_format::Hex;
	if(value == "base64")
		return Digest_format::Base64;
	if(value == "file")
		return Digest_format::File;
	return Digest_format::Unknown;
}

constexpr Digest_option classify_digest_option(
		std::string_view key) noexcept {
	if(key == "format")
		return Digest_option::Format;
	if(key == "hmac")
		return Digest_option::Hmac;
	return Digest_option::Unknown;
}

inline Format classify_format(std::string_view value) noexcept {
	if(value == "base64")
		return Format::Base64;
	if(value == "base64url")
		return Format::Base64Url;
	return Format::Unknown;
}

struct Encrypt_options {
	pa_apus_crypto::AlgoId algo = pa_apus_crypto::AlgoId::AesGcm;
	int bits = pa_apus_crypto::AES_BITS_256;
	std::size_t iv_len = pa_apus_crypto::GCM_NONCE_BYTES;
	bool charset_explicit = false;
	/// base64url without padding is the default envelope representation.
	Format format = Format::Base64Url;
};

inline bool apply_mode(std::string_view value, Encrypt_options &options) noexcept {
	if(value == "gcm") {
		options.algo = pa_apus_crypto::AlgoId::AesGcm;
		options.iv_len = pa_apus_crypto::GCM_NONCE_BYTES;
		return true;
	}
	if(value == "cbc") {
		options.algo = pa_apus_crypto::AlgoId::AesCbcHmacSha256;
		options.iv_len = pa_apus_crypto::CBC_IV_BYTES;
		return true;
	}
	return false;
}

inline bool valid_bits(int bits) noexcept {
	return pa_apus_crypto::is_aes_bits(bits);
}

inline bool valid_length(int length) noexcept {
	return length >= 0 && pa_apus_crypto::is_password_length(
		static_cast<std::size_t>(length));
}

/// Strict decimal parse for option values: optional '-', digits only, no
/// whitespace or '+'. On failure (including int overflow) returns false and
/// leaves value intact; the caller reports a static message, so the rejected
/// text never reaches an exception source.
inline bool parse_int(std::string_view text, int &value) noexcept {
	if(text.empty())
		return false;
	std::size_t i = 0;
	bool negative = false;
	if(text[0] == '-') {
		negative = true;
		i = 1;
		if(i == text.size())
			return false;
	}
	const std::int64_t limit = negative
		? static_cast<std::int64_t>(INT_MAX) + 1
		: static_cast<std::int64_t>(INT_MAX);
	std::int64_t result = 0;
	for(; i < text.size(); i++) {
		char c = text[i];
		if(c < '0' || c > '9')
			return false;
		int digit = c - '0';
		if(result > (limit - digit) / 10)
			return false;
		result = result * 10 + digit;
	}
	value = static_cast<int>(negative ? -result : result);
	return true;
}

inline bool charset_allowed(bool is_text, bool charset_explicit) noexcept {
	return is_text || !charset_explicit;
}

/// Имя charset без встроенного NUL: get_if_exists принимает C-строку, и без
/// этой проверки имя совпало бы с префиксом до NUL.
inline bool charset_name_has_no_nul(const char *name,
		std::size_t length) noexcept {
	return length == std::strlen(name);
}

inline bool rejects_nul(pa_apus_crypto::Dtype dtype,
		std::string_view data) noexcept {
	return dtype == pa_apus_crypto::Dtype::String
		&& data.find('\0') != std::string_view::npos;
}

// tokenInfo metadata names from ADR 0010

struct Algo_metadata {
	const char *algo;
	const char *mode;
	const char *decrypt_method;
};

constexpr Algo_metadata p3c_algo_metadata(
		pa_apus_crypto::AlgoId algo_id) noexcept {
	const pa_apus_crypto::Algo_spec *spec =
		pa_apus_crypto::find_algo_spec(algo_id);
	if(!spec)
		return { "unknown", "unknown", "none" };
	return { spec->name, spec->mode, spec->decrypt_method };
}

constexpr const char *p3c_algo_name(
		pa_apus_crypto::AlgoId algo_id) noexcept {
	return p3c_algo_metadata(algo_id).algo;
}

constexpr const char *p3c_mode_name(
		pa_apus_crypto::AlgoId algo_id) noexcept {
	return p3c_algo_metadata(algo_id).mode;
}

constexpr const char *p3c_kdf_name(
		pa_apus_crypto::KdfId kdf_id) noexcept {
	return kdf_id == pa_apus_crypto::KdfId::HkdfSha256
		? "hkdf-sha256" : "unknown";
}

constexpr const char *p3c_dtype_name(
		pa_apus_crypto::Dtype dtype) noexcept {
	switch(dtype) {
	case pa_apus_crypto::Dtype::String:
		return "string";
	case pa_apus_crypto::Dtype::Text:
		return "text";
	case pa_apus_crypto::Dtype::Binary:
		return "binary";
	}
	return "unknown";
}

constexpr const char *p3c_decrypt_method(
		pa_apus_crypto::AlgoId algo_id,
		pa_apus_crypto::KdfId kdf_id) noexcept {
	if(kdf_id != pa_apus_crypto::KdfId::HkdfSha256)
		return "none";
	return p3c_algo_metadata(algo_id).decrypt_method;
}

// argon2id: hash string parsing and formatting

inline constexpr const char *const ARGON2_EMPTY_PASSWORD =
	"apus/crypto: password must not be empty";
inline constexpr const char *const ARGON2_INCOMPLETE_HASH_STRING =
	"apus/crypto: argon2id hash string must be complete";
inline constexpr unsigned ARGON2_VERSION = 19;
inline constexpr const char *const ARGON2_VERSION_MESSAGE =
	"apus/crypto: argon2id version must be 19";
static_assert(ARGON2_VERSION == 19,
	"update ARGON2_VERSION_MESSAGE together with ARGON2_VERSION");
inline constexpr unsigned ARGON2_DEFAULT_M_KIB = 65536;
inline constexpr unsigned ARGON2_DEFAULT_T = 3;
inline constexpr unsigned ARGON2_DEFAULT_P = 4;
inline constexpr std::size_t ARGON2_DEFAULT_HASH_BYTES = 32;
inline constexpr std::size_t ARGON2_SALT_BYTES = 16;
inline constexpr unsigned ARGON2_MIN_M_KIB = 16384;
inline constexpr unsigned ARGON2_MAX_M_KIB = 2097152;
inline constexpr unsigned ARGON2_MIN_T = 1;
inline constexpr unsigned ARGON2_MAX_T = 10;
inline constexpr unsigned ARGON2_MIN_P = 1;
inline constexpr unsigned ARGON2_MAX_P = 8;
inline constexpr std::size_t ARGON2_MIN_SALT_BYTES = 8;
inline constexpr std::size_t ARGON2_MAX_SALT_BYTES = 64;
inline constexpr std::size_t ARGON2_MIN_HASH_BYTES = 16;
inline constexpr std::size_t ARGON2_MAX_HASH_BYTES = 64;

enum class Argon2_status : std::uint8_t {
	Ok = 0,
	BadFormat,
	BadAlgorithm,
	BadVersion,
	BadParams,
	Incomplete
};

/// Что адаптер должен вычислить для вызова argonCrypt или argonVerify.
struct Argon2_request {
	unsigned m = ARGON2_DEFAULT_M_KIB;  ///< память, КиБ
	unsigned t = ARGON2_DEFAULT_T;      ///< число итераций
	unsigned p = ARGON2_DEFAULT_P;      ///< полосы (lanes), считаются последовательно
	std::size_t salt_len = ARGON2_SALT_BYTES;
	std::size_t hash_len = ARGON2_DEFAULT_HASH_BYTES;
	bool has_salt = false;  ///< false: сгенерировать ARGON2_SALT_BYTES байт
	std::string salt;
	std::string hash;       ///< декодированный хеш из строки для argonVerify
};

constexpr bool ascii_is_space(char c) noexcept {
	return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

/// Prepare a P3C envelope token for the kernel decoder: map both alphabets
/// to the standard one, and complete missing padding. Mapping is 1:1 and the
/// kernel reports positions against this string, so no earlier offset moves.
inline std::string prepare_envelope_token(std::string_view text) {
	std::string out(text);
	std::size_t data_chars = 0;
	bool padded = false;
	for(std::size_t i = 0; i < out.size(); i++) {
		char c = out[i];
		if(c == '-') {
			out[i] = '+';
			data_chars++;
		} else if(c == '_') {
			out[i] = '/';
			data_chars++;
		} else if(c == '=')
			padded = true;
		else if(!ascii_is_space(c))
			data_chars++;
	}
	if(padded)
		return out;
	std::size_t remainder = data_chars % 4;
	if(remainder == 2)
		out += "==";
	else if(remainder == 3)
		out += "=";
	return out;
}

/// Strict base64 for hash string fields: standard alphabet, no padding.
inline int argon2_base64_value(char c) noexcept {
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

inline bool argon2_base64_decode(std::string_view text, std::string &out) {
	if(text.empty() || text.size() % 4 == 1)
		return false;
	out.clear();
	out.reserve(text.size() / 4 * 3 + 2);
	std::uint32_t buffer = 0;
	int bits = 0;
	for(std::size_t i = 0; i < text.size(); i++) {
		int value = argon2_base64_value(text[i]);
		if(value < 0)
			return false;
		buffer = (buffer << 6) | static_cast<std::uint32_t>(value);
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

inline std::string argon2_base64_encode(std::string_view data) {
	static constexpr char alphabet[] =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	auto byte_value = [](char c) noexcept {
		return static_cast<std::uint32_t>(static_cast<unsigned char>(c));
	};
	std::string out;
	out.reserve((data.size() + 2) / 3 * 4);
	std::size_t i = 0;
	while(i + 2 < data.size()) {
		std::uint32_t triple = (byte_value(data[i]) << 16)
			| (byte_value(data[i + 1]) << 8)
			| byte_value(data[i + 2]);
		out += alphabet[(triple >> 18) & 0x3f];
		out += alphabet[(triple >> 12) & 0x3f];
		out += alphabet[(triple >> 6) & 0x3f];
		out += alphabet[triple & 0x3f];
		i += 3;
	}
	std::size_t rest = data.size() - i;
	if(rest) {
		std::uint32_t triple = byte_value(data[i]) << 16;
		if(rest == 2)
			triple |= byte_value(data[i + 1]) << 8;
		out += alphabet[(triple >> 18) & 0x3f];
		out += alphabet[(triple >> 12) & 0x3f];
		if(rest == 2)
			out += alphabet[(triple >> 6) & 0x3f];
	}
	return out;
}

/// Strict UTF-8 check for passwords: overlong forms, surrogates, values
/// above U+10FFFF, stray continuation bytes and truncated sequences are
/// rejected. A password is never silently replaced with '?'.
inline bool valid_utf8(std::string_view text) noexcept {
	std::size_t i = 0;
	while(i < text.size()) {
		unsigned char c = (unsigned char)text[i];
		if(c < 0x80) {
			i++;
			continue;
		}
		std::size_t extra;
		std::uint32_t code;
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
		for(std::size_t j = 1; j <= extra; j++) {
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
inline std::string trim_edges(std::string_view text) {
	std::size_t begin = 0;
	while(begin < text.size() && ascii_is_space(text[begin]))
		begin++;
	std::size_t end = text.size();
	while(end > begin && ascii_is_space(text[end - 1]))
		end--;
	return std::string(text.substr(begin, end - begin));
}

/// Strict unsigned decimal: digits only, no sign, no overflow.
inline bool parse_uint(std::string_view text, unsigned &value) noexcept {
	if(text.empty() || text.size() > 10)
		return false;
	// Canonical decimal only: leading zeros would re-encode differently and
	// break "a full hash string returns the same string".
	if(text.size() > 1 && text[0] == '0')
		return false;
	std::uint64_t result = 0;
	for(std::size_t i = 0; i < text.size(); i++) {
		if(text[i] < '0' || text[i] > '9')
			return false;
		result = result * 10 + static_cast<std::uint64_t>(text[i] - '0');
		if(result > 0xffffffffu)
			return false;
	}
	value = static_cast<unsigned>(result);
	return true;
}

inline bool parse_argon2_params(std::string_view text, Argon2_request &request) {
	// exactly "m=...,t=...,p=..."
	if(text.compare(0, 2, "m=") != 0)
		return false;
	std::size_t comma_t = text.find(",t=");
	if(comma_t == std::string::npos)
		return false;
	std::size_t comma_p = text.find(",p=", comma_t + 3);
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

/// Parse the optional hash string argument of argonCrypt. An empty string or a
/// bare "$argon2id$" means "defaults with a random salt".
inline Argon2_status parse_argon2_hash_string(std::string_view raw,
		Argon2_request &request) {
	request = Argon2_request();
	std::string text = trim_edges(raw);
	if(text.empty() || text == "$argon2id$")
		return Argon2_status::Ok;
	if(text[0] != '$')
		return Argon2_status::BadFormat;
	if(text.compare(0, 10, "$argon2id$") != 0)
		return Argon2_status::BadAlgorithm;

	// fields: "argon2id", "v=19", "m=...,t=...,p=...", optional salt, optional hash
	std::array<std::string, 6> parts;
	std::size_t count = 0;
	std::size_t start = 1;
	for(std::size_t i = 1; i <= text.size(); i++) {
		if(i == text.size() || text[i] == '$') {
			if(count == parts.size())
				return Argon2_status::BadFormat;
			parts[count++].assign(text, start, i - start);
			start = i + 1;
		}
	}
	// A partial string may end with '$' to mark where the salt goes
	// ("...p=4$"), so a trailing empty field is not a field.
	if(count > 1 && parts[count - 1].empty()) {
		if(count - 1 >= 5)
			return Argon2_status::BadFormat;
		count--;
	}
	if(count > 5)
		return Argon2_status::BadFormat;
	if(count < 2 || parts[0] != "argon2id")
		return Argon2_status::BadAlgorithm;
	if(count < 3)
		return Argon2_status::BadFormat;
	std::array<char, 16> version_field{};
	snprintf(version_field.data(), version_field.size(), "v=%u",
		ARGON2_VERSION);
	if(parts[1] != version_field.data())
		return parts[1].compare(0, 2, "v=") == 0
			? Argon2_status::BadVersion : Argon2_status::BadFormat;
	if(!parse_argon2_params(parts[2], request))
		return Argon2_status::BadFormat;

	bool has_hash = count == 5;
	if(count >= 4) {
		request.has_salt = true;
		if(!argon2_base64_decode(parts[3], request.salt))
			return Argon2_status::BadFormat;
		request.salt_len = request.salt.size();
	}
	if(has_hash) {
		if(!argon2_base64_decode(parts[4], request.hash))
			return Argon2_status::BadFormat;
		request.hash_len = request.hash.size();
	}

	bool memory_ok = request.m >= ARGON2_MIN_M_KIB
		&& request.m <= ARGON2_MAX_M_KIB;
	bool time_ok = request.t >= ARGON2_MIN_T
		&& request.t <= ARGON2_MAX_T;
	bool lanes_ok = request.p >= ARGON2_MIN_P
		&& request.p <= ARGON2_MAX_P;
	if(!memory_ok || !time_ok || !lanes_ok)
		return Argon2_status::BadParams;
	bool salt_ok = request.salt_len >= ARGON2_MIN_SALT_BYTES
		&& request.salt_len <= ARGON2_MAX_SALT_BYTES;
	if(request.has_salt && !salt_ok)
		return Argon2_status::BadParams;
	bool hash_ok = request.hash_len >= ARGON2_MIN_HASH_BYTES
		&& request.hash_len <= ARGON2_MAX_HASH_BYTES;
	if(has_hash && !hash_ok)
		return Argon2_status::BadParams;
	return Argon2_status::Ok;
}

/// Разбирает хеш-строку argonVerify. Принимается только полная PHC-строка
/// из пяти полей; допустимый префикс без соли пароля или хеша даёт Incomplete.
inline Argon2_status parse_argon2_verify_hash_string(std::string_view raw,
		Argon2_request &request) {
	Argon2_status status = parse_argon2_hash_string(raw, request);
	if(status != Argon2_status::Ok)
		return status;
	if(request.salt.empty() || request.hash.empty())
		return Argon2_status::Incomplete;
	return Argon2_status::Ok;
}

/// Full hash string for a computed salt and hash, in the canonical order.
inline std::string argon2_hash_string_encode(const Argon2_request &request,
		std::string_view salt, std::string_view hash) {
	std::array<char, 64> header{};
	snprintf(header.data(), header.size(),
		"$argon2id$v=%u$m=%u,t=%u,p=%u", ARGON2_VERSION,
		request.m, request.t, request.p);
	std::string result(header.data());
	result += "$";
	result += argon2_base64_encode(salt);
	result += "$";
	result += argon2_base64_encode(hash);
	return result;
}

/// Class-prefixed text for a rejected hash string (ADR 0008).
inline const char *argon2_status_message(Argon2_status status) noexcept {
	switch(status) {
	case Argon2_status::BadAlgorithm:
		return "apus/crypto: only argon2id is supported";
	case Argon2_status::BadVersion:
		return ARGON2_VERSION_MESSAGE;
	case Argon2_status::BadParams:
		return "apus/crypto: argon2id parameters are out of range: m 16384..2097152 KiB; t 1..10; p 1..8; salt 8..64; hash 16..64";
	case Argon2_status::Incomplete:
		return ARGON2_INCOMPLETE_HASH_STRING;
	case Argon2_status::BadFormat:
	default:
		return "apus/crypto: argon2id hash string must start with $argon2id$";
	}
}

} // namespace apus_crypto_policy

#endif
