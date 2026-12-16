#include "pa_apus_crypto.h"

#include <array>
#include <cstddef>
#include <string>

#include "test.h"

using namespace pa_apus_crypto;

namespace {

bool zeroed(const void *data, std::size_t size) {
	const auto *bytes = static_cast<const unsigned char *>(data);
	for(std::size_t i = 0; i < size; i++)
		if(bytes[i] != 0)
			return false;
	return true;
}

} // namespace

int main() {
	{
		std::string value("secret-value");
		const std::size_t size = value.size();
		const char *data = value.data();
		wipe(value);
		CHECK(value.empty());
		CHECK(zeroed(data, size));
	}
	{
		std::string value("secret-value");
		const std::size_t size = value.size();
		const char *data = value.data();
		{
			ScopedWipe guard(value);
		}
		CHECK(value.empty());
		CHECK(zeroed(data, size));
	}
	{
		std::string value("secret-value");
		const std::size_t size = value.size();
		const char *data = value.data();
		{
			ScopedWipe guard(value);
			guard.dismiss();
		}
		CHECK(value == "secret-value");
		CHECK(!zeroed(data, size));
	}
	{
		std::string value("secret-value");
		const std::size_t size = value.size();
		const char *data = value.data();
		bool caught = false;
		try {
			ScopedWipe guard(value);
			throw 1;
		} catch(int) {
			caught = true;
		}
		CHECK(caught);
		CHECK(zeroed(data, size));
	}
	{
		std::string value(64, 's'); // heap buffer, not SSO
		const std::size_t size = value.size();
		const char *data = value.data();
		wipe(value);
		CHECK(value.empty());
		CHECK(zeroed(data, size));
	}
	{
		std::string value(64, 's'); // heap buffer, not SSO
		const std::size_t size = value.size();
		const char *data = value.data();
		{
			ScopedWipe guard(value);
		}
		CHECK(value.empty());
		CHECK(zeroed(data, size));
	}
	{
		std::array<unsigned char, 8> bytes = { 1, 2, 3, 4, 5, 6, 7, 8 };
		wipe_bytes(bytes.data(), bytes.size());
		CHECK(zeroed(bytes.data(), bytes.size()));
	}
	{
		std::array<unsigned char, 8> bytes = { 1, 2, 3, 4, 5, 6, 7, 8 };
		{
			ScopedWipeBytes guard(bytes.data(), bytes.size());
		}
		CHECK(zeroed(bytes.data(), bytes.size()));
	}
	{
		std::array<unsigned char, 8> bytes = { 1, 2, 3, 4, 5, 6, 7, 8 };
		bool caught = false;
		try {
			ScopedWipeBytes guard(bytes.data(), bytes.size());
			throw 1;
		} catch(int) {
			caught = true;
		}
		CHECK(caught);
		CHECK(zeroed(bytes.data(), bytes.size()));
	}

	TEST_DONE("wipe");
}
