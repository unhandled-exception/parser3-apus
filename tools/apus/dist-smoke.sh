#!/bin/sh
# Smoke-check an extracted release archive.
#
# Usage: tools/apus/dist-smoke.sh --platform PLATFORM --archive FILE
#
# On Linux the curl check verifies that the system libcurl loads and reports
# OpenSSL; the full vendored libcrypto ABI check is tools/apus/check-openssl-abi.sh.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
. "$ROOT/tools/apus/version.sh"

die() {
	echo "apus dist smoke: $*" >&2
	exit 1
}

usage() {
	cat <<'EOF'
Usage: tools/apus/dist-smoke.sh --platform PLATFORM --archive FILE

Extracts the archive into a temporary directory and checks the expected
version, charsets, a minimal Parser3 script and the vendored crypto libraries.
On Linux it also checks that the system libcurl loads and reports OpenSSL; the
full vendored libcrypto ABI check is tools/apus/check-openssl-abi.sh.
EOF
}

platform=
archive=
while [ $# -gt 0 ]; do
	arg=$1
	case "$arg" in
		--platform)
			[ $# -ge 2 ] || die "--platform needs a value"
			platform=$2
			shift
			;;
		--platform=*)
			platform=${arg#--platform=}
			;;
		--archive)
			[ $# -ge 2 ] || die "--archive needs a value"
			archive=$2
			shift
			;;
		--archive=*)
			archive=${arg#--archive=}
			;;
		--help|-h)
			usage
			exit 0
			;;
		*)
			echo "apus dist smoke: unknown option: $arg" >&2
			usage >&2
			exit 2
			;;
	esac
	shift
done

[ -n "$platform" ] || die "--platform is required"
[ -n "$archive" ] || die "--archive is required"
[ -f "$archive" ] || die "archive not found: $archive"
case "$platform" in
	linux-x86_64|macos-arm64|windows-ucrt64-x86_64) ;;
	*) die "unsupported platform '$platform'" ;;
esac

version=$(apus_release_version) || exit 1
base=$(apus_upstream_version)
[ -n "$base" ] || die "cannot determine upstream Parser3 version"
top="apus-$version-$platform"

tmp=$(mktemp -d "${TMPDIR:-/tmp}/apus-smoke.XXXXXX") || die "cannot create temporary directory"
trap 'rm -rf "$tmp"' 0

case "$platform" in
	windows-*)
		command -v unzip >/dev/null 2>&1 || die "unzip is required for a Windows archive"
		unzip -q "$archive" -d "$tmp" || die "cannot extract archive: $archive"
		;;
	*)
		tar -xzf "$archive" -C "$tmp" || die "cannot extract archive: $archive"
		;;
esac

dir="$tmp/$top"
[ -d "$dir" ] || die "archive does not contain top directory $top"
[ -f "$dir/LICENSE.md" ] || die "archive is missing LICENSE.md"
[ -f "$dir/THIRD_PARTY_NOTICES.md" ] || die "archive is missing THIRD_PARTY_NOTICES.md"
[ -f "$dir/auto.p.dist" ] || die "archive is missing auto.p.dist"
[ -d "$dir/charsets" ] || die "archive is missing charsets/"
has_charset=
for charset in "$dir/charsets"/*; do
	[ -f "$charset" ] && has_charset=1
done
[ -n "$has_charset" ] || die "archive charsets/ is empty"

case "$platform" in
	linux-x86_64)
		[ -x "$dir/parser3" ] || die "archive is missing executable parser3"
		[ -f "$dir/lib/libcrypto.so.3" ] || die "archive is missing lib/libcrypto.so.3"
		[ -f "$dir/lib/gostprov.so" ] || die "archive is missing lib/gostprov.so"
		bin=./parser3
		;;
	macos-arm64)
		[ -x "$dir/parser3" ] || die "archive is missing executable parser3"
		[ -f "$dir/lib/libcrypto.3.dylib" ] || die "archive is missing lib/libcrypto.3.dylib"
		[ -f "$dir/lib/gostprov.dylib" ] || die "archive is missing lib/gostprov.dylib"
		bin=./parser3
		;;
	windows-ucrt64-x86_64)
		[ -f "$dir/parser3.exe" ] || die "archive is missing parser3.exe"
		[ -f "$dir/libcrypto-3-x64.dll" ] || die "archive is missing libcrypto-3-x64.dll"
		[ -f "$dir/gostprov.dll" ] || die "archive is missing gostprov.dll"
		bin=./parser3.exe
		;;
esac

help=$(cd "$dir" && "$bin" -h 2>&1) || true
[ -n "$help" ] || die "parser3 -h produced no output in the extracted archive"
expected="Parser/$base-apus-$version"
case "$help" in
	*"$expected"*) ;;
	*) die "parser3 -h does not contain '$expected'" ;;
esac
case "$help" in
	*" openssl/"*) ;;
	*) die "parser3 -h has no openssl/ feature token" ;;
esac
case "$help" in
	*" gost-engine/"*) ;;
	*) die "parser3 -h has no gost-engine/ feature token" ;;
esac
case "$help" in
	*" lto "*) ;;
	*) die "parser3 -h has no lto feature token" ;;
esac

printf 'ok\n' > "$dir/smoke-minimal.p"
if ! minimal=$(cd "$dir" && "$bin" smoke-minimal.p 2>&1); then
	die "minimal Parser3 script failed"
fi
[ "$minimal" = "ok" ] || die "minimal Parser3 script printed '$minimal' instead of 'ok'"

cat > "$dir/smoke-crypto.p" <<'SCRIPT'
$ver[${apus/crypto:versions}]
$gok[$ver.gostAvailable]
^if($gok){gost-ok}{gost-missing}
SCRIPT
if ! crypto=$(cd "$dir" && "$bin" smoke-crypto.p 2>&1); then
	die "crypto smoke script failed"
fi
case "$crypto" in
	*gost-ok*) ;;
	*) die "vendored crypto provider did not load: $crypto" ;;
esac

case "$platform" in
	linux-x86_64)
		cat > "$dir/smoke-curl.p" <<'SCRIPT'
^curl:version[]
SCRIPT
		if ! curl_version=$(cd "$dir" && "$bin" smoke-curl.p 2>&1); then
			die "curl smoke script failed: $curl_version"
		fi
		case "$curl_version" in
			*"libcurl/"*) ;;
			*) die "curl smoke did not load system libcurl: $curl_version" ;;
		esac
		case "$curl_version" in
			*"OpenSSL/"*) ;;
			*) die "curl smoke loaded libcurl without OpenSSL: $curl_version" ;;
		esac
		;;
esac

echo "smoke: OK ($platform)"
