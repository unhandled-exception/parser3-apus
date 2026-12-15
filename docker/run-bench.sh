#!/bin/sh
# Run the pa_apus_crypto benchmark inside the toolchain image.
# Usage: docker/run-bench.sh [bench-crypto.sh options ...]
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
IMAGE=${IMAGE:-parser3-apus-build}
PLATFORM=${PLATFORM:-linux/arm64}

docker run --rm --platform "$PLATFORM" \
	-v "$ROOT:/src:ro" \
	"$IMAGE" \
	sh -eu -c '
		mkdir -p /tmp/work
		cp -a /src/. /tmp/work/
		cd /tmp/work
		exec ./tools/bench-crypto.sh "$@"
	' sh "$@"
