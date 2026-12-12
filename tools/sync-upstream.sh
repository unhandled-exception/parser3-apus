#!/bin/sh
# Fetch upstream and stage a directory-rename-aware merge into devel.
# Does not commit or push: review the result and finish the merge manually.
# Prints an "Upstream:" block (base..tip, dates, describe, commit URL) to
# paste into the merge commit body and the CHANGELOG.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
REMOTE=${UPSTREAM_REMOTE:-upstream}
BRANCH=${UPSTREAM_BRANCH:-master}
TARGET=${SYNC_TARGET:-devel}

upstream_url() {
	url=$(git config --get "remote.$REMOTE.url" 2>/dev/null || true)
	if [ -z "$url" ]; then
		echo "https://github.com/artlebedev/parser3"
		return
	fi
	case $url in
		git@github.com:*) url="https://github.com/${url#git@github.com:}" ;;
		ssh://git@github.com/*) url="https://github.com/${url#ssh://git@github.com/}" ;;
	esac
	echo "${url%.git}"
}

print_upstream_block() {
	base=$1
	tip=$2
	echo "--- upstream block: paste into the merge commit body and CHANGELOG ---"
	printf 'Upstream: %s..%s (%s commits)\n' \
		"$(git rev-parse --short=8 "$base")" "$(git rev-parse --short=8 "$tip")" \
		"$(git rev-list --count "$base..$tip")"
	printf '  base  %s  %s\n' \
		"$(git rev-parse --short=8 "$base")" "$(git log -1 --format=%aI "$base")"
	printf '  tip   %s  %s  %s\n' \
		"$(git rev-parse --short=8 "$tip")" "$(git log -1 --format=%aI "$tip")" \
		"$(git describe --tags --always "$tip" 2>/dev/null || echo "$tip")"
	printf '  %s/commit/%s\n' "$(upstream_url)" "$tip"
}

cd "$ROOT"

if [ -n "$(git status --porcelain)" ]; then
	echo "ERROR: working tree is dirty; commit or stash before syncing" >&2
	exit 1
fi

echo "--- fetch $REMOTE ---"
git fetch "$REMOTE"

echo "--- checkout $TARGET ---"
git checkout "$TARGET"

echo "--- merge $REMOTE/$BRANCH (directory rename aware, no commit) ---"
git config merge.directoryRenames true
TIP=$(git rev-parse "$REMOTE/$BRANCH")
BASE=$(git merge-base HEAD "$TIP")
merge_status=0
git merge --no-ff --no-commit "$REMOTE/$BRANCH" || merge_status=$?

if [ "$merge_status" = 0 ] && ! git rev-parse -q --verify MERGE_HEAD >/dev/null; then
	echo "Already up to date; nothing staged."
	exit 0
fi

print_upstream_block "$BASE" "$TIP"

if [ "$merge_status" != 0 ]; then
	echo "ERROR: merge conflicts; resolve them, then commit and push manually" >&2
	echo "Hint: git status; git merge --abort to cancel" >&2
	exit 1
fi

echo "Merge is staged but not committed."
echo "Review, commit, run tests, and push manually."
