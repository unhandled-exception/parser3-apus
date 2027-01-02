import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalPath } from '../packages/server/src/project';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-canonical-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('canonicalPath fallback', () => {
  it('uses the realpath of the deepest existing ancestor for missing files', () => {
    const parent = tmpDir();
    const real = path.join(parent, 'real');
    const link = path.join(parent, 'link');
    fs.mkdirSync(path.join(real, 'nested'), { recursive: true });
    fs.symlinkSync(real, link, 'dir');
    expect(canonicalPath(path.join(link, 'nested', 'missing.p'))).toBe(
      path.join(real, 'nested', 'missing.p'),
    );
    expect(canonicalPath(path.join(link, 'missing', 'deep', 'file.p'))).toBe(
      path.join(real, 'missing', 'deep', 'file.p'),
    );
  });
});
