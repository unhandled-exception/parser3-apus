#!/bin/sh
# Build and run the Python/Go reference implementations in Docker.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
IMAGE=${IMAGE:-parser3-crypto-ref}
PLATFORM=${PLATFORM:-linux/arm64}
GO_IMAGE=${GO_IMAGE:-golang:1.27.5-bookworm}
PYTHON_IMAGE=${PYTHON_IMAGE:-python:3.15-slim-bookworm}

docker build --platform "$PLATFORM" \
	--build-arg GO_IMAGE="$GO_IMAGE" \
	--build-arg PYTHON_IMAGE="$PYTHON_IMAGE" \
	-f "$ROOT/docker/ref.Dockerfile" \
	-t "$IMAGE" "$ROOT"

docker run --rm --platform "$PLATFORM" \
	-v "$ROOT:/src:ro" \
	"$IMAGE" \
	sh -eu /src/ref/test.sh
