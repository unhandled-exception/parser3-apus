#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

sandbox="$TMP_ROOT/versions"
mkdir -p "$sandbox/tools/apus" "$sandbox/lib_src"
cp "$ROOT/tools/apus/version.sh" "$sandbox/tools/apus/"
: > "$sandbox/lib_src/openssl-3.5.10.tar.gz"
: > "$sandbox/lib_src/gost-engine-3.0.5.tar.gz"

assert_exit 0 sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_openssl_version' sh "$sandbox"
assert_eq "$LAST_OUTPUT" "3.5.10" "openssl version from archive name"
assert_exit 0 sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_gost_engine_version' sh "$sandbox"
assert_eq "$LAST_OUTPUT" "3.0.5" "gost-engine version from archive name"

rm "$sandbox/lib_src/openssl-3.5.10.tar.gz"
: > "$sandbox/lib_src/openssl-v4.2.0.tar.gz"
assert_exit 0 sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_openssl_version' sh "$sandbox"
assert_eq "$LAST_OUTPUT" "4.2.0" "leading v is stripped"
assert_exit 0 sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_openssl_archive' sh "$sandbox"
assert_eq "$LAST_OUTPUT" "openssl-v4.2.0.tar.gz" "OpenSSL archive keeps the v prefix"
: > "$sandbox/lib_src/openssl-3.5.10.tar.gz"
assert_exit 1 sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_openssl_version' sh "$sandbox"
assert_contains "$LAST_OUTPUT" "expected exactly one" "two archives are rejected"
rm "$sandbox/lib_src/openssl-3.5.10.tar.gz"

rm "$sandbox/lib_src/gost-engine-3.0.5.tar.gz"
: > "$sandbox/lib_src/gost-engine-v3.1.0.tar.gz"
assert_exit 0 sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_gost_engine_version' sh "$sandbox"
assert_eq "$LAST_OUTPUT" "3.1.0" "gost-engine leading v is stripped"
assert_exit 0 sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_gost_engine_archive' sh "$sandbox"
assert_eq "$LAST_OUTPUT" "gost-engine-v3.1.0.tar.gz" "gost-engine archive keeps the v prefix"
rm "$sandbox/lib_src/gost-engine-v3.1.0.tar.gz"
assert_exit 1 sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_gost_engine_version' sh "$sandbox"
assert_contains "$LAST_OUTPUT" "expected exactly one" "missing archive is explicit"

# Checksum lookup uses the full v-prefixed archive name, not the version.
cp "$ROOT/tools/apus/vendored.sh" "$ROOT/tools/apus/openssl-flags.txt" "$sandbox/tools/apus/"
: > "$sandbox/lib_src/openssl-v4.2.0.tar.gz"
: > "$sandbox/lib_src/gost-engine-v3.1.0.tar.gz"
sum=$(sh -c 'ROOT=$1; die() { echo "$*" >&2; exit 1; }; . "$1/tools/apus/version.sh"; . "$1/tools/apus/vendored.sh"; apus_sha256_file "$1/lib_src/openssl-v4.2.0.tar.gz"' sh "$sandbox")
printf '%s  openssl-v4.2.0.tar.gz\n' "$sum" > "$sandbox/lib_src/SHA256SUMS"
assert_exit 0 sh -c 'ROOT=$1; LIB_SRC=$1/lib_src; die() { echo "$*" >&2; exit 1; }; . "$1/tools/apus/version.sh"; . "$1/tools/apus/vendored.sh"; vendored_verify_archive "$(apus_openssl_archive)"' sh "$sandbox"
assert_exit 1 sh -c 'ROOT=$1; LIB_SRC=$1/lib_src; die() { echo "$*" >&2; exit 1; }; . "$1/tools/apus/version.sh"; . "$1/tools/apus/vendored.sh"; vendored_verify_archive "$(apus_gost_engine_archive)"' sh "$sandbox"
assert_contains "$LAST_OUTPUT" "no checksum for gost-engine-v3.1.0.tar.gz" "missing v-prefixed checksum is explicit"

# apus_default_jobs validates the result: invalid getconf/sysctl output never
# escapes as a number, and a broken sysctl falls back to 1.
jobs_bin="$TMP_ROOT/fake-jobs"
mkdir -p "$jobs_bin"
cat > "$jobs_bin/getconf" <<'FAKE'
#!/bin/sh
printf '%s' "${FAKE_GETCONF-}"
exit "${FAKE_GETCONF_STATUS:-0}"
FAKE
cat > "$jobs_bin/sysctl" <<'FAKE'
#!/bin/sh
printf '%s' "${FAKE_SYSCTL-}"
exit "${FAKE_SYSCTL_STATUS:-0}"
FAKE
chmod +x "$jobs_bin/getconf" "$jobs_bin/sysctl"
check_jobs() {
	want=$1
	gc=$2
	gcs=$3
	sc=$4
	scs=$5
	assert_exit 0 env PATH="$jobs_bin:$PATH" FAKE_GETCONF="$gc" FAKE_GETCONF_STATUS="$gcs" \
		FAKE_SYSCTL="$sc" FAKE_SYSCTL_STATUS="$scs" \
		sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_default_jobs' sh "$sandbox"
	assert_eq "$LAST_OUTPUT" "$want" "default jobs: getconf=[$gc] sysctl=[$sc]"
}
check_jobs 4 4 0 99 0
check_jobs 8 undefined 0 8 0
check_jobs 8 0 0 8 0
check_jobs 2 -1 0 2 0
check_jobs 1 "" 0 bad 0
check_jobs 1 "" 1 "" 1
check_jobs 8 "00" 0 8 0
check_jobs 1 "000" 0 "" 1

mkdir -p "$TMP_ROOT/stamp"
assert_exit 0 sh -c 'ROOT=$1; . "$1/tools/apus/vendored.sh"; printf "%s\n" "3.5.10 flags" > "$2/.apus-version"; vendored_stamp_matches "$2" "3.5.10 flags"' sh "$ROOT" "$TMP_ROOT/stamp"
assert_exit 1 sh -c 'ROOT=$1; . "$1/tools/apus/vendored.sh"; vendored_stamp_matches "$2" "3.5.10 other"' sh "$ROOT" "$TMP_ROOT/stamp"
assert_exit 0 sh -c 'ROOT=$1; . "$1/tools/apus/vendored.sh"; printf "%s" "$APUS_OPENSSL_FLAGS"' sh "$ROOT"
assert_eq "$LAST_OUTPUT" "shared no-tests no-apps no-docs" "OpenSSL flags ignore comments"

# A v-prefixed archive is unpacked from its full name into the version-named
# source directory for both OpenSSL and gost-engine builds.
vendor_root="$TMP_ROOT/vendor-root"
mkdir -p "$vendor_root/tools/apus" "$vendor_root/lib_src" "$TMP_ROOT/vendor-src"
cp "$ROOT/tools/apus/version.sh" "$ROOT/tools/apus/vendored.sh" "$ROOT/tools/apus/openssl-flags.txt" "$vendor_root/tools/apus/"
openssl_src="$TMP_ROOT/vendor-src/openssl-4.2.0"
mkdir -p "$openssl_src"
cat > "$openssl_src/Configure" <<'EOF'
#!/bin/sh
prefix=
for arg in "$@"; do
	case "$arg" in
		--prefix=*) prefix=${arg#--prefix=} ;;
	esac
done
printf '%s' "$prefix" > .prefix
EOF
cat > "$openssl_src/Makefile" <<'EOF'
build_libs:
	@true
install_dev:
	mkdir -p "$$(cat .prefix)/include/openssl" "$$(cat .prefix)/lib"
	: > "$$(cat .prefix)/include/openssl/evp.h"
EOF
chmod +x "$openssl_src/Configure"
tar -C "$TMP_ROOT/vendor-src" -czf "$vendor_root/lib_src/openssl-v4.2.0.tar.gz" openssl-4.2.0
mkdir -p "$TMP_ROOT/vendor-src/engine-3.1.0" "$TMP_ROOT/vendor-src/libprov-d5d381f71c90fe0c91f861784b715b189554f1f2"
tar -C "$TMP_ROOT/vendor-src" -czf "$vendor_root/lib_src/gost-engine-v3.1.0.tar.gz" engine-3.1.0
tar -C "$TMP_ROOT/vendor-src" -czf "$vendor_root/lib_src/libprov-d5d381f.tar.gz" libprov-d5d381f71c90fe0c91f861784b715b189554f1f2
for archive in openssl-v4.2.0.tar.gz gost-engine-v3.1.0.tar.gz libprov-d5d381f.tar.gz; do
	sum=$(sh -c 'ROOT=$1; die() { echo "$*" >&2; exit 1; }; . "$1/tools/apus/version.sh"; . "$1/tools/apus/vendored.sh"; apus_sha256_file "$1/lib_src/$2"' sh "$vendor_root" "$archive")
	printf '%s  %s\n' "$sum" "$archive" >> "$vendor_root/lib_src/SHA256SUMS"
done
fakecmake_dir="$TMP_ROOT/vendor-bin"
mkdir -p "$fakecmake_dir"
cat > "$fakecmake_dir/cmake" <<'EOF'
#!/bin/sh
build=
if [ "${1-}" = "--build" ]; then
	build=$2
else
	while [ $# -gt 0 ]; do
		if [ "$1" = "-B" ]; then
			build=$2
			shift
		fi
		shift
	done
fi
mkdir -p "$build/bin"
: > "$build/bin/gostprov.so"
EOF
chmod +x "$fakecmake_dir/cmake"
assert_exit 0 env PATH="$fakecmake_dir:$PATH" ROOT="$vendor_root" LIB_SRC="$vendor_root/lib_src" LIB="$TMP_ROOT/vendor-lib" BUILD="$TMP_ROOT/vendor-build" jobs=1 sh -c '
	die() { echo "$*" >&2; exit 1; }
	. "$ROOT/tools/apus/version.sh"
	. "$ROOT/tools/apus/vendored.sh"
	vendored_build_openssl
	vendored_build_gost
'
assert_contains "$(cat "$TMP_ROOT/vendor-lib/openssl/.apus-version")" "4.2.0 " "OpenSSL v-prefixed archive built with stripped version"
assert_contains "$(cat "$TMP_ROOT/vendor-lib/gost/.apus-version")" "3.1.0 " "gost-engine v-prefixed archive built with stripped version"

fakebin="$TMP_ROOT/fakebin"
mkdir -p "$fakebin" "$TMP_ROOT/bin"
cat > "$fakebin/otool" <<'FAKE'
#!/bin/sh
case "$1" in
	-L)
		printf '%s:\n' "$2"
		printf '\t@rpath/libcrypto.3.dylib (compatibility version 3.0.0, current version 3.0.0)\n'
		;;
	-l)
		printf 'cmd LC_RPATH\npath @loader_path/lib\n'
		;;
	-D)
		printf '%s:\n' "$2"
		printf '@rpath/libcrypto.3.dylib\n'
		;;
esac
FAKE
chmod +x "$fakebin/otool"
: > "$TMP_ROOT/bin/parser3"
chmod +x "$TMP_ROOT/bin/parser3"

assert_exit 1 env PATH="$fakebin:$PATH" sh "$ROOT/tools/apus/check-links.sh" "$TMP_ROOT/bin/parser3" '@libcrypto'
assert_contains "$LAST_OUTPUT" "no runtime directory" "bin/lib is required"

mkdir -p "$TMP_ROOT/bin/lib"
: > "$TMP_ROOT/bin/lib/libcrypto.3.dylib"
assert_exit 0 env PATH="$fakebin:$PATH" sh "$ROOT/tools/apus/check-links.sh" "$TMP_ROOT/bin/parser3" '@libcrypto'

cat > "$fakebin/otool" <<'FAKE'
#!/bin/sh
case "$1" in
	-L)
		printf '%s:\n' "$2"
		printf '\t@rpath/libcrypto.3.dylib (compatibility version 3.0.0, current version 3.0.0)\n'
		;;
	-l)
		printf 'cmd LC_ID_DYLIB\n'
		;;
	-D)
		printf '%s:\n' "$2"
		printf '@rpath/libcrypto.3.dylib\n'
		;;
esac
FAKE
chmod +x "$fakebin/otool"
assert_exit 1 env PATH="$fakebin:$PATH" sh "$ROOT/tools/apus/check-links.sh" "$TMP_ROOT/bin/parser3" '@libcrypto'
assert_contains "$LAST_OUTPUT" "no @loader_path/lib LC_RPATH" "loader rpath is required"


nosrc="$TMP_ROOT/nosrc"
mkdir -p "$nosrc/tools"
cp "$ROOT/apus" "$nosrc/apus"
cp -R "$ROOT/tools/apus" "$nosrc/tools/apus"
cp "$ROOT/VERSION" "$nosrc/VERSION"
assert_exit 0 "$nosrc/apus" build --help
assert_contains "$LAST_OUTPUT" "--print-config" "help does not need lib_src"
assert_exit 1 "$nosrc/apus" build --with-openssl --print-config
assert_contains "$LAST_OUTPUT" "OpenSSL is vendored" "old flags are rejected without lib_src"

finish vendored
