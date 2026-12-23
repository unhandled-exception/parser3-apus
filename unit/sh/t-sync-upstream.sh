#!/bin/sh
. "$(dirname "$0")/lib.sh"

repo="$TMP_ROOT/repo"
upstream="$TMP_ROOT/upstream"

git init -q "$upstream"
git -C "$upstream" symbolic-ref HEAD refs/heads/master
git -C "$upstream" config user.email test@example.com
git -C "$upstream" config user.name Test
git -C "$upstream" config commit.gpgsign false
printf 'upstream base\n' > "$upstream/file.txt"
git -C "$upstream" add file.txt
git -C "$upstream" commit -q -m base

git clone -q "$upstream" "$repo"
git -C "$repo" config user.email test@example.com
git -C "$repo" config user.name Test
git -C "$repo" config commit.gpgsign false
git -C "$repo" remote rename origin upstream
git -C "$repo" checkout -q -b apus-dev
mkdir -p "$repo/tools"
cp "$ROOT/tools/sync-upstream.sh" "$repo/tools/sync-upstream.sh"
git -C "$repo" add tools/sync-upstream.sh
git -C "$repo" commit -q -m "add sync script"
# Keep the script present on master for the refusal check below.
git -C "$repo" branch -f master apus-dev

# The integration branch and master must never receive a direct upstream merge.
assert_exit 1 "$repo/tools/sync-upstream.sh"
assert_contains "$LAST_OUTPUT" "refusing to merge upstream directly into apus-dev" "apus-dev refusal"

assert_exit 1 env SYNC_TARGET=feature/override "$repo/tools/sync-upstream.sh"
assert_contains "$LAST_OUTPUT" "refusing to merge upstream directly into apus-dev" "SYNC_TARGET override refusal"

git -C "$repo" checkout -q master
assert_exit 1 "$repo/tools/sync-upstream.sh"
assert_contains "$LAST_OUTPUT" "refusing to merge upstream directly into master" "master refusal"

# Only feature/<iid>-<slug> branches may stage the merge.
git -C "$repo" checkout -q -b topic apus-dev
assert_exit 1 "$repo/tools/sync-upstream.sh"
assert_contains "$LAST_OUTPUT" "must run on a feature/<iid>-<slug> branch" "non-feature refusal"

# A conflict path prints the review hint after resolution.
git -C "$repo" checkout -q -b feature/125-sync-conflict apus-dev
printf 'fork change\n' > "$repo/file.txt"
git -C "$repo" add file.txt
git -C "$repo" commit -q -m "fork change"
printf 'upstream conflict\n' > "$upstream/file.txt"
git -C "$upstream" commit -q -am conflict
assert_exit 1 "$repo/tools/sync-upstream.sh"
assert_contains "$LAST_OUTPUT" "docs/agents/upstream-sync.md" "conflict review hint"
git -C "$repo" merge --abort
git -C "$repo" checkout -q apus-dev
git -C "$repo" branch -D feature/125-sync-conflict >/dev/null

# A feature branch gets the upstream merge staged in place for a PR.
git -C "$repo" checkout -q -b feature/125-sync-upstream apus-dev
printf 'upstream change\n' > "$upstream/file.txt"
git -C "$upstream" commit -q -am change

assert_exit 0 "$repo/tools/sync-upstream.sh"
assert_contains "$LAST_OUTPUT" "Merge is staged but not committed." "staged merge message"
assert_contains "$LAST_OUTPUT" "docs/agents/upstream-sync.md" "upstream review hint"
assert_contains "$LAST_OUTPUT" "open a PR into apus-dev" "PR hint"
assert_eq "$(git -C "$repo" symbolic-ref --short HEAD)" "feature/125-sync-upstream" "stays on feature branch"
assert_eq "$(cat "$repo/file.txt")" "upstream change" "merged upstream file"
git -C "$repo" rev-parse -q --verify MERGE_HEAD >/dev/null ||
	fail "sync did not stage a merge commit"

finish sync-upstream
