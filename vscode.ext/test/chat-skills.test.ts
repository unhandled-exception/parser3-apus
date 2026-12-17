import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';

const extRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(extRoot, '..');
const extensionPkg = JSON.parse(
  fs.readFileSync(path.join(extRoot, 'packages', 'extension', 'package.json'), 'utf8'),
) as {
  engines: { vscode: string };
  contributes: { chatSkills?: Array<{ path: string }> };
};

const skills = ['parser3-apus', 'parser3-pf2'] as const;

describe('chat skills packaging', () => {
  it('declares both skills and keeps the minimum VS Code version', () => {
    expect(extensionPkg.engines.vscode).toBe('^1.90.0');
    expect(extensionPkg.contributes.chatSkills).toEqual([
      { path: './dist/skills/parser3-apus/SKILL.md' },
      { path: './dist/skills/parser3-pf2/SKILL.md' },
    ]);
  });

  beforeAll(() => {
    const build = spawnSync(
      process.execPath,
      [path.join(extRoot, 'packages', 'extension', 'scripts', 'build.js')],
      { cwd: extRoot, encoding: 'utf8' },
    );
    if (build.status !== 0) {
      throw new Error(`extension build failed: ${build.stderr || build.stdout}`);
    }
  });

  it('copies canonical skills into extension dist during build', () => {
    for (const name of skills) {
      const source = path.join(repoRoot, 'skills', name, 'SKILL.md');
      const packaged = path.join(
        extRoot,
        'packages',
        'extension',
        'dist',
        'skills',
        name,
        'SKILL.md',
      );
      expect(fs.existsSync(packaged)).toBe(true);
      expect(fs.readFileSync(packaged, 'utf8')).toBe(fs.readFileSync(source, 'utf8'));
    }
  });
});
