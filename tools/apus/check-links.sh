#!/bin/sh
# Fail when the Parser3 binary dynamically links a library that apus build
# compiled from lib_src/. Static linking is what makes the build hermetic:
# none of gc, pcre/pcre2, libxml2, libxslt, glib, gmime, rabbitmq-c or hiredis
# may be resolved from the host at runtime.
#
# libcrypto is the deliberate runtime exception: it is loaded dynamically from
# <binary-dir>/lib; `@` patterns enforce that contract.
#
# Usage: check-links.sh <binary> <pattern> [pattern ...]
# Patterns are basic regular expressions matched case-insensitively against
# `otool -L` / `ldd` output; escape dots (`libgc\.`) so that similar system
# libraries (libgcc_s) do not match. Prefix a pattern with `+` to require a
# dynamic link (for example `+libcrypto`). Prefix it with `@` to require a
# dynamic link resolved from <binary-dir>/lib (the vendored runtime
# directory), for example `@libcrypto`; on macOS the binary must also carry
# the `@loader_path/lib` LC_RPATH and the dylib its `@rpath/...` install name.
set -eu

bin=${1:?path to parser3 binary}
[ -f "$bin" ] || { echo "check-links: $bin does not exist" >&2; exit 2; }
shift

bin_dir=$(CDPATH= cd -- "$(dirname "$bin")" && pwd)
lib_dir="$bin_dir/lib"

required_seen=0
runtime_seen=0
for pattern in "$@"; do
	case "$pattern" in
		+*) required_seen=1 ;;
		@*) required_seen=1; runtime_seen=1 ;;
	esac
done

tool=
if command -v otool >/dev/null 2>&1; then
	tool=otool
	links=$(otool -L "$bin")
elif command -v ldd >/dev/null 2>&1; then
	tool=ldd
	if ! links=$(LD_LIBRARY_PATH= ldd "$bin" 2>/dev/null); then
		if [ "$required_seen" = 1 ]; then
			echo "check-links: ldd failed for $bin; required dynamic link check impossible" >&2
			exit 1
		fi
		echo "check-links: ldd failed for $bin, skipping link check" >&2
		exit 0
	fi
else
	if [ "$required_seen" = 1 ]; then
		echo "check-links: neither otool nor ldd is available; required dynamic link check impossible" >&2
		exit 1
	fi
	echo "check-links: neither otool nor ldd is available, skipping" >&2
	exit 0
fi

bad=0
for pattern in "$@"; do
	case "$pattern" in
		@*)
			name=${pattern#@}
			if [ ! -d "$lib_dir" ]; then
				printf 'check-links: %s has no runtime directory %s\n' "$bin" "$lib_dir" >&2
				bad=1
				continue
			fi
			if [ "$tool" = otool ]; then
				dep=$(printf '%s\n' "$links" | awk -v n="$name" '
					NR > 1 {
						p=$1; b=p; sub(/^.*\//, "", b)
						if (tolower(b) ~ tolower(n)) { print p; exit }
					}')
				if [ -z "$dep" ]; then
					printf 'check-links: %s does not link %s dynamically\n' "$bin" "$name" >&2
					bad=1
					continue
				fi
				case "$dep" in
					@loader_path/lib/*|@rpath/*) ;;
					*)
						printf 'check-links: %s links %s outside %s\n' "$bin" "$dep" "$lib_dir" >&2
						bad=1
						continue
						;;
				esac
				rpaths=$(otool -l "$bin" | awk '
					/cmd LC_RPATH/ { want=1; next }
					want && $1 == "path" { print $2; want=0 }')
				if ! printf '%s\n' "$rpaths" | grep -Fx '@loader_path/lib' >/dev/null; then
					printf 'check-links: %s has no @loader_path/lib LC_RPATH\n' "$bin" >&2
					bad=1
					continue
				fi
				dylib=
				case "$dep" in
					@rpath/*) dylib="$lib_dir/${dep#@rpath/}" ;;
					@loader_path/lib/*) dylib="$lib_dir/${dep#@loader_path/lib/}" ;;
				esac
				if [ ! -f "$dylib" ]; then
					printf 'check-links: %s requires %s, missing %s\n' "$bin" "$dep" "$dylib" >&2
					bad=1
					continue
				fi
				install_name=$(otool -D "$dylib" | sed -n '2p')
				if [ "$install_name" != "$dep" ]; then
					printf 'check-links: %s install name is %s, expected %s\n' "$dylib" "$install_name" "$dep" >&2
					bad=1
					continue
				fi
			else
				resolved=$(printf '%s\n' "$links" | awk -v n="$name" '
					tolower($1) ~ tolower(n) && $2 == "=>" { print $3; exit }')
				if [ -z "$resolved" ] || [ "$resolved" = "not" ]; then
					printf 'check-links: %s does not link %s dynamically\n' "$bin" "$name" >&2
					bad=1
					continue
				fi
				resolved_dir=$(CDPATH= cd -- "$(dirname -- "$resolved")" 2>/dev/null && pwd -P) || resolved_dir=
				lib_dir_real=$(CDPATH= cd -- "$lib_dir" && pwd -P)
				if [ "$resolved_dir" != "$lib_dir_real" ]; then
					printf 'check-links: %s loads %s from %s, expected %s/\n' \
						"$bin" "$name" "$resolved" "$lib_dir" >&2
					bad=1
					continue
				fi
			fi
			;;
		+*)
			required=${pattern#+}
			if ! printf '%s\n' "$links" | grep -qi -- "$required"; then
				printf 'check-links: %s does not link %s dynamically\n' "$bin" "$required" >&2
				bad=1
			fi
			;;
		*)
			if printf '%s\n' "$links" | grep -qi -- "$pattern"; then
				printf 'check-links: %s links %s dynamically\n' "$bin" "$pattern" >&2
				bad=1
			fi
			;;
	esac
done
if [ "$bad" != 0 ]; then
	if [ "$required_seen" = 1 ]; then
		echo "check-links: FAILED (link contract violated)" >&2
	else
		echo "check-links: FAILED (bundled libraries must be static)" >&2
	fi
	exit 1
fi
if [ "$required_seen" = 1 ]; then
	if [ "$runtime_seen" = 1 ]; then
		echo "--- links: bundled libraries are static, runtime libraries are in bin/lib ---"
	else
		echo "--- links: checked ---"
	fi
else
	echo "--- links: bundled libraries are static ---"
fi
