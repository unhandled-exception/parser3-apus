#!/bin/sh
# Fail when the Parser3 binary dynamically links a library that apus build
# compiled from lib_src/. Static linking is what makes the build hermetic:
# none of gc, pcre/pcre2, libxml2, libxslt, glib, gmime, rabbitmq-c or hiredis
# may be resolved from the host at runtime.
#
# Usage: check-links.sh <binary> <pattern> [pattern ...]
# Patterns are basic regular expressions matched case-insensitively against
# `otool -L` / `ldd` output; escape dots (`libgc\.`) so that similar system
# libraries (libgcc_s) do not match.
set -eu

bin=${1:?path to parser3 binary}
[ -f "$bin" ] || { echo "check-links: $bin does not exist" >&2; exit 2; }
shift

if command -v otool >/dev/null 2>&1; then
	links=$(otool -L "$bin")
elif command -v ldd >/dev/null 2>&1; then
	if ! links=$(ldd "$bin" 2>/dev/null); then
		echo "check-links: ldd failed for $bin, skipping link check" >&2
		exit 0
	fi
else
	echo "check-links: neither otool nor ldd is available, skipping" >&2
	exit 0
fi

bad=0
for pattern in "$@"; do
	if printf '%s\n' "$links" | grep -qi -- "$pattern"; then
		printf 'check-links: %s links %s dynamically\n' "$bin" "$pattern" >&2
		bad=1
	fi
done
[ "$bad" = 0 ] || { echo "check-links: FAILED (bundled libraries must be static)" >&2; exit 1; }
echo "--- links: bundled libraries are static ---"
