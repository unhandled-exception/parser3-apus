# Argon2 reference implementation, portable path only: the ref.c core is
# compiled instead of opt.c, and ARGON2_NO_THREADS keeps the build free of
# pthreads (p is still honoured, see thread.h).
AM_CFLAGS = -std=gnu99 -DARGON2_NO_THREADS

noinst_LTLIBRARIES = libargon2.la
libargon2_la_SOURCES = \
	argon2.c \
	blake2b.c \
	core.c \
	encoding.c \
	ref.c \
	thread.c

noinst_HEADERS = \
	argon2.h \
	blake2-impl.h \
	blake2.h \
	blamka-round-opt.h \
	blamka-round-ref.h \
	core.h \
	encoding.h \
	thread.h

EXTRA_DIST = LICENSE PATCHES.md README.md
