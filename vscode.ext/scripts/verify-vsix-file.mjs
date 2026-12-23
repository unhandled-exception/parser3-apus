#!/usr/bin/env node
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const extRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const extensionIconPath = path.join(extRoot, '..', 'assets', 'logo', 'apus-logo-128.png');

export function verifyVsixFileMatches(vsixPath, entry, sourcePath) {
  const packaged = spawnSync('unzip', ['-p', vsixPath, entry], {
    maxBuffer: 1024 * 1024,
  });
  if (packaged.error) throw packaged.error;
  if (packaged.status !== 0) {
    throw new Error(
      `VSIX is missing ${entry}: ${vsixPath}: ${packaged.stderr.toString().trim()}`,
    );
  }
  if (!packaged.stdout.equals(fs.readFileSync(sourcePath))) {
    throw new Error(`VSIX ${entry} does not match ${sourcePath}`);
  }
}
