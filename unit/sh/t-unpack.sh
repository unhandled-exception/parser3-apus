#!/bin/sh
. "$(dirname "$0")/lib.sh"

# copy_parser3() overlays parser3/ on build/parser3/: sources are refreshed
# while stale files and object files from an earlier build survive, and a
# second run into the same directory must succeed (issue #109: tar -U broke
# the second run on GNU tar and the first one on Ubuntu 22.04).
APUS_ROOT=$ROOT
. "$APUS_ROOT/tools/apus/unpack.sh"

# copy_parser3() reads $ROOT and $BUILD and calls die(); point both at the
# fixture below and turn its die() into a test failure.
die() {
	fail "copy_parser3: $*"
	exit 1
}
ROOT="$TMP_ROOT/source"
BUILD="$TMP_ROOT/build"

mkdir -p "$ROOT/parser3/sub" "$BUILD/parser3/sub"
printf 'one\n' > "$ROOT/parser3/a.txt"
printf 'two\n' > "$ROOT/parser3/sub/b.txt"

# Artefacts of an earlier build that are not part of the source tree.
printf 'stale\n' > "$BUILD/parser3/stale.txt"
printf 'object\n' > "$BUILD/parser3/sub/b.o"

copy_parser3
assert_eq "$(cat "$BUILD/parser3/a.txt")" "one" "first copy: a.txt"
assert_eq "$(cat "$BUILD/parser3/sub/b.txt")" "two" "first copy: sub/b.txt"
assert_eq "$(cat "$BUILD/parser3/sub/b.o")" "object" "first copy: object file"
assert_eq "$(cat "$BUILD/parser3/stale.txt")" "stale" "first copy: stale file"

# A changed source must reach the copy on the next run.
printf 'one changed\n' > "$ROOT/parser3/a.txt"
copy_parser3
assert_eq "$(cat "$BUILD/parser3/a.txt")" "one changed" "second copy: a.txt"
assert_eq "$(cat "$BUILD/parser3/sub/b.o")" "object" "second copy: object file"
assert_eq "$(cat "$BUILD/parser3/stale.txt")" "stale" "second copy: stale file"

# build/parser3 must stay a real directory; a symlink is rejected with die().
rm -rf "$BUILD/parser3"
ln -s "$TMP_ROOT" "$BUILD/parser3"
assert_exit 1 env ROOT="$ROOT" BUILD="$BUILD" sh -c \
	'. "$1"; die() { exit 1; }; copy_parser3' sh "$APUS_ROOT/tools/apus/unpack.sh"

finish unpack
