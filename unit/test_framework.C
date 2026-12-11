#include "test.h"

#include <cstddef>
#include <cstring>
#include <string>

static void throws_int() {
	throw 42;
}

int main() {
	char buffer[4];
	std::strcpy(buffer, "abc");

	CHECK(1 + 1 == 2);
	CHECK_EQ(42, 42);
	CHECK_EQ(std::string("abc"), "abc");
	CHECK_STREQ("abc", std::string("abc").c_str());
	CHECK_STREQ(buffer, "abc");
	CHECK_EQ(static_cast<size_t>(3), 3);
	EXPECT_THROW(throws_int(), int);
	TEST_DONE("test framework");
}
