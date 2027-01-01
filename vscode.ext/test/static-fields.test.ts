import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Range, TextEdit } from 'vscode-languageserver/node';
import { offsetToPosition, parse, positionToOffset } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  WorkspaceManager,
  collectDiagnostics,
  computeSemanticTokens,
  getCompletions,
  getDefinition,
  getHover,
  getPrepareRename,
  getReferences,
  getRenameEdits,
  getSignatureHelp,
} from '../packages/server/src';

const tmpDirs: string[] = [];
const CLASS_SEPARATOR = '#'.padEnd(99, '-');

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-static-fields-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setupProject(files: Record<string, string>): {
  dir: string;
  ws: WorkspaceManager;
  paths: Record<string, string>;
} {
  const parent = tmpDir();
  const dir = path.join(parent, 'project');
  const cfg = path.join(parent, 'cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(cfg, { recursive: true });
  const paths: Record<string, string> = {};
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    paths[name] = full;
  }
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  const ws = new WorkspaceManager([dir], loaded.snapshot);
  return { dir, ws, paths };
}

function uriOf(file: string): string {
  return pathToFileURL(fs.realpathSync(file)).href;
}

function posOf(file: string, needle: string, occurrence = 0, delta = 0) {
  const text = fs.readFileSync(file, 'utf8');
  let index = -1;
  for (let i = 0; i <= occurrence; i++) {
    index = text.indexOf(needle, index + 1);
    if (index < 0) throw new Error(`needle not found: ${needle}`);
  }
  return offsetToPosition(text, index + delta);
}

function hoverText(
  ws: WorkspaceManager,
  file: string,
  needle: string,
  occurrence = 0,
  delta = 0,
): string | undefined {
  const hover = getHover(ws, uriOf(file), posOf(file, needle, occurrence, delta));
  if (!hover) return undefined;
  return typeof hover.contents === 'string' ? hover.contents : hover.contents.value;
}

function requireRenameChanges(
  result: ReturnType<typeof getRenameEdits>,
): Record<string, TextEdit[]> {
  expect('error' in result).toBe(false);
  if ('error' in result) throw new Error(result.error);
  return result.edit.changes ?? {};
}

function rangeText(text: string, range: Range): string {
  return text.slice(
    positionToOffset(text, range.start),
    positionToOffset(text, range.end),
  );
}

function applyRenameResult(
  ws: WorkspaceManager,
  result: ReturnType<typeof getRenameEdits>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const [uri, edits] of Object.entries(requireRenameChanges(result))) {
    const target = ws.findFileByUri(uri)!;
    let text = target.text;
    const sorted = [...edits].sort(
      (left, right) =>
        positionToOffset(text, right.range.start) -
        positionToOffset(text, left.range.start),
    );
    for (const edit of sorted) {
      const start = positionToOffset(text, edit.range.start);
      const end = positionToOffset(text, edit.range.end);
      text = `${text.slice(0, start)}${edit.newText}${text.slice(end)}`;
    }
    out.set(uri, text);
  }
  return out;
}

function completionLabels(
  ws: WorkspaceManager,
  file: string,
  needle: string,
  endOffset = needle.length,
): string[] {
  const text = fs.readFileSync(file, 'utf8');
  const index = text.indexOf(needle);
  if (index < 0) throw new Error(`needle not found: ${needle}`);
  return getCompletions(ws, uriOf(file), offsetToPosition(text, index + endOffset)).map(
    (item) => item.label,
  );
}

function decodeTokens(fileText: string, data: number[]) {
  const lines = fileText.split('\n');
  const result: Array<{ line: number; type: string; modifiers: string[]; text: string }> = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i < data.length; i += 5) {
    const deltaLine = data[i]!;
    const deltaStart = data[i + 1]!;
    const length = data[i + 2]!;
    const typeIndex = data[i + 3]!;
    const mask = data[i + 4]!;
    line += deltaLine;
    character = deltaLine === 0 ? character + deltaStart : deltaStart;
    result.push({
      line,
      type: SEMANTIC_TOKEN_TYPES[typeIndex]!,
      modifiers: SEMANTIC_TOKEN_MODIFIERS.filter((_, idx) => mask & (1 << idx)),
      text: lines[line]!.slice(character, character + length),
    });
  }
  return result;
}

describe('static fields', () => {
  it('resolves builtin catalog fields: hover, completion, references and semantic tokens', () => {
    const { ws, paths } = setupProject({
      'main.p': [
        '@main[]',
        '  $result[${apus/crypto:versions}]',
        '  $gost[${apus/crypto:versions.gostAvailable}]',
        '  $versions[${apus/crypto:versions}]',
        '',
      ].join('\n'),
      'other.p': ['@main[]', '  ${apus/crypto:versions}', ''].join('\n'),
      'types.p': [
        '@CLASS',
        'StaticType',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $lValue[${apus/crypto:versions.gostAvailable}]',
        '',
        '  $result[$lValue]',
        '',
      ].join('\n'),
    });
    const main = paths['main.p']!;
    const other = paths['other.p']!;
    const fieldHover = hoverText(ws, main, 'versions');
    expect(fieldHover).toContain('hash');
    expect(fieldHover).toContain('static field');
    const keyHover = hoverText(ws, main, 'gostAvailable');
    expect(keyHover).toContain('bool');
    expect(hoverText(ws, paths['types.p']!, '$lValue', 1, 1)).toContain('bool');
    expect(completionLabels(ws, main, '${apus/crypto:')).toContain('versions');
    expect(completionLabels(ws, main, '${apus/crypto:versions.')).toEqual(
      expect.arrayContaining(['gostAvailable', 'gostEngine', 'openssl']),
    );
    const refs = getReferences(ws, uriOf(main), posOf(main, 'versions'), true);
    expect(refs).toHaveLength(5);
    expect(getDefinition(ws, uriOf(main), posOf(main, 'versions'))).toEqual([]);
    expect(getPrepareRename(ws, uriOf(main), posOf(main, 'versions'))).toBeNull();
    expect(
      getRenameEdits(ws, uriOf(main), posOf(main, 'versions'), 'renamed'),
    ).toMatchObject({ error: expect.any(String) });
    const uri = uriOf(main);
    const { file, project } = ws.locate(uri);
    expect(file && project).toBeTruthy();
    const data = computeSemanticTokens(file!, project!, ws.getSnapshot());
    const tokens = decodeTokens(file!.text, data);
    expect(tokens.find((t) => t.text === 'apus/crypto' && t.type === 'class')).toBeUndefined();
    expect(
      tokens.find((t) => t.text === 'apus/crypto' && t.type === 'variable'),
    ).toBeDefined();
    const versions = tokens.find((t) => t.text === 'versions');
    expect(versions).toMatchObject({ type: 'property' });
    expect(versions?.modifiers).not.toContain('static');
    expect(versions?.modifiers).not.toContain('defaultLibrary');
    expect(
      tokens.find((t) => t.text === 'gostAvailable' && t.type === 'property'),
    ).toBeDefined();
    expect(getReferences(ws, uriOf(other), posOf(other, 'versions'), true)).toHaveLength(5);
  });

  it('offers dynamic fields for open classes and hides dynamic placeholders', () => {
    const { ws, paths } = setupProject({
      'main.p': ['@main[]', '  $f[${form:fields}]', '  $f2[${form:nameless}]', ''].join('\n'),
    });
    const main = paths['main.p']!;
    expect(completionLabels(ws, main, '${form:')).toEqual(
      expect.arrayContaining(['fields', 'nameless', 'qtail', 'imap']),
    );
    expect(completionLabels(ws, main, '${form:')).not.toContain('field');
    expect(hoverText(ws, main, 'fields')).toContain('hash with all form fields');
  });

  it('resolves project static fields, BASE, inheritance, hover, definition, references and rename', () => {
    const { ws, paths } = setupProject({
      'classes.p': [
        '@CLASS',
        'Parent',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@GET_shared[]',
        '## Общее свойство.',
        '  $result[shared]',
        '',
        CLASS_SEPARATOR,
        '',
        '@CLASS',
        'Child',
        '',
        '@BASE',
        'Parent',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@init[]',
        '  $Child:assigned[42]',
        '  $Child:hashField[^hash::create[$.a[1]]]',
        '',
        '@run[]',
        '  $self.assigned[1]',
        '  $self.shared[2]',
        '',
        '  $result[$Child:assigned]',
        '  $result2[${Child:assigned}]',
        '  $result3[${BASE:shared}]',
        '  $result6[$Child:shared]',
        '  $result4[$CLASS.assigned]',
        '  $result5[$Child:hashField.a]',
        '',
      ].join('\n'),
      'complete.p': [
        '@CLASS',
        'CompParent',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@GET_shared[]',
        '  $result[ok]',
        '',
        CLASS_SEPARATOR,
        '',
        '@CLASS',
        'CompChild',
        '',
        '@BASE',
        'CompParent',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@init[]',
        '  $CompChild:assigned[42]',
        '',
        '@run[]',
        '  $CompChild:',
        '  ${CompChild:',
        '  $BASE:',
        '',
      ].join('\n'),
    });
    const file = paths['classes.p']!;
    const uri = uriOf(file);
    const { file: indexed, project } = ws.locate(uri);
    expect(indexed && project).toBeTruthy();
    const diagnostics = collectDiagnostics({
      file: indexed!,
      project: project!,
      rules: DEFAULT_DIAGNOSTIC_RULES,
    });
    expect(diagnostics.map((d) => d.code)).not.toContain('undefined-local');
    expect(diagnostics.map((d) => d.code)).not.toContain('implicit-self-field');
    expect(hoverText(ws, file, '$Child:assigned', 1, 7)).toContain('int');
    expect(hoverText(ws, file, '$Child:assigned', 1, 7)).toContain('статическое поле');
    expect(hoverText(ws, file, '$Child:shared', 0, 7)).toContain('свойство');
    expect(hoverText(ws, file, 'BASE:shared', 0, 5)).toContain('свойство');
    expect(hoverText(ws, file, '$Child:hashField', 0, 7)).toContain('hash');
    expect(hoverText(ws, file, 'hashField.a', 0, 10)).toContain('int');
    const complete = paths['complete.p']!;
    expect(completionLabels(ws, complete, '$CompChild:')).toEqual(
      expect.arrayContaining(['assigned', 'shared']),
    );
    expect(completionLabels(ws, complete, '${CompChild:')).toEqual(
      expect.arrayContaining(['assigned', 'shared']),
    );
    expect(completionLabels(ws, complete, '$BASE:')).toContain('shared');
    const assignedDefinition = getDefinition(ws, uri, posOf(file, '$Child:assigned', 0, 7));
    expect(assignedDefinition).toHaveLength(1);
    const assignmentOffset = fs.readFileSync(file, 'utf8').indexOf('assigned[42]');
    expect(assignedDefinition[0]?.range.start).toEqual(
      offsetToPosition(fs.readFileSync(file, 'utf8'), assignmentOffset),
    );
    const sharedDefinition = getDefinition(ws, uri, posOf(file, '$Child:shared', 0, 7));
    expect(sharedDefinition).toHaveLength(1);
    const baseSharedDefinition = getDefinition(ws, uri, posOf(file, 'BASE:shared', 0, 5));
    expect(baseSharedDefinition[0]?.range.start).toEqual(
      offsetToPosition(fs.readFileSync(file, 'utf8'), fs.readFileSync(file, 'utf8').indexOf('GET_shared')),
    );
    const classAssignedDefinition = getDefinition(
      ws,
      uri,
      posOf(file, '$CLASS.assigned', 0, 7),
    );
    expect(classAssignedDefinition).toHaveLength(1);
    const refs = getReferences(ws, uri, posOf(file, '$Child:assigned', 1, 7), true);
    const texts = refs.map((loc) => {
      const target = ws.locate(loc.uri).file!;
      return target.text.slice(
        positionToOffset(target.text, loc.range.start),
        positionToOffset(target.text, loc.range.end),
      );
    });
    expect(texts.filter((text) => text === 'assigned').length).toBe(4);
    expect(refs.length).toBe(4);
    const rename = getRenameEdits(ws, uri, posOf(file, '$Child:assigned', 0, 7), 'renamedValue');
    expect(rename).toHaveProperty('edit');
    const edit = (rename as { edit: { changes?: Record<string, unknown[]> } }).edit;
    const edits = edit.changes?.[uri] ?? [];
    expect(edits).toHaveLength(4);
    const allText = JSON.stringify(edit);
    expect(allText).toContain('renamedValue');
  });

  it('renames a property with GET_ together with static, BASE, CLASS and instance references', () => {
    const { ws, paths } = setupProject({
      'classes.p': [
        '@CLASS',
        'Parent',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@GET_shared[]',
        '  $result[shared]',
        '',
        CLASS_SEPARATOR,
        '',
        '@CLASS',
        'Child',
        '',
        '@BASE',
        'Parent',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $self.shared[1]',
        '',
        '  $result[$Child:shared]',
        '  $result2[${BASE:shared}]',
        '  $result3[$CLASS.shared]',
        '',
      ].join('\n'),
    });
    const file = paths['classes.p']!;
    const uri = uriOf(file);
    const hover = hoverText(ws, file, '$Child:shared', 0, 7);
    expect(hover).toContain('@GET_shared');
    const rename = getRenameEdits(ws, uri, posOf(file, '$Child:shared', 0, 7), 'value');
    expect(rename).toHaveProperty('edit');
    const edits = (rename as { edit: { changes?: Record<string, Array<{ newText: string }>> } }).edit
      .changes?.[uri] ?? [];
    expect(edits.filter((edit) => edit.newText === 'GET_value')).toHaveLength(1);
    expect(edits.filter((edit) => edit.newText === 'value').length).toBeGreaterThanOrEqual(4);
    const refs = getReferences(ws, uri, posOf(file, '$Child:shared', 0, 7), true);
    expect(refs.length).toBeGreaterThanOrEqual(5);
  });

  it('serves static-field definition, hover and completion without variable index or file scans', () => {
    const { ws, paths } = setupProject({
      'main.p': [
        '@CLASS',
        'Guard',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@init[]',
        '  $Guard:value[1]',
        '',
        '@run[]',
        '  $field[1]',
        '  $result[$Guard:value]',
        '  $result2[$Guard:$field]',
        '  ${apus/crypto:',
        '',
      ].join('\n'),
    });
    const file = paths['main.p']!;
    const uri = uriOf(file);
    const { project } = ws.locate(uri);
    const getFiles = vi.spyOn(project!, 'getFiles');
    const resolveVariable = vi.spyOn(project!, 'resolveVariablePropertySegment');
    expect(hoverText(ws, file, '$Guard:value', 1, 7)).toContain('int');
    expect(getDefinition(ws, uri, posOf(file, '$Guard:value', 1, 7))).toHaveLength(1);
    expect(hoverText(ws, file, '$Guard:$field', 0, 2)).toContain('@CLASS Guard');
    expect(getDefinition(ws, uri, posOf(file, '$Guard:$field', 0, 2))).toHaveLength(1);
    expect(completionLabels(ws, file, '${apus/crypto:')).toContain('versions');
    expect(getFiles).not.toHaveBeenCalled();
    expect(resolveVariable).not.toHaveBeenCalled();
    expect(hoverText(ws, file, '$Guard:$field', 0, 9)).toContain('локальная переменная');
  });

  it('invalidates static assignment and type indexes on a structural edit', async () => {
    const { ws, paths } = setupProject({
      'main.p': [
        '@CLASS',
        'Mutable',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@init[]',
        '  $Mutable:value[1]',
        '',
        '@run[]',
        '  $result[$Mutable:value]',
        '',
      ].join('\n'),
    });
    const file = paths['main.p']!;
    const uri = uriOf(file);
    const { project } = ws.locate(uri);
    expect(hoverText(ws, file, '$Mutable:value', 1, 9)).toContain('int');
    const original = fs.readFileSync(file, 'utf8');
    const edited = original.replace('$Mutable:value[1]', '$Mutable:value("text")');
    await ws.updateOpenDocumentAsync(uri, edited, parse(edited, { file }));
    expect(project!.getStats().metadataRebuilds).toBeGreaterThan(0);
    expect(hoverText(ws, file, '$Mutable:value', 1, 9)).toContain('string');
    expect(getDefinition(ws, uri, posOf(file, '$Mutable:value', 1, 9))).toHaveLength(1);
    await ws.refreshMetadataAsync();
    expect(hoverText(ws, file, '$Mutable:value', 1, 9)).toContain('string');
  });

  it('keeps incremental static field results equal to a full metadata refresh', async () => {
    const { ws, paths } = setupProject({
      'main.p': [
        '@CLASS',
        'Mutable',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@init[]',
        '  $Mutable:value[1]',
        '  $Mutable:hash[^hash::create[$.key[1]]]',
        '  $Mutable:squareHash[$.squareKey[1]]',
        '',
        '@run[]',
        '  $result[$Mutable:value]',
        '  $result2[$Mutable:hash.key]',
        '  $result3[$Mutable:squareHash.squareKey]',
        '',
      ].join('\n'),
    });
    const file = paths['main.p']!;
    const uri = uriOf(file);
    const { project } = ws.locate(uri);
    const currentText = () => ws.locate(uri).file?.text ?? fs.readFileSync(file, 'utf8');
    const positionIn = (text: string, needle: string, occurrence = 0, delta = 0) => {
      let index = -1;
      for (let i = 0; i <= occurrence; i++) {
        index = text.indexOf(needle, index + 1);
        if (index < 0) throw new Error(`needle not found: ${needle}`);
      }
      return offsetToPosition(text, index + delta);
    };
    const hashDeclaration = (needle: string) => {
      const indexed = ws.locate(uri).file!;
      const keyOffset = indexed.text.indexOf(needle) + 2;
      return project!.findHashKeyDeclarationAt(indexed, keyOffset);
    };
    const queries = () => {
      const text = currentText();
      return {
        valueHover: hoverTextAt(text, '$Mutable:value', 1, 9),
        hashHover: hoverTextAt(text, '$Mutable:hash.key', 0, 15),
        valueDefinition: getDefinition(ws, uri, positionIn(text, '$Mutable:value', 1, 9)),
        valueReferences: getReferences(
          ws,
          uri,
          positionIn(text, '$Mutable:value', 1, 9),
          true,
        ),
        hashDefinition: getDefinition(ws, uri, positionIn(text, '$Mutable:hash.key', 0, 15)),
        hashDeclaration: hashDeclaration('$.key')?.range ?? null,
        squareHashHover: hoverTextAt(text, '$Mutable:squareHash.squareKey', 0, 24),
        squareHashDefinition: getDefinition(
          ws,
          uri,
          positionIn(text, '$Mutable:squareHash.squareKey', 0, 24),
        ),
        squareHashDeclaration: hashDeclaration('$.squareKey')?.range ?? null,
      };
    };
    const hoverTextAt = (text: string, needle: string, occurrence: number, delta: number) => {
      const hover = getHover(ws, uri, positionIn(text, needle, occurrence, delta));
      if (!hover) return undefined;
      return typeof hover.contents === 'string' ? hover.contents : hover.contents.value;
    };
    expect(hoverTextAt(currentText(), '$Mutable:value', 1, 9)).toContain('int');
    expect(hoverTextAt(currentText(), '$Mutable:hash.key', 0, 15)).toContain('int');
    expect(hashDeclaration('$.key')).toBeDefined();
    expect(hashDeclaration('$.squareKey')).toBeDefined();
    expect(hoverTextAt(currentText(), '$Mutable:squareHash.squareKey', 0, 24)).toContain('int');

    const original = fs.readFileSync(file, 'utf8');
    const shifted = original.replace('@CLASS\nMutable\n', '@CLASS\nMutable\n# shifted\n');
    const rebuildsBeforeShift = project!.getStats().metadataRebuilds;
    await ws.updateOpenDocumentAsync(
      uri,
      shifted,
      parse(shifted, { file }),
      undefined,
      false,
    );
    expect(project!.getStats().metadataRebuilds).toBe(rebuildsBeforeShift);
    const incrementalShift = queries();
    expect(
      shifted.slice(
        hashDeclaration('$.key')!.range!.start,
        hashDeclaration('$.key')!.range!.end,
      ),
    ).toBe('key');
    expect(
      shifted.slice(
        hashDeclaration('$.squareKey')!.range!.start,
        hashDeclaration('$.squareKey')!.range!.end,
      ),
    ).toBe('squareKey');
    await ws.refreshMetadataAsync();
    expect(queries()).toEqual(incrementalShift);

    const retypedHash = shifted.replace(
      '$Mutable:squareHash[$.squareKey[1]]',
      '$Mutable:squareHash[$.squareKey("text")]',
    );
    await ws.updateOpenDocumentAsync(
      uri,
      retypedHash,
      parse(retypedHash, { file }),
      undefined,
      false,
    );
    expect(project!.getStats().metadataRebuilds).toBeGreaterThan(rebuildsBeforeShift);
    expect(
      hoverTextAt(currentText(), '$Mutable:squareHash.squareKey', 0, 24),
    ).toContain('string');
    await ws.refreshMetadataAsync();
    expect(
      hoverTextAt(currentText(), '$Mutable:squareHash.squareKey', 0, 24),
    ).toContain('string');

    const retyped = retypedHash.replace('$Mutable:value[1]', '$Mutable:value("text")');
    await ws.updateOpenDocumentAsync(
      uri,
      retyped,
      parse(retyped, { file }),
      undefined,
      false,
    );
    expect(project!.getStats().metadataRebuilds).toBeGreaterThan(rebuildsBeforeShift);
    expect(hoverTextAt(currentText(), '$Mutable:value', 1, 9)).toContain('string');
    const incrementalRetype = queries();
    await ws.refreshMetadataAsync();
    expect(queries()).toEqual(incrementalRetype);
  });

  it('completes static field paths inside braces and not after the closing brace', () => {
    const { ws, paths } = setupProject({
      'classes.p': [
        '@CLASS',
        'Nested',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@init[]',
        '  $Nested:cfg[^hash::create[$.group[^hash::create[$.name[ok]]]]]',
        '',
        '@run[]',
        '  $probe[${Nested:cfg.group.}]',
        '  $probe2[${Nested:cfg}.]',
        '',
      ].join('\n'),
    });
    const file = paths['classes.p']!;
    expect(completionLabels(ws, file, '${Nested:cfg.group.')).toContain('name');
    expect(completionLabels(ws, file, '${Nested:cfg}.')).not.toContain('group');
  });

  it('resolves static fields from mixins and braced ${CLASS.field}', () => {
    const { ws, paths } = setupProject({
      'classes.p': [
        '@CLASS',
        'pfChainMixin',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@GET_mixed[]',
        '  $result[mixed]',
        '',
        '@init[]',
        '  $pfChainMixin:mixedAssigned[7]',
        '',
        CLASS_SEPARATOR,
        '',
        '@CLASS',
        'Host',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^pfChainMixin:mixin[$self]',
        '',
        '@run[]',
        '  $result[$Host:mixed]',
        '  $result2[${CLASS.mixedAssigned}]',
        '  $Host:',
        '',
      ].join('\n'),
    });
    const file = paths['classes.p']!;
    const uri = uriOf(file);
    expect(hoverText(ws, file, '$Host:mixed', 0, 7)).toContain('@GET_mixed');
    expect(hoverText(ws, file, '${CLASS.mixedAssigned}', 0, 9)).toContain('int');
    const mixedDefinition = getDefinition(ws, uri, posOf(file, '$Host:mixed', 0, 7));
    expect(mixedDefinition[0]?.range.start).toEqual(
      offsetToPosition(fs.readFileSync(file, 'utf8'), fs.readFileSync(file, 'utf8').indexOf('GET_mixed')),
    );
    const assignedDefinition = getDefinition(
      ws,
      uri,
      posOf(file, '${CLASS.mixedAssigned}', 0, 9),
    );
    expect(assignedDefinition).toHaveLength(1);
    expect(completionLabels(ws, file, '$Host:')).toEqual(
      expect.arrayContaining(['mixed', 'mixedAssigned']),
    );
  });

  it('keeps base variable/property tokens for ${Class:field}, $Class:field and $CLASS.field', () => {
    const { ws, paths } = setupProject({
      'classes.p': [
        '@CLASS',
        'Holder',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@init[]',
        '  $Holder:field[1]',
        '',
        '@run[]',
        '  $result[${Holder:field}]',
        '  $result2[$CLASS.field]',
        '',
      ].join('\n'),
    });
    const file = paths['classes.p']!;
    const uri = uriOf(file);
    const { file: indexed, project } = ws.locate(uri);
    const tokens = decodeTokens(
      indexed!.text,
      computeSemanticTokens(indexed!, project!, ws.getSnapshot()),
    );
    expect(tokens.filter((token) => token.text === 'Holder' && token.type === 'class')).toHaveLength(1);
    expect(tokens.some((token) => token.text === 'Holder' && token.type === 'variable')).toBe(true);
    expect(tokens.filter((token) => token.text === 'field' && token.type === 'property')).toHaveLength(3);
    expect(tokens.some((token) => token.text === 'CLASS' && token.type === 'variable')).toBe(true);
    expect(tokens.some((token) => token.text === 'CLASS' && token.type === 'class')).toBe(false);
    const modifiedStaticFields = tokens.filter(
      (token) =>
        token.text === 'field' &&
        token.type === 'property' &&
        (token.modifiers.includes('static') || token.modifiers.includes('defaultLibrary')),
    );
    expect(modifiedStaticFields).toEqual([]);
  });

  it('does not apply class/static/defaultLibrary tokens to static field accesses or calls', () => {
    const { ws, paths } = setupProject({
      'main.p': [
        '@main[]',
        '  $request:document-root',
        '  ${apus/crypto:versions}',
        '  $result[$request:document-root]',
        '  ^request:post-charset.lower[]',
        '  ^response:charset.lower[]',
        '  ^request:document-root.match[foo]',
        '  ^env:PARSER_VERSION.match[foo]',
        '  ^math:PI.mul(2)',
        '  ^xnode:ELEMENT_NODE.inc[]',
        '  ^form:fields.foreach[]',
        '  ^status:log-filename.replace[x;y]',
        '  ^Holder:field.path.lower[]',
        '  ^MAIN:MIME-TYPES.locate[]',
        '',
      ].join('\n'),
    });
    const file = paths['main.p']!;
    const uri = uriOf(file);
    const { file: indexed, project } = ws.locate(uri);
    const tokens = decodeTokens(
      indexed!.text,
      computeSemanticTokens(indexed!, project!, ws.getSnapshot()),
    );
    const lineTokens = (line: number) =>
      tokens.filter((token) => token.line === line).map((token) => [token.type, token.text]);
    expect(lineTokens(1)).toEqual([
      ['variable', 'request'],
      ['property', 'document-root'],
    ]);
    expect(lineTokens(2)).toEqual([
      ['variable', 'apus/crypto'],
      ['property', 'versions'],
    ]);
    expect(lineTokens(3)).toEqual([
      ['variable', 'result'],
      ['variable', 'request'],
      ['property', 'document-root'],
    ]);
    expect(lineTokens(4)).toEqual([
      ['variable', 'request'],
      ['property', 'post-charset'],
      ['method', 'lower'],
    ]);
    expect(lineTokens(5)).toEqual([
      ['variable', 'response'],
      ['property', 'charset'],
      ['method', 'lower'],
    ]);
    expect(lineTokens(6)).toEqual([
      ['variable', 'request'],
      ['property', 'document-root'],
      ['method', 'match'],
    ]);
    expect(lineTokens(7)).toEqual([
      ['variable', 'env'],
      ['property', 'PARSER_VERSION'],
      ['method', 'match'],
    ]);
    expect(lineTokens(8)).toEqual([
      ['variable', 'math'],
      ['property', 'PI'],
      ['method', 'mul'],
    ]);
    expect(lineTokens(9)).toEqual([
      ['variable', 'xnode'],
      ['property', 'ELEMENT_NODE'],
      ['method', 'inc'],
    ]);
    expect(lineTokens(10)).toEqual([
      ['variable', 'form'],
      ['property', 'fields'],
      ['method', 'foreach'],
    ]);
    expect(lineTokens(11)).toEqual([
      ['variable', 'status'],
      ['property', 'log-filename'],
      ['method', 'replace'],
    ]);
    expect(lineTokens(12)).toEqual([
      ['variable', 'Holder'],
      ['property', 'field'],
      ['property', 'path'],
      ['method', 'lower'],
    ]);
    expect(lineTokens(13)).toEqual([
      ['variable', 'MAIN'],
      ['property', 'MIME-TYPES'],
      ['method', 'locate'],
    ]);
    expect(
      tokens.some(
        (token) =>
          token.type === 'class' ||
          token.modifiers.includes('static') ||
          token.modifiers.includes('defaultLibrary'),
      ),
    ).toBe(false);
  });

  it('resolves methods, signatures, completion and rename on static field values', () => {
    const { ws, paths } = setupProject({
      'classes.p': [
        '@CLASS',
        'Box',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@lower[]',
        '  $result[lower]',
        '',
        '@consume[aOptions]',
        '## aOptions.benchOption — benchmark option.',
        '  $aOptions.benchOption',
        '  $result[ok]',
        '',
        CLASS_SEPARATOR,
        '',
        '@CLASS',
        'Holder',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@init[]',
        '  $Holder:box[^Box::create[]]',
        '  $Holder:text["Hello"]',
        '  $Holder:nested[^hash::create[$.box[^Box::create[]]]]',
        '',
        '@run[]',
        '  ^Holder:box.lower[]',
        '  ^Holder:nested.box.lower[]',
        '  ^Holder:text.lower[]',
        '  ^Holder:box.consume[$.benchOptio[1]]',
        '',
      ].join('\n'),
    });
    const file = paths['classes.p']!;
    const uri = uriOf(file);
    const text = fs.readFileSync(file, 'utf8');
    const lowerPrefix = '^Holder:box.'.length;
    expect(hoverText(ws, file, '^Holder:box.lower', 0, '^Holder:'.length)).toContain('Box');
    expect(hoverText(ws, file, '^Holder:box.lower', 0, lowerPrefix)).toContain('lower');
    expect(
      hoverText(ws, file, '^Holder:nested.box.lower', 0, '^Holder:nested.box.'.length),
    ).toContain('lower');
    const fieldDefinition = getDefinition(
      ws,
      uri,
      posOf(file, '^Holder:box.lower', 0, '^Holder:'.length),
    );
    expect(fieldDefinition).toHaveLength(1);
    expect(fieldDefinition[0]?.range.start).toEqual(
      offsetToPosition(
        text,
        text.indexOf('$Holder:box[^Box::create[]]') + '$Holder:'.length,
      ),
    );
    const fieldRefs = getReferences(
      ws,
      uri,
      posOf(file, '^Holder:box.lower', 0, '^Holder:'.length),
      true,
    );
    expect(fieldRefs.length).toBeGreaterThanOrEqual(2);
    const fieldRename = getRenameEdits(
      ws,
      uri,
      posOf(file, '^Holder:box.lower', 0, '^Holder:'.length),
      'renamedBox',
    );
    expect(fieldRename).toHaveProperty('edit');
    const fieldEdits =
      (
        fieldRename as {
          edit: { changes?: Record<string, Array<{ newText: string }>> };
        }
      ).edit.changes?.[uri] ?? [];
    expect(fieldEdits.filter((edit) => edit.newText === 'renamedBox').length).toBeGreaterThanOrEqual(
      2,
    );
    const definition = getDefinition(ws, uri, posOf(file, '^Holder:box.lower', 0, lowerPrefix));
    expect(definition).toHaveLength(1);
    expect(definition[0]?.range.start).toEqual(
      offsetToPosition(text, text.indexOf('@lower[]') + 1),
    );
    const refs = getReferences(ws, uri, posOf(file, '^Holder:box.lower', 0, lowerPrefix), true);
    expect(refs.length).toBeGreaterThanOrEqual(3);
    const rename = getRenameEdits(
      ws,
      uri,
      posOf(file, '^Holder:box.lower', 0, lowerPrefix),
      'renamed',
    );
    expect(rename).toHaveProperty('edit');
    const edits =
      (rename as { edit: { changes?: Record<string, Array<{ newText: string }>> } }).edit.changes?.[
        uri
      ] ?? [];
    expect(edits.filter((edit) => edit.newText === 'renamed').length).toBeGreaterThanOrEqual(3);
    const signaturePosition = posOf(
      file,
      '^Holder:box.lower[]',
      0,
      '^Holder:box.lower['.length,
    );
    const signature = getSignatureHelp(ws, uri, signaturePosition);
    expect(signature?.signatures[0]?.label).toContain('lower');
    expect(completionLabels(ws, file, '^Holder:box.')).toContain('lower');
    const textPrefix = '^Holder:text.'.length;
    expect(hoverText(ws, file, '^Holder:text.lower', 0, textPrefix)).toContain('lower');
    expect(completionLabels(ws, file, '^Holder:text.')).toContain('lower');
    const textSignature = getSignatureHelp(
      ws,
      uri,
      posOf(file, '^Holder:text.lower[]', 0, '^Holder:text.lower['.length),
    );
    expect(textSignature?.signatures[0]?.label).toContain('lower');
    const { file: indexed, project } = ws.locate(uri);
    const diagnostics = collectDiagnostics({
      file: indexed!,
      project: project!,
      rules: DEFAULT_DIAGNOSTIC_RULES,
    });
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'option-key',
          data: { suggestion: 'benchOption' },
        }),
      ]),
    );
  });
  it('navigates dynamic static fields without resolving them as literal fields', () => {
    const { ws, paths } = setupProject({
      'classes.p': [
        '@CLASS',
        'Holder',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@init[]',
        '  $Holder:field[1]',
        '',
        '@run[]',
        '  $field[name]',
        '  $result[$Holder:$field]',
        '  $result2[$Holder:field]',
        '  $result3[$Holder:$field.sub]',
        '  $result4[$Holder:$field[x]]',
        '  $result5[$Holder:$field:seg]',
        '  $result6[$Holder:$field.$b]',
        '',
      ].join('\n'),
    });
    const file = paths['classes.p']!;
    const uri = uriOf(file);
    const text = fs.readFileSync(file, 'utf8');
    expect(hoverText(ws, file, '$Holder:$field', 0, 2)).toContain('@CLASS Holder');
    expect(hoverText(ws, file, '$Holder:$field', 0, 9)).toContain('локальная переменная');
    expect(hoverText(ws, file, '$Holder:$field.sub', 0, 16)).toBeUndefined();

    const classDef = getDefinition(ws, uri, posOf(file, '$Holder:$field', 0, 2));
    expect(classDef).toHaveLength(1);
    expect(classDef[0]?.range.start).toEqual({ line: 1, character: 0 });
    const classRefs = getReferences(ws, uri, posOf(file, '$Holder:$field', 0, 2), true);
    expect(classRefs.map((location) => location.range.start.line)).toEqual(
      expect.arrayContaining([1, 7, 11, 12, 13, 14, 15, 16]),
    );
    const renameClass = getRenameEdits(ws, uri, posOf(file, '$Holder:$field', 0, 2), 'Renamed');
    expect(renameClass).toHaveProperty('edit');
    const classEdits =
      (renameClass as { edit: { changes?: Record<string, Array<{ range: import('vscode-languageserver/node').Range }>> } })
        .edit.changes?.[uri] ?? [];
    expect(classEdits.length).toBeGreaterThanOrEqual(8);
    for (const edit of classEdits) {
      const start = positionToOffset(text, edit.range.start);
      const end = positionToOffset(text, edit.range.end);
      expect(text.slice(start, end)).toBe('Holder');
    }

    const fieldDef = getDefinition(ws, uri, posOf(file, '$Holder:$field', 0, 9));
    expect(fieldDef).toHaveLength(1);
    expect(fieldDef[0]?.range.start.line).toBe(10);
    const fieldRefs = getReferences(ws, uri, posOf(file, '$Holder:$field', 0, 9), true);
    expect(fieldRefs.map((location) => location.range.start.line)).toEqual([10, 11, 13, 14, 15, 16]);
    const renameField = getRenameEdits(ws, uri, posOf(file, '$Holder:$field', 0, 9), 'newField');
    expect(renameField).toHaveProperty('edit');
    const fieldEdits =
      (renameField as { edit: { changes?: Record<string, Array<{ range: import('vscode-languageserver/node').Range }>> } })
        .edit.changes?.[uri] ?? [];
    expect(fieldEdits).toHaveLength(6);
    for (const edit of fieldEdits) {
      const start = positionToOffset(text, edit.range.start);
      const end = positionToOffset(text, edit.range.end);
      expect(text.slice(start, end)).toBe('field');
    }

    expect(hoverText(ws, file, '$Holder:field', 0, 9)).toContain('статическое поле');
    const literalRefs = getReferences(ws, uri, posOf(file, '$Holder:field', 0, 9), true);
    expect(literalRefs.map((location) => location.range.start.line)).toEqual([7, 12]);
    const renameLiteral = getRenameEdits(ws, uri, posOf(file, '$Holder:field', 0, 9), 'renamedField');
    const literalEdits =
      (renameLiteral as { edit: { changes?: Record<string, Array<{ range: import('vscode-languageserver/node').Range }>> } })
        .edit.changes?.[uri] ?? [];
    expect(literalEdits).toHaveLength(2);
    for (const edit of literalEdits) {
      const start = positionToOffset(text, edit.range.start);
      const end = positionToOffset(text, edit.range.end);
      expect(text.slice(start, end)).toBe('field');
    }
    expect(getDefinition(ws, uri, posOf(file, '$Holder:$field.sub', 0, 16))).toEqual([]);
    expect(getReferences(ws, uri, posOf(file, '$Holder:$field.sub', 0, 16), true)).toEqual([]);

    const { file: indexed, project } = ws.locate(uri);
    const tokens = decodeTokens(
      indexed!.text,
      computeSemanticTokens(indexed!, project!, ws.getSnapshot()),
    );
    const dynamicLine = tokens.filter((token) => token.line === 11 && token.text === 'field');
    expect(dynamicLine).toEqual([
      expect.objectContaining({ type: 'variable' }),
    ]);
    const dynamicClass = tokens.filter((token) => token.line === 11 && token.text === 'Holder');
    expect(dynamicClass).toEqual([expect.objectContaining({ type: 'variable' })]);
    expect(
      tokens.some(
        (token) =>
          token.line === 11 &&
          token.text === 'field' &&
          (token.modifiers.includes('static') || token.modifiers.includes('defaultLibrary')),
      ),
    ).toBe(false);
  });

  it('keeps dynamic property writes on the outer hash and renames the key variable', () => {
    const { ws, paths } = setupProject({
      'classes.p': [
        '@CLASS',
        'Values',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $key[name]',
        '  $hash[^hash::create[]]',
        '  $hash.$key[value]',
        '  $result[$hash]',
        '',
      ].join('\n'),
    });
    const file = paths['classes.p']!;
    const uri = uriOf(file);
    const text = fs.readFileSync(file, 'utf8');
    const { file: indexed, project } = ws.locate(uri);
    const hashWrite = indexed!.parse.symbols.variables.find(
      (variable) =>
        variable.rawName === 'hash' &&
        text.slice(variable.range.start, variable.range.end) === '$hash.$key[value]',
    )!;
    expect(hashWrite).toMatchObject({ kind: 'write', propertyChain: [] });
    const keyRead = indexed!.parse.symbols.variables.find(
      (variable) =>
        variable.rawName === 'key' &&
        text.slice(variable.range.start, variable.range.end) === '$key',
    )!;
    expect(keyRead.kind).toBe('read');
    expect(keyRead.propertyChain).toEqual([]);
    expect(hoverText(ws, file, '$hash.$key[value]', 0, 10)).toContain('локальная переменная');
    const refs = getReferences(ws, uri, posOf(file, '$hash.$key[value]', 0, 10), true);
    expect(refs.map((location) => location.range.start.line)).toEqual([7, 9]);
    const rename = getRenameEdits(ws, uri, posOf(file, '$hash.$key[value]', 0, 10), 'newKey');
    const edits =
      (rename as { edit: { changes?: Record<string, Array<{ range: import('vscode-languageserver/node').Range }>> } })
        .edit.changes?.[uri] ?? [];
    expect(edits).toHaveLength(2);
    for (const edit of edits) {
      const start = positionToOffset(text, edit.range.start);
      const end = positionToOffset(text, edit.range.end);
      expect(text.slice(start, end)).toBe('key');
    }
    const diagnostics = collectDiagnostics({
      file: indexed!,
      project: project!,
      rules: DEFAULT_DIAGNOSTIC_RULES,
    });
    expect(diagnostics.map((diagnostic) => diagnostic.code)).not.toContain('undefined-local');
  });
  it('renames exported fields from usage and static access and keeps plain hash keys', () => {
    const { ws, paths } = setupProject({
      'mixin.p': [
        '@CLASS',
        'Host',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^pfChainMixin:mixin[$self;$.exportFields[$.tenant[secret]]]',
        '',
        '@init[]',
        '  $self.secret[1]',
        '',
      ].join('\n'),
      'user.p': [
        '@USE',
        'mixin.p',
        '',
        '@CLASS',
        'User',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  $self.host[^Host::create[]]',
        '',
        '@run[]',
        '  $result[$self.host.tenant]',
        '  $result2[$Host:tenant]',
        '  $lHash[$.tenant[1]]',
        '',
      ].join('\n'),
    });
    const mixinFile = paths['mixin.p']!;
    const userFile = paths['user.p']!;
    const userUri = uriOf(userFile);
    const mixinUri = uriOf(mixinFile);
    const userText = fs.readFileSync(userFile, 'utf8');
    const tenantOffset = userText.indexOf('$self.host.tenant') + '$self.host.'.length;
    const tenantPosition = offsetToPosition(userText, tenantOffset);
    const editedTexts = (result: ReturnType<typeof getRenameEdits>) =>
      Object.values(requireRenameChanges(result))
        .flat()
        .map((edit) => edit.newText);

    const staticOffset = userText.indexOf('$Host:tenant') + '$Host:'.length;
    const staticPosition = offsetToPosition(userText, staticOffset);
    expect(getPrepareRename(ws, userUri, tenantPosition)).toEqual({
      range: {
        start: tenantPosition,
        end: offsetToPosition(userText, tenantOffset + 'tenant'.length),
      },
      placeholder: 'tenant',
    });
    const exportedRefs = getReferences(ws, userUri, tenantPosition, true);
    const exportedRefsFromStatic = getReferences(ws, userUri, staticPosition, true);
    const locationKeys = (locations: ReturnType<typeof getReferences>) =>
      locations
        .map(
          (location) =>
            `${location.uri}:${location.range.start.line}:${location.range.start.character}-${location.range.end.line}:${location.range.end.character}`,
        )
        .sort();
    expect(exportedRefs).toHaveLength(3);
    expect(locationKeys(exportedRefs)).toEqual(locationKeys(exportedRefsFromStatic));
    const mixinText = fs.readFileSync(mixinFile, 'utf8');
    expect(
      exportedRefs
        .map((location) => {
          const target = ws.findFileByUri(location.uri)!;
          const prefix = location.uri === mixinUri ? 'mixin' : 'user';
          return `${prefix}:${location.range.start.line}:${rangeText(target.text, location.range)}`;
        })
        .sort(),
    ).toEqual(
      [
        `mixin:${offsetToPosition(mixinText, mixinText.indexOf('$.tenant')).line}:$.tenant`,
        `user:${tenantPosition.line}:tenant`,
        `user:${staticPosition.line}:tenant`,
      ].sort(),
    );
    expect(getReferences(ws, userUri, tenantPosition, false)).toHaveLength(2);

    const declarationNameOffset = mixinText.indexOf('$.tenant') + '$.'.length;
    const declarationNameRange = {
      start: offsetToPosition(mixinText, declarationNameOffset),
      end: offsetToPosition(mixinText, declarationNameOffset + 'tenant'.length),
    };
    const declarationPosition = offsetToPosition(mixinText, declarationNameOffset + 1);
    expect(getPrepareRename(ws, mixinUri, declarationPosition)).toEqual({
      range: declarationNameRange,
      placeholder: 'tenant',
    });
    const declarationStart = offsetToPosition(mixinText, mixinText.indexOf('$.tenant'));
    const declarationEnd = offsetToPosition(
      mixinText,
      mixinText.indexOf('$.tenant') + '$.tenant'.length,
    );
    const declarationKey = `${mixinUri}:${declarationStart.line}:${declarationStart.character}-${declarationEnd.line}:${declarationEnd.character}`;
    expect(locationKeys(getReferences(ws, mixinUri, declarationPosition, true))).toEqual(
      locationKeys(exportedRefs),
    );
    expect(locationKeys(getReferences(ws, mixinUri, declarationPosition, false))).toEqual(
      locationKeys(exportedRefs).filter((key) => key !== declarationKey),
    );
    const hashKeyPosition = offsetToPosition(
      userText,
      userText.indexOf('$lHash[$.tenant') + '$lHash[$.'.length + 1,
    );
    const hashKeyRefs = getReferences(ws, userUri, hashKeyPosition, true);
    expect(hashKeyRefs).toHaveLength(1);
    expect(hashKeyRefs.every((location) => location.uri === userUri)).toBe(true);
    const declarationRenamed = getRenameEdits(
      ws,
      mixinUri,
      declarationPosition,
      'renamedDecl',
    );
    const declarationApplied = applyRenameResult(ws, declarationRenamed);
    expect(declarationApplied.get(mixinUri)).toContain(
      '$.exportFields[$.renamedDecl[secret]]',
    );
    expect(declarationApplied.get(userUri)).toContain('$self.host.renamedDecl');
    expect(declarationApplied.get(userUri)).toContain('$Host:renamedDecl');
    expect(declarationApplied.get(userUri)).toContain('$lHash[$.tenant[1]]');

    const renamed = getRenameEdits(ws, userUri, tenantPosition, 'renamed');
    expect(editedTexts(renamed)).toEqual(['renamed', 'renamed', 'renamed']);
    expect(renamed.edit.changes?.[mixinUri]).toHaveLength(1);
    expect(renamed.edit.changes?.[userUri]).toHaveLength(2);
    const userEdits = (renamed.edit.changes?.[userUri] ?? []).map((edit) =>
      rangeText(userText, edit.range),
    );
    expect(userEdits).toEqual(['tenant', 'tenant']);
    const applied = applyRenameResult(ws, renamed);
    expect(applied.get(mixinUri)).toContain('$.exportFields[$.renamed[secret]]');
    expect(applied.get(userUri)).toContain('$self.host.renamed');
    expect(applied.get(userUri)).toContain('$Host:renamed');
    expect(applied.get(userUri)).toContain('$lHash[$.tenant[1]]');

    expect(getPrepareRename(ws, userUri, staticPosition)).toEqual({
      range: {
        start: staticPosition,
        end: offsetToPosition(userText, staticOffset + 'tenant'.length),
      },
      placeholder: 'tenant',
    });
    const staticRenamed = getRenameEdits(ws, userUri, staticPosition, 'renamedStatic');
    expect(editedTexts(staticRenamed)).toEqual([
      'renamedStatic',
      'renamedStatic',
      'renamedStatic',
    ]);
    const staticApplied = applyRenameResult(ws, staticRenamed);
    expect(staticApplied.get(mixinUri)).toContain('$.exportFields[$.renamedStatic[secret]]');
    expect(staticApplied.get(userUri)).toContain('$self.host.renamedStatic');
    expect(staticApplied.get(userUri)).toContain('$Host:renamedStatic');
    expect(staticApplied.get(userUri)).toContain('$lHash[$.tenant[1]]');
  });

  it('scopes exported field rename to inherited binding and rejects family conflicts', () => {
    const { ws, paths } = setupProject({
      'hosts.p': [
        '@CLASS',
        'BaseHost',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^pfChainMixin:mixin[$self;$.exportFields[$.baseField[baseSecret] $.shared[sharedSecret]]]',
        '  $self.plain[1]',
        '  ^self.assignModule[linked;LinkedModule]',
        '',
        '@init[]',
        '  $BaseHost:staticThing[1]',
        '',
        '@run[]',
        '  $result[ok]',
        '  $result2[$BaseHost:baseField]',
        '',
        CLASS_SEPARATOR,
        '',
        '@CLASS',
        'OtherHost',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^pfChainMixin:mixin[$self;$.exportFields[$.baseField[otherSecret]]]',
        '',
        '@run[]',
        '  $result[$self.baseField]',
        '',
        CLASS_SEPARATOR,
        '',
        '@CLASS',
        'InheritedHost',
        '',
        '@BASE',
        'BaseHost',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $result[$self.baseField]',
        '',
        CLASS_SEPARATOR,
        '',
        '@CLASS',
        'OverrideHost',
        '',
        '@BASE',
        'BaseHost',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^pfChainMixin:mixin[$self;$.exportFields[$.baseField[ownSecret]]]',
        '',
        '@run[]',
        '  $result[$self.baseField]',
        '  $result2[$OverrideHost:baseField]',
        '',
      ].join('\n'),
    });
    const file = paths['hosts.p']!;
    const uri = uriOf(file);
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split('\n');
    const lineNumberAt = (index: number) => text.slice(0, index).split('\n').length - 1;
    const renameEdits = (result: ReturnType<typeof getRenameEdits>) =>
      Object.values(requireRenameChanges(result)).flat();
    const editedNames = (result: ReturnType<typeof getRenameEdits>) =>
      renameEdits(result).map((edit) => rangeText(text, edit.range));
    const editedLineNumbers = (result: ReturnType<typeof getRenameEdits>) =>
      renameEdits(result)
        .map((edit) => edit.range.start.line)
        .sort((a, b) => a - b);
    const editedLineTexts = (result: ReturnType<typeof getRenameEdits>) =>
      renameEdits(result).map((edit) => lines[edit.range.start.line]);

    const otherStart = text.indexOf('@CLASS\nOtherHost');
    const otherUsage = text.indexOf('$self.baseField', otherStart);
    const baseDeclaration = lineNumberAt(
      text.indexOf('exportFields[$.baseField[baseSecret]'),
    );
    const baseStaticUsage = lineNumberAt(
      text.indexOf('$BaseHost:baseField', text.indexOf('@CLASS\nBaseHost')),
    );
    const inheritedStart = text.indexOf('@CLASS\nInheritedHost');
    const inheritedUsage = text.indexOf('$self.baseField', inheritedStart);
    const inheritedUsageLine = lineNumberAt(inheritedUsage);
    const inheritedPosition = offsetToPosition(
      text,
      inheritedUsage + '$self.'.length,
    );
    const baseRename = getRenameEdits(ws, uri, inheritedPosition, 'newBaseField');
    expect(editedNames(baseRename)).toEqual(['baseField', 'baseField', 'baseField']);
    expect(editedLineNumbers(baseRename)).toEqual(
      [baseDeclaration, baseStaticUsage, inheritedUsageLine].sort((a, b) => a - b),
    );
    expect(editedLineTexts(baseRename)).toEqual(
      expect.arrayContaining([
        lines[baseDeclaration],
        '  $result2[$BaseHost:baseField]',
        '  $result[$self.baseField]',
      ]),
    );

    const overrideStart = text.indexOf('@CLASS\nOverrideHost');
    const overrideUsage = text.indexOf('$self.baseField', overrideStart);
    const overrideRename = getRenameEdits(
      ws,
      uri,
      offsetToPosition(text, overrideUsage + '$self.'.length),
      'ownField',
    );
    const overrideDeclaration = lineNumberAt(
      text.indexOf('exportFields[$.baseField[ownSecret]'),
    );
    const overrideUsageLine = lineNumberAt(overrideUsage);
    const overrideStaticLine = lineNumberAt(
      text.indexOf('$OverrideHost:baseField', overrideStart),
    );
    expect(editedNames(overrideRename)).toEqual([
      'baseField',
      'baseField',
      'baseField',
      'baseField',
      'baseField',
      'baseField',
    ]);
    expect(editedLineNumbers(overrideRename)).toEqual(
      [
        baseDeclaration,
        baseStaticUsage,
        inheritedUsageLine,
        overrideDeclaration,
        overrideStaticLine,
        overrideUsageLine,
      ].sort((a, b) => a - b),
    );
    expect(editedLineNumbers(overrideRename)).not.toContain(
      lineNumberAt(text.indexOf('exportFields[$.baseField[otherSecret]')),
    );
    expect(editedLineNumbers(overrideRename)).not.toContain(
      lineNumberAt(otherUsage),
    );

    const refSummary = (locations: ReturnType<typeof getReferences>) =>
      locations
        .map((location) => {
          const target = ws.findFileByUri(location.uri)!;
          return `${location.uri === uri ? 'hosts.p' : path.basename(target.path)}:${location.range.start.line}:${rangeText(target.text, location.range)}`;
        })
        .sort();
    const baseStaticPosition = offsetToPosition(
      text,
      text.indexOf('$BaseHost:baseField', text.indexOf('@CLASS\nBaseHost')) +
        '$BaseHost:'.length +
        1,
    );
    const baseRefs = refSummary(getReferences(ws, uri, baseStaticPosition, true));
    expect(baseRefs).toEqual(
      [
        `hosts.p:${baseDeclaration}:$.baseField`,
        `hosts.p:${baseStaticUsage}:baseField`,
        `hosts.p:${inheritedUsageLine}:baseField`,
      ].sort(),
    );
    expect(
      refSummary(getReferences(ws, uri, inheritedPosition, true)),
    ).toEqual(baseRefs);
    const overrideStaticPosition = offsetToPosition(
      text,
      text.indexOf('$OverrideHost:baseField', overrideStart) +
        '$OverrideHost:'.length +
        1,
    );
    const overrideRefs = refSummary(
      getReferences(ws, uri, overrideStaticPosition, true),
    );
    expect(overrideRefs).toEqual(
      [
        `hosts.p:${overrideDeclaration}:$.baseField`,
        `hosts.p:${overrideStaticLine}:baseField`,
        `hosts.p:${overrideUsageLine}:baseField`,
      ].sort(),
    );
    // References показывают выигравший binding override, а rename по r3/r4
    // дополнительно обновляет одноимённые объявления предков.
    expect(
      refSummary(
        getReferences(
          ws,
          uri,
          offsetToPosition(text, overrideUsage + '$self.'.length),
          true,
        ),
      ),
    ).toEqual(overrideRefs);

    for (const name of ['shared', 'run', 'linked', 'plain', 'staticThing']) {
      expect(getRenameEdits(ws, uri, inheritedPosition, name)).toEqual({
        error: 'Имя уже занято в области видимости',
      });
    }
  });

  it('keeps explicit @GET_ property priority over exported field in references', () => {
    const { ws, paths } = setupProject({
      'host.p': [
        '@CLASS',
        'Host',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^pfChainMixin:mixin[$self;$.exportFields[$.field[secret]]]',
        '  $self.secret[1]',
        '',
        '@GET_field[]',
        '  $result[1]',
        '',
        '@run[]',
        '  $result[$self.field]',
        '  $result2[$Host:field]',
        '',
      ].join('\n'),
    });
    const file = paths['host.p']!;
    const text = fs.readFileSync(file, 'utf8');
    const uri = uriOf(file);
    const summary = (locations: ReturnType<typeof getReferences>) =>
      locations
        .map((location) => {
          const target = ws.findFileByUri(location.uri)!;
          return `${location.range.start.line}:${rangeText(target.text, location.range)}`;
        })
        .sort();
    const staticPosition = offsetToPosition(
      text,
      text.indexOf('$Host:field') + '$Host:'.length + 1,
    );
    const selfUsageLine = offsetToPosition(
      text,
      text.indexOf('$self.field'),
    ).line;
    const staticUsageLine = offsetToPosition(
      text,
      text.indexOf('$Host:field'),
    ).line;
    const getterLine = offsetToPosition(text, text.indexOf('@GET_field')).line;
    expect(summary(getReferences(ws, uri, staticPosition, true))).toEqual(
      [
        `${getterLine}:GET_field`,
        `${selfUsageLine}:field`,
        `${staticUsageLine}:field`,
      ].sort(),
    );
    const declarationNameOffset = text.indexOf('$.field') + '$.'.length;
    const declarationPosition = offsetToPosition(text, declarationNameOffset + 1);
    expect(getPrepareRename(ws, uri, declarationPosition)).toEqual({
      range: {
        start: offsetToPosition(text, declarationNameOffset),
        end: offsetToPosition(text, declarationNameOffset + 'field'.length),
      },
      placeholder: 'field',
    });
    expect(summary(getReferences(ws, uri, declarationPosition, true))).toEqual(
      [`${offsetToPosition(text, text.indexOf('$.field')).line}:$.field`],
    );
    expect(getReferences(ws, uri, declarationPosition, false)).toEqual([]);
    const declarationRenamed = getRenameEdits(
      ws,
      uri,
      declarationPosition,
      'renamedField',
    );
    const applied = applyRenameResult(ws, declarationRenamed).get(uri)!;
    expect(applied).toContain('$.exportFields[$.renamedField[secret]]');
    expect(applied).toContain('@GET_field[]');
    expect(applied).toContain('$result[$self.field]');
    expect(applied).toContain('$result2[$Host:field]');
    expect(applied).not.toContain('$.field');
  });

  it('renames exported field with static assignment from static access', () => {
    const { ws, paths } = setupProject({
      'host.p': [
        '@CLASS',
        'Host',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^pfChainMixin:mixin[$self;$.exportFields[$.f[secret]]]',
        '',
        '@init[]',
        '  $Host:f[1]',
        '',
        '@run[]',
        '  $self.f[2]',
        '  $result[$Host:f]',
        '',
      ].join('\n'),
    });
    const file = paths['host.p']!;
    const text = fs.readFileSync(file, 'utf8');
    const uri = uriOf(file);
    const staticNameOffset = text.indexOf('$Host:f') + '$Host:'.length;
    const staticPosition = offsetToPosition(text, staticNameOffset + 1);
    expect(getPrepareRename(ws, uri, staticPosition)).toEqual({
      range: {
        start: offsetToPosition(text, staticNameOffset),
        end: offsetToPosition(text, staticNameOffset + 'f'.length),
      },
      placeholder: 'f',
    });
    const renamed = getRenameEdits(ws, uri, staticPosition, 'g');
    const applied = applyRenameResult(ws, renamed);
    const hostText = applied.get(uri)!;
    expect(hostText).toContain('$.exportFields[$.g[secret]]');
    expect(hostText).toContain('$Host:g[1]');
    expect(hostText).toContain('$self.g[2]');
    expect(hostText).toContain('$result[$Host:g]');
    expect(hostText).not.toContain('$.f');
  });

  it('renames exported field declared through chain mixin provider', () => {
    const { ws, paths } = setupProject({
      'pf_chain_mixin.p': [
        '@CLASS',
        'pfChainMixin',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^pfChainMixin:mixin[$self;$.exportFields[$.mixinField[mixinSecret]]]',
        '',
        '@init[]',
        '  $self.mixinSecret[1]',
        '',
      ].join('\n'),
      'host.p': [
        '@USE',
        'pf_chain_mixin.p',
        '',
        '@CLASS',
        'Host',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^pfChainMixin:mixin[$self;$.exportFields[$.own[ownSecret]]]',
        '',
        '@run[]',
        '  $result[$self.mixinField]',
        '  $result2[$self.own]',
        '',
      ].join('\n'),
    });
    const hostFile = paths['host.p']!;
    const mixinFile = paths['pf_chain_mixin.p']!;
    const hostText = fs.readFileSync(hostFile, 'utf8');
    const mixinOffset = hostText.indexOf('$self.mixinField') + '$self.'.length;
    const mixinPosition = offsetToPosition(hostText, mixinOffset);
    expect(getPrepareRename(ws, uriOf(hostFile), mixinPosition)).toEqual({
      range: {
        start: mixinPosition,
        end: offsetToPosition(hostText, mixinOffset + 'mixinField'.length),
      },
      placeholder: 'mixinField',
    });
    const renamed = getRenameEdits(
      ws,
      uriOf(hostFile),
      mixinPosition,
      'renamedMixin',
    );
    const applied = applyRenameResult(ws, renamed);
    expect(applied.get(uriOf(mixinFile))).toContain(
      '$.exportFields[$.renamedMixin[mixinSecret]]',
    );
    expect(applied.get(uriOf(hostFile))).toContain('$self.renamedMixin');
    expect(applied.get(uriOf(hostFile))).toContain('$self.own');
  });

  it('invalidates exported field declaration index after incremental edit', async () => {
    const { ws, paths } = setupProject({
      'host.p': [
        '@CLASS',
        'Host',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^pfChainMixin:mixin[$self;$.exportFields[$.field[secret]]]',
        '  $self.secret[1]',
        '',
        '@run[]',
        '  $result[$self.field]',
        '',
      ].join('\n'),
    });
    const file = paths['host.p']!;
    const uri = uriOf(file);
    const { project } = ws.locate(uri);
    expect(project).toBeTruthy();
    const currentText = () => ws.locate(uri).file?.text ?? fs.readFileSync(file, 'utf8');
    const refsAt = (needle: string, delta: number) => {
      const text = currentText();
      return getReferences(
        ws,
        uri,
        offsetToPosition(text, text.indexOf(needle) + delta),
        true,
      )
        .map((location) => {
          const target = ws.findFileByUri(location.uri)!;
          return `${location.range.start.line}:${rangeText(target.text, location.range)}`;
        })
        .sort();
    };
    const original = fs.readFileSync(file, 'utf8');
    expect(refsAt('$self.field', '$self.'.length)).toEqual(
      ['7:$.field', '11:field'].sort(),
    );

    const shifted = original.replace('@CLASS\nHost\n', '@CLASS\nHost\n# shifted\n');
    const rebuildsBeforeShift = project!.getStats().metadataRebuilds;
    await ws.updateOpenDocumentAsync(
      uri,
      shifted,
      parse(shifted, { file }),
      undefined,
      false,
    );
    expect(project!.getStats().metadataRebuilds).toBe(rebuildsBeforeShift);
    const shiftedRefs = refsAt('$self.field', '$self.'.length);
    expect(shiftedRefs).toEqual(['8:$.field', '12:field'].sort());
    await ws.refreshMetadataAsync();
    expect(refsAt('$self.field', '$self.'.length)).toEqual(shiftedRefs);

    const renamed = shifted
      .replace('$.exportFields[$.field[secret]]', '$.exportFields[$.next[secret]]')
      .replace('$self.field', '$self.next');
    await ws.updateOpenDocumentAsync(
      uri,
      renamed,
      parse(renamed, { file }),
      undefined,
      false,
    );
    const renamedRefs = refsAt('$self.next', '$self.'.length);
    expect(renamedRefs).toEqual(['8:$.next', '12:next'].sort());
    await ws.refreshMetadataAsync();
    expect(refsAt('$self.next', '$self.'.length)).toEqual(renamedRefs);
  });

  it('does not treat BASE or CLASS keywords as static field class references', () => {
    const { ws, paths } = setupProject({
      'classes.p': [
        '@CLASS',
        'Base',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@GET_field[]',
        '  $result[ok]',
        '',
        CLASS_SEPARATOR,
        '',
        '@CLASS',
        'Child',
        '',
        '@BASE',
        'Base',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $field[1]',
        '  $result[$BASE:field]',
        '  $result2[$BASE:$field]',
        '  $result3[$Child:field]',
        '',
      ].join('\n'),
    });
    const file = paths['classes.p']!;
    const uri = uriOf(file);
    const text = fs.readFileSync(file, 'utf8');
    const refs = getReferences(ws, uri, posOf(file, '@CLASS\nBase', 0, 8), true);
    for (const ref of refs) {
      const start = positionToOffset(text, ref.range.start);
      const end = positionToOffset(text, ref.range.end);
      expect(text.slice(start, end)).not.toBe('BASE');
    }
    const rename = getRenameEdits(ws, uri, posOf(file, '@CLASS\nBase', 0, 8), 'Renamed');
    const edits =
      (rename as { edit: { changes?: Record<string, Array<{ range: import('vscode-languageserver/node').Range }>> } })
        .edit.changes?.[uri] ?? [];
    expect(edits).toHaveLength(2);
    for (const edit of edits) {
      const start = positionToOffset(text, edit.range.start);
      const end = positionToOffset(text, edit.range.end);
      expect(text.slice(start, end)).toBe('Base');
    }
  });
});
