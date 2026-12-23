#!/bin/sh
# Fetch upstream and stage a directory-rename-aware merge into the current
# feature/<iid>-<slug> branch. Refuses to merge directly into the integration
# branch (apus-dev) or master: create a feature branch from apus-dev first and
# open a PR into apus-dev. Does not commit or push: review the result with
# docs/agents/upstream-sync.md, commit, push the feature branch and open the PR
# manually.
# Prints an "Upstream:" block (base..tip, dates, describe, commit URL) to
# paste into the merge commit body and the CHANGELOG.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
REMOTE=${UPSTREAM_REMOTE:-upstream}
BRANCH=${UPSTREAM_BRANCH:-master}
INTEGRATION_BRANCH=${SYNC_TARGET:-apus-dev}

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

CURRENT=$(git symbolic-ref --quiet --short HEAD || true)
if [ -z "$CURRENT" ]; then
	echo "ERROR: detached HEAD; checkout a feature/<iid>-<slug> branch created from $INTEGRATION_BRANCH" >&2
	exit 1
fi

case "$CURRENT" in
	apus-dev|master)
		echo "ERROR: refusing to merge upstream directly into $CURRENT; create a feature/<iid>-<slug> branch from $INTEGRATION_BRANCH first (e.g. git switch -c feature/<iid>-sync-upstream $INTEGRATION_BRANCH)" >&2
		exit 1
		;;
	feature/*) ;;
	*)
		echo "ERROR: upstream sync must run on a feature/<iid>-<slug> branch created from $INTEGRATION_BRANCH (current: $CURRENT)" >&2
		exit 1
		;;
esac

echo "--- fetch $REMOTE ---"
git fetch "$REMOTE"

echo "--- merge $REMOTE/$BRANCH into $CURRENT (directory rename aware, no commit) ---"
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
	echo "ERROR: merge conflicts; resolve them, then commit, push the feature branch and open a PR into $INTEGRATION_BRANCH" >&2
	echo "Hint: git status; git merge --abort to cancel; after resolving, review upstream changes with docs/agents/upstream-sync.md" >&2
	exit 1
fi

echo "Merge is staged but not committed."
echo "Review upstream changes and fork diffs with docs/agents/upstream-sync.md, then commit, run tests, push the feature branch and open a PR into $INTEGRATION_BRANCH."
