#!/bin/sh
# copy_parser3() for tools/windows/build.sh (sourced, not executed).
# Uses $ROOT, $BUILD, $TREE and die() from the caller; all are read at call time.

# Copy the tracked parser3/ tree into $TREE. $TREE must be a real directory:
# a symlink or a regular file is rejected like Unix copy-parser3.sh.
copy_parser3() {
	if [ -L "$TREE" ] || { [ -e "$TREE" ] && [ ! -d "$TREE" ]; }; then
		die "$TREE is not a directory"
	fi
	mkdir -p "$TREE" || die "cannot create $TREE"
	[ -d "$TREE" ] && [ ! -L "$TREE" ] || die "$TREE is not a directory"
	tar_file="$BUILD/parser3.tar"
	copy_status=0
	if ( cd "$ROOT/parser3" && tar -cf - . ) > "$tar_file"; then
		tar -xf "$tar_file" -C "$TREE" || copy_status=$?
	else
		copy_status=$?
	fi
	rm -f "$tar_file"
	[ "$copy_status" = 0 ] || die "cannot copy parser3/ into $TREE"
}
