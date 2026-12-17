import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { verifyExtensionBundle } from '../scripts/verify-extension-bundle.mjs';

const tmpDirs: string[] = [];

function tempBundle(content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-bundle-'));
  tmpDirs.push(dir);
  const file = path.join(dir, 'extension.js');
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('extension bundle verification', () => {
  it('rejects a missing bundle', () => {
    expect(() => verifyExtensionBundle(path.join(os.tmpdir(), 'p3-missing-bundle.js'))).toThrow(/missing/);
  });

  it('rejects tsc output with external vscode-languageclient', () => {
    const file = tempBundle('const client = require("vscode-languageclient/node");\n');
    expect(() => verifyExtensionBundle(file)).toThrow(/not self-contained/);
  });

  it('rejects a large bundle with external vscode-languageclient', () => {
    const file = tempBundle(
      `${'// padding\n'.repeat(20000)}const client = require("vscode-languageclient/node");\n`,
    );
    expect(() => verifyExtensionBundle(file)).toThrow(/not self-contained/);
  });

  it('accepts a self-contained bundle', () => {
    const file = tempBundle(`// bundled client\n${'const value = 1;\n'.repeat(20000)}`);
    expect(() => verifyExtensionBundle(file)).not.toThrow();
  });
});
