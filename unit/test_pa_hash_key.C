#include <climits>

#include "pa_exception.h"
#include "pa_random.h"
#include "pa_siphash.h"

#include "test.h"

static int random_secure_calls=0;

void random_secure(void *buffer, size_t size) {
	++random_secure_calls;
	unsigned char *bytes=static_cast<unsigned char *>(buffer);
	for(size_t i=0; i<size; i++)
		bytes[i]=(unsigned char)(0x10+i);
}

// pa_hash_key.C links without pa_exception.C in the standalone unit build.
Exception::Exception(): ftype(0), fproblem_source(0), fcomment(0) {}

Exception::Exception(const char *atype, const String*, const char *acomment, ...):
	ftype(atype), fproblem_source(0), fcomment(acomment) {}

Exception::Exception(const Exception &src):
	ftype(src.ftype), fproblem_source(src.fproblem_source), fcomment(src.fcomment) {}

Exception& Exception::operator =(const Exception &src) {
	ftype=src.ftype;
	fproblem_source=src.fproblem_source;
	fcomment=src.fcomment;
	return *this;
}

static void test_key_is_rejected_before_init() {
	bool thrown=false;
	try {
		pa_hash_key();
	} catch(const Exception &) {
		thrown=true;
	}
	CHECK(thrown);
	CHECK_EQ(random_secure_calls, 0);
}

static void test_init_is_idempotent() {
	pa_hash_init();
	CHECK_EQ(random_secure_calls, 1);
	const uint64_t *key=pa_hash_key();
	CHECK(key != 0);
	pa_hash_init();
	CHECK_EQ(random_secure_calls, 1);
	CHECK(pa_hash_key() == key);
	CHECK(key[0] != key[1]);
}

int main() {
	test_key_is_rejected_before_init();
	test_init_is_idempotent();
	TEST_DONE("pa hash key");
}
