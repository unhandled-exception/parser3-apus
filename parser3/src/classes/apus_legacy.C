/** @file
	Parser: @b apus/legacy parser class.

	Temporary bridge for migrating data written by aes-tool/pgcrypto
	"cbc-no-iv" (AES-CBC, zero IV, PKCS#7, base64 without an envelope).
	The class is removed once the migration is over.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "pa_vapus_legacy.h"

#include <cstddef>

#include "pa_vmethod_frame.h"
#include "pa_request.h"
#include "pa_base64.h"
#include "pa_apus_crypto.h"
#include "apus_string_bytes.h"
#include "apus_legacy_policy.h"

#undef override

using pa_apus_crypto::Error;
using pa_apus_crypto::ScopedWipe;

volatile const char * IDENT_APUS_LEGACY_C="$Id$" IDENT_PA_VAPUS_LEGACY_H;

// class

class MApusLegacy: public Methoded {
public:
	MApusLegacy();

	/// only ^apus/legacy:pgAESEncrypt/pgAESDecrypt calls; no object instances
	bool used_directly() override { return false; }
};

// global variable

DECLARE_CLASS_VAR(apus_legacy, new MApusLegacy);

// helpers

[[noreturn]] static void legacy_fail(const Error &error) {
	throw Exception(apus_legacy_policy::error_type(error.code), 0,
		"apus/legacy: %s", error.message.c_str());
}

constexpr char BAD_PADDING_MESSAGE[] =
	"apus/legacy: pgAESDecrypt failed: bad padding (wrong key or corrupted data)";

[[noreturn]] static void legacy_padding_fail() {
	throw Exception(apus_legacy_policy::TYPE_AUTHENTICATION, 0,
		BAD_PADDING_MESSAGE);
}

// methods

static void _pg_aes_encrypt(Request& r, MethodParams& params) {
	const String& data = params.as_string(0, PARAMETER_MUST_BE_STRING);
	const String& key_value = params.as_string(1, PARAMETER_MUST_BE_STRING);

	std::string plaintext = apus_string_bytes_as_is(data, r);
	ScopedWipe plaintext_guard(plaintext);
	std::string key = apus_string_bytes_as_is(key_value, r);
	ScopedWipe key_guard(key);

	if(plaintext.find('\0') != std::string::npos)
		throw Exception(apus_legacy_policy::TYPE_ARGUMENT_INVALID, 0,
			"apus/legacy: string contains \\x00");

	try {
		std::string ciphertext = pa_apus_crypto::cbc_no_iv_encrypt(
			(const unsigned char *)key.data(), key.size(),
			(const unsigned char *)(plaintext.empty() ? "" : plaintext.data()),
			plaintext.size());

		Base64Options options(false);
		const char *encoded = pa_base64_encode(
			ciphertext.data(), ciphertext.size(), options);

		r.write(*new String(encoded, String::L_TAINTED));
	} catch(const Error &error) {
		legacy_fail(error);
	}
}

static void _pg_aes_decrypt(Request& r, MethodParams& params) {
	const String& encoded = params.as_string(0, PARAMETER_MUST_BE_STRING);
	const String& key_value = params.as_string(1, PARAMETER_MUST_BE_STRING);

	std::string raw_token = apus_string_bytes_as_is(encoded, r);

	Base64Options options;
	options.strict = true;
	char *decoded = nullptr;
	std::size_t decoded_size = 0;
	ALTER_EXCEPTION_COMMENT(
		decoded_size = pa_base64_decode(
			raw_token.c_str(), raw_token.size(), decoded, options),
		" in apus/legacy ciphertext");

	if(!decoded || !decoded_size)
		throw Exception(apus_legacy_policy::TYPE_ARGUMENT_INVALID, 0,
			"apus/legacy: ciphertext is empty");

	std::string key = apus_string_bytes_as_is(key_value, r);
	ScopedWipe key_guard(key);
	std::string plaintext;
	ScopedWipe plaintext_guard(plaintext);
	try {
		std::string decrypted = pa_apus_crypto::cbc_no_iv_decrypt(
			(const unsigned char *)key.data(), key.size(),
			(const unsigned char *)decoded, decoded_size);
		plaintext.swap(decrypted);
	} catch(const Error &error) {
		if(error.code == Error::Code::BAD_PADDING)
			legacy_padding_fail();
		legacy_fail(error);
	}

	if(plaintext.find('\0') != std::string::npos)
		throw Exception(apus_legacy_policy::TYPE_ARGUMENT_INVALID, 0,
			"apus/legacy: decoded string contains \\x00");

	r.write(*new String(pa_strdup(plaintext.data(), plaintext.size()),
		String::L_TAINTED));
}

// constructor

MApusLegacy::MApusLegacy(): Methoded("apus/legacy") {
	add_native_method("pgAESEncrypt", Method::CT_STATIC, _pg_aes_encrypt, 2, 2);
	add_native_method("pgAESDecrypt", Method::CT_STATIC, _pg_aes_decrypt, 2, 2);
	// временные молчаливые алиасы для вызовов до camelCase; удалить после миграции прода
	add_native_method("pg-aes-encrypt", Method::CT_STATIC, _pg_aes_encrypt, 2, 2);
	add_native_method("pg-aes-decrypt", Method::CT_STATIC, _pg_aes_decrypt, 2, 2);
}
