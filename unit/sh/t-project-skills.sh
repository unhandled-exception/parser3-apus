#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

for skill in parser3-apus parser3-pf2; do
	link="$ROOT/.opencode/skills/$skill"
	target=$(readlink "$link" 2>/dev/null || true)
	assert_eq "$target" "../../skills/$skill" "$skill symlink target"
	[ -f "$link/SKILL.md" ] || fail "$skill: SKILL.md is not reachable through $link"
	assert_eq "$(cd "$link" 2>/dev/null && pwd -P)" "$ROOT/skills/$skill" "$skill resolved directory"
done

finish project-skills
