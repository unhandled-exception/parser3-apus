#!/bin/sh
# Enforce the plan's binary-size budget: current parser3 must stay within
# SIZE_DELTA_LIMIT bytes of the recorded baseline for this platform and build
# profile.
#
# Baseline lookup: docker/baseline*.txt files whose `platform:` and `build:`
# match the current platform and `apus build --print-config`. No platform
# baseline -> skip; a platform baseline for another profile -> fail with the
# profile mismatch (rebuild baseline for the profile), except an LTO profile
# without its own matching baseline: skip with a warning, never compare LTO
# with a non-LTO baseline.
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

if ! config=$("$HERE/../apus" build --print-config); then
	echo "size: cannot query apus build --print-config" >&2
	exit 1
fi
current_build=$(printf '%s\n' "$config" | awk 'sub(/^build:[ \t]*/, "") { print; exit }')
if [ -z "$current_build" ]; then
	echo "size: no build profile, skipping size gate"
	exit 0
fi

baseline=
first_platform_baseline=
for candidate in "$HERE"/baseline*.txt; do
	[ -f "$candidate" ] || continue
	grep -q "^platform: $platform\$" "$candidate" || continue
	[ -n "$first_platform_baseline" ] || first_platform_baseline=$candidate
	reference_build=$(awk 'sub(/^build:[ \t]*/, "") { print; exit }' "$candidate")
	if [ "$reference_build" = "$current_build" ]; then
		baseline=$candidate
		break
	fi
done
if [ -z "$baseline" ]; then
	if [ -z "$first_platform_baseline" ]; then
		echo "size: no baseline for $platform ($arch), skipping"
		exit 0
	fi
	case " $current_build " in
		*" --lto "*)
			echo "size: no baseline for LTO profile [$current_build], skipping (LTO binary is not compared with non-LTO baseline)" >&2
			exit 0
			;;
	esac
	reference_build=$(awk 'sub(/^build:[ \t]*/, "") { print; exit }' "$first_platform_baseline")
	echo "size: baseline build [$reference_build] != current build [$current_build]" >&2
	echo "size: rebuild baseline for this profile" >&2
	exit 1
fi

current=$(wc -c < "$BIN" | tr -d ' ')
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
