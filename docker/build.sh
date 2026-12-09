#!/bin/sh
# Build and test Parser3 inside the linux/arm64 Debian toolchain.
# The working tree is copied into the container, so autoreconf never
# modifies tracked files on the host.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
IMAGE=${IMAGE:-parser3-crypto-build}

docker build -t "$IMAGE" "$ROOT/docker"

docker run --rm \
	-v "$ROOT:/src:ro" \
	-v parser3-crypto-work:/work \
	-w /work \
	"$IMAGE" \
	sh -eu /src/docker/run-in-container.sh
