#!/bin/sh
# Build a clean ref (default: master) with the Docker harness and record the
# baseline binary size and known-failure count in docker/baseline.txt.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
REF=${REF:-master}
PLATFORM=${PLATFORM:-linux/arm64}
IMAGE=${IMAGE:-parser3-crypto-build}
WORK_VOLUME=${WORK_VOLUME:-parser3-crypto-work}
BASELINE_FILE=${BASELINE_FILE:-$ROOT/docker/baseline.txt}

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# Clean source export. The harness lives on the feature branch, not on master,
# so copy it in after the export.
git -C "$ROOT" archive "$REF" | tar -C "$TMP" -xf -
cp -a "$ROOT/docker" "$TMP/docker"

docker build --platform "$PLATFORM" -t "$IMAGE" "$ROOT/docker"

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
	echo "$metrics"
} > "$BASELINE_FILE"

echo "--- baseline ---"
cat "$BASELINE_FILE"
