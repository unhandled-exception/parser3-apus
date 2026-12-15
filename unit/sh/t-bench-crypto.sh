#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

assert_exit 0 "$ROOT/tools/bench-crypto.sh" --help
assert_contains "$LAST_OUTPUT" "--sizes" "bench help"

assert_exit 0 "$ROOT/tools/bench-crypto.sh" \
	--sizes 0 --iterations 1000 --repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "cifra: vendored" "cifra header"
assert_contains "$LAST_OUTPUT" "speedup(OpenSSL/cifra)" "speedup header"
assert_contains "$LAST_OUTPUT" "gcm-seal" "benchmark row"
[ ! -d "$ROOT/unit/build-bench-cifra" ] || fail "cifra bench build dir was not cleaned"
[ ! -d "$ROOT/unit/build-bench-openssl" ] || fail "OpenSSL bench build dir was not cleaned"

assert_exit 0 env OPENSSL_DIR="$TMP_ROOT/no-openssl" "$ROOT/tools/bench-crypto.sh" \
	--sizes 0 --iterations 1000 --repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "openssl: unavailable" "OpenSSL skip is explicit"
assert_contains "$LAST_OUTPUT" "n/a" "OpenSSL columns are n/a when skipped"

mkdir "$TMP_ROOT/empty-lib"
assert_exit 0 env OPENSSL_LIBDIR="$TMP_ROOT/empty-lib" "$ROOT/tools/bench-crypto.sh" \
	--sizes 0 --iterations 1000 --repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "openssl: unavailable" "empty OPENSSL_LIBDIR skips OpenSSL"

finish bench-crypto
