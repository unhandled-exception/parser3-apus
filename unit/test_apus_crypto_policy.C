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

	TEST_DONE("apus/crypto policy");
}
