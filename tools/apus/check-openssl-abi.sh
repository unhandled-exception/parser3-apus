#!/bin/sh
# Fail when the vendored libcrypto.so.3 does not export every OpenSSL symbol
# required by the host system libssl.so.3.
#
# The vendored libcrypto is loaded first from <binary-dir>/lib and shares its
# SONAME with the system libcrypto. When curl (or any other dlopen'ed system
# library) loads the system libssl.so.3, the dynamic loader resolves libssl's
# OpenSSL imports against the already loaded vendored libcrypto. A compact
# OpenSSL build with symbol-removing flags therefore breaks system libraries at
# runtime with "undefined symbol: ... version OPENSSL_3.0".
#
# Usage: check-openssl-abi.sh <vendored-libcrypto> [system-libssl]
set -eu

die() {
	echo "check-openssl-abi: $*" >&2
	exit 1
}

usage() {
	cat <<'EOF'
Usage: tools/apus/check-openssl-abi.sh <vendored-libcrypto> [system-libssl]

Verifies that every OpenSSL-versioned symbol imported by the system
libssl.so.3 is exported by the vendored libcrypto. When system-libssl is
omitted, libssl.so.3 is located with ldconfig or in the standard library
directories.
EOF
}

case "${1-}" in
	--help|-h)
		usage
		exit 0
		;;
esac
[ $# -ge 1 ] && [ $# -le 2 ] || {
	usage >&2
	exit 2
}

libcrypto=$1
libssl=${2-}
[ -f "$libcrypto" ] || die "libcrypto not found: $libcrypto"

if [ -z "$libssl" ]; then
	if command -v ldconfig >/dev/null 2>&1; then
		libssl=$(ldconfig -p 2>/dev/null |
			awk '$1 == "libssl.so.3" { print $NF; exit }' || true)
	fi
	if [ -z "$libssl" ]; then
		for candidate in \
			/usr/lib/*/libssl.so.3 \
			/lib/*/libssl.so.3 \
			/usr/lib64/libssl.so.3 \
			/lib64/libssl.so.3; do
			[ -f "$candidate" ] || continue
			libssl=$candidate
			break
		done
	fi
fi
[ -n "$libssl" ] || die "system libssl.so.3 not found; pass its path as the second argument"
[ -f "$libssl" ] || die "libssl not found: $libssl"
command -v nm >/dev/null 2>&1 || die "nm not found; install binutils"

tmp=$(mktemp -d "${TMPDIR:-/tmp}/apus-openssl-abi.XXXXXX") ||
	die "cannot create temporary directory"
trap 'rm -rf "$tmp"' 0

LC_ALL=C nm -D --undefined-only "$libssl" > "$tmp/undefined" ||
	die "nm failed for $libssl"
LC_ALL=C nm -D --defined-only "$libcrypto" > "$tmp/defined" ||
	die "nm failed for $libcrypto"

# Undefined OpenSSL imports carry @OPENSSL_<major>.<minor>.<patch>; libc
# imports carry @GLIBC_* and are not libcrypto's responsibility. Defined
# symbols carry @@OPENSSL_*, so normalize both to name@version.
awk '$NF ~ /@OPENSSL_/ { print $NF }' "$tmp/undefined" |
	LC_ALL=C sort -u > "$tmp/required"
[ -s "$tmp/required" ] || die "no OpenSSL symbols found in $libssl"
awk '{ print $NF }' "$tmp/defined" |
	sed 's/@@/@/' |
	LC_ALL=C sort -u > "$tmp/provided"

LC_ALL=C comm -23 "$tmp/required" "$tmp/provided" > "$tmp/missing"
if [ -s "$tmp/missing" ]; then
	echo "check-openssl-abi: $libcrypto is missing symbols required by $libssl:" >&2
	sed 's/^/  /' "$tmp/missing" >&2
	exit 1
fi
