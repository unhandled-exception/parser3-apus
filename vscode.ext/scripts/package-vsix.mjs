#!/usr/bin/env node
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { buildVersion } from './dev-version.mjs';
import { verifyExtensionBundle } from './verify-extension-bundle.mjs';

const extRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'packages', 'extension', 'package.json'), 'utf8'));
const version = buildVersion(extRoot);
const outDir = path.join(extRoot, 'dist-artifacts');
fs.mkdirSync(outDir, { recursive: true });
const build = spawnSync(
  process.execPath,
  [path.join(extRoot, 'packages', 'extension', 'scripts', 'build.js')],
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
  verifyExtensionBundle(path.join(extRoot, 'packages', 'extension', 'dist', 'extension.js'));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
const outFile = path.join(outDir, `${pkg.name}-${version}.vsix`);
const vsce = path.join(extRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'vsce.cmd' : 'vsce');
const result = spawnSync(
  vsce,
  ['package', version, '--no-dependencies', '--no-update-package-json', '--out', outFile],
  { cwd: path.join(extRoot, 'packages', 'extension'), stdio: 'inherit' },
);
if (result.error) {
  console.error(result.error);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(outFile);
