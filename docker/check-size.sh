#!/bin/sh
# Enforce the plan's binary-size budget: current parser3 must stay within
# SIZE_DELTA_LIMIT bytes of the recorded baseline for this platform.
#
# Baseline lookup: docker/baseline-<arch>.txt, else docker/baseline.txt when its
# `platform:` field matches this platform. No matching baseline -> skip.
set -eu

HERE=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
BIN=${1:?path to parser3 binary}
LIMIT=${SIZE_DELTA_LIMIT:-102400}

arch=$(uname -m)
case $arch in
	aarch64) platform=linux/arm64 ;;
	x86_64) platform=linux/amd64 ;;
	*) platform=linux/$arch ;;
esac

baseline="$HERE/baseline-$arch.txt"
if [ ! -f "$baseline" ]; then
	baseline="$HERE/baseline.txt"
	if [ ! -f "$baseline" ] || ! grep -q "^platform: $platform\$" "$baseline"; then
		echo "size: no baseline for $platform ($arch), skipping"
		exit 0
	fi
fi

current=$(stat -c %s "$BIN")
reference=$(awk '$1 == "parser3_bytes:" { print $2 }' "$baseline")
if [ -z "$reference" ]; then
	echo "size: no parser3_bytes in $baseline" >&2
	exit 1
fi

delta=$((current - reference))
echo "size: current=$current baseline=$reference delta=$delta limit=$LIMIT ($baseline)"
if [ "$delta" -gt "$LIMIT" ]; then
	echo "size: FAILED (delta exceeds $LIMIT bytes)"
	exit 1
fi
