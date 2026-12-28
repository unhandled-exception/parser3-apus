#!/bin/sh
# apus dist — package a built runtime directory into a release archive.
#
# The same script is used by `./apus dist` and by the release workflow.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
. "$ROOT/tools/apus/version.sh"

die() {
	echo "apus dist: $*" >&2
	exit 1
}

usage() {
	cat <<'EOF'
Usage: apus dist [options]

Package a built runtime directory into apus-<X.Y.Z>-<platform>.<ext>.
The archive has one top-level directory apus-<X.Y.Z>-<platform>/.

Options:
  --platform NAME   linux-x86_64, macos-arm64 or windows-ucrt64-x86_64
                    (default: host platform)
  --input DIR       built runtime directory (default: <repo>/bin)
  --output DIR      output directory (default: <repo>/dist)
  --strip           strip the binary and bundled libraries in the archive
  --help, -h        show this help

The Unix input layout is bin/parser3, bin/charsets/, bin/auto.p.dist and
bin/lib/. The Windows input layout is parser3.exe, charsets/, auto.p.dist
and the required runtime DLLs in one flat directory.
EOF
}

platform=
input="$ROOT/bin"
output="$ROOT/dist"
do_strip=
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
			[ -n "$platform" ] || die "--platform needs a value"
			;;
		--input)
			[ $# -ge 2 ] || die "--input needs a value"
			input=$2
			shift
			;;
		--input=*)
			input=${arg#--input=}
			[ -n "$input" ] || die "--input needs a value"
			;;
		--output)
			[ $# -ge 2 ] || die "--output needs a value"
			output=$2
			shift
			;;
		--output=*)
			output=${arg#--output=}
			[ -n "$output" ] || die "--output needs a value"
			;;
		--strip)
			do_strip=1
			;;
		--help|-h)
			usage
			exit 0
			;;
		*)
			echo "apus dist: unknown option: $arg" >&2
			usage >&2
			exit 2
			;;
	esac
	shift
done

version=$(apus_release_version) || exit 1

if [ -z "$platform" ]; then
	host_os=$(uname -s)
	host_arch=$(uname -m)
	case "$host_os:$host_arch" in
		Linux:x86_64) platform=linux-x86_64 ;;
		Darwin:arm64) platform=macos-arm64 ;;
		MINGW*:x86_64|MSYS*:x86_64|CYGWIN*:x86_64) platform=windows-ucrt64-x86_64 ;;
		*)
			die "cannot determine release platform from $host_os/$host_arch; pass --platform"
			;;
	esac
fi

case "$platform" in
	linux-x86_64|macos-arm64|windows-ucrt64-x86_64) ;;
	*)
		echo "apus dist: unsupported platform '$platform' (expected linux-x86_64, macos-arm64 or windows-ucrt64-x86_64)" >&2
		exit 2
		;;
esac

abspath() {
	case "$1" in
		/*) printf '%s' "$1" ;;
		*) printf '%s/%s' "$(pwd)" "$1" ;;
	esac
}
input=$(abspath "$input")
output=$(abspath "$output")

[ -d "$input" ] || die "input directory not found: $input"

has_files() {
	_has_files_dir=$1
	for _entry in "$_has_files_dir"/*; do
		[ -f "$_entry" ] && return 0
	done
	return 1
}

require_dll() {
	_pattern=$1
	for _entry in "$input"/$_pattern; do
		[ -f "$_entry" ] && return 0
	done
	die "input is missing Windows runtime DLL: $_pattern"
}

top="apus-$version-$platform"
case "$platform" in
	windows-*) ext=zip ;;
	*) ext=tar.gz ;;
esac

case "$platform" in
	windows-*)
		[ -f "$input/parser3.exe" ] || die "input is missing parser3.exe"
		for _dll in 'libpcre2-8*.dll' 'libxml2*.dll' 'libxslt*.dll' \
			'libhiredis*.dll' 'libgcc_s_seh-1.dll' 'libstdc++-6.dll' \
			'libwinpthread-1.dll' 'libcrypto-3-x64.dll' 'gostprov.dll'; do
			require_dll "$_dll"
		done
		;;
	linux-x86_64)
		[ -x "$input/parser3" ] || die "input is missing executable parser3"
		[ -f "$input/lib/libcrypto.so.3" ] || die "input is missing lib/libcrypto.so.3"
		[ -f "$input/lib/gostprov.so" ] || die "input is missing lib/gostprov.so"
		;;
	macos-arm64)
		[ -x "$input/parser3" ] || die "input is missing executable parser3"
		[ -f "$input/lib/libcrypto.3.dylib" ] || die "input is missing lib/libcrypto.3.dylib"
		[ -f "$input/lib/gostprov.dylib" ] || die "input is missing lib/gostprov.dylib"
		;;
esac

[ -d "$input/charsets" ] || die "input is missing charsets/"
has_files "$input/charsets" || die "input charsets/ is empty"
[ -f "$input/auto.p.dist" ] || die "input is missing auto.p.dist"
[ -f "$ROOT/LICENSE.md" ] || die "missing repository LICENSE.md"
notices="$ROOT/THIRD_PARTY_NOTICES.md"
[ -f "$notices" ] || notices="$ROOT/lib_src/THIRD_PARTY_NOTICES.md"
[ -f "$notices" ] || die "missing THIRD_PARTY_NOTICES.md"

tmp=$(mktemp -d "${TMPDIR:-/tmp}/apus-dist.XXXXXX") || die "cannot create temporary directory"
trap 'rm -rf "$tmp"' 0
stage="$tmp/stage"
mkdir -p "$stage/$top"

cp "$ROOT/LICENSE.md" "$stage/$top/LICENSE.md"
cp "$notices" "$stage/$top/THIRD_PARTY_NOTICES.md"
cp "$input/auto.p.dist" "$stage/$top/auto.p.dist"
cp -R "$input/charsets" "$stage/$top/charsets"

case "$platform" in
	windows-*)
		cp "$input/parser3.exe" "$stage/$top/parser3.exe"
		for dll in "$input"/*.dll; do
			[ -f "$dll" ] || continue
			cp "$dll" "$stage/$top/${dll##*/}"
		done
		;;
	linux-x86_64)
		cp "$input/parser3" "$stage/$top/parser3"
		mkdir -p "$stage/$top/lib"
		cp "$input/lib/libcrypto.so.3" "$stage/$top/lib/libcrypto.so.3"
		cp "$input/lib/gostprov.so" "$stage/$top/lib/gostprov.so"
		;;
	macos-arm64)
		cp "$input/parser3" "$stage/$top/parser3"
		mkdir -p "$stage/$top/lib"
		cp "$input/lib/libcrypto.3.dylib" "$stage/$top/lib/libcrypto.3.dylib"
		cp "$input/lib/gostprov.dylib" "$stage/$top/lib/gostprov.dylib"
		;;
esac

if [ -n "$do_strip" ]; then
	strip_bin=${STRIP:-strip}
	command -v "$strip_bin" >/dev/null 2>&1 || die "--strip: '$strip_bin' not found"
	strip_args=
	case "$platform" in
		macos-arm64) strip_args=-x ;;
	esac
	strip_one() {
		# shellcheck disable=SC2086
		$strip_bin $strip_args "$1" || die "--strip failed: $1"
	}
	case "$platform" in
	windows-*)
		for file in "$stage/$top"/*.dll "$stage/$top/parser3.exe"; do
			[ -f "$file" ] || continue
			strip_one "$file"
		done
		;;
	*)
		strip_one "$stage/$top/parser3"
		for file in "$stage/$top/lib"/*; do
			[ -f "$file" ] || continue
			strip_one "$file"
		done
		;;
	esac
fi

mkdir -p "$output" || die "cannot create output directory: $output"
archive="$output/$top.$ext"
rm -f "$archive"

case "$platform" in
	windows-*)
		command -v zip >/dev/null 2>&1 || die "zip is required to create a Windows archive"
		(cd "$stage" && zip -qr "$archive" "$top") || die "cannot create archive: $archive"
		;;
	*)
		case "$(uname -s)" in
			Darwin)
				tar --no-xattrs -C "$stage" -czf "$archive" "$top" ||
					die "cannot create archive: $archive"
				;;
			*)
				tar -C "$stage" -czf "$archive" "$top" ||
					die "cannot create archive: $archive"
				;;
		esac
		;;
esac

[ -f "$archive" ] || die "archive was not created: $archive"

verify_archive() {
	_entries="$tmp/entries"
	case "$platform" in
		windows-*)
			command -v unzip >/dev/null 2>&1 || die "unzip is required to verify a Windows archive"
			_raw="$tmp/entries.raw"
			unzip -Z1 "$archive" > "$_raw" || die "cannot list archive: $archive"
			tr -d '\r' < "$_raw" > "$_entries" || die "cannot list archive: $archive"
			;;
		*)
			tar -tzf "$archive" > "$_entries" || die "cannot list archive: $archive"
			;;
	esac
	while IFS= read -r _entry; do
		case "$_entry" in
			"$top/"|"$top/"*) ;;
			*) die "archive contains an entry outside $top/: $_entry" ;;
		esac
	done < "$_entries"
	require_entry() {
		grep -Fxq "$top/$1" "$_entries" || die "archive is missing $1"
	}
	require_entry LICENSE.md
	require_entry THIRD_PARTY_NOTICES.md
	require_entry auto.p.dist
	_charset_found=
	while IFS= read -r _entry; do
		case "$_entry" in
			"$top/charsets/"*)
				[ -n "${_entry##*/}" ] && _charset_found=1
				;;
		esac
	done < "$_entries"
	[ -n "$_charset_found" ] || die "archive charsets/ is empty"
	case "$platform" in
		windows-*)
			require_entry parser3.exe
			for _dll in 'libpcre2-8*.dll' 'libxml2*.dll' 'libxslt*.dll' \
				'libhiredis*.dll' 'libgcc_s_seh-1.dll' 'libstdc++-6.dll' \
				'libwinpthread-1.dll' 'libcrypto-3-x64.dll' 'gostprov.dll'; do
				_found=
				while IFS= read -r _entry; do
					case "$_entry" in
						"$top/"$_dll)
							_found=1
							break
							;;
					esac
				done < "$_entries"
				[ -n "$_found" ] || die "archive is missing Windows runtime DLL matching $_dll"
			done
			if grep -Fq "$top/lib/" "$_entries"; then
				die "Windows archive must not contain lib/"
			fi
			;;
		linux-x86_64)
			require_entry parser3
			require_entry lib/libcrypto.so.3
			require_entry lib/gostprov.so
			;;
		macos-arm64)
			require_entry parser3
			require_entry lib/libcrypto.3.dylib
			require_entry lib/gostprov.dylib
			;;
	esac
}
verify_archive
echo "dist: $archive"
