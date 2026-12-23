#!/usr/bin/env node
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildVersion } from './dev-version.mjs';
import { verifyExtensionBundle } from './verify-extension-bundle.mjs';

const extRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const pkgRoot = path.join(extRoot, 'packages', 'extension');
const canonicalIconPath = path.join(extRoot, '..', 'assets', 'logo', 'apus-logo-128.png');
const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
const version = buildVersion(extRoot);
const outDir = path.join(extRoot, 'dist-artifacts');
fs.mkdirSync(outDir, { recursive: true });
const build = spawnSync(
  process.execPath,
  [path.join(pkgRoot, 'scripts', 'build.js')],
  {
    cwd: extRoot,
    stdio: 'inherit',
    env: { ...process.env, PARSER3_APUS_VERSION: version },
  },
);
if (build.error) {
  console.error(build.error);
  process.exit(1);
}
if (build.status !== 0) process.exit(build.status ?? 1);
try {
  verifyExtensionBundle(path.join(pkgRoot, 'dist', 'extension.js'));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
const outFile = path.join(outDir, `${pkg.name}-${version}.vsix`);
const vsce = path.join(extRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'vsce.cmd' : 'vsce');
const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-vsix-pack-'));
let exitCode = 0;
try {
  for (const entry of fs.readdirSync(pkgRoot)) {
    fs.cpSync(path.join(pkgRoot, entry), path.join(stageDir, entry), { recursive: true });
  }
  fs.copyFileSync(path.join(extRoot, 'README.md'), path.join(stageDir, 'README.md'));
  fs.copyFileSync(path.join(extRoot, 'CHANGELOG.md'), path.join(stageDir, 'CHANGELOG.md'));
  // vsce по умолчанию переписывает относительные ссылки и ссылки на GitHub
  // issue; отключаем оба преобразования, чтобы упакованные README и CHANGELOG
  // оставались побайтно равны корневым копиям.
  const result = spawnSync(
    vsce,
    [
      'package',
      version,
      '--no-dependencies',
      '--no-update-package-json',
      '--no-rewrite-relative-links',
      '--no-gitHubIssueLinking',
      '--out',
      outFile,
    ],
    { cwd: stageDir, stdio: 'inherit' },
  );
  if (result.error) {
    console.error(result.error);
    exitCode = 1;
  } else if (result.status !== 0) {
    exitCode = result.status ?? 1;
  }
} finally {
  fs.rmSync(stageDir, { recursive: true, force: true });
}
if (exitCode !== 0) process.exit(exitCode);
try {
  verifyVsixIcon(outFile);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
console.log(outFile);

function verifyVsixIcon(vsixPath) {
  const packaged = spawnSync('unzip', ['-p', vsixPath, 'extension/icon.png'], {
    maxBuffer: 1024 * 1024,
  });
  if (packaged.error) throw packaged.error;
  if (packaged.status !== 0) {
    throw new Error(
      `VSIX is missing extension/icon.png: ${vsixPath}: ${packaged.stderr.toString().trim()}`,
    );
  }
  const canonicalIcon = fs.readFileSync(canonicalIconPath);
  if (!packaged.stdout.equals(canonicalIcon)) {
    throw new Error(`VSIX extension/icon.png does not match ${canonicalIconPath}`);
  }
}
