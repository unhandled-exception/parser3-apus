import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'url';
import { parse, positionToOffset } from '@parser3-apus/parser';
import type { CodeAction, Diagnostic } from 'vscode-languageserver/node';
import { validateCatalog } from '@parser3-apus/catalog';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  getCodeActionsForFile,
  IndexedFile,
  parseDiagnosticRuleSettings,
  WorkspaceManager,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-doc-args-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fileOf(text: string, filePath = 'snippet.p'): IndexedFile {
  return {
    path: filePath,
    uri: `file:///${filePath}`,
    text,
    parse: parse(text, { file: filePath }),
    external: false,
  };
}

function onlyRules(...enabled: string[]): DiagnosticRuleSettings {
  const result = {} as Record<string, string>;
  for (const id of Object.keys(DEFAULT_DIAGNOSTIC_RULES)) {
    result[id] = enabled.includes(id) ? 'warning' : 'off';
  }
  return result as DiagnosticRuleSettings;
}

function docArgDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics.filter((item) => item.code === 'method-doc-args');
}

function diagnose(text: string, settings = onlyRules('method-doc-args')): Diagnostic[] {
  return collectDiagnostics({ file: fileOf(text), rules: settings });
}

function actionsAt(
  text: string,
  diagnostic: Diagnostic,
  diagnostics: Diagnostic[],
  filePath = 'snippet.p',
): CodeAction[] {
  return getCodeActionsForFile(
    undefined,
    fileOf(text, filePath),
    diagnostic.range.start,
    diagnostics,
  );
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

function setupWorkspace(content: string): {
  ws: WorkspaceManager;
  filePath: string;
  text: string;
} {
  const dir = tmpDir();
  const cfg = tmpDir();
  const filePath = path.join(dir, 'doc_args.p');
  let text = content;
  if (!text.endsWith('\n')) text += '\n';
  fs.writeFileSync(filePath, text);
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return { ws: new WorkspaceManager([dir], loaded.snapshot), filePath, text };
}

function diagnoseWorkspace(
  ws: WorkspaceManager,
  filePath: string,
  settings = onlyRules('method-doc-args'),
): Diagnostic[] {
  const { file, project } = ws.locate(pathToFileURL(filePath).href);
  expect(file).toBeDefined();
  expect(project).toBeDefined();
  return collectDiagnostics({ file: file!, project, rules: settings });
}

describe('method-doc-args diagnostics', () => {
  it('reports argument docs referring to missing parameters and ignores prose and non-Latin lines', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aKnown]',
      '## aKnown — существующий параметр.',
      '## aParam — параметр.',
      '## aUnknown — несуществующий параметр.',
      '## aKnown: описание через двоеточие.',
      '## aKnown - описание через дефис.',
      '## aKnown(описание в скобках).',
      '## aKnown[$.nested[innerAlias ...]] — вложенное описание.',
      '## Обычная проза без параметра.',
      '## $aKnown — строка с долларом.',
      '## ^call — строка с каретой.',
      '## @directive — строка с собакой.',
      '## Параметр — кириллица.',
      '## aKnown',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([6, 7]);
    expect(diagnostics[0]?.message).toContain('aParam');
    expect(diagnostics[1]?.message).toContain('aUnknown');
    expect(diagnostics.every((item) => item.severity === 2)).toBe(true);
    expect(docArgDiagnostics(diagnose(text, { ...DEFAULT_DIAGNOSTIC_RULES, 'method-doc-args': 'off' }))).toEqual([]);
    const information = docArgDiagnostics(
      diagnose(text, { ...DEFAULT_DIAGNOSTIC_RULES, 'method-doc-args': 'information' }),
    );
    expect(information.every((item) => item.severity === 3)).toBe(true);
    expect(parseDiagnosticRuleSettings({ rules: { 'method-doc-args': 'information' } })['method-doc-args']).toBe('information');
  });

  it('ignores result documentation lines with and without explicit locals', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@withExplicit[aParam][locals;result]',
      '## result[$.comment[] <$.badPhone(bool)>] — результат операции.',
      '## result.foo — опция результата.',
      '## result — результат.',
      '## aMissing — отсутствует.',
      '  $result[ok]',
      '@withoutExplicit[aParam]',
      '## result[$.comment[]] — результат операции.',
      '## result.foo — опция результата.',
      '## result — результат.',
      '## aMissing — отсутствует.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([8, 14]);
    expect(diagnostics.every((item) => item.message.includes('aMissing'))).toBe(true);
  });

  it('treats URL lines as prose and keeps checking parameter references', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aKnown]',
      '## https://www.sqlite.org/schematab.html',
      '## http://example.com/path',
      '## mailto:user@example.com',
      '## www.example.com/docs',
      '## aKnown — см. https://example.com.',
      '## aMissing — см. https://example.com.',
      '## aMissing: описание через двоеточие.',
      '## aKnown.opt — известный параметр.',
      '## aMissing.opt — нет такого параметра.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([10, 11, 13]);
    expect(diagnostics[0]?.message).toContain('aMissing');
    expect(diagnostics[1]?.message).toContain('aMissing');
    expect(diagnostics[2]?.message).toContain('aMissing');
  });

  it('treats uppercase prose as plain text and validates known references only', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aParam;AValue]',
      '## aParam — параметр.',
      '## AValue — параметр с заглавной.',
      '## Returns — описание результата.',
      '## Returns: двоеточие.',
      '## Note — примечание.',
      '## Возвращает строку.',
      '## Unknown — не параметр, проза.',
      '## aParam.opt — описание опции.',
      '## aMissing — ошибка.',
      '## aMissing.opt — ошибка параметра.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([13, 14]);
    expect(diagnostics[0]?.message).toContain('aMissing');
    expect(diagnostics[1]?.message).toContain('aMissing');
  });

  it('accepts nested aliases declared inside documentation square brackets', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@nested[aFields]',
      '## aFields[$.fieldName[fieldOptions ...]] — описание вложенных.',
      '## fieldName — вложенное имя.',
      '## fieldOptions — вложенный алиас.',
      '## outerMissing — нет такого.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([8]);
    expect(diagnostics[0]?.message).toContain('outerMissing');
  });

  it('allows aOptions and aSQLOptions docs on methods with variadic parameters', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@aggregate[*aConds]',
      '## aConds — условия.',
      '## aOptions.limit — опция последнего hash-аргумента.',
      '## aSQLOptions.where — SQL-опция.',
      '## aOther — неизвестный.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([8]);
    expect(diagnostics[0]?.message).toContain('aOther');
  });

  it('checks documented options against the closed option model from #473', () => {
    const { ws, filePath } = setupWorkspace(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@target[aOptions]',
        '## aOptions.targetRead — используется в цели.',
        '  $aOptions.targetRead',
        '  $result[ok]',
        '@closed[aOptions]',
        '## aOptions.used — читается.',
        '## aOptions.targetRead — пробрасывается в цель.',
        '## aOptions.unused — не используется.',
        '  $aOptions.used',
        '  ^self.target[$aOptions]',
        '  $result[ok]',
        '@open[aOptions]',
        '## aOptions.openUnused — описание при открытом наборе.',
        '  $self._saved[$aOptions]',
        '  $result[ok]',
      ].join('\n'),
    );
    const diagnostics = docArgDiagnostics(diagnoseWorkspace(ws, filePath));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([11]);
    expect(diagnostics[0]?.message).toContain('aOptions.unused');
    expect(diagnostics[0]?.message).toContain('не читается');
    expect(docArgDiagnostics(diagnoseWorkspace(ws, filePath, onlyRules('option-key')))).toEqual([]);
  });

  it('treats options forwarded to base and helper calls as used', () => {
    const { ws, filePath } = setupWorkspace(
      [
        '@CLASS',
        'Base',
        '@OPTIONS',
        'locals',
        '@__init__[aThis;aOptions]',
        '## aOptions.export — опция базы.',
        '  $aOptions.export',
        '  $result[ok]',
        '',
        '@CLASS',
        'Derived',
        '@BASE',
        'Base',
        '@OPTIONS',
        'locals',
        '@__init__[aThis;aOptions]',
        '## aOptions.export — пробрасывается в базу.',
        '## aOptions.own — читается.',
        '## aOptions.unused — не используется.',
        '  ^BASE:__init__[$aThis;$aOptions]',
        '  $aOptions.own',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const diagnostics = docArgDiagnostics(diagnoseWorkspace(ws, filePath));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([18]);
    expect(diagnostics[0]?.message).toContain('aOptions.unused');
  });

  it('accepts options read through method calls on option values', () => {
    const { ws, filePath } = setupWorkspace(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@methodCalls[aOptions]',
        '## aOptions.parallel(false) — параллельно.',
        '## aOptions.upperValue — в верхнем регистре.',
        '## aOptions.aliasKey — через алиас.',
        '## aOptions.unused — не используется.',
        '  ^if(^aOptions.parallel.bool(false)){',
        '    ^aOptions.upperValue.upper[]',
        '  }',
        '  $lAlias[$aOptions]',
        '  ^lAlias.aliasKey.int(1)',
        '  $result[ok]',
      ].join('\n'),
    );
    const diagnostics = docArgDiagnostics(diagnoseWorkspace(ws, filePath));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([8]);
    expect(diagnostics[0]?.message).toContain('aOptions.unused');
  });

  it('supports nolint directives and suppression quick fixes for docs lines', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aKnown]',
      '## aKnown — существующий.',
      '## aMissing — отсутствует.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics).toHaveLength(1);
    const actions = actionsAt(text, diagnostics[0]!, diagnose(text));
    const nolint = actions.filter((action) => action.title.startsWith('Подавить правило'));
    expect(nolint.map((action) => action.title)).toEqual([
      'Подавить правило «method-doc-args» в методе',
      'Подавить правило «method-doc-args» в классе',
    ]);
    const withMethodDirective = applyAction(text, nolint[0]!);
    expect(withMethodDirective).toBe(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@run[aKnown]',
        '## aKnown — существующий.',
        '## aMissing — отсутствует.',
        '# nolint: method-doc-args',
        '  $result[ok]',
      ].join('\n'),
    );
    expect(docArgDiagnostics(diagnose(withMethodDirective))).toEqual([]);

    const explicit = text.replace(
      '## aMissing — отсутствует.',
      '## aMissing — отсутствует.\n# nolint: method-doc-args',
    );
    expect(docArgDiagnostics(diagnose(explicit))).toEqual([]);
    const classSuppressed = [
      '@CLASS',
      'DocArgs',
      '# nolint: method-doc-args',
      '@OPTIONS',
      'locals',
      '@run[aKnown]',
      '## aMissing — отсутствует.',
      '  $result[ok]',
    ].join('\n');
    expect(docArgDiagnostics(diagnose(classSuppressed))).toEqual([]);
  });

  it('offers the file suppression scope in a template without a class', () => {
    const text = ['@run[aKnown]', '## aMissing — отсутствует.', '  $result[ok]'].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text, onlyRules('method-doc-args')));
    expect(diagnostics).toHaveLength(1);
    const actions = getCodeActionsForFile(
      undefined,
      fileOf(text, 'page.pt'),
      diagnostics[0]!.range.start,
      diagnose(text, onlyRules('method-doc-args')),
    );
    expect(actions.map((action) => action.title)).toEqual([
      'Подавить правило «method-doc-args» в методе',
      'Подавить правило «method-doc-args» в файле',
    ]);
  });
});
