#!/bin/sh
# Run the build/test harness in the toolchain container.
# Usage: run-container.sh <source-dir> <work-volume> <image> <platform>
set -eu

SRC=${1:?source directory}
VOLUME=${2:?work volume}
IMAGE=${3:?image}
PLATFORM=${4:?platform}

docker run --rm \
	--platform "$PLATFORM" \
	-v "$SRC:/src:ro" \
	-v "$VOLUME:/work" \
	-w /work \
	"$IMAGE" \
	sh -eu /src/docker/run-in-container.sh
