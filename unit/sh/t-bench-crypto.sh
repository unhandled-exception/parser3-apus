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

finish bench-crypto
