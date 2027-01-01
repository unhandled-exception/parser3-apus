import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { scriptRoot } from '../scripts/script-root.mjs';

const scriptsDir = path.resolve(__dirname, '..', 'scripts');
const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('script root resolution', () => {
  it('decodes spaces and Cyrillic in a module URL', () => {
    const url =
      'file:///tmp/%D0%BF%D1%80%D0%BE%D0%B5%D0%BA%D1%82%20with%20space/scripts/package-vsix.mjs';
    expect(scriptRoot(url, 'linux')).toBe('/tmp/проект with space');
  });

  it('keeps a Windows drive path without a leading slash', () => {
    const url =
      'file:///C:/Users/%D0%9E%D0%BB%D0%B5%D0%B3/My%20Project/scripts/run-integration.mjs';
    expect(scriptRoot(url, 'win32')).toBe(
      path.win32.join('C:\\Users\\Олег', 'My Project'),
    );
  });

  it('computes the root when executed from a directory with spaces and Cyrillic', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'p3 root '));
    tmpDirs.push(parent);
    const rootDir = path.join(parent, 'проект с пробелом');
    const probeDir = path.join(rootDir, 'scripts');
    fs.mkdirSync(probeDir, { recursive: true });
    fs.copyFileSync(
      path.join(scriptsDir, 'script-root.mjs'),
      path.join(probeDir, 'script-root.mjs'),
    );
    const probe = path.join(probeDir, 'probe.mjs');
    fs.writeFileSync(
      probe,
      "import { scriptRoot } from './script-root.mjs';\nprocess.stdout.write(scriptRoot(import.meta.url));\n",
    );
    const result = cp.spawnSync(process.execPath, [probe], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(fs.realpathSync(result.stdout.trim())).toBe(fs.realpathSync(rootDir));
  });

  it('uses the shared helper in packaging and integration scripts', () => {
    for (const name of [
      'package-vsix.mjs',
      'package-check.mjs',
      'run-integration.mjs',
      'test-integration-docker.mjs',
    ]) {
      const source = fs.readFileSync(path.join(scriptsDir, name), 'utf8');
      expect(source).toMatch(/scriptRoot\s*\(\s*import\.meta\.url\s*\)/);
      expect(source).not.toMatch(/\.pathname\b/);
    }
  });
});
