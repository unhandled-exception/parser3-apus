#!/bin/sh
# Build and run pa_apus_crypto benchmark for cifra and OpenSSL, then compare.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$ROOT"
LC_ALL=C
export LC_ALL

usage() {
	cat <<'EOF'
Usage: tools/bench-crypto.sh [bench options ...]

Builds and runs the public pa_apus_crypto benchmark for the default cifra
backend and, when OpenSSL >= 3.0 is available, for the OpenSSL backend, then
prints a combined table.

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
	rm -rf "$TMP_ROOT" unit/build-bench-cifra unit/build-bench-openssl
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
			probe_ldflags="$(pkg-config --libs-only-L openssl 2>/dev/null || true) -lcrypto"
		fi
	elif [ -n "${OPENSSL_DIR:-}" ]; then
		probe_ldflags=$(find_crypto_lib "$OPENSSL_DIR/lib") || return 1
	elif command -v pkg-config >/dev/null 2>&1; then
		probe_ldflags="$(pkg-config --libs-only-L openssl 2>/dev/null || true) -lcrypto"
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

run_backend() {
	backend=$1
	build_dir=$2
	shift 2
	build_log="$TMP_ROOT/build-$backend.log"
	output_file="$TMP_ROOT/$backend.out"
	error_file="$TMP_ROOT/$backend.err"
	make_openssl=
	if [ "$backend" = openssl ]; then
		make_openssl=OPENSSL=1
	fi
	# Intentional word splitting: make_openssl is empty or the literal OPENSSL=1.
	# shellcheck disable=SC2086
	if ! make -C unit bench-build $make_openssl BUILD="$build_dir" >"$build_log" 2>&1; then
		cat "$build_log" >&2
		return 1
	fi
	bench_bin="$ROOT/unit/$build_dir/bin/bench_apus_crypto"
	[ -x "$bench_bin" ] || bench_bin="$bench_bin.exe"
	if ! "$bench_bin" "$@" >"$output_file" 2>"$error_file"; then
		cat "$error_file" >&2
		return 1
	fi
}

meta() {
	key=$1
	file=$2
	awk -v key="$key:" '$1 == key { sub(/^[^:]*:[ ]*/, ""); print; exit }' "$file"
}

row_filter() {
	awk -F, '
		$1 == "operation" { rows = 1; next }
		rows && NF == 6 { print }
	' "$1"
}

openssl_ok=1
if ! openssl_available; then
	openssl_ok=0
fi

# Keep backend objects in separate build directories so cifra and OpenSSL
# never share objects; remove them for a deterministic clean measurement build.
rm -rf unit/build-bench-cifra unit/build-bench-openssl

if ! run_backend cifra build-bench-cifra "$@"; then
	echo "bench-crypto: cifra benchmark failed" >&2
	exit 1
fi

if [ "$openssl_ok" -eq 1 ]; then
	if ! run_backend openssl build-bench-openssl "$@"; then
		echo "bench-crypto: OpenSSL benchmark failed" >&2
		exit 1
	fi
fi

cifra_out="$TMP_ROOT/cifra.out"
openssl_out="$TMP_ROOT/openssl.out"

echo "=== apus crypto benchmark: cifra vs OpenSSL ==="
echo "cpu: $(meta cpu "$cifra_out")"
echo "arch: $(meta arch "$cifra_out")"
echo "compiler: $(meta compiler "$cifra_out")"
echo "cifra: vendored (backend $(meta backend "$cifra_out"))"
if [ "$openssl_ok" -eq 1 ]; then
	echo "openssl: $(meta openssl "$openssl_out")"
else
	echo "openssl: unavailable (>= 3.0 required; skipped)"
fi
echo "sizes: $(meta sizes "$cifra_out")"
echo "iterations: $(meta iterations "$cifra_out")"
echo "repeats: $(meta repeats "$cifra_out")"
echo "warmup: $(meta warmup "$cifra_out")"

row_filter "$cifra_out" > "$TMP_ROOT/cifra.rows"
if [ "$openssl_ok" -eq 1 ]; then
	row_filter "$openssl_out" > "$TMP_ROOT/openssl.rows"
	awk -F, -v OFS='\t' '
		NR == FNR {
			n++
			op[n] = $1
			bits[n] = $2
			size[n] = $3
			c_ns[n] = $5
			c_mb[n] = $6
			key[n] = $1 "," $2 "," $3
			next
		}
		{
			k = $1 "," $2 "," $3
			o_ns[k] = $5
			o_mb[k] = $6
		}
		END {
			print "operation", "bits", "size_bytes", "cifra_ns/op", "OpenSSL_ns/op", "speedup(OpenSSL/cifra)", "cifra_MB/s", "OpenSSL_MB/s"
			for(i = 1; i <= n; i++) {
				k = key[i]
				ratio = (o_ns[k] + 0 > 0) ? c_ns[i] / o_ns[k] : 0
				printf "%s\t%s\t%s\t%.2f\t%.2f\t%.2fx\t%.2f\t%.2f\n", op[i], bits[i], size[i], c_ns[i], o_ns[k] + 0, ratio, c_mb[i], o_mb[k] + 0
			}
		}
	' "$TMP_ROOT/cifra.rows" "$TMP_ROOT/openssl.rows"
else
	awk -F, -v OFS='\t' '
		BEGIN {
			print "operation", "bits", "size_bytes", "cifra_ns/op", "OpenSSL_ns/op", "speedup(OpenSSL/cifra)", "cifra_MB/s", "OpenSSL_MB/s"
		}
		{
			printf "%s\t%s\t%s\t%.2f\tn/a\tn/a\t%.2f\tn/a\n", $1, $2, $3, $5, $6
		}
	' "$TMP_ROOT/cifra.rows"
fi
echo "# speedup = cifra ns/op / OpenSSL ns/op; >1 means OpenSSL is faster"
