#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

version=$(tr -d '\r\n' < VERSION)

# VERSION is `dev` (never released), a released SemVer, or a post-release
# `X.Y.Z-<suffix>` development version. The value ends up inside configure
# strings, so keep it a plain token.
if ! printf '%s\n' "$version" | grep -Eq '^(dev|[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?)$'; then
	fail "VERSION: [$version] is not dev, X.Y.Z or X.Y.Z-<suffix>"
fi

case "$version" in
	dev|*-dev) released=0 ;;
	*) released=1 ;;
esac

top=$(sed -n '/^## /{p;q;}' CHANGELOG.md)
assert_eq "$top" "## [Не выпущено]" "changelog top section"

# A released VERSION must be documented as a dated section with its own
# compare link, and README must show how to check the matching tag out.
if [ "$released" -eq 1 ]; then
	# Dots are regex metacharacters; the version ends up in grep -E patterns.
	escaped=$(printf '%s' "$version" | sed 's/\./\\./g')
	grep -Eq "^## \[$escaped\] - [0-9]{4}-[0-9]{2}-[0-9]{2}\$" CHANGELOG.md ||
		fail "CHANGELOG: no dated [$version] section"
	grep -q "^\[$escaped\]: http" CHANGELOG.md ||
		fail "CHANGELOG: no [$version] compare link"
	grep -q "^\[Не выпущено\]: .*v$escaped\.\.\.apus-dev\$" CHANGELOG.md ||
		fail "CHANGELOG: [Не выпущено] compare link does not start at v$version"
	grep -Fq -- "--branch v$version" README.md ||
		fail "README: no --branch v$version clone instructions"
	grep -Fq -- "git checkout v$version" README.md ||
		fail "README: no v$version checkout instructions"
fi

finish release
