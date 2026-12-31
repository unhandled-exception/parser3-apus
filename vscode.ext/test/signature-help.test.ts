import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { offsetToPosition, parse } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import { WorkspaceManager, getSignatureHelp, getSignatureHelpForFile } from '../packages/server/src';

const root = path.resolve(__dirname, '..');
const fixtureRoot = path.join(root, 'fixtures', 'navigation');
const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-sig-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function openFixture(name: string): { ws: WorkspaceManager; demo: string; text: string } {
  const dir = tmpDir();
  const cfg = tmpDir();
  fs.cpSync(path.join(fixtureRoot, name), dir, { recursive: true });
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  const demo = path.join(dir, 'models', 'demo.p');
  return {
    ws: new WorkspaceManager([dir], loaded.snapshot),
    demo,
    text: fs.readFileSync(demo, 'utf8'),
  };
}

function uriOf(file: string): string {
  return pathToFileURL(fs.realpathSync(file)).href;
}

function positionOf(text: string, needle: string, delta = 0) {
  const index = text.indexOf(needle);
  if (index < 0) throw new Error(`needle not found: ${needle}`);
  return offsetToPosition(text, index + delta);
}

function signatureAt(
  ws: WorkspaceManager,
  uri: string,
  text: string,
  needle: string,
  delta: number,
) {
  return getSignatureHelp(ws, uri, positionOf(text, needle, delta));
}

describe('signature help', () => {
  it('shows project method signatures, docs, parameters and the active parameter', () => {
    const { ws, demo, text } = openFixture('f38');
    const uri = uriOf(demo);

    const first = signatureAt(ws, uri, text, '^self.collect[first;second]', '^self.collect['.length)!;
    expect(first.signatures.map((s) => s.label)).toEqual([
      '@collect[aKey;aValue]',
      '@collect[aKey;aValue;aExtra]',
    ]);
    expect(first.signatures[0]!.parameters?.map((p) => p.label)).toEqual(['aKey', 'aValue']);
    expect(first.signatures[0]!.documentation).toContain('Собирает значения.');
    expect(first.activeParameter).toBe(0);
    expect(first.activeSignature).toBe(0);

    const second = signatureAt(
      ws,
      uri,
      text,
      '^self.collect[first;second]',
      '^self.collect[first;'.length,
    )!;
    expect(second.activeParameter).toBe(1);

    const beforeClose = signatureAt(ws, uri, text, '^self.collect[first;second]', '^self.collect[first;second'.length)!;
    expect(beforeClose.activeParameter).toBe(1);

    const empty = signatureAt(ws, uri, text, '^self.collect[]', '^self.collect['.length)!;
    expect(empty.activeParameter).toBe(0);
    expect(empty.signatures.length).toBeGreaterThan(0);

    const combinedFirst = signatureAt(
      ws,
      uri,
      text,
      '^self.combined[first][$.opts]',
      '^self.combined['.length,
    )!;
    expect(combinedFirst.signatures[0]!.label).toBe('@combined[aFirst;aSecond]');
    expect(combinedFirst.activeParameter).toBe(0);
    const combinedSecond = signatureAt(
      ws,
      uri,
      text,
      '^self.combined[first][$.opts]',
      '^self.combined[first]['.length,
    )!;
    expect(combinedSecond.activeParameter).toBe(1);

    const staticCall = signatureAt(
      ws,
      uri,
      text,
      '^Demo:build[item][$.opts]',
      '^Demo:build[item]['.length,
    )!;
    expect(staticCall.signatures[0]!.label).toBe('@static:build[aItem;aOptions]');
    expect(staticCall.activeParameter).toBe(1);

    const constructor = signatureAt(ws, uri, text, '^Demo::create[]', '^Demo::create['.length)!;
    expect(constructor.signatures[0]!.label).toBe('@create[aOptions]');
    expect(constructor.activeParameter).toBe(0);
  });

  it('resolves builtin, apus and MAIN catalog signatures', () => {
    const { ws, demo, text } = openFixture('f38');
    const uri = uriOf(demo);

    const mainIf = signatureAt(ws, uri, text, '^if(condition){then}', '^if('.length)!;
    expect(mainIf.signatures[0]!.label).toBe('^if(condition){then}{else}');
    expect(mainIf.activeParameter).toBe(0);
    expect(mainIf.signatures[0]!.documentation).toContain('unlimited number');
    expect(
      signatureAt(ws, uri, text, '^if(condition){then}', '^if(condition){'.length)!.activeParameter,
    ).toBe(1);

    const aes = signatureAt(
      ws,
      uri,
      text,
      '^apus/crypto:aesEncrypt[data;secret]',
      '^apus/crypto:aesEncrypt[data;'.length,
    )!;
    expect(aes.signatures[0]!.label).toContain('^apus/crypto:aesEncrypt');
    expect(aes.signatures[0]!.documentation).toContain('encrypts');
    expect(aes.activeParameter).toBe(1);
    expect(aes.signatures[0]!.parameters?.map((p) => p.label)).toEqual([
      'data',
      'secret',
      'options',
    ]);

    const match = signatureAt(
      ws,
      uri,
      text,
      '^string.match[pattern;gi]',
      '^string.match[pattern;'.length,
    )!;
    expect(match.signatures[0]!.label).toContain('^string.match');
    expect(match.activeParameter).toBe(1);

    const cgi = signatureAt(ws, uri, text, '^file::cgi[filename]', '^file::cgi['.length)!;
    const cgiLabel = cgi.signatures[0]!.label;
    for (const parameter of cgi.signatures[0]!.parameters ?? []) {
      if (typeof parameter.label === 'string') {
        expect(cgiLabel).toContain(parameter.label);
      } else {
        expect(cgiLabel.slice(parameter.label[0], parameter.label[1])).toContain('env hash');
      }
    }
  });

  it('handles regexp arguments, nested calls and escapes without crashes', () => {
    const { ws, demo, text } = openFixture('f38');
    const uri = uriOf(demo);

    const escapedSemicolon = '^self.combined[a^;b;second]';
    expect(
      signatureAt(ws, uri, text, escapedSemicolon, escapedSemicolon.indexOf(';second') + 1).activeParameter,
    ).toBe(1);
    expect(
      signatureAt(ws, uri, text, escapedSemicolon, escapedSemicolon.indexOf('^;')).activeParameter,
    ).toBe(0);

    for (const needle of [
      '^self.combined[^[a^]b^];second]',
      '^self.combined[^@^"^:^#41;second]',
    ]) {
      expect(signatureAt(ws, uri, text, needle, needle.indexOf(';second') + 1).activeParameter).toBe(1);
      expect(signatureAt(ws, uri, text, needle, needle.indexOf('[') + 2)).toBeNull();
    }
    const groupedEscape = '^self.combined[a^(b^)c;second]';
    expect(
      signatureAt(ws, uri, text, groupedEscape, groupedEscape.indexOf(';second') + 1)
        .activeParameter,
    ).toBe(1);
    expect(
      signatureAt(ws, uri, text, groupedEscape, groupedEscape.indexOf('^(') + 1),
    ).toBeNull();

    const interpolation = '^self.combined[^^($prefix|^string.mid($i;1))+^$;second]';
    const nestedMid = signatureAt(
      ws,
      uri,
      text,
      interpolation,
      interpolation.indexOf('$i;1') + '$i;'.length,
    )!;
    expect(nestedMid.signatures[0]!.label).toContain('^string.mid');
    expect(nestedMid.activeParameter).toBe(1);
    const outer = signatureAt(
      ws,
      uri,
      text,
      interpolation,
      interpolation.indexOf(';second') + 1,
    )!;
    expect(outer.signatures[0]!.label).toBe('@combined[aFirst;aSecond]');
    expect(outer.activeParameter).toBe(1);

    const nestedRegex = '^self.combined[^regex::create[\\s*,\\s*;g];;v]';
    const innerRegex = signatureAt(
      ws,
      uri,
      text,
      nestedRegex,
      nestedRegex.indexOf(';g') + 1,
    )!;
    expect(innerRegex.signatures[0]!.label).toContain('^regex::create');
    expect(innerRegex.activeParameter).toBe(1);
    const outerAfterRegex = signatureAt(
      ws,
      uri,
      text,
      nestedRegex,
      nestedRegex.indexOf(';;v') + 1,
    )!;
    expect(outerAfterRegex.signatures[0]!.label).toBe('@combined[aFirst;aSecond]');
    expect(outerAfterRegex.activeParameter).toBe(1);
    expect(
      signatureAt(ws, uri, text, nestedRegex, nestedRegex.indexOf(';;v') + 2)!.activeParameter,
    ).toBe(2);

    const quoted = '^self.combined["a;b";second]';
    expect(signatureAt(ws, uri, text, quoted, quoted.indexOf('a;b') + 1)?.activeParameter).toBe(0);
    expect(signatureAt(ws, uri, text, quoted, quoted.indexOf(';second') + 1)!.activeParameter).toBe(2);

    const emptyArg = '^self.combined[first;;v]';
    expect(signatureAt(ws, uri, text, emptyArg, emptyArg.indexOf(';;') + 1)!.activeParameter).toBe(1);
    expect(signatureAt(ws, uri, text, emptyArg, emptyArg.indexOf(';;') + 2)!.activeParameter).toBe(2);

    for (const needle of [
      escapedSemicolon,
      '^self.combined[^[a^]b^];second]',
      '^self.combined[^@^"^:^#41;second]',
      '^self.combined[a^(b^)c;second]',
      interpolation,
      nestedRegex,
    ]) {
      const start = text.indexOf(needle) + needle.indexOf('[') + 1;
      const end = text.indexOf(needle) + needle.length - 1;
      for (let offset = start; offset <= end; offset++) {
        const result = getSignatureHelp(ws, uri, offsetToPosition(text, offset));
        if (!result) continue;
        expect(result.signatures.length).toBeGreaterThan(0);
        expect(Number.isInteger(result.activeParameter)).toBe(true);
        expect(result.activeParameter!).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('returns no signature help inside an escape token', () => {
    const { ws, demo, text } = openFixture('f38');
    const uri = uriOf(demo);
    const call = '^self.combined[a^;b;second]';
    expect(signatureAt(ws, uri, text, call, call.indexOf('^;') + 1)).toBeNull();
  });

  it('handles incomplete calls and the current argument group', () => {
    const { ws, demo } = openFixture('f38');
    const uri = uriOf(demo);
    const updated = [
      '@CLASS',
      'Incomplete',
      '@OPTIONS',
      'locals',
      '@collect[aKey;aValue]',
      '  $result[]',
      '@combined[aFirst;aSecond]',
      '  $result[]',
      '@run[]',
      '  ^self.collect[',
      '  ^self.collect[aKey;',
      '  ^self.combined[first][',
      '',
    ].join('\n');
    ws.updateOpenDocument(uri, updated, parse(updated, { file: demo }));
    const at = (needle: string, delta = needle.length) =>
      getSignatureHelp(ws, uri, positionOf(updated, needle, delta));

    expect(at('  ^self.collect[')?.activeParameter).toBe(0);
    expect(at('  ^self.collect[')?.signatures.length).toBeGreaterThan(0);
    expect(at('  ^self.collect[aKey;')?.activeParameter).toBe(1);
    expect(at('  ^self.combined[first][')?.activeParameter).toBe(1);

    const truncatedCases = [
      '^self.combined[^[a^]b^];',
      '^self.combined[^@^"^:^#41;second',
      '^self.combined[a^(b^)c;',
      '^self.combined[^^($prefix|^string.mid($i;1))+^$;',
      '^self.combined[^regex::create[\\s*,\\s*;g];',
      '^self.combined[^regex::create[\\s*,\\s*;',
    ];
    for (const line of truncatedCases) {
      const doc = [
        '@CLASS',
        'Incomplete',
        '@OPTIONS',
        'locals',
        '@collect[aKey;aValue]',
        '  $result[]',
        '@combined[aFirst;aSecond]',
        '  $result[]',
        '@run[]',
        `  ${line}`,
        '',
      ].join('\n');
      ws.updateOpenDocument(uri, doc, parse(doc, { file: demo }));
      const lineStart = doc.indexOf(line);
      const argStart = lineStart + line.indexOf('[') + 1;
      for (let offset = argStart; offset <= lineStart + line.length; offset++) {
        const result = getSignatureHelp(ws, uri, offsetToPosition(doc, offset));
        if (result) {
          expect(result.signatures.length).toBeGreaterThan(0);
          expect(result.activeParameter!).toBeGreaterThanOrEqual(0);
        }
      }
      if (line.endsWith(';') && !line.endsWith('[\\s*,\\s*;')) {
        expect(
          getSignatureHelp(ws, uri, offsetToPosition(doc, lineStart + line.length))
            ?.activeParameter,
        ).toBe(1);
      }
    }
  });

  it('returns nothing outside calls, in strings/comments and in dynamic code', () => {
    const { ws, demo, text } = openFixture('f38');
    const uri = uriOf(demo);

    expect(
      signatureAt(ws, uri, text, '^self.collect[first;second]', '^self.collect[first;second]'.length),
    ).toBeNull();
    expect(
      signatureAt(ws, uri, text, '^self.collect[first;second]', '^self.'.length),
    ).toBeNull();
    expect(
      signatureAt(ws, uri, text, '^if("hello ;" eq x){}', '^if("hello'.length),
    ).toBeNull();
    expect(
      signatureAt(ws, uri, text, '# ^self.collect[', '# ^self.collect['.length),
    ).toBeNull();

    const dynamicText = [
      '@CLASS',
      'Dynamic',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  ^process{^self.collect[first;}',
      '  ^eval(^self.collect[first])',
      '',
    ].join('\n');
    ws.updateOpenDocument(uri, dynamicText, parse(dynamicText, { file: demo }));
    expect(
      getSignatureHelp(
        ws,
        uri,
        positionOf(dynamicText, '^self.collect[first;}', '^self.collect['.length),
      ),
    ).toBeNull();
    expect(
      getSignatureHelp(
        ws,
        uri,
        positionOf(dynamicText, '^self.collect[first])', '^self.collect['.length),
      ),
    ).toBeNull();
  });

  it('works through the module function for a direct file index', () => {
    const { ws, demo, text } = openFixture('f38');
    const located = ws.locate(uriOf(demo));
    expect(located.file && located.project).toBeTruthy();
    const result = getSignatureHelpForFile(
      located.project!,
      located.file!,
      positionOf(text, '^self.collect[first;second]', '^self.collect['.length),
    );
    expect(result?.signatures[0]?.label).toBe('@collect[aKey;aValue]');
  });
});
