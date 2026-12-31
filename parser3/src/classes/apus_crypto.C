/** @file
	Parser: @b apus/crypto parser class.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "pa_vapus_crypto.h"

#include <array>
#include <climits>
#include <cstddef>
#include <cstring>
#include <string_view>

#include "pa_vmethod_frame.h"
#include "pa_request.h"
#include "pa_vbool.h"
#include "pa_vfile.h"
#include "pa_vhash.h"
#include "pa_vobject.h"
#include "pa_vstring.h"
#include "pa_charset.h"
#include "pa_charsets.h"
#include "pa_base64.h"
#include "pa_common.h"
#include "pa_apus_crypto.h"
#include "pa_apus_crypto_openssl.h"
#include "apus_crypto_policy.h"
#include "apus_options.h"
#include "apus_string_bytes.h"

#undef override

using pa_apus_crypto::Dtype;
using pa_apus_crypto::Error;
using pa_apus_crypto::ScopedWipe;
using pa_apus_crypto::ScopedWipeBytes;
using pa_apus_crypto::wipe;

volatile const char * IDENT_APUS_CRYPTO_C="$Id$" IDENT_PA_VAPUS_CRYPTO_H;

// defines

constexpr int DEFAULT_AES_BITS = pa_apus_crypto::AES_BITS_256;
constexpr int DEFAULT_PASSWORD_CHARS = 20;
constexpr const char *const APUS_CRYPTO_CLASS = "apus/crypto";
constexpr Apus_option_owner APUS_CRYPTO_OPTION_OWNER = {
	APUS_CRYPTO_CLASS, apus_crypto_policy::TYPE_ARGUMENT_INVALID
};

// class

class MApusCrypto: public Methoded {
public:
	MApusCrypto();

	/// only ^apus/crypto:* calls; no apus/crypto::create or object instances
	bool used_directly() override { return false; }
};

// global variable

DECLARE_CLASS_VAR(apus_crypto, new MApusCrypto);

// helpers

/// VObject::as_vfile() сообщает об отсутствии file-результата у скаляра
/// ошибкой parser.runtime апстрима. Адаптер отличает этот случай от ошибок
/// самого getter'а только по этому контракту; golden apus-014 закрепляет
/// file-скаляр, не-file скаляр и проброс ошибки getter'а.
static bool missing_file_scalar(const Exception &error) {
	return strcmp(error.type(), PARSER_RUNTIME) == 0
		&& strstr(error.comment(), "does not have file value");
}

/// Возвращает VFile для VFile или VObject с file-скаляром; для остальных
/// типов — null. Если скаляр есть, но вернул не файл, сохраняем ошибку
/// класса у вызывающего; ошибки самого getter'а пробрасываются.
static VFile *try_file_value(Value& value) {
	if(VFile *file = dynamic_cast<VFile *>(&value))
		return file;
	VObject *object = dynamic_cast<VObject *>(&value);
	if(!object)
		return 0;
	if(!object->get_class()->get_scalar(*object))
		return 0;
	try {
		return object->as_vfile();
	} catch(const Exception &error) {
		if(missing_file_scalar(error))
			return 0;
		throw;
	}
}

static std::string get_bytes_value(Value& value, Request& r,
		const char *what) {
	if(const String* string = value.get_string())
		return apus_string_bytes_as_is(*string, r);
	if(VFile *file = try_file_value(value))
		return std::string(file->value_ptr(), file->value_size());
	throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
		"apus/crypto: %s must be string or file", what);
}

static std::string get_data(Value& value, Request& r) {
	return get_bytes_value(value, r, "data");
}

static Dtype get_dtype(Value& value) {
	if(value.get_string())
		return Dtype::String;
	VFile *file = try_file_value(value);
	if(!file)
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
			"apus/crypto: data must be string or file");
	return file->is_text_mode() ? Dtype::Text : Dtype::Binary;
}

static std::string transcode_bytes(const std::string &data,
		Charset& source, Charset& dest) {
	if(&source == &dest)
		return data;
	String::C result = Charset::transcode(
		String::C(data.data(), data.size()), source, dest);
	return std::string(result.str, result.length);
}

static HashStringValue *optional_options_hash(MethodParams &params) {
	if(params.count() <= 2)
		return 0;
	return params.as_hash(2);
}

static std::string get_token(Value& value, Request& r) {
	return get_bytes_value(value, r, "token");
}

/// Decode a base64url/base64 envelope token with the shared P3C error context.
static std::string decode_envelope_token(const std::string &raw) {
	std::string token = apus_crypto_policy::prepare_envelope_token(raw);
	Base64Options base64_options;
	base64_options.strict = true;
	char *decoded = nullptr;
	std::size_t decoded_size = 0;

	ALTER_EXCEPTION_COMMENT(
		decoded_size = pa_base64_decode(
			token.data(), token.size(), decoded, base64_options),
		" in apus/crypto envelope");

	if(!decoded || !decoded_size)
		throw Exception(apus_crypto_policy::TYPE_P3C_INVALID, 0,
			"apus/crypto: P3C envelope is empty");
	return std::string(decoded, decoded_size);
}

/// Strictly normalize text from the source charset to UTF-8: unmappable
/// bytes would be replaced with '?', so different inputs could give the same
/// UTF-8 bytes; reject them instead.
static std::string text_utf8_strict(const String &value, Request& r,
		const char *invalid_utf8_message,
		const char *convert_message) {
	std::string raw = apus_string_bytes_as_is(value, r);
	ScopedWipe raw_guard(raw);
	Charset& source = r.charsets.source();
	std::string utf8 = transcode_bytes(raw, source, pa_UTF8_charset);
	try {
		if(source.isUTF8()) {
			if(!apus_crypto_policy::valid_utf8(utf8))
				throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
					"%s", invalid_utf8_message);
			return utf8;
		}
		std::string back = transcode_bytes(utf8, pa_UTF8_charset, source);
		ScopedWipe back_guard(back);
		if(back != raw)
			throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
				"%s", convert_message);
		return utf8;
	} catch(...) {
		wipe(utf8);
		throw;
	}
}

static std::string secret_utf8_strict(const String &secret, Request& r) {
	return text_utf8_strict(secret, r,
		"apus/crypto: secret is not valid UTF-8",
		"apus/crypto: secret cannot be converted from the source charset "
		"to UTF-8");
}

/// Parse a numeric option without letting its text reach an exception source:
/// the rejected value is replaced by the class's static message.
static int parse_int_or_fail(const String &text, const char *message) {
	int result = 0;
	if(!apus_crypto_policy::parse_int(
			std::string_view(text.cstr(), text.length()), result))
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
			"%s", message);
	return result;
}

static int option_int(Value &value, const char *message) {
	const String *text = value.get_string();
	if(!text)
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0, message);
	return parse_int_or_fail(*text, message);
}

/// Строковое значение опции; значение без строкового представления
/// отклоняется статическим сообщением класса без эха типа и значения.
static const String &option_string(Value &value, const char *message) {
	const String *text = value.get_string();
	if(!text)
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
			"%s", message);
	return *text;
}

static apus_crypto_policy::Format option_format(Value &value) {
	const String &format = option_string(value,
		apus_crypto_policy::BAD_FORMAT);
	apus_crypto_policy::Format parsed = apus_crypto_policy::classify_format(
		std::string_view(format.cstr(), format.length()));
	if(parsed == apus_crypto_policy::Format::Unknown)
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
			apus_crypto_policy::BAD_FORMAT);
	return parsed;
}

/// Необязательный числовой аргумент метода: пустая строка берёт значение
/// по умолчанию, значение типа `double` должно быть целым, значения без
/// строкового представления класс отклоняет.
static int parse_numeric_argument(MethodParams &params, Request& r,
		int default_value, const char *message, bool (*valid)(int) noexcept) {
	int result = default_value;
	if(params.count() > 0) {
		if(params[0].is("double")) {
			double value = params.as_double(0, message, r);
			if(!(value >= INT_MIN && value <= INT_MAX)
					|| value != static_cast<int>(value))
				throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
					message);
			result = static_cast<int>(value);
		} else if(const String *text = params[0].get_string()) {
			if(!text->is_empty())
				result = parse_int_or_fail(*text, message);
		} else {
			throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
				message);
		}
	}
	if(!valid(result))
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0, message);
	return result;
}

/// Находит charset по имени, сохраняя тип и базовый текст ошибки, но не имя
/// charset в source. Строка с \x00 не должна совпасть с префиксом имени.
static Charset& resolve_charset_no_source(const String &name) {
	if(apus_crypto_policy::charset_name_has_no_nul(name.cstr(), name.length())) {
		if(Charset *charset = pa_charsets.get_if_exists(name.cstr()))
			return *charset;
	}
	throw Exception(apus_crypto_policy::TYPE_CHARSET_UNKNOWN, 0,
		"unknown charset");
}

/// Бросает parser.interrupted, если запрос прерван по таймауту.
static void throw_if_interrupted(Request &r) {
	apus_throw_if_interrupted(r);
}

/// Пара ключ/значение опции, снятая до исполнения кода её значения.
struct Option_pair {
	String::Body key;
	Value *value = nullptr;
};

/// Снимок пар опций в GC-памяти Parser3: значение опции может изменить хеш,
/// поэтому обход идёт по снимку, а не по живому хешу. Инвариант: память
/// PointerGC сканируется сборщиком, поэтому ключи и значения живы до конца
/// обхода даже после удаления пар из хеша.
class Option_snapshot {
public:
	explicit Option_snapshot(const HashStringValue &options)
		: fsize(static_cast<std::size_t>(options.count())),
		  fpairs(fsize ? new(PointerGC) Option_pair[fsize] : nullptr) {
		std::size_t index = 0;
		for(HashStringValue::Iterator i(options); i; i.next(), index++) {
			fpairs[index].key = i.key();
			fpairs[index].value = i.value();
		}
	}
	std::size_t size() const noexcept { return fsize; }
	const Option_pair &operator[](std::size_t index) const noexcept {
		return fpairs[index];
	}
	const Option_pair *begin() const noexcept { return fpairs; }
	const Option_pair *end() const noexcept {
		return fpairs ? fpairs + fsize : nullptr;
	}
private:
	std::size_t fsize;
	Option_pair *fpairs;
};

/// Проверяет, что хеш опций не изменился во время обработки значений.
static bool options_changed(const HashStringValue &options,
		const Option_snapshot &snapshot) {
	if(static_cast<std::size_t>(options.count()) != snapshot.size())
		return true;
	std::size_t index = 0;
	for(HashStringValue::Iterator i(options); i; i.next()) {
		const Option_pair &saved = snapshot[index++];
		if(i.key() != saved.key || i.value() != saved.value)
			return true;
	}
	return false;
}

/// Обходит снимок опций и после обработки проверяет, что хеш не изменился.
/// Инвариант: visitor видит только пары, снятые до исполнения кода; при
/// изменении хеша настройки отбрасываются вместе с исключением.
template<typename Visitor>
static void visit_options(HashStringValue &options_hash, Visitor visitor) {
	const Option_snapshot snapshot(options_hash);
	for(const Option_pair &option : snapshot)
		visitor(option);
	if(options_changed(options_hash, snapshot))
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
			apus_crypto_policy::OPTIONS_CHANGED);
}

/// Применяет опции шифрования к настройкам и charset payload; значения
/// опций исполняются как код, поэтому хеш опций сверяется со снимком.
/// allow_mode_bits выключен для gostEncrypt: $.mode и $.bits там запрещены.
static void apply_encrypt_options(Request &r, HashStringValue &options_hash,
		apus_crypto_policy::Encrypt_options &options,
		Charset *&payload_charset, bool allow_mode_bits) {
	visit_options(options_hash, [&](const Option_pair &option) {
		const String::Body &key = option.key;
		const std::string_view key_text(key.cstr(), key.length());
		Value &value = apus_option_value(r, *option.value,
			APUS_CRYPTO_OPTION_OWNER);
		switch(apus_crypto_policy::classify_option(key_text)) {
		case apus_crypto_policy::Option::Mode: {
			if(!allow_mode_bits)
				throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
					apus_crypto_policy::INVALID_OPTION);
			const String &mode = option_string(value,
				apus_crypto_policy::BAD_MODE);
			std::string_view mode_text(mode.cstr(), mode.length());
			if(!apus_crypto_policy::apply_mode(mode_text, options))
				throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
					apus_crypto_policy::BAD_MODE);
			break;
		}
		case apus_crypto_policy::Option::Bits:
			if(!allow_mode_bits)
				throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
					apus_crypto_policy::INVALID_OPTION);
			options.bits = option_int(value, apus_crypto_policy::BAD_BITS);
			break;
		case apus_crypto_policy::Option::Format:
			options.format = option_format(value);
			break;
		case apus_crypto_policy::Option::Charset: {
			const String &charset_value = option_string(value,
				apus_crypto_policy::BAD_CHARSET);
			if(charset_value.is_empty()) {
				options.charset_explicit = false;
				payload_charset = &pa_UTF8_charset;
			} else {
				options.charset_explicit = true;
				payload_charset = &resolve_charset_no_source(charset_value);
			}
			break;
		}
		default:
			throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
				apus_crypto_policy::INVALID_OPTION);
		}
	});
}

/// Проверяет опции aesDecrypt; хеш опций защищён снимком так же, как при
/// шифровании.
static void validate_decrypt_options(Request &r,
		HashStringValue &options_hash) {
	visit_options(options_hash, [&](const Option_pair &option) {
		const String::Body &key = option.key;
		const std::string_view key_text(key.cstr(), key.length());
		switch(apus_crypto_policy::classify_option(key_text)) {
		case apus_crypto_policy::Option::Format:
			// При чтении допускаются оба алфавита; опция лишь отвергает
			// неизвестные значения.
			(void)option_format(apus_option_value(r, *option.value,
				APUS_CRYPTO_OPTION_OWNER));
			break;
		default:
			throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
				apus_crypto_policy::INVALID_OPTION);
		}
	});
}

[[noreturn]] static void apus_crypto_fail(const Error &error,
		apus_crypto_policy::Error_site site =
			apus_crypto_policy::Error_site::Generic) {
	throw Exception(apus_crypto_policy::error_type(error.code, site), 0,
		"apus/crypto: %s", error.message.c_str());
}

static void random_private_fill(unsigned char *buffer, std::size_t size, void *) {
	pa_apus_crypto::random_private_bytes(buffer, size);
}

// methods

static void encrypt_p3c(Request& r, MethodParams& params, bool gost) {
	Value& data_value = params[0];
	const String& secret = params.as_string(1, PARAMETER_MUST_BE_STRING);
	std::string plaintext = get_data(data_value, r);
	ScopedWipe plaintext_guard(plaintext);
	Dtype dtype = get_dtype(data_value);
	bool is_text = dtype != Dtype::Binary;

	apus_crypto_policy::Encrypt_options options;
	if(gost) {
		options.algo = pa_apus_crypto::AlgoId::KuznyechikMgm;
		options.bits = pa_apus_crypto::AES_BITS_256;
		options.iv_len = pa_apus_crypto::MGM_IV_BYTES;
	}
	Charset *payload_charset = &pa_UTF8_charset;

	if(HashStringValue *options_hash = optional_options_hash(params))
		apply_encrypt_options(r, *options_hash, options, payload_charset, !gost);

	if(!apus_crypto_policy::charset_allowed(is_text, options.charset_explicit))
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
			apus_crypto_policy::CHARSET_WITH_BINARY);
	if(is_text) {
		std::string transcoded = transcode_bytes(plaintext,
			r.charsets.source(), *payload_charset);
		wipe(plaintext);
		plaintext.swap(transcoded);
	}
	if(apus_crypto_policy::rejects_nul(dtype, plaintext))
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
			"apus/crypto: string contains \\x00; save to a binary file first");

	std::array<unsigned char, pa_apus_crypto::MAX_IV_BYTES> iv{};

	pa_apus_crypto::Input input;
	input.algo = options.algo;
	input.bits = options.bits;
	input.dtype = dtype;
	input.charset = is_text ? payload_charset->NAME().cstr() : "";
	input.iv = iv.data();
	input.iv_len = options.iv_len;

	std::string key = secret_utf8_strict(secret, r);
	ScopedWipe key_guard(key);
	try {
		pa_apus_crypto::random_bytes(iv.data(), options.iv_len);
		if(gost)
			iv[0] &= 0x7f; // MGM ICN is 127 bits: the high bit stays zero
		throw_if_interrupted(r);
		std::string envelope = pa_apus_crypto::seal(input,
			(const unsigned char *)(plaintext.empty() ? "" : plaintext.data()),
			plaintext.size(),
			(const unsigned char *)key.data(), key.size());
		throw_if_interrupted(r);

		Base64Options base64_options(false);
		if(options.format == apus_crypto_policy::Format::Base64Url) {
			base64_options.pad = false;
			base64_options.set_url_safe_abc();
		}
		const char *encoded = pa_base64_encode(
			envelope.data(), envelope.size(), base64_options);
		r.write(*new String(encoded, String::L_TAINTED));
	} catch(const Error &error) {
		apus_crypto_fail(error,
			apus_crypto_policy::Error_site::Encrypt_options);
	}
}

static void _aes_encrypt(Request& r, MethodParams& params) {
	encrypt_p3c(r, params, false);
}

static void _gost_encrypt(Request& r, MethodParams& params) {
	encrypt_p3c(r, params, true);
}

static void _genkey(Request& r, MethodParams& params) {
	int bits = parse_numeric_argument(params, r, DEFAULT_AES_BITS,
		apus_crypto_policy::BAD_BITS, apus_crypto_policy::valid_bits);
	std::size_t key_len = static_cast<std::size_t>(bits)
		/ pa_apus_crypto::BITS_PER_BYTE;
	std::array<unsigned char, pa_apus_crypto::MAX_AES_KEY_BYTES> key{};
	ScopedWipeBytes key_guard(key.data(), key.size());
	try {
		pa_apus_crypto::random_private_bytes(key.data(), key_len);
		std::string encoded = pa_apus_crypto::base64url_encode(key.data(), key_len);
		ScopedWipe encoded_guard(encoded);
		r.write(*new String(pa_strdup(encoded.data(), encoded.size()),
			String::L_CLEAN));
	} catch(const Error &error) {
		apus_crypto_fail(error);
	}
}

static void _genpassword(Request& r, MethodParams& params) {
	int length = parse_numeric_argument(params, r, DEFAULT_PASSWORD_CHARS,
		apus_crypto_policy::BAD_LENGTH, apus_crypto_policy::valid_length);

	try {
		std::string password = pa_apus_crypto::genpassword(
			static_cast<std::size_t>(length), random_private_fill, nullptr);
		ScopedWipe password_guard(password);
		r.write(*new String(pa_strdup(password.data(), password.size()),
			String::L_CLEAN));
	} catch(const Error &error) {
		apus_crypto_fail(error);
	}
}

static void decrypt_p3c(Request& r, MethodParams& params,
		pa_apus_crypto::Algo_filter filter) {
	std::string raw_token = get_token(params[0], r);
	const String& secret = params.as_string(1, PARAMETER_MUST_BE_STRING);

	if(HashStringValue *options_hash = optional_options_hash(params))
		validate_decrypt_options(r, *options_hash);

	std::string envelope = decode_envelope_token(raw_token);

	std::string key = secret_utf8_strict(secret, r);
	ScopedWipe key_guard(key);
	pa_apus_crypto::Opened opened;
	try {
		throw_if_interrupted(r);
		pa_apus_crypto::open_into(envelope,
			(const unsigned char *)key.data(), key.size(), opened, filter);
	} catch(const Error &error) {
		apus_crypto_fail(error);
	}

	std::string plaintext;
	plaintext.swap(opened.plaintext);
	ScopedWipe plaintext_guard(plaintext);
	throw_if_interrupted(r);
	if(opened.dtype != Dtype::Binary) {
		Charset& payload = opened.charset.empty()
			? pa_UTF8_charset
			: resolve_charset_no_source(String(pa_strdup(opened.charset.c_str(),
				opened.charset.size())));
		std::string transcoded = transcode_bytes(plaintext, payload,
			r.charsets.source());
		wipe(plaintext);
		plaintext.swap(transcoded);
	}

	if(opened.dtype == Dtype::String) {
		if(apus_crypto_policy::rejects_nul(opened.dtype, plaintext))
			throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
				"apus/crypto: decoded string contains \\x00");
		r.write(*new String(pa_strdup(plaintext.data(), plaintext.size()),
			String::L_TAINTED));
	} else {
		char *buffer = new(PointerFreeGC) char[plaintext.size() + 1];
		if(!plaintext.empty())
			memcpy(buffer, plaintext.data(), plaintext.size());
		buffer[plaintext.size()] = 0;
		VFile& file = *new VFile;
		if(opened.dtype == Dtype::Text)
			file.set(true, true, buffer, plaintext.size(), 0, 0, &r);
		else
			file.set_binary(true, buffer, plaintext.size(), 0, 0, &r);
		r.write(file);
	}
}

static void _aes_decrypt(Request& r, MethodParams& params) {
	decrypt_p3c(r, params, pa_apus_crypto::Algo_filter::Aes);
}

static void _gost_decrypt(Request& r, MethodParams& params) {
	decrypt_p3c(r, params, pa_apus_crypto::Algo_filter::Gost);
}


static void _token_info(Request& r, MethodParams& params) {
	std::string envelope = decode_envelope_token(get_token(params[0], r));
	pa_apus_crypto::Header header;
	try {
		header = pa_apus_crypto::parse_header(envelope);
	} catch(const Error &error) {
		apus_crypto_fail(error);
	}

	VHash& result = *new VHash;
	HashStringValue& hash = result.hash();
	HASH_PUT_CSTR(hash, "version",
		new VInt(static_cast<pa_wint>(header.version)));
	HASH_PUT_CSTR(hash, "algo",
		new VString(apus_crypto_policy::p3c_algo_name(header.algo_id),
			String::L_TAINTED));
	HASH_PUT_CSTR(hash, "algoID",
		new VInt(static_cast<pa_wint>(header.algo_id)));
	HASH_PUT_CSTR(hash, "mode",
		new VString(apus_crypto_policy::p3c_mode_name(header.algo_id),
			String::L_TAINTED));
	HASH_PUT_CSTR(hash, "kdf",
		new VString(apus_crypto_policy::p3c_kdf_name(header.kdf_id),
			String::L_TAINTED));
	HASH_PUT_CSTR(hash, "kdfID",
		new VInt(static_cast<pa_wint>(header.kdf_id)));
	HASH_PUT_CSTR(hash, "bits",
		new VInt(static_cast<pa_wint>(header.bits)));
	HASH_PUT_CSTR(hash, "dtype",
		new VString(apus_crypto_policy::p3c_dtype_name(header.dtype),
			String::L_TAINTED));
	HASH_PUT_CSTR(hash, "charset",
		new VString(*new String(pa_strdup(header.charset.data(),
			header.charset.size()), String::L_TAINTED)));
	HASH_PUT_CSTR(hash, "ivLen",
		new VInt(static_cast<pa_wint>(header.iv.size())));
	HASH_PUT_CSTR(hash, "tagLen",
		new VInt(static_cast<pa_wint>(header.tag.size())));
	HASH_PUT_CSTR(hash, "bodyLen",
		new VInt(static_cast<pa_wint>(header.body_len)));
	HASH_PUT_CSTR(hash, "decryptMethod",
		new VString(apus_crypto_policy::p3c_decrypt_method(
			header.algo_id, header.kdf_id), String::L_TAINTED));
	r.write(result);
}

[[noreturn]] static void argon2_status_fail(
		apus_crypto_policy::Argon2_status status) {
	throw Exception(apus_crypto_policy::TYPE_ARGON2ID_INVALID, 0,
		apus_crypto_policy::argon2_status_message(status));
}

/// Password bytes normalized strictly for Argon2id.
static std::string password_utf8_strict(const String &value, Request& r) {
	return text_utf8_strict(value, r,
		"apus/crypto: password is not valid UTF-8",
		"apus/crypto: password cannot be converted from the source charset "
		"to UTF-8");
}

/// Hash string as UTF-8: it is ASCII, but travels in the source charset like
/// every other Parser3 string.
static std::string hash_string_utf8(const String &text, Request& r) {
	std::string raw = apus_string_bytes_as_is(text, r);
	return transcode_bytes(raw, r.charsets.source(), pa_UTF8_charset);
}

/// Пароль вызова Argon2id: нормализуется в UTF-8, проверяется на пустоту
/// и затирается при выходе.
class Argon2_password {
public:
	Argon2_password(const String &value, Request& r)
		: fpassword(password_utf8_strict(value, r)), fguard(fpassword) {
		if(fpassword.empty())
			throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
				apus_crypto_policy::ARGON2_EMPTY_PASSWORD);
	}
	const std::string &value() const noexcept { return fpassword; }
	Argon2_password(const Argon2_password &) = delete;
	Argon2_password &operator=(const Argon2_password &) = delete;
private:
	std::string fpassword;
	ScopedWipe fguard;
};

/// Вычисляет хеш Argon2id для разобранного запроса.
static void argon2_hash(const apus_crypto_policy::Argon2_request &request,
		const std::string &password, std::string &hash) {
	try {
		hash = pa_apus_crypto::openssl::argon2id_hash(
			(const unsigned char *)password.data(), password.size(),
			(const unsigned char *)request.salt.data(), request.salt.size(),
			request.m, request.t, request.p, request.hash_len);
	} catch(const Error &error) {
		apus_crypto_fail(error);
	}
}

static void _argon_crypt(Request& r, MethodParams& params) {
	Argon2_password password(
		params.as_string(0, PARAMETER_MUST_BE_STRING), r);

	apus_crypto_policy::Argon2_request request;
	if(params.count() > 1) {
		apus_crypto_policy::Argon2_status status =
			apus_crypto_policy::parse_argon2_hash_string(
				hash_string_utf8(params.as_string(1, PARAMETER_MUST_BE_STRING), r),
				request);
		if(status != apus_crypto_policy::Argon2_status::Ok)
			argon2_status_fail(status);
	}

	if(!request.has_salt) {
		// A call without a salt always means a fresh ARGON2_SALT_BYTES salt.
		std::array<unsigned char, apus_crypto_policy::ARGON2_SALT_BYTES>
			generated_salt{};
		ScopedWipeBytes generated_salt_guard(generated_salt.data(),
			generated_salt.size());
		try {
			pa_apus_crypto::random_private_bytes(generated_salt.data(),
				generated_salt.size());
		} catch(const Error &error) {
			apus_crypto_fail(error);
		}
		request.salt.assign((const char *)generated_salt.data(),
			generated_salt.size());
		request.has_salt = true;
	}

	std::string hash;
	ScopedWipe hash_guard(hash);
	throw_if_interrupted(r);
	argon2_hash(request, password.value(), hash);
	throw_if_interrupted(r);

	std::string hash_string = apus_crypto_policy::argon2_hash_string_encode(
		request, request.salt, hash);
	r.write(*new String(pa_strdup(hash_string.data(), hash_string.size()),
		String::L_CLEAN));
}

static void _argon_verify(Request& r, MethodParams& params) {
	Argon2_password password(
		params.as_string(0, PARAMETER_MUST_BE_STRING), r);
	const String& hash_string =
		params.as_string(1, PARAMETER_MUST_BE_STRING);

	apus_crypto_policy::Argon2_request request;
	apus_crypto_policy::Argon2_status status =
		apus_crypto_policy::parse_argon2_verify_hash_string(
			hash_string_utf8(hash_string, r), request);
	if(status != apus_crypto_policy::Argon2_status::Ok)
		argon2_status_fail(status);

	std::string computed_hash;
	ScopedWipe computed_hash_guard(computed_hash);
	throw_if_interrupted(r);
	argon2_hash(request, password.value(), computed_hash);
	throw_if_interrupted(r);

	bool match = pa_apus_crypto::openssl::constant_time_equal(
		computed_hash.data(), request.hash.data(), computed_hash.size());
	r.write(VBool::get(match));
}

static void write_digest_output(Request& r, const std::string &digest,
		apus_crypto_policy::Digest_format format) {
	switch(format) {
	case apus_crypto_policy::Digest_format::Hex:
		r.write(*new String(
			hex_string((unsigned char *)digest.data(), digest.size(), false),
			String::L_CLEAN));
		break;
	case apus_crypto_policy::Digest_format::Base64:
		r.write(*new String(
			pa_base64_encode(digest.data(), digest.size(), Base64Options(false)),
			String::L_CLEAN));
		break;
	case apus_crypto_policy::Digest_format::File: {
		VFile& result = *new VFile;
		result.set_binary(true, pa_strdup(digest.data(), digest.size()),
			digest.size());
		r.write(result);
		break;
	}
	case apus_crypto_policy::Digest_format::Unknown:
	default:
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
			apus_crypto_policy::BAD_DIGEST_FORMAT);
	}
}

static void _digest(Request& r, MethodParams& params) {
	const String *algorithm_text = params[0].get_string();
	pa_apus_crypto::Digest_algorithm algorithm = algorithm_text
		? apus_crypto_policy::classify_digest_algorithm(
			std::string_view(algorithm_text->cstr(), algorithm_text->length()))
		: pa_apus_crypto::Digest_algorithm::Unknown;
	if(algorithm == pa_apus_crypto::Digest_algorithm::Unknown)
		throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
			apus_crypto_policy::BAD_DIGEST_ALGORITHM);

	std::string data = get_data(params[1], r);
	ScopedWipe data_guard(data);

	apus_crypto_policy::Digest_format format =
		apus_crypto_policy::Digest_format::Hex;
	std::string hmac_key;
	ScopedWipe hmac_key_guard(hmac_key);
	bool has_hmac = false;

	if(HashStringValue *options_hash = optional_options_hash(params))
		visit_options(*options_hash, [&](const Option_pair &option) {
			const String::Body &key = option.key;
			const std::string_view key_text(key.cstr(), key.length());
			Value &value = apus_option_value(r, *option.value,
				APUS_CRYPTO_OPTION_OWNER);
			switch(apus_crypto_policy::classify_digest_option(key_text)) {
			case apus_crypto_policy::Digest_option::Format: {
				const String *format_text = value.get_string();
				format = format_text
					? apus_crypto_policy::classify_digest_format(
						std::string_view(format_text->cstr(),
							format_text->length()))
					: apus_crypto_policy::Digest_format::Unknown;
				if(format == apus_crypto_policy::Digest_format::Unknown)
					throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
						apus_crypto_policy::BAD_DIGEST_FORMAT);
				break;
			}
			case apus_crypto_policy::Digest_option::Hmac: {
				std::string key_bytes = get_bytes_value(value, r, "hmac");
				wipe(hmac_key);
				hmac_key.swap(key_bytes);
				has_hmac = true;
				break;
			}
			default:
				throw Exception(apus_crypto_policy::TYPE_ARGUMENT_INVALID, 0,
					apus_crypto_policy::INVALID_OPTION);
			}
		});

	throw_if_interrupted(r);
	std::string digest;
	ScopedWipe digest_guard(digest);
	try {
		digest = has_hmac
			? pa_apus_crypto::hmac(algorithm,
				(const unsigned char *)hmac_key.data(), hmac_key.size(),
				(const unsigned char *)data.data(), data.size())
			: pa_apus_crypto::digest(algorithm,
				(const unsigned char *)data.data(), data.size());
	} catch(const Error &error) {
		apus_crypto_fail(error);
	}
	throw_if_interrupted(r);
	write_digest_output(r, digest, format);
}

// static fields

Value* VApusCrypto::get_element(const String& aname) {
	if(Value* result = VStateless_class::get_element(aname))
		return result;

	if(aname == "versions") {
		VHash& result = *new VHash;
		HashStringValue& hash = result.hash();
		HASH_PUT_CSTR(hash, "openssl",
			new VString(pa_apus_crypto::openssl_version(), String::L_TAINTED));
		HASH_PUT_CSTR(hash, "gostEngine",
			new VString(pa_apus_crypto::gost_engine_version(), String::L_TAINTED));
		HASH_PUT_CSTR(hash, "gostAvailable",
			&VBool::get(pa_apus_crypto::gost_available()));
		return &result;
	}
	return 0;
}

// constructor

MApusCrypto::MApusCrypto(): Methoded("apus/crypto") {
	add_native_method("aesEncrypt", Method::CT_STATIC, _aes_encrypt, 2, 3);
	add_native_method("aesDecrypt", Method::CT_STATIC, _aes_decrypt, 2, 3);
	add_native_method("digest", Method::CT_STATIC, _digest, 2, 3);
	add_native_method("genKey", Method::CT_STATIC, _genkey, 0, 1);
	add_native_method("genPassword", Method::CT_STATIC, _genpassword, 0, 1);
	add_native_method("argonCrypt", Method::CT_STATIC, _argon_crypt, 1, 2);
	add_native_method("argonVerify", Method::CT_STATIC, _argon_verify, 2, 2);
	add_native_method("tokenInfo", Method::CT_STATIC, _token_info, 1, 1);
	add_native_method("gostEncrypt", Method::CT_STATIC, _gost_encrypt, 2, 3);
	add_native_method("gostDecrypt", Method::CT_STATIC, _gost_decrypt, 2, 3);
}
