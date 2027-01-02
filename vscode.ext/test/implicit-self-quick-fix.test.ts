import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { offsetToPosition, positionToOffset } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import type { CodeAction, Diagnostic } from 'vscode-languageserver/node';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  WorkspaceManager,
  collectDiagnostics,
  getCodeActionsForFile,
  getDefinition,
  getHover,
  getReferences,
  getRenameEdits,
  type IndexedFile,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-self-fix-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function onlyRules(...enabled: string[]): DiagnosticRuleSettings {
  const result = {} as Record<string, string>;
  for (const id of Object.keys(DEFAULT_DIAGNOSTIC_RULES)) {
    result[id] = enabled.includes(id) ? 'warning' : 'off';
  }
  return result as DiagnosticRuleSettings;
}

function setup(text: string, fileName = 'self.p'): {
  workspace: WorkspaceManager;
  file: IndexedFile;
  project: ReturnType<WorkspaceManager['getProjects']>[number];
  uri: string;
} {
  const parent = tmpDir();
  const dir = path.join(parent, 'project');
  const cfg = path.join(parent, 'cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(cfg, { recursive: true });
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, text);
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  const workspace = new WorkspaceManager([dir], loaded.snapshot);
  const uri = pathToFileURL(filePath).href;
  const located = workspace.locate(uri);
  expect(located.file).toBeDefined();
  return { workspace, file: located.file!, project: located.project!, uri };
}

function textOfRange(text: string, diagnostic: Diagnostic): string {
  const start = positionToOffset(text, diagnostic.range.start);
  const end = positionToOffset(text, diagnostic.range.end);
  return text.slice(start, end);
}

function applyAction(text: string, action: CodeAction): string {
  const changes = action.edit?.changes;
  expect(changes).toBeDefined();
  const edits = Object.values(changes!)[0] ?? [];
  const resolved = edits
    .map((edit) => ({
      start: positionToOffset(text, edit.range.start),
      end: positionToOffset(text, edit.range.end),
      newText: edit.newText,
    }))
    .sort((a, b) => b.start - a.start);
  let result = text;
  for (const edit of resolved) {
    result = `${result.slice(0, edit.start)}${edit.newText}${result.slice(edit.end)}`;
  }
  return result;
}

describe('implicit-self-field and braced variable names', () => {
  it('checks braced names and base variables before dynamic paths', () => {
    const text = [
      '@CLASS',
      'BracedFields',
      '@OPTIONS',
      'locals',
      '@run[aParam]',
      '  $self.field[1]',
      '  $self.implicit[1]',
      '  $self.other[1]',
      '  $field',
      '  ${field}',
      '  $implicit.[$key]',
      '  ${implicit.[$key]}',
      '  $implicit.($unknownRound)',
      '  ${implicit.($unknownRound)}',
      '  $implicit.$sub',
      '  ${implicit.$sub}',
      '  ${self.field}',
      '  $self.[$key]',
      '  $lLocal[1]',
      '  ${lLocal}',
      '  ${aParam}',
      '  ${missingBraced}',
      '  $missingDynamic.[$key]',
      '  ${missingBraced.[$key]}',
      '  $missingDynamic.($aParam)',
      '  ${missingBraced.$other}',
      '',
    ].join('\n');
    const { file, project } = setup(text);
    const rules = onlyRules('undefined-local', 'implicit-self-field');
    const diagnostics = collectDiagnostics({ file, project, rules });
    const byCode = (code: string) =>
      diagnostics
        .filter((item) => item.code === code)
        .map((item) => textOfRange(text, item));

    expect(byCode('implicit-self-field')).toEqual([
      'field',
      'field',
      'implicit',
      'implicit',
      'implicit',
      'implicit',
      'implicit',
      'implicit',
    ]);
    expect(byCode('undefined-local')).toEqual([
      'missingBraced',
      'missingDynamic',
      'missingBraced',
      'missingDynamic',
      'missingBraced',
    ]);
  });

  it('offers a bulk replacement for diagnosed reads in the current method', () => {
    const text = [
      '@CLASS',
      'BulkFix',
      '@OPTIONS',
      'locals',
      '@run[aParam]',
      '  $self.page_count[10]',
      '  $page_count',
      '  ${page_count}',
      '  $page_count.foo',
      '  $page_count.[$key]',
      '  $page_count[1]',
      '  $page_count',
      '  ${self.page_count}',
      '  ^if($page_count){$page_count}',
      '@other[]',
      '  $page_count',
      '',
    ].join('\n');
    const { file, project, uri } = setup(text);
    const diagnostics = collectDiagnostics({
      file,
      project,
      rules: onlyRules('implicit-self-field'),
    });
    expect(diagnostics.map((item) => textOfRange(text, item))).toEqual([
      'page_count',
      'page_count',
      'page_count',
      'page_count',
      'page_count',
    ]);
    const inRun = diagnostics.filter((item) => item.range.start.line < 14);
    expect(inRun).toHaveLength(4);
    const current = inRun[1]!;
    const actions = getCodeActionsForFile(project, file, current.range.start, diagnostics);
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить на $self.page_count',
      'Заменить все «$page_count» на «$self.page_count» в методе',
      'Заменить все «$page_count» на «$self.page_count» в классе BulkFix',
      'Подавить правило «implicit-self-field» в методе',
      'Подавить правило «implicit-self-field» в классе',
    ]);
    const bulk = actions.find(
      (action) => action.title === 'Заменить все «$page_count» на «$self.page_count» в\u00a0методе',
    )!;
    const edit = bulk.edit!.changes![uri]!;
    expect(edit).toHaveLength(4);
    expect(applyAction(text, bulk)).toBe(
      [
        '@CLASS',
        'BulkFix',
        '@OPTIONS',
        'locals',
        '@run[aParam]',
        '  $self.page_count[10]',
        '  $self.page_count',
        '  ${self.page_count}',
        '  $self.page_count.foo',
        '  $self.page_count.[$key]',
        '  $page_count[1]',
        '  $page_count',
        '  ${self.page_count}',
        '  ^if($page_count){$page_count}',
        '@other[]',
        '  $page_count',
        '',
      ].join('\n'),
    );

    const single = actions.find((action) => action.title === 'Заменить на $self.page_count')!;
    expect(applyAction(text, single)).toContain('  $page_count\n  ${self.page_count}\n');
  });

  it('offers only the single replacement when the method has one diagnosed read', () => {
    const text = [
      '@CLASS',
      'SingleFix',
      '@OPTIONS',
      'locals',
      '@init[]',
      '  $self.field[1]',
      '@one[]',
      '  ${field}',
      '',
    ].join('\n');
    const { file, project, uri } = setup(text);
    const diagnostics = collectDiagnostics({
      file,
      project,
      rules: onlyRules('implicit-self-field'),
    });
    expect(diagnostics).toHaveLength(1);
    const diagnostic = diagnostics[0]!;
    const actions = getCodeActionsForFile(project, file, diagnostic.range.start, diagnostics);
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить на $self.field',
      'Подавить правило «implicit-self-field» в методе',
      'Подавить правило «implicit-self-field» в классе',
    ]);
    const single = actions[0]!;
    expect(single.edit!.changes![uri]).toEqual([
      expect.objectContaining({
        newText: 'self.field',
        range: diagnostic.range,
      }),
    ]);
    expect(applyAction(text, single)).toContain('  ${self.field}');
  });

  it('does not include nolint-suppressed reads in the bulk replacement', () => {
    const text = [
      '@CLASS',
      'SuppressedFix',
      '@OPTIONS',
      'locals',
      '@init[]',
      '  $self.field[1]',
      '@run[]',
      '  $field',
      '  ${field}',
      '@suppressed[]',
      '# nolint: implicit-self-field',
      '  $field',
      '',
    ].join('\n');
    const { file, project, uri } = setup(text);
    const diagnostics = collectDiagnostics({
      file,
      project,
      rules: onlyRules('implicit-self-field'),
    });
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([7, 8]);
    const actions = getCodeActionsForFile(
      project,
      file,
      diagnostics[0]!.range.start,
      diagnostics,
    );
    const bulk = actions.find(
      (action) => action.title === 'Заменить все «$field» на «$self.field» в\u00a0методе',
    )!;
    expect(bulk).toBeDefined();
    expect(bulk.edit!.changes![uri]).toHaveLength(2);
    expect(applyAction(text, bulk)).toBe(
      [
        '@CLASS',
        'SuppressedFix',
        '@OPTIONS',
        'locals',
        '@init[]',
        '  $self.field[1]',
        '@run[]',
        '  $self.field',
        '  ${self.field}',
        '@suppressed[]',
        '# nolint: implicit-self-field',
        '  $field',
        '',
      ].join('\n'),
    );
  });

  it('replaces only reads present in the supplied diagnostics', () => {
    const text = [
      '@CLASS',
      'DiagnosticsSubset',
      '@OPTIONS',
      'locals',
      '@init[]',
      '  $self.field[1]',
      '@run[]',
      '  $field',
      '  $field',
      '  $field',
      '',
    ].join('\n');
    const { file, project, uri } = setup(text);
    const diagnostics = collectDiagnostics({
      file,
      project,
      rules: onlyRules('implicit-self-field'),
    });
    expect(diagnostics).toHaveLength(3);
    const subset = diagnostics.slice(0, 2);
    const actions = getCodeActionsForFile(
      project,
      file,
      subset[0]!.range.start,
      subset,
    );
    const bulk = actions.find(
      (action) => action.title === 'Заменить все «$field» на «$self.field» в\u00a0методе',
    )!;
    expect(bulk).toBeDefined();
    expect(bulk.edit!.changes![uri]).toHaveLength(2);
    expect(applyAction(text, bulk)).toBe(
      [
        '@CLASS',
        'DiagnosticsSubset',
        '@OPTIONS',
        'locals',
        '@init[]',
        '  $self.field[1]',
        '@run[]',
        '  $self.field',
        '  $self.field',
        '  $field',
        '',
      ].join('\n'),
    );
  });

  it('offers one class-wide replacement per name across methods and classes in the file', () => {
    const text = [
      '@CLASS',
      'ClassFix',
      '@OPTIONS',
      'locals',
      '@init[]',
      '  $self.page_count[1]',
      '  $self.cursor[1]',
      '@run[]',
      '  $page_count',
      '  $cursor',
      '  ${page_count}',
      '@other[]',
      '  $page_count',
      '@CLASS',
      'OtherClass',
      '@OPTIONS',
      'locals',
      '@init[]',
      '  $self.page_count[1]',
      '@run[]',
      '  $page_count',
      '',
    ].join('\n');
    const { file, project, uri } = setup(text, 'classes.p');
    const diagnostics = collectDiagnostics({
      file,
      project,
      rules: onlyRules('implicit-self-field'),
    });
    const classFixReads = diagnostics.filter(
      (item) => item.range.start.line < 13,
    );
    expect(classFixReads.map((item) => textOfRange(text, item))).toEqual([
      'page_count',
      'cursor',
      'page_count',
      'page_count',
    ]);
    const current = classFixReads[0]!;
    const actions = getCodeActionsForFile(project, file, current.range.start, diagnostics);
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить на $self.page_count',
      'Заменить все «$page_count» на «$self.page_count» в\u00a0методе',
      'Заменить все «$page_count» на «$self.page_count» в\u00a0классе ClassFix',
      'Подавить правило «implicit-self-field» в методе',
      'Подавить правило «implicit-self-field» в классе',
    ]);
    const classAction = actions[2]!;
    expect(classAction.edit!.changes![uri]).toHaveLength(3);
    expect(applyAction(text, classAction)).toBe(
      [
        '@CLASS',
        'ClassFix',
        '@OPTIONS',
        'locals',
        '@init[]',
        '  $self.page_count[1]',
        '  $self.cursor[1]',
        '@run[]',
        '  $self.page_count',
        '  $cursor',
        '  ${self.page_count}',
        '@other[]',
        '  $self.page_count',
        '@CLASS',
        'OtherClass',
        '@OPTIONS',
        'locals',
        '@init[]',
        '  $self.page_count[1]',
        '@run[]',
        '  $page_count',
        '',
      ].join('\n'),
    );

    const cursor = classFixReads[1]!;
    const cursorActions = getCodeActionsForFile(
      project,
      file,
      cursor.range.start,
      diagnostics,
    );
    expect(cursorActions.map((action) => action.title)).toEqual([
      'Заменить на $self.cursor',
      'Подавить правило «implicit-self-field» в методе',
      'Подавить правило «implicit-self-field» в классе',
    ]);
  });

  it('labels the class action as partial with the file basename and edits reopened blocks', () => {
    const text = [
      '@CLASS',
      'PartialUtils',
      '@OPTIONS',
      'partial',
      'locals',
      '@init[]',
      '  $self.field[1]',
      '@first[]',
      '  $field',
      '@CLASS',
      'PartialUtils',
      '@OPTIONS',
      'partial',
      'locals',
      '@second[]',
      '  $field',
      '@CLASS',
      'OtherUtils',
      '@OPTIONS',
      'locals',
      '@init[]',
      '  $self.field[1]',
      '@run[]',
      '  $field',
      '',
    ].join('\n');
    const { file, project, uri } = setup(text, 'utils.p');
    const diagnostics = collectDiagnostics({
      file,
      project,
      rules: onlyRules('implicit-self-field'),
    });
    expect(diagnostics).toHaveLength(3);
    const partialRead = diagnostics[0]!;
    const actions = getCodeActionsForFile(
      project,
      file,
      partialRead.range.start,
      diagnostics,
    );
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить на $self.field',
      'Заменить все «$field» на «$self.field» в\u00a0partial-классе PartialUtils (utils.p)',
      'Подавить правило «implicit-self-field» в методе',
      'Подавить правило «implicit-self-field» в классе',
    ]);
    const classAction = actions[1]!;
    expect(classAction.edit!.changes![uri]).toHaveLength(2);
    expect(applyAction(text, classAction)).toBe(
      [
        '@CLASS',
        'PartialUtils',
        '@OPTIONS',
        'partial',
        'locals',
        '@init[]',
        '  $self.field[1]',
        '@first[]',
        '  $self.field',
        '@CLASS',
        'PartialUtils',
        '@OPTIONS',
        'partial',
        'locals',
        '@second[]',
        '  $self.field',
        '@CLASS',
        'OtherUtils',
        '@OPTIONS',
        'locals',
        '@init[]',
        '  $self.field[1]',
        '@run[]',
        '  $field',
        '',
      ].join('\n'),
    );
  });

  it('replaces only supplied diagnosed class reads and omits the class action within one method', () => {
    const text = [
      '@CLASS',
      'ScopeFix',
      '@OPTIONS',
      'locals',
      '@init[]',
      '  $self.field[1]',
      '@a[]',
      '  $field',
      '  ${field}',
      '  $field[2]',
      '  $local[1]',
      '  $local',
      '@b[]',
      '# nolint: implicit-self-field',
      '  $field',
      '@c[]',
      '  $field',
      '',
    ].join('\n');
    const { file, project, uri } = setup(text, 'scope.p');
    const diagnostics = collectDiagnostics({
      file,
      project,
      rules: onlyRules('implicit-self-field'),
    });
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([7, 8, 16]);
    const subset = [diagnostics[0]!, diagnostics[2]!];
    const actions = getCodeActionsForFile(
      project,
      file,
      subset[0]!.range.start,
      subset,
    );
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить на $self.field',
      'Заменить все «$field» на «$self.field» в\u00a0классе ScopeFix',
      'Подавить правило «implicit-self-field» в методе',
      'Подавить правило «implicit-self-field» в классе',
    ]);
    const classAction = actions[1]!;
    expect(classAction.edit!.changes![uri]).toHaveLength(2);
    expect(applyAction(text, classAction)).toBe(
      [
        '@CLASS',
        'ScopeFix',
        '@OPTIONS',
        'locals',
        '@init[]',
        '  $self.field[1]',
        '@a[]',
        '  $self.field',
        '  ${field}',
        '  $field[2]',
        '  $local[1]',
        '  $local',
        '@b[]',
        '# nolint: implicit-self-field',
        '  $field',
        '@c[]',
        '  $self.field',
        '',
      ].join('\n'),
    );

    const sameMethod = getCodeActionsForFile(
      project,
      file,
      diagnostics[0]!.range.start,
      diagnostics.slice(0, 2),
    );
    expect(sameMethod.map((action) => action.title)).toEqual([
      'Заменить на $self.field',
      'Заменить все «$field» на «$self.field» в\u00a0методе',
      'Подавить правило «implicit-self-field» в методе',
      'Подавить правило «implicit-self-field» в классе',
    ]);
  });

  it('indexes braced paths and nested dynamic variables for navigation', () => {
    const text = [
      '@CLASS',
      'BracedIndex',
      '@OPTIONS',
      'locals',
      '@init[]',
      '  $self.field[1]',
      '@run[key]',
      '  $result[${self.field}]',
      '  $result[${self.other.[$key].tail}]',
      '',
    ].join('\n');
    const { workspace, uri } = setup(text);
    const offsetOf = (needle: string, delta = 0) => {
      const index = text.indexOf(needle);
      expect(index).toBeGreaterThanOrEqual(0);
      return index + delta;
    };
    const posOf = (needle: string, delta = 0) =>
      offsetToPosition(text, offsetOf(needle, delta));

    const fieldPos = posOf('${self.field}', '${self.'.length + 1);
    const defs = getDefinition(workspace, uri, fieldPos);
    expect(defs).toHaveLength(1);
    expect(
      text.slice(
        positionToOffset(text, defs[0].range.start),
        positionToOffset(text, defs[0].range.end),
      ),
    ).toBe('field');
    expect(getReferences(workspace, uri, fieldPos, true)).toHaveLength(2);
    expect(JSON.stringify(getHover(workspace, uri, fieldPos)?.contents)).toContain('field');
    const rename = getRenameEdits(workspace, uri, fieldPos, 'renamed');
    expect('error' in rename).toBe(false);
    if (!('error' in rename)) {
      const edits = rename.edit.changes[uri]!;
      expect(edits).toHaveLength(2);
      expect(edits.every((edit) => edit.newText === 'renamed')).toBe(true);
    }

    expect(getReferences(workspace, uri, posOf('$key', 1), true).length).toBeGreaterThanOrEqual(2);
  });
});
