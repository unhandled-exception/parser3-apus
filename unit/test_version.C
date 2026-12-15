#include "pa_version.h"

#include <string.h>

#include "test.h"

int main() {
#ifdef WITH_OPENSSL
	CHECK(strstr(PARSER_VERSION_WITH_FEATURES, " openssl") != 0);
#else
	CHECK(strstr(PARSER_VERSION_WITH_FEATURES, " openssl") == 0);
#endif
	TEST_DONE("version features");
}
