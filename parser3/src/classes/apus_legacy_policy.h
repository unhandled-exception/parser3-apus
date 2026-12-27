/** @file
	Parser: типы исключений адаптера apus/legacy.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>

	Заголовок без типов Parser3: переводит коды ошибок ядра в публичные типы
	исключений (ADR 0008).
*/

#ifndef PA_APUS_LEGACY_POLICY_H
#define PA_APUS_LEGACY_POLICY_H

#include "pa_apus_crypto.h"

namespace apus_legacy_policy {

inline constexpr const char *const TYPE_ARGUMENT_INVALID =
	"apus.legacy.argument.invalid";
inline constexpr const char *const TYPE_AUTHENTICATION =
	"apus.legacy.authentication";
inline constexpr const char *const TYPE_BACKEND_FAILED =
	"apus.legacy.backend.failed";

/// Переводит код ошибки ядра в публичный тип исключения apus/legacy.
/// Класс использует только AES, поэтому PROVIDER_UNAVAILABLE недостижим;
/// остальные коды, кроме аргументов и аутентификации, считаются сбоем
/// бэкенда.
inline const char *error_type(pa_apus_crypto::Error::Code code) noexcept {
	using Code = pa_apus_crypto::Error::Code;
	switch(code) {
	case Code::BAD_KEY_LEN:
	case Code::BAD_INPUT:
		return TYPE_ARGUMENT_INVALID;
	case Code::BAD_PADDING:
		return TYPE_AUTHENTICATION;
	case Code::BACKEND_FAILED:
	case Code::PROVIDER_UNAVAILABLE:
	default:
		return TYPE_BACKEND_FAILED;
	}
}

} // namespace apus_legacy_policy

#endif
