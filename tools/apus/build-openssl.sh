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

LIB_SRC="$ROOT/lib_src"
LIB="$ROOT/lib"
BUILD="$ROOT/build"
jobs=$(apus_default_jobs)

die() {
	echo "build-openssl: $*" >&2
	exit 1
}

. "$ROOT/tools/apus/vendored.sh"

vendored_build_openssl
