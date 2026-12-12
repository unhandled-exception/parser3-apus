#include "apus_crypto_policy.h"

#include <string>

#include "test.h"

using namespace apus_crypto_policy;

int main() {
	CHECK_EQ(classify_option("mode"), OPTION_MODE);
	CHECK_EQ(classify_option("bits"), OPTION_BITS);
	CHECK_EQ(classify_option("format"), OPTION_FORMAT);
	CHECK_EQ(classify_option("charset"), OPTION_CHARSET);
	CHECK_EQ(classify_option("Mode"), OPTION_UNKNOWN);
	CHECK_EQ(classify_option("aad"), OPTION_UNKNOWN);

	Encrypt_options options;
	CHECK_EQ(options.algo, (int)pa_apus_crypto::ALGO_GCM);
	CHECK_EQ(options.bits, (int)pa_apus_crypto::AES_BITS_256);
	CHECK_EQ(options.iv_len, (size_t)pa_apus_crypto::GCM_IV_LEN);

	CHECK(apply_mode("cbc", options));
	CHECK_EQ(options.algo, (int)pa_apus_crypto::ALGO_CBC);
	CHECK_EQ(options.iv_len, (size_t)pa_apus_crypto::CBC_IV_LEN);
	CHECK(apply_mode("gcm", options));
	CHECK_EQ(options.algo, (int)pa_apus_crypto::ALGO_GCM);
	CHECK_EQ(options.iv_len, (size_t)pa_apus_crypto::GCM_IV_LEN);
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

	CHECK(rejects_nul(pa_apus_crypto::DTYPE_STRING, std::string("a\0b", 3)));
	CHECK(!rejects_nul(pa_apus_crypto::DTYPE_STRING, std::string("ab")));
	CHECK(!rejects_nul(pa_apus_crypto::DTYPE_BINARY, std::string("a\0b", 3)));
	CHECK(!rejects_nul(pa_apus_crypto::DTYPE_TEXT, std::string("a\0b", 3)));

	CHECK_STREQ(INVALID_OPTION, "apus/crypto: called with invalid option");
	CHECK_STREQ(BAD_FORMAT, "apus/crypto: only base64 or base64url format is supported");
	CHECK_EQ((int)classify_format("base64"), (int)FORMAT_BASE64);
	CHECK_EQ((int)classify_format("base64url"), (int)FORMAT_BASE64URL);
	CHECK_EQ((int)classify_format("hex"), (int)FORMAT_UNKNOWN);
	CHECK_EQ((int)classify_format("Base64"), (int)FORMAT_UNKNOWN);

	// envelope base64: standard and url-safe, padded and not
	CHECK_STREQ(base64_encode("hello", false, false).c_str(), "aGVsbG8");
	CHECK_STREQ(base64_encode("hello", false, true).c_str(), "aGVsbG8=");
	CHECK_STREQ(base64_encode("\xfb\xff", false, false).c_str(), "+/8");
	CHECK_STREQ(base64_encode("\xfb\xff", true, false).c_str(), "-_8");

	std::string bytes_out;
	size_t bad = 0;
	CHECK_EQ((int)base64_decode_loose("aGVsbG8", bytes_out, bad), (int)BASE64_OK);
	CHECK_STREQ(bytes_out.c_str(), "hello");
	CHECK_EQ((int)base64_decode_loose("aGVsbG8=", bytes_out, bad), (int)BASE64_OK);
	CHECK_STREQ(bytes_out.c_str(), "hello");
	CHECK_EQ((int)base64_decode_loose("aGVs\n bG8=", bytes_out, bad), (int)BASE64_OK);
	CHECK_STREQ(bytes_out.c_str(), "hello");
	CHECK_EQ((int)base64_decode_loose("+/8", bytes_out, bad), (int)BASE64_OK);
	CHECK_EQ((int)base64_decode_loose("-_8", bytes_out, bad), (int)BASE64_OK);
	CHECK_EQ(bytes_out.size(), (size_t)2);
	CHECK_EQ((int)(unsigned char)bytes_out[0], 0xfb);
	CHECK_EQ((int)(unsigned char)bytes_out[1], 0xff);

	CHECK_EQ((int)base64_decode_loose("aGVsbG8*", bytes_out, bad), (int)BASE64_BAD_CHAR);
	CHECK_EQ(bad, (size_t)7);
	CHECK_EQ((int)base64_decode_loose("aGV=sbG8", bytes_out, bad), (int)BASE64_BAD_CHAR);
	CHECK_EQ(bad, (size_t)3);
	CHECK_EQ((int)base64_decode_loose("====", bytes_out, bad), (int)BASE64_BAD_CHAR);
	CHECK_EQ((int)base64_decode_loose("A", bytes_out, bad), (int)BASE64_UNEXPECTED_END);
	CHECK_EQ((int)base64_decode_loose("AA!", bytes_out, bad), (int)BASE64_BAD_CHAR);
	CHECK_EQ(bad, (size_t)2);
	CHECK_STREQ(BAD_MODE, "apus/crypto: mode must be gcm or cbc");
	CHECK_STREQ(BAD_BITS, "apus/crypto: bits must be 128, 192 or 256");
	CHECK_STREQ(BAD_LENGTH, "apus/crypto: length must be 8..256");
	CHECK_STREQ(CHARSET_WITH_BINARY, "apus/crypto: charset is not applicable to binary data");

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

	// argon2id: hash string parsing, limits and formatting

	const std::string salt16 = "AAECAwQFBgcICQoLDA0ODw";
	const std::string hash32 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
	const std::string salt8 = "AAECAwQFBgc";
	const std::string salt64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+Pw";
	const std::string salt65 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0A";
	const std::string hash16 = "AAECAwQFBgcICQoLDA0ODw";
	const std::string hash64 = salt64;

	Argon2_request req;

	CHECK_EQ((int)parse_argon2_hash_string("", req), (int)ARGON2_OK);
	CHECK_EQ(req.m, (unsigned)ARGON2_DEFAULT_M);
	CHECK_EQ(req.t, (unsigned)ARGON2_DEFAULT_T);
	CHECK_EQ(req.p, (unsigned)ARGON2_DEFAULT_P);
	CHECK_EQ(req.salt_len, (size_t)ARGON2_SALT_LEN);
	CHECK_EQ(req.hash_len, (size_t)ARGON2_DEFAULT_HASH_LEN);
	CHECK(!req.has_salt);

	CHECK_EQ((int)parse_argon2_hash_string("  $argon2id$ \n", req), (int)ARGON2_OK);
	CHECK_EQ(req.m, (unsigned)ARGON2_DEFAULT_M);
	CHECK(!req.has_salt);

	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4", req), (int)ARGON2_OK);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$", req), (int)ARGON2_OK);
	CHECK(!req.has_salt);
	CHECK_EQ(req.m, (unsigned)65536);
	CHECK_EQ(req.t, (unsigned)3);
	CHECK_EQ(req.p, (unsigned)4);
	CHECK(!req.has_salt);

	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=131072,t=2,p=2$" + salt16, req), (int)ARGON2_OK);
	CHECK_EQ(req.m, (unsigned)131072);
	CHECK_EQ(req.t, (unsigned)2);
	CHECK_EQ(req.p, (unsigned)2);
	CHECK(req.has_salt);
	CHECK_EQ(req.salt_len, (size_t)16);
	CHECK_EQ(req.hash_len, (size_t)ARGON2_DEFAULT_HASH_LEN);
	CHECK_EQ((int)(unsigned char)req.salt[0], 0);
	CHECK_EQ((int)(unsigned char)req.salt[1], 1);
	CHECK_EQ((int)(unsigned char)req.salt[15], 15);

	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32, req),
		(int)ARGON2_OK);
	CHECK(req.has_salt);
	CHECK_EQ(req.hash_len, (size_t)32);

	CHECK_EQ((int)parse_argon2_hash_string(
		"\t$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32 + "  ",
		req), (int)ARGON2_OK);

	// Both RFC 9106 profiles are accepted, generation and validation alike:
	// m=2^16/t=3 (default) and m=2^21/t=1 (FIRST RECOMMENDED).
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32, req),
		(int)ARGON2_OK);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=2097152,t=1,p=4$" + salt16 + "$" + hash32, req),
		(int)ARGON2_OK);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=2097153,t=1,p=4$" + salt16 + "$" + hash32, req),
		(int)ARGON2_BAD_PARAMS);

	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=16383,t=3,p=4", req), (int)ARGON2_BAD_PARAMS);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=2097153,t=3,p=4", req), (int)ARGON2_BAD_PARAMS);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=0,p=4", req), (int)ARGON2_BAD_PARAMS);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=11,p=4", req), (int)ARGON2_BAD_PARAMS);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=0", req), (int)ARGON2_BAD_PARAMS);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=9", req), (int)ARGON2_BAD_PARAMS);

	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2i$v=19$m=65536,t=3,p=4$" + salt16, req),
		(int)ARGON2_BAD_ALGORITHM);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2d$v=19$m=65536,t=3,p=4$" + salt16, req),
		(int)ARGON2_BAD_ALGORITHM);
	CHECK_EQ((int)parse_argon2_hash_string("$2y$10$abcdefghijklmnopqrstuv", req),
		(int)ARGON2_BAD_ALGORITHM);
	CHECK_EQ((int)parse_argon2_hash_string("argon2id", req), (int)ARGON2_BAD_FORMAT);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=18$m=65536,t=3,p=4", req), (int)ARGON2_BAD_VERSION);
	CHECK_EQ((int)parse_argon2_hash_string("$argon2id$m=65536,t=3,p=4", req),
		(int)ARGON2_BAD_FORMAT);

	// salt/hash decoded lengths
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBg", req), (int)ARGON2_BAD_PARAMS);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt65, req),
		(int)ARGON2_BAD_PARAMS);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$AAECAwQFBgcICQoLDA0O",
		req), (int)ARGON2_BAD_PARAMS);

	// base64: strict, no padding, no foreign characters
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBgcICQoLDA0ODw=", req),
		(int)ARGON2_BAD_FORMAT);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBgcICQoLDA0OD!", req),
		(int)ARGON2_BAD_FORMAT);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$A", req), (int)ARGON2_BAD_FORMAT);

	// structure
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$t=3,m=65536,p=4$" + salt16, req), (int)ARGON2_BAD_FORMAT);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4,k=1$" + salt16, req), (int)ARGON2_BAD_FORMAT);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32 + "$extra",
		req), (int)ARGON2_BAD_FORMAT);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$$" + hash32, req), (int)ARGON2_BAD_FORMAT);

	// formatting
	Argon2_request out;
	out.m = 65536;
	out.t = 3;
	out.p = 4;
	CHECK_STREQ(argon2_hash_string_encode(out, std::string(16, '\x02'),
		std::string(32, '\x03')).c_str(),
		"$argon2id$v=19$m=65536,t=3,p=4$AgICAgICAgICAgICAgICAg$AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM");

	// decoded length boundaries and canonical base64

	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt8, req), (int)ARGON2_OK);
	CHECK_EQ(req.salt_len, (size_t)8);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt64, req), (int)ARGON2_OK);
	CHECK_EQ(req.salt_len, (size_t)64);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash16, req),
		(int)ARGON2_OK);
	CHECK_EQ(req.hash_len, (size_t)16);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash64, req),
		(int)ARGON2_OK);
	CHECK_EQ(req.hash_len, (size_t)64);
	// exactly 65 decoded bytes in both fields: one above the limit
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + salt65, req),
		(int)ARGON2_BAD_PARAMS);

	// non-canonical base64: same decoded salt, but the unused low bits of the
	// last character are set, so re-encoding would produce a different string
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBgcICQoLDA0ODx", req),
		(int)ARGON2_BAD_FORMAT);

	// canonical decimal only: padded numbers would re-encode differently
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=065536,t=3,p=4", req), (int)ARGON2_BAD_FORMAT);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=03,p=4", req), (int)ARGON2_BAD_FORMAT);
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=04", req), (int)ARGON2_BAD_FORMAT);

	// a full hash string must not end with '$'
	CHECK_EQ((int)parse_argon2_hash_string(
		"$argon2id$v=19$m=65536,t=3,p=4$" + salt16 + "$" + hash32 + "$", req),
		(int)ARGON2_BAD_FORMAT);

	// strict UTF-8 for passwords
	CHECK(valid_utf8("password"));
	CHECK(valid_utf8(std::string("\xd0\xbf\xd0\xb0\xd1\x80\xd0\xbe\xd0\xbb\xd1\x8c")));
	CHECK(valid_utf8(std::string("\xf0\x9f\x98\x80")));
	CHECK(!valid_utf8(std::string("\xc0\xaf")));           // overlong '/'
	CHECK(!valid_utf8(std::string("\x80")));                 // stray continuation
	CHECK(!valid_utf8(std::string("\xe2\x82")));            // truncated
	CHECK(!valid_utf8(std::string("\xed\xa0\x80")));       // surrogate
	CHECK(!valid_utf8(std::string("\xf4\x90\x80\x80")));  // above U+10FFFF

	TEST_DONE("apus/crypto policy");
}
