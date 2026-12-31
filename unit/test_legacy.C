#include "pa_apus_crypto.h"
#include "apus_legacy_policy.h"

#include <string>

#include "test.h"
#include "test_hex.h"

using namespace pa_apus_crypto;
using apus_test::from_hex;
using apus_test::to_hex;

namespace {

struct Vector {
	const char *name;
	const char *key_hex;
	const char *plain_hex;
	const char *cipher_hex;
};

// pgcrypto encrypt() / aes-tool cbc-no-iv fixtures (aes/testdata/pg18.json).
const Vector vectors[] = {
	{"aes128-ascii", "30313233343536373839616263646566",
		"68656c6c6f20706763727970746f",
		"c105fd4a7fae9b39f59ea9a363439e11"},
	{"aes128-empty", "30313233343536373839616263646566",
		"",
		"377222e061a924c591cd9c27ea163ed4"},
	{"aes128-utf8", "30313233343536373839616263646566",
		"d09fd180d0b8d0b2d0b5d1822c20706763727970746f21",
		"733da4e3b06607b97db46d7cb47840906c7cf41ce336b8097de46da6888d92e8"},
	{"aes192-ascii", "303132333435363738396162636465666768696a6b6c6d6e",
		"68656c6c6f20706763727970746f",
		"3bebb208f545fd4f996e8510bc72e5b3"},
	{"aes192-empty", "303132333435363738396162636465666768696a6b6c6d6e",
		"",
		"036675ac1b76535bc7363860c3669269"},
	{"aes192-utf8", "303132333435363738396162636465666768696a6b6c6d6e",
		"d09fd180d0b8d0b2d0b5d1822c20706763727970746f21",
		"d2f20604c09330836c82e3f2a81b2ec0725c7e411a5a3749c62918d2a2caa699"},
	{"aes256-ascii", "303132333435363738396162636465666768696a6b6c6d6e6f70717273747576",
		"68656c6c6f20706763727970746f",
		"62494273a78c7a6759f7a944f03edd1f"},
	{"aes256-empty", "303132333435363738396162636465666768696a6b6c6d6e6f70717273747576",
		"",
		"cca189727d3e24b3540a08a890a94253"},
	{"aes256-utf8", "303132333435363738396162636465666768696a6b6c6d6e6f70717273747576",
		"d09fd180d0b8d0b2d0b5d1822c20706763727970746f21",
		"f02fe0c8c459f7ad74177c5535f9fe229d1ed628521fdb07eaedc37ce56e5e8d"},
	{0, 0, 0, 0}
};

std::string encrypt(const std::string &key, const std::string &plain) {
	return cbc_no_iv_encrypt((const unsigned char *)key.data(), key.size(),
		(const unsigned char *)(plain.empty() ? "" : plain.data()), plain.size());
}

std::string decrypt(const std::string &key, const std::string &cipher) {
	return cbc_no_iv_decrypt((const unsigned char *)key.data(), key.size(),
		(const unsigned char *)cipher.data(), cipher.size());
}

Error::Code error_code(const std::string &key, const std::string &data,
		bool do_decrypt) {
	try {
		if(do_decrypt)
			decrypt(key, data);
		else
			encrypt(key, data);
	} catch(const Error &error) {
		return error.code;
	}
	return Error::Code::OK;
}

} // namespace

int main() {
	for(const Vector *v = vectors; v->name; v++) {
		std::string key = from_hex(v->key_hex);
		std::string plain = from_hex(v->plain_hex);
		std::string expected = from_hex(v->cipher_hex);

		CHECK_EQ(to_hex(encrypt(key, plain)), to_hex(expected));
		CHECK_EQ(to_hex(decrypt(key, expected)), to_hex(plain));
	}

	std::string key = from_hex(vectors[0].key_hex);
	std::string plain = from_hex(vectors[0].plain_hex);
	std::string cipher = encrypt(key, plain);

	// The legacy mode is deterministic: no IV, so identical input matches.
	CHECK_EQ(to_hex(encrypt(key, plain)), to_hex(cipher));

	// Empty plaintext still encrypts to one padded block.
	std::string empty_cipher = encrypt(key, "");
	CHECK_EQ(empty_cipher.size(), std::size_t(16));
	CHECK(decrypt(key, empty_cipher).empty());

	// Key sizes.
	CHECK_EQ(error_code("0123456789abcde", plain, false), Error::Code::BAD_KEY_LEN);
	CHECK_EQ(error_code("0123456789abcdefg", plain, false), Error::Code::BAD_KEY_LEN);
	CHECK_EQ(error_code("", plain, false), Error::Code::BAD_KEY_LEN);
	CHECK_EQ(error_code("0123456789abcde", cipher, true), Error::Code::BAD_KEY_LEN);

	// Ciphertext shape.
	CHECK_EQ(error_code(key, "", true), Error::Code::BAD_INPUT);
	CHECK_EQ(error_code(key, cipher.substr(0, 15), true), Error::Code::BAD_INPUT);
	CHECK_EQ(error_code(key, cipher + "x", true), Error::Code::BAD_INPUT);

	// Corrupting the last byte breaks PKCS#7 for most values; count them so the
	// check is deterministic and does not depend on a lucky 1/256.
	int bad_padding = 0;
	std::string corrupted = cipher;
	for(int byte = 0; byte < 256; byte++) {
		corrupted[corrupted.size() - 1] = (char)byte;
		if(error_code(key, corrupted, true) == Error::Code::BAD_PADDING)
			bad_padding++;
	}
	CHECK(bad_padding > 200);

	// Типы исключений (ADR 0008).
	CHECK_STREQ(apus_legacy_policy::TYPE_ARGUMENT_INVALID,
		"apus.legacy.argument.invalid");
	CHECK_STREQ(apus_legacy_policy::TYPE_AUTHENTICATION,
		"apus.legacy.authentication");
	CHECK_STREQ(apus_legacy_policy::TYPE_BACKEND_FAILED,
		"apus.legacy.backend.failed");
	CHECK_STREQ(apus_legacy_policy::error_type(Error::Code::BAD_KEY_LEN),
		apus_legacy_policy::TYPE_ARGUMENT_INVALID);
	CHECK_STREQ(apus_legacy_policy::error_type(Error::Code::BAD_INPUT),
		apus_legacy_policy::TYPE_ARGUMENT_INVALID);
	CHECK_STREQ(apus_legacy_policy::error_type(Error::Code::BAD_PADDING),
		apus_legacy_policy::TYPE_AUTHENTICATION);
	CHECK_STREQ(apus_legacy_policy::error_type(Error::Code::BACKEND_FAILED),
		apus_legacy_policy::TYPE_BACKEND_FAILED);
	CHECK_STREQ(apus_legacy_policy::error_type(Error::Code::PROVIDER_UNAVAILABLE),
		apus_legacy_policy::TYPE_BACKEND_FAILED);

	TEST_DONE("legacy cbc-no-iv");
	return 0;
}
