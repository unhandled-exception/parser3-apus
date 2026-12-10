# cifra is C99 with GNU extensions (typeof in handy.h).
AM_CFLAGS = -std=gnu99

noinst_LTLIBRARIES = libcifra.la
libcifra_la_SOURCES = \
	aes.c \
	blockwise.c \
	chash.c \
	gcm.c \
	gf128.c \
	hmac.c \
	modes.c \
	sha256.c

noinst_HEADERS = \
	aes.h \
	bitops.h \
	blockwise.h \
	cf_config.h \
	chash.h \
	gf128.h \
	handy.h \
	hmac.h \
	modes.h \
	prp.h \
	sha2.h \
	tassert.h

EXTRA_DIST = COPYING README.md PATCHES.md
