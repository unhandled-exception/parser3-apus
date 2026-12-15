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

# The suffix ends up inside configure/acsite strings and the -h output, so it
# must stay a plain token. `name` names the offending variable in the message.
apus_check_suffix() {
	case "$1" in
		*[!A-Za-z0-9._-]*) echo "invalid ${2:-PARSER_VERSION_SUFFIX} (allowed: A-Za-z0-9._-)" >&2; return 1 ;;
	esac
}
