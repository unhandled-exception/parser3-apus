#!/bin/sh
# Runs inside the linux/arm64 Debian container.
# /src is the read-only working tree, /work is a build volume.
set -eu

rm -rf /work/parser3 /work/docker /work/home
mkdir -p /work/home
# buildall runs with project_dir=/work, so bundled libraries stay in /work/lib
# across runs; only parser3/, docker/ and home/ are rebuilt.
# Copy only the build harness, the upstream tree and the lint config; other
# root meta is not needed.
# --no-same-owner: the checkout may be owned by a different UID (GitHub
# Actions uses 1001) while the container runs as root; Parser3 safe mode
# rejects config files owned by a foreign user.
copy_list="docker parser3 .clang-tidy"
[ -d /src/unit ] && copy_list="$copy_list unit"
tar -C /src -cf - $copy_list \
	| tar -C /work --no-same-owner -xf -
# Do not reuse outputs generated on the host (different OS/compiler).
find /work/parser3/tests/outputs -type f -name '*.processed' -delete 2>/dev/null || true

cd /work/parser3
export HOME=/work/home
DEFAULT_BUILDALL_OPTIONS="--strip --with-amqp --with-redis"
BUILDALL_OPTIONS=${BUILDALL_OPTIONS-"$DEFAULT_BUILDALL_OPTIONS"}
export BUILDALL_OPTIONS
PARSER_VERSION_SUFFIX=${PARSER_VERSION_SUFFIX-}
PARSER_AUTHOR_SUFFIX=${PARSER_AUTHOR_SUFFIX-}
PARSER_COPYRIGHT_LINE=${PARSER_COPYRIGHT_LINE-}

# Local-only version label: patch the disposable container copy before buildall.
if [ -n "$PARSER_VERSION_SUFFIX" ]; then
	case "$PARSER_VERSION_SUFFIX" in
		*[!A-Za-z0-9._-]*) echo "invalid PARSER_VERSION_SUFFIX (allowed: A-Za-z0-9._-)" >&2; exit 1 ;;
	esac
	base_version=$(sed -n 's/^AC_INIT(parser,[[:space:]]*\([^)]*\)).*/\1/p' configure.ac | head -n 1)
	[ -n "$base_version" ] || { echo "cannot determine Parser version from configure.ac" >&2; exit 1; }
	escaped_base=$(printf '%s' "$base_version" | sed 's/[][\.*^$]/\\&/g')
	sed -i "s/${escaped_base}/${escaped_base}${PARSER_VERSION_SUFFIX}/g" configure configure.ac
	echo "--- local version: ${base_version}${PARSER_VERSION_SUFFIX} ---"
fi

# Fork branding is applied to the disposable copy only; tracked sources stay pristine.
if [ -n "$PARSER_AUTHOR_SUFFIX" ]; then
	authors="Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>${PARSER_AUTHOR_SUFFIX}"
	sed -i "s|\"Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>|\"${authors}|g" src/targets/cgi/parser3.C
fi
if [ -n "$PARSER_COPYRIGHT_LINE" ]; then
	awk -v line="$PARSER_COPYRIGHT_LINE" '
		{ print }
		/"Copyright \(c\) 2001-2026 Art\. Lebedev Studio/ { print "\t\t\"" line "\\n\"" }
	' src/targets/cgi/parser3.C > src/targets/cgi/parser3.C.tmp
	mv src/targets/cgi/parser3.C.tmp src/targets/cgi/parser3.C
fi

echo "--- buildall: $BUILDALL_OPTIONS ---"
# Intentional word splitting: BUILDALL_OPTIONS is a list of buildall flags.
# Disable globbing so the unquoted expansion cannot expand a wildcard.
set -f
./buildall $BUILDALL_OPTIONS
set +f

BIN="$HOME/parser3install/bin/parser3"
echo "--- binary ---"
ls -l "$BIN"
size "$BIN" || true

echo "--- summary ---"
stat -c 'parser3_bytes: %s' "$BIN"
size "$BIN" | awk 'NR==2 { print "size_text: "$1; print "size_data: "$2; print "size_bss: "$3 }'

if [ -d /work/unit ]; then
	echo "--- unit tests ---"
	make -C /work/unit clean >/dev/null 2>&1 || true
	make -C /work/unit test
fi

echo "--- size gate ---"
../docker/check-size.sh "$BIN"

echo "--- tests ---"
cd tests
# -k keeps going if one test crashes (e.g. setrlimit under emulation).
# check-tests.sh is the authority: it requires every expected output to exist
# and to match, and fails on anything not allowlisted. Report make's status for
# the record but do not let it short-circuit the strict check.
make_status=0
make -s -k tests PARSER_EXECUTABLE="$BIN" || make_status=$?
echo "make exit: $make_status"

lint_status=0
if [ "${LINT_APUS:-}" = 1 ]; then
	echo "--- adapter clang-tidy ---"
	(
		cd /work/parser3/src/classes
		rm -f apus_crypto.lo apus_crypto.o .libs/apus_crypto.o compile_commands.json
		bear --output compile_commands.json -- make apus_crypto.lo
		clang-tidy -p . apus_crypto.C
	) || lint_status=$?
fi
../../docker/check-tests.sh
[ "$lint_status" = 0 ] || exit "$lint_status"
