#!/bin/sh
. "$(dirname "$0")/lib.sh"

for skill_md in "$ROOT"/skills/*/SKILL.md; do
	skill_dir=$(dirname "$skill_md")
	skill=$(basename "$skill_dir")
	link="$ROOT/.opencode/skills/$skill"
	[ -L "$link" ] || fail "$skill: $link must be a symlink"
	[ -f "$link/SKILL.md" ] || fail "$skill: SKILL.md is not reachable through $link"
	assert_eq "$(cd "$link" 2>/dev/null && pwd -P)" "$skill_dir" "$skill resolved directory"
done

finish project-skills
