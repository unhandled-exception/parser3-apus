/** @file
	Minimal POSIX config for standalone Apus unit tests.

	This is a test fixture, not a production config: it lets unit tests
	compile Parser3 sources that include pa_config_includes.h without running
	configure or building the full Parser. Keep it in sync with
	parser3/configure.ac when a new HAVE_* is needed.

	Use with: -DHAVE_CONFIG_H -Iunit/config -Iparser3/src/include
	MSVC builds use the regular pa_config_fixed.h and do not include this file.
*/

#ifndef APUS_UNIT_CONFIG_AUTO_H
#define APUS_UNIT_CONFIG_AUTO_H

#define HAVE_ASSERT_H 1
#define HAVE_ERRNO_H 1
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
