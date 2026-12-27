#!/bin/sh
# LTO flags for Parser3 C++ builds (sourced, not executed).
#
# resolve_lto_flags reads build_lto; when it is set, detects GCC or Clang
# through CXX (or the first compiler found), probes compilation, linking and
# running, and sets LTO_CXXFLAGS / LTO_LDFLAGS. Callers provide die().

LTO_CXXFLAGS=
LTO_LDFLAGS=

resolve_lto_flags() {
	[ -n "$build_lto" ] || return 0

	lto_cxx=${CXX:-}
	if [ -z "$lto_cxx" ]; then
		for candidate in g++ c++ clang++; do
			if command -v "$candidate" >/dev/null 2>&1; then
				lto_cxx=$candidate
				break
			fi
		done
	fi
	[ -n "$lto_cxx" ] || die "--lto: C++ compiler not found (set CXX); supported compilers: GCC and Clang"

	set -f
	# shellcheck disable=SC2086
	lto_macros=$(printf '' | $lto_cxx -dM -E -x c++ - 2>/dev/null || true)
	if printf '%s\n' "$lto_macros" | grep -q '^#define __clang__ '; then
		LTO_CXXFLAGS="-flto"
		LTO_LDFLAGS="-flto"
	elif printf '%s\n' "$lto_macros" | grep -q '^#define __GNUC__ '; then
		LTO_CXXFLAGS="-flto=auto -fno-fat-lto-objects"
		LTO_LDFLAGS="-flto=auto"
	else
		set +f
		die "--lto: C++ compiler '$lto_cxx' is not supported or not found; supported compilers: GCC and Clang"
	fi
	set +f

	lto_probe_dir=$(mktemp -d "${TMPDIR:-/tmp}/apus-lto-probe.XXXXXX") || die "--lto: cannot create probe directory"
	cat > "$lto_probe_dir/probe.C" <<'PROBE'
#include <cstdio>
int main() {
	std::puts("ok");
	return 0;
}
PROBE
	set -f
	# shellcheck disable=SC2086
	if ! $lto_cxx $LTO_CXXFLAGS "$lto_probe_dir/probe.C" $LTO_LDFLAGS -o "$lto_probe_dir/probe" >"$lto_probe_dir/log" 2>&1; then
		set +f
		cat "$lto_probe_dir/log" >&2
		rm -rf "$lto_probe_dir"
		die "--lto: cannot compile and link with '$lto_cxx' ($LTO_CXXFLAGS / $LTO_LDFLAGS); check the LTO linker plugin or remove --lto"
	fi
	set +f
	if ! "$lto_probe_dir/probe" >/dev/null 2>&1; then
		rm -rf "$lto_probe_dir"
		die "--lto: probe binary produced by '$lto_cxx' failed to run"
	fi
	rm -rf "$lto_probe_dir"
}
