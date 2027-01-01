#!/usr/bin/env node
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { scriptRoot } from './script-root.mjs';

const extRoot = scriptRoot(import.meta.url);
const repoRoot = path.resolve(extRoot, '..');
const version = fs.readFileSync(path.join(extRoot, 'docker', 'vscode-version.txt'), 'utf8').trim();
const image = 'parser3-apus-vscode-test';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('docker', [
  'build',
  '-f',
  path.join(extRoot, 'docker', 'Dockerfile'),
  '--build-arg',
  `VSCODE_VERSION=${version}`,
  '-t',
  image,
  path.join(extRoot, 'docker'),
]);

run('docker', [
  'run',
  '--rm',
  '-v',
  `${repoRoot}:/src:ro`,
  '-e',
  'VSCODE_EXECUTABLE_PATH=/opt/vscode/code',
  image,
  'bash',
  '/src/vscode.ext/scripts/in-container-integration.sh',
]);
