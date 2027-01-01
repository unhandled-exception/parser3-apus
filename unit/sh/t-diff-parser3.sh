#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

assert_exit 0 "$ROOT/tools/diff-parser3.py" --help
assert_contains "$LAST_OUTPUT" "diff-parser3.py" "diff help program"
assert_contains "$LAST_OUTPUT" "--base" "diff help base"
assert_contains "$LAST_OUTPUT" "--current" "diff help current"
assert_contains "$LAST_OUTPUT" "--sanitizer" "diff help sanitizer"

assert_exit 2 "$ROOT/tools/diff-parser3.py" --base /bin/true --current /bin/true --no-such-option
assert_contains "$LAST_OUTPUT" "unrecognized arguments" "unknown option rejected"

assert_exit 2 "$ROOT/tools/diff-parser3.py" --base "$ROOT/bin/parser3"
assert_contains "$LAST_OUTPUT" "--current" "required current rejected"

fake_lib="$TMP_ROOT/fake-lib.sh"
cat > "$fake_lib" <<'EOF'
print_common() {
	_demo=${1:-QQ==}
	_oracle=${2:-Jmx0O2EmZ3Q7}
	printf '%s\n' \
		'Set-Cookie: diff0=abc; path=/' \
		'Set-Cookie: diff1=%20; path=/' \
		'Set-Cookie: diff2=%u041F; path=/' \
		'Content-Type: text/html' \
		'' \
		'RESULT	meta.protocol	B64:NzY3|' \
		'RESULT	err_invalid_taint.err.type	B64:cGFyc2VyLnJ1bnRpbWU=|' \
		'RESULT	err_invalid_taint.err.comment	B64:aW52YWxpZCB0YWludCBsYW5ndWFnZQ==|' \
		'RESULT	err_taint_ctor.err.type	B64:cGFyc2VyLnJ1bnRpbWU=|' \
		'RESULT	err_taint_ctor.err.comment	B64:aW52YWxpZCB0YWludCBsYW5ndWFnZQ==|' \
		'RESULT	err_unknown_charset.err.type	B64:cGFyc2VyLnJ1bnRpbWU=|' \
		'RESULT	err_unknown_charset.err.comment	B64:dW5rbm93biBjaGFyc2V0|' \
		'RESULT	err_sql_no_conn.err.type	B64:|' \
		'RESULT	err_sql_no_conn.err.comment	B64:dW50YWludCBpbiBTUUwgbGFuZ3VhZ2UgZmFpbGVkIC0gbm8gY29ubmVjdGlvbiBzcGVjaWZpZWQ=|' \
		'RESULT	err_base64_nul.err.type	B64:cGFyc2VyLnJ1bnRpbWU=|' \
		'RESULT	err_base64_nul.err.comment	B64:SW52YWxpZCBceDAwIGNoYXJhY3RlciBmb3VuZCB3aGlsZSBkZWNvZGluZyB0byBzdHJpbmc=|' \
		'RESULT	err_unescape_mode.err.type	B64:cGFyc2VyLnJ1bnRpbWU=|' \
		'RESULT	err_unescape_mode.err.comment	B64:aXMgYW4gaW52YWxpZCBtb2RlLCBtdXN0IGJlIGVpdGhlciAnanMnIG9yICd1cmkn|'
	printf 'RESULT\tdemo\tB64:%s|\n' "$_demo"
	printf 'ORACLE\tprobe\thtml\tB64:PGE+\tOK\tB64:%s\tB64:|\n' "$_oracle"
	printf 'ORACLE\tsqlprobe\tsql\tB64:YSdi\tOK\tB64:YScnYg==\tB64:|\n'
}
EOF

make_fake() {
	_path=$1
	_demo=$2
	_oracle=$3
	cat > "$_path" <<EOF
#!/bin/sh
. "$fake_lib"
print_common "$_demo" "$_oracle"
EOF
	chmod +x "$_path"
}

fake_ok="$TMP_ROOT/fake-ok"
make_fake "$fake_ok" "QQ==" "Jmx0O2EmZ3Q7"

assert_exit 2 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_ok" --current "$fake_ok" --random-cases -1
assert_contains "$LAST_OUTPUT" "non-negative" "negative random cases rejected"

assert_exit 2 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_ok" --current "$fake_ok" --timeout 0
assert_contains "$LAST_OUTPUT" "positive" "zero timeout rejected"

assert_exit 2 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_ok" --current "$TMP_ROOT/no-such-parser3" --random-cases 0
assert_contains "$LAST_OUTPUT" "not executable" "missing binary rejected"

assert_exit 0 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_ok" --current "$fake_ok" \
	--seed 767 --random-cases 0 --timeout 10 --memory-mb 512 \
	--report "$TMP_ROOT/report.txt"
assert_contains "$LAST_OUTPUT" "diff-parser3: differential harness" "report header"
assert_contains "$LAST_OUTPUT" "seed: 767" "report seed"
assert_contains "$LAST_OUTPUT" "corpus: 24 inputs (24 fixed, 0 random)" "report corpus"
assert_contains "$LAST_OUTPUT" "memory_mb: 512" "report memory limit"
assert_contains "$LAST_OUTPUT" "differential: OK" "equal binaries pass differential"
assert_contains "$LAST_OUTPUT" "security-oracle: OK" "small valid oracle sample passes"
assert_contains "$LAST_OUTPUT" "sanitizer-check: OK" "sanitizer check off passes"
assert_contains "$LAST_OUTPUT" "path-modes: none min default max" "path modes listed"
[ -f "$TMP_ROOT/report.txt" ] || fail "report file was not written"

first_report=$(cat "$TMP_ROOT/report.txt")
assert_exit 0 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_ok" --current "$fake_ok" \
	--seed 767 --random-cases 0 --timeout 10 --memory-mb 512 \
	--report "$TMP_ROOT/report2.txt"
assert_eq "$(cat "$TMP_ROOT/report2.txt")" "$first_report" "report is deterministic"

assert_exit 0 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_ok" --current "$fake_ok" --random-cases 0 --timeout 10 --memory-mb 0
assert_contains "$LAST_OUTPUT" "memory_mb: 0" "unlimited memory accepted"

fake_diff="$TMP_ROOT/fake-diff"
make_fake "$fake_diff" "Qg==" "Jmx0O2EmZ3Q7"

assert_exit 1 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_ok" --current "$fake_diff" --random-cases 0 --timeout 10 \
	--repro-dir "$TMP_ROOT/repro-diff"
assert_contains "$LAST_OUTPUT" "differential: FAIL" "different stdout fails differential"
assert_contains "$LAST_OUTPUT" "result demo differs" "result difference reported"
assert_contains "$LAST_OUTPUT" "repro_dir:" "repro directory reported"
[ -f "$TMP_ROOT/repro-diff/diff-demo/summary.txt" ] || fail "divergence repro was not saved"
assert_contains "$(cat "$TMP_ROOT/repro-diff/diff-demo/summary.txt")" "base:" "repro contains base value"

fake_id_base="$TMP_ROOT/fake-id-base"
fake_id_cur="$TMP_ROOT/fake-id-cur"
cat > "$fake_id_base" <<EOF
#!/bin/sh
. "$fake_lib"
print_common "QQ==" "Jmx0O2EmZ3Q7"
printf 'RESULT\t0003_ops_len\tB64:QQ==|\n'
printf 'RESULT\t0000_ops_len\tB64:QQ==|\n'
EOF
cat > "$fake_id_cur" <<EOF
#!/bin/sh
. "$fake_lib"
print_common "QQ==" "Jmx0O2EmZ3Q7"
printf 'RESULT\t0003_ops_len\tB64:Qg==|\n'
printf 'RESULT\t0000_ops_len\tB64:Qg==|\n'
EOF
chmod +x "$fake_id_base" "$fake_id_cur"

assert_exit 1 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_id_base" --current "$fake_id_cur" --random-cases 0 --timeout 10 \
	--repro-dir "$TMP_ROOT/repro-min"
assert_contains "$LAST_OUTPUT" "result 0003_ops_len differs" "tagged divergence reported"
[ -f "$TMP_ROOT/repro-min/diff-0003_ops_len/summary.txt" ] || fail "tagged divergence repro was not saved"
min_bytes=$(wc -c < "$TMP_ROOT/repro-min/diff-0003_ops_len/input.bin" | tr -d ' ')
[ "$min_bytes" -lt 19 ] || fail "tagged divergence input was not minimized: $min_bytes bytes"

fake_path_base="$TMP_ROOT/fake-path-base"
fake_path_cur="$TMP_ROOT/fake-path-cur"
cat > "$fake_path_base" <<EOF
#!/bin/sh
. "$fake_lib"
print_common "QQ==" "Jmx0O2EmZ3Q7"
printf 'RESULT\tpath_0003_len\tB64:QQ==|\n'
printf 'RESULT\tpath_0000_len\tB64:QQ==|\n'
EOF
cat > "$fake_path_cur" <<EOF
#!/bin/sh
. "$fake_lib"
print_common "QQ==" "Jmx0O2EmZ3Q7"
printf 'RESULT\tpath_0003_len\tB64:Qg==|\n'
printf 'RESULT\tpath_0000_len\tB64:Qg==|\n'
EOF
chmod +x "$fake_path_base" "$fake_path_cur"

assert_exit 1 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_path_base" --current "$fake_path_cur" --random-cases 0 --timeout 10 \
	--repro-dir "$TMP_ROOT/repro-path-min"
assert_contains "$LAST_OUTPUT" "paths[none]: result path_0003_len differs" "path-mode tagged divergence reported"
[ -f "$TMP_ROOT/repro-path-min/diff-none-path_0003_len/summary.txt" ] || fail "path-mode divergence repro was not saved"
path_min_bytes=$(wc -c < "$TMP_ROOT/repro-path-min/diff-none-path_0003_len/input.bin" | tr -d ' ')
[ "$path_min_bytes" -lt 19 ] || fail "path-mode divergence input was not minimized: $path_min_bytes bytes"

fake_bad_oracle="$TMP_ROOT/fake-bad-oracle"
make_fake "$fake_bad_oracle" "QQ==" "PGE+"

assert_exit 1 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_bad_oracle" --current "$fake_bad_oracle" --random-cases 0 \
	--timeout 10 --repro-dir "$TMP_ROOT/repro-oracle"
assert_contains "$LAST_OUTPUT" "security-oracle: FINDINGS" "unsafe oracle output fails"
assert_contains "$LAST_OUTPUT" "unsafe html escaping" "oracle explains html finding"
assert_contains "$LAST_OUTPUT" "pre-existing=5" "same baseline finding classified pre-existing"
[ -f "$TMP_ROOT/repro-oracle/oracle-main-probe/summary.txt" ] || fail "oracle repro was not saved"

assert_exit 1 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_ok" --current "$fake_bad_oracle" --random-cases 0 --timeout 10
assert_contains "$LAST_OUTPUT" "security-oracle: FINDINGS" "new oracle finding fails"
assert_contains "$LAST_OUTPUT" "new=5" "new baseline finding is classified new"

fake_matrix="$TMP_ROOT/fake-matrix"
cat > "$fake_matrix" <<EOF
#!/bin/sh
. "$fake_lib"
print_common "QQ==" "Jmx0O2EmZ3Q7"
printf 'ORACLE\tmatrix_0_0_0\thtml\tB64:PGE+\tOK\tB64:PGE+\tB64:|\n'
EOF
chmod +x "$fake_matrix"

assert_exit 1 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_matrix" --current "$fake_matrix" --random-cases 0 --timeout 10
assert_contains "$LAST_OUTPUT" "unsafe html escaping (UTF-8)" "matrix oracle uses source charset validation"
assert_contains "$LAST_OUTPUT" "pre-existing=5" "matrix finding classified pre-existing"

fake_san="$TMP_ROOT/fake-san"
cat > "$fake_san" <<EOF
#!/bin/sh
. "$fake_lib"
print_common "QQ==" "Jmx0O2EmZ3Q7"
printf 'AddressSanitizer: heap-buffer-overflow\n' >&2
EOF
chmod +x "$fake_san"

assert_exit 1 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_ok" --current "$fake_san" --random-cases 0 --timeout 10 --sanitizer
assert_contains "$LAST_OUTPUT" "sanitizer-check: FAIL" "sanitizer diagnostics fail"

fake_san_paths="$TMP_ROOT/fake-san-paths"
cat > "$fake_san_paths" <<EOF
#!/bin/sh
. "$fake_lib"
print_common "QQ==" "Jmx0O2EmZ3Q7"
case "\$SCRIPT_NAME" in
	/paths.html) printf 'AddressSanitizer: heap-buffer-overflow\n' >&2 ;;
esac
EOF
chmod +x "$fake_san_paths"

assert_exit 1 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_san_paths" --current "$fake_san_paths" --random-cases 0 --timeout 10 --sanitizer
assert_contains "$LAST_OUTPUT" "sanitizer-check: FAIL" "sanitizer diagnostics in path modes fail"
assert_contains "$LAST_OUTPUT" "paths[" "path-mode sanitizer diagnostic reported"

fake_timeout="$TMP_ROOT/fake-timeout"
cat > "$fake_timeout" <<'EOF'
#!/bin/sh
sleep 5
EOF
chmod +x "$fake_timeout"

assert_exit 1 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_timeout" --current "$fake_timeout" --random-cases 0 --timeout 0.2
assert_contains "$LAST_OUTPUT" "timed out" "timeout is enforced"

fake_memory="$TMP_ROOT/fake-memory"
cat > "$fake_memory" <<'EOF'
#!/bin/sh
python3 -c 'x = bytearray(64 * 1024 * 1024); import time; time.sleep(5)'
EOF
chmod +x "$fake_memory"

assert_exit 1 "$ROOT/tools/diff-parser3.py" \
	--base "$fake_memory" --current "$fake_memory" --random-cases 0 --timeout 10 --memory-mb 1
assert_contains "$LAST_OUTPUT" "memory limit 1 MiB exceeded" "memory limit is enforced"

finish diff-parser3
