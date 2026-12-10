#!/bin/sh
# Build a clean ref (default: master) with the Docker harness and record the
# baseline binary size and known-failure count in docker/baseline.txt.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
REF=${REF:-master}
PLATFORM=${PLATFORM:-linux/arm64}
IMAGE=${IMAGE:-parser3-crypto-build}
WORK_VOLUME=${WORK_VOLUME:-parser3-crypto-work}
# Production profile by default; set to empty for a debug build.
DEFAULT_BUILDALL_OPTIONS="--strip --with-amqp --with-redis"
BUILDALL_OPTIONS=${BUILDALL_OPTIONS-"$DEFAULT_BUILDALL_OPTIONS"}
export BUILDALL_OPTIONS
# Optional local mirrors; official defaults are used by CI.
BASE_IMAGE=${BASE_IMAGE:-debian:bookworm-slim}
APT_MIRROR=${APT_MIRROR:-http://deb.debian.org}
# Baseline records the upstream version; fork suffix is for local builds only.
PARSER_VERSION_SUFFIX=
export PARSER_VERSION_SUFFIX
BASELINE_FILE=${BASELINE_FILE:-$ROOT/docker/baseline.txt}

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# Clean source export. The harness lives on the feature branch, not on master,
# so copy it in after the export. Master has the upstream tree at the root;
# devel (after T15) has it under parser3/. Normalize both to parser3/.
mkdir -p "$TMP"
if git -C "$ROOT" cat-file -e "$REF:parser3" 2>/dev/null; then
	git -C "$ROOT" archive "$REF" | tar -C "$TMP" -xf -
else
	mkdir -p "$TMP/parser3"
	git -C "$ROOT" archive "$REF" | tar -C "$TMP/parser3" -xf -
fi
rm -rf "$TMP/docker"
cp -a "$ROOT/docker" "$TMP/docker"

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

{
	echo "ref: $REF"
	echo "commit: $(git -C "$ROOT" rev-parse "$REF")"
	echo "platform: $PLATFORM"
	echo "build: $BUILDALL_OPTIONS"
	echo "$metrics"
} > "$BASELINE_FILE"

echo "--- baseline ---"
cat "$BASELINE_FILE"
