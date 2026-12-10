#!/bin/sh
# Fetch upstream and stage a directory-rename-aware merge into devel.
# Does not commit or push: review the result and finish the merge manually.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
REMOTE=${UPSTREAM_REMOTE:-upstream}
BRANCH=${UPSTREAM_BRANCH:-master}
TARGET=${SYNC_TARGET:-devel}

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
if ! git merge --no-ff --no-commit "$REMOTE/$BRANCH"; then
	echo "ERROR: merge conflicts; resolve them, then commit and push manually" >&2
	echo "Hint: git status; git merge --abort to cancel" >&2
	exit 1
fi

if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
	echo "Merge is staged but not committed."
	echo "Review, commit, run tests, and push manually."
else
	echo "Already up to date; nothing staged."
fi
