#!/bin/sh
# Apply Apus branding to a Parser3 copy and normalize timestamps.
#
# The logic used to live twice: in tools/build-native.sh (temp copy) and in
# docker/run-in-container.sh (container copy). Both patched the same three
# places with portable/unportable variants of the same sed/awk. This script is
# the single copy; the tracked parser3/ tree is never touched.
#
# Usage: patch-branding.sh <parser3-tree>
#
# Environment (all optional):
#   PARSER_VERSION_SUFFIX   appended to the upstream version, e.g. -apus-0.1.0
#   PARSER_AUTHOR_SUFFIX    appended to the release "Authors:" line in -h
#   PARSER_COPYRIGHT_LINE   extra copyright line printed after the upstream one
#
# The timestamp normalization at the end is not cosmetic: the shipped
# Makefile.in files carry maintainer rules that rerun aclocal/autoconf/
# autoheader, and those write into the source tree. If make decided to
# regenerate configure from configure.ac, the unbranded version would come
# back. parser3/buildall touches the same list for the same reason; here it
# must run after the patches, so the generated files stay the newest.
set -eu

[ $# -eq 1 ] || { echo "usage: patch-branding.sh <parser3-tree>" >&2; exit 2; }
tree=$1
[ -f "$tree/configure.ac" ] || { echo "patch-branding: $tree is not a Parser3 tree" >&2; exit 2; }

# Shared with `apus` and `apus build`: suffix validation lives in one place.
script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$script_dir/../.." && pwd)
. "$script_dir/version.sh"

cd "$tree"

version_suffix=${PARSER_VERSION_SUFFIX-}
author_suffix=${PARSER_AUTHOR_SUFFIX-}
copyright_line=${PARSER_COPYRIGHT_LINE-}

# Count literal occurrences of <needle> in <file>.
count_occurrences() {
	awk -v needle="$2" '
		{
			line = $0
			while ((i = index(line, needle)) > 0) {
				count++
				line = substr(line, i + length(needle))
			}
		}
		END { print count + 0 }
	' "$1"
}

# Replace <needle> with <needle><suffix> using index()/substr() so that sed
# replacement metacharacters (&, |, \) in the suffix cannot corrupt the line.
# The anchor must occur exactly once: upstream changes fail loudly instead of
# silently skipping branding (see ADR 0019).
append_after() {
	file=$1
	needle=$2
	suffix=$3
	awk -v needle="$needle" -v suffix="$suffix" '
		{
			line = $0
			out = ""
			while ((i = index(line, needle)) > 0) {
				count++
				out = out substr(line, 1, i - 1) needle suffix
				line = substr(line, i + length(needle))
			}
			print out line
		}
		END { if (count != 1) exit 1 }
	' "$file" > "$file.apus.tmp" || {
		rm -f "$file.apus.tmp"
		echo "patch-branding: $file: expected 1 occurrence of \"$needle\"" >&2
		exit 1
	}
	mv "$file.apus.tmp" "$file"
}

if [ -n "$version_suffix" ]; then
	apus_check_suffix "$version_suffix" || exit 1
	# AC_INIT is read from the target tree, which may already be branded — this
	# is why apus_upstream_version() is not used here.
	raw_version=$(sed -n 's/^AC_INIT(parser,[[:space:]]*\([^)]*\)).*/\1/p' configure.ac | head -n 1)
	[ -n "$raw_version" ] || { echo "cannot determine Parser version from configure.ac" >&2; exit 1; }
	case "$raw_version" in
		*"$version_suffix")
			echo "--- version already branded: $raw_version ---"
			;;
		*)
			escaped_base=$(printf '%s' "$raw_version" | sed 's/[][\.*^$]/\\&/g')
			sed -i.bak "s/${escaped_base}/${escaped_base}${version_suffix}/g" configure configure.ac
			rm -f configure.bak configure.ac.bak
			echo "--- version: ${raw_version}${version_suffix} ---"
			;;
	esac
fi

# Only the quoted runtime "Authors:" string is patched; the upstream header
# comment in 195 source files stays as it is (see ADR 0005).
if [ -n "$author_suffix" ]; then
	author_needle='"Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>'
	author_matches=$(count_occurrences src/targets/cgi/parser3.C "$author_needle")
	if [ "$author_matches" -ne 1 ]; then
		echo "patch-branding: src/targets/cgi/parser3.C: expected 1 occurrence of the Authors anchor" >&2
		exit 1
	fi
	if grep -qF "${author_needle}${author_suffix}" src/targets/cgi/parser3.C; then
		echo "--- authors already branded ---"
	else
		append_after src/targets/cgi/parser3.C "$author_needle" "$author_suffix"
		echo "--- authors: +${author_suffix} ---"
	fi
fi

if [ -n "$copyright_line" ]; then
	copyright_anchor='"Copyright [(]c[)] [0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9] Art[.] Lebedev Studio'
	copyright_matches=$(awk -v re="$copyright_anchor" '$0 ~ re { n++ } END { print n + 0 }' src/targets/cgi/parser3.C)
	if [ "$copyright_matches" -ne 1 ]; then
		echo "patch-branding: src/targets/cgi/parser3.C: expected 1 occurrence of the Copyright anchor" >&2
		exit 1
	fi
	if grep -qF "$copyright_line" src/targets/cgi/parser3.C; then
		echo "--- copyright already branded ---"
	else
		awk -v line="$copyright_line" -v re="$copyright_anchor" '
			{ print }
			$0 ~ re { print "\t\t\"" line "\\n\"" }
		' src/targets/cgi/parser3.C > src/targets/cgi/parser3.C.apus.tmp
		mv src/targets/cgi/parser3.C.apus.tmp src/targets/cgi/parser3.C
		echo "--- copyright: +${copyright_line} ---"
	fi
fi

# Keep generated autotools output newer than its sources (see the header).
touch configure.ac acsite.m4 aclocal.m4 Makefile.am Makefile.in configure \
	src/include/pa_config_auto.h.in
