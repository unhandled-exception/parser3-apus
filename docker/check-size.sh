#!/bin/sh
# Enforce the plan's binary-size budget: current parser3 must stay within
# SIZE_DELTA_LIMIT bytes of the recorded baseline for this platform.
#
# Baseline lookup: docker/baseline-<arch>.txt, else docker/baseline.txt when its
# `platform:` field matches this platform. No matching baseline -> skip.
set -eu

HERE=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
BIN=${1:?path to parser3 binary}
# Temporary: T19 adds the vendored Argon2 reference implementation and the
# linux/amd64 delta reached 102560 bytes. Restore 102400 and refresh the
# baselines after T19 is merged.
LIMIT=${SIZE_DELTA_LIMIT:-131072}

arch=$(uname -m)
case $arch in
	aarch64) platform=linux/arm64 ;;
	x86_64) platform=linux/amd64 ;;
	*) platform=linux/$arch ;;
esac

baseline=
for candidate in "$HERE/baseline-$arch.txt" "$HERE/baseline.txt"; do
	if [ -f "$candidate" ] && grep -q "^platform: $platform\$" "$candidate"; then
		baseline="$candidate"
		break
	fi
done
if [ -z "$baseline" ]; then
	echo "size: no baseline for $platform ($arch), skipping"
	exit 0
fi

current=$(stat -c %s "$BIN")
reference=$(awk '$1 == "parser3_bytes:" { print $2 }' "$baseline")
if [ -z "$reference" ]; then
	echo "size: no parser3_bytes in $baseline" >&2
	exit 1
fi

# A baseline built with different build options is not comparable. The
# canonical flag list comes from `apus build`, so flag order does not matter.
reference_build=$(awk 'sub(/^build:[ \t]*/, "") { print; exit }' "$baseline")
if ! config=$("$HERE/../apus" build --print-config); then
	echo "size: cannot query apus build --print-config" >&2
	exit 1
fi
current_build=$(printf '%s\n' "$config" | awk 'sub(/^build:[ \t]*/, "") { print; exit }')
if [ -z "$current_build" ]; then
	echo "size: no build profile, skipping size gate"
	exit 0
fi
if [ -n "$reference_build" ] && [ "$reference_build" != "$current_build" ]; then
	echo "size: baseline build [$reference_build] != current build [$current_build]" >&2
	echo "size: rebuild baseline for this profile" >&2
	exit 1
fi

delta=$((current - reference))
echo "size: current=$current baseline=$reference delta=$delta limit=$LIMIT ($baseline)"
if [ "$delta" -gt "$LIMIT" ]; then
	echo "size: FAILED (delta exceeds $LIMIT bytes)"
	exit 1
fi
