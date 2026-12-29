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
: > "$sandbox/lib_src/openssl-3.5.10.tar.gz"
assert_exit 1 sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_openssl_version' sh "$sandbox"
assert_contains "$LAST_OUTPUT" "expected exactly one" "two archives are rejected"

rm "$sandbox/lib_src/gost-engine-3.0.5.tar.gz"
assert_exit 1 sh -c 'ROOT=$1; . "$1/tools/apus/version.sh"; apus_gost_engine_version' sh "$sandbox"
assert_contains "$LAST_OUTPUT" "expected exactly one" "missing archive is explicit"

mkdir -p "$TMP_ROOT/stamp"
assert_exit 0 sh -c 'ROOT=$1; . "$1/tools/apus/vendored.sh"; printf "%s\n" "3.5.10 flags" > "$2/.apus-version"; vendored_stamp_matches "$2" "3.5.10 flags"' sh "$ROOT" "$TMP_ROOT/stamp"
assert_exit 1 sh -c 'ROOT=$1; . "$1/tools/apus/vendored.sh"; vendored_stamp_matches "$2" "3.5.10 other"' sh "$ROOT" "$TMP_ROOT/stamp"
assert_exit 0 sh -c 'ROOT=$1; . "$1/tools/apus/vendored.sh"; printf "%s" "$APUS_OPENSSL_FLAGS"' sh "$ROOT"
assert_eq "$LAST_OUTPUT" "shared no-tests no-apps no-docs" "OpenSSL flags ignore comments"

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
