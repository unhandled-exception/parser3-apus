import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { deflateRawSync } from 'zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { verifyVsixFileMatches } from '../scripts/verify-vsix-file.mjs';

const tmpDirs: string[] = [];

function tempFile(name: string, content: Buffer | string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-vsix-file-'));
  tmpDirs.push(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

function buildZip(entries: Array<{ name: string; data: Buffer; deflated?: boolean }>): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const method = entry.deflated ? 8 : 0;
    const body = entry.deflated ? deflateRawSync(entry.data) : entry.data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, body);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(method, 10);
    directory.writeUInt32LE(body.length, 20);
    directory.writeUInt32LE(entry.data.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, name);
    offset += local.length + name.length + body.length;
  }
  const centralDirectory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralDirectory, end]);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('VSIX file verification', () => {
  it('matches stored and deflated entries byte-for-byte', () => {
    const source = Buffer.from('icon-bytes');
    const sourcePath = tempFile('source.png', source);
    const vsix = tempFile(
      'test.vsix',
      buildZip([
        { name: 'extension/stored.png', data: source },
        { name: 'extension/icon.png', data: source, deflated: true },
      ]),
    );
    expect(() => verifyVsixFileMatches(vsix, 'extension/stored.png', sourcePath)).not.toThrow();
    expect(() => verifyVsixFileMatches(vsix, 'extension/icon.png', sourcePath)).not.toThrow();
  });

  it('rejects a missing entry and mismatched bytes', () => {
    const sourcePath = tempFile('source.png', 'icon-bytes');
    const otherPath = tempFile('other.png', 'other-bytes');
    const vsix = tempFile(
      'test.vsix',
      buildZip([{ name: 'extension/icon.png', data: Buffer.from('icon-bytes') }]),
    );
    expect(() => verifyVsixFileMatches(vsix, 'extension/missing.png', sourcePath)).toThrow(
      /missing extension\/missing\.png/,
    );
    expect(() => verifyVsixFileMatches(vsix, 'extension/icon.png', otherPath)).toThrow(
      /does not match/,
    );
  });

  it('rejects a file without a ZIP central directory', () => {
    const sourcePath = tempFile('source.png', 'icon-bytes');
    const vsix = tempFile('test.vsix', 'not a zip');
    expect(() => verifyVsixFileMatches(vsix, 'extension/icon.png', sourcePath)).toThrow(
      /central directory not found/,
    );
  });
});
