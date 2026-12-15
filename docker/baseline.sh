#!/bin/sh
# Build a clean ref with the Docker harness and record baseline binary size and
# known-failure count in BASELINE_FILE. Defaults: REF=master for cifra and
# REF=apus-dev for --with-system-openssl; BASELINE_FILE is profile-specific
# (docker/baseline.txt vs docker/baseline-x86_64-openssl.txt / baseline-openssl.txt).
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
PLATFORM=${PLATFORM:-linux/arm64}
IMAGE=${IMAGE:-parser3-apus-build}
WORK_VOLUME=${WORK_VOLUME:-parser3-apus-work}
# A baseline is a measurement of a specific profile, so require it explicitly:
# apus build has no implicit profile and a baseline without one is meaningless.
[ -n "${APUS_BUILD_OPTIONS-}" ] || {
	echo "baseline: set APUS_BUILD_OPTIONS, e.g. '--strip --with-amqp --with-redis'" >&2
	exit 1
}
export APUS_BUILD_OPTIONS
is_openssl=0
case " $APUS_BUILD_OPTIONS " in
	*" --with-system-openssl "*) is_openssl=1 ;;
esac
# master has no system OpenSSL backend, so its profile baseline must come from
# the fork line; cifra baselines keep measuring pristine upstream master.
if [ -z "${REF-}" ]; then
	if [ "$is_openssl" = 1 ]; then
		REF=apus-dev
	else
		REF=master
	fi
fi
# Optional local mirrors; official defaults are used in CI.
BASE_IMAGE=${BASE_IMAGE:-debian:bookworm-slim}
APT_MIRROR=${APT_MIRROR:-http://deb.debian.org}
# The baseline records the upstream version: no fork suffix, no fork branding.
# PARSER_VERSION_FORK=0 cancels the default; an explicit empty suffix also
# neutralises an ambient PARSER_VERSION_SUFFIX from the caller's environment.
PARSER_VERSION_FORK=0
PARSER_VERSION_SUFFIX=
export PARSER_VERSION_FORK PARSER_VERSION_SUFFIX
default_baseline=$ROOT/docker/baseline.txt
if [ "$is_openssl" = 1 ]; then
	case $PLATFORM in
		linux/amd64) default_baseline=$ROOT/docker/baseline-x86_64-openssl.txt ;;
		linux/arm64) default_baseline=$ROOT/docker/baseline-openssl.txt ;;
		*)
			echo "baseline: unsupported OpenSSL baseline platform: $PLATFORM" >&2
			exit 1
			;;
	esac
fi
BASELINE_FILE=${BASELINE_FILE:-$default_baseline}
# Generating a baseline must not compare against the baseline it is replacing.
SKIP_SIZE_GATE=1
export SKIP_SIZE_GATE

TMP=$(mktemp -d)
tmp_baseline=
trap 'rm -rf "$TMP"; [ -z "$tmp_baseline" ] || rm -f "$tmp_baseline"' EXIT

# Clean source export. The harness lives on the feature branch, not on master,
# so copy it in after the export. Master has the upstream tree at the root;
# apus-dev (after T15) has it under parser3/. Normalize both to parser3/.
mkdir -p "$TMP"
if git -C "$ROOT" cat-file -e "$REF:parser3" 2>/dev/null; then
	git -C "$ROOT" archive "$REF" | tar -C "$TMP" -xf -
else
	mkdir -p "$TMP/parser3"
	git -C "$ROOT" archive "$REF" | tar -C "$TMP/parser3" -xf -
fi
# Harness and vendored sources always come from the working tree: master has
# neither apus/ nor lib_src/, and the comparison must use today's toolchain.
rm -rf "$TMP/docker" "$TMP/tools" "$TMP/lib_src" "$TMP/apus"
cp -a "$ROOT/docker" "$TMP/docker"
cp -a "$ROOT/tools" "$TMP/tools"
cp -a "$ROOT/lib_src" "$TMP/lib_src"
cp -a "$ROOT/apus" "$TMP/apus"
cp -a "$ROOT/VERSION" "$TMP/VERSION"

docker build --platform "$PLATFORM" \
	--build-arg BASE_IMAGE="$BASE_IMAGE" \
	--build-arg APT_MIRROR="$APT_MIRROR" \
	-t "$IMAGE" "$ROOT/docker"

OUT="$TMP/out"
# No pipeline: if the build fails, `set -e` aborts before baseline.txt is written.
"$ROOT/docker/run-container.sh" \
	"$TMP" "$WORK_VOLUME" "$IMAGE" "$PLATFORM" > "$OUT"

cat "$OUT"

# Collect metrics before touching BASELINE_FILE: a grep miss must not leave a
# half-written committed-file-shaped baseline.
metrics=$(grep -E '^(parser3_bytes|size_text|size_data|size_bss|tests:)' "$OUT")
if ! config=$(cd "$TMP" && ./apus build --print-config); then
	echo "baseline: cannot query apus build --print-config" >&2
	exit 1
fi
build_flags=$(printf '%s\n' "$config" | awk 'sub(/^build:[ \t]*/, "") { print; exit }')

tmp_baseline="${BASELINE_FILE}.tmp.$$"
{
	echo "ref: $REF"
	echo "commit: $(git -C "$ROOT" rev-parse "$REF")"
	echo "platform: $PLATFORM"
	echo "build: $build_flags"
	echo "$metrics"
} > "$tmp_baseline"
mv "$tmp_baseline" "$BASELINE_FILE"
tmp_baseline=

echo "--- baseline ---"
cat "$BASELINE_FILE"
