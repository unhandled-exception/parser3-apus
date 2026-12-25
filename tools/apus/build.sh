#!/bin/sh
# apus build — build Parser3/Apus from vendored sources.
#
# Replaces parser3/buildall for the Apus tree: bundled libraries are unpacked
# from lib_src/ (verified against SHA256SUMS), built into lib/<name>/, and
# Parser3 itself is configured and built in an incremental copy under
# build/parser3/, so the tracked parser3/ tree stays pristine. The binary,
# the charsets and the auto.p sample are installed into <prefix>/bin.
# Vendored OpenSSL 3.5 and gost-engine are built from lib_src/ (cmake is
# required); no system OpenSSL headers or libcrypto are used.
#
# Parity: the buildall flags are accepted with the same meaning. Deliberate
# deviations — no Apache module, no downloads at build time, no
# $HOME/parser3install, no pa_sql_driver.h — are recorded in
# docs/adr/0006-hermetic-apus-build.md.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
. "$ROOT/tools/apus/version.sh"
. "$ROOT/tools/apus/copy-parser3.sh"
. "$ROOT/tools/apus/hardening.sh"
LIB_SRC="$ROOT/lib_src"
LIB="$ROOT/lib"
BUILD="$ROOT/build"
PREFIX=$ROOT
SENDMAIL=${PARSER_SENDMAIL:-"/usr/sbin/sendmail -i -t -f postmaster"}
CC=${CC:-cc}

# buildall defaults. There is no built-in profile: flags come only from the
# command line or from APUS_BUILD_OPTIONS (prepended, explicit arguments win).
build_xml=yes
build_pcre=pcre2
build_mail=
build_amqp=
build_redis=
build_strip=
build_lto=
do_clean=
do_rebuild=
do_verify=
print_config=
jobs=
extra=

die() {
	echo "apus build: $*" >&2
	exit 1
}

. "$ROOT/tools/apus/vendored.sh"

usage() {
	cat <<'EOF'
Usage: apus build [options] [configure options ...]

Sources: lib_src/ (vendored, checksummed). Output: ./bin/parser3,
./bin/charsets, ./bin/auto.p.dist. Libraries are built into ./lib/<name>.
Vendored OpenSSL and gost-engine are built from lib_src/; cmake is required.
Runtime libraries land in <prefix>/bin/lib (Unix) next to parser3.

buildall-compatible options:
  --without-xml                 do not build/link bundled libxml2+libxslt
  --without-pcre2               use bundled PCRE1 instead of PCRE2
  --with-mailreceive            build bundled glib+gmime
  --with-system-mailreceive     link against the system gmime
  --with-amqp                   build bundled rabbitmq-c
  --with-system-amqp            link against the system rabbitmq-c
  --with-redis                  build bundled hiredis
  --with-system-redis           link against the system hiredis
  --strip                       strip the installed binary
  --help                        show this help

Not supported (deliberate deviation from buildall):
  --with-apache                 the Apache module is not built
  --direct-download             sources are vendored in lib_src/
  --with-openssl, --with-system-openssl
                                removed: OpenSSL is vendored and always built

Apus options:
  -j, --jobs N                  parallel build jobs for bundled libraries
                                (also -jN and --jobs=N)
  --prefix DIR, --prefix=DIR    install prefix (default: repository root; must
                                be absolute)
  --clean                       remove build/ and lib/, do not build
  --rebuild                     remove build/ and lib/, then build
  --verify                      rebuild bundled libraries from scratch
                                (checksums are always verified)
  --print-config                print the canonical "build:" line and the
                                vendored OpenSSL/gost-engine versions, then exit
  --lto                         enable LTO for the Parser3 C++ build only
                                (GCC, Clang or Apple Clang; vendored
                                libraries stay without LTO)

Any other option is passed to parser3/configure (for example
--disable-safe-mode). Options that apus build owns (--sysconfdir,
--datadir, --datarootdir, --libdir, --bindir, --sbindir, --libexecdir,
--exec-prefix, --with-gc, --with-pcre, --with-xml, --with-mailreceive=,
--with-amqp=, --with-redis=, --disable-shared, --enable-shared, --with-pic,
--with-included-ltdl) are rejected.

Environment:
  APUS_BUILD_OPTIONS   prepended to the command line when set, so later
                       arguments win. There is no built-in default profile:
                       without flags (or with an empty value) the build is a
                       plain, unstripped build with no AMQP/Redis/mail.
  PARSER_VERSION_FORK  default 1: brand the build as Apus (VERSION + authors)
  PARSER_VERSION_SUFFIX, PARSER_AUTHOR_SUFFIX, PARSER_COPYRIGHT_LINE
                       explicit overrides, as in buildall-based builds
  PARSER_SENDMAIL      sendmail command compiled into Parser3
EOF
}

# Literal $confdir/$libdir are Parser-language variables substituted into
# etc/auto.p; they must reach configure unexpanded.
printf_confdir='$confdir'

# Vendored component versions come from lib_src/ archive names.
OPENSSL_VERSION=$(apus_openssl_version) || exit 1
GOST_ENGINE_VERSION=$(apus_gost_engine_version) || exit 1

# APUS_BUILD_OPTIONS is the only implicit source of flags, and it is explicit:
# the harness or the user sets it. Explicit arguments still win by order.
if [ -n "${APUS_BUILD_OPTIONS-}" ]; then
	set -f
	# shellcheck disable=SC2086
	set -- $APUS_BUILD_OPTIONS "$@"
	set +f
fi

while [ $# -gt 0 ]; do
	arg=$1
	case "$arg" in
		--without-xml) build_xml=no ;;
		--without-pcre2) build_pcre=pcre ;;
		--with-mailreceive) build_mail=bundled ;;
		--with-system-mailreceive) build_mail=system ;;
		--with-amqp) build_amqp=bundled ;;
		--with-system-amqp) build_amqp=system ;;
		--with-redis) build_redis=bundled ;;
		--with-system-redis) build_redis=system ;;
		--with-openssl|--with-openssl=*|--with-system-openssl|--with-system-openssl=*)
			die "$arg is no longer supported: OpenSSL is vendored from lib_src/ and built by apus build; remove the flag"
			;;
		--strip) build_strip=1 ;;
		--lto) build_lto=1 ;;
		--clean) do_clean=1 ;;
		--rebuild) do_clean=1; do_rebuild=1 ;;
		--verify) do_verify=1 ;;
		--print-config) print_config=1 ;;
		--with-apache)
			die "--with-apache is not supported: apus never builds the Apache module (see docs/adr/0006-hermetic-apus-build.md)"
			;;
		--direct-download)
			die "--direct-download is not supported: sources are vendored in lib_src/ and checksummed"
			;;
		--prefix)
			[ $# -ge 2 ] || die "--prefix needs a value"
			PREFIX=$2
			shift
			;;
		--prefix=*)
			PREFIX=${arg#--prefix=}
			[ -n "$PREFIX" ] || die "--prefix needs a value"
			;;
		--sysconfdir|--datadir|--datarootdir|--libdir|--bindir|--sbindir|--libexecdir|--exec-prefix|--with-gc|--with-pcre|--with-xml|--disable-shared|--enable-shared|--with-pic|--with-included-ltdl)
			die "$arg is managed by apus build and cannot be passed through"
			;;
		--sysconfdir=*|--datadir=*|--datarootdir=*|--libdir=*|--bindir=*|--sbindir=*|--libexecdir=*|--exec-prefix=*|--with-gc=*|--with-pcre=*|--with-xml=*|--with-mailreceive=*|--with-amqp=*|--with-redis=*)
			die "$arg is managed by apus build and cannot be passed through"
			;;
		-j|--jobs)
			[ $# -ge 2 ] || die "$arg needs a value"
			jobs=$2
			shift
			;;
		-j*)
			jobs=${arg#-j}
			;;
		--jobs=*)
			jobs=${arg#--jobs=}
			[ -n "$jobs" ] || die "--jobs needs a positive integer"
			;;
		--help|-h) usage; exit 0 ;;
		*)
			# Intentional word splitting disabled around this variable later.
			extra="$extra $arg"
			;;
	esac
	shift
done

[ -z "$jobs" ] || case "$jobs" in
	*[!0-9]*|'') die "--jobs needs a positive integer" ;;
esac

# Strip a trailing slash so staging paths stay canonical; require absolute and
# reject anything that could escape DESTDIR or the prefix itself.
while [ "$PREFIX" != / ] && [ "${PREFIX%/}" != "$PREFIX" ]; do
	PREFIX=${PREFIX%/}
done
[ "$PREFIX" != / ] || die "--prefix must not be the filesystem root"
case "/$PREFIX/" in
	*"/../"*|*"/./"*) die "--prefix must not contain . or .. components" ;;
esac
case "$PREFIX" in
	/*) ;;
	*) die "--prefix must be an absolute path" ;;
esac

if [ -z "$jobs" ]; then
	jobs=$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 1)
fi
[ "$jobs" -ge 1 ] || die "--jobs needs a positive integer"

# Canonical flag order. It is the contract for `build:` lines in
# docker/baseline*.txt and for `apus build --print-config`. Keep in sync with
# the configure mapping and the link patterns in build_parser() when a bundled
# library is added or removed.
canonical_flags() {
	flags=
	[ -n "$build_strip" ] && flags="$flags --strip"
	[ -n "$build_lto" ] && flags="$flags --lto"
	[ "$build_xml" = no ] && flags="$flags --without-xml"
	[ "$build_pcre" = pcre ] && flags="$flags --without-pcre2"
	case "$build_mail" in
		bundled) flags="$flags --with-mailreceive" ;;
		system) flags="$flags --with-system-mailreceive" ;;
	esac
	case "$build_amqp" in
		bundled) flags="$flags --with-amqp" ;;
		system) flags="$flags --with-system-amqp" ;;
	esac
	case "$build_redis" in
		bundled) flags="$flags --with-redis" ;;
		system) flags="$flags --with-system-redis" ;;
	esac
	printf '%s' "${flags# }"
}

if [ -n "$print_config" ]; then
	echo "build: $(canonical_flags)"
	echo "openssl: $OPENSSL_VERSION"
	echo "gost-engine: $GOST_ENGINE_VERSION"
	exit 0
fi

if [ -n "$do_clean" ]; then
	echo "--- cleaning $BUILD and $LIB ---"
	rm -rf "$BUILD" "$LIB"
	rm -rf "$PREFIX/bin/lib"
	[ -n "$do_rebuild" ] || exit 0
fi

CANON=$(canonical_flags)
echo "--- apus build: ${CANON:-no profile} ---"

LTO_CXXFLAGS=
LTO_LDFLAGS=

resolve_lto_flags() {
	[ -n "$build_lto" ] || return 0

	lto_cxx=${CXX:-}
	if [ -z "$lto_cxx" ]; then
		for candidate in g++ c++ clang++; do
			if command -v "$candidate" >/dev/null 2>&1; then
				lto_cxx=$candidate
				break
			fi
		done
	fi
	[ -n "$lto_cxx" ] || die "--lto: C++ compiler not found (set CXX); supported compilers: GCC and Clang"

	set -f
	# shellcheck disable=SC2086
	lto_macros=$(printf '' | $lto_cxx -dM -E -x c++ - 2>/dev/null || true)
	if printf '%s\n' "$lto_macros" | grep -q '^#define __clang__ '; then
		LTO_CXXFLAGS="-flto"
		LTO_LDFLAGS="-flto"
	elif printf '%s\n' "$lto_macros" | grep -q '^#define __GNUC__ '; then
		LTO_CXXFLAGS="-flto=auto -fno-fat-lto-objects"
		LTO_LDFLAGS="-flto=auto"
	else
		set +f
		die "--lto: C++ compiler '$lto_cxx' is not supported or not found; supported compilers: GCC and Clang"
	fi
	set +f

	lto_probe_dir=$(mktemp -d "${TMPDIR:-/tmp}/apus-lto-probe.XXXXXX") || die "--lto: cannot create probe directory"
	cat > "$lto_probe_dir/probe.C" <<'PROBE'
#include <cstdio>
int main() {
	std::puts("ok");
	return 0;
}
PROBE
	set -f
	# shellcheck disable=SC2086
	if ! $lto_cxx $LTO_CXXFLAGS "$lto_probe_dir/probe.C" $LTO_LDFLAGS -o "$lto_probe_dir/probe" >"$lto_probe_dir/log" 2>&1; then
		set +f
		cat "$lto_probe_dir/log" >&2
		rm -rf "$lto_probe_dir"
		die "--lto: cannot compile and link with '$lto_cxx' ($LTO_CXXFLAGS / $LTO_LDFLAGS); check the LTO linker plugin or remove --lto"
	fi
	set +f
	if ! "$lto_probe_dir/probe" >/dev/null 2>&1; then
		rm -rf "$lto_probe_dir"
		die "--lto: probe binary produced by '$lto_cxx' failed to run"
	fi
	rm -rf "$lto_probe_dir"
}

resolve_lto_flags

################################## Sources ##################################

sha256_file() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1" | awk '{print $1}'
	elif command -v shasum >/dev/null 2>&1; then
		shasum -a 256 "$1" | awk '{print $1}'
	else
		openssl dgst -sha256 "$1" | awk '{print $NF}'
	fi
}

verify_sources() {
	[ -f "$LIB_SRC/SHA256SUMS" ] || die "missing $LIB_SRC/SHA256SUMS"
	bad=0
	while read -r sum name; do
		[ -n "$name" ] || continue
		if [ ! -f "$LIB_SRC/$name" ]; then
			echo "apus build: missing $LIB_SRC/$name" >&2
			bad=1
			continue
		fi
		actual=$(sha256_file "$LIB_SRC/$name")
		if [ "$actual" != "$sum" ]; then
			echo "apus build: checksum mismatch for $name" >&2
			echo "  expected $sum" >&2
			echo "  actual   $actual" >&2
			bad=1
		fi
	done < "$LIB_SRC/SHA256SUMS"
	[ "$bad" = 0 ] || die "lib_src verification failed"
}

unpack() {
	archive=$1
	dir=$2
	echo "--- unpacking $archive ---"
	mkdir -p "$BUILD/src"
	rm -rf "$BUILD/src/$dir"
	# tar auto-detects gzip/xz; no gunzip/xzcat dependency.
	tar -xf "$LIB_SRC/$archive" -C "$BUILD/src"
	[ -d "$BUILD/src/$dir" ] || die "$archive did not contain $dir/"
}

cleanup_dir() {
	rm -rf "$BUILD/src/$1"
}

# Old bundled libs (libxml2 2.9.9, libxslt 1.1.34) ship config.guess versions
# that predate aarch64-apple-darwin. Refresh from parser3/ when needed instead
# of patching each tarball.
refresh_config_scripts() {
	[ "$(uname -s)" = Darwin ] || return 0
	for d in "$@"; do
		[ -f "$d/config.guess" ] || continue
		if ! grep -q aarch64 "$d/config.guess"; then
			echo "--- refreshing config.guess in $d (aarch64) ---"
			cp "$ROOT/parser3/config.guess" "$ROOT/parser3/config.sub" "$d/"
		fi
	done
}

lib_make_install() {
	# Build and install in two steps: parallel install rules of the bundled
	# automake projects are not guaranteed to be race-free.
	make -j"$jobs"
	make install
}

lib_configure() {
	# Shared flags for every bundled library, as in parser3/buildall.
	./configure --disable-shared --with-pic --silent "$@"
}

lib_build() {
	dir=$1
	shift
	cd "$BUILD/src/$dir"
	refresh_config_scripts .
	echo "--- configuring $dir ---"
	lib_configure "$@"
	echo "--- building $dir ---"
	lib_make_install
	cd "$ROOT"
	cleanup_dir "$dir"
}

################################ Libraries ##################################

build_openssl() {
	vendored_build_openssl
}

build_gost_engine() {
	vendored_build_gost
}

build_gc() (
	set -eu
	[ -f "$LIB/gc/lib/libgc.a" ] && return 0
	unpack libatomic_ops-7.10.0.tar.gz libatomic_ops-7.10.0
	unpack gc-8.2.12.tar.gz gc-8.2.12
	cd "$BUILD/src/gc-8.2.12"
	mv ../libatomic_ops-7.10.0 libatomic_ops
	refresh_config_scripts . libatomic_ops
	echo "--- configuring gc-8.2.12 ---"
	CPPFLAGS="-DUSE_MMAP -DDONT_ADD_BYTE_AT_END -DALWAYS_SMALL_CLEAR_STACK" \
		lib_configure --prefix="$LIB/gc" --disable-parallel-mark
	echo "--- building gc-8.2.12 ---"
	lib_make_install
	cd "$ROOT"
	cleanup_dir gc-8.2.12
)

build_pcre2() (
	set -eu
	[ -f "$LIB/pcre2/lib/libpcre2-8.a" ] && return 0
	unpack pcre2-10.49.tar.gz pcre2-10.49
	lib_build pcre2-10.49 --prefix="$LIB/pcre2" \
		--disable-jit --with-match-limit-depth=10000
)

build_pcre() (
	set -eu
	[ -f "$LIB/pcre/lib/libpcre.a" ] && return 0
	unpack pcre-8.45.tar.gz pcre-8.45
	lib_build pcre-8.45 --prefix="$LIB/pcre" \
		--with-match-limit-recursion=10000 --enable-utf8 \
		--enable-unicode-properties --disable-cpp \
		--disable-pcregrep-libz --disable-pcregrep-libbz2
)

build_xml() (
	set -eu
	if [ ! -f "$LIB/xml/lib/libxml2.a" ]; then
		unpack libxml2-2.9.9.tar.gz libxml2-2.9.9
		lib_build libxml2-2.9.9 --prefix="$LIB/xml" \
			--without-catalog --without-iconv --without-debug \
			--without-iso8859x --without-legacy --without-push \
			--without-python --without-writer --without-readline \
			--without-regexps --without-schemas --without-schematron \
			--without-modules --without-ftp --without-http \
			--without-docbook --without-zlib --without-lzma
	fi
	if [ ! -f "$LIB/xml/lib/libxslt.a" ]; then
		unpack libxslt-1.1.34.tar.gz libxslt-1.1.34
		cd "$BUILD/src/libxslt-1.1.34"
		refresh_config_scripts .
		echo "--- configuring libxslt-1.1.34 ---"
		CFLAGS="${CFLAGS:-} -D__stub_clock_gettime -Dclock_gettime=choke_me" \
			lib_configure --prefix="$LIB/xml" --with-libxml-prefix="$LIB/xml" \
			--without-debug --without-debugger --without-crypto --without-plugins
		echo "--- building libxslt-1.1.34 ---"
		lib_make_install
		cd "$ROOT"
		cleanup_dir libxslt-1.1.34
	fi
)

build_mail() (
	set -eu
	glib_ldflags=""
	gmime_cflags=""
	gmime_ldflags="-L$LIB/gmime/lib"

	if [ "$(uname)" = FreeBSD ]; then
		gmime_cflags="CFLAGS=-I/usr/local/include CXXFLAGS=-I/usr/local/include"
		glib_ldflags="LDFLAGS=-L/usr/local/lib"
		gmime_ldflags="$gmime_ldflags -L/usr/local/lib"
	fi

	if [ ! -f "$LIB/gmime/lib/libglib-2.0.a" ]; then
		unpack glib-2.28.8.tar.xz glib-2.28.8
		cd "$BUILD/src/glib-2.28.8"
		if [ "$(uname)" = Linux ]; then
			# new glibc keeps major() and minor() in sys/sysmacros.h only
			sed -i 's|#include <sys/stat.h>|&\n#ifdef __linux__\n#include <sys/sysmacros.h>\n#endif|' gio/gdbusmessage.c
		fi
		echo "--- configuring glib-2.28.8 ---"
		# shellcheck disable=SC2086
		lib_configure --prefix="$LIB/gmime" --enable-dtrace=no --enable-debug=no \
			--enable-iconv-cache=no --disable-fam --disable-selinux \
			--disable-xattr --enable-static $gmime_cflags $glib_ldflags
		echo "--- building glib-2.28.8 ---"
		lib_make_install
		cd "$ROOT"
		cleanup_dir glib-2.28.8
	fi

	if [ ! -f "$LIB/gmime/lib/libgmime-2.4.a" ]; then
		unpack gmime-2.4.32.tar.xz gmime-2.4.32
		cd "$BUILD/src/gmime-2.4.32"
		echo "--- configuring gmime-2.4.32 ---"
		# shellcheck disable=SC2086
		lib_configure --prefix="$LIB/gmime" --disable-glibtest --disable-mono \
			--enable-static $gmime_cflags \
			LDFLAGS="$gmime_ldflags" PKG_CONFIG_PATH="$LIB/gmime/lib/pkgconfig"
		echo "--- building gmime-2.4.32 ---"
		lib_make_install
		cd "$ROOT"
		cleanup_dir gmime-2.4.32
	fi
)

build_amqp() (
	set -eu
	[ -f "$LIB/amqp/lib/librabbitmq.a" ] && return 0
	unpack rabbitmq-c-0.17.0.tar.gz rabbitmq-c-0.17.0
	cd "$BUILD/src/rabbitmq-c-0.17.0"
	echo "--- configuring rabbitmq-c-0.17.0 ---"
	cmake -S . -B build \
		-DCMAKE_INSTALL_PREFIX="$LIB/amqp" \
		-DCMAKE_INSTALL_LIBDIR=lib \
		-DCMAKE_POSITION_INDEPENDENT_CODE=ON \
		-DBUILD_SHARED_LIBS=OFF \
		-DBUILD_TESTING=OFF \
		-DENABLE_SSL_SUPPORT=OFF || die "cmake configure failed for rabbitmq-c"
	echo "--- building rabbitmq-c-0.17.0 ---"
	cmake --build build --target install --parallel "$jobs" || die "cmake build failed for rabbitmq-c"
	cd "$ROOT"
	cleanup_dir rabbitmq-c-0.17.0
)

build_redis() (
	set -eu
	[ -f "$LIB/redis/lib/libhiredis.a" ] && return 0
	unpack hiredis-1.4.1.tar.gz hiredis-1.4.1
	cd "$BUILD/src/hiredis-1.4.1"
	echo "--- building hiredis-1.4.1 ---"
	gnu_make=make
	[ "$(uname)" = FreeBSD ] && gnu_make="gmake CC=cc"
	# shellcheck disable=SC2086
	$gnu_make -j"$jobs" PREFIX="$LIB/redis"
	# shellcheck disable=SC2086
	$gnu_make PREFIX="$LIB/redis" install
	cd "$ROOT"
	cleanup_dir hiredis-1.4.1
)

################################## Parser3 ##################################

branding_env() {
	suffix=$(apus_version_suffix) || die "cannot determine the Apus version suffix"
	PARSER_VERSION_SUFFIX=$suffix
	if [ "${PARSER_VERSION_FORK-1}" = 1 ]; then
		PARSER_AUTHOR_SUFFIX=${PARSER_AUTHOR_SUFFIX-", Oleg Volchkov <oleg@volchkov.net>"}
		PARSER_COPYRIGHT_LINE=${PARSER_COPYRIGHT_LINE-"Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)"}
	fi
	PARSER_AUTHOR_SUFFIX=${PARSER_AUTHOR_SUFFIX-}
	PARSER_COPYRIGHT_LINE=${PARSER_COPYRIGHT_LINE-}
	export PARSER_VERSION_SUFFIX PARSER_AUTHOR_SUFFIX PARSER_COPYRIGHT_LINE
}

build_parser() (
	set -eu
	# Build the whole Parser3 tree as C++17, appending to caller flags.
	# Hardening reaches the C sources too; vendored libraries were built
	# earlier from their own CFLAGS. Platforms without hardening keep the
	# previous behavior (CFLAGS stays unset for configure's default).
	CXXFLAGS="${CXXFLAGS:--g -O2} -std=c++17 -Wno-narrowing"
	if [ -n "$HARDENING_CFLAGS" ]; then
		CXXFLAGS="$CXXFLAGS $HARDENING_CFLAGS"
		CFLAGS="${CFLAGS:--g -O2} $HARDENING_CFLAGS"
		export CFLAGS
	fi
	if [ -n "$build_lto" ]; then
		CXXFLAGS="$CXXFLAGS $LTO_CXXFLAGS"
	fi
	link_flags=$HARDENING_LDFLAGS
	if [ -n "$build_lto" ]; then
		link_flags="${link_flags:+$link_flags }$LTO_LDFLAGS"
	fi
	# Runtime libcrypto/gostprov live in bin/lib; keep $ORIGIN literal through
	# Makefile ($$) and the shell (single quotes).
	case "$(uname -s)" in
		Darwin) rpath_flag='-Wl,-rpath,@loader_path/lib' ;;
		*) rpath_flag="-Wl,-rpath,'\$\$ORIGIN/lib'" ;;
	esac
	link_flags="${link_flags:+$link_flags }$rpath_flag"
	if [ -n "$link_flags" ]; then
		LDFLAGS="${LDFLAGS:+$LDFLAGS }$link_flags"
		export LDFLAGS
	fi
	OPENSSL_DIR="$LIB/openssl"
	APUS_OPENSSL_VERSION=$OPENSSL_VERSION
	APUS_GOST_ENGINE_VERSION=$GOST_ENGINE_VERSION
	export OPENSSL_DIR APUS_OPENSSL_VERSION APUS_GOST_ENGINE_VERSION
	export CXXFLAGS
	copy_parser3
	branding_env
	sh "$ROOT/tools/apus/patch-branding.sh" "$BUILD/parser3"

	# Configure options are kept as positional parameters: values such as
	# --with-sendmail contain spaces and must not be re-split.
	set -- \
		--prefix="$PREFIX" \
		--sysconfdir="$PREFIX/bin" \
		--datadir="$PREFIX/bin" \
		--datarootdir="$printf_confdir" \
		--libdir="$printf_confdir/lib" \
		--with-sendmail="$SENDMAIL" \
		--with-included-ltdl \
		--with-pic \
		--disable-shared \
		--with-gc="$LIB/gc/lib"

	if [ "$build_pcre" = pcre2 ]; then
		set -- "$@" --with-pcre="$LIB/pcre2"
	else
		set -- "$@" --with-pcre="$LIB/pcre"
	fi
	[ "$build_xml" = yes ] && set -- "$@" --with-xml="$LIB/xml"
	case "$build_mail" in
		bundled) set -- "$@" --with-mailreceive="$LIB/gmime" ;;
		system) set -- "$@" --with-mailreceive ;;
	esac
	case "$build_amqp" in
		bundled) set -- "$@" --with-amqp="$LIB/amqp" ;;
		system) set -- "$@" --with-amqp ;;
	esac
	case "$build_redis" in
		bundled) set -- "$@" --with-redis="$LIB/redis" ;;
		system) set -- "$@" --with-redis ;;
	esac

	# Pass-through options are split on whitespace, as buildall does.
	set -f
	for word in $extra; do
		set -- "$@" "$word"
	done
	set +f

	printf '%s\n' "flags: $(canonical_flags)" \
		"openssl:$OPENSSL_VERSION" \
		"gost-engine:$GOST_ENGINE_VERSION" \
		"cxxflags:$CXXFLAGS" \
		"cflags:${CFLAGS-}" \
		"ldflags:${LDFLAGS-}" \
		"branding:${PARSER_VERSION_SUFFIX}|${PARSER_AUTHOR_SUFFIX}|${PARSER_COPYRIGHT_LINE}" "$@" \
		> "$BUILD/config-flags.new"
	cd "$BUILD/parser3"
	if [ -f "$BUILD/config-flags" ] && [ -f Makefile ] && cmp -s "$BUILD/config-flags" "$BUILD/config-flags.new"; then
		rm -f "$BUILD/config-flags.new"
	else
		mv "$BUILD/config-flags.new" "$BUILD/config-flags"
		if [ -f Makefile ]; then
			make distclean >/dev/null 2>&1 || true
		fi
		echo "--- configuring parser3 ---"
		./configure "$@"
	fi

	echo "--- building parser3 ---"
	make

	echo "--- installing parser3 into $PREFIX/bin ---"
	make install DESTDIR="$BUILD/stage"

	stage_bin="$BUILD/stage$PREFIX/bin"
	[ -x "$stage_bin/parser3" ] || die "parser3 was not installed into $stage_bin"

	if [ -n "$build_strip" ]; then
		echo "--- stripping parser3 ---"
		strip "$stage_bin/parser3"
	fi

	mkdir -p "$PREFIX/bin"
	# Keep manual probes in ./bin; replace only the build outputs.
	rm -f "$PREFIX/bin/parser3" "$PREFIX/bin/auto.p" "$PREFIX/bin/auto.p.dist"
	rm -rf "$PREFIX/bin/charsets"
	cp -R "$stage_bin/." "$PREFIX/bin/"
	# Parser3 auto-loads auto.p next to the executable; the sample must not
	# hijack ./bin/parser3 runs.
	if [ -f "$PREFIX/bin/auto.p" ]; then
		mv "$PREFIX/bin/auto.p" "$PREFIX/bin/auto.p.dist"
	fi

	# Vendored runtime libraries: bin/lib is managed by the build; charsets/
	# and auto.p are left alone.
	echo "--- installing runtime libraries into $PREFIX/bin/lib ---"
	rm -rf "$PREFIX/bin/lib"
	mkdir -p "$PREFIX/bin/lib"
	libcrypto_file=$(vendored_openssl_artifact "$LIB/openssl") ||
		die "vendored libcrypto not found under $LIB/openssl"
	gost_file=$(vendored_gost_artifact "$LIB/gost") ||
		die "vendored gostprov not found under $LIB/gost"
	cp "$libcrypto_file" "$PREFIX/bin/lib/${libcrypto_file##*/}"
	cp "$gost_file" "$PREFIX/bin/lib/${gost_file##*/}"
	if [ -n "$build_strip" ]; then
		if [ "$(uname -s)" = Darwin ]; then
			strip -x "$PREFIX/bin/lib/${libcrypto_file##*/}" "$PREFIX/bin/lib/${gost_file##*/}"
		else
			strip "$PREFIX/bin/lib/${libcrypto_file##*/}" "$PREFIX/bin/lib/${gost_file##*/}"
		fi
	fi

	# Hermeticity check: the libraries we built ourselves must be linked
	# statically. Patterns are BREs (dots escaped) so that e.g. libgcc_s does
	# not look like libgc. System-* variants are not checked. @libcrypto
	# requires the dynamically linked libcrypto to resolve from bin/lib.
	set -- "$PREFIX/bin/parser3" 'libgc\.' 'libpcre\.'
	[ "$build_pcre" = pcre2 ] && set -- "$@" 'libpcre2-'
	[ "$build_xml" = yes ] && set -- "$@" 'libxml2\.' 'libxslt\.' 'libexslt\.'
	[ "$build_mail" = bundled ] && set -- "$@" 'libgmime-' 'libglib-2\.0\.'
	[ "$build_amqp" = bundled ] && set -- "$@" 'librabbitmq\.'
	[ "$build_redis" = bundled ] && set -- "$@" 'libhiredis\.'
	set -- "$@" '@libcrypto'
	sh "$ROOT/tools/apus/check-links.sh" "$@"
)

################################### Main ####################################

command -v "$CC" >/dev/null 2>&1 || die "C compiler '$CC' not found"
command -v make >/dev/null 2>&1 || die "make not found"
command -v cmake >/dev/null 2>&1 || die "cmake not found (required to build gost-engine)"
command -v perl >/dev/null 2>&1 || die "perl not found (required to configure OpenSSL)"
[ "$build_mail" = bundled ] && { command -v pkg-config >/dev/null 2>&1 || die "--with-mailreceive needs pkg-config"; }

resolve_hardening_flags
echo "--- hardening: $HARDENING_SUMMARY ---"

verify_sources
[ -n "$do_verify" ] && { echo "--- --verify: rebuilding libraries ---"; rm -rf "$LIB"; }

build_gc

if [ "$build_pcre" = pcre2 ]; then
	build_pcre2
else
	build_pcre
fi

[ "$build_xml" = yes ] && build_xml
[ "$build_mail" = bundled ] && build_mail
[ "$build_amqp" = bundled ] && build_amqp
[ "$build_redis" = bundled ] && build_redis

build_openssl
build_gost_engine

build_parser

################################## Receipt ##################################

mkdir -p "$BUILD"
{
	echo "version: $(apus_upstream_version)$(apus_version_suffix)"
	echo "build: $(canonical_flags)"
	echo "openssl: $OPENSSL_VERSION"
	echo "gost-engine: $GOST_ENGINE_VERSION"
	if [ -n "$build_lto" ]; then
		echo "lto: $LTO_CXXFLAGS / $LTO_LDFLAGS"
	fi
	echo "hardening: $HARDENING_SUMMARY"
	echo "jobs: $jobs"
	echo "prefix: $PREFIX"
	echo "uname: $(uname -a)"
	echo "cc: $("$CC" --version 2>/dev/null | head -n 1 || echo unknown)"
	echo "sources:"
	sed 's/^/  /' "$LIB_SRC/SHA256SUMS"
} > "$BUILD/receipt.txt"

echo
echo "--- apus build done ---"
echo "binary:  $PREFIX/bin/parser3"
"$PREFIX/bin/parser3" -h 2>&1 | grep -m1 'Parser/' || true
echo "build: $(canonical_flags)"
