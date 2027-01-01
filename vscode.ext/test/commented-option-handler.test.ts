import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'url';
import { validateCatalog } from '@parser3-apus/catalog';
import type { Diagnostic } from 'vscode-languageserver/node';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  getCodeActionsForFile,
  WorkspaceManager,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-commented-options-'));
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

function openWorkspace(files: Record<string, string>): {
  dir: string;
  ws: WorkspaceManager;
} {
  const dir = tmpDir();
  const cfg = tmpDir();
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return { dir, ws: new WorkspaceManager([dir], loaded.snapshot) };
}

function diagnose(
  ws: WorkspaceManager,
  filePath: string,
  ...rules: string[]
): Diagnostic[] {
  const file = ws.findFileByUri(pathToFileURL(fs.realpathSync(filePath)).href)!;
  const project = ws.getProjects()[0];
  return collectDiagnostics({ file, project, rules: onlyRules(...rules) });
}

describe('commented option handler diagnostics', () => {
  it('names the commented handler in option-key and method-doc-args', () => {
    const { dir, ws } = openWorkspace({
      'target.p': [
        '@CLASS',
        'Users',
        '@OPTIONS',
        'locals',
        '',
        '@print_users_table[aUsers;aOptions]',
        '## aOptions.skipHeader(false) — не выводить заголовок.',
        '## aOptions.limit(10) — лимит.',
        '  $aOptions.limit',
        '# ^if(^aOptions.skipHeader.bool(false)){$result[no-header]}',
        '  $result[ok]',
        '',
      ].join('\n'),
      'caller.p': [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[aUsers]',
        '  ^Users:print_users_table[$aUsers;$.skipHeader(true) $.bogus(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(
      ws,
      path.join(dir, 'caller.p'),
      'option-key',
    );
    expect(diagnostics.map((item) => item.message)).toEqual([
      'Метод @print_users_table не принимает опцию «aOptions.skipHeader»; допустимые опции: aOptions.limit; код обработки опции в методе закомментирован',
      'Метод @print_users_table не принимает опцию «aOptions.bogus»; допустимые опции: aOptions.limit',
    ]);
    const docDiagnostics = diagnose(
      ws,
      path.join(dir, 'target.p'),
      'method-doc-args',
    );
    expect(docDiagnostics.map((item) => item.message)).toEqual([
      'Метод @print_users_table не читает и\u00a0не пробрасывает опцию из комментария «aOptions.skipHeader»; код обработки опции в методе закомментирован',
    ]);
  });

  it('stops a commented option key before typographic spaces and dashes', () => {
    const { dir, ws } = openWorkspace({
      'target.p': [
        '@CLASS',
        'Users',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.limit — лимит.',
        '  $aOptions.limit',
        '# $aOptions.skipHeader\u00a0— не выводить заголовок.',
        '  $result[ok]',
        '',
      ].join('\n'),
      'caller.p': [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Users:method[$.skipHeader(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(ws, path.join(dir, 'caller.p'), 'option-key');
    expect(diagnostics.map((item) => item.message)).toEqual([
      'Метод @method не принимает опцию «aOptions.skipHeader»; допустимые опции: aOptions.limit; код обработки опции в методе закомментирован',
    ]);
  });

  it('prefers active usage over a commented mention', () => {
    const { dir, ws } = openWorkspace({
      'target.p': [
        '@CLASS',
        'Users',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.flag — флаг.',
        '  $aOptions.flag',
        '# $aOptions.flag',
        '  $result[ok]',
        '',
        '@sink[aOptions]',
        '## aOptions.relayed — проброшенная опция.',
        '  $aOptions.relayed',
        '  $result[ok]',
        '',
        '@relay[aOptions]',
        '## aOptions.relayed — проброшенная опция.',
        '# $aOptions.relayed',
        '  ^Users:sink[$aOptions]',
        '  $result[ok]',
        '',
      ].join('\n'),
      'caller.p': [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Users:method[$.flag(true)]',
        '  ^Users:relay[$.relayed(true)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    expect(diagnose(ws, path.join(dir, 'caller.p'), 'option-key')).toEqual([]);
    expect(diagnose(ws, path.join(dir, 'target.p'), 'method-doc-args')).toEqual([]);
  });

  it('ignores documentation and nolint comments but counts expression comments', () => {
    const { dir, ws } = openWorkspace({
      'target.p': [
        '@CLASS',
        'Users',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.exprKey — из комментария в выражении.',
        '## aOptions.docKey — только документация.',
        '## aOptions.nlKey — только директива nolint.',
        '  ^if(true # $aOptions.exprKey',
        '  ){$result[ok]}',
        '## $aOptions.docKey',
        '# nolint: option-key $aOptions.nlKey',
        '  $result[ok]',
        '',
      ].join('\n'),
      'caller.p': [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Users:method[$.exprKey(1) $.docKey(1) $.nlKey(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    const callMessages = diagnose(ws, path.join(dir, 'caller.p'), 'option-key').map(
      (item) => item.message,
    );
    expect(callMessages).toEqual([
      'Метод @method не принимает опцию «aOptions.exprKey»; допустимые опции: —; код обработки опции в методе закомментирован',
      'Метод @method не принимает опцию «aOptions.docKey»; допустимые опции: —',
      'Метод @method не принимает опцию «aOptions.nlKey»; допустимые опции: —',
    ]);
    const docMessages = diagnose(ws, path.join(dir, 'target.p'), 'method-doc-args').map(
      (item) => item.message,
    );
    expect(docMessages).toEqual([
      'Метод @method не читает и\u00a0не пробрасывает опцию из комментария «aOptions.exprKey»; код обработки опции в методе закомментирован',
      'Метод @method не читает и\u00a0не пробрасывает опцию из комментария «aOptions.docKey»',
      'Метод @method не читает и\u00a0не пробрасывает опцию из комментария «aOptions.nlKey»',
    ]);
  });


  it('supports braced names and contains forms in comments and keeps suggestions', () => {
    const { dir, ws } = openWorkspace({
      'target.p': [
        '@CLASS',
        'Users',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.bracedKey — закомментированный ключ.',
        '## aOptions.parenKey — закомментированный ключ.',
        '## aOptions.curlyKey — закомментированный ключ.',
        '## aOptions.showNewButon — опечатка в закомментированном ключе.',
        '## aOptions.showNewButton — активная опция.',
        '## aOptions.quotedKey — ключ в кавычках.',
        '  $aOptions.showNewButton',
        '# ${aOptions.bracedKey}',
        '# ^aOptions.contains(parenKey)',
        '# ^aOptions.contains{curlyKey}',
        '# ^aOptions.contains["quotedKey"]',
        '# ^aOptions.showNewButon',
        '  $result[ok]',
        '',
      ].join('\n'),
      'caller.p': [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Users:method[$.bracedKey(1) $.parenKey(1) $.curlyKey(1) $.quotedKey(1) $.showNewButon(1) $.showNewButton(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    const callerPath = path.join(dir, 'caller.p');
    const diagnostics = diagnose(ws, callerPath, 'option-key');
    expect(diagnostics).toHaveLength(5);
    for (const diagnostic of diagnostics) {
      expect(diagnostic.message).toContain(
        'допустимые опции: aOptions.showNewButton; код обработки опции в\u00a0методе закомментирован',
      );
    }
    const typo = diagnostics.find((item) => item.message.includes('aOptions.showNewButon'))!;
    expect(typo.message).toBe(
      'Метод @method не принимает опцию «aOptions.showNewButon»; допустимые опции: aOptions.showNewButton; код обработки опции в\u00a0методе закомментирован; возможно, имелось в\u00a0виду «aOptions.showNewButton»',
    );
    expect(typo.data).toEqual({ suggestion: 'showNewButton' });
    const file = ws.findFileByUri(pathToFileURL(fs.realpathSync(callerPath)).href)!;
    const project = ws.getProjects()[0];
    const actions = getCodeActionsForFile(project, file, typo.range.start, diagnostics);
    const replace = actions.find((action) => action.title === 'Заменить на «showNewButton»');
    expect(replace).toBeDefined();
    const docMessages = diagnose(ws, path.join(dir, 'target.p'), 'method-doc-args').map(
      (item) => item.message,
    );
    expect(docMessages).toHaveLength(5);
    expect(docMessages.every((message) => message.includes('закомментирован'))).toBe(true);
  });

  it('does not attribute a callee commented handler to the forwarding method', () => {
    const { dir, ws } = openWorkspace({
      'target.p': [
        '@CLASS',
        'Users',
        '@OPTIONS',
        'locals',
        '',
        '@sink[aOptions]',
        '## aOptions.foo — закомментированный обработчик.',
        '# $aOptions.foo',
        '  $result[ok]',
        '',
        '@relay[aOptions]',
        '## aOptions.foo — проброс без обработки.',
        '  ^Users:sink[$aOptions]',
        '  $result[ok]',
        '',
      ].join('\n'),
      'caller.p': [
        '@USE',
        'target.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Users:relay[$.foo(1)]',
        '  ^Users:sink[$.foo(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    const callMessages = diagnose(ws, path.join(dir, 'caller.p'), 'option-key').map(
      (item) => item.message,
    );
    expect(callMessages).toEqual([
      'Метод @relay не принимает опцию «aOptions.foo»; допустимые опции: —',
      'Метод @sink не принимает опцию «aOptions.foo»; допустимые опции: —; код обработки опции в\u00a0методе закомментирован',
    ]);
    const docMessages = diagnose(ws, path.join(dir, 'target.p'), 'method-doc-args').map(
      (item) => item.message,
    );
    expect(docMessages).toEqual([
      'Метод @sink не читает и\u00a0не пробрасывает опцию из комментария «aOptions.foo»; код обработки опции в\u00a0методе закомментирован',
      'Метод @relay не читает и\u00a0не пробрасывает опцию из комментария «aOptions.foo»',
    ]);
  });

  it('works in a .pt template method', () => {
    const { dir, ws } = openWorkspace({
      'page.pt': [
        '@CLASS',
        'Page',
        '@OPTIONS',
        'locals',
        '',
        '@method[aOptions]',
        '## aOptions.skipHeader — не выводить заголовок.',
        '# $aOptions.skipHeader',
        '  $result[ok]',
        '',
      ].join('\n'),
      'caller.p': [
        '@USE',
        'page.pt',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^Page:method[$.skipHeader(true)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(
      ws,
      path.join(dir, 'page.pt'),
      'method-doc-args',
    );
    expect(diagnostics.map((item) => item.message)).toEqual([
      'Метод @method не читает и\u00a0не пробрасывает опцию из комментария «aOptions.skipHeader»; код обработки опции в методе закомментирован',
    ]);
    const callDiagnostics = diagnose(
      ws,
      path.join(dir, 'caller.p'),
      'option-key',
    );
    expect(callDiagnostics.map((item) => item.message)).toEqual([
      'Метод @method не принимает опцию «aOptions.skipHeader»; допустимые опции: —; код обработки опции в методе закомментирован',
    ]);
  });
});
