#!/bin/sh
# Full Parser3/Apus build under MSYS2/MinGW.
#
# Runs in the MSYS2 MINGW64 shell (or another MinGW-w64 environment with the
# same /mingw64 prefix layout). System dependencies come from pacman:
# openssl >= 3.0 (required by ADR 0015), pcre2, libxml2, libxslt and hiredis.
# Boehm GC is not packaged for MINGW64, so its vendored sources from lib_src
# are built statically into build/windows/lib/gc. rabbitmq-c (AMQP) is built
# from lib_src/ with cmake.
#
# The tracked parser3/ tree is copied to build/windows/parser3; the binary is
# build/windows/parser3/src/targets/cgi/parser3.exe.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
. "$ROOT/tools/apus/version.sh"

PREFIX=${MINGW_PREFIX:-/mingw64}
BUILD=${APUS_WINDOWS_BUILD:-"$ROOT/build/windows"}
LIB="$BUILD/lib"
SRC="$BUILD/src"
TREE="$BUILD/parser3"
JOBS=${JOBS:-}
if [ -z "$JOBS" ]; then
	JOBS=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
fi

die() {
	echo "windows build: $*" >&2
	exit 1
}

usage() {
	cat <<'EOF'
Usage: tools/windows/build.sh [--help]

Builds full Parser3/Apus with MinGW-w64 under MSYS2.

Environment:
  MINGW_PREFIX           system dependency prefix (default: /mingw64)
  APUS_WINDOWS_BUILD     build directory (default: <repo>/build/windows)
  JOBS                   parallel make jobs (default: number of CPUs)
  PARSER_VERSION_FORK    default 1: brand the build as Apus
  PARSER_VERSION_SUFFIX, PARSER_AUTHOR_SUFFIX, PARSER_COPYRIGHT_LINE
                         explicit branding overrides, as in apus build

Requires MSYS2 packages: mingw-w64-x86_64-gcc, make, pkgconf,
mingw-w64-x86_64-openssl, mingw-w64-x86_64-pcre2,
mingw-w64-x86_64-libxml2, mingw-w64-x86_64-libxslt,
mingw-w64-x86_64-hiredis, mingw-w64-x86_64-cmake.
EOF
}

case "${1-}" in
	"") ;;
	--help|-h) usage; exit 0 ;;
	*) die "unknown option: $1" ;;
esac

for tool in gcc g++ make tar awk; do
	command -v "$tool" >/dev/null 2>&1 || die "'$tool' not found; run inside the MSYS2 MINGW64 shell"
done
[ -x "$PREFIX/bin/gcc.exe" ] || [ -x "$PREFIX/bin/gcc" ] || die "'$PREFIX' is not a MinGW-w64 prefix; set MINGW_PREFIX"
case "$(gcc -dumpmachine 2>/dev/null || true)" in
	*mingw*) ;;
	*) die "gcc is not MinGW-w64; run inside the MSYS2 MINGW64 shell" ;;
esac
[ -f "$PREFIX/include/openssl/evp.h" ] || die "OpenSSL headers not found in '$PREFIX/include' (install mingw-w64-x86_64-openssl)"
[ -f "$PREFIX/include/pcre2.h" ] || die "PCRE2 headers not found in '$PREFIX/include' (install mingw-w64-x86_64-pcre2)"
[ -f "$PREFIX/include/libxml2/libxml/parser.h" ] || die "libxml2 headers not found in '$PREFIX/include/libxml2' (install mingw-w64-x86_64-libxml2)"
[ -f "$PREFIX/include/libxslt/xslt.h" ] || die "libxslt headers not found in '$PREFIX/include' (install mingw-w64-x86_64-libxslt)"
[ -f "$PREFIX/include/hiredis/hiredis.h" ] || die "hiredis headers not found in '$PREFIX/include/hiredis' (install mingw-w64-x86_64-hiredis)"
command -v cmake >/dev/null 2>&1 || die "cmake not found (install mingw-w64-x86_64-cmake)"

check_openssl() {
	[ -f "$PREFIX/lib/libcrypto.dll.a" ] || [ -f "$PREFIX/lib/libcrypto.a" ] || [ -f "$PREFIX/lib/crypto.lib" ] || [ -f "$PREFIX/lib/libcrypto.lib" ] || die "OpenSSL import library not found in '$PREFIX/lib' (install mingw-w64-x86_64-openssl)"
	probe=$(mktemp -d "${TMPDIR:-/tmp}/apus-openssl-probe.XXXXXX") || die "cannot create OpenSSL probe directory"
	cat > "$probe/probe.c" <<'PROBE'
#include <openssl/opensslv.h>
#if OPENSSL_VERSION_NUMBER < 0x30000000L
#error OpenSSL 3.0 or newer is required
#endif
PROBE
	if ! gcc -E -I"$PREFIX/include" "$probe/probe.c" > "$probe/probe.out" 2>&1; then
		cat "$probe/probe.out" >&2
		rm -rf "$probe"
		die "OpenSSL 3.0 or newer headers are required in '$PREFIX/include' (install mingw-w64-x86_64-openssl)"
	fi
	openssl_major=$(printf '' | gcc -dM -E -I"$PREFIX/include" -include openssl/opensslv.h - 2>/dev/null | awk '$2=="OPENSSL_VERSION_MAJOR"{print $3; exit}')
	[ -n "$openssl_major" ] || { rm -rf "$probe"; die "cannot determine OpenSSL major version from '$PREFIX/include/openssl/opensslv.h'"; }
	openssl_dll="$PREFIX/bin/libcrypto-${openssl_major}-x64.dll"
	[ -f "$openssl_dll" ] || { rm -rf "$probe"; die "OpenSSL runtime DLL not found: $openssl_dll"; }
	[ -x "$PREFIX/bin/openssl.exe" ] || { rm -rf "$probe"; die "OpenSSL CLI not found: $PREFIX/bin/openssl.exe"; }
	if ! "$PREFIX/bin/openssl.exe" list -providers > "$probe/providers" 2>&1 || [ ! -s "$probe/providers" ]; then
		cat "$probe/providers" >&2
		rm -rf "$probe"
		die "OpenSSL providers check failed (openssl list -providers)"
	fi
	rm -rf "$probe"
}
check_openssl

mkdir -p "$BUILD"

unpack() {
	rm -rf "$SRC"
	mkdir -p "$SRC"
	for archive in "$@"; do
		echo "--- unpacking $archive ---"
		tar -xf "$ROOT/lib_src/$archive" -C "$SRC"
	done
}

build_gc() {
	[ -f "$LIB/gc/lib/libgc.a" ] && return 0
	unpack libatomic_ops-7.10.0.tar.gz gc-8.2.12.tar.gz
	cd "$SRC/gc-8.2.12"
	mv ../libatomic_ops-7.10.0 libatomic_ops
	echo "--- configuring gc ---"
	CPPFLAGS="-DUSE_MMAP -DDONT_ADD_BYTE_AT_END -DALWAYS_SMALL_CLEAR_STACK" \
		./configure --prefix="$LIB/gc" --disable-shared --with-pic --silent --disable-parallel-mark
	echo "--- building gc ---"
	make -j"$JOBS"
	make install
	rm -rf "$SRC"
}

build_amqp() {
	[ -f "$LIB/amqp/lib/librabbitmq.a" ] && return 0
	unpack rabbitmq-c-0.17.0.tar.gz
	echo "--- configuring rabbitmq-c ---"
	cmake -S "$SRC/rabbitmq-c-0.17.0" -B "$SRC/rabbitmq-c-build" \
		-DCMAKE_INSTALL_PREFIX="$LIB/amqp" \
		-DCMAKE_INSTALL_LIBDIR=lib \
		-DCMAKE_POSITION_INDEPENDENT_CODE=ON \
		-DBUILD_SHARED_LIBS=OFF \
		-DBUILD_TESTING=OFF \
		-DENABLE_SSL_SUPPORT=OFF
	echo "--- building rabbitmq-c ---"
	cmake --build "$SRC/rabbitmq-c-build" --target install --parallel "$JOBS"
	# On WIN32 rabbitmq-c names its static archive librabbitmq.<soversion>.a
	# (with the MinGW lib prefix: liblibrabbitmq.4.a), while configure looks
	# for librabbitmq.a.
	if [ ! -f "$LIB/amqp/lib/librabbitmq.a" ]; then
		rabbitmq_lib=$(ls "$LIB"/amqp/lib/lib*rabbitmq*.a 2>/dev/null | head -n 1)
		[ -n "$rabbitmq_lib" ] || die "rabbitmq-c did not install a static library"
		cp "$rabbitmq_lib" "$LIB/amqp/lib/librabbitmq.a"
	fi
	rm -rf "$SRC"
}

copy_parser3() {
	mkdir -p "$TREE"
	tar_file="$BUILD/parser3.tar"
	if ( cd "$ROOT/parser3" && tar -cf - . ) > "$tar_file"; then
		tar -xf "$tar_file" -C "$TREE"
	else
		rm -f "$tar_file"
		die "cannot copy parser3/ into $TREE"
	fi
	rm -f "$tar_file"
}

apply_branding() {
	suffix=$(apus_version_suffix) || die "cannot determine the Apus version suffix"
	PARSER_VERSION_SUFFIX=$suffix
	if [ "${PARSER_VERSION_FORK-1}" = 1 ]; then
		PARSER_AUTHOR_SUFFIX=${PARSER_AUTHOR_SUFFIX-", Oleg Volchkov <oleg@volchkov.net>"}
		PARSER_COPYRIGHT_LINE=${PARSER_COPYRIGHT_LINE-"Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)"}
	fi
	PARSER_AUTHOR_SUFFIX=${PARSER_AUTHOR_SUFFIX-}
	PARSER_COPYRIGHT_LINE=${PARSER_COPYRIGHT_LINE-}
	export PARSER_VERSION_SUFFIX PARSER_AUTHOR_SUFFIX PARSER_COPYRIGHT_LINE
	sh "$ROOT/tools/apus/patch-branding.sh" "$TREE"
}

build_gc
build_amqp

echo "--- copying parser3 ---"
copy_parser3
echo "--- adapting parser3 copy for MinGW ---"
sh "$ROOT/tools/windows/adapt-mingw.sh" "$TREE"
apply_branding

cd "$TREE"
# Windows has no POSIX user/group ownership, so safe mode is unavailable there
# (the MSVC build omits PA_SAFE_MODE in pa_config_fixed.h for the same reason).
CXXFLAGS="${CXXFLAGS:--g -O2} -std=c++17 -Wno-narrowing -DGC_NOT_DLL"
CFLAGS="${CFLAGS:--g -O2} -DGC_NOT_DLL"

echo "--- configuring parser3 ---"
CFLAGS="$CFLAGS" CXXFLAGS="$CXXFLAGS" ./configure \
	--prefix="$BUILD/install" \
	--with-gc="$LIB/gc/lib" \
	--with-pcre="$PREFIX" \
	--with-xml="$PREFIX" \
	--with-amqp="$LIB/amqp" \
	--with-redis="$PREFIX" \
	--with-included-ltdl \
	--with-pic \
	--disable-shared \
	--disable-safe-mode

echo "--- building parser3 ---"
make -j"$JOBS"

binary="$TREE/src/targets/cgi/parser3.exe"
[ -x "$binary" ] || die "parser3.exe was not built"
version_line=$("$binary" -h 2>&1 | head -n 1)
case "$version_line" in
	*" openssl"*) ;;
	*) die "parser3.exe was built without the openssl feature token: $version_line" ;;
esac
echo "--- windows build done ---"
echo "binary:  $binary"
echo "$version_line"
