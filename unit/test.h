/** @file
	Minimal C++17 helpers for Apus unit tests.

	Usage:
		#include "test.h"
		int main() {
			CHECK(condition);
			CHECK_EQ(actual, expected);
			CHECK_STREQ(c_string, "expected"); // for C strings, not CHECK_EQ
			EXPECT_THROW(statement, exception_type);
			TEST_DONE("suite name");
		}

	A test that is not applicable on this platform prints TEST_SKIP and exits
	with status 77; the Makefile treats 77 as a skip.
*/

#ifndef APUS_UNIT_TEST_H
#define APUS_UNIT_TEST_H

#include <cstddef>
#include <cstring>
#include <iostream>
#include <sstream>
#include <string>
#include <type_traits>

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
	return to_text(static_cast<const char *>(value));
}

template<std::size_t N>
inline std::string to_text(const char (&value)[N]) {
	return std::string(value);
}

template<typename T>
inline std::string to_text(const T &value) {
	std::ostringstream stream;
	if constexpr(std::is_enum_v<T>) {
		using Underlying = std::underlying_type_t<T>;
		if constexpr(std::is_signed_v<Underlying>)
			stream << static_cast<long long>(value);
		else
			stream << static_cast<unsigned long long>(value);
	} else {
		stream << value;
	}
	return stream.str();
}

inline bool text_equal(const char *actual, const char *expected) {
	if(!actual || !expected)
		return actual == expected;
	return std::strcmp(actual, expected) == 0;
}

inline void check_strings(const char *actual, const char *expected,
		const char *actual_text, const char *expected_text,
		const char *file, int line) {
	if(!text_equal(actual, expected))
		report_equality(file, line, actual_text, expected_text,
			to_text(actual), to_text(expected));
}

#if defined(__GNUC__) || defined(__clang__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wsign-compare"
#elif defined(_MSC_VER)
#pragma warning(push)
#pragma warning(disable: 4018)
#endif

template<typename A, typename B>
inline void check_equality(const A &actual, const B &expected,
		const char *actual_text, const char *expected_text,
		const char *file, int line) {
	if(!(actual == expected))
		report_equality(file, line, actual_text, expected_text,
			to_text(actual), to_text(expected));
}

#if defined(__GNUC__) || defined(__clang__)
#pragma GCC diagnostic pop
#elif defined(_MSC_VER)
#pragma warning(pop)
#endif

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

#define CHECK_STREQ(actual, expected) \
	::apus_test::check_strings((actual), (expected), #actual, #expected, \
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

#define TEST_SKIP(name) \
	do { \
		std::cout << (name) << ": SKIP\n"; \
		return 77; \
	} while(0)

#endif
