#!/bin/sh
# Run the build/test harness in the toolchain container.
# Usage: run-container.sh <source-dir> <work-volume> <image> <platform>
set -eu

SRC=${1:?source directory}
VOLUME=${2:?work volume}
IMAGE=${3:?image}
PLATFORM=${4:?platform}
# There is no profile default: forward APUS_BUILD_OPTIONS only when the caller
# set it explicitly.
set -- \
	-e "PARSER_VERSION_FORK=${PARSER_VERSION_FORK:-0}" \
	-e "LINT_APUS=${LINT_APUS:-}"
[ "${APUS_BUILD_OPTIONS+set}" = set ] && set -- "$@" -e "APUS_BUILD_OPTIONS=$APUS_BUILD_OPTIONS"
[ "${SKIP_SIZE_GATE+set}" = set ] && set -- "$@" -e "SKIP_SIZE_GATE=$SKIP_SIZE_GATE"
[ "${PARSER_VERSION_SUFFIX+set}" = set ] && set -- "$@" -e "PARSER_VERSION_SUFFIX=$PARSER_VERSION_SUFFIX"
[ "${PARSER_AUTHOR_SUFFIX+set}" = set ] && set -- "$@" -e "PARSER_AUTHOR_SUFFIX=$PARSER_AUTHOR_SUFFIX"
[ "${PARSER_COPYRIGHT_LINE+set}" = set ] && set -- "$@" -e "PARSER_COPYRIGHT_LINE=$PARSER_COPYRIGHT_LINE"
if [ -n "${WORK_LIB_DIR:-}" ]; then
	mkdir -p "$WORK_LIB_DIR"
	set -- "$@" -v "$WORK_LIB_DIR:/work/lib"
fi

docker run --rm \
	--platform "$PLATFORM" \
	"$@" \
	-v "$SRC:/src:ro" \
	-v "$VOLUME:/work" \
	-w /work \
	"$IMAGE" \
	sh -eu /src/docker/run-in-container.sh
