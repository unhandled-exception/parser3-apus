#!/bin/sh
# Run the build/test harness in the toolchain container.
# Usage: run-container.sh <source-dir> <work-volume> <image> <platform>
set -eu

SRC=${1:?source directory}
VOLUME=${2:?work volume}
IMAGE=${3:?image}
PLATFORM=${4:?platform}
DEFAULT_BUILDALL_OPTIONS="--strip --with-amqp --with-redis"
BUILDALL_OPTIONS=${BUILDALL_OPTIONS-"$DEFAULT_BUILDALL_OPTIONS"}
PARSER_VERSION_SUFFIX=${PARSER_VERSION_SUFFIX-}
PARSER_AUTHOR_SUFFIX=${PARSER_AUTHOR_SUFFIX-}
PARSER_COPYRIGHT_LINE=${PARSER_COPYRIGHT_LINE-}

docker run --rm \
	--platform "$PLATFORM" \
	-e "BUILDALL_OPTIONS=$BUILDALL_OPTIONS" \
	-e "LINT_APUS=${LINT_APUS:-}" \
	-e "PARSER_VERSION_SUFFIX=$PARSER_VERSION_SUFFIX" \
	-e "PARSER_AUTHOR_SUFFIX=$PARSER_AUTHOR_SUFFIX" \
	-e "PARSER_COPYRIGHT_LINE=$PARSER_COPYRIGHT_LINE" \
	-v "$SRC:/src:ro" \
	-v "$VOLUME:/work" \
	-w /work \
	"$IMAGE" \
	sh -eu /src/docker/run-in-container.sh
