#include "apus_crypto_policy.h"

#include <string>

#include "test.h"

using namespace apus_crypto_policy;

static const char *expected_argon2_message(Argon2_status status) {
	switch(status) {
	case Argon2_status::Ok:
		return "";
	case Argon2_status::BadAlgorithm:
		return "apus/crypto: only argon2id is supported";
	case Argon2_status::BadVersion:
		return "apus/crypto: argon2id version must be 19";
	case Argon2_status::BadParams:
		return "apus/crypto: argon2id parameters are out of range: "
			"m 16384..2097152 KiB; t 1..10; p 1..8; salt 8..64; hash 16..64";
	case Argon2_status::Incomplete:
		return "apus/crypto: argon2id hash string must be complete";
	case Argon2_status::BadFormat:
	default:
		return "apus/crypto: argon2id hash string must start with $argon2id$";
	}
}

int main() {
	CHECK_EQ(classify_option("mode"), Option::Mode);
	CHECK_EQ(classify_option("bits"), Option::Bits);
	CHECK_EQ(classify_option("format"), Option::Format);
	CHECK_EQ(classify_option("charset"), Option::Charset);
	CHECK_EQ(classify_option("Mode"), Option::Unknown);
	CHECK_EQ(classify_option("aad"), Option::Unknown);

	Encrypt_options options;
	CHECK_EQ(options.algo, pa_apus_crypto::AlgoId::AesGcm);
	CHECK_EQ(options.bits, pa_apus_crypto::AES_BITS_256);
	CHECK_EQ(options.iv_len, static_cast<std::size_t>(pa_apus_crypto::GCM_NONCE_BYTES));

	CHECK(apply_mode("cbc", options));
	CHECK_EQ(options.algo, pa_apus_crypto::AlgoId::AesCbcHmacSha256);
	CHECK_EQ(options.iv_len, static_cast<std::size_t>(pa_apus_crypto::CBC_IV_BYTES));
	CHECK(apply_mode("gcm", options));
	CHECK_EQ(options.algo, pa_apus_crypto::AlgoId::AesGcm);
	CHECK_EQ(options.iv_len, static_cast<std::size_t>(pa_apus_crypto::GCM_NONCE_BYTES));
	CHECK(!apply_mode("ctr", options));


	CHECK(valid_bits(128));
	CHECK(valid_bits(192));
	CHECK(valid_bits(256));
	CHECK(!valid_bits(100));
	CHECK(!valid_bits(512));

	CHECK(valid_length(8));
	CHECK(valid_length(256));
	CHECK(!valid_length(7));
	CHECK(!valid_length(257));

	CHECK(charset_allowed(true, true));
	CHECK(charset_allowed(false, false));
	CHECK(!charset_allowed(false, true));

	CHECK(charset_name_has_no_nul("UTF-8", 5));
	CHECK(charset_name_has_no_nul("windows-1251", 12));
	CHECK(!charset_name_has_no_nul("UTF-8\0junk", 10));

	CHECK(rejects_nul(pa_apus_crypto::Dtype::String, std::string("a\0b", 3)));
	CHECK(!rejects_nul(pa_apus_crypto::Dtype::String, std::string("ab")));
	CHECK(!rejects_nul(pa_apus_crypto::Dtype::Binary, std::string("a\0b", 3)));
	CHECK(!rejects_nul(pa_apus_crypto::Dtype::Text, std::string("a\0b", 3)));

	CHECK_STREQ(INVALID_OPTION, "apus/crypto: called with invalid option");
	CHECK_STREQ(OPTIONS_CHANGED,
		"apus/crypto: options hash was changed by an option value");
	CHECK_STREQ(BAD_FORMAT, "apus/crypto: only base64 or base64url format is supported");
	CHECK_STREQ(BAD_MODE, "apus/crypto: mode must be gcm or cbc");
	CHECK_STREQ(BAD_BITS, "apus/crypto: bits must be 128, 192 or 256");
	CHECK_STREQ(BAD_LENGTH, "apus/crypto: length must be 8..256");
	CHECK_STREQ(CHARSET_WITH_BINARY, "apus/crypto: charset is not applicable to binary data");

	CHECK_STREQ(p3c_algo_name(pa_apus_crypto::AlgoId::AesGcm), "gcm");
	CHECK_STREQ(p3c_algo_name(pa_apus_crypto::AlgoId::AesCbcHmacSha256), "cbc");
	CHECK_STREQ(p3c_algo_name(pa_apus_crypto::AlgoId::KuznyechikMgm),
		"kuznyechik-mgm");
	CHECK_STREQ(p3c_algo_name(static_cast<pa_apus_crypto::AlgoId>(9)),
		"unknown");
	CHECK_STREQ(p3c_mode_name(pa_apus_crypto::AlgoId::AesGcm), "gcm");
	CHECK_STREQ(p3c_mode_name(pa_apus_crypto::AlgoId::AesCbcHmacSha256), "cbc");
	CHECK_STREQ(p3c_mode_name(pa_apus_crypto::AlgoId::KuznyechikMgm), "mgm");
	CHECK_STREQ(p3c_mode_name(static_cast<pa_apus_crypto::AlgoId>(9)),
		"unknown");
	CHECK_STREQ(p3c_kdf_name(pa_apus_crypto::KdfId::HkdfSha256),
		"hkdf-sha256");
	CHECK_STREQ(p3c_kdf_name(static_cast<pa_apus_crypto::KdfId>(7)),
		"unknown");
	CHECK_STREQ(p3c_dtype_name(pa_apus_crypto::Dtype::String), "string");
	CHECK_STREQ(p3c_dtype_name(pa_apus_crypto::Dtype::Text), "text");
	CHECK_STREQ(p3c_dtype_name(pa_apus_crypto::Dtype::Binary), "binary");
	CHECK_STREQ(p3c_decrypt_method(pa_apus_crypto::AlgoId::AesGcm,
		pa_apus_crypto::KdfId::HkdfSha256), "aesDecrypt");
	CHECK_STREQ(p3c_decrypt_method(pa_apus_crypto::AlgoId::AesCbcHmacSha256,
		pa_apus_crypto::KdfId::HkdfSha256), "aesDecrypt");
	CHECK_STREQ(p3c_decrypt_method(pa_apus_crypto::AlgoId::KuznyechikMgm,
		pa_apus_crypto::KdfId::HkdfSha256), "gostDecrypt");
	CHECK_STREQ(p3c_decrypt_method(
		static_cast<pa_apus_crypto::AlgoId>(9),
		pa_apus_crypto::KdfId::HkdfSha256), "none");
	CHECK_STREQ(p3c_decrypt_method(pa_apus_crypto::AlgoId::AesGcm,
		static_cast<pa_apus_crypto::KdfId>(7)), "none");

	int value = 0;
	CHECK(parse_int("128", value));
	CHECK_EQ(value, 128);
	CHECK(parse_int("-1", value));
	CHECK_EQ(value, -1);
	CHECK(parse_int("0", value));
	CHECK_EQ(value, 0);
	CHECK(parse_int("000128", value));
	CHECK_EQ(value, 128);
	CHECK(parse_int("2000000", value));
	CHECK_EQ(value, 2000000);
	CHECK(parse_int("2147483647", value));
	CHECK_EQ(value, 2147483647);
	CHECK(parse_int("-2147483648", value));
	CHECK_EQ(value, INT_MIN);
	CHECK(!parse_int("-2147483649", value));
	CHECK(!parse_int("", value));
	CHECK(!parse_int("-", value));
	CHECK(!parse_int("+128", value));
	CHECK(!parse_int(" 128", value));
	CHECK(!parse_int("128 ", value));
	CHECK(!parse_int("128.5", value));
	CHECK(!parse_int("12a", value));
	CHECK(!parse_int("2147483648", value));
	CHECK_EQ(classify_format("base64"), Format::Base64);
	CHECK_EQ(classify_format("base64url"), Format::Base64Url);
	CHECK_EQ(classify_format("hex"), Format::Unknown);
	CHECK_EQ(classify_format("Base64"), Format::Unknown);

	// envelope token: url alphabet maps to standard, padding is completed,
	// whitespace is kept so kernel error positions stay stable
	CHECK_STREQ(prepare_envelope_token("aGVsbG8").c_str(), "aGVsbG8=");
	CHECK_STREQ(prepare_envelope_token("aGVsbG8=").c_str(), "aGVsbG8=");
	CHECK_STREQ(prepare_envelope_token("-_8").c_str(), "+/8=");
	CHECK_STREQ(prepare_envelope_token("aGVs\n bG8").c_str(), "aGVs\n bG8=");
	CHECK_STREQ(prepare_envelope_token("A").c_str(), "A");
	CHECK_STREQ(prepare_envelope_token("====").c_str(), "====");
	CHECK_STREQ(prepare_envelope_token("QQ==").c_str(), "QQ==");
	CHECK_STREQ(prepare_envelope_token("a+_8").c_str(), "a+/8");
	CHECK_STREQ(prepare_envelope_token("").c_str(), "");

	// argon2id: hash string parsing, limits and formatting

	const std::string salt16 = "AAECAwQFBgcICQoLDA0ODw";
	const std::string hash32 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
	const std::string salt8 = "AAECAwQFBgc";
	const std::string salt64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+Pw";
	const std::string salt65 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0A";
	const std::string hash16 = "AAECAwQFBgcICQoLDA0ODw";

	Argon2_request req;

	CHECK_EQ(parse_argon2_hash_string("", req), Argon2_status::Ok);
	CHECK_EQ(req.m, (unsigned)ARGON2_DEFAULT_M_KIB);
	CHECK_EQ(req.t, (unsigned)ARGON2_DEFAULT_T);
	CHECK_EQ(req.p, (unsigned)ARGON2_DEFAULT_P);
	CHECK_EQ(req.salt_len, static_cast<std::size_t>(ARGON2_SALT_BYTES));
	CHECK_EQ(req.hash_len, static_cast<std::size_t>(ARGON2_DEFAULT_HASH_BYTES));
	CHECK(!req.has_salt);

	CHECK_EQ(parse_argon2_hash_string("  $argon2id$ \n", req), Argon2_status::Ok);
	CHECK_EQ(req.m, (unsigned)ARGON2_DEFAULT_M_KIB);
	CHECK(!req.has_salt);

	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4", req), Argon2_status::Ok);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$", req), Argon2_status::Ok);
	CHECK(!req.has_salt);
	CHECK_EQ(req.m, (unsigned)65536);
	CHECK_EQ(req.t, (unsigned)3);
	CHECK_EQ(req.p, (unsigned)4);
	CHECK(!req.has_salt);

	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=131072,t=2,p=2$" + salt16, req), Argon2_status::Ok);
	CHECK_EQ(req.m, (unsigned)131072);
	CHECK_EQ(req.t, (unsigned)2);
	CHECK_EQ(req.p, (unsigned)2);
	CHECK(req.has_salt);
	CHECK_EQ(req.salt_len, static_cast<std::size_t>(16));
	CHECK_EQ(req.hash_len, static_cast<std::size_t>(ARGON2_DEFAULT_HASH_BYTES));
	CHECK_EQ(static_cast<int>(static_cast<unsigned char>(req.salt[0])), 0);
	CHECK_EQ(static_cast<int>(static_cast<unsigned char>(req.salt[1])), 1);
	CHECK_EQ(static_cast<int>(static_cast<unsigned char>(req.salt[15])), 15);

	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32, req),
		Argon2_status::Ok);
	CHECK(req.has_salt);
	CHECK_EQ(req.hash_len, static_cast<std::size_t>(32));

	CHECK_EQ(parse_argon2_hash_string(
		"\t$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32 + "  ",
		req), Argon2_status::Ok);

	// Both RFC 9106 profiles are accepted, generation and validation alike:
	// m=2^16/t=3 (default) and m=2^21/t=1 (FIRST RECOMMENDED).
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32, req),
		Argon2_status::Ok);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=2097152,t=1,p=4$" + salt16 + "$" + hash32, req),
		Argon2_status::Ok);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=2097153,t=1,p=4$" + salt16 + "$" + hash32, req),
		Argon2_status::BadParams);

	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=16383,t=3,p=4", req), Argon2_status::BadParams);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=2097153,t=3,p=4", req), Argon2_status::BadParams);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=0,p=4", req), Argon2_status::BadParams);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=11,p=4", req), Argon2_status::BadParams);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=0", req), Argon2_status::BadParams);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=9", req), Argon2_status::BadParams);

	CHECK_EQ(parse_argon2_hash_string(
		"$argon2i$v=19$m=65536,t=3,p=4$" + salt16, req),
		Argon2_status::BadAlgorithm);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2d$v=19$m=65536,t=3,p=4$" + salt16, req),
		Argon2_status::BadAlgorithm);
	CHECK_EQ(parse_argon2_hash_string("$2y$10$abcdefghijklmnopqrstuv", req),
		Argon2_status::BadAlgorithm);
	CHECK_EQ(parse_argon2_hash_string("argon2id", req), Argon2_status::BadFormat);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=18$m=65536,t=3,p=4", req), Argon2_status::BadVersion);
	CHECK_EQ(parse_argon2_hash_string("$argon2id$m=65536,t=3,p=4", req),
		Argon2_status::BadFormat);

	// salt/hash decoded lengths
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBg", req), Argon2_status::BadParams);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt65, req),
		Argon2_status::BadParams);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$AAECAwQFBgcICQoLDA0O",
		req), Argon2_status::BadParams);

	// base64: strict, no padding, no foreign characters
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBgcICQoLDA0ODw=", req),
		Argon2_status::BadFormat);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBgcICQoLDA0OD!", req),
		Argon2_status::BadFormat);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$A", req), Argon2_status::BadFormat);

	// structure
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$t=3,m=65536,p=4$" + salt16, req), Argon2_status::BadFormat);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4,k=1$" + salt16, req), Argon2_status::BadFormat);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32 + "$extra",
		req), Argon2_status::BadFormat);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$$" + hash32, req), Argon2_status::BadFormat);

	// formatting
	Argon2_request out;
	out.m = 65536;
	out.t = 3;
	out.p = 4;
	CHECK_STREQ(argon2_hash_string_encode(out, std::string(16, '\x02'),
		std::string(32, '\x03')).c_str(),
		"$argon2id$v=19$m=65536,t=3,p=4$AgICAgICAgICAgICAgICAg$AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM");

	// decoded length boundaries and canonical base64

	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt8, req), Argon2_status::Ok);
	CHECK_EQ(req.salt_len, static_cast<std::size_t>(8));
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt64, req), Argon2_status::Ok);
	CHECK_EQ(req.salt_len, static_cast<std::size_t>(64));
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash16, req),
		Argon2_status::Ok);
	CHECK_EQ(req.hash_len, static_cast<std::size_t>(16));
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + salt64, req),
		Argon2_status::Ok);
	CHECK_EQ(req.hash_len, static_cast<std::size_t>(64));
	// exactly 65 decoded bytes in both fields: one above the limit
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + salt65, req),
		Argon2_status::BadParams);

	// non-canonical base64: same decoded salt, but the unused low bits of the
	// last character are set, so re-encoding would produce a different string
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBgcICQoLDA0ODx", req),
		Argon2_status::BadFormat);

	// canonical decimal only: padded numbers would re-encode differently
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=065536,t=3,p=4", req), Argon2_status::BadFormat);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=03,p=4", req), Argon2_status::BadFormat);
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=04", req), Argon2_status::BadFormat);

	// a full hash string must not end with '$'
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32 + "$", req),
		Argon2_status::BadFormat);

	// argonVerify: принимается только полная PHC-строка из пяти полей
	const std::string full_hash =
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32;
	std::string hash32_bytes;
	CHECK(argon2_base64_decode(hash32, hash32_bytes));
	CHECK_EQ(parse_argon2_verify_hash_string(full_hash, req),
		Argon2_status::Ok);
	CHECK(req.has_salt);
	CHECK_EQ(req.salt_len, static_cast<std::size_t>(16));
	CHECK_EQ(req.salt[0], '\x00');
	CHECK_EQ(req.salt[1], '\x01');
	CHECK_EQ(req.salt[15], '\x0f');
	CHECK_EQ(req.hash, hash32_bytes);
	CHECK_EQ(req.hash_len, static_cast<std::size_t>(32));

	CHECK_EQ(parse_argon2_verify_hash_string(
		"  " + full_hash + "\n", req), Argon2_status::Ok);
	CHECK_EQ(req.hash, hash32_bytes);

	const std::string full_hash16 =
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash16;
	std::string hash16_bytes;
	CHECK(argon2_base64_decode(hash16, hash16_bytes));
	CHECK_EQ(parse_argon2_verify_hash_string(full_hash16, req),
		Argon2_status::Ok);
	CHECK_EQ(req.hash, hash16_bytes);
	CHECK_EQ(req.hash_len, static_cast<std::size_t>(16));

	// Допустимый префикс без соли пароля или хеша — неполная строка, а не битая.
	const std::string incomplete_hash_strings[] = {
		"",
		"  \t\n",
		"$argon2id$",
		"$argon2id$v=19$m=65536,t=3,p=4",
		"$argon2id$v=19$m=65536,t=3,p=4$",
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16,
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$"
	};
	for(const std::string &text : incomplete_hash_strings) {
		CHECK_EQ(parse_argon2_verify_hash_string(text, req),
			Argon2_status::Incomplete);
	}

	// Битая строка получает тот же статус и текст, что в argonCrypt.
	struct BrokenHashString {
		std::string text;
		Argon2_status status = Argon2_status::BadFormat;
	};
	const BrokenHashString broken_hash_strings[] = {
		{"bcrypt", Argon2_status::BadFormat},
		{"argon2id", Argon2_status::BadFormat},
		{"$argon2i$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32,
			Argon2_status::BadAlgorithm},
		{"$argon2d$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32,
			Argon2_status::BadAlgorithm},
		{"$2y$10$abcdefghijklmnopqrstuv", Argon2_status::BadAlgorithm},
		{"$argon2id$v=18$m=65536,t=3,p=4$" + salt16 + "$" + hash32,
			Argon2_status::BadVersion},
		{"$argon2id$m=65536,t=3,p=4$" + salt16 + "$" + hash32,
			Argon2_status::BadFormat},
		{"$argon2id$v=19$m=8192,t=3,p=4$" + salt16 + "$" + hash32,
			Argon2_status::BadParams},
		{"$argon2id$v=19$m=65536,t=3,p=4$" + salt65 + "$" + hash32,
			Argon2_status::BadParams},
		{"$argon2id$v=19$m=65536,t=3,p=4$" + salt16
			+ "$AAECAwQFBgcICQoLDA0O", Argon2_status::BadParams},
		{"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32 + "$",
			Argon2_status::BadFormat},
		{"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32
			+ "$extra", Argon2_status::BadFormat},
		{"$argon2id$v=19$t=3,m=65536,p=4$" + salt16 + "$" + hash32,
			Argon2_status::BadFormat},
		{"$argon2id$v=19$m=065536,t=3,p=4$" + salt16 + "$" + hash32,
			Argon2_status::BadFormat},
		{"$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBgcICQoLDA0OD!$" + hash32,
			Argon2_status::BadFormat}
	};
	for(const BrokenHashString &broken : broken_hash_strings) {
		Argon2_request crypt_request;
		const Argon2_status crypt_status = parse_argon2_hash_string(
			broken.text, crypt_request);
		const Argon2_status verify_status = parse_argon2_verify_hash_string(
			broken.text, req);
		CHECK_EQ(crypt_status, broken.status);
		CHECK_EQ(verify_status, crypt_status);
		CHECK_STREQ(argon2_status_message(verify_status),
			expected_argon2_message(broken.status));
	}

	CHECK_STREQ(ARGON2_INCOMPLETE_HASH_STRING,
		"apus/crypto: argon2id hash string must be complete");
	CHECK_STREQ(argon2_status_message(Argon2_status::Incomplete),
		ARGON2_INCOMPLETE_HASH_STRING);
	CHECK_STREQ(argon2_status_message(Argon2_status::BadVersion),
		"apus/crypto: argon2id version must be 19");

	// digest algorithms, formats and options
	CHECK_EQ(classify_digest_algorithm("md5"),
		pa_apus_crypto::Digest_algorithm::Md5);
	CHECK_EQ(classify_digest_algorithm("sha1"),
		pa_apus_crypto::Digest_algorithm::Sha1);
	CHECK_EQ(classify_digest_algorithm("sha256"),
		pa_apus_crypto::Digest_algorithm::Sha256);
	CHECK_EQ(classify_digest_algorithm("sha512"),
		pa_apus_crypto::Digest_algorithm::Sha512);
	CHECK_EQ(classify_digest_algorithm("streebog-256"),
		pa_apus_crypto::Digest_algorithm::Streebog256);
	CHECK_EQ(classify_digest_algorithm("streebog-512"),
		pa_apus_crypto::Digest_algorithm::Streebog512);
	CHECK_EQ(classify_digest_algorithm("shaX"),
		pa_apus_crypto::Digest_algorithm::Unknown);
	CHECK_EQ(classify_digest_algorithm("STREEBOG-256"),
		pa_apus_crypto::Digest_algorithm::Unknown);

	CHECK_EQ(classify_digest_format("hex"), Digest_format::Hex);
	CHECK_EQ(classify_digest_format("base64"), Digest_format::Base64);
	CHECK_EQ(classify_digest_format("file"), Digest_format::File);
	CHECK_EQ(classify_digest_format("base64url"), Digest_format::Unknown);
	CHECK_EQ(classify_digest_format("HEX"), Digest_format::Unknown);

	CHECK_EQ(classify_digest_option("format"), Digest_option::Format);
	CHECK_EQ(classify_digest_option("hmac"), Digest_option::Hmac);
	CHECK_EQ(classify_digest_option("mode"), Digest_option::Unknown);

	CHECK_STREQ(BAD_DIGEST_ALGORITHM,
		"apus/crypto: algorithm must be md5, sha1, sha256, sha512, streebog-256 or streebog-512");
	CHECK_STREQ(BAD_DIGEST_FORMAT,
		"apus/crypto: format must be hex, base64 or file");

	// strict UTF-8 for passwords
	CHECK(valid_utf8("password"));
	CHECK(valid_utf8(std::string("\xd0\xbf\xd0\xb0\xd1\x80\xd0\xbe\xd0\xbb\xd1\x8c")));
	CHECK(valid_utf8(std::string("\xf0\x9f\x98\x80")));
	CHECK(!valid_utf8(std::string("\xc0\xaf")));           // overlong '/'
	CHECK(!valid_utf8(std::string("\x80")));                 // stray continuation
	CHECK(!valid_utf8(std::string("\xe2\x82")));            // truncated
	CHECK(!valid_utf8(std::string("\xed\xa0\x80")));       // surrogate
	CHECK(!valid_utf8(std::string("\xf4\x90\x80\x80")));  // above U+10FFFF

	// Типы исключений (ADR 0008).
	CHECK_STREQ(TYPE_ARGUMENT_INVALID, "apus.crypto.argument.invalid");
	CHECK_STREQ(TYPE_P3C_INVALID, "apus.crypto.p3c.invalid");
	CHECK_STREQ(TYPE_P3C_AUTHENTICATION, "apus.crypto.p3c.authentication");
	CHECK_STREQ(TYPE_ARGON2ID_INVALID, "apus.crypto.argon2id.invalid");
	CHECK_STREQ(TYPE_CHARSET_UNKNOWN, "apus.crypto.charset.unknown");
	CHECK_STREQ(TYPE_BACKEND_FAILED, "apus.crypto.backend.failed");
	CHECK_STREQ(TYPE_BACKEND_UNAVAILABLE, "apus.crypto.backend.unavailable");

	using Code = pa_apus_crypto::Error::Code;
	CHECK_STREQ(error_type(Code::EMPTY_SECRET), TYPE_ARGUMENT_INVALID);
	CHECK_STREQ(error_type(Code::BAD_INPUT), TYPE_ARGUMENT_INVALID);
	CHECK_STREQ(error_type(Code::BAD_KEY_LEN), TYPE_ARGUMENT_INVALID);
	CHECK_STREQ(error_type(Code::BAD_MAGIC), TYPE_P3C_INVALID);
	CHECK_STREQ(error_type(Code::BAD_VERSION), TYPE_P3C_INVALID);
	CHECK_STREQ(error_type(Code::BAD_ALGO), TYPE_P3C_INVALID);
	CHECK_STREQ(error_type(Code::BAD_KDF), TYPE_P3C_INVALID);
	CHECK_STREQ(error_type(Code::BAD_KEYBITS), TYPE_P3C_INVALID);
	CHECK_STREQ(error_type(Code::BAD_DTYPE), TYPE_P3C_INVALID);
	CHECK_STREQ(error_type(Code::BAD_CHARSET), TYPE_P3C_INVALID);
	CHECK_STREQ(error_type(Code::BAD_IV), TYPE_P3C_INVALID);
	CHECK_STREQ(error_type(Code::BAD_TAG), TYPE_P3C_INVALID);
	CHECK_STREQ(error_type(Code::TRUNCATED), TYPE_P3C_INVALID);
	CHECK_STREQ(error_type(Code::AUTH_FAILED), TYPE_P3C_AUTHENTICATION);
	CHECK_STREQ(error_type(Code::BAD_PADDING), TYPE_P3C_AUTHENTICATION);
	CHECK_STREQ(error_type(Code::BACKEND_FAILED), TYPE_BACKEND_FAILED);
	CHECK_STREQ(error_type(Code::PROVIDER_UNAVAILABLE),
		TYPE_BACKEND_UNAVAILABLE);
	// Ошибки опций шифрования ядро проверяет при сборке заголовка P3C:
	// тип зависит от места вызова (Error_site).
	CHECK_STREQ(error_type(Code::BAD_KEYBITS, Error_site::Encrypt_options),
		TYPE_ARGUMENT_INVALID);
	CHECK_STREQ(error_type(Code::BAD_CHARSET, Error_site::Encrypt_options),
		TYPE_ARGUMENT_INVALID);
	CHECK_STREQ(error_type(Code::AUTH_FAILED, Error_site::Encrypt_options),
		TYPE_P3C_AUTHENTICATION);

	TEST_DONE("apus/crypto policy");
}
