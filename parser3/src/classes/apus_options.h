/** @file
	Parser: общий хелпер обработки значений опций для классов форка.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_APUS_OPTIONS_H
#define PA_APUS_OPTIONS_H

#include "pa_exception.h"
#include "pa_request.h"

/// Выполняет значение опции как код и не даёт ^break/^continue/^return
/// прервать обработку опций: пропуск сбрасывается, ошибка начинается с имени
/// класса. SKIP_INTERRUPTED передаётся штатному обработчику таймаута.
static inline Value& apus_option_value(Request &r, Value &value,
		const char *class_name) {
	Value &result = r.process(value);
	const Request::Skip skip = r.get_skip();
	if(skip == Request::SKIP_INTERRUPTED)
		r.throw_interrupted();
	if(skip != Request::SKIP_NOTHING) {
		r.set_skip(Request::SKIP_NOTHING);
		static const char *const skip_names[] = {
			"", "continue", "break", "return"
		};
		throw Exception(PARSER_RUNTIME, 0,
			"%s: %s is not allowed in option value", class_name,
			skip_names[skip]);
	}
	return result;
}

#endif
