#!/bin/sh
. "$(dirname "$0")/lib.sh"

sandbox="$TMP_ROOT/check"
mkdir -p "$sandbox/docker" "$sandbox/parser3/tests/results" "$sandbox/parser3/tests/outputs"
cp "$ROOT/docker/check-tests.sh" "$sandbox/docker/check-tests.sh"
check="$sandbox/docker/check-tests.sh"

results="$sandbox/parser3/tests/results"
outputs="$sandbox/parser3/tests/outputs"
known="$sandbox/known.txt"

run_check() {
	env KNOWN_FAILURES="${1:-}" sh "$check"
}

printf 'ok\n' > "$results/001.processed"
printf 'ok\n' > "$outputs/001.processed"
assert_exit 0 run_check
assert_contains "$LAST_OUTPUT" "tests: OK" "matching output"

rm "$outputs/001.processed"
assert_exit 1 run_check
assert_contains "$LAST_OUTPUT" "FAIL 001 (missing output)" "missing output"

printf 'different\n' > "$outputs/001.processed"
printf '001 known reason\n' > "$known"
assert_exit 0 run_check "$known"
assert_contains "$LAST_OUTPUT" "KNOWN-FAIL 001" "known failure"

printf 'ok\n' > "$outputs/001.processed"
assert_exit 0 run_check "$known"
assert_contains "$LAST_OUTPUT" "FIXED 001" "fixed known failure"

printf 'a b\n' > "$results/001.processed"
printf 'a  b\n' > "$outputs/001.processed"
assert_exit 0 run_check
assert_contains "$LAST_OUTPUT" "tests: OK" "diff -b ignores whitespace"

finish check-tests
