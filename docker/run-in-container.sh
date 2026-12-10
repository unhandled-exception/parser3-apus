#!/bin/sh
# Runs inside the linux/arm64 Debian container.
# /src is the read-only working tree, /work is a build volume.
set -eu

rm -rf /work/src /work/home
mkdir -p /work/src /work/home
# docker/ is kept: check-tests.sh, check-size.sh and known-failures-*.txt run inside the build.
# --no-same-owner: the checkout may be owned by a different UID (GitHub
# Actions uses 1001) while the container runs as root; Parser3 safe mode
# rejects config files owned by a foreign user.
tar -C /src \
	--exclude=.git \
	--exclude=AGENTS.md \
	--exclude=docs/agents \
	--exclude=docs/plan \
	--exclude=docs/adr \
	--exclude=UPSTREAM_PATCH.md \
	--exclude=CLAUDE.md \
	--exclude=GLOSSARY.md \
	--exclude=.github \
	-cf - . \
	| tar -C /work/src --no-same-owner -xf -

cd /work/src
export HOME=/work/home
DEFAULT_BUILDALL_OPTIONS="--strip --with-amqp --with-redis"
BUILDALL_OPTIONS=${BUILDALL_OPTIONS-"$DEFAULT_BUILDALL_OPTIONS"}
export BUILDALL_OPTIONS
PARSER_VERSION_SUFFIX=${PARSER_VERSION_SUFFIX-}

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

echo "--- size gate ---"
./docker/check-size.sh "$BIN"

echo "--- tests ---"
cd tests
# -k keeps going if one test crashes (e.g. setrlimit under emulation).
# check-tests.sh is the authority: it requires every expected output to exist
# and to match, and fails on anything not allowlisted. Report make's status for
# the record but do not let it short-circuit the strict check.
make_status=0
make -s -k tests PARSER_EXECUTABLE="$BIN" || make_status=$?
echo "make exit: $make_status"
../docker/check-tests.sh
