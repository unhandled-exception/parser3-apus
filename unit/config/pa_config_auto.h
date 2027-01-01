/** @file
	Минимальный конфиг платформы для автономных unit-тестов Apus.

	Файл — тестовая фикстура, а не production-конфиг: позволяет unit-тестам
	компилировать исходники Parser3, включающие pa_config_includes.h, без
	запуска configure и сборки полного Parser. Держите файл в синхроне с
	parser3/configure.ac, когда появляется новый HAVE_*.

	POSIX: -DHAVE_CONFIG_H -Iunit/config -Iparser3/src/include
	MSVC:  /DHAVE_CONFIG_H /Iunit\config /Iparser3\src\include
*/

#ifndef APUS_UNIT_CONFIG_AUTO_H
#define APUS_UNIT_CONFIG_AUTO_H

#if defined(_MSC_VER)

#define HAVE_ASSERT_H 1
#define HAVE_CTYPE_H 1
#define HAVE_ERRNO_H 1
#define HAVE_IO_H 1
#define HAVE_LIMITS_H 1
#define HAVE_MATH_H 1
#define HAVE_MEMORY_H 1
#define HAVE_PCRE2 1
#define HAVE_PROCESS_H 1
#define HAVE_SETJMP_H 1
#define HAVE_STDARG_H 1
#define HAVE_STDDEF_H 1
#define HAVE_STDINT_H 1
#define HAVE_STDIO_H 1
#define HAVE_STDLIB_H 1
#define HAVE_STRING_H 1
#define HAVE_SYS_STAT_H 1
#define HAVE_SYS_TYPES_H 1
#define HAVE_TIME_H 1

/* PCRE2 объявлен стабом unit/config/pcre2.h, libxml2 в строковом стенде не нужен. */
#define PCRE2_STATIC 1
#define PA_LITTLE_ENDIAN 1

/* Как в pa_config_fixed.h: MSVC CRT не объявляет POSIX ssize_t. */
#ifndef ssize_t
#ifdef _WIN64
typedef __int64 ssize_t;
#else
typedef int ssize_t;
#endif
#endif

#else

#define HAVE_ASSERT_H 1
#define HAVE_ERRNO_H 1
#define HAVE_CTYPE_H 1
#define HAVE_ISFINITE 1
#define HAVE_LIMITS_H 1
#define HAVE_PCRE2 1
#define HAVE_STDARG_H 1
#define HAVE_FCNTL 1
#define HAVE_FCNTL_H 1
#define HAVE_MATH_H 1
#define HAVE_PTHREAD_H 1
#define HAVE_ROUND 1
#define HAVE_SIGN 1
#define HAVE_SIGNAL_H 1
#define HAVE_STDDEF_H 1
#define HAVE_STDINT_H 1
#define HAVE_STDIO_H 1
#define HAVE_STDLIB_H 1
#define HAVE_STRING_H 1
#define HAVE_SYS_STAT_H 1
#define HAVE_SYS_TYPES_H 1
#define HAVE_TIME_H 1
#define HAVE_TRUNC 1
#define HAVE_UNISTD_H 1

/* POSIX CI and development hosts are little-endian. */
#if defined(__BYTE_ORDER__) && __BYTE_ORDER__ == __ORDER_BIG_ENDIAN__
#error "unit/config/pa_config_auto.h: big-endian hosts are not supported"
#endif
#define PA_LITTLE_ENDIAN 1

#endif

#endif
