/** @file
	Minimal C++03 helpers for Apus unit tests.

	Usage:
		#include "test.h"
		int main() {
			CHECK(condition);
			CHECK_EQ(actual, expected);
			EXPECT_THROW(statement, exception_type);
			TEST_DONE("suite name");
		}
*/

#ifndef APUS_UNIT_TEST_H
#define APUS_UNIT_TEST_H

#include <cstddef>
#include <iostream>
#include <sstream>
#include <string>

namespace apus_test {

inline int &failures() {
	static int value = 0;
	return value;
}

inline void report_failure(const char *file, int line, const char *message) {
	std::cerr << file << ':' << line << ": FAIL: " << message << '\n';
	++failures();
}

inline void report_equality(const char *file, int line,
		const char *actual_text, const char *expected_text,
		const std::string &actual, const std::string &expected) {
	std::cerr << file << ':' << line << ": FAIL: " << actual_text
		<< " == " << expected_text
		<< " (got [" << actual << "], expected [" << expected << "])\n";
	++failures();
}

inline std::string to_text(const std::string &value) {
	return value;
}

inline std::string to_text(const char *value) {
	return value ? value : "(null)";
}

inline std::string to_text(char *value) {
	return value ? value : "(null)";
}

template<size_t N>
inline std::string to_text(const char (&value)[N]) {
	return std::string(value);
}

template<typename T>
inline std::string to_text(const T &value) {
	std::ostringstream stream;
	stream << value;
	return stream.str();
}

template<typename A, typename B>
inline void check_equality(const A &actual, const B &expected,
		const char *actual_text, const char *expected_text,
		const char *file, int line) {
	if(!(actual == expected))
		report_equality(file, line, actual_text, expected_text,
			to_text(actual), to_text(expected));
}

inline int summary(const char *name) {
	if(!failures()) {
		std::cout << name << ": OK\n";
		return 0;
	}
	std::cerr << name << ": " << failures() << " test(s) failed\n";
	return 1;
}

} // namespace apus_test

#define CHECK(condition) \
	do { \
		if(!(condition)) \
			::apus_test::report_failure(__FILE__, __LINE__, #condition); \
	} while(0)

#define CHECK_EQ(actual, expected) \
	::apus_test::check_equality((actual), (expected), #actual, #expected, \
		__FILE__, __LINE__)

#define EXPECT_THROW(statement, exception_type) \
	do { \
		bool apus_test_thrown = false; \
		try { \
			statement; \
		} catch(const exception_type &) { \
			apus_test_thrown = true; \
		} catch(...) { \
			::apus_test::report_failure(__FILE__, __LINE__, \
				#statement " threw a different exception"); \
			apus_test_thrown = true; \
		} \
		if(!apus_test_thrown) \
			::apus_test::report_failure(__FILE__, __LINE__, \
				#statement " did not throw " #exception_type); \
	} while(0)

#define TEST_DONE(name) return ::apus_test::summary(name)

#endif
