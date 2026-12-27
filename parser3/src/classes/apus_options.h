/** @file
	Parser: общий хелпер обработки значений опций для классов форка.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_APUS_OPTIONS_H
#define PA_APUS_OPTIONS_H

#include "pa_exception.h"
#include "pa_request.h"

/// Бросает parser.interrupted, если запрос прерван по таймауту.
static inline void apus_throw_if_interrupted(Request &r) {
	if(r.get_skip() == Request::SKIP_INTERRUPTED)
		r.throw_interrupted();
}

/// Класс-владелец опции и тип его ошибки для текста и исключения.
struct Apus_option_owner {
	const char *class_name;
	const char *exception_type;
};

/// Имя пропуска для текста ошибки обработки опций.
static inline const char *apus_skip_name(Request::Skip skip) noexcept {
	switch(skip) {
	case Request::SKIP_CONTINUE: return "continue";
	case Request::SKIP_BREAK: return "break";
	case Request::SKIP_RETURN: return "return";
	default: return "unknown";
	}
}

/// Выполняет значение опции как код и не даёт ^break/^continue/^return
/// прервать обработку опций: пропуск сбрасывается, ошибка начинается с имени
/// класса. SKIP_INTERRUPTED передаётся штатному обработчику таймаута.
/// Инвариант: к моменту throw skip уже сброшен.
static inline Value& apus_option_value(Request &r, Value &value,
		const Apus_option_owner &owner) {
	Value &result = r.process(value);
	apus_throw_if_interrupted(r);
	const Request::Skip skip = r.get_skip();
	if(skip != Request::SKIP_NOTHING) {
		r.set_skip(Request::SKIP_NOTHING);
		throw Exception(owner.exception_type, 0,
			"%s: %s is not allowed in option value", owner.class_name,
			apus_skip_name(skip));
	}
	return result;
}

#endif
