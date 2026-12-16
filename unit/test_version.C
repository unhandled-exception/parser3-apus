#include "pa_version.h"

#include <cstring>

#include "test.h"

int main() {
	CHECK(std::strstr(PARSER_VERSION_WITH_FEATURES, " openssl") != 0);
	TEST_DONE("version features");
}
