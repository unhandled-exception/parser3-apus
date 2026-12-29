#!/bin/sh
# Runs inside the toolchain container.
# /src is the read-only working tree, /work is a build volume.
set -eu

rm -rf /work/parser3 /work/docker /work/bin /work/build /work/home
# Bundled libraries stay in /work/lib across runs; parser3/, build/, bin/ and
# home/ are rebuilt every run. gnome/, gmime/ and src/ are leftovers from the
# buildall layout and are removed once.
rm -rf /work/gnome /work/gmime /work/src
mkdir -p /work/home

# Copy only the build harness, the upstream tree, the vendored sources and the
# lint config; other root meta is not needed.
# --no-same-owner: the checkout may be owned by a different UID (GitHub
# Actions uses 1001) while the container runs as root; Parser3 safe mode
# rejects config files owned by a foreign user.
# Add VERSION: apus build needs it for the fork version (PARSER_VERSION_FORK=1).
set -- apus bench docker lib_src parser3 tools .clang-tidy VERSION
[ -d /src/unit ] && set -- "$@" unit
# Stage the archive: a failing pipeline would otherwise be invisible in POSIX sh.
tar -C /src -cf /work/copy.tar "$@" || { echo "cannot archive /src" >&2; exit 1; }
tar -C /work --no-same-owner -xf /work/copy.tar || { echo "cannot unpack into /work" >&2; exit 1; }
rm -f /work/copy.tar
# Do not reuse outputs generated on the host (different OS/compiler).
find /work/parser3/tests/outputs -type f -name '*.processed' -delete 2>/dev/null || true

cd /work
export HOME=/work/home

profile=$(./apus build --print-config) || { echo "cannot query apus build --print-config" >&2; exit 1; }
flags=$(printf '%s\n' "$profile" | awk 'sub(/^build:[ \t]*/, "") { print; exit }')
echo "--- apus build: ${flags:-no profile} ---"
./apus build

BIN=/work/bin/parser3
echo "--- binary ---"
ls -l "$BIN"
size "$BIN" || true

if ! "$BIN" -h 2>&1 | grep -q ' openssl/'; then
	echo "version output has no 'openssl/' feature token" >&2
	exit 1
fi
if ! "$BIN" -h 2>&1 | grep -q ' gost-engine/'; then
	echo "version output has no 'gost-engine/' feature token" >&2
	exit 1
fi
case " $flags " in
	*" --lto "*)
		if ! "$BIN" -h 2>&1 | grep -q ' lto '; then
			echo "version output has no 'lto' feature token for --lto build" >&2
			exit 1
		fi
		;;
	*)
		if "$BIN" -h 2>&1 | grep -q ' lto '; then
			echo "version output has 'lto' feature token without --lto" >&2
			exit 1
		fi
		;;
esac
if ! ldd "$BIN" | grep -q '/work/bin/lib/libcrypto'; then
	echo "$BIN does not load libcrypto from /work/bin/lib" >&2
	ldd "$BIN" >&2
	exit 1
fi
if [ ! -f /work/bin/lib/gostprov.so ]; then
	echo "vendored gostprov.so is missing from /work/bin/lib" >&2
	exit 1
fi
sh /work/tools/apus/check-openssl-abi.sh /work/bin/lib/libcrypto.so.3
echo "--- OpenSSL checks: version tokens, libcrypto ABI and gostprov OK ---"

echo "--- summary ---"
stat -c 'parser3_bytes: %s' "$BIN"
size "$BIN" | awk 'NR==2 { print "size_text: "$1; print "size_data: "$2; print "size_bss: "$3 }'

if [ -d /work/unit ]; then
	echo "--- unit tests ---"
	make -C /work/unit clean >/dev/null 2>&1 || true
	make -C /work/unit test
fi

if [ "${SKIP_SIZE_GATE:-}" != 1 ]; then
	echo "--- size gate ---"
	/work/docker/check-size.sh "$BIN"
fi

echo "--- tests ---"
cd /work/parser3/tests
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
		# The Parser3 build tree lives under build/parser3 since T36.
		cd /work/build/parser3/src/classes
		for source in apus_*.C; do
			[ -f "$source" ] || continue
			object=${source%.C}
			rm -f "$object.lo" "$object.o" ".libs/$object.o" compile_commands.json
			bear --output compile_commands.json -- make "$object.lo"
			clang-tidy -p . "$source"
		done
	) || lint_status=$?
fi
/work/docker/check-tests.sh
[ "$lint_status" = 0 ] || exit "$lint_status"
