#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

assert_exit 0 "$ROOT/tools/bench-parser3.sh" --help
assert_contains "$LAST_OUTPUT" "--variant" "bench help variants"
assert_contains "$LAST_OUTPUT" "--scenario" "bench help scenarios"
assert_contains "$LAST_OUTPUT" "--repeats" "bench help repeats"
assert_contains "$LAST_OUTPUT" "named metrics" "bench help metrics"
assert_contains "$LAST_OUTPUT" "o2:-O2" "bench help default matrix"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --no-such-option
assert_contains "$LAST_OUTPUT" "unknown option" "unknown option rejected"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --repeats 0
assert_contains "$LAST_OUTPUT" "positive" "zero repeats rejected"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --warmup -1
assert_contains "$LAST_OUTPUT" "non-negative" "negative warmup rejected"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --variant broken
assert_contains "$LAST_OUTPUT" "NAME:CXXFLAGS" "broken variant rejected"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --scenario
assert_contains "$LAST_OUTPUT" "--scenario requires a value" "empty scenario rejected"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --scenario ../render
assert_contains "$LAST_OUTPUT" "invalid scenario name" "path scenario rejected"

assert_exit 2 "$ROOT/tools/bench-parser3.sh" --scenario runtime --scenario runtime \
	--binary "missing:$TMP_ROOT/no-such-parser3"
assert_contains "$LAST_OUTPUT" "duplicate scenario" "duplicate scenario rejected"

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
for scenario in compile runtime strings alloc compact data render; do
	printf '@main[]\n' > "$fixtures/$scenario.html"
done

fake_bin="$TMP_ROOT/fake-parser3"
cat > "$fake_bin" <<'EOF'
#!/bin/sh
case "$PATH_TRANSLATED" in
	*/compile.html) printf 'BENCH metric_s=0.010\n' ;;
	*/runtime.html) printf 'BENCH metric_s=0.200 total=42\n' ;;
	*/strings.html) printf 'BENCH upper=0.300\nBENCH metric_s=0.300\n' ;;
	*/alloc.html) printf 'BENCH gc_off=0.400\nBENCH metric_s=0.400\n' ;;
	*/compact.html) printf 'BENCH compact_pause=0.050\nBENCH metric_s=0.450\n' ;;
	*/data.html) printf 'BENCH data_split=0.100\nBENCH metric_s=0.500\n' ;;
	*/render.html) printf 'BENCH render_html=0.600\nBENCH metric_s=0.600\n' ;;
	*) echo "unexpected fixture: $PATH_TRANSLATED" >&2; exit 1 ;;
esac
EOF
chmod +x "$fake_bin"

assert_exit 0 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$fixtures" \
	--binary "test:$fake_bin" \
	--repeats 2 --warmup 0
assert_contains "$LAST_OUTPUT" "Parser3 benchmark" "benchmark header"
assert_contains "$LAST_OUTPUT" "scenarios: compile runtime alloc compact data render strings" "default scenario discovery"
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
assert_contains "$LAST_OUTPUT" "render" "render scenario"
assert_contains "$LAST_OUTPUT" "data" "data scenario"
assert_contains "$LAST_OUTPUT" "compact" "compact scenario"
assert_contains "$LAST_OUTPUT" "=== named metrics ===" "named metrics table"
assert_contains "$LAST_OUTPUT" "value_median" "named metrics median column"
assert_contains "$LAST_OUTPUT" "upper" "strings group metric"
assert_contains "$LAST_OUTPUT" "$(printf 'test\tstrings\tupper\t0.300000\t0.000000')" "named metric median and spread"
assert_contains "$LAST_OUTPUT" "compact_pause" "compact pause metric"

assert_exit 0 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$fixtures" \
	--scenario=runtime \
	--binary "test:$fake_bin" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "scenarios: runtime" "selected scenario line"
case "$LAST_OUTPUT" in
	*"measuring test / compile"*)
		fail "selected scenario run measured compile: $LAST_OUTPUT"
		;;
esac

assert_exit 1 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$fixtures" \
	--scenario missing \
	--binary "test:$fake_bin" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "has no scenario 'missing'" "unknown scenario rejected"

bad="$TMP_ROOT/bad-fixtures"
mkdir -p "$bad"
printf '@conf[filespec]\n' > "$bad/auto.p"
printf '@main[]\n' > "$bad/compile.html"
printf '@main[]\n' > "$bad/runtime.html"
printf '@main[]\n' > "$bad/bad.html"
cat > "$TMP_ROOT/bad-parser3" <<'EOF'
#!/bin/sh
case "$PATH_TRANSLATED" in
	*/compile.html|*/runtime.html) printf 'BENCH metric_s=0.010\n' ;;
	*/bad.html) printf 'BENCH broken=not-a-number\nBENCH metric_s=0.020\n' ;;
	*) exit 1 ;;
esac
EOF
chmod +x "$TMP_ROOT/bad-parser3"
assert_exit 1 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$bad" \
	--binary "test:$TMP_ROOT/bad-parser3" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "invalid BENCH metric" "invalid named metric rejected"

key_bad="$TMP_ROOT/key-fixtures"
mkdir -p "$key_bad"
printf '@conf[filespec]\n' > "$key_bad/auto.p"
printf '@main[]\n' > "$key_bad/compile.html"
printf '@main[]\n' > "$key_bad/runtime.html"
printf '@main[]\n' > "$key_bad/key.html"
cat > "$TMP_ROOT/key-parser3" <<'EOF'
#!/bin/sh
case "$PATH_TRANSLATED" in
	*/compile.html|*/runtime.html) printf 'BENCH metric_s=0.010\n' ;;
	*/key.html) printf 'BENCH bad-key=1\nBENCH metric_s=0.020\n' ;;
	*) exit 1 ;;
esac
EOF
chmod +x "$TMP_ROOT/key-parser3"
assert_exit 1 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$key_bad" \
	--binary "test:$TMP_ROOT/key-parser3" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "invalid BENCH metric" "invalid named metric name rejected"

dup_bad="$TMP_ROOT/dup-fixtures"
mkdir -p "$dup_bad"
printf '@conf[filespec]\n' > "$dup_bad/auto.p"
printf '@main[]\n' > "$dup_bad/compile.html"
printf '@main[]\n' > "$dup_bad/runtime.html"
printf '@main[]\n' > "$dup_bad/dup.html"
cat > "$TMP_ROOT/dup-parser3" <<'EOF'
#!/bin/sh
case "$PATH_TRANSLATED" in
	*/compile.html|*/runtime.html) printf 'BENCH metric_s=0.010\n' ;;
	*/dup.html) printf 'BENCH dup=0.1\nBENCH dup=0.2\nBENCH metric_s=0.020\n' ;;
	*) exit 1 ;;
esac
EOF
chmod +x "$TMP_ROOT/dup-parser3"
assert_exit 1 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$dup_bad" \
	--binary "test:$TMP_ROOT/dup-parser3" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "duplicate BENCH metric" "duplicate named metric rejected"

flaky="$TMP_ROOT/flaky-fixtures"
mkdir -p "$flaky"
printf '@conf[filespec]\n' > "$flaky/auto.p"
printf '@main[]\n' > "$flaky/compile.html"
printf '@main[]\n' > "$flaky/runtime.html"
printf '@main[]\n' > "$flaky/flaky.html"
flaky_count="$TMP_ROOT/flaky-count"
rm -f "$flaky_count"
cat > "$TMP_ROOT/flaky-parser3" <<EOF
#!/bin/sh
case "\$PATH_TRANSLATED" in
	*/compile.html|*/runtime.html) printf 'BENCH metric_s=0.010\n' ;;
	*/flaky.html)
		n=0
		[ -f "$flaky_count" ] && n=\$(cat "$flaky_count")
		echo \$((n+1)) > "$flaky_count"
		if [ "\$n" -eq 0 ]; then
			printf 'BENCH metric_s=0.020\nBENCH first=1\n'
		else
			printf 'BENCH metric_s=0.020\nBENCH second=1\n'
		fi
		;;
	*) exit 1 ;;
esac
EOF
chmod +x "$TMP_ROOT/flaky-parser3"
assert_exit 1 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$flaky" \
	--binary "test:$TMP_ROOT/flaky-parser3" \
	--repeats 2 --warmup 0
assert_contains "$LAST_OUTPUT" "named metrics differ between repeats" "inconsistent repeat metrics rejected"

bad_name="$TMP_ROOT/bad-name-fixtures"
mkdir -p "$bad_name"
printf '@conf[filespec]\n' > "$bad_name/auto.p"
printf '@main[]\n' > "$bad_name/compile.html"
printf '@main[]\n' > "$bad_name/runtime.html"
printf '@main[]\n' > "$bad_name/bad name.html"
assert_exit 2 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$bad_name" \
	--binary "test:$fake_bin" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "invalid scenario name" "invalid discovered scenario name rejected"

libbin="$TMP_ROOT/libbin"
mkdir -p "$libbin/lib"
printf 'marker\n' > "$libbin/lib/marker"
cat > "$libbin/parser3" <<'EOF'
#!/bin/sh
[ -f "$(dirname "$0")/lib/marker" ] || {
	echo "missing runtime library" >&2
	exit 9
}
case "$PATH_TRANSLATED" in
	*/compile.html) printf 'BENCH metric_s=0.010\n' ;;
	*/runtime.html) printf 'BENCH metric_s=0.020\n' ;;
	*) exit 1 ;;
esac
EOF
chmod +x "$libbin/parser3"
assert_exit 0 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$fixtures" \
	--scenario compile --scenario runtime \
	--binary "libtest:$libbin/parser3" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "runtime" "external binary receives sibling lib"

malformed="$TMP_ROOT/malformed-fixtures"
mkdir -p "$malformed"
printf '@conf[filespec]\n' > "$malformed/auto.p"
for name in compile runtime nometric badmetric emptybench; do
	printf '@main[]\n' > "$malformed/$name.html"
done
cat > "$TMP_ROOT/malformed-parser3" <<'EOF'
#!/bin/sh
case "$PATH_TRANSLATED" in
	*/compile.html|*/runtime.html) printf 'BENCH metric_s=0.010\n' ;;
	*/nometric.html) printf 'BENCH foo=1\n' ;;
	*/badmetric.html) printf 'BENCH metric_s=abc\n' ;;
	*/emptybench.html) printf 'BENCH\n' ;;
	*) exit 1 ;;
esac
EOF
chmod +x "$TMP_ROOT/malformed-parser3"
assert_exit 1 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$malformed" --scenario nometric \
	--binary "test:$TMP_ROOT/malformed-parser3" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "produced no BENCH metric_s" "missing metric_s rejected"
assert_exit 1 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$malformed" --scenario badmetric \
	--binary "test:$TMP_ROOT/malformed-parser3" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "invalid BENCH metric" "non-numeric metric_s rejected"
assert_exit 1 "$ROOT/tools/bench-parser3.sh" \
	--fixtures "$malformed" --scenario emptybench \
	--binary "test:$TMP_ROOT/malformed-parser3" \
	--repeats 1 --warmup 0
assert_contains "$LAST_OUTPUT" "invalid BENCH metric" "empty BENCH line rejected"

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
