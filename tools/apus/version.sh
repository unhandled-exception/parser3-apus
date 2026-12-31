#!/bin/sh
# Version helpers for `apus` and `tools/apus/build.sh` (sourced, not executed).
# Requires $ROOT to point at the repository root. The version is derived from
# files only — never from git — so a source archive builds with the same string
# as a checkout.

# Upstream Parser3 version, e.g. 3.5.2rc.
apus_upstream_version() {
	sed -n 's/^AC_INIT(parser,[[:space:]]*\([^)]*\)).*/\1/p' "$ROOT/parser3/configure.ac" | head -n 1
}

# Effective suffix. An explicit PARSER_VERSION_SUFFIX (even an empty one) wins;
# otherwise PARSER_VERSION_FORK=1 (the default) appends -apus-$(cat VERSION).
apus_version_suffix() {
	if [ -n "${PARSER_VERSION_SUFFIX+set}" ]; then
		apus_check_suffix "$PARSER_VERSION_SUFFIX" || return 1
		printf '%s' "$PARSER_VERSION_SUFFIX"
		return 0
	fi
	[ "${PARSER_VERSION_FORK-1}" = 1 ] || return 0
	fork=$(tr -d '\r\n' < "$ROOT/VERSION")
	[ -n "$fork" ] || { echo "VERSION is empty" >&2; return 1; }
	suffix="-apus-$fork"
	apus_check_suffix "$suffix" VERSION || return 1
	printf '%s' "$suffix"
}

# Vendored component archive name in lib_src/ (openssl-<ver>.tar.gz,
# gost-engine-<ver>.tar.gz), including an optional leading v in <ver>.
# Exactly one archive must exist; a stale archive alongside the new one fails
# loudly.
apus_vendored_archive() {
	_label=$1
	_prefix=$2
	set +f
	set -- "$ROOT/lib_src/$_prefix"*.tar.gz
	set -f
	if [ $# -ne 1 ] || [ ! -f "$1" ]; then
		echo "apus: expected exactly one lib_src/$_prefix*.tar.gz for $_label" >&2
		return 1
	fi
	printf '%s' "${1##*/}"
}

# Vendored component version from its archive name in lib_src/. The version
# never includes the leading v of the archive name, while unpack and checksum
# paths use apus_vendored_archive directly.
apus_vendored_version() {
	_label=$1
	_prefix=$2
	_archive=$(apus_vendored_archive "$_label" "$_prefix") || return 1
	_base=${_archive#"$_prefix"}
	_base=${_base%.tar.gz}
	_base=${_base#v}
	if [ -z "$_base" ]; then
		echo "apus: cannot determine $_label version from $_archive" >&2
		return 1
	fi
	printf '%s' "$_base"
}

# Release version for archive names: SemVer from VERSION (for example 0.7.0
# or 0.7.0-dev), never the full <base>-apus-<version> string.
apus_release_version() {
	_version=$(tr -d '\r\n' < "$ROOT/VERSION")
	[ -n "$_version" ] || { echo "VERSION is empty" >&2; return 1; }
	if ! printf '%s\n' "$_version" |
		grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'; then
		echo "VERSION is not a SemVer release version: $_version" >&2
		return 1
	fi
	printf '%s' "$_version"
}

_apus_valid_jobs() {
	case "$1" in
		''|*[!0-9]*) return 1 ;;
	esac
	[ "$1" -gt 0 ] 2>/dev/null
}

apus_default_jobs() {
	_jobs=$(getconf _NPROCESSORS_ONLN 2>/dev/null || true)
	_apus_valid_jobs "$_jobs" || _jobs=$(sysctl -n hw.ncpu 2>/dev/null || true)
	_apus_valid_jobs "$_jobs" || _jobs=1
	printf '%s' "$_jobs"
}

apus_openssl_archive() {
	apus_vendored_archive "OpenSSL" "openssl-"
}

apus_openssl_version() {
	apus_vendored_version "OpenSSL" "openssl-"
}

apus_gost_engine_archive() {
	apus_vendored_archive "gost-engine" "gost-engine-"
}

apus_gost_engine_version() {
	apus_vendored_version "gost-engine" "gost-engine-"
}

# The suffix ends up inside configure/acsite strings and the -h output, so it
# must stay a plain token. `name` names the offending variable in the message.
apus_check_suffix() {
	case "$1" in
		*[!A-Za-z0-9._-]*) echo "invalid ${2:-PARSER_VERSION_SUFFIX} (allowed: A-Za-z0-9._-)" >&2; return 1 ;;
	esac
}
