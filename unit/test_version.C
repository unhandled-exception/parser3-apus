#include "pa_version.h"

#include <cstring>

#include <openssl/opensslv.h>

#include "test.h"

int main() {
	CHECK(std::strstr(PARSER_VERSION_WITH_FEATURES, " openssl/") != 0);
	CHECK(std::strstr(PARSER_VERSION_WITH_FEATURES, " gost-engine/") != 0);
	CHECK(std::strstr(PARSER_VERSION_WITH_FEATURES,
		" openssl/" PA_APUS_STR(APUS_OPENSSL_VERSION)) != 0);
	CHECK(std::strstr(PARSER_VERSION_WITH_FEATURES,
		" gost-engine/" PA_APUS_STR(APUS_GOST_ENGINE_VERSION)) != 0);
#ifdef APUS_LTO
	CHECK(std::strstr(PARSER_VERSION_WITH_FEATURES, " lto ") != 0);
	CHECK(std::strstr(PARSER_VERSION_WITH_FEATURES, " lto openssl/") != 0);
#else
	CHECK(std::strstr(PARSER_VERSION_WITH_FEATURES, " lto") == 0);
#endif
	CHECK(std::strcmp(OPENSSL_VERSION_STR,
		PA_APUS_STR(APUS_OPENSSL_VERSION)) == 0);
	TEST_DONE("version features");
}
