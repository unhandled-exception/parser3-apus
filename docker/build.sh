#!/bin/sh
# Build and test Parser3 inside the linux/arm64 Debian toolchain.
# The working tree is copied into the container, so autoreconf never
# modifies tracked files on the host.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
IMAGE=${IMAGE:-parser3-apus-build}
PLATFORM=${PLATFORM:-linux/arm64}
WORK_VOLUME=${WORK_VOLUME:-parser3-apus-work}
# Production profile by default; set to empty for a debug build.
DEFAULT_BUILDALL_OPTIONS="--strip --with-amqp --with-redis"
BUILDALL_OPTIONS=${BUILDALL_OPTIONS-"$DEFAULT_BUILDALL_OPTIONS"}
export BUILDALL_OPTIONS
# Optional local mirrors; official defaults are used by CI.
BASE_IMAGE=${BASE_IMAGE:-debian:bookworm-slim}
APT_MIRROR=${APT_MIRROR:-http://deb.debian.org}
# Fork versioning: PARSER_VERSION_FORK=1 adds "-apus-$(cat VERSION)".
PARSER_VERSION_FORK=${PARSER_VERSION_FORK:-}
if [ "$PARSER_VERSION_FORK" = 1 ] && [ -z "${PARSER_VERSION_SUFFIX+set}" ]; then
	fork_version=$(cat "$ROOT/VERSION")
	[ -n "$fork_version" ] || { echo "VERSION is empty" >&2; exit 1; }
	PARSER_VERSION_SUFFIX="-apus-$fork_version"
fi
PARSER_VERSION_SUFFIX=${PARSER_VERSION_SUFFIX-}
# Optional adapter clang-tidy pass inside the container.
LINT_APUS=${LINT_APUS:-}
export LINT_APUS
if [ "$PARSER_VERSION_FORK" = 1 ]; then
	PARSER_AUTHOR_SUFFIX=${PARSER_AUTHOR_SUFFIX-", Oleg Volchkov <oleg@volchkov.net>"}
	PARSER_COPYRIGHT_LINE=${PARSER_COPYRIGHT_LINE-"Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)"}
fi
export PARSER_VERSION_SUFFIX PARSER_AUTHOR_SUFFIX PARSER_COPYRIGHT_LINE

echo "--- source ---"
git -C "$ROOT" rev-parse HEAD
git -C "$ROOT" status --porcelain

docker build --platform "$PLATFORM" \
	--build-arg BASE_IMAGE="$BASE_IMAGE" \
	--build-arg APT_MIRROR="$APT_MIRROR" \
	-t "$IMAGE" "$ROOT/docker"

"$ROOT/docker/run-container.sh" \
	"$ROOT" "$WORK_VOLUME" "$IMAGE" "$PLATFORM"
