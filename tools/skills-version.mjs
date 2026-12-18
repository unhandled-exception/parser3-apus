#!/usr/bin/env node
// Sync or check the shared skills version across skills/package.json,
// both SKILL.md frontmatter files and the Claude plugin manifests.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const write = process.argv.includes('--write');
const check = process.argv.includes('--check') || !write;

const pkgPath = path.join(repoRoot, 'skills', 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const version = pkg.version;
let failed = false;
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`invalid skills/package.json version: ${version}`);
  process.exit(1);
}

if (pkg.license !== 'MIT') {
  console.error(`skills/package.json: license must be MIT, got ${pkg.license}`);
  failed = true;
}
if (!pkg.author || typeof pkg.author.name !== 'string' || pkg.author.name.trim() === '') {
  console.error('skills/package.json: author.name is required');
  failed = true;
}
const licenseFile = path.join(repoRoot, 'skills', 'LICENSE.md');
if (!fs.existsSync(licenseFile) || !fs.readFileSync(licenseFile, 'utf8').includes('MIT License')) {
  console.error('skills/LICENSE.md: MIT License text is missing');
  failed = true;
}

function report(file, actual, expected) {
  if (actual === expected) return;
  if (write) {
    console.log(`${file}: ${actual} -> ${expected}`);
  } else {
    console.error(`${file}: version ${actual} does not match skills/package.json ${expected}`);
    failed = true;
  }
}

const skillFiles = ['parser3-apus', 'parser3-pf2'].map((name) =>
  path.join(repoRoot, 'skills', name, 'SKILL.md'),
);
for (const file of skillFiles) {
  const source = fs.readFileSync(file, 'utf8');
  const frontmatterMatch = /^---\n([\s\S]*?)\n---\n/.exec(source);
  if (!frontmatterMatch) {
    console.error(`${path.relative(repoRoot, file)}: missing YAML frontmatter`);
    process.exit(1);
  }
  if (!/^\s{2}updated:\s*"\d{4}-\d{2}-\d{2}"$/m.test(frontmatterMatch[1])) {
    console.error(
      `${path.relative(repoRoot, file)}: frontmatter needs metadata.updated "YYYY-MM-DD"`,
    );
    process.exit(1);
  }
  const versionPattern = /^(\s{2}version:\s*)"[^"]*"$/m;
  const versionMatch = versionPattern.exec(frontmatterMatch[1]);
  if (!versionMatch) {
    console.error(`${path.relative(repoRoot, file)}: missing metadata.version`);
    process.exit(1);
  }
  const current = versionMatch[0].replace(/^\s{2}version:\s*"([^"]*)"$/, '$1');
  const nextFrontmatter = frontmatterMatch[1].replace(
    versionPattern,
    `$1"${version}"`,
  );
  report(path.relative(repoRoot, file), current, version);
  if (write && current !== version) {
    fs.writeFileSync(
      file,
      source.replace(frontmatterMatch[1], nextFrontmatter),
    );
  }
}

const jsonTargets = [
  {
    file: path.join(repoRoot, '.claude-plugin', 'plugin.json'),
    get: (json) => json.version,
    set: (json, value) => {
      json.version = value;
    },
  },
  {
    file: path.join(repoRoot, '.claude-plugin', 'marketplace.json'),
    get: (json) => json.plugins?.[0]?.version,
    set: (json, value) => {
      if (!json.plugins?.[0]) throw new Error('marketplace.json has no plugins[0]');
      json.plugins[0].version = value;
    },
  },
];
for (const target of jsonTargets) {
  const source = fs.readFileSync(target.file, 'utf8');
  const json = JSON.parse(source);
  const current = target.get(json);
  report(path.relative(repoRoot, target.file), current, version);
  if (write && current !== version) {
    target.set(json, version);
    fs.writeFileSync(target.file, `${JSON.stringify(json, null, 2)}\n`);
  }
}

const pluginPath = path.join(repoRoot, '.claude-plugin', 'plugin.json');
const plugin = JSON.parse(fs.readFileSync(pluginPath, 'utf8'));
const expectedSkills = ['./skills/parser3-apus', './skills/parser3-pf2'];
if (plugin.license !== 'MIT') {
  console.error(`.claude-plugin/plugin.json: license must be MIT, got ${plugin.license}`);
  failed = true;
}
if (!Array.isArray(plugin.skills) || plugin.skills.length !== expectedSkills.length) {
  console.error('.claude-plugin/plugin.json: skills must list parser3-apus and parser3-pf2');
  failed = true;
} else {
  for (const expected of expectedSkills) {
    if (!plugin.skills.includes(expected)) {
      console.error(`.claude-plugin/plugin.json: missing skill ${expected}`);
      failed = true;
    }
    const skillDir = path.join(repoRoot, expected);
    if (!fs.existsSync(path.join(skillDir, 'SKILL.md'))) {
      console.error(`.claude-plugin/plugin.json: ${expected}/SKILL.md does not exist`);
      failed = true;
    }
  }
}

if (failed) process.exit(1);
if (check) console.log(`skills versions OK: ${version}`);
