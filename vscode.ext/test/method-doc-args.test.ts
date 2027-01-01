import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'url';
import { offsetToPosition, parse, positionToOffset } from '@parser3-apus/parser';
import { CodeActionKind } from 'vscode-languageserver/node';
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

  it('ignores lowercase Latin prose in colon, ASCII hyphen and empty brackets forms', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aKnown]',
      '## aKnown[$.fieldName[fieldOptions ...]] — вложенное.',
      '## storeTrue: флаг.',
      '## storeTrue:',
      '## store-опция',
      '## dest-правило',
      '## create[] без опций',
      '## zzz — явная ссылка.',
      '## word.opt — опция.',
      '## word[...] — явная ссылка.',
      '## word(...) — явная ссылка.',
      '## aKnwn: опечатка параметра.',
      '## Параметр: кириллица.',
      '## aKnown: известный параметр.',
      '## fieldNmae: вложенное имя.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([
      11,
      12,
      13,
      14,
      15,
      18,
    ]);
    expect(diagnostics[0]?.message).toContain('zzz');
    expect(diagnostics[4]?.message).toContain('aKnwn');
    expect(diagnostics[4]?.message).toContain('; возможно, имелось в\u00a0виду «aKnown»');
    expect(diagnostics[4]?.data).toEqual({ suggestion: 'aKnown' });
    expect(diagnostics[5]?.message).toContain('fieldNmae');
    expect(diagnostics[5]?.message).not.toContain('возможно');
    expect(diagnostics[5]?.data).toBeUndefined();
    const prosePosition = offsetToPosition(text, text.indexOf('storeTrue:') + 1);
    const proseActions = getCodeActionsForFile(
      undefined,
      fileOf(text),
      prosePosition,
      diagnostics,
    );
    expect(
      proseActions.some((action) => action.title === 'Удалить строку комментария'),
    ).toBe(false);
  });

  it('uses nested names and variadic options for lowercase prose closeness', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@aggregate[*aConds]',
      '## aOptions: опции.',
      '## aOptons: опечатка опции.',
      '## aCnds: опечатка variadic-параметра.',
      '## storeTrue: флаг.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([6, 7]);
    expect(diagnostics[0]?.data).toEqual({ suggestion: 'aOptions' });
    expect(diagnostics[1]?.data).toEqual({ suggestion: 'aConds' });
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
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([10, 13]);
    expect(diagnostics[0]?.message).toContain('aMissing');
    expect(diagnostics[1]?.message).toContain('aMissing');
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
    expect(diagnostics[0]?.message).toContain('не читает и\u00a0не пробрасывает');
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

  it('suggests and quick-fixes parameter typos, uppercase starts and keeps prose', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aConds;aOP]',
      '## aOp[AND|OR|NOT]',
      '## AConds — uppercase typo.',
      '## aCnds — missing letter.',
      '## aOPp — extra letter.',
      '## Returns — prose.',
      '## zzz — no confident suggestion.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([5, 6, 7, 8, 10]);
    expect(diagnostics[0]?.message).toContain('; возможно, имелось в\u00a0виду «aOP»');
    expect(diagnostics[0]?.data).toEqual({ suggestion: 'aOP' });
    expect(diagnostics[1]?.message).toContain('; возможно, имелось в\u00a0виду «aConds»');
    expect(diagnostics[1]?.data).toEqual({ suggestion: 'aConds' });
    expect(diagnostics[2]?.message).toContain('; возможно, имелось в\u00a0виду «aConds»');
    expect(diagnostics[3]?.message).toContain('; возможно, имелось в\u00a0виду «aOP»');
    expect(diagnostics[3]?.data).toEqual({ suggestion: 'aOP' });
    expect(diagnostics[4]?.message).not.toContain('возможно');
    expect(diagnostics[4]?.data).toBeUndefined();
    const actions = actionsAt(text, diagnostics[0]!, diagnostics);
    const fix = actions.find((action) => action.title === 'Заменить на «aOP»');
    expect(fix).toBeDefined();
    expect(applyAction(text, fix!)).toContain('## aOP[AND|OR|NOT]');
    const uppercaseFix = actionsAt(text, diagnostics[1]!, diagnostics).find(
      (action) => action.title === 'Заменить на «aConds»',
    );
    expect(applyAction(text, uppercaseFix!)).toContain('## aConds — uppercase typo.');
  });

  it('does not use nested aliases as typo candidates and suggests variadic options', () => {
    const nestedText = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@nested[aFields]',
      '## aFields[$.fieldName[fieldOptions ...]] — описание вложенных.',
      '## fieldNmae — вложенное имя.',
      '## FieldName — проза с заглавной.',
      '  $result[ok]',
    ].join('\n');
    const nested = docArgDiagnostics(diagnose(nestedText));
    expect(nested).toHaveLength(1);
    expect(nested[0]?.message).toContain('fieldNmae');
    expect(nested[0]?.message).not.toContain('возможно');
    expect(nested[0]?.data).toBeUndefined();
    const variadicText = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@aggregate[*aConds]',
      '## aOptons.limit — опечатка параметра.',
      '## aSQLOptons.where — опечатка параметра.',
      '  $result[ok]',
    ].join('\n');
    const variadic = docArgDiagnostics(diagnose(variadicText));
    expect(variadic).toHaveLength(2);
    expect(variadic[0]?.data).toEqual({ suggestion: 'aOptions' });
    expect(variadic[1]?.data).toEqual({ suggestion: 'aSQLOptions' });
  });

  it('suggests and quick-fixes documented option typos with active-voice message', () => {
    const { ws, filePath } = setupWorkspace(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@closed[aOptions]',
        '## aOptions.used — используется.',
        '## aOptions.ussd — опечатка.',
        '  $aOptions.used',
        '  $result[ok]',
      ].join('\n'),
    );
    const diagnostics = docArgDiagnostics(diagnoseWorkspace(ws, filePath));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toBe(
      'Метод @closed не читает и\u00a0не пробрасывает опцию из комментария «aOptions.ussd»; возможно, имелось в\u00a0виду «used»',
    );
    expect(diagnostics[0]?.data).toEqual({ suggestion: 'used' });
    const text = fs.readFileSync(filePath, 'utf8');
    const actions = actionsAt(text, diagnostics[0]!, diagnostics);
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить на «used»',
      'Удалить строку комментария',
      'Подавить правило «method-doc-args» в методе',
      'Подавить правило «method-doc-args» в классе',
    ]);
    const fix = actions.find((action) => action.title === 'Заменить на «used»');
    expect(fix).toBeDefined();
    expect(applyAction(text, fix!)).toContain('## aOptions.used — опечатка.');
  });

  it('treats a strict prefix as close for lowercase prose suppression', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[userID]',
      '## user: описание.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('Документация аргумента «user»');
    expect(diagnostics[0]?.message).toContain('; возможно, имелось в\u00a0виду «userID»');
    expect(diagnostics[0]?.data).toEqual({ suggestion: 'userID' });
  });

  it('suggests and quick-fixes a prefix option typo', () => {
    const { ws, filePath } = setupWorkspace(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@closed[aOptions]',
        '## aOptions.user — опечатка.',
        '  $aOptions.userID',
        '  $result[ok]',
      ].join('\n'),
    );
    const diagnostics = docArgDiagnostics(diagnoseWorkspace(ws, filePath));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toBe(
      'Метод @closed не читает и\u00a0не пробрасывает опцию из комментария «aOptions.user»; возможно, имелось в\u00a0виду «userID»',
    );
    expect(diagnostics[0]?.data).toEqual({ suggestion: 'userID' });
    const text = fs.readFileSync(filePath, 'utf8');
    const actions = actionsAt(text, diagnostics[0]!, diagnostics);
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить на «userID»',
      'Удалить строку комментария',
      'Подавить правило «method-doc-args» в методе',
      'Подавить правило «method-doc-args» в классе',
    ]);
    const fix = actions.find((action) => action.title === 'Заменить на «userID»');
    expect(fix).toBeDefined();
    expect(applyAction(text, fix!)).toContain('## aOptions.userID — опечатка.');
  });

  it('shows the option typo suggestion in the message and keeps it without a suggestion', () => {
    const { ws, filePath } = setupWorkspace(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@closed[aOptions]',
        '## aOptions.leftJoin — используется.',
        '## aOptions.lefJoin — опечатка.',
        '## aOptions.zzzz — без подсказки.',
        '  $aOptions.leftJoin',
        '  $result[ok]',
      ].join('\n'),
    );
    const diagnostics = docArgDiagnostics(diagnoseWorkspace(ws, filePath));
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0]?.message).toBe(
      'Метод @closed не читает и\u00a0не пробрасывает опцию из комментария «aOptions.lefJoin»; возможно, имелось в\u00a0виду «leftJoin»',
    );
    expect(diagnostics[0]?.data).toEqual({ suggestion: 'leftJoin' });
    expect(diagnostics[1]?.message).toBe(
      'Метод @closed не читает и\u00a0не пробрасывает опцию из комментария «aOptions.zzzz»',
    );
    expect(diagnostics[1]?.data).toBeUndefined();
  });

  it('puts the commented handler reason before the option typo suggestion', () => {
    const { ws, filePath } = setupWorkspace(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@closed[aOptions]',
        '## aOptions.showNewButton — активная.',
        '## aOptions.showNewButon — опечатка в закомментированном.',
        '  $aOptions.showNewButton',
        '# $aOptions.showNewButon',
        '  $result[ok]',
      ].join('\n'),
    );
    const diagnostics = docArgDiagnostics(diagnoseWorkspace(ws, filePath));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toBe(
      'Метод @closed не читает и\u00a0не пробрасывает опцию из комментария «aOptions.showNewButon»; код обработки опции в\u00a0методе закомментирован; возможно, имелось в\u00a0виду «showNewButton»',
    );
    expect(diagnostics[0]?.data).toEqual({ suggestion: 'showNewButton' });
  });

  it('suppresses suggested parameter typos with nolint as before', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '# nolint: method-doc-args',
      '@OPTIONS',
      'locals',
      '@run[aConds;aOP]',
      '## aOp — опечатка.',
      '  $result[ok]',
    ].join('\n');
    expect(docArgDiagnostics(diagnose(text))).toEqual([]);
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
      'Удалить строку комментария',
      'Подавить правило «method-doc-args» в методе',
      'Подавить правило «method-doc-args» в файле',
    ]);
  });

  it('offers delete-line quick fix after suggestion and before nolint for a missing parameter', () => {
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aConds;aOP]',
      '## aConds — существующий.',
      '## aOp — опечатка с описанием.',
      '## aOP — ещё один.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = docArgDiagnostics(diagnose(text));
    expect(diagnostics).toHaveLength(1);
    const actions = actionsAt(text, diagnostics[0]!, diagnose(text));
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить на «aOP»',
      'Удалить строку комментария',
      'Подавить правило «method-doc-args» в методе',
      'Подавить правило «method-doc-args» в классе',
    ]);
    const deletion = actions.find((action) => action.title === 'Удалить строку комментария')!;
    expect(deletion.kind).toBe(CodeActionKind.QuickFix);
    expect(deletion.isPreferred).toBeUndefined();
    expect(deletion.diagnostics).toEqual([diagnostics[0]]);
    expect(applyAction(text, deletion)).toBe(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@run[aConds;aOP]',
        '## aConds — существующий.',
        '## aOP — ещё один.',
        '  $result[ok]',
      ].join('\n'),
    );
  });

  it('offers delete-line quick fix without a suggestion and for an unused option', () => {
    const missingText = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aKnown]',
      '## zzz — без подсказки.',
      '  $result[ok]',
    ].join('\n');
    const missing = docArgDiagnostics(diagnose(missingText));
    expect(missing).toHaveLength(1);
    const missingActions = actionsAt(missingText, missing[0]!, diagnose(missingText));
    expect(missingActions.map((action) => action.title)).toEqual([
      'Удалить строку комментария',
      'Подавить правило «method-doc-args» в методе',
      'Подавить правило «method-doc-args» в классе',
    ]);
    expect(applyAction(missingText, missingActions[0]!)).toBe(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@run[aKnown]',
        '  $result[ok]',
      ].join('\n'),
    );

    const { ws, filePath } = setupWorkspace(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@closed[aOptions]',
        '## aOptions.used — используется.',
        '## aOptions.zzzz — лишняя.',
        '  $aOptions.used',
        '  $result[ok]',
      ].join('\n'),
    );
    const unused = docArgDiagnostics(diagnoseWorkspace(ws, filePath));
    expect(unused).toHaveLength(1);
    const text = fs.readFileSync(filePath, 'utf8');
    const unusedActions = actionsAt(text, unused[0]!, unused);
    expect(unusedActions.map((action) => action.title)).toEqual([
      'Удалить строку комментария',
      'Подавить правило «method-doc-args» в методе',
      'Подавить правило «method-doc-args» в классе',
    ]);
    expect(applyAction(text, unusedActions[0]!)).toBe(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@closed[aOptions]',
        '## aOptions.used — используется.',
        '  $aOptions.used',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
  });

  it('deletes only the diagnosed CRLF line and handles the last line without a trailing newline', () => {
    const crlfText = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aKnown]',
      '## aKnown — существующий.',
      '## aMissing — удалить.',
      '  $result[ok]',
      '',
    ].join('\r\n');
    const crlfDiagnostics = docArgDiagnostics(diagnose(crlfText));
    expect(crlfDiagnostics).toHaveLength(1);
    const crlfActions = actionsAt(crlfText, crlfDiagnostics[0]!, crlfDiagnostics);
    const crlfDeletion = crlfActions.find(
      (action) => action.title === 'Удалить строку комментария',
    )!;
    expect(applyAction(crlfText, crlfDeletion)).toBe(
      [
        '@CLASS',
        'DocArgs',
        '@OPTIONS',
        'locals',
        '@run[aKnown]',
        '## aKnown — существующий.',
        '  $result[ok]',
        '',
      ].join('\r\n'),
    );

    const lastText = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aKnown]',
      '## aMissing — последняя строка.',
    ].join('\n');
    const lastDiagnostics = docArgDiagnostics(diagnose(lastText));
    expect(lastDiagnostics).toHaveLength(1);
    const lastActions = actionsAt(lastText, lastDiagnostics[0]!, lastDiagnostics);
    const lastDeletion = lastActions.find(
      (action) => action.title === 'Удалить строку комментария',
    )!;
    expect(applyAction(lastText, lastDeletion)).toBe(
      ['@CLASS', 'DocArgs', '@OPTIONS', 'locals', '@run[aKnown]'].join('\n'),
    );
  });
});
