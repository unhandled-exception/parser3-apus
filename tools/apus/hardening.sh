#!/bin/sh
# Hardening flags for the Parser3 build (sourced, not executed).
#
# resolve_hardening_flags sets:
#   HARDENING_CFLAGS   compile flags for the Parser3 C and C++ sources
#   HARDENING_LDFLAGS  linker flags for the Parser3 binary
#   HARDENING_SUMMARY  human-readable set for the build log and receipt
#
# Linux gets FORTIFY_SOURCE (probed: =3, then =2, then off with a warning),
# -fstack-protector-strong and -Wl,-z,relro,-z,now. macOS gets only
# -fstack-protector-strong: the SDK and libc++ already enable FORTIFY_SOURCE=2
# and hardening, and ld64 rejects -z. Other platforms get nothing. Vendored
# libraries are not hardened: their build systems own CFLAGS (ADR 0018).

HARDENING_CFLAGS=
HARDENING_LDFLAGS=
HARDENING_SUMMARY=

# Compile a small C file with the build's own optimization flags (CFLAGS or
# the -g -O2 default) and -D_FORTIFY_SOURCE=$1. The probe succeeds only when
# the compiler accepts the level, glibc reports it through __USE_FORTIFY_LEVEL
# (when defined) and the object references a fortified *_chk call. At -O0 the
# headers disable FORTIFY and the probe fails, so the caller falls back.
apus_fortify_probe() {
	probe_level=$1
	probe_cc=${CC:-cc}
	probe_dir=$(mktemp -d "${TMPDIR:-/tmp}/apus-fortify-probe.XXXXXX") || return 2
	cat > "$probe_dir/probe.c" <<'PROBE'
#include <stdio.h>
#include <string.h>
#if defined __USE_FORTIFY_LEVEL && __USE_FORTIFY_LEVEL < APUS_FORTIFY_PROBE_LEVEL
# error "FORTIFY_SOURCE level is not active"
#endif
void apus_fortify_probe(char *dst, const char *src, int n) {
	char buf[16];
	snprintf(buf, sizeof buf, "%d:%s", n, src);
	memcpy(dst, buf, sizeof buf);
}
PROBE
	set -f
	# shellcheck disable=SC2086
	if ! $probe_cc ${CFLAGS:--g -O2} -D_FORTIFY_SOURCE="$probe_level" \
		-DAPUS_FORTIFY_PROBE_LEVEL="$probe_level" \
		-c "$probe_dir/probe.c" -o "$probe_dir/probe.o" >"$probe_dir/log" 2>&1; then
		set +f
		rm -rf "$probe_dir"
		return 1
	fi
	set +f
	# Fortified calls look like __snprintf_chk / __memcpy_chk; do not count
	# __stack_chk_fail from a default stack protector.
	if grep -aEq '__[A-Za-z0-9]+_chk([^A-Za-z0-9_]|$)' "$probe_dir/probe.o" 2>/dev/null; then
		rm -rf "$probe_dir"
		return 0
	fi
	rm -rf "$probe_dir"
	return 1
}

# $1 is the OS name (uname -s); tests pass another OS explicitly.
resolve_hardening_flags() {
	hardening_os=${1:-$(uname -s)}
	HARDENING_CFLAGS=
	HARDENING_LDFLAGS=
	case "$hardening_os" in
		Linux)
			fortify_level=
			probe_status=0
			apus_fortify_probe 3 || probe_status=$?
			if [ "$probe_status" -eq 0 ]; then
				fortify_level=3
			elif [ "$probe_status" -eq 1 ]; then
				probe_status=0
				apus_fortify_probe 2 || probe_status=$?
				if [ "$probe_status" -eq 0 ]; then
					fortify_level=2
				fi
			fi
			if [ -n "$fortify_level" ]; then
				HARDENING_CFLAGS="-D_FORTIFY_SOURCE=$fortify_level"
			elif [ "$probe_status" -eq 2 ]; then
				echo "apus build: -D_FORTIFY_SOURCE disabled: cannot create FORTIFY probe directory" >&2
			else
				echo "apus build: -D_FORTIFY_SOURCE disabled: compiler probe failed (FORTIFY_SOURCE requires optimization, e.g. -O2)" >&2
			fi
			HARDENING_CFLAGS="${HARDENING_CFLAGS:+$HARDENING_CFLAGS }-fstack-protector-strong"
			HARDENING_LDFLAGS="-Wl,-z,relro,-z,now"
			;;
		Darwin)
			HARDENING_CFLAGS="-fstack-protector-strong"
			;;
	esac
	if [ -n "$HARDENING_LDFLAGS" ]; then
		HARDENING_SUMMARY="$HARDENING_CFLAGS / $HARDENING_LDFLAGS"
	elif [ -n "$HARDENING_CFLAGS" ]; then
		HARDENING_SUMMARY="$HARDENING_CFLAGS"
	else
		HARDENING_SUMMARY=none
	fi
}
