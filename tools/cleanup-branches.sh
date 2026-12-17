#!/bin/sh
# Удаляет локальные ветки feature/* и research/*, результат которых уже влит
# в apus-dev или master, включая squash-merge, распознанный по patch-id.
# По умолчанию dry-run; удаление — --apply. Никогда не трогает apus-dev,
# master, текущую ветку, ветки в других worktree и remote.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
APPLY=0

usage() {
	cat <<'EOF'
Usage: tools/cleanup-branches.sh [--apply]

Show local feature/* and research/* branches already merged into apus-dev or
master (by ancestry or patch-id for squash-merges).

Options:
  --apply    delete the listed local branches (dry-run otherwise)
  -h, --help show this help

Never deletes apus-dev, master, the current branch or branches checked out in
worktrees, and never changes the remote. Run `git fetch --prune origin` after
deleting remote branches to clear stale remote-tracking refs.
EOF
}

while [ "$#" -gt 0 ]; do
	case "$1" in
		--apply)
			APPLY=1
			;;
		-h|--help)
			usage
			exit 0
			;;
		*)
			echo "ERROR: unknown argument: $1" >&2
			usage >&2
			exit 2
			;;
	esac
	shift
done

cd "$ROOT"

has_ref() {
	git rev-parse --verify --quiet "$1^{commit}" >/dev/null 2>&1
}

bases() {
	for base in apus-dev master origin/apus-dev origin/master; do
		if has_ref "$base"; then
			printf '%s\n' "$base"
		fi
	done
	return 0
}

BASE_REFS=$(bases)
if [ -z "$BASE_REFS" ]; then
	echo "ERROR: none of apus-dev, master, origin/apus-dev, origin/master exist" >&2
	exit 1
fi

CURRENT=$(git symbolic-ref --quiet --short HEAD 2>/dev/null || true)
WORKTREE_BRANCHES=$(git worktree list --porcelain | sed -n 's#^branch refs/heads/##p')

branch_patch_id() {
	# $1 — базовый ref, $2 — ветка
	_merge_base=$(git merge-base "$1" "$2" 2>/dev/null || true)
	[ -n "$_merge_base" ] || return 1
	_patch_id=$(git diff "$_merge_base" "$2" | git patch-id --stable 2>/dev/null | awk 'NR == 1 { print $1 }')
	[ -n "$_patch_id" ] || return 1
	printf '%s\n' "$_patch_id"
}

commit_patch_id() {
	git diff-tree --no-commit-id -p "$1" | git patch-id --stable 2>/dev/null | awk 'NR == 1 { print $1 }'
}

squash_merged_into() {
	# $1 — базовый ref, $2 — ветка, $3 — patch-id ветки
	_merge_base=$(git merge-base "$1" "$2" 2>/dev/null || true)
	[ -n "$_merge_base" ] || return 1
	for _commit in $(git log --no-merges --format=%H "$_merge_base..$1"); do
		_commit_patch_id=$(commit_patch_id "$_commit")
		if [ -n "$_commit_patch_id" ] && [ "$_commit_patch_id" = "$3" ]; then
			return 0
		fi
	done
	return 1
}

MERGED_BY=

check_merged() {
	# При влитости $1 выставляет MERGED_BY в ancestry:<base> или patch-id:<base>.
	_ref=$1
	MERGED_BY=
	for _base in $BASE_REFS; do
		if git merge-base --is-ancestor "$_ref" "$_base" 2>/dev/null; then
			MERGED_BY="ancestry:$_base"
			return 0
		fi
	done
	_patch_id=
	for _base in $BASE_REFS; do
		if ! _patch_id=$(branch_patch_id "$_base" "$_ref"); then
			continue
		fi
		if squash_merged_into "$_base" "$_ref" "$_patch_id"; then
			MERGED_BY="patch-id:$_base"
			return 0
		fi
	done
	return 1
}

FAILED=0
CANDIDATES=0
DELETED=0

for branch in $(git for-each-ref --format='%(refname:short)' refs/heads | sort); do
	case "$branch" in
		feature/*|research/*) ;;
		*) continue ;;
	esac

	if [ "$branch" = "$CURRENT" ]; then
		if check_merged "$branch"; then
			echo "skip $branch: current branch"
		fi
		continue
	fi

	if printf '%s\n' "$WORKTREE_BRANCHES" | grep -Fxq "$branch"; then
		if check_merged "$branch"; then
			echo "skip $branch: checked out in a worktree (git worktree list)"
		fi
		continue
	fi

	if ! check_merged "$branch"; then
		continue
	fi

	CANDIDATES=$((CANDIDATES + 1))
	reason=$MERGED_BY
	if [ "$APPLY" -eq 0 ]; then
		echo "would delete $branch ($reason)"
		continue
	fi

	case "$reason" in
		ancestry:*)
			# `git branch -d` проверяет только HEAD/upstream, а не базу, по
			# которой доказан merge; после проверки ancestry откатываемся на -D,
			# если ветка влита в master или origin/*.
			if ! git branch -d "$branch" >/dev/null 2>&1; then
				if ! git branch -D "$branch" >/dev/null 2>&1; then
					echo "ERROR: git branch -D failed for $branch" >&2
					FAILED=1
					continue
				fi
			fi
			DELETED=$((DELETED + 1))
			echo "deleted $branch ($reason)"
			;;
		patch-id:*)
			if git branch -D "$branch" >/dev/null 2>&1; then
				DELETED=$((DELETED + 1))
				echo "deleted $branch ($reason)"
			else
				echo "ERROR: git branch -D failed for $branch" >&2
				FAILED=1
			fi
			;;
	esac
done

if [ "$APPLY" -eq 0 ]; then
	if [ "$CANDIDATES" -eq 0 ]; then
		echo "No merged local feature/* or research/* branches to clean up."
	else
		echo "Dry-run: $CANDIDATES candidate(s). Re-run with --apply to delete them."
	fi
else
	echo "Deleted $DELETED branch(es)."
fi

if git remote get-url origin >/dev/null 2>&1; then
	for ref in $(git for-each-ref --format='%(refname:short)' refs/remotes/origin | sort); do
		case "$ref" in
			origin/feature/*|origin/research/*) ;;
			*) continue ;;
		esac
		if check_merged "$ref"; then
			echo "remote-tracking $ref is merged ($MERGED_BY)"
		fi
	done
	echo "Hint: git fetch --prune origin clears stale remote-tracking branches."
fi

exit "$FAILED"
