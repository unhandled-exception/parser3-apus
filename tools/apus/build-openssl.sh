#!/bin/sh
# Build the vendored OpenSSL into lib/openssl.
#
# Shared by unit/Makefile, tools/lint-apus.sh and tools/bench-crypto.sh
# through tools/apus/vendored.sh (apus build sources that file directly).
# Uses the same archive, flags and stamp as the full build; it does not build
# gost-engine.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
. "$ROOT/tools/apus/version.sh"

LIB_SRC=${APUS_LIB_SRC:-"$ROOT/lib_src"}
LIB=${APUS_LIB_DIR:-"$ROOT/lib"}
BUILD=${APUS_BUILD_DIR:-"$ROOT/build"}
jobs=${APUS_JOBS:-}
if [ -z "$jobs" ]; then
	jobs=$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 1)
fi

die() {
	echo "build-openssl: $*" >&2
	exit 1
}

. "$ROOT/tools/apus/vendored.sh"

vendored_build_openssl
