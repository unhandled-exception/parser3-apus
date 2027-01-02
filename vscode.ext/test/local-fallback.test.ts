import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from '@parser3-apus/parser';
import {
  computeLocalSemanticTokens,
  getLocalDocumentLinks,
  resolveLocalDocumentLinks,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-local-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function decodeTokens(text: string, data: number[]): Array<{ type: string; text: string; modifiers: number }> {
  const lines = text.split('\n');
  const result: Array<{ type: string; text: string; modifiers: number }> = [];
  let line = 0;
  let character = 0;
  const types = [
    'class',
    'method',
    'parameter',
    'variable',
    'property',
    'decorator',
    'string',
    'comment',
    'keyword',
    'number',
    'operator',
  ];
  for (let i = 0; i < data.length; i += 5) {
    const deltaLine = data[i]!;
    const deltaStart = data[i + 1]!;
    const length = data[i + 2]!;
    const typeIndex = data[i + 3]!;
    const modifiers = data[i + 4]!;
    line += deltaLine;
    character = deltaLine === 0 ? character + deltaStart : deltaStart;
    result.push({
      type: types[typeIndex] ?? String(typeIndex),
      text: lines[line]!.slice(character, character + length),
      modifiers,
    });
  }
  return result;
}

describe('local document fallbacks', () => {
  it('emits syntax semantic tokens without the workspace index', () => {
    const code = [
      '@CLASS',
      'LocalClass',
      '@run[aParam]',
      '  $value[1]',
      '  ^LocalClass:work[]',
      '',
    ].join('\n');
    const filePath = path.join(tmpDir(), 'local.p');
    const file = {
      path: filePath,
      uri: pathToFileURL(filePath).href,
      text: code,
      parse: parse(code, { file: filePath }),
      external: false,
    };
    const tokens = decodeTokens(code, computeLocalSemanticTokens(file));
    expect(tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'class', text: 'LocalClass' }),
        expect.objectContaining({ type: 'method', text: '@run' }),
        expect.objectContaining({ type: 'variable', text: 'value' }),
        expect.objectContaining({ type: 'method', text: '^LocalClass:work' }),
      ]),
    );
  });

  it('resolves direct relative links without the workspace index', () => {
    const dir = tmpDir();
    const mainPath = path.join(dir, 'main.p');
    const targetPath = path.join(dir, 'lib', 'target.p');
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, '@CLASS\nTarget\n');
    const code = '@USE\nlib/target.p\n@CLASS\nMain\n';
    fs.writeFileSync(mainPath, code);
    const file = {
      path: mainPath,
      uri: pathToFileURL(mainPath).href,
      text: code,
      parse: parse(code, { file: mainPath }),
      external: false,
    };
    expect(getLocalDocumentLinks(file)).toEqual([
      expect.objectContaining({ target: pathToFileURL(targetPath).href }),
    ]);
    const rooted = '@USE\n/lib/target.p\n@CLASS\nMain\n';
    expect(
      getLocalDocumentLinks(
        { ...file, text: rooted, parse: parse(rooted, { file: mainPath }) },
        dir,
      ),
    ).toEqual([expect.objectContaining({ target: pathToFileURL(targetPath).href })]);
  });

  it('returns canonicalPath for structured local links with one realpath per target', () => {
    const dir = tmpDir();
    const realDir = path.join(dir, 'real');
    const linkDir = path.join(dir, 'lib');
    fs.mkdirSync(realDir, { recursive: true });
    const targetPath = path.join(realDir, 'target.p');
    fs.writeFileSync(targetPath, '@CLASS\nTarget\n');
    fs.symlinkSync(realDir, linkDir, 'dir');
    const mainPath = path.join(dir, 'main.p');
    const code = '@USE\nlib/target.p\n@CLASS\nMain\n';
    fs.writeFileSync(mainPath, code);
    const file = {
      path: mainPath,
      uri: pathToFileURL(mainPath).href,
      text: code,
      parse: parse(code, { file: mainPath }),
      external: false,
    };
    const lexicalTarget = pathToFileURL(path.join(linkDir, 'target.p')).href;
    expect(getLocalDocumentLinks(file)).toEqual([
      expect.objectContaining({ target: lexicalTarget }),
    ]);
    const originalNative = fs.realpathSync.native;
    let nativeCalls = 0;
    const nativeSpy = vi
      .spyOn(fs.realpathSync, 'native')
      .mockImplementation((...args: Parameters<typeof fs.realpathSync.native>) => {
        nativeCalls++;
        return originalNative(...args);
      });
    try {
      const resolved = resolveLocalDocumentLinks(file);
      expect(nativeCalls).toBe(1);
      expect(resolved).toEqual([
        {
          link: expect.objectContaining({ target: lexicalTarget }),
          canonicalPath: fs.realpathSync(targetPath),
        },
      ]);
    } finally {
      nativeSpy.mockRestore();
    }
  });
});
