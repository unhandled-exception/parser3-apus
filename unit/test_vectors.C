#include "pa_apus_crypto.h"
#include "vectors.h"

#include <stdio.h>
#include <string.h>
#include <string>

using namespace pa_apus_crypto;

static int failures = 0;

static std::string from_hex(const char *value) {
	std::string result;
	for(size_t i = 0; value[i] && value[i + 1]; i += 2) {
		unsigned byte = 0;
		sscanf(value + i, "%2x", &byte);
		result.push_back((char)byte);
	}
	return result;
}

static int dtype_id(const char *name) {
	if(strcmp(name, "text") == 0)
		return DTYPE_TEXT;
	if(strcmp(name, "binary") == 0)
		return DTYPE_BINARY;
	return DTYPE_STRING;
}

int main() {
	size_t positives = 0, negatives = 0, skipped = 0;
	for(size_t i = 0; i < UNIT_FIXTURE_COUNT; i++) {
		const UnitFixture &fixture = UNIT_FIXTURES[i];
		if(!fixture.envelope_hex[0]) {
			if(strcmp(fixture.name, "neg-invalid-base64") != 0) {
				fprintf(stderr, "FAIL: unexpected empty envelope: %s\n", fixture.name);
				failures++;
			}
			skipped++;
			continue;
		}
		std::string envelope = from_hex(fixture.envelope_hex);
		std::string secret = fixture.secret;
		if(fixture.error) {
			negatives++;
			bool threw = false;
			try {
				open(envelope, (const unsigned char *)secret.data(), secret.size());
			} catch(const Error &) {
				threw = true;
			}
			if(!threw) {
				fprintf(stderr, "FAIL: negative accepted: %s\n", fixture.name);
				failures++;
			}
			continue;
		}

		positives++;
		int expected_dtype = dtype_id(fixture.dtype);
		try {
			Opened opened = open(envelope, (const unsigned char *)secret.data(), secret.size());
			std::string expected = from_hex(fixture.payload_hex);
			if(opened.plaintext != expected) {
				fprintf(stderr, "FAIL: plaintext mismatch: %s\n", fixture.name);
				failures++;
			}
			if(opened.dtype != expected_dtype) {
				fprintf(stderr, "FAIL: dtype mismatch: %s\n", fixture.name);
				failures++;
			}
			const char *expected_charset = strcmp(fixture.charset, "UTF-8") == 0 ? "" : fixture.charset;
			if(opened.charset != expected_charset) {
				fprintf(stderr, "FAIL: charset mismatch: %s (%s)\n",
					fixture.name, opened.charset.c_str());
				failures++;
			}
		} catch(const Error &error) {
			fprintf(stderr, "FAIL: positive threw: %s (%s)\n", fixture.name, error.message.c_str());
			failures++;
		}
	}
	if(positives != 9 || negatives != 13 || skipped != 1) {
		fprintf(stderr, "FAIL: unexpected fixture counts: %zu positives, %zu negatives, %zu skipped\n",
			positives, negatives, skipped);
		failures++;
	}
	if(failures) {
		fprintf(stderr, "%d vector test(s) failed\n", failures);
		return 1;
	}
	printf("apus/crypto vector tests: OK (%zu positives, %zu negatives, %zu skipped)\n",
		positives, negatives, skipped);
	return 0;
}
