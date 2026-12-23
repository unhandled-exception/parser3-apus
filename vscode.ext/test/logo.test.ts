import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const repoRoot = path.resolve(root, '..');
const logoDir = path.join(repoRoot, 'assets', 'logo');
const extensionRoot = path.join(root, 'packages', 'extension');

function pngSize(file: string): { width: number; height: number } {
  const data = fs.readFileSync(file);
  expect(data.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

describe('Apus logo assets', () => {
  it('keeps the master, derived sizes and social preview', () => {
    const expected = [
      ['apus-logo.png', 1920, 1920],
      ['apus-logo-512.png', 512, 512],
      ['apus-logo-256.png', 256, 256],
      ['apus-logo-128.png', 128, 128],
      ['apus-social-1280x640.png', 1280, 640],
    ] as const;
    for (const [name, width, height] of expected) {
      const file = path.join(logoDir, name);
      expect(fs.existsSync(file), name).toBe(true);
      expect(pngSize(file), name).toEqual({ width, height });
    }
  });

  it('uses the 128 px logo as the extension icon', () => {
    const canonical = fs.readFileSync(path.join(logoDir, 'apus-logo-128.png'));
    const packagedIcon = path.join(extensionRoot, 'icon.png');
    expect(fs.existsSync(packagedIcon)).toBe(true);
    expect(fs.readFileSync(packagedIcon).equals(canonical)).toBe(true);
    const pkg = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8')) as {
      icon: string;
      files: string[];
    };
    expect(pkg.icon).toBe('icon.png');
    expect(pkg.files).toContain('icon.png');
  });

  it('places the logo in the root README before the title', () => {
    const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    const logo = '<img src="assets/logo/apus-logo-256.png" width="160" alt="Логотип Apus">';
    const logoIndex = readme.indexOf(logo);
    expect(logoIndex).toBeGreaterThanOrEqual(0);
    expect(logoIndex).toBeLessThan(readme.indexOf('# Apus'));
  });
});
