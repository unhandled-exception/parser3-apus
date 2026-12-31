#!/bin/sh
. "$(dirname "$0")/lib.sh"

# Fake MinGW environment: validation passes, then the first unpack() must check
# SHA256SUMS before calling tar.
sandbox="$TMP_ROOT/windows-root"
mkdir -p "$sandbox/tools/windows" "$sandbox/tools/apus" "$sandbox/lib_src"
cp "$ROOT/tools/windows/build.sh" "$ROOT/tools/windows/copy-parser3.sh" "$sandbox/tools/windows/"
cp "$ROOT/tools/apus/version.sh" "$ROOT/tools/apus/vendored.sh" \
	"$ROOT/tools/apus/lto.sh" "$ROOT/tools/apus/openssl-flags.txt" \
	"$sandbox/tools/apus/"
: > "$sandbox/lib_src/libatomic_ops-7.10.0.tar.gz"
: > "$sandbox/lib_src/gc-8.2.12.tar.gz"
: > "$sandbox/lib_src/rabbitmq-c-0.17.0.tar.gz"

prefix="$TMP_ROOT/mingw-prefix"
mkdir -p "$prefix/bin" "$prefix/include/libxml2/libxml" \
	"$prefix/include/libxslt" "$prefix/include/hiredis"
: > "$prefix/bin/gcc"
chmod +x "$prefix/bin/gcc"
: > "$prefix/include/pcre2.h"
: > "$prefix/include/libxml2/libxml/parser.h"
: > "$prefix/include/libxslt/xslt.h"
: > "$prefix/include/hiredis/hiredis.h"

fakebin="$TMP_ROOT/windows-fakebin"
mkdir -p "$fakebin"
cat > "$fakebin/gcc" <<'EOF'
#!/bin/sh
if [ "${1-}" = "-dumpmachine" ]; then
	echo x86_64-w64-mingw32
fi
exit 0
EOF
for tool in g++ cmake; do
	cat > "$fakebin/$tool" <<'EOF'
#!/bin/sh
exit 0
EOF
done
cat > "$fakebin/tar" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$TAR_LOG"
exit 1
EOF
chmod +x "$fakebin/gcc" "$fakebin/g++" "$fakebin/cmake" "$fakebin/tar"

tar_log="$TMP_ROOT/windows-tar.log"
: > "$tar_log"
run_windows_build() {
	assert_exit 1 env PATH="$fakebin:$PATH" JOBS=1 \
		MINGW_PREFIX="$prefix" \
		APUS_WINDOWS_BUILD="$sandbox/build/windows" \
		TAR_LOG="$tar_log" \
		sh "$sandbox/tools/windows/build.sh"
}

run_windows_build
assert_contains "$LAST_OUTPUT" "SHA256SUMS" "missing SHA256SUMS rejected"
assert_eq "$(cat "$tar_log")" "" "tar not called without SHA256SUMS"

printf '0000000000000000000000000000000000000000000000000000000000000000  libatomic_ops-7.10.0.tar.gz\n' > "$sandbox/lib_src/SHA256SUMS"
run_windows_build
assert_contains "$LAST_OUTPUT" "checksum mismatch for libatomic_ops-7.10.0.tar.gz" "checksum mismatch rejected"
assert_eq "$(cat "$tar_log")" "" "tar not called after checksum mismatch"
assert_contains "$LAST_OUTPUT" "windows build:" "error names the script"

checksum() {
	sh -c 'ROOT=$1; die() { echo "$*" >&2; exit 1; }; . "$1/tools/apus/version.sh"; . "$1/tools/apus/vendored.sh"; apus_sha256_file "$1/lib_src/$2"' sh "$sandbox" "$1"
}

# A matching checksum reaches tar; a later mismatch in the same unpack call
# fails before any archive is extracted.
atomic_sum=$(checksum libatomic_ops-7.10.0.tar.gz)
printf '%s  libatomic_ops-7.10.0.tar.gz\n0000000000000000000000000000000000000000000000000000000000000000  gc-8.2.12.tar.gz\n' "$atomic_sum" > "$sandbox/lib_src/SHA256SUMS"
run_windows_build
assert_contains "$LAST_OUTPUT" "checksum mismatch for gc-8.2.12.tar.gz" "later archive mismatch rejected"
assert_eq "$(cat "$tar_log")" "" "tar not called before all archives verified"

gc_sum=$(checksum gc-8.2.12.tar.gz)
printf '%s  libatomic_ops-7.10.0.tar.gz\n%s  gc-8.2.12.tar.gz\n' "$atomic_sum" "$gc_sum" > "$sandbox/lib_src/SHA256SUMS"
run_windows_build
assert_contains "$LAST_OUTPUT" "unpacking libatomic_ops-7.10.0.tar.gz" "tar called after checksum verification"
assert_contains "$(cat "$tar_log")" "libatomic_ops-7.10.0.tar.gz" "tar received the archive"

# gc is skipped when libgc.a already exists; unpacking rabbitmq-c must verify
# its checksum too before calling tar.
mkdir -p "$sandbox/build/windows/lib/gc/lib"
: > "$sandbox/build/windows/lib/gc/lib/libgc.a"
: > "$tar_log"
printf '%s  libatomic_ops-7.10.0.tar.gz\n%s  gc-8.2.12.tar.gz\n' "$atomic_sum" "$gc_sum" > "$sandbox/lib_src/SHA256SUMS"
run_windows_build
assert_contains "$LAST_OUTPUT" "no checksum for rabbitmq-c-0.17.0.tar.gz" "rabbitmq-c checksum required"
assert_eq "$(cat "$tar_log")" "" "tar not called without rabbitmq-c checksum"

finish windows-build
