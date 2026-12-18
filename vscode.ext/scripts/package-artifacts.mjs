#!/usr/bin/env node
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildVersion } from './dev-version.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(scriptDir, '..');
const version = buildVersion(extRoot);
const env = { ...process.env, PARSER3_APUS_VERSION: version };

for (const script of ['package-vsix.mjs', 'package-server.mjs']) {
  const result = spawnSync(process.execPath, [path.join(scriptDir, script)], {
    cwd: extRoot,
    stdio: 'inherit',
    env,
  });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
