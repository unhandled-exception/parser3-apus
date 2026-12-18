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
    console.error(result.stdout);
    console.error(result.stderr);
    process.exit(result.status ?? 1);
  }
  return result.stdout;
}

const node = process.execPath;
run(node, [path.join(extRoot, 'scripts', 'package-vsix.mjs')], { env: buildEnv });
run(node, [path.join(extRoot, 'scripts', 'package-server.mjs')], { env: buildEnv });

const files = fs.readdirSync(outDir);
const expectedVsix = `parser3-apus-code-${version}.vsix`;
const expectedTgz = `parser3-apus-lsp-${version}.tgz`;
if (!files.includes(expectedVsix) || !files.includes(expectedTgz)) {
  console.error(`expected ${expectedVsix} and ${expectedTgz} artifacts, got:`, files);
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
  'extension/LICENSE.md',
  'extension/THIRD_PARTY_NOTICES.md',
]) {
  if (!vsixList.includes(required)) {
    console.error(`VSIX is missing ${required}`);
    process.exit(1);
  }
}
const tgzList = runCapture('tar', ['-tzf', path.join(outDir, expectedTgz)]);
for (const required of [
  'package/dist/parser3-apus-lsp.js',
  'package/dist/builtin.json',
  'package/package.json',
  'package/LICENSE.md',
  'package/THIRD_PARTY_NOTICES.md',
]) {
  if (!tgzList.includes(required)) {
    console.error(`server tgz is missing ${required}`);
    process.exit(1);
  }
}
const packagedLicenses = [
  {
    label: 'VSIX extension/LICENSE.md',
    content: runCapture('unzip', ['-p', path.join(outDir, expectedVsix), 'extension/LICENSE.md']),
  },
  {
    label: 'server package/LICENSE.md',
    content: runCapture('tar', ['-xOzf', path.join(outDir, expectedTgz), 'package/LICENSE.md']),
  },
];
for (const { label, content } of packagedLicenses) {
  if (!content.includes('MIT License')) {
    console.error(`${label} is not MIT`);
    process.exit(1);
  }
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
const tgzScanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-tgz-scan-'));
run('tar', ['-xzf', path.join(outDir, expectedTgz), '-C', tgzScanDir]);
assertNoGplText(tgzScanDir, 'server package');
fs.rmSync(tgzScanDir, { recursive: true, force: true });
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
// Smoke-проверка отдельного tgz: распаковка и запуск --version и validate-catalog.
const smokeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-pack-'));
run('tar', ['-xzf', path.join(outDir, expectedTgz), '-C', smokeDir]);
const packagedServerPkg = JSON.parse(
  fs.readFileSync(path.join(smokeDir, 'package', 'package.json'), 'utf8'),
);
if (packagedServerPkg.version !== version) {
  console.error(`unexpected packaged server version: ${packagedServerPkg.version}; expected ${version}`);
  process.exit(1);
}
const serverBin = path.join(smokeDir, 'package', 'dist', 'parser3-apus-lsp.js');
const cliVersion = runCapture(node, [serverBin, '--version']).trim();
if (cliVersion !== version) {
  console.error(`unexpected standalone server version: ${cliVersion}; expected ${version}`);
  process.exit(1);
}
// Проверяем, что тарбол ставится как отдельный пакет без приватных зависимостей.
const installDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-pack-install-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
runCapture(npm, ['install', '--prefix', installDir, '--no-package-lock', '--no-audit', '--no-fund', '--ignore-scripts', path.join(outDir, expectedTgz)]);
const installedBin = path.join(installDir, 'node_modules', 'parser3-apus-lsp', 'dist', 'parser3-apus-lsp.js');
const installedVersion = runCapture(node, [installedBin, '--version']).trim();
if (installedVersion !== version) {
  console.error(`unexpected installed server version: ${installedVersion}; expected ${version}`);
  process.exit(1);
}
const validate = runCapture(node, [
  serverBin,
  'validate-catalog',
  '--workspace',
  path.join(extRoot, 'fixtures', 'integration-workspace'),
]);
if (!validate.includes('Catalog OK')) {
  console.error(validate);
  process.exit(1);
}
console.log(`packaging OK: ${expectedVsix}, ${expectedTgz}`);
