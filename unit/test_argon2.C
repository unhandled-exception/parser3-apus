/** @file
	Apus: Argon2id core tests.

	The RFC 9106 known-answer vector uses the secret and associated-data
	fields of argon2_context, which the Parser class does not expose; the
	round-trip checks below exercise the adapter's own path
	(parse -> argon2id_hash_raw -> encode -> parse -> recompute).
*/

#include <stdint.h>
#include <string>

#include "argon2.h"
#include "apus_crypto_policy.h"
#include "test.h"

using apus_crypto_policy::Argon2_request;

static std::string bytes(int size, unsigned char value) {
	return std::string((size_t)size, (char)value);
}

/// RFC 9106, section 5.3: Argon2id, m=32 KiB, t=3, p=4, secret and AD set.
static void rfc9106_vector() {
	unsigned char out[32];
	unsigned char pwd[32], salt[16], secret[8], ad[12];
	for(int i = 0; i < 32; i++)
		pwd[i] = 0x01;
	for(int i = 0; i < 16; i++)
		salt[i] = 0x02;
	for(int i = 0; i < 8; i++)
		secret[i] = 0x03;
	for(int i = 0; i < 12; i++)
		ad[i] = 0x04;

	argon2_context context;
	memset(&context, 0, sizeof(context));
	context.out = out;
	context.outlen = sizeof(out);
	context.pwd = pwd;
	context.pwdlen = sizeof(pwd);
	context.salt = salt;
	context.saltlen = sizeof(salt);
	context.secret = secret;
	context.secretlen = sizeof(secret);
	context.ad = ad;
	context.adlen = sizeof(ad);
	context.t_cost = 3;
	context.m_cost = 32;
	context.lanes = 4;
	context.threads = 4;
	context.version = ARGON2_VERSION_NUMBER;
	context.flags = ARGON2_DEFAULT_FLAGS;

	CHECK_EQ(argon2id_ctx(&context), ARGON2_OK);

	static const unsigned char expected[32] = {
		0x0d, 0x64, 0x0d, 0xf5, 0x8d, 0x78, 0x76, 0x6c,
		0x08, 0xc0, 0x37, 0xa3, 0x4a, 0x8b, 0x53, 0xc9,
		0xd0, 0x1e, 0xf0, 0x45, 0x2d, 0x75, 0xb6, 0x5e,
		0xb5, 0x25, 0x20, 0xe9, 0x6b, 0x01, 0xe6, 0x59
	};
	CHECK(memcmp(out, expected, sizeof(expected)) == 0);
}

/// Decode the hash field of a PHC string; the request keeps only its length.
static std::string phc_hash_field(const std::string &phc) {
	size_t pos = phc.rfind('$');
	std::string field = phc.substr(pos + 1);
	std::string hash;
	CHECK(apus_crypto_policy::phc_base64_decode(field, hash));
	return hash;
}

static std::string hash_with(const std::string &password,
		const Argon2_request &request, const std::string &salt) {
	std::string hash((size_t)request.hash_len, '\0');
	CHECK_EQ(argon2id_hash_raw(request.t, request.m, request.p,
		password.data(), password.size(),
		salt.data(), salt.size(),
		&hash[0], hash.size()), ARGON2_OK);
	return hash;
}

static void round_trip() {
	Argon2_request request;
	CHECK_EQ((int)apus_crypto_policy::parse_argon2_template("", request),
		(int)apus_crypto_policy::ARGON2_OK);

	std::string salt = bytes(16, 0x02);
	std::string hash = hash_with("secret", request, salt);
	CHECK_EQ(hash.size(), (size_t)32);
	std::string phc = apus_crypto_policy::argon2_phc_encode(request, salt, hash);

	const std::string prefix =
		"$argon2id$v=19$m=65536,t=3,p=4$AgICAgICAgICAgICAgICAg$";
	CHECK(phc.compare(0, prefix.size(), prefix) == 0);
	CHECK_EQ(phc.size(), prefix.size() + 43); // 32 bytes of unpadded base64
}

static void parse_then_recompute() {
	// Small parameters keep the test fast; they still honour the limits.
	const std::string template_phc =
		"$argon2id$v=19$m=16384,t=1,p=1$"
		"AAECAwQFBgcICQoLDA0ODw";

	Argon2_request request;
	CHECK_EQ((int)apus_crypto_policy::parse_argon2_template(template_phc, request),
		(int)apus_crypto_policy::ARGON2_OK);
	CHECK(request.has_salt);
	CHECK_EQ(request.salt_len, (size_t)16);
	CHECK_EQ(request.hash_len, (size_t)32);

	std::string hash = hash_with("correct horse", request, request.salt);
	std::string phc = apus_crypto_policy::argon2_phc_encode(request,
		request.salt, hash);
	CHECK(phc.compare(0, template_phc.size(), template_phc) == 0);

	// A full PHC parses back into verify mode with the same parameters.
	Argon2_request check;
	CHECK_EQ((int)apus_crypto_policy::parse_argon2_template(phc, check),
		(int)apus_crypto_policy::ARGON2_OK);
	CHECK_EQ(check.hash_len, (size_t)32);
	CHECK_EQ(check.m, request.m);
	CHECK_EQ(check.t, request.t);
	CHECK_EQ(check.p, request.p);
	CHECK_EQ(check.salt, request.salt);
	CHECK_EQ(check.hash_len, (size_t)32);

	std::string again = hash_with("correct horse", check, check.salt);
	CHECK(again == phc_hash_field(phc));
	CHECK(apus_crypto_policy::argon2_phc_encode(check, check.salt, again) == phc);

	std::string wrong = hash_with("wrong horse", check, check.salt);
	CHECK(wrong != phc_hash_field(phc));
}

static void empty_password_is_allowed_by_the_core() {
	// Empty passwords are rejected by the adapter; the core hashes them.
	Argon2_request request;
	CHECK_EQ((int)apus_crypto_policy::parse_argon2_template(
		"$argon2id$v=19$m=16384,t=1,p=1$AAECAwQFBgcICQoLDA0ODw", request),
		(int)apus_crypto_policy::ARGON2_OK);
	std::string hash = hash_with("", request, request.salt);
	CHECK_EQ(hash.size(), (size_t)32);
}

int main() {
	rfc9106_vector();
	round_trip();
	parse_then_recompute();
	empty_password_is_allowed_by_the_core();
	TEST_DONE("argon2id");
}
