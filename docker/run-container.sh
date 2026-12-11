#!/bin/sh
# Run the build/test harness in the toolchain container.
# Usage: run-container.sh <source-dir> <work-volume> <image> <platform>
set -eu

SRC=${1:?source directory}
VOLUME=${2:?work volume}
IMAGE=${3:?image}
PLATFORM=${4:?platform}
DEFAULT_APUS_BUILD_OPTIONS="--strip --with-amqp --with-redis"
APUS_BUILD_OPTIONS=${APUS_BUILD_OPTIONS-"$DEFAULT_APUS_BUILD_OPTIONS"}

# Only forward branding overrides that were actually set: an empty
# PARSER_VERSION_SUFFIX would disable the PARSER_VERSION_FORK default.
set -- \
	-e "APUS_BUILD_OPTIONS=$APUS_BUILD_OPTIONS" \
	-e "PARSER_VERSION_FORK=${PARSER_VERSION_FORK:-0}" \
	-e "LINT_APUS=${LINT_APUS:-}"
[ "${PARSER_VERSION_SUFFIX+set}" = set ] && set -- "$@" -e "PARSER_VERSION_SUFFIX=$PARSER_VERSION_SUFFIX"
[ "${PARSER_AUTHOR_SUFFIX+set}" = set ] && set -- "$@" -e "PARSER_AUTHOR_SUFFIX=$PARSER_AUTHOR_SUFFIX"
[ "${PARSER_COPYRIGHT_LINE+set}" = set ] && set -- "$@" -e "PARSER_COPYRIGHT_LINE=$PARSER_COPYRIGHT_LINE"

docker run --rm \
	--platform "$PLATFORM" \
	"$@" \
	-v "$SRC:/src:ro" \
	-v "$VOLUME:/work" \
	-w /work \
	"$IMAGE" \
	sh -eu /src/docker/run-in-container.sh
