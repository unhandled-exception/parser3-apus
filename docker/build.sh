#!/bin/sh
# Build and test Parser3 inside the linux/arm64 Debian toolchain.
# The working tree is copied into the container, so autoreconf never
# modifies tracked files on the host.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
IMAGE=${IMAGE:-parser3-apus-build}
PLATFORM=${PLATFORM:-linux/arm64}
WORK_VOLUME=${WORK_VOLUME:-parser3-apus-work}
# apus build has no built-in profile: forward the override and warn when it is
# missing, so a local container build without the production profile is visible.
if [ "${APUS_BUILD_OPTIONS+set}" = set ]; then
	export APUS_BUILD_OPTIONS
else
	echo "warning: APUS_BUILD_OPTIONS is not set; building without the production profile" >&2
fi
# Optional local mirrors; official defaults are used by CI.
BASE_IMAGE=${BASE_IMAGE:-debian:bookworm-slim}
APT_MIRROR=${APT_MIRROR:-http://deb.debian.org}
# CI and baseline use the upstream version; fork branding is opt-in here and
# applied by `apus build` (PARSER_VERSION_FORK=1, or an explicit suffix).
PARSER_VERSION_FORK=${PARSER_VERSION_FORK:-0}
export PARSER_VERSION_FORK
# Optional adapter clang-tidy pass inside the container.
LINT_APUS=${LINT_APUS:-}
export LINT_APUS

echo "--- source ---"
git -C "$ROOT" rev-parse HEAD
git -C "$ROOT" status --porcelain

case "${DOCKER_BUILD_CACHE:-}" in
	"")
		docker build --platform "$PLATFORM" \
			--build-arg BASE_IMAGE="$BASE_IMAGE" \
			--build-arg APT_MIRROR="$APT_MIRROR" \
			-t "$IMAGE" "$ROOT/docker"
		;;
	gha)
		docker buildx build --platform "$PLATFORM" \
			--build-arg BASE_IMAGE="$BASE_IMAGE" \
			--build-arg APT_MIRROR="$APT_MIRROR" \
			--cache-from=type=gha,scope=docker-build \
			--cache-to=type=gha,mode=max,scope=docker-build \
			--load \
			-t "$IMAGE" "$ROOT/docker"
		;;
	*)
		echo "unsupported DOCKER_BUILD_CACHE: $DOCKER_BUILD_CACHE" >&2
		exit 1
		;;
esac

"$ROOT/docker/run-container.sh" \
	"$ROOT" "$WORK_VOLUME" "$IMAGE" "$PLATFORM"
