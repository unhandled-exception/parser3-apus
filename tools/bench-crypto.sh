#!/bin/sh
# Build and run the pa_apus_crypto benchmark with system OpenSSL.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$ROOT"
LC_ALL=C
export LC_ALL

usage() {
	cat <<'EOF'
Usage: tools/bench-crypto.sh [bench options ...]

Builds and runs the public pa_apus_crypto benchmark with system
OpenSSL >= 3.0 and prints a table.

Options are passed to unit/bench_apus_crypto:
  --sizes LIST        comma-separated payload sizes in bytes
  --iterations N|auto operations per timed sample
  --repeats N         timed samples per row (median is reported)
  --warmup N          warmup samples per row
  --help              show this help

Environment:
  CC, CXX             compiler commands (defaults: cc, c++)
  OPENSSL_DIR         OpenSSL prefix with include/ and lib/
  OPENSSL_LIBDIR      override the OpenSSL import/library directory
EOF
}

for arg in "$@"; do
	case "$arg" in
		--help|-h)
			usage
			exit 0
			;;
	esac
done

TMP_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/apus-bench.XXXXXX") || exit 1
cleanup() {
	rm -rf "$TMP_ROOT" unit/build-bench-openssl
}
trap cleanup 0

find_crypto_lib() {
	libdir=$1
	for candidate in \
		"$libdir/libcrypto.so" \
		"$libdir/libcrypto.dylib" \
		"$libdir/libcrypto.a" \
		"$libdir/libcrypto.dll.a" \
		"$libdir/libcrypto.tbd"; do
		[ -f "$candidate" ] || continue
		printf '%s\n' "$candidate"
		return 0
	done
	return 1
}

pkg_openssl_ldflags() {
	printf '%s -lcrypto' "$(pkg-config --libs-only-L openssl 2>/dev/null || true)"
}

openssl_available() {
	probe_cflags=
	probe_ldflags=-lcrypto
	if [ -n "${OPENSSL_DIR:-}" ]; then
		[ -f "$OPENSSL_DIR/include/openssl/evp.h" ] || return 1
		probe_cflags="-I$OPENSSL_DIR/include"
	elif command -v pkg-config >/dev/null 2>&1; then
		probe_cflags=$(pkg-config --cflags openssl 2>/dev/null || true)
	fi
	if [ "${OPENSSL_LIBDIR+x}" = x ]; then
		if [ -n "$OPENSSL_LIBDIR" ]; then
			probe_ldflags=$(find_crypto_lib "$OPENSSL_LIBDIR") || return 1
		elif command -v pkg-config >/dev/null 2>&1; then
			probe_ldflags=$(pkg_openssl_ldflags)
		fi
	elif [ -n "${OPENSSL_DIR:-}" ]; then
		probe_ldflags=$(find_crypto_lib "$OPENSSL_DIR/lib") || return 1
	elif command -v pkg-config >/dev/null 2>&1; then
		probe_ldflags=$(pkg_openssl_ldflags)
	fi
	cat > "$TMP_ROOT/openssl_probe.c" <<'EOF'
#include <openssl/evp.h>
#include <openssl/opensslv.h>
#if OPENSSL_VERSION_NUMBER < 0x30000000L
#error OpenSSL 3.0 or newer is required
#endif
int main(void) {
	EVP_CIPHER *cipher = EVP_CIPHER_fetch(0, "AES-256-GCM", 0);
	if(cipher)
		EVP_CIPHER_free(cipher);
	return 0;
}
EOF
	# Intentional word splitting: flags are plain words; CC may carry a compiler name.
	# shellcheck disable=SC2086
	${CC:-cc} $probe_cflags "$TMP_ROOT/openssl_probe.c" $probe_ldflags \
		-o "$TMP_ROOT/openssl_probe" >/dev/null 2>&1 && return 0
	return 1
}

meta() {
	key=$1
	file=$2
	awk -v key="$key:" '$1 == key { sub(/^[^:]*:[ ]*/, ""); print; exit }' "$file"
}

if ! openssl_available; then
	echo "bench-crypto: OpenSSL >= 3.0 is required (set OPENSSL_DIR/OPENSSL_LIBDIR or install libssl-dev)" >&2
	exit 1
fi

# Remove the build directory for a deterministic clean measurement build.
rm -rf unit/build-bench-openssl

build_log="$TMP_ROOT/build.log"
output_file="$TMP_ROOT/openssl.out"
error_file="$TMP_ROOT/openssl.err"
if ! make -C unit bench-build BUILD=build-bench-openssl >"$build_log" 2>&1; then
	cat "$build_log" >&2
	echo "bench-crypto: benchmark build failed" >&2
	exit 1
fi
bench_bin="$ROOT/unit/build-bench-openssl/bin/bench_apus_crypto"
[ -x "$bench_bin" ] || bench_bin="$bench_bin.exe"
if ! "$bench_bin" "$@" >"$output_file" 2>"$error_file"; then
	cat "$error_file" >&2
	echo "bench-crypto: OpenSSL benchmark failed" >&2
	exit 1
fi

echo "=== apus crypto benchmark: OpenSSL ==="
echo "cpu: $(meta cpu "$output_file")"
echo "arch: $(meta arch "$output_file")"
echo "compiler: $(meta compiler "$output_file")"
echo "openssl: $(meta openssl "$output_file")"
echo "sizes: $(meta sizes "$output_file")"
echo "iterations: $(meta iterations "$output_file")"
echo "repeats: $(meta repeats "$output_file")"
echo "warmup: $(meta warmup "$output_file")"

awk -F, -v OFS='\t' '
	BEGIN {
		print "operation", "key_bits", "size_bytes", "iterations", "median_ns/op", "MB/s"
	}
	$1 == "operation" { next }
	NF == 6 {
		printf "%s\t%s\t%s\t%s\t%.2f\t%.2f\n", $1, $2, $3, $4, $5, $6
	}
' "$output_file"
