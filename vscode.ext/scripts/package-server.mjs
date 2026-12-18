#!/usr/bin/env node
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildVersion } from './dev-version.mjs';

const extRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const serverRoot = path.join(extRoot, 'packages', 'server');
const version = buildVersion(extRoot);
const outDir = path.join(extRoot, 'dist-artifacts');
fs.mkdirSync(outDir, { recursive: true });

const build = spawnSync(process.execPath, [path.join(serverRoot, 'scripts', 'build.js')], {
  cwd: extRoot,
  stdio: 'inherit',
  env: { ...process.env, PARSER3_APUS_VERSION: version },
});
if (build.error) {
  console.error(build.error);
  process.exit(1);
}
if (build.status !== 0) process.exit(build.status ?? 1);

const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-lsp-pack-'));
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(serverRoot, 'package.json'), 'utf8'));
  pkg.version = version;
  fs.writeFileSync(path.join(stageDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  for (const entry of ['dist', 'README.md', 'CHANGELOG.md', 'LICENSE.md', 'THIRD_PARTY_NOTICES.md']) {
    fs.cpSync(path.join(serverRoot, entry), path.join(stageDir, entry), { recursive: true });
  }
  const result = spawnSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['pack', stageDir, '--pack-destination', outDir],
    { cwd: extRoot, stdio: 'inherit' },
  );
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
} finally {
  fs.rmSync(stageDir, { recursive: true, force: true });
}
