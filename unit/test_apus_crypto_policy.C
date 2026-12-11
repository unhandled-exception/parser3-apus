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

	CHECK(is_base64("base64"));
	CHECK(!is_base64("hex"));
	CHECK(!is_base64("Base64"));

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
	CHECK_STREQ(ONLY_BASE64, "apus/crypto: only base64 format is supported");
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

	TEST_DONE("apus/crypto policy");
}
