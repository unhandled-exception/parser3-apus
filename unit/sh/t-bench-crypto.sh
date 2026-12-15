#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

assert_exit 0 "$ROOT/tools/bench-crypto.sh" --help
assert_contains "$LAST_OUTPUT" "--sizes" "bench help"

assert_exit 0 "$ROOT/tools/bench-crypto.sh" \
	--sizes 0 --iterations 1000 --repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "apus crypto benchmark: OpenSSL" "openssl header"
assert_contains "$LAST_OUTPUT" "openssl:" "openssl version"
assert_contains "$LAST_OUTPUT" "median_ns/op" "benchmark header"
assert_contains "$LAST_OUTPUT" "gcm-seal" "benchmark row"
[ ! -d "$ROOT/unit/build-bench-openssl" ] || fail "OpenSSL bench build dir was not cleaned"

assert_exit 1 env OPENSSL_DIR="$TMP_ROOT/no-openssl" "$ROOT/tools/bench-crypto.sh" \
	--sizes 0 --iterations 1000 --repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "OpenSSL >= 3.0 is required" "missing OpenSSL is explicit"

mkdir "$TMP_ROOT/empty-lib"
assert_exit 1 env OPENSSL_LIBDIR="$TMP_ROOT/empty-lib" "$ROOT/tools/bench-crypto.sh" \
	--sizes 0 --iterations 1000 --repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "OpenSSL >= 3.0 is required" "empty OPENSSL_LIBDIR is explicit"

finish bench-crypto
