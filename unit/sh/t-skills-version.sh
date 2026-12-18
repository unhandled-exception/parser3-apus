#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

assert_exit 0 node "$ROOT/tools/skills-version.mjs" --check
assert_contains "$LAST_OUTPUT" "skills versions OK:" "skills version check"

[ -f "$ROOT/skills/CHANGELOG.md" ] || fail "skills/CHANGELOG.md is missing"
[ ! -e "$ROOT/skills/parser3-apus/CHANGELOG.md" ] || fail "per-skill parser3-apus changelog still exists"
[ ! -e "$ROOT/skills/parser3-pf2/CHANGELOG.md" ] || fail "per-skill parser3-pf2 changelog still exists"
assert_contains "$(cat "$ROOT/skills/CHANGELOG.md")" "## [Unreleased]" "unified changelog has Unreleased"
assert_contains "$(cat "$ROOT/skills/CHANGELOG.md")" "## До объединения" "unified changelog keeps history"
assert_contains "$(cat "$ROOT/skills/CHANGELOG.md")" "### parser3-apus" "unified changelog has parser3-apus history"
assert_contains "$(cat "$ROOT/skills/CHANGELOG.md")" "### parser3-pf2" "unified changelog has parser3-pf2 history"

node - "$ROOT" <<'NODE' || fail "plugin manifests must list both existing skills"
const fs = require('fs');
const path = require('path');
const root = process.argv[2];
const plugin = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
const marketplace = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'marketplace.json'), 'utf8'));
const expected = ['./skills/parser3-apus', './skills/parser3-pf2'];
if (JSON.stringify(plugin.skills) !== JSON.stringify(expected)) process.exit(1);
if (marketplace.plugins?.[0]?.name !== plugin.name) process.exit(1);
if (marketplace.plugins?.[0]?.version !== plugin.version) process.exit(1);
for (const skill of expected) {
  if (!fs.existsSync(path.join(root, skill, 'SKILL.md'))) process.exit(1);
}
NODE

finish skills-version
