#include "pa_version.h"

#include <string.h>

#include "test.h"

int main() {
	CHECK(strstr(PARSER_VERSION_WITH_FEATURES, " openssl") != 0);
	TEST_DONE("version features");
}
