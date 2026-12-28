#include "pa_apus_utf8.h"

#include "test.h"

using namespace pa_apus_utf8;

static void test_valid_step() {
	const unsigned char ascii[]={ 'a', 0 };
	CHECK_EQ(valid_step(ascii, ascii+1), 1u);
	CHECK_EQ(valid_step(ascii+1, ascii+2), 0u);

	const unsigned char two[]={ 0xD0, 0x9F };
	CHECK_EQ(valid_step(two, two+2), 2u);
	const unsigned char overlong[]={ 0xC0, 0x80 };
	CHECK_EQ(valid_step(overlong, overlong+2), 0u);
	const unsigned char singleton[]={ 0x80 };
	CHECK_EQ(valid_step(singleton, singleton+1), 0u);

	const unsigned char three[]={ 0xE2, 0x80, 0xA8 };
	CHECK_EQ(valid_step(three, three+3), 3u);
	const unsigned char three_overlong[]={ 0xE0, 0x80, 0x80 };
	CHECK_EQ(valid_step(three_overlong, three_overlong+3), 0u);
	const unsigned char surrogate[]={ 0xED, 0xA0, 0x80 };
	CHECK_EQ(valid_step(surrogate, surrogate+3), 0u);
	const unsigned char three_truncated[]={ 0xE2, 0x80 };
	CHECK_EQ(valid_step(three_truncated, three_truncated+2), 0u);

	const unsigned char four[]={ 0xF0, 0x9F, 0x98, 0x80 };
	CHECK_EQ(valid_step(four, four+4), 4u);
	const unsigned char four_overlong[]={ 0xF0, 0x80, 0x80, 0x80 };
	CHECK_EQ(valid_step(four_overlong, four_overlong+4), 0u);
	const unsigned char max_unicode[]={ 0xF4, 0x8F, 0xBF, 0xBF };
	CHECK_EQ(valid_step(max_unicode, max_unicode+4), 4u);
	const unsigned char above_unicode[]={ 0xF4, 0x90, 0x80, 0x80 };
	CHECK_EQ(valid_step(above_unicode, above_unicode+4), 0u);
	const unsigned char five_byte[]={ 0xF8, 0x80, 0x80, 0x80, 0x80 };
	CHECK_EQ(valid_step(five_byte, five_byte+5), 0u);
}

static void test_decode_bytes() {
	const unsigned char two[]={ 0xD0, 0x9F };
	const unsigned char* p=two;
	CHECK_EQ(decode_bytes(p, 1), 0x041Fu);
	CHECK_EQ(p-two, static_cast<ptrdiff_t>(2));

	const unsigned char three[]={ 0xE2, 0x80, 0xA8 };
	p=three;
	CHECK_EQ(decode_bytes(p, 2), 0x2028u);
	CHECK_EQ(p-three, static_cast<ptrdiff_t>(3));

	const unsigned char four[]={ 0xF0, 0x9F, 0x98, 0x80 };
	p=four;
	CHECK_EQ(decode_bytes(p, 3), 0x1F600u);
	CHECK_EQ(p-four, static_cast<ptrdiff_t>(4));
}

static void test_ascii_run() {
	char buffer[32];
	memset(buffer, 'a', sizeof(buffer));

	for(size_t length=0; length<=20; length++) {
		const unsigned char* data=(const unsigned char*)buffer;
		CHECK_EQ(ascii_run_length(data, data+length, length), length);
		CHECK_EQ(ascii_run_length(data, data+length, length/2), length/2);
	}

	buffer[7]='\0';
	const unsigned char* data=(const unsigned char*)buffer;
	CHECK_EQ(ascii_run_length(data, data+20, 20), 7u);

	memset(buffer, 'b', sizeof(buffer));
	buffer[8]=(char)0xD0;
	CHECK_EQ(ascii_run_length(data, data+20, 20), 8u);
	buffer[8]='\0';
	CHECK_EQ(ascii_run_length(data, data+20, 20), 8u);
}

static void test_zero_byte() {
	CHECK(has_zero_byte(0x0102030405060700ULL));
	CHECK(!has_zero_byte(0x0102030405060708ULL));
	CHECK(has_zero_byte(0x0102030400000708ULL));
}

static void test_escape_predicates() {
	const char *safe="aZ09*@-_+./";
	for(const char* p=safe; *p; p++)
		CHECK(!need_escape(static_cast<unsigned char>(*p)));

	const unsigned char unsafe[]={ ' ', '!', '?', ':', '~', 0, 0x80 };
	for(size_t i=0; i<sizeof(unsafe); i++)
		CHECK(need_escape(unsafe[i]));

	const char *escaped="\n\"\\/\t\r\b\f";
	for(const char* p=escaped; *p; p++)
		CHECK(need_json_escape(static_cast<unsigned char>(*p)));

	CHECK(!need_json_escape('a'));
	CHECK(!need_json_escape(' '));
	CHECK(!need_json_escape(1));
	CHECK(!need_json_escape(0x7F));
}

int main() {
	test_valid_step();
	test_decode_bytes();
	test_ascii_run();
	test_zero_byte();
	test_escape_predicates();
	TEST_DONE("apus utf8 helpers");
}
