#!/bin/sh
# copy_parser3() for `apus build` (sourced, not executed).
# Uses $ROOT, $BUILD and die() from the caller; all three are read at call
# time, not at source time.

# Lay the tracked parser3/ tree over build/parser3/.
copy_parser3() {
	mkdir -p "$BUILD/parser3"
	[ -d "$BUILD/parser3" ] && [ ! -L "$BUILD/parser3" ] || die "$BUILD/parser3 is not a directory"
	# tar preserves mtimes, so unchanged sources keep their object files and
	# make rebuilds only what actually changed. Plain -x replaces files, merges
	# directories and keeps object files that are not in the archive.
	# Do not add -U (--unlink-first): it tries to remove every existing
	# destination directory ("Cannot unlink: Directory not empty") and the
	# destination root "." itself, which some kernels reject with EINVAL — the
	# first case breaks any re-run, the second a build on a fresh build/ too
	# (issue #109). A pipeline would hide a failing tar (no pipefail in POSIX
	# sh), so the archive is staged on disk first.
	parser3_tar="$BUILD/parser3.tar"
	( cd "$ROOT/parser3" && tar -cf - . ) > "$parser3_tar" || die "cannot archive parser3/"
	tar -xf "$parser3_tar" -C "$BUILD/parser3" || {
		rm -f "$parser3_tar"
		die "cannot unpack parser3/ into $BUILD/parser3"
	}
	rm -f "$parser3_tar"
}
