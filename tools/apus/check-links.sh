#!/bin/sh
# Fail when the Parser3 binary dynamically links a library that apus build
# compiled from lib_src/. Static linking is what makes the build hermetic:
# none of gc, pcre/pcre2, libxml2, libxslt, glib, gmime, rabbitmq-c or hiredis
# may be resolved from the host at runtime.
#
# Usage: check-links.sh <binary> <pattern> [pattern ...]
# Patterns are basic regular expressions matched case-insensitively against
# `otool -L` / `ldd` output; escape dots (`libgc\.`) so that similar system
# libraries (libgcc_s) do not match. Prefix a pattern with `+` to require a
# dynamic link (for example `+libcrypto`) instead of forbidding one.
set -eu

bin=${1:?path to parser3 binary}
[ -f "$bin" ] || { echo "check-links: $bin does not exist" >&2; exit 2; }
shift

required_seen=0
for pattern in "$@"; do
	case "$pattern" in
		+*) required_seen=1 ;;
	esac
done

if command -v otool >/dev/null 2>&1; then
	links=$(otool -L "$bin")
elif command -v ldd >/dev/null 2>&1; then
	if ! links=$(ldd "$bin" 2>/dev/null); then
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
		+*)
			required_seen=1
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
	echo "--- links: checked ---"
else
	echo "--- links: bundled libraries are static ---"
fi
