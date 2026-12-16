#include "pa_apus_crypto.h"

#include <stddef.h>
#include <string>

#include "test.h"

using namespace pa_apus_crypto;

namespace {

bool zeroed(const char *data, size_t size) {
	for(size_t i = 0; i < size; i++)
		if(data[i] != 0)
			return false;
	return true;
}

} // namespace

int main() {
	{
		std::string value("secret-value");
		const size_t size = value.size();
		const char *data = value.data();
		wipe(value);
		CHECK(value.empty());
		CHECK(zeroed(data, size));
	}
	{
		std::string value("secret-value");
		const size_t size = value.size();
		const char *data = value.data();
		{
			ScopedWipe guard(value);
		}
		CHECK(value.empty());
		CHECK(zeroed(data, size));
	}
	{
		std::string value("secret-value");
		const size_t size = value.size();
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
		const size_t size = value.size();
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
		const size_t size = value.size();
		const char *data = value.data();
		wipe(value);
		CHECK(value.empty());
		CHECK(zeroed(data, size));
	}
	{
		std::string value(64, 's'); // heap buffer, not SSO
		const size_t size = value.size();
		const char *data = value.data();
		{
			ScopedWipe guard(value);
		}
		CHECK(value.empty());
		CHECK(zeroed(data, size));
	}
	{
		unsigned char bytes[8] = { 1, 2, 3, 4, 5, 6, 7, 8 };
		wipe_bytes(bytes, sizeof(bytes));
		CHECK(zeroed((const char *)bytes, sizeof(bytes)));
	}
	{
		unsigned char bytes[8] = { 1, 2, 3, 4, 5, 6, 7, 8 };
		{
			ScopedWipeBytes guard(bytes, sizeof(bytes));
		}
		CHECK(zeroed((const char *)bytes, sizeof(bytes)));
	}
	{
		unsigned char bytes[8] = { 1, 2, 3, 4, 5, 6, 7, 8 };
		bool caught = false;
		try {
			ScopedWipeBytes guard(bytes, sizeof(bytes));
			throw 1;
		} catch(int) {
			caught = true;
		}
		CHECK(caught);
		CHECK(zeroed((const char *)bytes, sizeof(bytes)));
	}

	TEST_DONE("wipe");
}
