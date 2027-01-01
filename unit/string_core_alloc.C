#include <cstddef>
#include <cstdlib>
#include <new>

#ifdef NDEBUG
#error "apus string core allocator requires assertions enabled"
#endif

// На Linux/MinGW upstream pa_memory.h запрещает обычные new/delete, а стенд
// использует STL (std::string, std::vector, std::thread). Заменяем глобальный
// allocator стандартными malloc/free, не трогая pa_memory.h и его ловушку:
// в стенде память Parser3 по-прежнему идёт через GC-макросы с PA_DEBUG_DISABLE_GC.
void* operator new(std::size_t size) {
	if(void* result=std::malloc(size ? size : 1))
		return result;
	throw std::bad_alloc();
}

void* operator new[](std::size_t size) {
	return ::operator new(size);
}

void operator delete(void* ptr) noexcept {
	std::free(ptr);
}

void operator delete[](void* ptr) noexcept {
	std::free(ptr);
}

void operator delete(void* ptr, std::size_t) noexcept {
	std::free(ptr);
}

void operator delete[](void* ptr, std::size_t) noexcept {
	std::free(ptr);
}
