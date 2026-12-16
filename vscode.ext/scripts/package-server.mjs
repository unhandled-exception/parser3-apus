#!/usr/bin/env node
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const extRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const outDir = path.join(extRoot, 'dist-artifacts');
fs.mkdirSync(outDir, { recursive: true });
const result = spawnSync(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['pack', '-w', 'parser3-apus-lsp', '--pack-destination', outDir],
  { cwd: extRoot, stdio: 'inherit' },
);
if (result.error) {
  console.error(result.error);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);
