#!/usr/bin/env node
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { scriptRoot } from './script-root.mjs';

const root = scriptRoot(import.meta.url);
const testCli = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'vscode-test.cmd' : 'vscode-test');
if (!fs.existsSync(testCli)) {
  console.error('vscode-test CLI is missing; run npm ci first');
  process.exit(1);
}

function hasCommand(name) {
  const result = spawnSync('which', [name], { stdio: 'ignore' });
  return result.status === 0;
}

const useXvfb = !process.env.DISPLAY && hasCommand('xvfb-run');
const command = useXvfb ? 'xvfb-run' : testCli;
const args = useXvfb
  ? ['-a', testCli, '--config', path.join(root, '.vscode-test.mjs')]
  : ['--config', path.join(root, '.vscode-test.mjs')];

const result = spawnSync(command, args, {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    VSCODE_EXECUTABLE_PATH: process.env.VSCODE_EXECUTABLE_PATH || '',
  },
});
if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
