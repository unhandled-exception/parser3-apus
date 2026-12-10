#!/bin/sh
# Build Parser3/Apus natively (macOS/aarch64 and other POSIX hosts) without
# touching tracked parser3/ sources. Installs the result into ./bin.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
BUILDALL_OPTIONS=${BUILDALL_OPTIONS-"--strip --with-amqp --with-redis"}
PARSER_VERSION_FORK=${PARSER_VERSION_FORK-1}

if [ "$PARSER_VERSION_FORK" = 1 ] && [ -z "${PARSER_VERSION_SUFFIX+set}" ]; then
	fork_version=$(cat "$ROOT/VERSION")
	[ -n "$fork_version" ] || { echo "VERSION is empty" >&2; exit 1; }
	PARSER_VERSION_SUFFIX="-apus-$fork_version"
fi
PARSER_VERSION_SUFFIX=${PARSER_VERSION_SUFFIX-}
if [ "$PARSER_VERSION_FORK" = 1 ]; then
	PARSER_AUTHOR_SUFFIX=${PARSER_AUTHOR_SUFFIX-", Oleg Volchkov <oleg@volchkov.net>"}
	PARSER_COPYRIGHT_LINE=${PARSER_COPYRIGHT_LINE-"Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)"}
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/parser3-apus-build.XXXXXX")
cleanup() {
	rm -rf "$TMP"
}
trap cleanup EXIT HUP INT TERM

mkdir -p "$TMP/home"
cp -R "$ROOT/parser3" "$TMP/parser3"
cd "$TMP/parser3"

if [ -n "$PARSER_VERSION_SUFFIX" ]; then
	case "$PARSER_VERSION_SUFFIX" in
		*[!A-Za-z0-9._-]*) echo "invalid PARSER_VERSION_SUFFIX (allowed: A-Za-z0-9._-)" >&2; exit 1 ;;
	esac
	base_version=$(sed -n 's/^AC_INIT(parser,[[:space:]]*\([^)]*\)).*/\1/p' configure.ac | head -n 1)
	[ -n "$base_version" ] || { echo "cannot determine Parser version from configure.ac" >&2; exit 1; }
	escaped_base=$(printf '%s' "$base_version" | sed 's/[][\.*^$]/\\&/g')
	sed -i.bak "s/${escaped_base}/${escaped_base}${PARSER_VERSION_SUFFIX}/g" configure configure.ac
	rm -f configure.bak configure.ac.bak
	echo "--- native version: ${base_version}${PARSER_VERSION_SUFFIX} ---"
fi

if [ -n "$PARSER_AUTHOR_SUFFIX" ]; then
	authors="Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>${PARSER_AUTHOR_SUFFIX}"
	sed -i.bak "s|\"Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>|\"${authors}|g" src/targets/cgi/parser3.C
	rm -f src/targets/cgi/parser3.C.bak
fi
if [ -n "$PARSER_COPYRIGHT_LINE" ]; then
	awk -v line="$PARSER_COPYRIGHT_LINE" '
		{ print }
		/"Copyright \(c\) 2001-2026 Art\. Lebedev Studio/ { print "\t\t\"" line "\\n\"" }
	' src/targets/cgi/parser3.C > src/targets/cgi/parser3.C.tmp
	mv src/targets/cgi/parser3.C.tmp src/targets/cgi/parser3.C
fi

echo "--- native buildall: $BUILDALL_OPTIONS ---"
set -f
HOME="$TMP/home" ./buildall $BUILDALL_OPTIONS
set +f

INSTALL="$TMP/home/parser3install/bin"
[ -x "$INSTALL/parser3" ] || { echo "parser3 was not installed in $INSTALL" >&2; exit 1; }

mkdir -p "$ROOT/bin"
# Keep user's manual probes in ./bin; replace only the build outputs.
rm -f "$ROOT/bin/parser3" "$ROOT/bin/auto.p" "$ROOT/bin/auto.p.dist"
rm -rf "$ROOT/bin/charsets"
cp -R "$INSTALL/." "$ROOT/bin/"
if [ -f "$ROOT/bin/auto.p" ]; then
	mv "$ROOT/bin/auto.p" "$ROOT/bin/auto.p.dist"
fi

echo "--- installed: $ROOT/bin/parser3 ---"
"$ROOT/bin/parser3" 2>&1 | grep -m1 'Parser/' || true
