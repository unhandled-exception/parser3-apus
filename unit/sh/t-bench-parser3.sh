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

fake_bin="$TMP_ROOT/fake-parser3"
cat > "$fake_bin" <<'EOF'
#!/bin/sh
case "$PATH_TRANSLATED" in
	*/compile.html) printf 'BENCH metric_s=0.010\n' ;;
	*/runtime.html) printf 'BENCH metric_s=0.200\n' ;;
	*/strings.html) printf 'BENCH upper=0.300\nBENCH metric_s=0.300\n' ;;
	*/alloc.html) printf 'BENCH gc_off=0.400\nBENCH metric_s=0.400\n' ;;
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

# A failed build after a partial replacement of bin/parser3 still restores the
# binary saved before the run.
sandbox="$TMP_ROOT/bench-root"
mkdir -p "$sandbox/tools" "$sandbox/bin"
cp "$ROOT/tools/bench-parser3.sh" "$sandbox/tools/"
printf 'original binary\n' > "$sandbox/bin/parser3"
chmod +x "$sandbox/bin/parser3"
cat > "$sandbox/apus" <<'EOF'
#!/bin/sh
root=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
mkdir -p "$root/bin"
printf 'partial binary\n' > "$root/bin/parser3"
echo "fake build failed" >&2
exit 1
EOF
chmod +x "$sandbox/apus"
assert_exit 1 "$sandbox/tools/bench-parser3.sh" \
	--fixtures "$fixtures" \
	--variant "broken:-O2" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "build failed" "failed build reported"
assert_eq "$(cat "$sandbox/bin/parser3")" "original binary" "original bin/parser3 restored after failed build"

# An early error before the build loop must not remove an existing binary.
assert_exit 1 "$sandbox/tools/bench-parser3.sh" \
	--fixtures "$TMP_ROOT/no-such-fixtures" \
	--variant "broken:-O2" \
	--repeats 1 --warmup 0
assert_eq "$(cat "$sandbox/bin/parser3")" "original binary" "existing bin/parser3 survives early error"

# Without a saved binary, a failed build must not leave a partial bin/parser3.
rm -f "$sandbox/bin/parser3"
assert_exit 1 "$sandbox/tools/bench-parser3.sh" \
	--fixtures "$fixtures" \
	--variant "broken:-O2" \
	--repeats 1 --warmup 0
if [ -e "$sandbox/bin/parser3" ]; then
	fail "partial bin/parser3 left after failed build without saved binary"
fi

finish bench-parser3
