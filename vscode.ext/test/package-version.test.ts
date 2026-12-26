import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const devVersion = path.join(root, 'scripts', 'dev-version.mjs');

function formatVersion(args: string[]): string {
  const result = cp.spawnSync(process.execPath, [devVersion, '--format', ...args], {
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

describe('package versioning', () => {
  it('keeps all workspace packages and the lockfile on one dev base', () => {
    const manifests = [
      'package.json',
      'packages/extension/package.json',
      'packages/server/package.json',
      'packages/parser/package.json',
      'packages/catalog/package.json',
      'packages/llm-contract/package.json',
    ];
    const versions = manifests.map((rel) => ({
      rel,
      version: (JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')) as { version: string })
        .version,
    }));
    const base = versions[0].version;
    expect(base).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    for (const { rel, version } of versions) expect(version, rel).toBe(base);

    const lock = JSON.parse(
      fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'),
    ) as {
      version: string;
      packages: Record<string, { version?: string; devDependencies?: Record<string, string> }>;
    };
    expect(lock.version).toBe(base);
    for (const key of ['', 'packages/extension', 'packages/server', 'packages/parser', 'packages/catalog', 'packages/llm-contract']) {
      expect(lock.packages[key].version, `lock ${key || 'root'}`).toBe(base);
    }
    for (const dep of ['@parser3-apus/catalog', '@parser3-apus/parser', '@parser3-apus/llm-contract']) {
      expect(lock.packages['packages/server'].devDependencies?.[dep], `lock ${dep}`).toBe(base);
      const serverPkg = JSON.parse(
        fs.readFileSync(path.join(root, 'packages/server/package.json'), 'utf8'),
      ) as { devDependencies: Record<string, string> };
      expect(serverPkg.devDependencies[dep], `server ${dep}`).toBe(base);
    }
  });

  it('stamps dev builds with UTC time, commit and dirty marker', () => {
    expect(
      formatVersion(['0.2.0-dev', '--timestamp', '202612180415', '--sha', 'abc1234']),
    ).toBe('0.2.0-dev.202612180415.gabc1234');
    expect(
      formatVersion(['0.2.0-dev', '--timestamp', '202612180415', '--sha', 'abc1234', '--dirty']),
    ).toBe('0.2.0-dev.202612180415.gabc1234.dirty');
    expect(formatVersion(['0.2.0', '--timestamp', '202612180415', '--sha', 'abc1234'])).toBe(
      '0.2.0',
    );
  });
});
