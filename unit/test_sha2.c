#include "pa_sha2.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures = 0;

static void check_hex(const char *got, const char *want, const char *name) {
	if(strcmp(got, want) != 0) {
		fprintf(stderr, "FAIL: %s: got %s, want %s\n", name, got, want);
		failures++;
	}
}

static void sha256(const unsigned char *data, size_t len, char out[SHA256_DIGEST_STRING_LENGTH]) {
	pa_SHA256_Data(data, len, out);
}

static void sha384(const unsigned char *data, size_t len, char out[SHA384_DIGEST_STRING_LENGTH]) {
	pa_SHA384_Data(data, len, out);
}

static void sha512(const unsigned char *data, size_t len, char out[SHA512_DIGEST_STRING_LENGTH]) {
	pa_SHA512_Data(data, len, out);
}

struct Boundary {
	size_t length;
	const char *sha256;
	const char *sha384;
	const char *sha512;
};

static const struct Boundary boundaries[] = {
	{ 55,
	  "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318",
	  "5d91ac7e74e62b5c728904b40f10784d66b7af9cb6302123e48c92f0432ceb8d2a92c02de77dcb29ed75c4b42bde46f4",
	  "b0220c772cbf6c1822e2cb38a437d0e1d58772417a4bbb21c961364f8b6143e05aa6316dca8d1d7b19e16448419076395f6086cb55101fbd6d5497b148e1745f" },
	{ 56,
	  "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a",
	  "8a8d9649ea04e993a6ca7135af7e3392cc5fca84f8531cac7aa3feed4eb98f55dcbe0f3284b61c6f35f98b02cc644b4c",
	  "962b64aae357d2a4fee3ded8b539bdc9d325081822b0bfc55583133aab44f18bafe11d72a7ae16c79ce2ba620ae2242d5144809161945f1367f41b3972e26e04" },
	{ 63,
	  "7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34",
	  "7e7f097e95b52bb8f53383450ecaf9868187c130981730c03b6d573adfc0b991e365244e5b4bfa082bfb43c517d37120",
	  "c1b0f5c6d3b03dfe4a2602e67242f54e344090b66e01100a469b129f583f016c7e27dddeaa438393dcc7ec54b0b57c9ba7af007f9b56db5f6fb677d972a31362" },
	{ 64,
	  "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb",
	  "2e404b9339da795776e510d96930b3be2904c500395b8cb7413334b82d4dec413b4b8113045a05bbbcff846f027423f6",
	  "01d35c10c6c38c2dcf48f7eebb3235fb5ad74a65ec4cd016e2354c637a8fb49b695ef3c1d6f7ae4cd74d78cc9c9bcac9d4f23a73019998a7f73038a5c9b2dbde" },
	{ 65,
	  "635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0",
	  "a2b797de45aa1d20594e2ea0cb1801d6dd7ffa3a58281c37dde04029f1c98157bb6eb005e90dd76b79a1d6ddd52dd58d",
	  "b83086cd8494e55708ad7ecd82dfb4bca1bda61ecbb7caf0c68967902e709345e5d8305eb7ac0d588afc6cbb75161aa9c8c7e0ea986bd833dafe5e1ccd37345a" },
	{ 127,
	  "c57e9278af78fa3cab38667bef4ce29d783787a2f731d4e12200270f0c32320a",
	  "9bd06b1763c2cf7aef40e795dc65bc96d59c41b537f3ad72ebdefd485476b5717c1aeb37c327fe9c1831b12b9efd08ae",
	  "828613968b501dc00a97e08c73b118aa8876c26b8aac93df128502ab360f91bab50a51e088769a5c1eff4782ace147dce3642554199876374291f5d921629502" },
	{ 128,
	  "6836cf13bac400e9105071cd6af47084dfacad4e5e302c94bfed24e013afb73e",
	  "edb12730a366098b3b2beac75a3bef1b0969b15c48e2163c23d96994f8d1bef760c7e27f3c464d3829f56c0d53808b0b",
	  "b73d1929aa615934e61a871596b3f3b33359f42b8175602e89f7e06e5f658a243667807ed300314b95cacdd579f3e33abdfbe351909519a846d465c59582f321" },
	{ 129,
	  "c12cb024a2e5551cca0e08fce8f1c5e314555cc3fef6329ee994a3db752166ae",
	  "39b6f5a7b0e781dbc419f72e49b30eaac10f2c98c4403bc610da31067fd1b48f324138c8615d2b496d08d73d5e865326",
	  "4f681e0bd53cda4b5a2041cc8a06f2eabde44fb16c951fbd5b87702f07aeab611565b19c47fde30587177ebb852e3971bbd8d3fd30da18d71037dfbd98420429" }
};

static void test_known_vectors(void) {
	char digest[SHA512_DIGEST_STRING_LENGTH];

	sha256((const unsigned char *)"", 0, digest);
	check_hex(digest, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "sha256 empty");
	sha256((const unsigned char *)"abc", 3, digest);
	check_hex(digest, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "sha256 abc");
	sha256((const unsigned char *)"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", 56, digest);
	check_hex(digest, "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", "sha256 nist56");

	sha384((const unsigned char *)"", 0, digest);
	check_hex(digest, "38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da274edebfe76f65fbd51ad2f14898b95b", "sha384 empty");
	sha384((const unsigned char *)"abc", 3, digest);
	check_hex(digest, "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7", "sha384 abc");

	sha512((const unsigned char *)"", 0, digest);
	check_hex(digest, "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e", "sha512 empty");
	sha512((const unsigned char *)"abc", 3, digest);
	check_hex(digest, "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f", "sha512 abc");
}

static void test_boundaries(void) {
	unsigned char data[129];
	char digest[SHA512_DIGEST_STRING_LENGTH];
	size_t i;

	memset(data, 'a', sizeof(data));
	for(i = 0; i < sizeof(boundaries) / sizeof(boundaries[0]); i++) {
		char name[32];
		const struct Boundary *boundary = &boundaries[i];

		snprintf(name, sizeof(name), "sha256 boundary %u", (unsigned)boundary->length);
		sha256(data, boundary->length, digest);
		check_hex(digest, boundary->sha256, name);

		snprintf(name, sizeof(name), "sha384 boundary %u", (unsigned)boundary->length);
		sha384(data, boundary->length, digest);
		check_hex(digest, boundary->sha384, name);

		snprintf(name, sizeof(name), "sha512 boundary %u", (unsigned)boundary->length);
		sha512(data, boundary->length, digest);
		check_hex(digest, boundary->sha512, name);
	}
}

static void test_incremental(void) {
	static const char *message =
		"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
	SHA256_CTX context;
	char digest[SHA256_DIGEST_STRING_LENGTH];
	size_t length = strlen(message);
	size_t offset;

	pa_SHA256_Init(&context);
	for(offset = 0; offset < length; ) {
		size_t chunk = (offset % 5) + 1;
		if(chunk > length - offset)
			chunk = length - offset;
		pa_SHA256_Update(&context, (const uint8_t *)message + offset, chunk);
		offset += chunk;
	}
	pa_SHA256_End(&context, digest);
	check_hex(digest, "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", "sha256 incremental");
}

static void test_unaligned(void) {
	char buffer[8] = "Xabc";
	char digest[SHA256_DIGEST_STRING_LENGTH];

	sha256((const unsigned char *)buffer + 1, 3, digest);
	check_hex(digest, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "sha256 unaligned");
}

static void test_long_input(void) {
	const size_t length = 1000000;
	unsigned char *data = (unsigned char *)malloc(length);
	char digest[SHA512_DIGEST_STRING_LENGTH];

	if(!data) {
		fprintf(stderr, "FAIL: cannot allocate 1M buffer\n");
		failures++;
		return;
	}
	memset(data, 'a', length);
	sha256(data, length, digest);
	check_hex(digest, "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0", "sha256 1M a");
	sha384(data, length, digest);
	check_hex(digest, "9d0e1809716474cb086e834e310a4a1ced149e9c00f248527972cec5704c2a5b07b8b3dc38ecc4ebae97ddd87f3d8985", "sha384 1M a");
	sha512(data, length, digest);
	check_hex(digest, "e718483d0ce769644e2e42c7bc15b4638e1f98b13b2044285632a803afa973ebde0ff244877ea60a4cb0432ce577c31beb009c5c2c49aa2e4eadb217ad8cc09b", "sha512 1M a");
	free(data);
}

int main(void) {
	test_known_vectors();
	test_boundaries();
	test_incremental();
	test_unaligned();
	test_long_input();

	if(failures) {
		fprintf(stderr, "%d SHA-2 test(s) failed\n", failures);
		return 1;
	}
	printf("sha2: OK\n");
	return 0;
}
