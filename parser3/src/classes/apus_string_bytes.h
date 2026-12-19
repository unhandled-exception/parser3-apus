/** @file
	Parser: общий хелпер сырых байтов строки для классов форка.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_APUS_STRING_BYTES_H
#define PA_APUS_STRING_BYTES_H

#include <string>

#include "pa_request.h"
#include "pa_string.h"

/// Сырые байты строки Parser3 в исходном charset, без транскодирования.
static inline std::string apus_string_bytes_as_is(const String &value,
		Request &r) {
	String::Body body = value.cstr_to_string_body_untaint(
		String::L_AS_IS, r.connection(false), &r.charsets);
	return std::string(body.cstr(), body.length());
}

#endif
