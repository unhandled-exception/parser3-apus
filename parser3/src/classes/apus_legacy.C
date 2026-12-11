/** @file
	Parser: @b apus/legacy parser class.

	Temporary bridge for migrating data written by aes-tool/pgcrypto
	"cbc-no-iv" (AES-CBC, zero IV, PKCS#7, base64 without an envelope).
	The class is removed once the migration is over.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "apus_legacy.h"

#include "pa_vmethod_frame.h"
#include "pa_request.h"
#include "pa_base64.h"
#include "pa_apus_crypto.h"

volatile const char * IDENT_APUS_LEGACY_C="$Id$" IDENT_APUS_LEGACY_H;

// global variables

DECLARE_CLASS_VAR(apus_legacy, new MLegacy);

// helpers

/// Raw bytes of a Parser3 string in the source charset: legacy data is
/// byte-oriented, so nothing is transcoded here.
static std::string get_bytes(const String &value, Request& r) {
	String::Body body = value.cstr_to_string_body_untaint(
		String::L_AS_IS, r.connection(false), &r.charsets);
	return std::string(body.cstr(), body.length());
}

static void wipe(std::string &value) {
	if(!value.empty()) {
		volatile char *data = &value[0];
		for(size_t i = 0; i < value.size(); i++)
			data[i] = 0;
	}
	value.clear();
}

static void legacy_fail(const pa_apus_crypto::Error &error) {
	throw Exception(PARSER_RUNTIME, 0, "apus/legacy: %s", error.message.c_str());
}

static const char BAD_PADDING_MESSAGE[] =
	"apus/legacy: pg-aes-decrypt failed: bad padding (wrong key or corrupted data)";

static void legacy_padding_fail() {
	throw Exception(PARSER_RUNTIME, 0, BAD_PADDING_MESSAGE);
}

// methods

static void _pg_aes_encrypt(Request& r, MethodParams& params) {
	const String& data = params.as_string(0, PARAMETER_MUST_BE_STRING);
	const String& key_value = params.as_string(1, PARAMETER_MUST_BE_STRING);

	std::string plaintext = get_bytes(data, r);
	std::string key = get_bytes(key_value, r);

	if(plaintext.find('\0') != std::string::npos) {
		wipe(plaintext);
		wipe(key);
		throw Exception(PARSER_RUNTIME, 0,
			"apus/legacy: string contains \\x00");
	}

	try {
		std::string ciphertext = pa_apus_crypto::cbc_no_iv_encrypt(
			(const unsigned char *)key.data(), key.size(),
			(const unsigned char *)(plaintext.empty() ? "" : plaintext.data()),
			plaintext.size());

		Base64Options options(false);
		const char *encoded = pa_base64_encode(
			ciphertext.data(), ciphertext.size(), options);

		wipe(plaintext);
		wipe(key);
		r.write(*new String(encoded, String::L_TAINTED));
	} catch(const pa_apus_crypto::Error &error) {
		wipe(plaintext);
		wipe(key);
		legacy_fail(error);
	}
}

static void _pg_aes_decrypt(Request& r, MethodParams& params) {
	const String& encoded = params.as_string(0, PARAMETER_MUST_BE_STRING);
	const String& key_value = params.as_string(1, PARAMETER_MUST_BE_STRING);

	String::Body token_body = encoded.cstr_to_string_body_untaint(
		String::L_AS_IS, r.connection(false), &r.charsets);

	Base64Options options;
	options.strict = true;
	char *decoded = 0;
	size_t decoded_size = 0;
	ALTER_EXCEPTION_COMMENT(
		decoded_size = pa_base64_decode(
			token_body.cstr(), token_body.length(), decoded, options),
		" in apus/legacy ciphertext");

	if(!decoded || !decoded_size)
		throw Exception(PARSER_RUNTIME, 0,
			"apus/legacy: ciphertext is empty");

	std::string key = get_bytes(key_value, r);
	std::string plaintext;
	try {
		plaintext = pa_apus_crypto::cbc_no_iv_decrypt(
			(const unsigned char *)key.data(), key.size(),
			(const unsigned char *)decoded, decoded_size);
	} catch(const pa_apus_crypto::Error &error) {
		wipe(key);
		if(error.code == pa_apus_crypto::Error::BAD_PADDING)
			legacy_padding_fail();
		legacy_fail(error);
	}
	wipe(key);

	if(plaintext.find('\0') != std::string::npos) {
		wipe(plaintext);
		throw Exception(PARSER_RUNTIME, 0,
			"apus/legacy: decoded string contains \\x00");
	}

	r.write(*new String(pa_strdup(plaintext.data(), plaintext.size()),
		String::L_TAINTED));
	wipe(plaintext);
}

// constructor

MLegacy::MLegacy(): Methoded("apus/legacy") {
	add_native_method("pg-aes-encrypt", Method::CT_STATIC, _pg_aes_encrypt, 2, 2);
	add_native_method("pg-aes-decrypt", Method::CT_STATIC, _pg_aes_decrypt, 2, 2);
}
