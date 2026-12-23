#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { inflateRawSync } from 'zlib';

const extRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const canonicalIconAssetPath = path.join(extRoot, '..', 'assets', 'logo', 'apus-logo-128.png');

export function verifyVsixFileMatches(vsixPath, entry, sourcePath) {
  const packaged = readZipEntry(vsixPath, entry);
  if (!packaged) {
    throw new Error(`VSIX is missing ${entry}: ${vsixPath}`);
  }
  if (!packaged.equals(fs.readFileSync(sourcePath))) {
    throw new Error(`VSIX ${entry} does not match ${sourcePath}`);
  }
}

function readZipEntry(zipPath, entryName) {
  const data = fs.readFileSync(zipPath);
  const eocd = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) {
    throw new Error(`ZIP central directory not found: ${zipPath}`);
  }
  const entryCount = data.readUInt16LE(eocd + 10);
  let offset = data.readUInt32LE(eocd + 16);
  for (let index = 0; index < entryCount; index += 1) {
    if (data.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(`invalid ZIP central directory: ${zipPath}`);
    }
    const method = data.readUInt16LE(offset + 10);
    const compressedSize = data.readUInt32LE(offset + 20);
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const commentLength = data.readUInt16LE(offset + 32);
    const localOffset = data.readUInt32LE(offset + 42);
    const name = data.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    offset += 46 + nameLength + extraLength + commentLength;
    if (name !== entryName) continue;
    if (data.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`invalid ZIP local header for ${entryName}: ${zipPath}`);
    }
    const localNameLength = data.readUInt16LE(localOffset + 26);
    const localExtraLength = data.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = data.subarray(start, start + compressedSize);
    if (method === 0) return compressed;
    if (method === 8) return inflateRawSync(compressed);
    throw new Error(`unsupported ZIP compression method ${method} for ${entryName}`);
  }
  return null;
}
