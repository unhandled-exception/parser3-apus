#!/bin/sh
. "$(dirname "$0")/lib.sh"

repo="$TMP_ROOT/repo"
worktree="$TMP_ROOT/wt"

git init -q "$repo"
git -C "$repo" symbolic-ref HEAD refs/heads/apus-dev
git -C "$repo" config user.email test@example.com
git -C "$repo" config user.name Test
git -C "$repo" config commit.gpgsign false
printf 'base\n' > "$repo/file.txt"
git -C "$repo" add file.txt
git -C "$repo" commit -q -m base
git -C "$repo" branch master

mkdir -p "$repo/tools"
cp "$ROOT/tools/cleanup-branches.sh" "$repo/tools/cleanup-branches.sh"
chmod +x "$repo/tools/cleanup-branches.sh"
git -C "$repo" add tools/cleanup-branches.sh
git -C "$repo" commit -q -m "add cleanup script"

# The current branch is created before later merges, so ancestry-merged
# branches are not ancestors of HEAD.
git -C "$repo" checkout -q -b feature/current apus-dev

commit_on() {
	# $1 = branch, $2 = file, $3 = message
	git -C "$repo" checkout -q -b "$1" apus-dev
	printf '%s\n' "$2" > "$repo/$2"
	git -C "$repo" add "$2"
	git -C "$repo" commit -q -m "$3"
}

# Merged by ancestry (merge commit).
commit_on feature/ancestry ancestry.txt "add ancestry"
git -C "$repo" checkout -q apus-dev
git -C "$repo" merge -q --no-ff feature/ancestry -m "merge ancestry"

# Merged only into master (not into apus-dev).
commit_on feature/master-merged master-merged.txt "add master merged"
git -C "$repo" checkout -q master
git -C "$repo" merge -q --no-ff feature/master-merged -m "merge master merged"
git -C "$repo" checkout -q apus-dev

# Squash-merged single commit.
commit_on feature/squash-single squash-single.txt "add squash single"
git -C "$repo" checkout -q apus-dev
git -C "$repo" merge -q --squash feature/squash-single >/dev/null 2>&1
git -C "$repo" commit -q -m "squash single"

# Squash-merged multi-commit branch.
git -C "$repo" checkout -q -b feature/squash-multi apus-dev
printf 'one\n' > "$repo/multi1.txt"
printf 'two\n' > "$repo/multi2.txt"
git -C "$repo" add multi1.txt multi2.txt
git -C "$repo" commit -q -m "multi part 1"
printf 'three\n' > "$repo/multi3.txt"
git -C "$repo" add multi3.txt
git -C "$repo" commit -q -m "multi part 2"
git -C "$repo" checkout -q apus-dev
git -C "$repo" merge -q --squash feature/squash-multi >/dev/null 2>&1
git -C "$repo" commit -q -m "squash multi"

# Merged research branch.
commit_on research/merged research-merged.txt "add research merged"
git -C "$repo" checkout -q apus-dev
git -C "$repo" merge -q --no-ff research/merged -m "merge research merged"

# Merged only into origin/apus-dev (local apus-dev stays behind).
commit_on feature/origin-merged origin-merged.txt "add origin merged"
git -C "$repo" checkout -q -b temp-origin apus-dev
git -C "$repo" merge -q --no-ff feature/origin-merged -m "merge origin merged"
git -C "$repo" update-ref refs/remotes/origin/apus-dev HEAD
git -C "$repo" checkout -q apus-dev
git -C "$repo" branch -D temp-origin >/dev/null

# A stale merged remote-tracking ref and a configured origin remote.
git -C "$repo" remote add origin https://example.invalid/parser3-apus.git
git -C "$repo" update-ref refs/remotes/origin/feature/stale "$(git -C "$repo" rev-parse feature/ancestry)"

# Unmerged feature and research branches.
commit_on feature/unmerged unmerged.txt "add unmerged"
commit_on research/unmerged research-unmerged.txt "add research unmerged"

# Merged branch checked out in a separate worktree.
commit_on feature/in-worktree in-worktree.txt "add in worktree"
git -C "$repo" checkout -q apus-dev
git -C "$repo" merge -q --no-ff feature/in-worktree -m "merge in worktree"
git -C "$repo" worktree add -q "$worktree" feature/in-worktree

git -C "$repo" checkout -q feature/current

assert_branch_exists() {
	git -C "$repo" show-ref --verify --quiet "refs/heads/$1" ||
		fail "branch $1 should exist"
}

assert_branch_missing() {
	if git -C "$repo" show-ref --verify --quiet "refs/heads/$1"; then
		fail "branch $1 should be deleted"
	fi
}

# Help and argument handling.
assert_exit 0 "$repo/tools/cleanup-branches.sh" --help
assert_contains "$LAST_OUTPUT" "Usage: tools/cleanup-branches.sh" "help usage"
assert_exit 2 "$repo/tools/cleanup-branches.sh" --bogus
assert_contains "$LAST_OUTPUT" "unknown argument: --bogus" "unknown argument"

# Dry-run lists candidates and changes nothing.
assert_exit 0 "$repo/tools/cleanup-branches.sh"
assert_contains "$LAST_OUTPUT" "would delete feature/ancestry (ancestry:apus-dev)" "ancestry candidate"
assert_contains "$LAST_OUTPUT" "would delete feature/master-merged (ancestry:master)" "master base candidate"
assert_contains "$LAST_OUTPUT" "would delete feature/squash-single (patch-id:apus-dev)" "squash single candidate"
assert_contains "$LAST_OUTPUT" "would delete feature/squash-multi (patch-id:apus-dev)" "squash multi candidate"
assert_contains "$LAST_OUTPUT" "would delete research/merged (ancestry:apus-dev)" "research candidate"
assert_contains "$LAST_OUTPUT" "would delete feature/origin-merged (ancestry:origin/apus-dev)" "origin base candidate"
assert_contains "$LAST_OUTPUT" "skip feature/current: current branch" "current branch skip"
assert_contains "$LAST_OUTPUT" "skip feature/in-worktree: checked out in a worktree" "worktree branch skip"
assert_contains "$LAST_OUTPUT" "remote-tracking origin/feature/stale is merged" "stale remote hint"
assert_contains "$LAST_OUTPUT" "git fetch --prune origin" "prune hint"
assert_contains "$LAST_OUTPUT" "Dry-run: 6 candidate(s). Re-run with --apply to delete them." "dry-run summary"
case "$LAST_OUTPUT" in
	*feature/unmerged*|*research/unmerged*) fail "unmerged branches must not be listed" ;;
esac
assert_branch_exists feature/ancestry
assert_branch_exists feature/master-merged
assert_branch_exists feature/squash-single
assert_branch_exists feature/squash-multi
assert_branch_exists research/merged
assert_branch_exists feature/origin-merged
assert_branch_exists feature/unmerged
assert_branch_exists research/unmerged
assert_branch_exists feature/current
assert_branch_exists feature/in-worktree

# Apply deletes provably merged branches, keeps protected and unmerged ones.
assert_exit 0 "$repo/tools/cleanup-branches.sh" --apply
assert_contains "$LAST_OUTPUT" "deleted feature/ancestry (ancestry:apus-dev)" "ancestry deleted"
assert_contains "$LAST_OUTPUT" "deleted feature/master-merged (ancestry:master)" "master base deleted"
assert_contains "$LAST_OUTPUT" "deleted feature/squash-single (patch-id:apus-dev)" "squash single deleted"
assert_contains "$LAST_OUTPUT" "deleted feature/squash-multi (patch-id:apus-dev)" "squash multi deleted"
assert_contains "$LAST_OUTPUT" "deleted research/merged (ancestry:apus-dev)" "research deleted"
assert_contains "$LAST_OUTPUT" "deleted feature/origin-merged (ancestry:origin/apus-dev)" "origin base deleted"
assert_contains "$LAST_OUTPUT" "skip feature/current: current branch" "current branch still skipped"
assert_contains "$LAST_OUTPUT" "skip feature/in-worktree: checked out in a worktree" "worktree branch still skipped"
assert_contains "$LAST_OUTPUT" "Deleted 6 branch(es)." "apply summary"

assert_branch_missing feature/ancestry
assert_branch_missing feature/master-merged
assert_branch_missing feature/squash-single
assert_branch_missing feature/squash-multi
assert_branch_missing research/merged
assert_branch_missing feature/origin-merged
assert_branch_exists feature/unmerged
assert_branch_exists research/unmerged
assert_branch_exists feature/current
assert_branch_exists feature/in-worktree
assert_branch_exists apus-dev
assert_branch_exists master
[ -d "$worktree" ] || fail "worktree must not be removed"

finish cleanup-branches
