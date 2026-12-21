#!/usr/bin/env node
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildVersion } from './dev-version.mjs';
import { verifyExtensionBundle } from './verify-extension-bundle.mjs';

const extRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const outDir = path.join(extRoot, 'dist-artifacts');
const version = buildVersion(extRoot);
const buildEnv = { ...process.env, PARSER3_APUS_VERSION: version };
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function runCapture(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  if (result.status !== 0) {
    if (result.stdout) console.error(result.stdout.toString());
    if (result.stderr) console.error(result.stderr.toString());
    process.exit(result.status ?? 1);
  }
  return result.stdout;
}

const node = process.execPath;
run(node, [path.join(extRoot, 'scripts', 'package-vsix.mjs')], { env: buildEnv });

const files = fs.readdirSync(outDir);
const expectedVsix = `parser3-apus-code-${version}.vsix`;
if (!files.includes(expectedVsix)) {
  console.error(`expected ${expectedVsix} artifact, got:`, files);
  process.exit(1);
}

const vsixList = runCapture('unzip', ['-l', path.join(outDir, expectedVsix)]);
for (const required of [
  'extension/dist/extension.js',
  'extension/dist/server.js',
  'extension/dist/builtin.json',
  'extension/syntaxes/parser3.json',
  'extension/language-configuration.json',
  'extension/package.json',
  'extension/readme.md',
  'extension/changelog.md',
  'extension/LICENSE.md',
  'extension/THIRD_PARTY_NOTICES.md',
]) {
  if (!vsixList.includes(required)) {
    console.error(`VSIX is missing ${required}`);
    process.exit(1);
  }
}

function assertPackagedFileMatches(entry, sourcePath) {
  const packaged = runCapture('unzip', ['-p', path.join(outDir, expectedVsix), entry], { encoding: null });
  if (!packaged.equals(fs.readFileSync(sourcePath))) {
    console.error(`VSIX ${entry} does not match ${sourcePath}`);
    process.exit(1);
  }
}
assertPackagedFileMatches('extension/readme.md', path.join(extRoot, 'README.md'));
assertPackagedFileMatches('extension/changelog.md', path.join(extRoot, 'CHANGELOG.md'));

const packagedLicense = runCapture('unzip', ['-p', path.join(outDir, expectedVsix), 'extension/LICENSE.md']);
if (!packagedLicense.includes('MIT License')) {
  console.error('VSIX extension/LICENSE.md is not MIT');
  process.exit(1);
}
const gplTextPattern = /GNU (?:GENERAL|LESSER) PUBLIC LICENSE/i;
function assertNoGplText(rootDir, labelPrefix) {
  const stack = [''];
  while (stack.length > 0) {
    const relDir = stack.pop();
    for (const entry of fs.readdirSync(path.join(rootDir, relDir), { withFileTypes: true })) {
      const rel = path.join(relDir, entry.name);
      if (entry.isDirectory()) {
        stack.push(rel);
        continue;
      }
      const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
      if (gplTextPattern.test(content)) {
        console.error(`${labelPrefix} ${rel.split(path.sep).join('/')} still contains GPL text`);
        process.exit(1);
      }
    }
  }
}
const vsixScanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-vsix-scan-'));
run('unzip', ['-q', path.join(outDir, expectedVsix), '-d', vsixScanDir]);
verifyExtensionBundle(path.join(vsixScanDir, 'extension', 'dist', 'extension.js'));
const packagedExtensionRoot = path.join(vsixScanDir, 'extension');
const packagedReadme = fs.readFileSync(path.join(packagedExtensionRoot, 'readme.md'), 'utf8');
const technicalPackageReadme = fs.readFileSync(
  path.join(extRoot, 'packages', 'extension', 'README.md'),
  'utf8',
);
if (packagedReadme === technicalPackageReadme) {
  console.error('VSIX contains the technical package README instead of vscode.ext/README.md');
  process.exit(1);
}
const packagedExtPkg = JSON.parse(
  fs.readFileSync(path.join(packagedExtensionRoot, 'package.json'), 'utf8'),
);
if (packagedExtPkg.version !== version) {
  console.error(`unexpected packaged extension version: ${packagedExtPkg.version}; expected ${version}`);
  process.exit(1);
}
const packagedChatSkills = packagedExtPkg.contributes?.chatSkills;
const expectedSkills = ['parser3-apus', 'parser3-pf2'];
if (!Array.isArray(packagedChatSkills) || packagedChatSkills.length !== expectedSkills.length) {
  console.error(`VSIX chatSkills must contain ${expectedSkills.length} entries`);
  process.exit(1);
}
for (const name of expectedSkills) {
  const expectedPath = `./dist/skills/${name}/SKILL.md`;
  if (!packagedChatSkills.some((entry) => entry && entry.path === expectedPath)) {
    console.error(`VSIX package.json chatSkills is missing ${expectedPath}`);
    process.exit(1);
  }
  const packagedFile = path.join(packagedExtensionRoot, expectedPath.replace(/^\.\//, ''));
  const sourceFile = path.join(extRoot, '..', 'skills', name, 'SKILL.md');
  if (!fs.existsSync(packagedFile)) {
    console.error(`VSIX is missing ${expectedPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(sourceFile)) {
    console.error(`canonical skill is missing: ${sourceFile}`);
    process.exit(1);
  }
  if (fs.readFileSync(packagedFile, 'utf8') !== fs.readFileSync(sourceFile, 'utf8')) {
    console.error(`VSIX skill ${expectedPath} does not match canonical ${sourceFile}`);
    process.exit(1);
  }
}
assertNoGplText(vsixScanDir, 'VSIX');
fs.rmSync(vsixScanDir, { recursive: true, force: true });
const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'packages', 'server', 'package.json'), 'utf8'));
const extPkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'packages', 'extension', 'package.json'), 'utf8'));
if (pkg.version !== extPkg.version) {
  console.error('server and extension versions are not in lockstep');
  process.exit(1);
}
if (pkg.license !== 'MIT' || extPkg.license !== 'MIT') {
  console.error('server and extension package.json must declare the MIT license');
  process.exit(1);
}
console.log(`packaging OK: ${expectedVsix}`);
