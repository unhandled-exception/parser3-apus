#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

unset APUS_BUILD_OPTIONS

assert_exit 0 "$ROOT/apus" build --help
assert_contains "$LAST_OUTPUT" "--print-config" "build help"
assert_contains "$LAST_OUTPUT" "--with-system-openssl" "openssl option help"

assert_exit 0 "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "build: " "empty profile"

assert_exit 0 env APUS_BUILD_OPTIONS=--strip "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "build: --strip" "explicit profile"

assert_exit 0 "$ROOT/apus" build --with-system-openssl --print-config
assert_eq "$LAST_OUTPUT" "build: --with-system-openssl" "openssl profile"

assert_exit 0 "$ROOT/apus" build --with-system-openssl --strip --with-redis --print-config
assert_eq "$LAST_OUTPUT" "build: --strip --with-redis --with-system-openssl" "openssl canonical order"

assert_exit 1 "$ROOT/apus" build --with-openssl
assert_contains "$LAST_OUTPUT" "--with-system-openssl" "vendored openssl rejected"

assert_exit 1 "$ROOT/apus" build --with-openssl=/tmp
assert_contains "$LAST_OUTPUT" "--with-system-openssl" "vendored openssl dir rejected"

assert_exit 1 "$ROOT/apus" build --with-system-openssl=/tmp
assert_contains "$LAST_OUTPUT" "does not take a value" "openssl value rejected"

assert_exit 0 "$ROOT/apus" build --no-such-flag --print-config
assert_eq "$LAST_OUTPUT" "build: " "unknown flags are passed through"

assert_exit 1 "$ROOT/apus" build --with-apache
assert_contains "$LAST_OUTPUT" "not supported" "apache rejected"

assert_exit 1 "$ROOT/apus" build --direct-download
assert_contains "$LAST_OUTPUT" "not supported" "direct download rejected"

assert_exit 1 "$ROOT/apus" build --jobs 0
assert_contains "$LAST_OUTPUT" "--jobs" "jobs rejected"

assert_exit 1 "$ROOT/apus" build --prefix relative
assert_contains "$LAST_OUTPUT" "absolute" "relative prefix rejected"

assert_exit 1 "$ROOT/apus" build --sysconfdir=/tmp
assert_contains "$LAST_OUTPUT" "managed by apus build" "managed option rejected"

finish build
