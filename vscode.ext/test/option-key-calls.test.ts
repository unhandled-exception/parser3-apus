import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'url';
import { validateCatalog } from '@parser3-apus/catalog';
import { offsetToPosition, parse } from '@parser3-apus/parser';
import type { CodeAction, Diagnostic } from 'vscode-languageserver/node';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  getCodeActionsForFile,
  WorkspaceManager,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-option-calls-'));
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

function write(root: string, relative: string, content: string): string {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function setup(): {
  ws: WorkspaceManager;
  target: string;
  wrapper: string;
  calls: string;
  bodyChecks: string;
} {
  const dir = tmpDir();
  const cfg = tmpDir();
  const target = write(
    dir,
    'target.p',
    [
      '@CLASS',
      'Target',
      '@OPTIONS',
      'locals',
      '',
      '@method[aOptions]',
      '## aOptions.limit(10) — лимит.',
      '## aOptions.where{SQL} — условие.',
      '  $aOptions.limit',
      '  $aOptions.where',
      '  $result[ok]',
      '',
      '@open[aOptions]',
      '## aOptions.known — известная опция.',
      '  $self._saved[$aOptions]',
      '  $result[ok]',
      '',
      '@emptyClosed[aOptions]',
      '  $result[ok]',
      '',
      '@CLASS',
      'Router',
      '@OPTIONS',
      'locals',
      '',
      '@create[]',
      '  $result[ok]',
      '',
      '@assign[path;aOptions]',
      '## aOptions.allowedKey — ключ маршрута.',
      '  $result[ok]',
      '',
      '',
    ].join('\n'),
  );
  const wrapper = write(
    dir,
    'wrapper.p',
    [
      '@USE',
      'target.p',
      '@CLASS',
      'Wrapper',
      '@OPTIONS',
      'locals',
      '',
      '@viaParam[aOptions]',
      '  $aOptions.otherKey',
      '  ^Target:method[$aOptions]',
      '',
      '@viaLocal[]',
      '  $lOpts[$.limit(1) $.badKey(2)]',
      '  ^Target:method[$lOpts]',
      '  ^Target:method[$lOpts]',
      '',
      '@viaAlias[aOptions]',
      '  $lOpts[$aOptions]',
      '  $lOpts[$.limit(1)]',
      '  $lOpts[$.badAlias(2)]',
      '  ^Target:method[$lOpts]',
      '',
      '@literalCalls[]',
      '  ^Target:method[$.limit(1)]',
      '  ^Target:method[$.bogus(1)]',
      '  ^Target:method[$.limti(1)]',
      '',
      '@openCall[]',
      '  ^Target:open[$.anything(1)]',
      '',
      '@emptyClosedCall[]',
      '  ^Target:emptyClosed[$.anything(1)]',
      '',
      '@render[path;aOptions]',
      '## aOptions.allowedKey — ключ render.',
      '  $result[ok]',
      '',
      '@include[path;aOptions]',
      '## aOptions.allowedKey — ключ include.',
      '  $result[ok]',
      '',
      '@exceptions[]',
      '  $router[^Router::create[]]',
      '  ^self.render[path][$.bogus(1)]',
      '  ^self.include[path][$.bogus(1)]',
      '  ^router.assign[path;$.bogus(1)]',
      '',
      '',
    ].join('\n'),
  );
  write(
    dir,
    'multi_a.p',
    [
      '@CLASS',
      'Multi',
      '@OPTIONS',
      'partial',
      '',
      '@pick[aOptions]',
      '## aOptions.alpha — часть A.',
      '  $aOptions.alpha',
      '  $result[ok]',
      '',
      '@pickOpen[aOptions]',
      '## aOptions.gamma — часть A.',
      '  $aOptions.gamma',
      '  $result[ok]',
      '',
      '@pickMixed[aOptions]',
      '## aOptions.gamma — документированная часть A.',
      '  $result[ok]',
      '',
    ].join('\n'),
  );
  const calls = write(
    dir,
    'multi_b.p',
    [
      '@CLASS',
      'Multi',
      '@OPTIONS',
      'partial',
      '',
      '@pick[aOptions]',
      '## aOptions.beta — часть B.',
      '  $aOptions.beta',
      '  $result[ok]',
      '',
      '@pickOpen[aOptions]',
      '  $self._save[$aOptions]',
      '  $result[ok]',
      '',
      '@pickMixed[]',
      '  $result[ok]',
      '',
      '@CLASS',
      'CallMulti',
      '@OPTIONS',
      'locals',
      '',
      '@run[]',
      '  ^Multi:pick[$.bogus(1)]',
      '  ^Multi:pickOpen[$.bogus(1)]',
      '  ^Multi:pickMixed[$.bogus(1)]',
      '',
    ].join('\n'),
  );
  const bodyChecks = write(
    dir,
    'body_checks.p',
    [
      '@CLASS',
      'BodyChecks',
      '@OPTIONS',
      'locals',
      '',
      '@run[aOptions]',
      '## aOptions.limit — лимит.',
      '  $aOptions.lmit[1]',
      '  $self.model[^Model::create[]]',
      '  ^self.model.new[$.IsAdmin(true)]',
      '',
      '@CLASS',
      'Model',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  ^self.addFields[$.isAdmin[]]',
      '',
    ].join('\n'),
  );
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return {
    ws: new WorkspaceManager([dir], loaded.snapshot),
    target,
    wrapper,
    calls,
    bodyChecks,
  };
}

function diagnose(ws: WorkspaceManager, filePath: string): Diagnostic[] {
  const { file, project } = ws.locate(pathToFileURL(fs.realpathSync(filePath)).href);
  expect(file).toBeDefined();
  expect(project).toBeDefined();
  return collectDiagnostics({
    file: file!,
    project,
    rules: onlyRules('option-key'),
  }).filter((item) => item.code === 'option-key');
}

function actionsAt(
  ws: WorkspaceManager,
  filePath: string,
  diagnostic: Diagnostic,
  diagnostics: Diagnostic[],
): CodeAction[] {
  const { file, project } = ws.locate(pathToFileURL(fs.realpathSync(filePath)).href);
  return getCodeActionsForFile(
    project,
    file!,
    diagnostic.range.start,
    diagnostics,
  );
}

describe('option-key diagnostics for call option arguments', () => {
  it('reports unknown literal keys with sorted allowed options and offers a typo quick fix', () => {
    const { ws, wrapper } = setup();
    const diagnostics = diagnose(ws, wrapper);
    const callDiagnostics = diagnostics.filter(
      (item) => item.message.includes('не принимает опцию'),
    );
    expect(callDiagnostics).toHaveLength(6);
    const byLine = (line: number) =>
      callDiagnostics.find((item) => item.range.start.line === line)!;
    expect(byLine(24).message).toBe(
      'Метод @method не принимает опцию «aOptions.bogus»; допустимые опции: aOptions.limit, aOptions.where',
    );
    expect(byLine(25).message).toContain('Метод @method не принимает опцию «aOptions.limti»');
    const actions = actionsAt(ws, wrapper, byLine(25), diagnostics);
    const replace = actions.find((action) => action.title === 'Заменить на «limit»');
    expect(replace).toBeDefined();
    expect(
      actions.some((action) => action.title === 'Удалить строку комментария'),
    ).toBe(false);
    expect(
      replace?.edit?.changes?.[pathToFileURL(fs.realpathSync(wrapper)).href]?.[0],
    ).toMatchObject({ newText: 'limit' });
    expect(diagnostics.some((item) => item.range.start.line === 28)).toBe(false);
    expect(byLine(31).message).toBe(
      'Метод @emptyClosed не принимает опцию «aOptions.anything»; допустимые опции: —',
    );
  });

  it('checks locally introduced literal keys in locals and aliases at every call site', () => {
    const { ws, wrapper } = setup();
    const text = fs.readFileSync(wrapper, 'utf8');
    const diagnostics = diagnose(ws, wrapper).filter(
      (item) => item.message.includes('не принимает опцию'),
    );
    const lines = diagnostics.map((item) => item.range.start.line);
    expect(lines).toEqual([13, 14, 20, 24, 25, 31]);
    expect(diagnostics[0]?.message).toBe(
      'Метод @method не принимает опцию «aOptions.badKey»; допустимые опции: aOptions.limit, aOptions.where',
    );
    expect(diagnostics[1]?.message).toBe(diagnostics[0]?.message);
    const bodyLine = text.split('\n')[13]!;
    expect(
      bodyLine.slice(
        diagnostics[0]!.range.start.character,
        diagnostics[0]!.range.end.character,
      ),
    ).toBe('$lOpts');
    expect(diagnostics[2]?.message).toBe(
      'Метод @method не принимает опцию «aOptions.badAlias»; допустимые опции: aOptions.limit, aOptions.where',
    );
    expect(diagnostics[3]?.message).toContain('«aOptions.bogus»');
    expect(diagnostics[4]?.message).toContain('«aOptions.limti»');
  });

  it('prints the option parameter prefix and active voice in call messages', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'sql_target.p',
      [
        '@CLASS',
        'SqlTarget',
        '@OPTIONS',
        'locals',
        '',
        '@query[aSQLOptions]',
        '## aSQLOptions.limit(10) — лимит.',
        '  $aSQLOptions.limit',
        '  $result[ok]',
        '',
        '@other[aQueryOptions]',
        '## aQueryOptions.limit(10) — лимит.',
        '  $aQueryOptions.limit',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'sql_caller.p',
      [
        '@USE',
        'sql_target.p',
        '@CLASS',
        'SqlCaller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^SqlTarget:query[$.limti(1)]',
        '  ^SqlTarget:other[$.limti(1)]',
        '  ^apus/crypto:aesEncrypt[$lData;$lSecret;$.bogus(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(3);
    const byMethod = (method: string) =>
      diagnostics.find((diagnostic) => diagnostic.message.includes(`@${method} `))!;
    expect(byMethod('query').message).toBe(
      'Метод @query не принимает опцию «aSQLOptions.limti»; допустимые опции: aSQLOptions.limit; возможно, имелось в виду «aSQLOptions.limit»',
    );
    expect(
      (byMethod('query').data as { suggestion?: string } | undefined)?.suggestion,
    ).toBe('limit');
    expect(byMethod('other').message).toBe(
      'Метод @other не принимает опцию «aQueryOptions.limti»; допустимые опции: aQueryOptions.limit; возможно, имелось в виду «aQueryOptions.limit»',
    );
    expect(byMethod('aesEncrypt').message).toContain(
      'Метод @aesEncrypt не принимает опцию «$.bogus»',
    );
    expect(byMethod('aesEncrypt').message).toContain('допустимые опции: $.bits');
    expect(byMethod('aesEncrypt').message).not.toContain('options.bogus');
    const actions = actionsAt(ws, caller, byMethod('query'), diagnostics);
    const replace = actions.find((action) => action.title === 'Заменить на «limit»');
    expect(replace).toBeDefined();
    expect(
      replace?.edit?.changes?.[pathToFileURL(fs.realpathSync(caller)).href]?.[0]?.range,
    ).toEqual(byMethod('query').range);
  });

  it('accepts keys read through method calls on option values in the target method', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'chunks.p',
      [
        '@CLASS',
        'Chunks',
        '@OPTIONS',
        'locals',
        '',
        '@parallelChunks[aOptions]',
        '## aOptions.all(false) — обрабатывать все.',
        '## aOptions.monthes — месяцы.',
        '  ^if(^aOptions.all.bool(false)){$result[all]}',
        '  ^if(^aOptions.contains[monthes]){$result[monthes]}',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'chunks.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[bAll]',
        '  ^Chunks:parallelChunks[$.all($bAll) $.monthes[1]]',
        '  ^Chunks:parallelChunks[$.all($bAll) $.bogus(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toBe(
      'Метод @parallelChunks не принимает опцию «aOptions.bogus»; допустимые опции: aOptions.all, aOptions.monthes',
    );
  });

  it('does not reject keys handled by enclosing methods or other callees on pass-through', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'base.p',
      [
        '@CLASS',
        'Base',
        '@OPTIONS',
        'locals',
        '',
        '@__init__[aThis;aOptions]',
        '## aOptions.export — экспорт миксина.',
        '  $aOptions.export',
        '  $result[ok]',
        '',
        '@create[aOptions]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const derived = write(
      dir,
      'derived.p',
      [
        '@USE',
        'base.p',
        '@CLASS',
        'Derived',
        '@BASE',
        'Base',
        '@OPTIONS',
        'locals',
        '',
        '@__init__[aThis;aOptions]',
        '## aOptions.exportFields — экспортируемые поля.',
        '## aOptions.exportModulesProperty(false) — отдавать модули.',
        '  ^BASE:__init__[$aThis;$aOptions]',
        '  $self._exportFields[^hash::create[$aOptions.exportFields]]',
        '  ^if(^aOptions.exportModulesProperty.bool(false)){$result[ok]}',
        '  $result[ok]',
        '',
        '@create[aOptions]',
        '## aOptions.ownOption — собственная опция.',
        '  $aOptions.ownOption',
        '  ^BASE:create[$aOptions]',
        '  $result[ok]',
        '',
        '@_format[aValue;aOptions]',
        '## aOptions.skipSummaFraction — без дробной части.',
        '  $result[^aOptions.skipSummaFraction.bool(false)]',
        '',
        '@print[aRequest;aOptions]',
        '## aOptions.fontSize — размер шрифта.',
        '## aOptions.hideAccounts — скрыть счета.',
        '  $lFontSize[^ifdef[$aOptions.fontSize]{20pt}]',
        '  ^if($aOptions.hideAccounts){$result[ok]}',
        '  $result[^self._format[1;$aOptions]]',
        '',
        '@relay[aOptions]',
        '## aOptions.ownRelay — опция relay.',
        '  $aOptions.ownRelay',
        '  $result[^self._format[1;$aOptions]]',
        '',
        '@top[aOptions]',
        '## aOptions.topOption — опция top.',
        '  $aOptions.topOption',
        '  $result[^self.relay[$aOptions]]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    expect(
      diagnose(ws, derived).filter((item) => item.message.includes('не принимает опцию')),
    ).toEqual([]);
  });

  it('reports only locally introduced keys not consumed locally or accepted by a recipient', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'helper.p',
      [
        '@CLASS',
        'Helper',
        '@OPTIONS',
        'locals',
        '',
        '@takeFoo[aOptions]',
        '## aOptions.foo — ключ foo.',
        '  $result[^aOptions.foo.int(0)]',
        '',
        '@takeBar[aOptions]',
        '## aOptions.bar — ключ bar.',
        '  $result[^aOptions.bar.int(0)]',
        '',
        '@takeNothing[aOptions]',
        '## aOptions.allowed — разрешённый ключ.',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'helper.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $lShared[$.foo(1) $.bar(2) $.own(3)]',
        '  $lShared.own',
        '  ^Helper:takeFoo[$lShared]',
        '  ^Helper:takeBar[$lShared]',
        '  $lBad[$.foo(1) $.bad(2)]',
        '  $lBad.foo',
        '  ^Helper:takeFoo[$lBad]',
        '  ^Helper:takeNothing[$lBad]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([14, 15]);
    expect(diagnostics.every((item) => item.message.includes('«aOptions.bad»'))).toBe(true);
  });

  it('reports mutated parameter literals and respects documented local keys', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.limit — лимит.',
        '  $result[^aOptions.limit.int(0)]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@mutate[aOptions]',
        '  $aOptions.newKey[1]',
        '  ^Target:method[$aOptions]',
        '  $result[ok]',
        '',
        '@documentedLocal[]',
        '## lOpts.documentedKey — документированная опция локального хеша.',
        '  $lOpts[$.documentedKey(1) $.badUnread(2)]',
        '  ^Target:method[$lOpts]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([9, 15]);
    expect(diagnostics[0]?.message).toContain('Метод @method не принимает опцию «aOptions.newKey»');
    expect(diagnostics[1]?.message).toContain('Метод @method не принимает опцию «aOptions.badUnread»');
  });

  it('checks local keys before an unknown recipient and opens the set after it', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'helper.p',
      [
        '@CLASS',
        'Helper',
        '@OPTIONS',
        'locals',
        '',
        '@documented[aOptions]',
        '## aOptions.allowed — разрешённый ключ.',
        '  $aOptions.allowed',
        '  $result[ok]',
        '',
        '@undocumented[aOptions]',
        '  $aOptions.known',
        '  $result[ok]',
        '',
        '@plain[data]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'helper.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $lOpts[$.allowed(1) $.extraForUndocumented(2)]',
        '  ^Helper:documented[$lOpts]',
        '  ^Helper:undocumented[$lOpts]',
        '  $lOther[$.allowed(1) $.extraForPlain(2)]',
        '  ^Helper:documented[$lOther]',
        '  ^Helper:plain[$lOther]',
        '  $lUnknown[$.allowed(1) $.extraForUnknown(2)]',
        '  ^Helper:documented[$lUnknown]',
        '  ^unknown:helper[$lUnknown]',
        '  ^Helper:documented[$lOther]',
        '  ^Helper:documented[$lUnknown]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([9, 10, 12, 15]);
    expect(diagnostics[0]?.message).toBe(
      'Метод @documented не принимает опцию «aOptions.extraForUndocumented»; допустимые опции: aOptions.allowed',
    );
    expect(diagnostics[1]?.message).toBe(
      'Метод @undocumented не принимает опцию «aOptions.extraForUndocumented»; допустимые опции: aOptions.known',
    );
    expect(diagnostics[2]?.message).toBe(
      'Метод @documented не принимает опцию «aOptions.extraForPlain»; допустимые опции: aOptions.allowed',
    );
    expect(diagnostics[3]?.message).toBe(
      'Метод @documented не принимает опцию «aOptions.extraForUnknown»; допустимые опции: aOptions.allowed',
    );
  });

  it('checks undocumented option parameters by actual usage', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'plain.p',
      [
        '@CLASS',
        'Plain',
        '@OPTIONS',
        'locals',
        '',
        '@undocumented[aOptions]',
        '  $aOptions.known',
        '  $result[ok]',
        '',
        '@documented[aOptions]',
        '## aOptions.allowed — разрешённый ключ.',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'plain.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Plain:undocumented[$.anything(1)]',
        '  ^Plain:documented[$.bogus(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0]?.range.start.line).toBe(8);
    expect(diagnostics[0]?.message).toBe(
      'Метод @undocumented не принимает опцию «aOptions.anything»; допустимые опции: aOptions.known',
    );
    expect(diagnostics[1]?.range.start.line).toBe(9);
    expect(diagnostics[1]?.message).toBe(
      'Метод @documented не принимает опцию «aOptions.bogus»; допустимые опции: —',
    );
  });

  it('checks literal keys against the audited builtin catalog options', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const caller = write(
      dir,
      'builtin_options.p',
      [
        '@CLASS',
        'BuiltinOptions',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $lText[value]',
        '  $lJson[^json:string[$lText;$.one-line(true) $.array[compact] $.customType[$lHandler]]]',
        '  $lParsed[^json:parse[$lText;$.depthh(1)]]',
        '  $lCurl[^curl:load[$.url[http://example.com] $.http_version[1.1]]]',
        '  ^curl:options[$.library[libcurl.so] $.http_version[1.1]]',
        '  ^curl:options[$.bogus[1]]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([8, 11]);
    expect(diagnostics[0]?.message).toContain('Метод @parse не принимает опцию «$.depthh»');
    expect(diagnostics[1]?.message).toContain('Метод @options не принимает опцию «$.bogus»');
    expect(diagnostics[1]?.message).not.toContain('options.bogus');
  });

  it('checks builtin overloaded option arguments and ignores hash data', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const bogusLines = [
      '^use[f.p; $.bogus_use(1)]',
      '^file::load[text;253_json.txt; $.bogus_load(1)]',
      '^file::load[text;253_json.txt;name; $.bogus_load2(1)]',
      '^file::create[$content; $.bogus_create(1)]',
      '^file::create[text;f.p;$content; $.bogus_create3(1)]',
      '^table::create{data}[$.bogus_table_create(1)]',
      '^table::create[nameless]{data}[$.bogus_table_create2(1)]',
      '^table::load[f.p; $.bogus_table_load(1)]',
      '^table::load[nameless;f.p; $.bogus_table_load2(1)]',
      '^table::save[f.p; $.bogus_table_save(1)]',
      '^table::save[nameless;f.p; $.bogus_table_save2(1)]',
      '^string::save[f.p; $.bogus_string_save(1)]',
      '^string::save[append;f.p; $.bogus_string_save2(1)]',
      '^table.append{data}[$.bogus_append(1)]',
      '$lSelect[^array.select[key;value](expression)[$.bogus_select(1)]]',
      '$lHashSelect[^hash.select[key;value](expression)[$.bogus_hash_select(1)]]',
    ];
    const validLines = [
      '^use[f.p; $.origin[local] $.replace(true)]',
      '^file::load[text;253_json.txt; $.limit(1024) $.timeout(5)]',
      '^file::load[text;253_json.txt;name; $.limit(1024)]',
      '^file::create[$content; $.mode[text] $.name[x.txt]]',
      '^file::create[text;f.p;$content; $.charset[utf-8]]',
      '^table::create{data}[$.reverse(true)]',
      '^table::create[nameless]{data}[$.limit(10)]',
      '^table::load[f.p; $.separator[,]]',
      '^table::load[nameless;f.p; $.separator[,]]',
      '^table::save[f.p; $.bom(true)]',
      '^table::save[nameless;f.p; $.bom(true)]',
      '^string::save[f.p; $.bom(true)]',
      '^string::save[append;f.p; $.bom(true)]',
      '$lSelect[^array.select[key;value](expression)[$.limit(5)]]',
      '$lHashSelect[^hash.select[key;value](expression)[$.default[value] $.reverse(true)]]',
    ];
    const hashDataLines = [
      '$lRow[$.name[value]]',
      '^table.append[$.name[value]]',
      '^table.append[$lRow]',
    ];
    const lines = [
      '@CLASS',
      'BuiltinOverloads',
      '@OPTIONS',
      'locals',
      '',
      '@run[]',
      ...bogusLines.map((line) => `  ${line}`),
      ...validLines.map((line) => `  ${line}`),
      ...hashDataLines.map((line) => `  ${line}`),
      '  $result[ok]',
      '',
    ];
    const caller = write(dir, 'builtin_overloads.p', lines.join('\n'));
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(bogusLines.length);
    const byLine = new Map(
      diagnostics.map((item) => [lines[item.range.start.line], item.message]),
    );
    const expectedKeys: Array<[string, string]> = [
      ['^use[f.p; $.bogus_use(1)]', '$.bogus_use'],
      ['^file::load[text;253_json.txt; $.bogus_load(1)]', '$.bogus_load'],
      ['^file::load[text;253_json.txt;name; $.bogus_load2(1)]', '$.bogus_load2'],
      ['^file::create[$content; $.bogus_create(1)]', '$.bogus_create'],
      ['^file::create[text;f.p;$content; $.bogus_create3(1)]', '$.bogus_create3'],
      ['^table::create{data}[$.bogus_table_create(1)]', '$.bogus_table_create'],
      ['^table::create[nameless]{data}[$.bogus_table_create2(1)]', '$.bogus_table_create2'],
      ['^table::load[f.p; $.bogus_table_load(1)]', '$.bogus_table_load'],
      ['^table::load[nameless;f.p; $.bogus_table_load2(1)]', '$.bogus_table_load2'],
      ['^table::save[f.p; $.bogus_table_save(1)]', '$.bogus_table_save'],
      ['^table::save[nameless;f.p; $.bogus_table_save2(1)]', '$.bogus_table_save2'],
      ['^string::save[f.p; $.bogus_string_save(1)]', '$.bogus_string_save'],
      ['^string::save[append;f.p; $.bogus_string_save2(1)]', '$.bogus_string_save2'],
      ['^table.append{data}[$.bogus_append(1)]', '$.bogus_append'],
      ['$lSelect[^array.select[key;value](expression)[$.bogus_select(1)]]', '$.bogus_select'],
      ['$lHashSelect[^hash.select[key;value](expression)[$.bogus_hash_select(1)]]', '$.bogus_hash_select'],
    ];
    for (const [line, key] of expectedKeys) {
      const message = byLine.get(`  ${line}`);
      expect(message, line).toContain(`не принимает опцию «${key}»`);
    }
    expect(byLine.get('  ^use[f.p; $.bogus_use(1)]')).toContain(
      'допустимые опции: $.main, $.origin, $.replace',
    );
    expect(byLine.get('  ^file::create[$content; $.bogus_create(1)]')).toContain(
      'допустимые опции: $.charset, $.content-type, $.from-charset, $.mode, $.name, $.to-charset',
    );
    for (const message of byLine.values()) {
      expect(message).not.toMatch(
        /«(?:filename|content|data|path|name|options|append)\./,
      );
    }
  });

  it('falls back to named options hash catalog parameters when explicit indexes are absent', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        classes: [
          {
            id: 'class.foo',
            name: 'foo',
            methods: [
              {
                name: 'bar',
                callSyntax: 'any',
                parameters: [{ name: 'options hash' }],
                options: [{ name: 'limit' }],
                optionsOpen: false,
              },
            ],
          },
        ],
      }),
    );
    const caller = write(
      dir,
      'called.p',
      [
        '@CLASS',
        'Called',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^foo:bar[$.bogus(1)]',
        '  ^foo:bar[$.limit(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toBe(
      'Метод @bar не принимает опцию «$.bogus»; допустимые опции: $.limit',
    );
  });

  it('unions partial receiver candidates and skips open candidate sets', () => {
    const { ws, calls } = setup();
    const diagnostics = diagnose(ws, calls);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toBe(
      'Метод @pick не принимает опцию «aOptions.bogus»; допустимые опции: aOptions.alpha, aOptions.beta',
    );
  });

  it('keeps render/include/router.assign hash context excluded', () => {
    const { ws, wrapper } = setup();
    const diagnostics = diagnose(ws, wrapper);
    expect(
      diagnostics.filter((item) => item.range.start.line >= 40),
    ).toEqual([]);
  });

  it('keeps existing documented-option and ORM checks', () => {
    const { ws, bodyChecks } = setup();
    const diagnostics = diagnose(ws, bodyChecks);
    expect(diagnostics.some((item) => item.message.includes('документированной опцией'))).toBe(true);
    expect(diagnostics.some((item) => item.message.includes('Поле ORM'))).toBe(true);
  });

  it('suggests a prefix option key and offers a quick fix', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.userID\u00a0— идентификатор.',
        '  $aOptions.userID',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Target:method[$.user(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('«aOptions.user»');
    expect(diagnostics[0]?.message).toContain(
      '; возможно, имелось в\u00a0виду «aOptions.userID»',
    );
    expect(diagnostics[0]?.data).toEqual({ suggestion: 'userID' });
    const actions = actionsAt(ws, caller, diagnostics[0]!, diagnostics);
    const replace = actions.find((action) => action.title === 'Заменить на «userID»');
    expect(replace).toBeDefined();
    expect(
      replace?.edit?.changes?.[pathToFileURL(fs.realpathSync(caller)).href]?.[0],
    ).toMatchObject({ newText: 'userID' });
  });

  it('adds typo suggestions to literal call keys and local hash messages', async () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.limit — лимит.',
        '  $aOptions.limit',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $lOpts[$.limti(1)]',
        '  ^Target:method[$lOpts]',
        '  ^Target:method[$.limti(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([9, 10]);
    expect(diagnostics[0]?.message).toContain(
      '; возможно, имелось в виду «aOptions.limit»',
    );
    expect(
      (diagnostics[0]?.data as { suggestion?: string } | undefined)?.suggestion,
    ).toBeUndefined();
    expect(diagnostics[1]?.message).toContain(
      '; возможно, имелось в виду «aOptions.limit»',
    );
    expect(
      (diagnostics[1]?.data as { suggestion?: string } | undefined)?.suggestion,
    ).toBe('limit');
    const localActions = actionsAt(ws, caller, diagnostics[0]!, diagnostics);
    expect(
      localActions.some((action) => action.title.startsWith('Заменить на «')),
    ).toBe(false);
    const literalActions = actionsAt(ws, caller, diagnostics[1]!, diagnostics);
    const replace = literalActions.find((action) => action.title === 'Заменить на «limit»');
    expect(replace).toBeDefined();
    expect(
      replace?.edit?.changes?.[pathToFileURL(fs.realpathSync(caller)).href]?.[0],
    ).toMatchObject({ newText: 'limit' });
  });

  it('adds suggestions and quick fixes for documented options and ORM keys', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const model = write(
      dir,
      'model.p',
      [
        '@CLASS',
        'Item',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  ^self.addFields[',
        '    $.login[$.dbField[login]]',
        '    $.limit[$.dbField[limit]]',
        '    $.status[$.dbField[status]]',
        '  ]',
        '@defaults[]',
        '  $self._defaultOrderBy[$.limti[asc]]',
        '  $self._defaultGroupBy[$.statsu]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'model.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[aOptions]',
        '## aOptions.limit — лимит.',
        '  $aOptions.lmit[1]',
        '  $self.model[^Item::create[]]',
        '  ^self.model.new[$.logn(1)]',
        '  ^self.model.modify[$id][$.limti(1)]',
        '  ^self.model.shift[$status][$id][$.statsu(1)]',
        '  ^self.model.modifyAll[$filter][$.logni(1)]',
        '  ^self.model.all[$filter][$.orderBy[$.limti[asc]] $.groupBy[$.logni[asc]]]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const callerDiagnostics = diagnose(ws, caller);
    const modelDiagnostics = diagnose(ws, model);
    expect(callerDiagnostics).toHaveLength(7);
    expect(modelDiagnostics).toHaveLength(2);
    const expectSuggestion = (
      filePath: string,
      diagnostics: Diagnostic[],
      key: string,
      suggestion: string,
    ): void => {
      const diagnostic = diagnostics.find(
        (item) =>
          item.message.includes(`«${key}»`) &&
          (item.data as { suggestion?: string } | undefined)?.suggestion === suggestion,
      );
      expect(diagnostic, `${key} -> ${suggestion}`).toBeDefined();
      const actions = actionsAt(ws, filePath, diagnostic!, diagnostics);
      const replace = actions.find(
        (action) => action.title === `Заменить на «${suggestion}»`,
      );
      expect(replace, `${key} quick fix`).toBeDefined();
      expect(
        replace?.edit?.changes?.[pathToFileURL(fs.realpathSync(filePath)).href]?.[0],
      ).toMatchObject({ newText: suggestion });
    };
    expectSuggestion(caller, callerDiagnostics, 'aOptions.lmit', 'limit');
    expectSuggestion(caller, callerDiagnostics, 'logn', 'login');
    expectSuggestion(caller, callerDiagnostics, 'limti', 'limit');
    expectSuggestion(caller, callerDiagnostics, 'statsu', 'status');
    expectSuggestion(caller, callerDiagnostics, 'logni', 'login');
    expectSuggestion(model, modelDiagnostics, 'limti', 'limit');
    expectSuggestion(model, modelDiagnostics, 'statsu', 'status');
    expect(callerDiagnostics.some((item) => item.message.includes('Ключ orderBy «limti»'))).toBe(true);
    expect(callerDiagnostics.some((item) => item.message.includes('Ключ groupBy «logni»'))).toBe(true);
  });

  it('supports nolint and suppression quick fixes', async () => {
    const { ws, wrapper } = setup();
    const text = fs.readFileSync(wrapper, 'utf8');
    const diagnostics = diagnose(ws, wrapper);
    const target = diagnostics.find((item) => item.message.includes('«aOptions.bogus»'))!;
    const actions = actionsAt(ws, wrapper, target, diagnostics);
    expect(actions.map((action) => action.title)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Подавить правило «option-key»'),
      ]),
    );
    const suppressed = text.replace(
      '@CLASS\nWrapper',
      '@CLASS\nWrapper\n# nolint: option-key',
    );
    await ws.updateOpenDocumentAsync(
      pathToFileURL(fs.realpathSync(wrapper)).href,
      suppressed,
      parse(suppressed, { file: wrapper }),
    );
    expect(diagnose(ws, wrapper)).toEqual([]);
  });
});

describe('option-key and hash.fields link helper noise', () => {
  it('does not flag arbitrary query options of linkTo-like method while guarded fields stays closed', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const filePath = write(
      dir,
      'links.p',
      [
        '@CLASS',
        'Linker',
        '@OPTIONS',
        'locals',
        '',
        '@linkTo[aAction;aOptions]',
        '  $lArgs[^hash::create[$aOptions.fields]]',
        '  $result[ok]',
        '',
        '@guarded[aOptions]',
        '  ^if(^aOptions.contains[fields]){',
        '    $l[^hash::create[$aOptions.fields]]',
        '  }',
        '  $result[ok]',
        '',
        '@run[]',
        '  ^self.linkTo[page;$.page[1] $.query[test]]',
        '  ^self.guarded[$.bogus[1]]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const file = project.getFile(filePath)!;
    const diagnostics = collectDiagnostics({
      file,
      project,
      rules: onlyRules('option-key'),
    });
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('aOptions.bogus');
  });
});

describe('option-key comments and local hash ordering', () => {
  it('ignores comments in call and local hash literals and uses optionEntries with fallback', async () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.limit — лимит.',
        '## aOptions.a — ключ a.',
        '  $aOptions.limit',
        '  $aOptions.a',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Target:method[',
        '# $.bogus(1)',
        '# $.limt(2)',
        '    $.limit(1)',
        '  ]',
        '  $lOpts[$.limit(1)',
        '# $.bogus(3)',
        '  ]',
        '  ^Target:method[$lOpts]',
        '  ^Target:method[$.limit(# $.commentBogus(4)',
        '1) $.a[$.nestedHidden(1)]]',
        '  ^Target:method[',
        '## $.commentBogus(5)',
        '    $.limit(1)',
        '  ]',
        '  ^Target:method[$.limit(1) $.bogusFallback]',
        '  ^Target:method[$.limt(1) ^foo[$.inner(2)]]',
        '  $lExpr[$.limit(# $.commentBogus(6)',
        '1)]',
        '  ^Target:method[$lExpr]',
        '  $lCreate[^hash::create[$.limit(1) $.bogusCreate(2)',
        '# $.commentCreate(7)',
        '  ]]',
        '  ^Target:method[$lCreate]',
        '  $lUnion[$.limit(1)]',
        '  $lUnion[^hash::add[$lUnion;$.limit(2) $.bogusUnion(3)',
        '# $.commentUnion(8)',
        '  ]]',
        '  ^Target:method[$lUnion]',
        '  ^Target:method[$.bareUnknown]',
        '  $lSpace[ $.limit(1) $.bogusSpace(2)',
        '# $.commentSpace(3)',
        '  ]',
        '  ^Target:method[$lSpace]',
        '  ^Target:method[$.limit(1) $.ключ(2)]',
        '  $lLeadUnion[^hash::create[',
        '# $.leadUnionComment(1)',
        '    $.limit(1) $.bogusLeadUnion(2)',
        '  ]]',
        '  ^Target:method[$lLeadUnion]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(8);
    const messages = diagnostics.map((item) => item.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining('«aOptions.bogusFallback»'),
        expect.stringContaining('«aOptions.bareUnknown»'),
        expect.stringContaining('«aOptions.bogusCreate»'),
        expect.stringContaining('«aOptions.bogusUnion»'),
        expect.stringContaining('«aOptions.bogusSpace»'),
        expect.stringContaining('«aOptions.ключ»'),
        expect.stringContaining('«aOptions.bogusLeadUnion»'),
      ]),
    );
    const limt = messages.find((message) => message.includes('«aOptions.limt»'));
    expect(limt).toContain('; возможно, имелось в виду «aOptions.limit»');
    const callerText = fs.readFileSync(caller, 'utf8');
    const located = ws.locate(pathToFileURL(fs.realpathSync(caller)).href);
    const commentPosition = offsetToPosition(
      callerText,
      callerText.indexOf('$.limt') + '$.'.length + 1,
    );
    const commentActions = getCodeActionsForFile(
      located.project,
      located.file!,
      commentPosition,
      diagnostics,
    );
    expect(
      commentActions.some(
        (action) =>
          action.title.startsWith('Заменить на «limit»') ||
          action.title === 'Удалить строку комментария',
      ),
    ).toBe(false);
  });

  it('skips top-level expression comments in round option arguments', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.limit — лимит.',
        '  $aOptions.limit',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Target:method($.limt(1) # $.topCommentBogus(9)',
        ')',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('«aOptions.limt»');
    expect(diagnostics[0]?.message).not.toContain('topCommentBogus');
  });

  it('keeps indented hash lines as real keys according to Parser3 tokens', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.limit — лимит.',
        '  $aOptions.limit',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Target:method[',
        '    # $.indentedKey(1)',
        '    $.limit(1)',
        '  ]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('«aOptions.indentedKey»');
  });

  it('checks Unicode option keys documented for a non-Options parameter', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOpts]',
        '## aOpts.ключ — ключ.',
        '  $aOpts.ключ',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Target:method[$.ключ(1) $.богус(2)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('«aOpts.богус»');
    expect(diagnostics[0]?.message).toContain('допустимые опции: aOpts.ключ');
  });

  it('keeps known closed contracts checked inside branches and loops', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@methodAC[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.c — ключ c.',
        '  $aOptions.a',
        '  $aOptions.c',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $l[$.foo(1)]',
        '  ^if($flag){',
        '    ^Target:methodAC[$l]',
        '  }',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics.every((item) => item.message.includes('«aOptions.foo»'))).toBe(true);
  });

  it('keeps a known closed contract checked inside a loop without local writes', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@methodAC[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.c — ключ c.',
        '  $aOptions.a',
        '  $aOptions.c',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $l[$.foo(1)]',
        '  ^foreach[$items;item]{',
        '    ^Target:methodAC[$l]',
        '  }',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('«aOptions.foo»');
  });

  it('recognizes a braced closed recipient wrapped in comments', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@methodAB[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.b — ключ b.',
        '  $aOptions.a',
        '  $aOptions.b',
        '  $result[ok]',
        '',
        '@methodAC[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.c — ключ c.',
        '  $aOptions.a',
        '  $aOptions.c',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $l[$.a(1) $.b(2)]',
        '  ^Target:methodAB[',
        '    ${l}',
        '# хвостовой комментарий',
        '  ]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(0);
  });

  it('recognizes an open recipient wrapped in leading and trailing comments', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@methodAC[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.c — ключ c.',
        '  $aOptions.a',
        '  $aOptions.c',
        '  $result[ok]',
        '',
        '@openMethod[aOptions]',
        '## aOptions.known — известная опция.',
        '  $self._saved[$aOptions]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $l[$.a(1) $.foo(2)]',
        '  ^Target:openMethod[',
        '# старые опции',
        '    $l',
        '  ]',
        '  ^Target:methodAC[',
        '    $l',
        '# хвостовой комментарий',
        '  ]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(0);
  });

  it('recognizes comments around variables in aliases and hash operations', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@methodAC[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.c — ключ c.',
        '  $aOptions.a',
        '  $aOptions.c',
        '  $result[ok]',
        '',
        '@relay[aOptions]',
        '  ^foreach[$aOptions',
        '# комментарий',
        '    ;item',
        '  ]{$result[ok]}',
        '  $result[ok]',
        '',
        '@commentOnly[aOptions]',
        '  $self._saved[1',
        '# $aOptions',
        '  ]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $l[$.foo(1)]',
        '  $alias[$l',
        '# alias comment',
        '  ]',
        '  ^Target:methodAC[$alias]',
        '  $create[^hash::create[$l',
        '# create comment',
        '  ]]',
        '  ^Target:methodAC[$create]',
        '  $union[^hash::union[$l',
        '# union comment',
        '  ]]',
        '  ^Target:methodAC[$union]',
        '  $add[^hash::add[$l',
        '# add comment',
        '  ]]',
        '  ^Target:methodAC[$add]',
        '  ^Target:relay[$.foo(1)]',
        '  ^Target:commentOnly[$.foo(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(5);
    expect(diagnostics.every((item) => item.message.includes('«aOptions.foo»'))).toBe(true);
  });

  it('recognizes braced variables in aliases and hash operations', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@methodAC[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.c — ключ c.',
        '  $aOptions.a',
        '  $aOptions.c',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $l[$.foo(1)]',
        '  $alias[${l}]',
        '  ^Target:methodAC[$alias]',
        '  $create[^hash::create[${l}]]',
        '  ^Target:methodAC[$create]',
        '  $union[^hash::union[${l}]]',
        '  ^Target:methodAC[$union]',
        '  $add[^hash::add[${l}]]',
        '  ^Target:methodAC[$add]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(4);
    expect(diagnostics.every((item) => item.message.includes('«aOptions.foo»'))).toBe(true);
  });

  it('ignores emoji option keys and accepts astral letters', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.a — ключ.',
        '  $aOptions.a',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Target:method[$.😀(1) $.𐐀(2) $.a(3)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('«aOptions.𐐀»');
    expect(diagnostics[0]?.message).not.toContain('😀');
  });

  it('opens local hash checks after unknown or open recipients and keeps earlier warnings', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@methodAC[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.c — ключ c.',
        '  $aOptions.a',
        '  $aOptions.c',
        '  $result[ok]',
        '',
        '@openMethod[aOptions]',
        '## aOptions.known — известная опция.',
        '  $self._saved[$aOptions]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@unknownAfter[]',
        '  $l[$.b(1)]',
        '  ^Target:methodAC[$l]',
        '  $l.c[2]',
        '  ^unknown:receiver[$l]',
        '  $result[ok]',
        '',
        '@unknownBefore[]',
        '  $l[$.b(1)]',
        '  ^unknown:receiver[$l]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@openBefore[]',
        '  $l[$.b(1)]',
        '  ^Target:openMethod[$l]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@openAfter[]',
        '  $l[$.b(1)]',
        '  ^Target:methodAC[$l]',
        '  ^Target:openMethod[$l]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    const callLines = fs
      .readFileSync(caller, 'utf8')
      .split('\n')
      .map((line, index) => (line === '  ^Target:methodAC[$l]' ? index : -1))
      .filter((index) => index >= 0);
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([
      callLines[0],
      callLines[3],
    ]);
    expect(diagnostics.every((item) => item.message.includes('«aOptions.b»'))).toBe(true);
  });

  it('checks local hash literal keys by call offset and keeps method-wide accepted keys', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.a — ключ a.',
        '  $aOptions.a',
        '  $result[ok]',
        '',
        '@methodAB[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.b — ключ b.',
        '  $aOptions.a',
        '  $aOptions.b',
        '  $result[ok]',
        '',
        '@methodAC[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.c — ключ c.',
        '  $aOptions.a',
        '  $aOptions.c',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@valid[]',
        '  $l[$.a(1)]',
        '  ^Target:method[$l]',
        '  $l.b[2]',
        '  ^Target:methodAB[$l]',
        '  $result[ok]',
        '',
        '@invalid[]',
        '  $l[$.a(1)]',
        '  ^Target:method[$l]',
        '  $l.b[2]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@ordinary[]',
        '  $l[$.a(1)]',
        '  ^someHelper[$other]',
        '  $l.b[2]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@branched[]',
        '  $l[$.a(1)]',
        '  ^if($flag){',
        '    $l.b[2]',
        '  }',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@looped[]',
        '  $l[$.a(1)]',
        '  ^foreach[$items;item]{',
        '    $l.b[2]',
        '  }',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@dynamic[]',
        '  $l[$.b(1)]',
        '  $l.$key[2]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@dynamicRead[]',
        '  $l[$.a(1) $.b(2)]',
        '  $target[$l.$key]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@dynamicBracedDot[]',
        '  $l[$.b(1)]',
        '  ${l.$key}[2]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@dynamicBracedParen[]',
        '  $l[$.b(1)]',
        '  ${l.($key)}[2]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@dynamicBracedBracket[]',
        '  $l[$.b(1)]',
        '  ${l.[$key]}[2]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@dynamicReadBraced[]',
        '  $l[$.a(1) $.b(2)]',
        '  $target[${l.$key}]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@unknownCall[]',
        '  $l[$.a(1)]',
        '  ^unknown:receiver[$l]',
        '  $l.b[2]',
        '  ^Target:methodAC[$l]',
        '  $result[ok]',
        '',
        '@consumedAfter[]',
        '  $l[$.foo(1)]',
        '  ^Target:methodAC[$l]',
        '  $l.foo',
        '  $result[ok]',
        '',
        '@callInsideLoop[]',
        '  $l[$.a(1)]',
        '  ^foreach[$items;item]{',
        '    ^Target:methodAC[$l]',
        '    $l.b[2]',
        '  }',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    const lines = fs
      .readFileSync(caller, 'utf8')
      .split('\n')
      .map((line, index) => ({ line, index }))
      .filter((entry) => entry.line === '  ^Target:methodAC[$l]')
      .map((entry) => entry.index);
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([
      lines[0],
      lines[1],
    ]);
    expect(diagnostics.every((item) => item.message.includes('«aOptions.b»'))).toBe(true);
  });
});

describe('option-key cache invalidation after edits', () => {
  it('recomputes comments and local hash events after reparsing an edited document', async () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'target.p',
      [
        '@CLASS',
        'Target',
        '@OPTIONS',
        'locals',
        '',
        '@methodAC[aOptions]',
        '## aOptions.a — ключ a.',
        '## aOptions.c — ключ c.',
        '  $aOptions.a',
        '  $aOptions.c',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $l[$.a(1)]',
        '  ^Target:methodAC[$l]',
        '  ^Target:methodAC[',
        '# $.commentBogus(1)',
        '    $.a(1)',
        '  ]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const uri = pathToFileURL(fs.realpathSync(caller)).href;
    expect(diagnose(ws, caller)).toEqual([]);
    const edited = [
      '@USE',
      'target.p',
      '@CLASS',
      'Caller',
      '@OPTIONS',
      'locals',
      '',
      '@run[]',
      '  $l[$.a(1)]',
      '  $l.b[2]',
      '  ^Target:methodAC[$l]',
      '  ^Target:methodAC[',
      '    $.commentBogus(1)',
      '    $.a(1)',
      '  ]',
      '  $result[ok]',
      '',
    ].join('\n');
    await ws.updateOpenDocumentAsync(
      uri,
      edited,
      parse(edited, { file: fs.realpathSync(caller) }),
      undefined,
      false,
    );
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(2);
    const messages = diagnostics.map((item) => item.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining('«aOptions.b»'),
        expect.stringContaining('«aOptions.commentBogus»'),
      ]),
    );
  });
});

describe('option-key open contract suppresses documentation noise', () => {
  it('does not report documented options on an open hash.fields method', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const filePath = write(
      dir,
      'open_docs.p',
      [
        '@CLASS',
        'OpenDocs',
        '@OPTIONS',
        'locals',
        '',
        '@linkTo[aAction;aOptions]',
        '## aOptions.page — documented option.',
        '## aOptions.query — documented option.',
        '  $lArgs[^hash::create[$aOptions.fields]]',
        '  $result[ok]',
        '',
        '@run[]',
        '  ^self.linkTo[page;$.page[1] $.query[x]]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const file = project.getFile(filePath)!;
    const diagnostics = collectDiagnostics({
      file,
      project,
      rules: onlyRules('option-key', 'method-doc-args'),
    });
    expect(diagnostics).toEqual([]);
  });
});
