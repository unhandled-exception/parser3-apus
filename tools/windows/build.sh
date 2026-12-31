#!/bin/sh
# Full Parser3/Apus build under MSYS2 (UCRT64).
#
# Runs in the MSYS2 UCRT64 shell (or another MinGW-w64 environment with the
# same /ucrt64 prefix layout). System dependencies come from pacman:
# pcre2, libxml2, libxslt and hiredis. OpenSSL and gost-engine are vendored in
# lib_src/ and built by this script (cmake and perl are required), like the
# Unix apus build. Boehm GC is not packaged for UCRT64, so its vendored
# sources from lib_src are built statically into build/windows/lib/gc.
# rabbitmq-c (AMQP) is built from lib_src/ with cmake.
#
# The tracked parser3/ tree is copied to build/windows/parser3; the binary is
# build/windows/parser3/src/targets/cgi/parser3.exe.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
. "$ROOT/tools/apus/version.sh"

PREFIX=${MINGW_PREFIX:-/ucrt64}
BUILD=${APUS_WINDOWS_BUILD:-"$ROOT/build/windows"}
LIB="$BUILD/lib"
SRC="$BUILD/src"
TREE="$BUILD/parser3"
jobs=${JOBS:-$(apus_default_jobs)}
build_lto=
stage_dir=

die() {
	echo "windows build: $*" >&2
	exit 1
}

# Resolve an absolute path through its deepest existing ancestor without
# resolving the final component, so a missing directory or a symlinked prefix
# still compares against the real repository root.
resolve_stage_parent() {
	_path=$1
	_tail=
	while [ ! -d "$_path" ]; do
		_name=$(basename "$_path")
		_tail="/${_name}${_tail}"
		_path=$(dirname "$_path")
	done
	_path=$(cd "$_path" && pwd -P) || return 1
	if [ "$_path" = / ]; then
		printf '%s' "${_tail:-/}"
	else
		printf '%s' "${_path}${_tail}"
	fi
}

LIB_SRC="$ROOT/lib_src"
. "$ROOT/tools/apus/vendored.sh"
. "$ROOT/tools/apus/lto.sh"
. "$ROOT/tools/windows/copy-parser3.sh"

usage() {
	cat <<'EOF'
Usage: tools/windows/build.sh [--lto] [--stage DIR] [--help]

Builds full Parser3/Apus with MinGW-w64 under MSYS2 (UCRT64).

Options:
  --lto          enable LTO for the Parser3 C++ build only (GCC or Clang;
                 vendored libraries stay without LTO)
  --stage DIR    copy runtime files for `apus dist` into DIR: parser3.exe,
                 non-system runtime DLLs, charsets/ and auto.p.dist
  --help, -h     show this help

Environment:
  MINGW_PREFIX           system dependency prefix (default: /ucrt64)
  APUS_WINDOWS_BUILD     build directory (default: <repo>/build/windows)
  JOBS                   parallel make jobs (default: number of CPUs)
  PARSER_VERSION_FORK    default 1: brand the build as Apus
  PARSER_VERSION_SUFFIX, PARSER_AUTHOR_SUFFIX, PARSER_COPYRIGHT_LINE
                         explicit branding overrides, as in apus build

Requires MSYS2 packages: mingw-w64-ucrt-x86_64-gcc, make, perl, pkgconf,
mingw-w64-ucrt-x86_64-pcre2, mingw-w64-ucrt-x86_64-libxml2,
mingw-w64-ucrt-x86_64-libxslt, mingw-w64-ucrt-x86_64-hiredis,
mingw-w64-ucrt-x86_64-cmake.
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		--lto) build_lto=1 ;;
		--stage)
			[ $# -ge 2 ] || die "--stage needs a value"
			stage_dir=$2
			shift
			;;
		--stage=*)
			stage_dir=${1#--stage=}
			[ -n "$stage_dir" ] || die "--stage needs a value"
			;;
		--help|-h) usage; exit 0 ;;
		*) die "unknown option: $1" ;;
	esac
	shift
done

if [ -n "$stage_dir" ]; then
	case "$stage_dir" in
		/*) ;;
		*) stage_dir="$(pwd)/$stage_dir" ;;
	esac
	stage_dir=$(printf '%s' "$stage_dir" | sed 's|//*|/|g')
	while [ "$stage_dir" != / ] && [ "${stage_dir%/}" != "$stage_dir" ]; do
		stage_dir=${stage_dir%/}
	done
	[ "$stage_dir" != / ] || die "--stage must not be the filesystem root"
	case "/$stage_dir/" in
		*"/../"*|*"/./"*) die "--stage must not contain . or .. components" ;;
	esac
	stage_parent=$(dirname "$stage_dir")
	stage_name=$(basename "$stage_dir")
	stage_parent=$(resolve_stage_parent "$stage_parent") || die "--stage cannot be resolved"
	case "$stage_parent" in
		/) stage_dir="/$stage_name" ;;
		*) stage_dir="$stage_parent/$stage_name" ;;
	esac
	[ "$stage_dir" != / ] || die "--stage must not be the filesystem root"
	if [ -L "$stage_dir" ]; then
		die "--stage must not be a symlink: $stage_dir"
	fi
	root_real=$(cd "$ROOT" && pwd -P)
	case "$root_real/" in
		"$stage_dir/"*) die "--stage must not be the repository root or its ancestor" ;;
	esac
	case "$stage_dir" in
		"$root_real"|"$root_real/build"|"$root_real/build/windows")
			die "--stage must be a dedicated directory: $stage_dir"
			;;
		"$root_real"/*)
			case "$stage_dir" in
				"$root_real/build/"*) ;;
				*) die "--stage inside the repository must be under build/" ;;
			esac
			;;
	esac
	stage_parent=$(dirname "$stage_dir")
	if [ ! -d "$stage_parent" ]; then
		if [ "$stage_parent" = "$root_real/build" ] &&
			[ ! -e "$stage_parent" ] && [ ! -L "$stage_parent" ]; then
			:
		elif [ "$stage_parent" = "$root_real/build" ]; then
			die "$stage_parent is not a directory"
		else
			die "--stage parent directory not found: $stage_parent"
		fi
	fi
fi

for tool in gcc g++ make tar awk perl; do
	command -v "$tool" >/dev/null 2>&1 || die "'$tool' not found; run inside the MSYS2 UCRT64 shell"
done
[ -x "$PREFIX/bin/gcc.exe" ] || [ -x "$PREFIX/bin/gcc" ] || die "'$PREFIX' is not a MinGW-w64 prefix; set MINGW_PREFIX"
case "$(gcc -dumpmachine 2>/dev/null || true)" in
	*mingw*) ;;
	*) die "gcc is not MinGW-w64; run inside the MSYS2 UCRT64 shell" ;;
esac
[ -f "$PREFIX/include/pcre2.h" ] || die "PCRE2 headers not found in '$PREFIX/include' (install mingw-w64-ucrt-x86_64-pcre2)"
[ -f "$PREFIX/include/libxml2/libxml/parser.h" ] || die "libxml2 headers not found in '$PREFIX/include/libxml2' (install mingw-w64-ucrt-x86_64-libxml2)"
[ -f "$PREFIX/include/libxslt/xslt.h" ] || die "libxslt headers not found in '$PREFIX/include' (install mingw-w64-ucrt-x86_64-libxslt)"
[ -f "$PREFIX/include/hiredis/hiredis.h" ] || die "hiredis headers not found in '$PREFIX/include/hiredis' (install mingw-w64-ucrt-x86_64-hiredis)"
command -v cmake >/dev/null 2>&1 || die "cmake not found (install mingw-w64-ucrt-x86_64-cmake)"

resolve_lto_flags

mkdir -p "$BUILD"

unpack() {
	for archive in "$@"; do
		vendored_verify_archive "$archive"
	done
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
	make -j"$jobs"
	make install
	cd "$ROOT"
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
	cmake --build "$SRC/rabbitmq-c-build" --target install --parallel "$jobs"
	# On WIN32 rabbitmq-c names its static archive librabbitmq.<soversion>.a
	# (with the MinGW lib prefix: liblibrabbitmq.4.a), while configure looks
	# for librabbitmq.a.
	if [ ! -f "$LIB/amqp/lib/librabbitmq.a" ]; then
		rabbitmq_lib=$(ls "$LIB"/amqp/lib/lib*rabbitmq*.a 2>/dev/null | head -n 1)
		[ -n "$rabbitmq_lib" ] || die "rabbitmq-c did not install a static library"
		cp "$rabbitmq_lib" "$LIB/amqp/lib/librabbitmq.a"
	fi
	cd "$ROOT"
	rm -rf "$SRC"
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

echo "--- building vendored OpenSSL and gost-engine ---"
vendored_build_openssl
vendored_build_gost

OPENSSL_VERSION=$(apus_openssl_version) || die "cannot determine vendored OpenSSL version"
GOST_ENGINE_VERSION=$(apus_gost_engine_version) || die "cannot determine vendored gost-engine version"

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
link_flags=${LDFLAGS-}
if [ -n "$build_lto" ]; then
	CXXFLAGS="$CXXFLAGS $LTO_CXXFLAGS"
	link_flags="${link_flags:+$link_flags }$LTO_LDFLAGS"
	echo "--- lto: $LTO_CXXFLAGS / $LTO_LDFLAGS ---"
fi

echo "--- configuring parser3 ---"
OPENSSL_DIR="$LIB/openssl" \
APUS_OPENSSL_VERSION="$OPENSSL_VERSION" \
APUS_GOST_ENGINE_VERSION="$GOST_ENGINE_VERSION" \
APUS_LTO="$build_lto" \
CFLAGS="$CFLAGS" CXXFLAGS="$CXXFLAGS" LDFLAGS="$link_flags" ./configure \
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
make -j"$jobs"

binary="$TREE/src/targets/cgi/parser3.exe"
[ -x "$binary" ] || die "parser3.exe was not built"
binary_dir="$TREE/src/targets/cgi"

# Windows layout: libcrypto and gostprov sit next to parser3.exe.
libcrypto_dll=
for candidate in "$LIB"/openssl/bin/libcrypto-*.dll; do
	[ -f "$candidate" ] || continue
	libcrypto_dll=$candidate
	break
done
[ -n "$libcrypto_dll" ] || die "vendored libcrypto DLL not found under $LIB/openssl/bin"
gost_dll=$(vendored_gost_artifact "$LIB/gost") || die "vendored gostprov DLL not found under $LIB/gost"
case "$gost_dll" in
	*.dll) ;;
	*) die "vendored gost provider is not a Windows DLL: $gost_dll" ;;
esac
cp "$libcrypto_dll" "$binary_dir/${libcrypto_dll##*/}"
cp "$gost_dll" "$binary_dir/${gost_dll##*/}"

version_line=$("$binary" -h 2>&1 | head -n 1)
case "$version_line" in
	*" openssl/"*) ;;
	*) die "parser3.exe was built without the openssl feature token: $version_line" ;;
esac
case "$version_line" in
	*" gost-engine/"*) ;;
	*) die "parser3.exe was built without the gost-engine feature token: $version_line" ;;
esac
if [ -n "$build_lto" ]; then
	case "$version_line" in
		*" lto "*) ;;
		*) die "parser3.exe was built without the lto feature token: $version_line" ;;
	esac
else
	case "$version_line" in
		*" lto "*) die "parser3.exe was built with the lto feature token without --lto: $version_line" ;;
	esac
fi
copy_runtime_dll_pattern() {
	_pattern=$1
	_found=
	for _candidate in "$PREFIX/bin"/$_pattern; do
		[ -f "$_candidate" ] || continue
		cp "$_candidate" "$stage_dir/"
		_found=1
	done
	[ -n "$_found" ] || die "required Windows runtime DLL not found in $PREFIX/bin: $_pattern"
}

stage_release() {
	rm -rf "$stage_dir"
	mkdir -p "$stage_dir/charsets"
	cp "$binary" "$stage_dir/parser3.exe"
	cp "$libcrypto_dll" "$stage_dir/${libcrypto_dll##*/}"
	cp "$gost_dll" "$stage_dir/${gost_dll##*/}"

	copy_runtime_dll_pattern 'libpcre2-8*.dll'
	copy_runtime_dll_pattern 'libxml2*.dll'
	copy_runtime_dll_pattern 'libxslt*.dll'
	copy_runtime_dll_pattern 'libhiredis*.dll'
	copy_runtime_dll_pattern 'libgcc_s_seh-1.dll'
	copy_runtime_dll_pattern 'libstdc++-6.dll'
	copy_runtime_dll_pattern 'libwinpthread-1.dll'
	for _optional in "$PREFIX/bin"/libexslt*.dll; do
		if [ -f "$_optional" ]; then
			cp "$_optional" "$stage_dir/"
		fi
	done

	# Copy any additional non-system DLLs reported by ldd so the archive does
	# not depend on the MSYS2 prefix at runtime.
	if command -v ldd >/dev/null 2>&1; then
		ldd "$binary" 2>/dev/null | while IFS= read -r _line; do
			for _token in $_line; do
				case "$_token" in
					*.dll|*.DLL) ;;
					*) continue ;;
				esac
				_path=$_token
				if [ ! -f "$_path" ] && command -v cygpath >/dev/null 2>&1; then
					_path=$(cygpath -u "$_token" 2>/dev/null || true)
				fi
				case "$_path" in
					"$PREFIX/bin/"*)
						if [ -f "$_path" ]; then
							cp "$_path" "$stage_dir/"
						fi
						;;
				esac
			done
		done
	fi

	_charsets=0
	for _cfg in "$TREE/etc/parser3.charsets"/*.cfg; do
		[ -f "$_cfg" ] || continue
		cp "$_cfg" "$stage_dir/charsets/"
		_charsets=$((_charsets + 1))
	done
	[ "$_charsets" -gt 0 ] || die "charsets not found in $TREE/etc/parser3.charsets"
	[ -f "$TREE/etc/auto.p" ] || die "auto.p not found in $TREE/etc"
	cp "$TREE/etc/auto.p" "$stage_dir/auto.p.dist"
	echo "staged:  $stage_dir"
}

if [ -n "$stage_dir" ]; then
	stage_release
fi

echo "--- windows build done ---"
echo "binary:  $binary"
echo "runtime: $binary_dir/${libcrypto_dll##*/} $binary_dir/${gost_dll##*/}"
echo "$version_line"
