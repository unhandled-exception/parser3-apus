import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { CallSite, offsetToPosition, parse, positionToOffset } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import { DocumentHighlightKind } from 'vscode-languageserver/node';
import { CallResolution, WorkspaceManager, getDocumentHighlights } from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-highlight-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function lineStarts(lines: string[]): number[] {
  const starts = [0];
  for (let i = 1; i < lines.length; i++) starts.push(starts[i - 1] + lines[i - 1].length + 1);
  return starts;
}

function actualHighlights(
  lines: string[],
  line: number,
  needle: string,
  delta = 0,
  resolveCall?: (call: CallSite) => CallResolution,
) {
  const text = lines.join('\n');
  const starts = lineStarts(lines);
  const offset = starts[line] + lines[line].indexOf(needle) + delta;
  const parsed = parse(text);
  const result = getDocumentHighlights(
    parsed,
    text,
    offsetToPosition(text, offset),
    resolveCall,
  );
  return (result ?? []).map((highlight) => {
    const start = positionToOffset(text, highlight.range.start);
    const end = positionToOffset(text, highlight.range.end);
    return {
      line: highlight.range.start.line,
      text: text.slice(start, end),
      kind: highlight.kind,
    };
  });
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('scope-aware document highlights', () => {
  it('scopes method locals, parameters, class fields and locals fallback', () => {
    const lines = [
      '@CLASS',
      'Foo',
      '@m1[a][mark]',
      '  $result[$a]',
      '  $result',
      '  $mark[1]',
      '  $self.field[1]',
      '  $field[2]',
      '  $field[$a]',
      '@m2[b]',
      '  $result[3]',
      '  $result',
      '  $self.field[2]',
      '  $field[4]',
      '@CLASS',
      'Bar',
      '@m1[]',
      '  $self.field[3]',
      '  $field[5]',
      '@CLASS',
      'LocalsCls',
      '@OPTIONS',
      'locals',
      '@m[param][decl]',
      '  $result[1]',
      '  $localVar[2]',
      '  $onlyRead',
      '  $field[6]',
      '  $self.field[4]',
      '@selfFields[]',
      '  $self.onlyRead[5]',
      '  $self.field[5]',
      '@CLASS',
      'Explicit',
      '@m[a][locals;result]',
      '  $result[$a]',
    ];

    expect(actualHighlights(lines, 3, '$result')).toEqual([
      { line: 3, text: 'result', kind: DocumentHighlightKind.Write },
      { line: 4, text: 'result', kind: DocumentHighlightKind.Read },
    ]);
    expect(actualHighlights(lines, 10, '$result').map((h) => h.line)).toEqual([10, 11]);
    expect(actualHighlights(lines, 2, 'a')).toEqual([
      { line: 2, text: 'a', kind: DocumentHighlightKind.Write },
      { line: 3, text: 'a', kind: DocumentHighlightKind.Read },
      { line: 8, text: 'a', kind: DocumentHighlightKind.Read },
    ]);
    expect(actualHighlights(lines, 5, '$mark').map((h) => [h.line, h.kind])).toEqual([
      [2, DocumentHighlightKind.Write],
      [5, DocumentHighlightKind.Write],
    ]);
    expect(actualHighlights(lines, 7, '$field').map((h) => h.line)).toEqual([6, 7, 8, 12, 13]);
    expect(actualHighlights(lines, 17, '$self.field').map((h) => h.line)).toEqual([17, 18]);
    expect(actualHighlights(lines, 28, '$self.field').map((h) => h.line)).toEqual([28, 31]);
    expect(actualHighlights(lines, 27, '$field[6]').map((h) => h.line)).toEqual([27]);
    expect(actualHighlights(lines, 26, '$onlyRead').map((h) => [h.line, h.kind])).toEqual([
      [26, DocumentHighlightKind.Read],
      [30, DocumentHighlightKind.Write],
    ]);
    expect(actualHighlights(lines, 25, '$localVar').map((h) => h.line)).toEqual([25]);
    expect(actualHighlights(lines, 34, 'result').map((h) => [h.line, h.text])).toEqual([
      [34, 'result'],
      [35, 'result'],
    ]);
  });

  it('scopes $. hash keys to their nearest enclosing construction', () => {
    const lines = [
      '@CLASS',
      'Keys',
      '@m[]',
      '  $h1[$.field[1] $.field[2] $.other[3]]',
      '  $h2[$.field[4]]',
      '  ^call[$.field[5] $.field[6] $.other[7]]',
      '  ^other[$.field[8]]',
      '  $self.field[9]',
      '  $field[10]',
      '  $.field[11]',
    ];

    expect(actualHighlights(lines, 3, '$.field')).toEqual([
      { line: 3, text: 'field', kind: DocumentHighlightKind.Write },
      { line: 3, text: 'field', kind: DocumentHighlightKind.Write },
    ]);
    expect(actualHighlights(lines, 4, '$.field')).toEqual([
      { line: 4, text: 'field', kind: DocumentHighlightKind.Write },
    ]);
    expect(actualHighlights(lines, 5, '$.field').map((h) => h.line)).toEqual([5, 5]);
    expect(actualHighlights(lines, 6, '$.field')).toEqual([
      { line: 6, text: 'field', kind: DocumentHighlightKind.Write },
    ]);
    expect(actualHighlights(lines, 7, '$self.field').map((h) => [h.line, h.text])).toEqual([
      [7, 'field'],
      [8, 'field'],
    ]);
    expect(actualHighlights(lines, 9, '$.field').map((h) => [h.line, h.text])).toEqual([
      [9, 'field'],
    ]);
  });

  it('keeps variables, methods and hash keys separate and groups unresolved calls by receiver', () => {
    const lines = [
      '@CLASS',
      'Kinds',
      '@m[]',
      '  $match[1]',
      '  ^aString.match[1]',
      '  ^aString.match[2]',
      '  ^result.match[3]',
      '  $self.match[4]',
      '  $h[$.match[5]]',
    ];

    expect(actualHighlights(lines, 3, '$match').map((h) => h.line)).toEqual([3, 7]);
    expect(actualHighlights(lines, 4, 'match').map((h) => h.line)).toEqual([4, 5]);
    expect(actualHighlights(lines, 6, 'match').map((h) => h.line)).toEqual([6]);
    expect(actualHighlights(lines, 8, '$.match').map((h) => h.line)).toEqual([8]);
  });

  it('scopes foreach callback variables to their own callback body', () => {
    const lines = [
      '@CLASS',
      'HashHighlight',
      '@run[]',
      '  ^hash.foreach[k;v]{',
      '    $v.post',
      '    $k',
      '  }',
      '  $v',
      '  $k',
    ];
    expect(actualHighlights(lines, 4, '$v').map((h) => [h.line, h.kind])).toEqual([
      [3, DocumentHighlightKind.Write],
      [4, DocumentHighlightKind.Read],
    ]);
    expect(actualHighlights(lines, 4, '$v.post').map((h) => [h.line, h.text])).toEqual([
      [3, 'v'],
      [4, 'v'],
    ]);
    expect(actualHighlights(lines, 4, 'post').map((h) => [h.line, h.text])).toEqual([
      [4, 'post'],
    ]);
    expect(actualHighlights(lines, 5, '$k').map((h) => [h.line, h.kind])).toEqual([
      [3, DocumentHighlightKind.Write],
      [5, DocumentHighlightKind.Read],
    ]);
    expect(actualHighlights(lines, 7, '$v').map((h) => h.line)).toEqual([7]);
    expect(actualHighlights(lines, 8, '$k').map((h) => h.line)).toEqual([8]);
  });

  it('scopes unresolved calls by local receiver method or class receiver', () => {
    const lines = [
      '@CLASS',
      'A',
      '@m1[a]',
      '  ^self.match[]',
      '  ^field.match[]',
      '  ^a.match[]',
      '@m2[a]',
      '  ^self.match[]',
      '  ^field.match[]',
      '  ^a.match[]',
      '@CLASS',
      'B',
      '@m1[a]',
      '  ^self.match[]',
      '  ^field.match[]',
      '  ^a.match[]',
    ];

    expect(actualHighlights(lines, 3, 'match').map((h) => h.line)).toEqual([3, 7]);
    expect(actualHighlights(lines, 4, 'match').map((h) => h.line)).toEqual([4, 8]);
    expect(actualHighlights(lines, 5, 'match').map((h) => h.line)).toEqual([5]);
    expect(actualHighlights(lines, 9, 'match').map((h) => h.line)).toEqual([9]);
    expect(actualHighlights(lines, 13, 'match').map((h) => h.line)).toEqual([13]);
    expect(actualHighlights(lines, 14, 'match').map((h) => h.line)).toEqual([14]);
  });

  it('groups project method declarations and resolved calls by class and method', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const file = path.join(dir, 'highlight.p');
    const lines = [
      '@CLASS',
      'Alpha',
      '@foo[]',
      '  $result[1]',
      '@run[]',
      '  ^Alpha:foo[]',
      '  ^Alpha:foo[]',
      '@CLASS',
      'Beta',
      '@foo[]',
      '  $result[2]',
      '@run[]',
      '  ^Beta:foo[]',
      '  ^Alpha:foo[]',
    ];
    const text = lines.join('\n');
    fs.writeFileSync(file, text, 'utf8');
    const catalog = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(catalog.errors).toEqual([]);
    const workspace = new WorkspaceManager([dir], catalog.snapshot);
    const uri = pathToFileURL(file).href;
    const located = workspace.locate(uri);
    expect(located.file && located.project).toBeTruthy();
    const indexedFile = located.file!;
    const project = located.project!;
    const resolveCall = (call: CallSite) => project.resolveCall(indexedFile, call);

    const starts = lineStarts(lines);
    const at = (line: number, needle: string, delta = 0) => {
      const offset = starts[line] + lines[line].indexOf(needle) + delta;
      return getDocumentHighlights(
        parse(text),
        text,
        offsetToPosition(text, offset),
        resolveCall,
      ) ?? [];
    };
    const summarize = (result: ReturnType<typeof at>) =>
      result.map((highlight) => ({
        line: highlight.range.start.line,
        text: text.slice(
          positionToOffset(text, highlight.range.start),
          positionToOffset(text, highlight.range.end),
        ),
        kind: highlight.kind,
      }));

    expect(summarize(at(2, 'foo'))).toEqual([
      { line: 2, text: 'foo', kind: DocumentHighlightKind.Write },
      { line: 5, text: 'foo', kind: DocumentHighlightKind.Read },
      { line: 6, text: 'foo', kind: DocumentHighlightKind.Read },
      { line: 13, text: 'foo', kind: DocumentHighlightKind.Read },
    ]);
    expect(summarize(at(12, 'foo')).map((h) => h.line)).toEqual([9, 12]);
    expect(summarize(at(5, 'foo')).map((h) => h.line)).toEqual([2, 5, 6, 13]);
  });
});
