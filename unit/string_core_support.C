#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#ifdef NDEBUG
#error "apus string core support requires assertions enabled"
#endif

#include "pa_charset.h"
#include "pa_request_charsets.h"
#include "pa_string.h"

/// Минимальная обвязка автономной цели строкового ядра.
void *pa_fail_alloc(const char* what, size_t size) {
	(void)what;
	(void)size;
	std::abort();
}

/// Таблица из pa_globals.C: её использует unescape_chars() из pa_common.C.
short hex_value[0x100] = {
	  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,
	  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,
	  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,
	  0,  1,  2,  3,  4,  5,  6,  7,  8,  9,  0,  0,  0,  0,  0,  0,
	  0, 10, 11, 12, 13, 14, 15,  0,  0,  0,  0,  0,  0,  0,  0,  0,
	  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,
	  0, 10, 11, 12, 13, 14, 15,  0,  0,  0,  0,  0,  0,  0,  0,  0,
};

const String* pa_gc_reference(const String* value) {
	return value;
}

const char* pa_gc_reference(const char* value) {
	return value;
}

static FILE* open_charset_file(const char* requested) {
	if(FILE* file=std::fopen(requested, "rb"))
		return file;
	std::string path(requested);
	// Запуск из корня репозитория или другого каталога: ищем компонент
	// parser3/ и пробуем путь от текущего каталога.
	size_t pos=path.find("parser3/");
	if(pos!=std::string::npos && pos>0) {
		if(FILE* file=std::fopen(path.c_str()+pos, "rb"))
			return file;
	}
	return 0;
}

/// Читает определение charset-а через stdio вместо pa_file.C.
char* file_read_text(Request_charsets&, const String& file_spec, bool fail_on_read_problem) {
	FILE* file=open_charset_file(file_spec.cstr());
	if(!file) {
		if(fail_on_read_problem)
			throw Exception(PARSER_RUNTIME, &file_spec, "cannot read charset file");
		return 0;
	}
	if(std::fseek(file, 0, SEEK_END)!=0) {
		std::fclose(file);
		if(fail_on_read_problem)
			throw Exception(PARSER_RUNTIME, &file_spec, "cannot seek charset file");
		return 0;
	}
	long size=std::ftell(file);
	if(size<0 || std::fseek(file, 0, SEEK_SET)!=0) {
		std::fclose(file);
		if(fail_on_read_problem)
			throw Exception(PARSER_RUNTIME, &file_spec, "cannot determine charset file size");
		return 0;
	}
	char* result=static_cast<char*>(std::malloc(static_cast<size_t>(size)+1));
	if(!result) {
		std::fclose(file);
		if(fail_on_read_problem)
			throw Exception(PARSER_RUNTIME, &file_spec, "cannot allocate charset file buffer");
		return 0;
	}
	size_t read=std::fread(result, 1, static_cast<size_t>(size), file);
	std::fclose(file);
	if(read!=static_cast<size_t>(size)) {
		std::free(result);
		if(fail_on_read_problem)
			throw Exception(PARSER_RUNTIME, &file_spec, "cannot read charset file");
		return 0;
	}
	result[read]=0;
	return result;
}
