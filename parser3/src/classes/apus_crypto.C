/** @file
	Parser: @b apus/crypto parser class.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "pa_vapus_crypto.h"

#include <limits.h>
#include <string.h>

#include "pa_vmethod_frame.h"
#include "pa_request.h"
#include "pa_vfile.h"
#include "pa_vstring.h"
#include "pa_charset.h"
#include "pa_charsets.h"
#include "pa_base64.h"
#include "pa_apus_crypto.h"
#include "argon2.h"
#include "apus_crypto_policy.h"

using pa_apus_crypto::ScopedWipe;
using pa_apus_crypto::ScopedWipeBytes;
using pa_apus_crypto::wipe;

volatile const char * IDENT_APUS_CRYPTO_C="$Id$" IDENT_PA_VAPUS_CRYPTO_H;

// defines

#define DEFAULT_AES_BITS pa_apus_crypto::AES_BITS_256
#define DEFAULT_PASSWORD_LENGTH 20

// class

class MApusCrypto: public Methoded {
public:
	MApusCrypto();

public: // Methoded
	/// only ^apus/crypto:* calls; no apus/crypto::create or object instances
	bool used_directly() { return false; }
};

// global variable

DECLARE_CLASS_VAR(apus_crypto, new MApusCrypto);

// helpers

static std::string get_data(Value& value, Request& r) {
	if(const String* string = value.get_string()) {
		String::Body body = string->cstr_to_string_body_untaint(
			String::L_AS_IS, r.connection(false), &r.charsets);
		return std::string(body.cstr(), body.length());
	}
	VFile *file = value.as_vfile();
	if(!file)
		throw Exception(PARSER_RUNTIME, 0, "apus/crypto: data must be string or file");
	return std::string(file->value_ptr(), file->value_size());
}

static int get_dtype(Value& value) {
	if(value.get_string())
		return pa_apus_crypto::DTYPE_STRING;
	VFile *file = value.as_vfile();
	if(!file)
		throw Exception(PARSER_RUNTIME, 0, "apus/crypto: data must be string or file");
	return file->is_text_mode() ? pa_apus_crypto::DTYPE_TEXT : pa_apus_crypto::DTYPE_BINARY;
}

static std::string transcode_bytes(const std::string &data,
		Charset& source, Charset& dest) {
	if(&source == &dest)
		return data;
	String::C result = Charset::transcode(
		String::C(data.data(), data.size()), source, dest);
	return std::string(result.str, result.length);
}

static std::string secret_utf8(const String &secret, Request& r) {
	String::Body body = secret.cstr_to_string_body_untaint(
		String::L_AS_IS, r.connection(false), &r.charsets);
	std::string raw(body.cstr(), body.length());
	ScopedWipe raw_guard(raw);
	return transcode_bytes(raw, r.charsets.source(), pa_UTF8_charset);
}

/// Parse a numeric option without letting its text reach an exception source:
/// the rejected value is replaced by the class's static message.
static int parse_int_or_fail(const String &text, const char *message) {
	int result = 0;
	if(!apus_crypto_policy::parse_int(
			std::string(text.cstr(), text.length()), result))
		throw Exception(PARSER_RUNTIME, 0, "%s", message);
	return result;
}

static int option_int(Value &value, const char *message) {
	if(const String *text = value.get_string())
		return parse_int_or_fail(*text, message);
	return value.as_int();
}

/// Resolve a charset name while keeping Parser3's type and base text, but not
/// the name it puts into the exception source.
static Charset& resolve_charset_no_source(const String &name) {
	try {
		return pa_charsets.get(name);
	} catch(const Exception &error) {
		// Only the framework's "unknown charset" carries the name as source;
		// everything else, including uncatchable errors, passes through.
		const char *comment = error.comment(true);
		if(!comment || strcmp(comment, "unknown charset") != 0)
			rethrow;
		throw Exception(error.type(), 0, "%s", comment);
	}
}

static void apus_crypto_fail(const pa_apus_crypto::Error &error) {
	throw Exception(PARSER_RUNTIME, 0, "apus/crypto: %s", error.message.c_str());
}

enum RandomDomain {
	RANDOM_PUBLIC,
	RANDOM_PRIVATE
};

/// Fill a buffer from OpenSSL RAND. RANDOM_PRIVATE selects RAND_priv_bytes for
/// secrets and RANDOM_PUBLIC selects RAND_bytes for public IV/nonce. The error
/// is static and never includes the OpenSSL error stack.
static void random_fill(unsigned char *buffer, size_t size,
		RandomDomain domain) {
	bool ok = false;
	if(size <= (size_t)INT_MAX)
		ok = domain == RANDOM_PRIVATE
			? pa_apus_crypto::openssl::random_private_bytes(buffer, size)
			: pa_apus_crypto::openssl::random_bytes(buffer, size);
	if(!ok)
		throw Exception(PARSER_RUNTIME, 0, apus_crypto_policy::RANDOM_FAILED);
}

static void random_private_fill(unsigned char *buffer, size_t size, void *) {
	random_fill(buffer, size, RANDOM_PRIVATE);
}

// methods

static void _aes_encrypt(Request& r, MethodParams& params) {
	Value& data_value = params[0];
	const String& secret = params.as_string(1, PARAMETER_MUST_BE_STRING);
	std::string plaintext = get_data(data_value, r);
	ScopedWipe plaintext_guard(plaintext);
	int dtype = get_dtype(data_value);
	bool is_text = dtype != pa_apus_crypto::DTYPE_BINARY;

	apus_crypto_policy::Encrypt_options options;
	Charset *payload_charset = &pa_UTF8_charset;

	if(params.count() > 2)
	if(HashStringValue *options_hash = params.as_hash(2)) {
		for(HashStringValue::Iterator i(*options_hash); i; i.next()) {
			String::Body key = i.key();
			std::string key_text(key.cstr(), key.length());
			Value& value = r.process(*i.value());
			switch(apus_crypto_policy::classify_option(key_text)) {
			case apus_crypto_policy::OPTION_MODE: {
				const String& mode = value.as_string();
				std::string mode_text(mode.cstr(), mode.length());
				if(!apus_crypto_policy::apply_mode(mode_text, options))
					throw Exception(PARSER_RUNTIME, 0, apus_crypto_policy::BAD_MODE);
				break;
			}
			case apus_crypto_policy::OPTION_BITS:
				options.bits = option_int(value,
					apus_crypto_policy::BAD_BITS);
				break;
			case apus_crypto_policy::OPTION_FORMAT: {
				const String& format = value.as_string();
				std::string format_text(format.cstr(), format.length());
				options.format =
					apus_crypto_policy::classify_format(format_text);
				if(options.format == apus_crypto_policy::FORMAT_UNKNOWN)
					throw Exception(PARSER_RUNTIME, 0,
						apus_crypto_policy::BAD_FORMAT);
				break;
			}
			case apus_crypto_policy::OPTION_CHARSET:
				options.charset_explicit = true;
				payload_charset = &resolve_charset_no_source(value.as_string());
				break;
			default:
				throw Exception(PARSER_RUNTIME, 0, apus_crypto_policy::INVALID_OPTION);
			}
		}
	}

	if(!apus_crypto_policy::charset_allowed(is_text, options.charset_explicit))
		throw Exception(PARSER_RUNTIME, 0, apus_crypto_policy::CHARSET_WITH_BINARY);
	if(is_text) {
		std::string transcoded = transcode_bytes(plaintext,
			r.charsets.source(), *payload_charset);
		wipe(plaintext);
		plaintext.swap(transcoded);
	}
	if(apus_crypto_policy::rejects_nul(dtype, plaintext))
		throw Exception(PARSER_RUNTIME, 0,
			"apus/crypto: string contains \\x00; save to a binary file first");

	unsigned char iv[pa_apus_crypto::MAX_IV_LEN];
	random_fill(iv, options.iv_len, RANDOM_PUBLIC);

	pa_apus_crypto::Input input;
	input.algo = options.algo;
	input.bits = options.bits;
	input.dtype = dtype;
	input.charset = is_text ? payload_charset->NAME().cstr() : "";
	input.iv = iv;
	input.iv_len = options.iv_len;

	std::string key = secret_utf8(secret, r);
	ScopedWipe key_guard(key);
	try {
		std::string envelope = pa_apus_crypto::seal(input,
			(const unsigned char *)(plaintext.empty() ? "" : plaintext.data()),
			plaintext.size(),
			(const unsigned char *)key.data(), key.size());

		Base64Options base64_options(false);
		if(options.format == apus_crypto_policy::FORMAT_BASE64URL) {
			base64_options.pad = false;
			base64_options.set_url_safe_abc();
		}
		const char *encoded = pa_base64_encode(
			envelope.data(), envelope.size(), base64_options);
		r.write(*new String(encoded, String::L_TAINTED));
	} catch(const pa_apus_crypto::Error &error) {
		apus_crypto_fail(error);
	}
}

static void _aes_genkey(Request& r, MethodParams& params) {
	const char *const message = apus_crypto_policy::BAD_BITS;
	int bits = DEFAULT_AES_BITS;

	if(params.count() > 0) {
		if(params[0].is("double")) {
			double value = params.as_double(0, message, r);
			if(!(value >= pa_apus_crypto::AES_BITS_128
					&& value <= pa_apus_crypto::AES_BITS_256)
					|| value != (int)value
					|| !apus_crypto_policy::valid_bits((int)value))
				throw Exception(PARSER_RUNTIME, 0, message);
			bits = (int)value;
		} else {
			const String *text = params[0].get_string();
			if(text) {
				if(!text->is_empty())
					bits = parse_int_or_fail(*text, message);
			} else if(params[0].is("int"))
				bits = params.as_int(0, message, r);
			else
				throw Exception(PARSER_RUNTIME, 0, message);
		}
	}

	if(!apus_crypto_policy::valid_bits(bits))
		throw Exception(PARSER_RUNTIME, 0, message);

	size_t key_len = bits / pa_apus_crypto::BITS_PER_BYTE;
	unsigned char key[pa_apus_crypto::MAX_AES_KEY_LEN];
	ScopedWipeBytes key_guard(key, sizeof(key));
	random_fill(key, key_len, RANDOM_PRIVATE);
	std::string encoded = pa_apus_crypto::base64url_encode(key, key_len);
	ScopedWipe encoded_guard(encoded);
	r.write(*new String(pa_strdup(encoded.data(), encoded.size()),
		String::L_CLEAN));
}

static void _genpassword(Request& r, MethodParams& params) {
	const char *const message = apus_crypto_policy::BAD_LENGTH;
	int length = DEFAULT_PASSWORD_LENGTH;

	if(params.count() > 0) {
		if(params[0].is("double")) {
			double value = params.as_double(0, message, r);
			if(!(value >= pa_apus_crypto::GENPASSWORD_MIN_LENGTH
					&& value <= pa_apus_crypto::GENPASSWORD_MAX_LENGTH)
					|| value != (int)value
					|| !apus_crypto_policy::valid_length((int)value))
				throw Exception(PARSER_RUNTIME, 0, message);
			length = (int)value;
		} else {
			const String *text = params[0].get_string();
			if(text) {
				if(!text->is_empty())
					length = parse_int_or_fail(*text, message);
			} else if(params[0].is("int"))
				length = params.as_int(0, message, r);
			else
				throw Exception(PARSER_RUNTIME, 0, message);
		}
	}

	if(!apus_crypto_policy::valid_length(length))
		throw Exception(PARSER_RUNTIME, 0, message);

	try {
		std::string password = pa_apus_crypto::genpassword(
			(size_t)length, random_private_fill, 0);
		ScopedWipe password_guard(password);
		r.write(*new String(pa_strdup(password.data(), password.size()),
			String::L_CLEAN));
	} catch(const pa_apus_crypto::Error &error) {
		apus_crypto_fail(error);
	}
}

static void _aes_decrypt(Request& r, MethodParams& params) {
	const String& encoded = params.as_string(0, PARAMETER_MUST_BE_STRING);
	const String& secret = params.as_string(1, PARAMETER_MUST_BE_STRING);

	if(params.count() > 2)
	if(HashStringValue *options = params.as_hash(2)) {
		for(HashStringValue::Iterator i(*options); i; i.next()) {
			String::Body key = i.key();
			std::string key_text(key.cstr(), key.length());
			switch(apus_crypto_policy::classify_option(key_text)) {
			case apus_crypto_policy::OPTION_FORMAT: {
				const String& format = r.process(*i.value()).as_string();
				// Both alphabets are accepted on read; the option only
				// rejects unknown values.
				if(apus_crypto_policy::classify_format(
						std::string(format.cstr(), format.length()))
						== apus_crypto_policy::FORMAT_UNKNOWN)
					throw Exception(PARSER_RUNTIME, 0,
						apus_crypto_policy::BAD_FORMAT);
				break;
			}
			default:
				throw Exception(PARSER_RUNTIME, 0, apus_crypto_policy::INVALID_OPTION);
			}
		}
	}

	String::Body token_body = encoded.cstr_to_string_body_untaint(
		String::L_AS_IS, r.connection(false), &r.charsets);
	std::string token = apus_crypto_policy::prepare_envelope_token(
		std::string(token_body.cstr(), token_body.length()));
	Base64Options base64_options;
	base64_options.strict = true;
	char *decoded = 0;
	size_t decoded_size = 0;

	ALTER_EXCEPTION_COMMENT(
		decoded_size = pa_base64_decode(
			token.data(), token.size(), decoded, base64_options),
		" in apus/crypto envelope");

	if(!decoded || !decoded_size)
		throw Exception(PARSER_RUNTIME, 0,
			"apus/crypto: P3C envelope is empty");

	std::string key = secret_utf8(secret, r);
	ScopedWipe key_guard(key);
	pa_apus_crypto::Opened opened;
	try {
		pa_apus_crypto::open_into(
			std::string(decoded, decoded_size),
			(const unsigned char *)key.data(), key.size(), opened);
	} catch(const pa_apus_crypto::Error &error) {
		apus_crypto_fail(error);
	}

	std::string plaintext;
	plaintext.swap(opened.plaintext);
	ScopedWipe plaintext_guard(plaintext);
	if(opened.dtype != pa_apus_crypto::DTYPE_BINARY) {
		Charset& payload = opened.charset.empty()
			? pa_UTF8_charset
			: resolve_charset_no_source(String(pa_strdup(opened.charset.c_str(),
				opened.charset.size())));
		std::string transcoded = transcode_bytes(plaintext, payload,
			r.charsets.source());
		wipe(plaintext);
		plaintext.swap(transcoded);
	}

	if(opened.dtype == pa_apus_crypto::DTYPE_STRING) {
		if(apus_crypto_policy::rejects_nul(opened.dtype, plaintext))
			throw Exception(PARSER_RUNTIME, 0,
				"apus/crypto: decoded string contains \\x00");
		r.write(*new String(pa_strdup(plaintext.data(), plaintext.size()),
			String::L_TAINTED));
	} else {
		char *buffer = new(PointerFreeGC) char[plaintext.size() + 1];
		if(!plaintext.empty())
			memcpy(buffer, plaintext.data(), plaintext.size());
		buffer[plaintext.size()] = 0;
		VFile& file = *new VFile;
		if(opened.dtype == pa_apus_crypto::DTYPE_TEXT)
			file.set(true, true, buffer, plaintext.size(), 0, 0, &r);
		else
			file.set_binary(true, buffer, plaintext.size(), 0, 0, &r);
		r.write(file);
	}
}


static void argon2_status_fail(apus_crypto_policy::Argon2_status status) {
	if(status == apus_crypto_policy::ARGON2_BAD_VERSION)
		throw Exception(PARSER_RUNTIME, 0,
			"apus/crypto: argon2id version must be %u",
			(unsigned)apus_crypto_policy::ARGON2_VERSION);
	throw Exception(PARSER_RUNTIME, 0,
		apus_crypto_policy::argon2_status_message(status));
}

/// Password bytes that the source charset maps to UTF-8 byte for byte.
/// Unmappable bytes would be replaced with '?', so two different passwords
/// would hash the same; reject them instead. For a UTF-8 source the bytes
/// are checked directly, because transcoding is an identity there.
static std::string password_utf8_strict(const String &value, Request& r) {
	String::Body body = value.cstr_to_string_body_untaint(
		String::L_AS_IS, r.connection(false), &r.charsets);
	std::string raw(body.cstr(), body.length());
	ScopedWipe raw_guard(raw);
	Charset& source = r.charsets.source();
	std::string utf8 = transcode_bytes(raw, source, pa_UTF8_charset);
	if(source.isUTF8()) {
		if(!apus_crypto_policy::valid_utf8(utf8)) {
			wipe(utf8);
			throw Exception(PARSER_RUNTIME, 0,
				"apus/crypto: password is not valid UTF-8");
		}
		return utf8;
	}
	std::string back = transcode_bytes(utf8, pa_UTF8_charset, source);
	ScopedWipe back_guard(back);
	if(back != raw) {
		wipe(utf8);
		throw Exception(PARSER_RUNTIME, 0,
			"apus/crypto: password cannot be converted from the source "
			"charset to UTF-8");
	}
	return utf8;
}

/// Hash string as UTF-8: it is ASCII, but travels in the source charset like
/// every other Parser3 string.
static std::string hash_string_utf8(const String &text, Request& r) {
	String::Body body = text.cstr_to_string_body_untaint(
		String::L_AS_IS, r.connection(false), &r.charsets);
	std::string raw(body.cstr(), body.length());
	return transcode_bytes(raw, r.charsets.source(), pa_UTF8_charset);
}

static void _argon2id_crypt(Request& r, MethodParams& params) {
	const String& password_string =
		params.as_string(0, PARAMETER_MUST_BE_STRING);
	std::string password = password_utf8_strict(password_string, r);
	ScopedWipe password_guard(password);
	if(password.empty())
		throw Exception(PARSER_RUNTIME, 0,
			apus_crypto_policy::ARGON2_EMPTY_PASSWORD);

	apus_crypto_policy::Argon2_request request;
	if(params.count() > 1) {
		apus_crypto_policy::Argon2_status status =
			apus_crypto_policy::parse_argon2_hash_string(
				hash_string_utf8(params.as_string(1, PARAMETER_MUST_BE_STRING), r),
				request);
		if(status != apus_crypto_policy::ARGON2_OK)
			argon2_status_fail(status);
	}

	std::string salt;
	salt.swap(request.salt);
	if(!request.has_salt) {
		// A call without a salt always means a fresh ARGON2_SALT_LEN salt.
		unsigned char generated_salt[apus_crypto_policy::ARGON2_SALT_LEN];
		ScopedWipeBytes generated_salt_guard(generated_salt,
			sizeof(generated_salt));
		random_fill(generated_salt, apus_crypto_policy::ARGON2_SALT_LEN,
			RANDOM_PRIVATE);
		salt.assign((const char *)generated_salt,
			apus_crypto_policy::ARGON2_SALT_LEN);
	}

	std::string hash((size_t)request.hash_len, '\0');
	int result = argon2id_hash_raw(request.t, request.m, request.p,
		&password[0], password.size(),
		&salt[0], salt.size(),
		&hash[0], hash.size());
	if(result != ARGON2_OK)
		throw Exception(PARSER_RUNTIME, 0, "apus/crypto: %s",
			argon2_error_message(result));

	std::string hash_string = apus_crypto_policy::argon2_hash_string_encode(
		request, salt, hash);
	r.write(*new String(pa_strdup(hash_string.data(), hash_string.size()),
		String::L_CLEAN));
}

static void _openssl_version(Request& r, MethodParams&) {
	r.write(*new VString(pa_apus_crypto::openssl_version()));
}

// constructor

MApusCrypto::MApusCrypto(): Methoded("apus/crypto") {
	add_native_method("aes-encrypt", Method::CT_STATIC, _aes_encrypt, 2, 3);
	add_native_method("aes-decrypt", Method::CT_STATIC, _aes_decrypt, 2, 3);
	add_native_method("aes-genkey", Method::CT_STATIC, _aes_genkey, 0, 1);
	add_native_method("genpassword", Method::CT_STATIC, _genpassword, 0, 1);
	add_native_method("argon2id-crypt", Method::CT_STATIC, _argon2id_crypt, 1, 2);
	add_native_method("openssl-version", Method::CT_STATIC, _openssl_version, 0, 0);
}
