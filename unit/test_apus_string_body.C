#include <climits>

#include "pa_string.h"

#include "test.h"

static const unsigned char cord_sentinel[]="x";

extern "C" CORD CORD_cat_char(CORD, char) { return cord_sentinel; }
extern "C" CORD CORD_cat_optimized(CORD, CORD) { return cord_sentinel; }
extern "C" CORD CORD_cat_char_star_optimized(CORD, const char*, size_t) { return cord_sentinel; }

static void test_initial_state() {
	String::Body body;
	CHECK_EQ(body.cached_utf8_length(), UTF8_LENGTH_UNKNOWN);

	body.cache_utf8_length(0);
	CHECK_EQ(body.cached_utf8_length(), 0u);
}

static void test_mutators_invalidate_cache() {
	String::Body body;

	body.cache_utf8_length(1);
	body.clear();
	CHECK_EQ(body.cached_utf8_length(), UTF8_LENGTH_UNKNOWN);

	body.cache_utf8_length(1);
	body.append('x');
	CHECK_EQ(body.cached_utf8_length(), UTF8_LENGTH_UNKNOWN);

	body.cache_utf8_length(2);
	body.append_know_length("yz", 2);
	CHECK_EQ(body.cached_utf8_length(), UTF8_LENGTH_UNKNOWN);

	body.cache_utf8_length(3);
	body << String::Body("q");
	CHECK_EQ(body.cached_utf8_length(), UTF8_LENGTH_UNKNOWN);
}

static void test_empty_append_keeps_cache() {
	String::Body body;
	body.cache_utf8_length(2);
	body.append_know_length("", 0);
	CHECK_EQ(body.cached_utf8_length(), 2u);
}

static void test_copy_keeps_cache() {
	String::Body body;
	body.cache_utf8_length(3);
	String::Body copy(body);
	CHECK_EQ(copy.cached_utf8_length(), 3u);
}

static void test_64bit_layout() {
	if(sizeof(void *) == 8)
		CHECK_EQ(sizeof(String::Body), sizeof(void *) * 4);
}

int main() {
	test_64bit_layout();
	test_initial_state();
	test_mutators_invalidate_cache();
	test_empty_append_keeps_cache();
	test_copy_keeps_cache();
	TEST_DONE("apus string body cache");
}
