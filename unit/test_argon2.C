/** @file
	Apus: Argon2id core tests.

	The RFC 9106 known-answer vector uses the secret and associated-data
	fields of argon2_context, which the Parser class does not expose; the
	round-trip checks below exercise the adapter's own path
	(parse -> argon2id_hash_raw -> encode -> parse -> recompute).
*/

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#include "argon2.h"
#include "apus_crypto_policy.h"
#include "test.h"

using apus_crypto_policy::Argon2_request;

static std::string bytes(int size, unsigned char value) {
	return std::string((std::size_t)size, (char)value);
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
	std::memset(&context, 0, sizeof(context));
	context.out = out;
	context.outlen = static_cast<std::uint32_t>(sizeof(out));
	context.pwd = pwd;
	context.pwdlen = static_cast<std::uint32_t>(sizeof(pwd));
	context.salt = salt;
	context.saltlen = static_cast<std::uint32_t>(sizeof(salt));
	context.secret = secret;
	context.secretlen = static_cast<std::uint32_t>(sizeof(secret));
	context.ad = ad;
	context.adlen = static_cast<std::uint32_t>(sizeof(ad));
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
	CHECK(std::memcmp(out, expected, sizeof(expected)) == 0);
}

/// Decode the hash field of a hash string; the request keeps only its length.
static std::string hash_string_field(const std::string &hash_string) {
	std::size_t pos = hash_string.rfind('$');
	std::string field = hash_string.substr(pos + 1);
	std::string hash;
	CHECK(apus_crypto_policy::argon2_base64_decode(field, hash));
	return hash;
}

static std::string hash_with(const std::string &password,
		const Argon2_request &request, const std::string &salt) {
	std::string hash((std::size_t)request.hash_len, '\0');
	CHECK_EQ(argon2id_hash_raw(request.t, request.m, request.p,
		password.data(), password.size(),
		salt.data(), salt.size(),
		&hash[0], hash.size()), ARGON2_OK);
	return hash;
}

static void round_trip() {
	Argon2_request request;
	CHECK_EQ(apus_crypto_policy::parse_argon2_hash_string("", request),
		apus_crypto_policy::Argon2_status::Ok);

	std::string salt = bytes(16, 0x02);
	std::string hash = hash_with("secret", request, salt);
	CHECK_EQ(hash.size(), (std::size_t)32);
	std::string hash_string = apus_crypto_policy::argon2_hash_string_encode(request, salt, hash);

	const std::string prefix =
		"$argon2id$v=19$m=65536,t=3,p=4$AgICAgICAgICAgICAgICAg$";
	CHECK(hash_string.compare(0, prefix.size(), prefix) == 0);
	CHECK_EQ(hash_string.size(), prefix.size() + 43); // 32 bytes of unpadded base64
}

static void parse_then_recompute() {
	// Small parameters keep the test fast; they still honour the limits.
	const std::string partial_string =
		"$argon2id$v=19$m=16384,t=1,p=1$"
		"AAECAwQFBgcICQoLDA0ODw";

	Argon2_request request;
	CHECK_EQ(apus_crypto_policy::parse_argon2_hash_string(partial_string, request),
		apus_crypto_policy::Argon2_status::Ok);
	CHECK(request.has_salt);
	CHECK_EQ(request.salt_len, (std::size_t)16);
	CHECK_EQ(request.hash_len, (std::size_t)32);

	std::string hash = hash_with("correct horse", request, request.salt);
	std::string hash_string = apus_crypto_policy::argon2_hash_string_encode(request,
		request.salt, hash);
	CHECK(hash_string.compare(0, partial_string.size(), partial_string) == 0);

	// A full hash string parses back with the same parameters.
	Argon2_request check;
	CHECK_EQ(apus_crypto_policy::parse_argon2_hash_string(hash_string, check),
		apus_crypto_policy::Argon2_status::Ok);
	CHECK_EQ(check.hash_len, (std::size_t)32);
	CHECK_EQ(check.m, request.m);
	CHECK_EQ(check.t, request.t);
	CHECK_EQ(check.p, request.p);
	CHECK_EQ(check.salt, request.salt);
	CHECK_EQ(check.hash_len, (std::size_t)32);

	std::string again = hash_with("correct horse", check, check.salt);
	CHECK(again == hash_string_field(hash_string));
	CHECK(apus_crypto_policy::argon2_hash_string_encode(check, check.salt, again) == hash_string);

	std::string wrong = hash_with("wrong horse", check, check.salt);
	CHECK(wrong != hash_string_field(hash_string));
}

static void empty_password_is_allowed_by_the_core() {
	// Empty passwords are rejected by the adapter; the core hashes them.
	Argon2_request request;
	CHECK_EQ(apus_crypto_policy::parse_argon2_hash_string(
		"$argon2id$v=19$m=16384,t=1,p=1$AAECAwQFBgcICQoLDA0ODw", request),
		apus_crypto_policy::Argon2_status::Ok);
	std::string hash = hash_with("", request, request.salt);
	CHECK_EQ(hash.size(), (std::size_t)32);
}

struct Profile {
	const char *name;
	unsigned m, t, p;
};

/// Best-effort memory probe: a profile is skipped (not failed) when the host
/// cannot give Argon2 its memory, so the suite still runs on small machines.
static bool enough_memory(unsigned m_kib) {
	void *probe = std::malloc(static_cast<std::size_t>(m_kib) * 1024);
	if(!probe)
		return false;
	std::free(probe);
	return true;
}

/// Every recommended profile must hash and verify through the adapter path.
static void recommended_profiles() {
	static const Profile profiles[] = {
		{"RFC 9106 SECOND RECOMMENDED (default)", 65536, 3, 4},
		{"RFC 9106 FIRST RECOMMENDED", 2097152, 1, 4},
		{"OWASP 46 MiB", 47104, 1, 1},
		{"OWASP 19 MiB", 19456, 2, 1}
	};
	const std::string salt = bytes(16, 0x02);
	const std::string salt64 = apus_crypto_policy::argon2_base64_encode(salt);

	for(std::size_t i = 0; i < sizeof(profiles) / sizeof(profiles[0]); i++) {
		const Profile &profile = profiles[i];
		if(!enough_memory(profile.m)) {
			printf("note: %s skipped, not enough memory\n", profile.name);
			continue;
		}
		char partial_text[128];
		std::snprintf(partial_text, sizeof(partial_text),
			"$argon2id$v=19$m=%u,t=%u,p=%u$%s",
			profile.m, profile.t, profile.p, salt64.c_str());

		Argon2_request request;
		CHECK_EQ(apus_crypto_policy::parse_argon2_hash_string(partial_text, request),
			apus_crypto_policy::Argon2_status::Ok);
		CHECK_EQ(request.m, profile.m);
		CHECK_EQ(request.t, profile.t);
		CHECK_EQ(request.p, profile.p);
		CHECK_EQ(request.salt, salt);

		std::string hash = hash_with("recommended", request, request.salt);
		std::string full = apus_crypto_policy::argon2_hash_string_encode(
			request, request.salt, hash);

		Argon2_request check;
		CHECK_EQ(apus_crypto_policy::parse_argon2_hash_string(full, check),
			apus_crypto_policy::Argon2_status::Ok);
		CHECK_EQ(check.m, profile.m);
		CHECK_EQ(check.t, profile.t);
		CHECK_EQ(check.p, profile.p);
		CHECK_EQ(check.hash_len, (std::size_t)32);
		CHECK(hash_with("recommended", check, check.salt) == hash_string_field(full));
	}
}

/// The literal templates documented in docs/crypto.md must stay parseable.
static void documented_profiles_parse() {
	static const char *const templates[] = {
		"$argon2id$v=19$m=65536,t=3,p=4$",
		"$argon2id$v=19$m=2097152,t=1,p=4$",
		"$argon2id$v=19$m=47104,t=1,p=1$",
		"$argon2id$v=19$m=19456,t=2,p=1$"
	};
	for(std::size_t i = 0; i < sizeof(templates) / sizeof(templates[0]); i++) {
		Argon2_request request;
		CHECK_EQ(apus_crypto_policy::parse_argon2_hash_string(templates[i], request),
			apus_crypto_policy::Argon2_status::Ok);
		CHECK(!request.has_salt);
		CHECK_EQ(request.hash_len, (std::size_t)32);
	}
}

/// parse_argon2_verify_hash_string accepts a full five-field string.
static void verify_full_string_parses() {
	const std::string full =
		"$argon2id$v=19$m=16384,t=1,p=1$AAECAwQFBgcICQoLDA0ODw$"
		"gYJZtjEAJqjg26xdLmknq8/bB7MiWPrE9hsYuA+SkIU";
	Argon2_request request;
	CHECK_EQ(apus_crypto_policy::parse_argon2_verify_hash_string(full, request),
		apus_crypto_policy::Argon2_status::Ok);
	CHECK(request.has_salt);
	CHECK(request.has_hash);
	CHECK_EQ(request.salt_len, (std::size_t)16);
	CHECK_EQ(request.hash_len, (std::size_t)32);
	CHECK(!request.stored_hash.empty());
}

/// parse_argon2_verify_hash_string rejects a partial string (no hash).
static void verify_partial_string_rejected() {
	const std::string partial =
		"$argon2id$v=19$m=16384,t=1,p=1$AAECAwQFBgcICQoLDA0ODw";
	Argon2_request request;
	CHECK_EQ(apus_crypto_policy::parse_argon2_verify_hash_string(partial, request),
		apus_crypto_policy::Argon2_status::BadIncomplete);
}

/// parse_argon2_verify_hash_string rejects a bare template.
static void verify_bare_template_rejected() {
	const std::string bare = "$argon2id$v=19$m=65536,t=3,p=4$";
	Argon2_request request;
	CHECK_EQ(apus_crypto_policy::parse_argon2_verify_hash_string(bare, request),
		apus_crypto_policy::Argon2_status::BadIncomplete);
}

/// parse_argon2_verify_hash_string rejects a non-argon2id algorithm.
static void verify_bad_algorithm_rejected() {
	const std::string bad = "$argon2i$v=19$m=16384,t=1,p=1$AAECAwQFBgcICQoLDA0ODw$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
	Argon2_request request;
	CHECK_EQ(apus_crypto_policy::parse_argon2_verify_hash_string(bad, request),
		apus_crypto_policy::Argon2_status::BadAlgorithm);
}

/// parse_argon2_verify_hash_string rejects a bad version.
static void verify_bad_version_rejected() {
	const std::string bad = "$argon2id$v=18$m=16384,t=1,p=1$AAECAwQFBgcICQoLDA0ODw$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
	Argon2_request request;
	CHECK_EQ(apus_crypto_policy::parse_argon2_verify_hash_string(bad, request),
		apus_crypto_policy::Argon2_status::BadVersion);
}

/// parse_argon2_verify_hash_string rejects out-of-range parameters.
static void verify_bad_params_rejected() {
	const std::string bad = "$argon2id$v=19$m=8192,t=1,p=1$AAECAwQFBgcICQoLDA0ODw$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
	Argon2_request request;
	CHECK_EQ(apus_crypto_policy::parse_argon2_verify_hash_string(bad, request),
		apus_crypto_policy::Argon2_status::BadParams);
}

/// parse_argon2_verify_hash_string rejects a bad base64 field.
static void verify_bad_base64_rejected() {
	const std::string bad = "$argon2id$v=19$m=16384,t=1,p=1$AAECAwQFBgcICQoLDA0ODw$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA!";
	Argon2_request request;
	CHECK_EQ(apus_crypto_policy::parse_argon2_verify_hash_string(bad, request),
		apus_crypto_policy::Argon2_status::BadFormat);
}

int main() {
	rfc9106_vector();
	round_trip();
	parse_then_recompute();
	empty_password_is_allowed_by_the_core();
	recommended_profiles();
	documented_profiles_parse();
	verify_full_string_parses();
	verify_partial_string_rejected();
	verify_bare_template_rejected();
	verify_bad_algorithm_rejected();
	verify_bad_version_rejected();
	verify_bad_params_rejected();
	verify_bad_base64_rejected();
	TEST_DONE("argon2id");
}
