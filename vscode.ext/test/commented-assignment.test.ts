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
  WorkspaceManager,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-commented-assignment-'));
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
  rules: DiagnosticRuleSettings,
): Diagnostic[] {
  const file = ws.findFileByUri(pathToFileURL(fs.realpathSync(filePath)).href)!;
  const project = ws.getProjects()[0];
  return collectDiagnostics({ file, project, rules });
}

describe('commented-assignment diagnostics', () => {
  it('reports an active read of a variable assigned only in a comment and suppresses undefined-local', () => {
    const { dir, ws } = openWorkspace({
      'vars.p': [
        '@CLASS',
        'Vars',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '# $lVar[1]',
        '  $result[$lVar]',
        '  $lMissing',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(
      ws,
      path.join(dir, 'vars.p'),
      onlyRules('commented-assignment', 'undefined-local'),
    );
    expect(
      diagnostics.map((item) => ({
        code: item.code,
        line: item.range.start.line,
        message: item.message,
      })),
    ).toEqual([
      {
        code: 'undefined-local',
        line: 8,
        message:
          'В\u00a0методе @run нет локальной переменной «$lMissing»; Parser3 молча подставит void, поле или junction',
      },
      {
        code: 'commented-assignment',
        line: 7,
        message:
          'Переменная «$lVar» присвоена только в\u00a0закомментированном коде (строка 7); Parser3 подставит void',
      },
    ]);
  });

  it('works in a .pt template without a class', () => {
    const { dir, ws } = openWorkspace({
      'page.pt': ['# $lVar[1]', '$result[$lVar]', ''].join('\n'),
    });
    const diagnostics = diagnose(
      ws,
      path.join(dir, 'page.pt'),
      onlyRules('commented-assignment'),
    );
    expect(diagnostics.map((item) => item.message)).toEqual([
      'Переменная «$lVar» присвоена только в\u00a0закомментированном коде (строка 1); Parser3 подставит void',
    ]);
    expect(diagnostics[0]?.range.start.line).toBe(1);
  });

  it('does not warn when an active assignment exists anywhere in the method or loop', () => {
    const { dir, ws } = openWorkspace({
      'vars.p': [
        '@CLASS',
        'Vars',
        '@OPTIONS',
        'locals',
        '',
        '@direct[]',
        '# $lVar[1]',
        '  $lVar[2]',
        '  $result[$lVar]',
        '',
        '@afterRead[]',
        '# $lLater[1]',
        '  $result[$lLater]',
        '  $lLater[2]',
        '',
        '@inLoop[]',
        '# $lLoop[1]',
        '  ^foreach($lItems;v){',
        '    $lLoop[2]',
        '  }',
        '  $result[$lLoop]',
        '',
        '@noCommented[]',
        '  $result[$lPlain]',
        '',
      ].join('\n'),
    });
    expect(
      diagnose(ws, path.join(dir, 'vars.p'), onlyRules('commented-assignment')),
    ).toEqual([]);
  });

  it('ignores docs, nolint, parameters, fields and builtins but counts expression comments', () => {
    const { dir, ws } = openWorkspace({
      'vars.p': [
        '@CLASS',
        'Vars',
        '@OPTIONS',
        'locals',
        '',
        '@fields[]',
        '  $self.field[1]',
        '',
        '@run[lParam]',
        '## $lDoc[1]',
        '# nolint: commented-assignment $lNolint[1]',
        '  ^if(true # $lExpr[1]',
        '  ){$result[ok]}',
        '# $field[1]',
        '# $lParam[1]',
        '  $result[$lDoc $lNolint $lExpr $field $lParam $self $caller]',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(
      ws,
      path.join(dir, 'vars.p'),
      onlyRules('commented-assignment'),
    );
    expect(diagnostics.map((item) => ({ line: item.range.start.line, message: item.message }))).toEqual([
      {
        line: 15,
        message:
          'Переменная «$lExpr» присвоена только в\u00a0закомментированном коде (строка 12); Parser3 подставит void',
      },
    ]);
  });

  it('reports declared locals whose only assignment is commented', () => {
    const { dir, ws } = openWorkspace({
      'vars.p': [
        '@CLASS',
        'Vars',
        '@OPTIONS',
        'locals',
        '',
        '@run[aParam][locals;lDeclared]',
        '# $lDeclared[1]',
        '  $result[$lDeclared]',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(
      ws,
      path.join(dir, 'vars.p'),
      onlyRules('commented-assignment'),
    );
    expect(diagnostics.map((item) => ({ line: item.range.start.line, message: item.message }))).toEqual([
      {
        line: 7,
        message:
          'Переменная «$lDeclared» присвоена только в\u00a0закомментированном коде (строка 7); Parser3 подставит void',
      },
    ]);
  });

  it('recognizes call-form assignments in comments', () => {
    const { dir, ws } = openWorkspace({
      'vars.p': [
        '@CLASS',
        'Vars',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '# $lCall(1)',
        '  $result[$lCall]',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(
      ws,
      path.join(dir, 'vars.p'),
      onlyRules('commented-assignment'),
    );
    expect(diagnostics.map((item) => item.message)).toEqual([
      'Переменная «$lCall» присвоена только в\u00a0закомментированном коде (строка 7); Parser3 подставит void',
    ]);
  });

  it('ignores unmatched quotes and dynamic names and honors foreach bindings', () => {
    const { dir, ws } = openWorkspace({
      'vars.p': [
        '@CLASS',
        'Vars',
        '@OPTIONS',
        'locals',
        '',
        '@quotes[]',
        "# don't forget $lQuote[1]",
        '  $result[$lQuote]',
        '',
        '@string[]',
        '# $lText["say ^"hi $lInside[1]"]',
        '  $result[$lInside]',
        '',
        '@dynamic[]',
        '# $$lDyn[1]',
        '  $result[$lDyn]',
        '',
        '@loop[]',
        '# $v[1]',
        '  ^lList.foreach[k;v]{',
        '    $result[$v]',
        '  }',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(
      ws,
      path.join(dir, 'vars.p'),
      onlyRules('commented-assignment'),
    );
    expect(diagnostics.map((item) => ({ line: item.range.start.line, message: item.message }))).toEqual([
      {
        line: 7,
        message:
          'Переменная «$lQuote» присвоена только в\u00a0закомментированном коде (строка 7); Parser3 подставит void',
      },
    ]);
  });

  it('is disabled by settings and nolint', () => {
    const { dir, ws } = openWorkspace({
      'vars.p': [
        '@CLASS',
        'Vars',
        '@OPTIONS',
        'locals',
        '',
        '@off[]',
        '# $lVar[1]',
        '  $result[$lVar]',
        '',
        '@suppressed[]',
        '# nolint: commented-assignment',
        '# $lSuppressed[1]',
        '  $result[$lSuppressed]',
        '',
      ].join('\n'),
    });
    const settings = onlyRules('commented-assignment');
    settings['commented-assignment'] = 'off';
    expect(diagnose(ws, path.join(dir, 'vars.p'), settings)).toEqual([]);
    expect(
      diagnose(ws, path.join(dir, 'vars.p'), onlyRules('commented-assignment'))
        .filter((item) => item.range.start.line > 8),
    ).toEqual([]);

    const both = onlyRules('commented-assignment', 'undefined-local');
    both['commented-assignment'] = 'off';
    expect(
      diagnose(ws, path.join(dir, 'vars.p'), both).map((item) => ({
        code: item.code,
        line: item.range.start.line,
      })),
    ).toEqual([
      { code: 'undefined-local', line: 7 },
      { code: 'undefined-local', line: 12 },
    ]);

    const nolintFallback = diagnose(
      ws,
      path.join(dir, 'vars.p'),
      onlyRules('commented-assignment', 'undefined-local'),
    ).filter((item) => item.range.start.line > 8);
    expect(nolintFallback.map((item) => item.code)).toEqual(['undefined-local']);
  });

});
