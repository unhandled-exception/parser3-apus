/** Регрессия затирания временного digest на пути ошибки (SE-002).
 *
 * Перехватывает EVP_DigestFinal_ex, пишет маркер в буфер out и возвращает
 * ошибку или неверную длину. operator delete проверяет, что ни один байт
 * маркера не дожил до освобождения памяти. До фикса тест падает, после фикса
 * проходит.
 */
#include "pa_apus_crypto.h"

#include <openssl/evp.h>

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>

#include "test.h"

namespace {

constexpr unsigned char MARKER = 0xAB;
constexpr std::size_t DIGEST_BYTES = 32; // SHA-256

enum class Failure_mode : std::uint8_t {
	Return_error,
	Short_length
};

Failure_mode failure_mode = Failure_mode::Return_error;
unsigned char *last_md = nullptr;
bool marker_checked = false;
bool saw_marker = false;

void check_marker(void *p) noexcept {
	if(!last_md || p != static_cast<void *>(last_md))
		return;
	marker_checked = true;
	for(std::size_t i = 0; i < DIGEST_BYTES; i++) {
		if(last_md[i] == MARKER) {
			saw_marker = true;
			return;
		}
	}
}

void free_checked(void *p) noexcept {
	check_marker(p);
	std::free(p);
}

} // namespace

void *operator new(std::size_t n) {
	void *p = std::malloc(n ? n : 1);
	if(!p)
		std::abort();
	return p;
}

void *operator new[](std::size_t n) { return ::operator new(n); }

void operator delete(void *p) noexcept { free_checked(p); }

void operator delete(void *p, std::size_t) noexcept { free_checked(p); }

void operator delete[](void *p) noexcept { free_checked(p); }

void operator delete[](void *p, std::size_t) noexcept { free_checked(p); }

extern "C" int EVP_DigestFinal_ex(EVP_MD_CTX *, unsigned char *md,
		unsigned int *s) {
	if(md) {
		last_md = md;
		std::memset(md, MARKER, DIGEST_BYTES);
	}
	if(s)
		*s = failure_mode == Failure_mode::Short_length
			? DIGEST_BYTES - 1 : DIGEST_BYTES;
	return failure_mode == Failure_mode::Return_error ? 0 : 1;
}

namespace {

void check_error_path(Failure_mode mode) {
	failure_mode = mode;
	last_md = nullptr;
	marker_checked = false;
	saw_marker = false;

	unsigned char key[65];
	std::memset(key, 0x11, sizeof(key));
	const unsigned char data[] = "abc";
	bool threw = false;
	try {
		pa_apus_crypto::hmac(pa_apus_crypto::Digest_algorithm::Sha256,
			key, sizeof(key), data, sizeof(data) - 1);
	} catch(const pa_apus_crypto::Error &) {
		threw = true;
	}
	CHECK(threw);
	CHECK(last_md != nullptr);
	CHECK(marker_checked);
	CHECK(!saw_marker);
}

} // namespace

int main() {
	check_error_path(Failure_mode::Return_error);
	check_error_path(Failure_mode::Short_length);
	TEST_DONE("digest wipe");
}
