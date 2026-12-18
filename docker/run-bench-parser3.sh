#!/bin/sh
# Run the Parser3 benchmark inside the toolchain image using the build
# volume prepared by docker/build.sh.
set -eu

IMAGE=${IMAGE:-parser3-apus-build}
PLATFORM=${PLATFORM:-linux/arm64}
WORK_VOLUME=${WORK_VOLUME:-parser3-apus-work}

docker run --rm \
	--platform "$PLATFORM" \
	-e "PARSER_VERSION_FORK=${PARSER_VERSION_FORK:-0}" \
	-v "$WORK_VOLUME:/work" \
	-w /work \
	"$IMAGE" \
	sh -eu -c '
		[ -x ./bin/parser3 ] || {
			echo "run-bench-parser3: run docker/build.sh first to populate the work volume" >&2
			exit 1
		}
		exec ./tools/bench-parser3.sh "$@"
	' sh "$@"
