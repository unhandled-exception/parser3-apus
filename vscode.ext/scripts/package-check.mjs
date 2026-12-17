#!/usr/bin/env node
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const extRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const outDir = path.join(extRoot, 'dist-artifacts');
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
run(node, [path.join(extRoot, 'scripts', 'package-vsix.mjs')]);
run(node, [path.join(extRoot, 'scripts', 'package-server.mjs')]);

const files = fs.readdirSync(outDir);
const vsix = files.find((f) => f.endsWith('.vsix'));
const tgz = files.find((f) => f.endsWith('.tgz'));
if (!vsix || !tgz) {
  console.error('expected VSIX and server tgz artifacts, got:', files);
  process.exit(1);
}

const vsixList = runCapture('unzip', ['-l', path.join(outDir, vsix)]);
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
const tgzList = runCapture('tar', ['-tzf', path.join(outDir, tgz)]);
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
const packagedTextFiles = [
  {
    label: 'VSIX extension/LICENSE.md',
    expectMit: true,
    content: runCapture('unzip', ['-p', path.join(outDir, vsix), 'extension/LICENSE.md']),
  },
  {
    label: 'VSIX extension/THIRD_PARTY_NOTICES.md',
    expectMit: false,
    content: runCapture('unzip', ['-p', path.join(outDir, vsix), 'extension/THIRD_PARTY_NOTICES.md']),
  },
  {
    label: 'server package/LICENSE.md',
    expectMit: true,
    content: runCapture('tar', ['-xOzf', path.join(outDir, tgz), 'package/LICENSE.md']),
  },
  {
    label: 'server package/THIRD_PARTY_NOTICES.md',
    expectMit: false,
    content: runCapture('tar', ['-xOzf', path.join(outDir, tgz), 'package/THIRD_PARTY_NOTICES.md']),
  },
];
for (const { label, expectMit, content } of packagedTextFiles) {
  if (expectMit && !content.includes('MIT License')) {
    console.error(`${label} is not MIT`);
    process.exit(1);
  }
}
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
      if (content.includes('GNU GENERAL PUBLIC LICENSE')) {
        console.error(`${labelPrefix} ${rel.split(path.sep).join('/')} still contains GPL text`);
        process.exit(1);
      }
    }
  }
}
const vsixScanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-vsix-scan-'));
run('unzip', ['-q', path.join(outDir, vsix), '-d', vsixScanDir]);
assertNoGplText(vsixScanDir, 'VSIX');
const tgzScanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-tgz-scan-'));
run('tar', ['-xzf', path.join(outDir, tgz), '-C', tgzScanDir]);
assertNoGplText(tgzScanDir, 'server package');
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
run('tar', ['-xzf', path.join(outDir, tgz), '-C', smokeDir]);
const serverBin = path.join(smokeDir, 'package', 'dist', 'parser3-apus-lsp.js');
const version = runCapture(node, [serverBin, '--version']);
if (version.trim() !== pkg.version) {
  console.error(`unexpected standalone server version: ${version}`);
  process.exit(1);
}
// Проверяем, что тарбол ставится как отдельный пакет без приватных зависимостей.
const installDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-pack-install-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
runCapture(npm, ['install', '--prefix', installDir, '--no-package-lock', '--no-audit', '--no-fund', '--ignore-scripts', path.join(outDir, tgz)]);
const installedBin = path.join(installDir, 'node_modules', 'parser3-apus-lsp', 'dist', 'parser3-apus-lsp.js');
const installedVersion = runCapture(node, [installedBin, '--version']);
if (installedVersion.trim() !== pkg.version) {
  console.error(`unexpected installed server version: ${installedVersion}`);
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
console.log(`packaging OK: ${vsix}, ${tgz}`);
