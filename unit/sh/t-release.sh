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

# Dots are regex metacharacters; the version ends up in grep -E patterns.
escaped=$(printf '%s' "$version" | sed 's/\./\\./g')
top=$(sed -n '/^## /{p;q;}' CHANGELOG.md)

# A released VERSION must be documented as a dated section with its own
# compare link, and README must show how to check the matching tag out. The
# first post-release PR may add [Не выпущено] above it before VERSION is
# bumped to the next -dev line.
if [ "$released" -eq 1 ]; then
	if ! printf '%s\n' "$top" | grep -Eq "^## \[$escaped\] - [0-9]{4}-[0-9]{2}-[0-9]{2}\$"; then
		printf '%s\n' "$top" | grep -Fxq '## [Не выпущено]' ||
			fail "CHANGELOG: top section is neither [Не выпущено] nor dated [$version]"
		grep -Eq "^## \[$escaped\] - [0-9]{4}-[0-9]{2}-[0-9]{2}\$" CHANGELOG.md ||
			fail "CHANGELOG: no dated section [$version]"
	fi
	grep -q "^\[$escaped\]: http" CHANGELOG.md ||
		fail "CHANGELOG: no [$version] compare link"
	grep -Fq -- "--branch v$version" README.md ||
		fail "README: no --branch v$version clone instructions"
	grep -Fq -- "git checkout v$version" README.md ||
		fail "README: no v$version checkout instructions"
else
	printf '%s\n' "$top" |
		grep -Eq '^## (\[Не выпущено\]|\[[0-9]+\.[0-9]+\.[0-9]+\] - [0-9]{4}-[0-9]{2}-[0-9]{2})$' ||
		fail "CHANGELOG: top section is neither [Не выпущено] nor a released version"
fi

# The unreleased section appears only when it has changes, together with its
# compare link; a release does not recreate it empty.
if grep -q '^## \[Не выпущено\]' CHANGELOG.md; then
	if [ "$released" -eq 1 ]; then
		grep -Eq "^\[Не выпущено\]: .*/compare/v$escaped\.\.\.apus-dev\$" CHANGELOG.md ||
			fail "CHANGELOG: [Не выпущено] compare link does not start at v$version"
	else
		grep -Eq '^\[Не выпущено\]: .*/compare/v[0-9]+\.[0-9]+\.[0-9]+\.\.\.apus-dev$' CHANGELOG.md ||
			fail "CHANGELOG: [Не выпущено] compare link is missing or malformed"
	fi
fi

finish release
