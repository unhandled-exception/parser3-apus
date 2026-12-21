/** @file
	Преобразование hex-строк для unit-тестов.
*/

#ifndef APUS_UNIT_TEST_HEX_H
#define APUS_UNIT_TEST_HEX_H

#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

namespace apus_test {

[[noreturn]] inline void fail_hex(const char *message) {
	std::fprintf(stderr, "test_hex: %s\n", message);
	std::abort();
}

inline unsigned hex_nibble(char c) {
	if(c >= '0' && c <= '9')
		return (unsigned)(c - '0');
	if(c >= 'a' && c <= 'f')
		return (unsigned)(c - 'a' + 10);
	if(c >= 'A' && c <= 'F')
		return (unsigned)(c - 'A' + 10);
	fail_hex("invalid hex digit");
}

inline std::string from_hex(const char *value) {
	std::size_t length = std::strlen(value);
	if(length % 2 != 0)
		fail_hex("hex string must have an even length");
	std::string result;
	for(std::size_t i = 0; i < length; i += 2)
		result.push_back((char)((hex_nibble(value[i]) << 4)
			| hex_nibble(value[i + 1])));
	return result;
}

inline std::string to_hex(const std::string &value) {
	std::string result;
	char hex[3];
	for(std::size_t i = 0; i < value.size(); i++) {
		std::snprintf(hex, sizeof(hex), "%02x",
			(unsigned)(unsigned char)value[i]);
		result += hex;
	}
	return result;
}

} // namespace apus_test

#endif
