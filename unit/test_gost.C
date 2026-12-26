#include "pa_apus_crypto.h"
#include "pa_apus_crypto_openssl.h"

#include <cstddef>
#include <cstring>
#include <string>
#include <vector>

#include <openssl/err.h>

#include "test.h"
#include "test_hex.h"

using namespace pa_apus_crypto;
using apus_test::from_hex;
using apus_test::to_hex;

template<typename Callable>
static Error::Code error_code_for(Callable callable) {
	try {
		callable();
	} catch(const Error &error) {
		return error.code;
	}
	return Error::Code::OK;
}

static Error::Code error_code(const std::string &message = std::string()) {
	try {
		Input input;
		input.algo = AlgoId::KuznyechikMgm;
		input.iv = (const unsigned char *)"0123456789abcdef";
		input.iv_len = MGM_IV_BYTES;
		seal(input, (const unsigned char *)"x", 1,
			(const unsigned char *)"test-secret", 11);
	} catch(const Error &error) {
		if(!message.empty())
			CHECK_STREQ(error.message.c_str(), message.c_str());
		return error.code;
	}
	return Error::Code::OK;
}

static void test_unavailable() {
	// The unit binary lives outside bin/, so the default path has no provider.
	CHECK(!gost_available());
	CHECK(!openssl::gost_provider_load(""));
	CHECK_EQ(error_code("GOST provider is not available"),
		Error::Code::PROVIDER_UNAVAILABLE);
	CHECK_EQ(ERR_get_error(), 0ul);
	CHECK_EQ(error_code_for([&] {
		digest(Digest_algorithm::Streebog256,
			(const unsigned char *)"x", 1);
	}), Error::Code::PROVIDER_UNAVAILABLE);
	CHECK_EQ(ERR_get_error(), 0ul);
	CHECK_EQ(error_code_for([&] {
		hmac(Digest_algorithm::Streebog512,
			(const unsigned char *)"key", 3,
			(const unsigned char *)"x", 1);
	}), Error::Code::PROVIDER_UNAVAILABLE);
	CHECK_EQ(ERR_get_error(), 0ul);
}

static bool load_test_provider() {
	const char *candidates[] = {
		"../lib/gost", "lib/gost", "../../lib/gost",
		"..\\lib\\gost"
	};
	for(const char *candidate : candidates)
		if(openssl::gost_provider_load(candidate))
			return true;
	return false;
}

static void test_rfc1323565_vector() {
	const std::string key = from_hex(
		"8899aabbccddeeff0011223344556677"
		"fedcba98765432100123456789abcdef");
	const std::string nonce = from_hex(
		"1122334455667700ffeeddccbbaa9988");
	const std::string aad = from_hex(
		"02020202020202020101010101010101"
		"04040404040404040303030303030303"
		"ea0505050505050505");
	const std::string plaintext = from_hex(
		"1122334455667700ffeeddccbbaa9988"
		"00112233445566778899aabbcceeff0a"
		"112233445566778899aabbcceeff0a00"
		"2233445566778899aabbcceeff0a0011"
		"aabbcc");
	const std::string expected = from_hex(
		"a9757b8147956e9055b8a33de89f42fc"
		"8075d2212bf9fd5bd3f7069aadc16b39"
		"497ab15915a6ba85936b5d0ea9f6851c"
		"c60c14d4d3f883d0ab94420695c76deb"
		"2c7552");
	const std::string expected_tag = from_hex(
		"cf5d656f40c34f5c46e8bb0e29fcdb4c");

	std::string ciphertext(plaintext.size(), '\0');
	std::string tag(MGM_TAG_BYTES, '\0');
	openssl::mgm_encrypt((const unsigned char *)key.data(), key.size(),
		(const unsigned char *)plaintext.data(), plaintext.size(),
		(const unsigned char *)aad.data(), aad.size(),
		(const unsigned char *)nonce.data(), nonce.size(),
		(unsigned char *)&ciphertext[0],
		(unsigned char *)&tag[0], tag.size());
	CHECK(to_hex(ciphertext) == to_hex(expected));
	CHECK(to_hex(tag) == to_hex(expected_tag));

	std::string decrypted(plaintext.size(), '\0');
	CHECK(openssl::mgm_decrypt((const unsigned char *)key.data(), key.size(),
		(const unsigned char *)ciphertext.data(), ciphertext.size(),
		(const unsigned char *)aad.data(), aad.size(),
		(const unsigned char *)nonce.data(), nonce.size(),
		(const unsigned char *)tag.data(), tag.size(),
		(unsigned char *)&decrypted[0]));
	CHECK(decrypted == plaintext);

	std::string bad_tag = tag;
	bad_tag[0] ^= 1;
	CHECK(!openssl::mgm_decrypt((const unsigned char *)key.data(), key.size(),
		(const unsigned char *)ciphertext.data(), ciphertext.size(),
		(const unsigned char *)aad.data(), aad.size(),
		(const unsigned char *)nonce.data(), nonce.size(),
		(const unsigned char *)bad_tag.data(), bad_tag.size(),
		(unsigned char *)&decrypted[0]));
	CHECK(ERR_get_error() == 0ul);

	std::string bad_aad = aad;
	bad_aad[0] ^= 1;
	CHECK(!openssl::mgm_decrypt((const unsigned char *)key.data(), key.size(),
		(const unsigned char *)ciphertext.data(), ciphertext.size(),
		(const unsigned char *)bad_aad.data(), bad_aad.size(),
		(const unsigned char *)nonce.data(), nonce.size(),
		(const unsigned char *)tag.data(), tag.size(),
		(unsigned char *)&decrypted[0]));
}

static void test_p3c_mgm() {
	const unsigned char iv[MGM_IV_BYTES] = {
		0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
		0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f
	};
	const unsigned char secret[] = "test-secret";
	Input input;
	input.algo = AlgoId::KuznyechikMgm;
	input.bits = AES_BITS_256;
	input.iv = iv;
	input.iv_len = sizeof(iv);
	input.dtype = Dtype::String;

	std::string token = seal(input, (const unsigned char *)"hello P3C", 9,
		secret, sizeof(secret) - 1);
	Header header = parse_header(token);
	CHECK(header.algo_id == AlgoId::KuznyechikMgm);
	CHECK(header.bits == AES_BITS_256);
	CHECK(header.iv.size() == MGM_IV_BYTES);
	CHECK(header.tag.size() == MGM_TAG_BYTES);
	CHECK(header.body_len == 9);
	Opened opened = open(token, secret, sizeof(secret) - 1);
	CHECK(opened.plaintext == "hello P3C");
	CHECK(opened.dtype == Dtype::String);
	CHECK(seal(input, (const unsigned char *)"hello P3C", 9,
		secret, sizeof(secret) - 1) == token);

	Input empty = input;
	std::string empty_token = seal(empty, nullptr, 0, secret, sizeof(secret) - 1);
	CHECK(parse_header(empty_token).body_len == 0);
	CHECK(open(empty_token, secret, sizeof(secret) - 1).plaintext.empty());

	Input binary = input;
	binary.dtype = Dtype::Binary;
	binary.charset = "";
	std::string binary_token = seal(binary,
		(const unsigned char *)"\x00\x01\xff", 3, secret, sizeof(secret) - 1);
	Opened binary_opened = open(binary_token, secret, sizeof(secret) - 1);
	CHECK(binary_opened.plaintext == std::string("\x00\x01\xff", 3));
	CHECK(binary_opened.dtype == Dtype::Binary);

	CHECK(error_code_for([&] {
		open(token, (const unsigned char *)"wrong-secret", 12);
	}) == Error::Code::AUTH_FAILED);

	// Header IV, tag and body tampering.
	const std::size_t tag_offset = header.header_len;
	const std::size_t body_offset = header.header_len + header.tag.size();
	for(std::size_t offset : { (std::size_t)14, tag_offset, body_offset }) {
		std::string tampered = token;
		tampered[offset] ^= 1;
		CHECK(error_code_for([&] {
			open(tampered, secret, sizeof(secret) - 1);
		}) == Error::Code::AUTH_FAILED);
	}

	// MGM ICN is 127 bits: the high bit of the first IV byte must be zero.
	const std::size_t iv_offset =
		header.header_len - 1 - header.iv.size();
	std::string high_bit = token;
	high_bit[iv_offset] = static_cast<char>(
		static_cast<unsigned char>(high_bit[iv_offset]) | 0x80);
	CHECK(error_code_for([&] { parse_header(high_bit); })
		== Error::Code::BAD_IV);
	CHECK(error_code_for([&] {
		open(high_bit, secret, sizeof(secret) - 1);
	}) == Error::Code::BAD_IV);
	unsigned char iv_high[MGM_IV_BYTES] = { 0x80 };
	Input high_iv = input;
	high_iv.iv = iv_high;
	CHECK(error_code_for([&] {
		seal(high_iv, (const unsigned char *)"x", 1, secret,
			sizeof(secret) - 1);
	}) == Error::Code::BAD_IV);

	Input bad_bits = input;
	bad_bits.bits = AES_BITS_128;
	CHECK(error_code_for([&] {
		seal(bad_bits, (const unsigned char *)"x", 1, secret,
			sizeof(secret) - 1);
	}) == Error::Code::BAD_KEYBITS);
	Input bad_iv = input;
	bad_iv.iv_len = GCM_NONCE_BYTES;
	CHECK(error_code_for([&] {
		seal(bad_iv, (const unsigned char *)"x", 1, secret,
			sizeof(secret) - 1);
	}) == Error::Code::BAD_IV);

	CHECK(key_info(AlgoId::KuznyechikMgm, AES_BITS_256)
		== "P3C-GOST-KUZNYECHIK-MGM-256-v1");
}

static void test_streebog() {
	// RFC 6986 M1 and M2 vectors (byte order as emitted by EVP_MD).
	const std::string m1 =
		"012345678901234567890123456789012345678901234567890123456789012";
	CHECK(to_hex(digest(Digest_algorithm::Streebog256,
		(const unsigned char *)m1.data(), m1.size()))
		== "9d151eefd8590b89daa6ba6cb74af927"
		   "5dd051026bb149a452fd84e5e57b5500");
	CHECK(to_hex(digest(Digest_algorithm::Streebog512,
		(const unsigned char *)m1.data(), m1.size()))
		== "1b54d01a4af5b9d5cc3d86d68d28546"
		   "2b19abc2475222f35c085122be4ba1ffa"
		   "00ad30f8767b3a82384c6574f024c311"
		   "e2a481332b08ef7f41797891c1646f48");

	const std::string m2 = from_hex(
		"d1e520e2e5f2f0e82c20d1f2f0e8e1eee6e820e2edf3f6e82c20e2e5fef2"
		"fa20f120eceef0ff20f1f2f0e5ebe0ece820ede020f5f0e0e1f0fbff20ef"
		"ebfaeafb20c8e3eef0e5e2fb");
	CHECK(to_hex(digest(Digest_algorithm::Streebog256,
		(const unsigned char *)m2.data(), m2.size()))
		== "9dd2fe4e90409e5da87f53976d7405b0"
		   "c0cac628fc669a741d50063c557e8f50");
	CHECK(to_hex(digest(Digest_algorithm::Streebog512,
		(const unsigned char *)m2.data(), m2.size()))
		== "1e88e62226bfca6f9994f1f2d51569e0"
		   "daf8475a3b0fe61a5300eee46d961376"
		   "035fe83549ada2b8620fcd7c496ce5b3"
		   "3f0cb9dddc2b6460143b03dabac9fb28");

	// RFC 7836 Appendix B HMAC_GOSTR3411_2012_256/512 vectors.
	const std::string key = from_hex(
		"000102030405060708090a0b0c0d0e0f"
		"101112131415161718191a1b1c1d1e1f");
	const std::string data = from_hex(
		"0126bdb87800af214341456563780100");
	CHECK(to_hex(hmac(Digest_algorithm::Streebog256,
		(const unsigned char *)key.data(), key.size(),
		(const unsigned char *)data.data(), data.size()))
		== "a1aa5f7de402d7b3d323f2991c8d4534"
		   "013137010a83754fd0af6d7cd4922ed9");
	CHECK(to_hex(hmac(Digest_algorithm::Streebog512,
		(const unsigned char *)key.data(), key.size(),
		(const unsigned char *)data.data(), data.size()))
		== "a59bab22ecae19c65fbde6e5f4e9f5d8"
		   "549d31f037f9df9b905500e171923a77"
		   "3d5f1530f2ed7e964cb2eedc29e9ad2f"
		   "3afe93b2814f79f5000ffc0366c251e6");
}

int main() {
	test_unavailable();
	if(!load_test_provider()) {
		if(apus_test::failures())
			return 1;
		TEST_SKIP("gost provider (not built)");
	}
	CHECK(gost_available());
	test_rfc1323565_vector();
	test_p3c_mgm();
	test_streebog();
	TEST_DONE("gost kuznyechik-mgm, streebog");
}
