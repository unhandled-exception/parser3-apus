#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

. "$ROOT/tools/apus/hardening.sh"

# Fake compiler: fails when any argument matches $2; otherwise writes an
# object file containing $3, which the FORTIFY probe greps for *_chk.
make_fake() {
	name=$1
	reject=$2
	symbol=$3
	log_file=${4-}
	log_line=
	if [ -n "$log_file" ]; then
		log_line="printf '%s\\n' \"\$@\" > \"$log_file\""
	fi
	path="$TMP_ROOT/$name"
	cat > "$path" <<EOF
#!/bin/sh
$log_line
for arg in "\$@"; do
	case "\$arg" in
		$reject) exit 1 ;;
	esac
done
out=
prev=
for arg in "\$@"; do
	if [ "\$prev" = -o ]; then out=\$arg; fi
	prev=\$arg
done
[ -n "\$out" ] || exit 1
printf '%s\n' '$symbol' > "\$out"
EOF
	chmod +x "$path"
}

make_fake fake-ok '--never-match--' '__snprintf_chk'
make_fake fake-no3 '-D_FORTIFY_SOURCE=3' '__snprintf_chk'
make_fake fake-none '-D_FORTIFY_SOURCE=*' '__snprintf_chk'
make_fake fake-nochk '--never-match--' 'nothing'
make_fake fake-stack '--never-match--' '__stack_chk_fail'
make_fake fake-o0 '-O0' '__snprintf_chk'

# fake-log records its arguments to verify which flags reach the probe.
fake_log="$TMP_ROOT/cc.log"
make_fake fake-log '--never-match--' '__snprintf_chk' "$fake_log"

resolve_out="$TMP_ROOT/resolve.out"
resolve_err="$TMP_ROOT/resolve.err"

run_resolve() {
	_run_os=$1
	_run_cc=$2
	resolve_status=0
	CC="$_run_cc" resolve_hardening_flags "$_run_os" >"$resolve_out" 2>"$resolve_err" || resolve_status=$?
	resolve_stderr=$(cat "$resolve_err")
}

# Linux, compiler accepts FORTIFY_SOURCE=3 and emits a fortified call.
run_resolve Linux "$TMP_ROOT/fake-ok"
assert_eq "$resolve_status" 0 "linux/ok status"
assert_eq "$HARDENING_CFLAGS" "-D_FORTIFY_SOURCE=3 -fstack-protector-strong" "linux/ok cflags"
assert_eq "$HARDENING_LDFLAGS" "-Wl,-z,relro,-z,now" "linux/ok ldflags"
assert_eq "$HARDENING_SUMMARY" "-D_FORTIFY_SOURCE=3 -fstack-protector-strong / -Wl,-z,relro,-z,now" "linux/ok summary"
assert_eq "$resolve_stderr" "" "linux/ok silent"

# Linux, compiler rejects FORTIFY_SOURCE=3: fall back to =2.
run_resolve Linux "$TMP_ROOT/fake-no3"
assert_eq "$resolve_status" 0 "linux/no3 status"
assert_eq "$HARDENING_CFLAGS" "-D_FORTIFY_SOURCE=2 -fstack-protector-strong" "linux/no3 cflags"
assert_eq "$resolve_stderr" "" "linux/no3 silent"

# Linux, compiler rejects both levels: keep the rest, warn, do not fail.
run_resolve Linux "$TMP_ROOT/fake-none"
assert_eq "$resolve_status" 0 "linux/none status"
assert_eq "$HARDENING_CFLAGS" "-fstack-protector-strong" "linux/none cflags"
assert_eq "$HARDENING_LDFLAGS" "-Wl,-z,relro,-z,now" "linux/none ldflags"
assert_eq "$HARDENING_SUMMARY" "-fstack-protector-strong / -Wl,-z,relro,-z,now" "linux/none summary"
assert_contains "$resolve_stderr" "FORTIFY_SOURCE disabled" "linux/none warning"

# Linux, the flag is accepted but no fortified call appears in the object.
run_resolve Linux "$TMP_ROOT/fake-nochk"
assert_eq "$resolve_status" 0 "linux/nochk status"
assert_eq "$HARDENING_CFLAGS" "-fstack-protector-strong" "linux/nochk cflags"
assert_contains "$resolve_stderr" "FORTIFY_SOURCE disabled" "linux/nochk warning"

# Linux, a stack-protector symbol (__stack_chk_fail) is not a fortified call.
run_resolve Linux "$TMP_ROOT/fake-stack"
assert_eq "$resolve_status" 0 "linux/stack status"
assert_eq "$HARDENING_CFLAGS" "-fstack-protector-strong" "linux/stack cflags"
assert_contains "$resolve_stderr" "FORTIFY_SOURCE disabled" "linux/stack warning"

# Linux, a probe directory cannot be created: disable FORTIFY, report the cause.
saved_tmpdir=${TMPDIR-}
TMPDIR="$TMP_ROOT/missing/probe"
export TMPDIR
run_resolve Linux "$TMP_ROOT/fake-ok"
if [ -n "$saved_tmpdir" ]; then
	TMPDIR=$saved_tmpdir
else
	unset TMPDIR
fi
assert_eq "$resolve_status" 0 "linux/mktemp status"
assert_eq "$HARDENING_CFLAGS" "-fstack-protector-strong" "linux/mktemp cflags"
assert_contains "$resolve_stderr" "probe directory" "linux/mktemp warning"

# Linux, real CFLAGS (-O0) reach the probe and disable FORTIFY.
CFLAGS="-O0"
run_resolve Linux "$TMP_ROOT/fake-o0"
CFLAGS=
assert_eq "$HARDENING_CFLAGS" "-fstack-protector-strong" "linux/-O0 cflags"
assert_contains "$resolve_stderr" "FORTIFY_SOURCE disabled" "linux/-O0 warning"

# Linux, build CFLAGS are passed to the probe (the default is -g -O2).
CFLAGS="-O3 -g"
run_resolve Linux "$TMP_ROOT/fake-log"
CFLAGS=
assert_contains "$(cat "$fake_log")" "-O3" "probe gets CFLAGS"
assert_contains "$(cat "$fake_log")" "-g" "probe gets CFLAGS debug"
assert_contains "$(cat "$fake_log")" "-D_FORTIFY_SOURCE=3" "probe gets FORTIFY level"
rm -f "$fake_log"
run_resolve Linux "$TMP_ROOT/fake-log"
assert_contains "$(cat "$fake_log")" "-g" "probe default CFLAGS"
assert_contains "$(cat "$fake_log")" "-O2" "probe default optimization"

# macOS: stack protector only, no probe, no linker flags.
rm -f "$fake_log"
run_resolve Darwin "$TMP_ROOT/fake-log"
assert_eq "$resolve_status" 0 "darwin status"
assert_eq "$HARDENING_CFLAGS" "-fstack-protector-strong" "darwin cflags"
assert_eq "$HARDENING_LDFLAGS" "" "darwin ldflags"
assert_eq "$HARDENING_SUMMARY" "-fstack-protector-strong" "darwin summary"
assert_eq "$resolve_stderr" "" "darwin silent"
[ ! -f "$fake_log" ] || fail "darwin must not run the FORTIFY probe"

# Other platforms get nothing.
run_resolve FreeBSD "$TMP_ROOT/fake-log"
assert_eq "$HARDENING_CFLAGS" "" "freebsd cflags"
assert_eq "$HARDENING_LDFLAGS" "" "freebsd ldflags"
assert_eq "$HARDENING_SUMMARY" "none" "freebsd summary"
[ ! -f "$fake_log" ] || fail "freebsd must not run the FORTIFY probe"

# Sandbox copy of the harness: --print-config stays unchanged and does not
# probe; a real build prints the chosen hardening set before failing on the
# missing sources.
sandbox="$TMP_ROOT/repo"
mkdir -p "$sandbox/tools" "$sandbox/lib_src"
cp "$ROOT/apus" "$sandbox/apus"
cp -R "$ROOT/tools/apus" "$sandbox/tools/apus"
cp "$ROOT/VERSION" "$sandbox/VERSION"
for archive in "$ROOT"/lib_src/openssl-*.tar.gz "$ROOT"/lib_src/gost-engine-*.tar.gz; do
	: > "$sandbox/lib_src/${archive##*/}"
done
openssl_version=$(for archive in "$ROOT"/lib_src/openssl-*.tar.gz; do
	name=${archive##*/}
	name=${name#openssl-}
	printf '%s' "${name%.tar.gz}"
done)
gost_engine_version=$(for archive in "$ROOT"/lib_src/gost-engine-*.tar.gz; do
	name=${archive##*/}
	name=${name#gost-engine-}
	printf '%s' "${name%.tar.gz}"
done)
expected_config=$(printf 'build: \nopenssl: %s\ngost-engine: %s' \
	"$openssl_version" "$gost_engine_version")

assert_exit 0 env CC="$TMP_ROOT/fake-none" "$sandbox/apus" build --print-config
assert_eq "$LAST_OUTPUT" "$expected_config" "print-config unchanged without probe"

assert_exit 1 env CC="$TMP_ROOT/fake-none" "$sandbox/apus" build
assert_contains "$LAST_OUTPUT" "hardening: " "build prints hardening set"
assert_contains "$LAST_OUTPUT" "lib_src/SHA256SUMS" "build stops at missing sources"

finish hardening
