/** @file
	Apus: Argon2id core tests.

	The RFC 9106 known-answer vector uses the secret and associated-data
	fields of EVP_KDF ARGON2ID, which the Parser class does not expose; the
	round-trip checks below exercise the adapter's own path
	(parse -> argon2id_hash -> encode -> parse -> recompute).
*/

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#include <openssl/err.h>

#include "pa_apus_crypto.h"
#include "pa_apus_crypto_openssl.h"
#include "apus_crypto_policy.h"
#include "test.h"

using namespace apus_crypto_policy;
using pa_apus_crypto::Error;

static std::string bytes(int size, unsigned char value) {
	return std::string((std::size_t)size, (char)value);
}

static bool heavy_argon2_enabled() {
	static const char *const name = "APUS_TEST_ARGON2_HEAVY";
#ifdef _MSC_VER
	char *value = 0;
	std::size_t size = 0;
	if(_dupenv_s(&value, &size, name) != 0 || !value)
		return false;
	bool enabled = std::strcmp(value, "1") == 0;
	std::free(value);
	return enabled;
#else
	const char *value = std::getenv(name);
	return value && std::strcmp(value, "1") == 0;
#endif
}

static std::string hash_raw(const std::string &password,
		const std::string &salt, unsigned m, unsigned t, unsigned p,
		std::size_t hash_len, const std::string *secret = nullptr,
		const std::string *ad = nullptr) {
	return pa_apus_crypto::openssl::argon2id_hash(
		password.empty() ? nullptr : (const unsigned char *)password.data(),
		password.size(),
		salt.empty() ? nullptr : (const unsigned char *)salt.data(),
		salt.size(), m, t, p, hash_len,
		secret ? (const unsigned char *)secret->data() : nullptr,
		secret ? secret->size() : 0,
		ad ? (const unsigned char *)ad->data() : nullptr,
		ad ? ad->size() : 0);
}

/// RFC 9106, section 5.3: Argon2id, m=32 KiB, t=3, p=4, secret and AD set.
static void rfc9106_vector() {
	std::string pwd = bytes(32, 0x01);
	std::string salt = bytes(16, 0x02);
	std::string secret = bytes(8, 0x03);
	std::string ad = bytes(12, 0x04);
	std::string out = hash_raw(pwd, salt, 32, 3, 4, 32, &secret, &ad);

	static const unsigned char expected[32] = {
		0x0d, 0x64, 0x0d, 0xf5, 0x8d, 0x78, 0x76, 0x6c,
		0x08, 0xc0, 0x37, 0xa3, 0x4a, 0x8b, 0x53, 0xc9,
		0xd0, 0x1e, 0xf0, 0x45, 0x2d, 0x75, 0xb6, 0x5e,
		0xb5, 0x25, 0x20, 0xe9, 0x6b, 0x01, 0xe6, 0x59
	};
	CHECK_EQ(out.size(), sizeof(expected));
	CHECK(std::memcmp(out.data(), expected, sizeof(expected)) == 0);
}

/// Decode the hash field of a hash string; the request keeps only its length.
static std::string hash_string_field(const std::string &hash_string) {
	std::size_t pos = hash_string.rfind('$');
	std::string field = hash_string.substr(pos + 1);
	std::string hash;
	CHECK(argon2_base64_decode(field, hash));
	return hash;
}

static std::string hash_with(const std::string &password,
		const Argon2_request &request, const std::string &salt) {
	return hash_raw(password, salt, request.m, request.t, request.p,
		request.hash_len);
}

static void round_trip() {
	Argon2_request request;
	CHECK_EQ(parse_argon2_hash_string("", request),
		Argon2_status::Ok);

	std::string salt = bytes(16, 0x02);
	std::string hash = hash_with("secret", request, salt);
	CHECK_EQ(hash.size(), (std::size_t)32);
	std::string hash_string = argon2_hash_string_encode(request, salt, hash);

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
	CHECK_EQ(parse_argon2_hash_string(partial_string, request),
		Argon2_status::Ok);
	CHECK(request.has_salt);
	CHECK_EQ(request.salt_len, (std::size_t)16);
	CHECK_EQ(request.hash_len, (std::size_t)32);

	std::string hash = hash_with("correct horse", request, request.salt);
	std::string hash_string = argon2_hash_string_encode(request,
		request.salt, hash);
	CHECK(hash_string.compare(0, partial_string.size(), partial_string) == 0);

	// A full hash string parses back with the same parameters.
	Argon2_request check;
	CHECK_EQ(parse_argon2_hash_string(hash_string, check),
		Argon2_status::Ok);
	CHECK_EQ(check.hash_len, (std::size_t)32);
	CHECK_EQ(check.m, request.m);
	CHECK_EQ(check.t, request.t);
	CHECK_EQ(check.p, request.p);
	CHECK_EQ(check.salt, request.salt);

	std::string again = hash_with("correct horse", check, check.salt);
	CHECK(again == hash_string_field(hash_string));
	CHECK(argon2_hash_string_encode(check, check.salt, again) == hash_string);

	std::string wrong = hash_with("wrong horse", check, check.salt);
	CHECK(wrong != hash_string_field(hash_string));
}

static void empty_password_is_allowed_by_the_core() {
	// Empty passwords are rejected by the adapter; the core hashes them.
	Argon2_request request;
	CHECK_EQ(parse_argon2_hash_string(
		"$argon2id$v=19$m=16384,t=1,p=1$AAECAwQFBgcICQoLDA0ODw", request),
		Argon2_status::Ok);
	std::string hash = hash_with("", request, request.salt);
	CHECK_EQ(hash.size(), (std::size_t)32);
}

static void openssl_failure_is_static() {
	bool threw = false;
	try {
		pa_apus_crypto::openssl::argon2id_hash(
			(const unsigned char *)"secret", 6, nullptr, 16, 16384, 1, 1, 32);
	} catch(const Error &error) {
		threw = true;
		CHECK(error.code == Error::Code::BACKEND_FAILED);
		CHECK(error.message == "OpenSSL Argon2id operation failed");
	}
	CHECK(threw);
	CHECK(ERR_get_error() == 0);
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
/// The 2 GiB RFC 9106 FIRST RECOMMENDED profile is opt-in: it is too heavy for
/// the default unit run, while its template stays covered by
/// documented_profiles_parse().
static void recommended_profiles() {
	static const Profile profiles[] = {
		{"RFC 9106 SECOND RECOMMENDED (default)", 65536, 3, 4},
		{"OWASP 46 MiB", 47104, 1, 1},
		{"OWASP 19 MiB", 19456, 2, 1}
	};
	static const Profile heavy = {
		"RFC 9106 FIRST RECOMMENDED (heavy)", 2097152, 1, 4
	};
	const std::string salt = bytes(16, 0x02);
	const std::string salt64 = argon2_base64_encode(salt);

	auto check_profile = [&](const Profile &profile) {
		if(!enough_memory(profile.m)) {
			printf("note: %s skipped, not enough memory\n", profile.name);
			return;
		}
		char partial_text[128];
		std::snprintf(partial_text, sizeof(partial_text),
			"$argon2id$v=19$m=%u,t=%u,p=%u$%s",
			profile.m, profile.t, profile.p, salt64.c_str());

		Argon2_request request;
		CHECK_EQ(parse_argon2_hash_string(partial_text, request),
			Argon2_status::Ok);
		CHECK_EQ(request.m, profile.m);
		CHECK_EQ(request.t, profile.t);
		CHECK_EQ(request.p, profile.p);
		CHECK_EQ(request.salt, salt);

		std::string hash = hash_with("recommended", request, request.salt);
		std::string full = argon2_hash_string_encode(
			request, request.salt, hash);

		Argon2_request check;
		CHECK_EQ(parse_argon2_hash_string(full, check),
			Argon2_status::Ok);
		CHECK_EQ(check.m, profile.m);
		CHECK_EQ(check.t, profile.t);
		CHECK_EQ(check.p, profile.p);
		CHECK_EQ(check.hash_len, (std::size_t)32);
		CHECK(hash_with("recommended", check, check.salt)
			== hash_string_field(full));
	};

	for(std::size_t i = 0; i < sizeof(profiles) / sizeof(profiles[0]); i++)
		check_profile(profiles[i]);
	if(heavy_argon2_enabled())
		check_profile(heavy);
	else
		printf("note: %s skipped; set APUS_TEST_ARGON2_HEAVY=1 to run\n",
			heavy.name);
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
		CHECK_EQ(parse_argon2_hash_string(templates[i], request),
			Argon2_status::Ok);
		CHECK(!request.has_salt);
		CHECK_EQ(request.hash_len, (std::size_t)32);
	}
}

/// Проверочный парсер сохраняет хеш из строки, чтобы адаптер сравнил его
/// с пересчитанным; фикстура из репозитория — независимый вход.
static void verify_parse_and_recompute() {
	const std::string phc =
		"$argon2id$v=19$m=19456,t=2,p=1$"
		"AAECAwQFBgcICQoLDA0ODw$"
		"gYJZtjEAJqjg26xdLmknq8/bB7MiWPrE9hsYuA+SkIU";

	Argon2_request request;
	CHECK_EQ(parse_argon2_verify_hash_string(phc, request),
		Argon2_status::Ok);
	CHECK(request.has_salt);
	CHECK_EQ(request.hash_len, (std::size_t)32);
	CHECK_EQ(request.salt.size(), (std::size_t)16);
	CHECK_EQ(request.salt[0], '\x00');
	CHECK_EQ(request.salt[1], '\x01');
	CHECK_EQ(request.salt[15], '\x0f');

	std::string computed = hash_with("correct horse battery staple",
		request, request.salt);
	CHECK(computed == request.hash);
	CHECK_EQ(argon2_hash_string_encode(
		request, request.salt, computed), phc);

	std::string wrong = hash_with("wrong password", request, request.salt);
	CHECK(wrong != request.hash);

	CHECK_EQ(parse_argon2_verify_hash_string(
		"$argon2id$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw",
		request), Argon2_status::Incomplete);
	CHECK_EQ(parse_argon2_verify_hash_string(
		"$argon2id$v=19$m=19456,t=2,p=1", request),
		Argon2_status::Incomplete);
}

int main() {
	rfc9106_vector();
	round_trip();
	parse_then_recompute();
	empty_password_is_allowed_by_the_core();
	openssl_failure_is_static();
	recommended_profiles();
	documented_profiles_parse();
	verify_parse_and_recompute();
	TEST_DONE("argon2id");
}
