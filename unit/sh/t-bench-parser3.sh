#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

assert_exit 0 "$ROOT/tools/bench-parser3.sh" --help
assert_contains "$LAST_OUTPUT" "--variant" "bench help variants"
assert_contains "$LAST_OUTPUT" "--repeats" "bench help repeats"
assert_contains "$LAST_OUTPUT" "o2:-O2" "bench help default matrix"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --no-such-option
assert_contains "$LAST_OUTPUT" "unknown option" "unknown option rejected"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --repeats 0
assert_contains "$LAST_OUTPUT" "positive" "zero repeats rejected"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --warmup -1
assert_contains "$LAST_OUTPUT" "non-negative" "negative warmup rejected"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --variant broken
assert_contains "$LAST_OUTPUT" "NAME:CXXFLAGS" "broken variant rejected"

assert_exit 1 "$ROOT/tools/bench-parser3.sh" \
	--binary "missing:$TMP_ROOT/no-such-parser3"
assert_contains "$LAST_OUTPUT" "not executable" "missing binary rejected"

assert_exit 1 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$TMP_ROOT/no-such-fixtures" \
	--binary "missing:$TMP_ROOT/no-such-parser3"
assert_contains "$LAST_OUTPUT" "fixtures" "missing fixtures rejected"

fixtures="$TMP_ROOT/fixtures"
mkdir -p "$fixtures"
printf '@conf[filespec]\n' > "$fixtures/auto.p"
printf '@main[]\n' > "$fixtures/compile.html"
printf '@main[]\n' > "$fixtures/runtime.html"
printf '@main[]\n' > "$fixtures/strings.html"
printf '@main[]\n' > "$fixtures/alloc.html"
printf '@main[]\n' > "$fixtures/hash.html"
printf '@main[]\n' > "$fixtures/hash-adv.html"
printf '@main[]\n' > "$fixtures/hash-form.html"
printf '@main[]\n' > "$fixtures/classes.html"

fake_bin="$TMP_ROOT/fake-parser3"
cat > "$fake_bin" <<'EOF'
#!/bin/sh
case "$PATH_TRANSLATED" in
	*/compile.html) printf 'BENCH metric_s=0.010\n' ;;
	*/runtime.html) printf 'BENCH metric_s=0.200\n' ;;
	*/strings.html) printf 'BENCH upper=0.300\nBENCH metric_s=0.300\n' ;;
	*/alloc.html) printf 'BENCH gc_off=0.400\nBENCH metric_s=0.400\n' ;;
	*/hash.html) printf 'BENCH hash_insert=0.500\nBENCH metric_s=0.500\n' ;;
	*/hash-adv.html) printf 'BENCH adv_insert=0.600\nBENCH metric_s=0.600\n' ;;
	*/hash-form.html)
		case "$QUERY_STRING" in
			*field0=0*field1999=1999*) ;;
			*) echo "unexpected query string" >&2; exit 1 ;;
		esac
		printf 'BENCH form_refill=0.700\nBENCH metric_s=0.700\n'
		;;
	*/classes.html) printf 'BENCH class_create=0.800\nBENCH metric_s=0.800\n' ;;
	*) echo "unexpected fixture: $PATH_TRANSLATED" >&2; exit 1 ;;
esac
EOF
chmod +x "$fake_bin"

assert_exit 0 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$fixtures" \
	--binary "test:$fake_bin" \
	--repeats 2 --warmup 0
assert_contains "$LAST_OUTPUT" "Parser3 benchmark" "benchmark header"
assert_contains "$LAST_OUTPUT" "variant" "table header"
assert_contains "$LAST_OUTPUT" "metric_ms_median" "median column"
assert_contains "$LAST_OUTPUT" "metric_ms_spread" "spread column"
assert_contains "$LAST_OUTPUT" "wall_ms_median" "wall column"
assert_contains "$LAST_OUTPUT" "cpu_ms_median" "cpu column"
assert_contains "$LAST_OUTPUT" "cpu_ms_spread" "cpu spread column"
assert_contains "$LAST_OUTPUT" "rss_kb_median" "rss column"
assert_contains "$LAST_OUTPUT" "rss_kb_spread" "rss spread column"
assert_contains "$LAST_OUTPUT" "binary_bytes" "binary size column"
assert_contains "$LAST_OUTPUT" "compile" "compile scenario"
assert_contains "$LAST_OUTPUT" "runtime" "runtime scenario"
assert_contains "$LAST_OUTPUT" "strings" "strings scenario"
assert_contains "$LAST_OUTPUT" "alloc" "alloc scenario"
assert_contains "$LAST_OUTPUT" "hash" "hash scenario"
assert_contains "$LAST_OUTPUT" "hash-adv" "hash-adv scenario"
assert_contains "$LAST_OUTPUT" "hash-form" "hash-form scenario"
assert_contains "$LAST_OUTPUT" "classes" "classes scenario"

legacy="$TMP_ROOT/legacy-fixtures"
mkdir -p "$legacy"
printf '@conf[filespec]\n' > "$legacy/auto.p"
printf '@main[]\n' > "$legacy/compile.html"
printf '@main[]\n' > "$legacy/runtime.html"
assert_exit 0 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$legacy" \
	--binary "test:$fake_bin" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "compile" "legacy compile scenario"
assert_contains "$LAST_OUTPUT" "runtime" "legacy runtime scenario"

finish bench-parser3
