# Shared helpers for unit/sh tests. Source, do not execute.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
TMP_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/apus-sh.XXXXXX")
trap 'rm -rf "$TMP_ROOT"' 0

failures=0
LAST_OUTPUT=

fail() {
	echo "FAIL: $*" >&2
	failures=$((failures + 1))
}

assert_eq() {
	_apus_actual=$1
	_apus_expected=$2
	_apus_name=${3:-value}
	[ "$_apus_actual" = "$_apus_expected" ] || fail "$_apus_name: got [$_apus_actual], expected [$_apus_expected]"
}

assert_ne() {
	_apus_actual=$1
	_apus_unexpected=$2
	_apus_name=${3:-value}
	[ "$_apus_actual" != "$_apus_unexpected" ] || fail "$_apus_name: unexpectedly equals [$_apus_unexpected]"
}

assert_contains() {
	_apus_haystack=$1
	_apus_needle=$2
	_apus_name=${3:-text}
	case "$_apus_haystack" in
		*"$_apus_needle"*) ;;
		*) fail "$_apus_name: [$_apus_haystack] does not contain [$_apus_needle]" ;;
	esac
}

assert_exit() {
	_apus_status_want=$1
	shift
	_apus_status=0
	LAST_OUTPUT=$("$@" 2>&1) || _apus_status=$?
	if [ "$_apus_status" -ne "$_apus_status_want" ]; then
		fail "command '$*' exited $_apus_status, expected $_apus_status_want: $LAST_OUTPUT"
	fi
}

finish() {
	if [ "$failures" -ne 0 ]; then
		echo "$1: $failures failure(s)" >&2
		exit 1
	fi
	echo "$1: OK"
}

archive_version() {
	_prefix=$1
	for _archive in "$ROOT"/lib_src/"$_prefix"*.tar.gz; do
		_name=${_archive##*/}
		_name=${_name#"$_prefix"}
		_name=${_name%.tar.gz}
		printf '%s' "${_name#v}"
	done
}

expected_build_config() {
	printf 'build: %s\nopenssl: %s\ngost-engine: %s' "$1" \
		"$(archive_version openssl-)" "$(archive_version gost-engine-)"
}
