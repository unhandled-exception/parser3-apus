#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

unset PARSER_VERSION_FORK PARSER_VERSION_SUFFIX

base=$(sed -n 's/^AC_INIT(parser,[[:space:]]*\([^)]*\)).*/\1/p' parser3/configure.ac | head -n 1)
fork=$(tr -d '\r\n' < VERSION)
expected="$base-apus-$fork"

assert_exit 2 "$ROOT/apus"
assert_contains "$LAST_OUTPUT" "Usage: apus" "no-args usage"

assert_exit 0 "$ROOT/apus" help
assert_contains "$LAST_OUTPUT" "build" "help build"
assert_contains "$LAST_OUTPUT" "test" "help test"
assert_contains "$LAST_OUTPUT" "version" "help version"

assert_exit 0 "$ROOT/apus" version
assert_eq "${LAST_OUTPUT#apus }" "$expected" "fork version"

assert_exit 0 "$ROOT/apus" --version
assert_eq "${LAST_OUTPUT#apus }" "$expected" "--version"

assert_exit 0 env PARSER_VERSION_FORK=0 "$ROOT/apus" version
assert_eq "${LAST_OUTPUT#apus }" "$base" "upstream version"

assert_exit 0 env PARSER_VERSION_FORK=1 "$ROOT/apus" version
assert_eq "${LAST_OUTPUT#apus }" "$expected" "explicit fork version"

assert_exit 2 "$ROOT/apus" unknown-command
assert_contains "$LAST_OUTPUT" "unknown command" "unknown command"

finish apus
