import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'url';
import { parse, positionToOffset } from '@parser3-apus/parser';
import type { Diagnostic } from 'vscode-languageserver/node';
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-missing-var-'));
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

function missingDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics.filter((item) => item.code === 'missing-variable-sign');
}

function diagnose(text: string, settings = onlyRules('missing-variable-sign')): Diagnostic[] {
  return collectDiagnostics({ file: fileOf(text), rules: settings });
}

function setupWorkspace(files: Record<string, string>): {
  ws: WorkspaceManager;
  dir: string;
} {
  const dir = tmpDir();
  const cfg = tmpDir();
  for (const [name, content] of Object.entries(files)) {
    const filePath = path.join(dir, name);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return { ws: new WorkspaceManager([dir], loaded.snapshot), dir };
}

describe('missing-variable-sign diagnostics', () => {
  it('reports bare variable paths in call arguments, assignments, hashes and expressions', () => {
    const text = [
      '@CLASS',
      'MissingVariable',
      '@OPTIONS',
      'locals',
      '@call[aValue]',
      '  $result[$aValue]',
      '@run[aOptions]',
      '  $aOptions.var[1]',
      '  $result[aOptions.var]',
      '  $result(aOptions.var)',
      '  $.key[aOptions.var]',
      '  ^call[aOptions.var]',
      '  ^if($result eq aOptions.var){$result[ok]}',
      '  ^call($result ne aOptions.var)',
    ].join('\n');
    const diagnostics = missingDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([8, 9, 10, 11, 12, 13]);
    expect(diagnostics.every((item) => item.message.includes('«aOptions.var»'))).toBe(true);
    expect(diagnostics.every((item) => item.message.includes('$aOptions.var'))).toBe(true);
    expect(
      diagnostics.every(
        (item) => (item.data as { suggestion?: string } | undefined)?.suggestion === '$aOptions.var',
      ),
    ).toBe(true);
  });

  it('matches braced existing variables and uses a braced quick fix when needed', () => {
    const text = [
      '@CLASS',
      'BracedMissingVariable',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  ${aOptions.var}[1]',
      '  $result[aOptions.var]',
      '  $result[aOptions.other]',
      '  ${foo-bar}[1]',
      '  $result[foo-bar]',
    ].join('\n');
    const diagnostics = missingDiagnostics(diagnose(text));
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([6, 9]);
    expect(
      (diagnostics[0]?.data as { suggestion?: string } | undefined)?.suggestion,
    ).toBe('$aOptions.var');
    expect(
      (diagnostics[1]?.data as { suggestion?: string } | undefined)?.suggestion,
    ).toBe('${foo-bar}');
  });

  it('requires the full visible path and supports parameter-only simple names', () => {
    const exactText = [
      '@CLASS',
      'ExactPath',
      '@OPTIONS',
      'locals',
      '@run[aOptions]',
      '  $aOptions.var[1]',
      '  $result[aOptions.other]',
      '  $result[aOptions.var]',
    ].join('\n');
    expect(
      missingDiagnostics(diagnose(exactText)).map((item) => item.range.start.line),
    ).toEqual([7]);

    const paramText = [
      '@CLASS',
      'ParamOnly',
      '@OPTIONS',
      'locals',
      '@run[aOptions]',
      '  $result[aOptions]',
      '  $result[aOptions.var]',
    ].join('\n');
    expect(
      missingDiagnostics(diagnose(paramText)).map((item) => item.range.start.line),
    ).toEqual([5]);
  });

  it('respects same-file caller slots and skips unresolved calls locally', () => {
    const text = [
      '@CLASS',
      'LocalCaller',
      '@OPTIONS',
      'locals',
      '@writeName[aName;aValue]',
      '  $caller.[$aName][$aValue]',
      '  $result[ok]',
      '@run[aOptions]',
      '  $aOptions.var[1]',
      '  ^writeName[aOptions][1]',
      '  ^unknownCall[aOptions.var]',
      '  $result[aOptions.var]',
    ].join('\n');
    expect(
      missingDiagnostics(diagnose(text)).map((item) => item.range.start.line),
    ).toEqual([11]);
  });

  it('ignores builtin variable-name argument positions', () => {
    const text = [
      '@CLASS',
      'BuiltinNames',
      '@OPTIONS',
      'locals',
      '@run[aOptions]',
      '  $lArray[1]',
      '  $lTable[1]',
      '  ^for[aOptions](1;3){$result[ok]}',
      '  ^lArray.foreach[aOptions]{$result[ok]}',
      '  ^lArray.sort[aOptions](^aOptions.int[])',
      '  ^lArray.select[aOptions]($aOptions > 0)',
      '  ^lTable.menu[aOptions]{$result[ok]}',
      '  ^ifdef[aOptions]{$result[ok]}',
      '  ^ifndef[aOptions]{$result[ok]}',
      '  ^reflection:is[aOptions][$aOptions]',
      '  ^unknownMethod[aOptions.var]',
    ].join('\n');
    expect(missingDiagnostics(diagnose(text))).toEqual([]);
  });

  it('offers a quick fix and respects levels and nolint', () => {
    const text = [
      '@CLASS',
      'QuickFixMissingVariable',
      '@OPTIONS',
      'locals',
      '@run[aOptions]',
      '  $aOptions.var[1]',
      '  $result[aOptions.var]',
    ].join('\n');
    const diagnostics = missingDiagnostics(diagnose(text));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.severity).toBe(2);
    const file = fileOf(text);
    const actions = getCodeActionsForFile(
      undefined,
      file,
      diagnostics[0]!.range.start,
      diagnose(text),
    );
    const fix = actions.find((action) => action.title === 'Добавить $');
    expect(fix).toBeDefined();
    const edits = Object.values(fix!.edit?.changes ?? {})[0] ?? [];
    expect(edits).toHaveLength(1);
    expect(edits[0]?.newText).toBe('$aOptions.var');
    const start = positionToOffset(text, edits[0]!.range.start);
    const end = positionToOffset(text, edits[0]!.range.end);
    expect(text.slice(start, end)).toBe('aOptions.var');
    expect(`${text.slice(0, start)}${edits[0]!.newText}${text.slice(end)}`).toContain(
      '$result[$aOptions.var]',
    );

    expect(
      missingDiagnostics(
        diagnose(text, { ...DEFAULT_DIAGNOSTIC_RULES, 'missing-variable-sign': 'off' }),
      ),
    ).toEqual([]);
    const information = missingDiagnostics(
      diagnose(text, { ...DEFAULT_DIAGNOSTIC_RULES, 'missing-variable-sign': 'information' }),
    );
    expect(information.every((item) => item.severity === 3)).toBe(true);
    expect(
      parseDiagnosticRuleSettings({ rules: { 'missing-variable-sign': 'information' } })[
        'missing-variable-sign'
      ],
    ).toBe('information');

    const suppressed = text.replace(
      '@OPTIONS',
      '# nolint: missing-variable-sign\n@OPTIONS',
    );
    expect(missingDiagnostics(diagnose(suppressed))).toEqual([]);
  });

  it('skips caller-name positions and unresolved calls in a workspace', () => {
    const { ws, dir } = setupWorkspace({
      'helper.p': [
        '@CLASS',
        'Helper',
        '@writeName[aName;aValue]',
        '  $caller.[$aName][$aValue]',
        '  $result[ok]',
        '@checkName[aName]',
        '  ^if(^reflection:is[$aName;code]){$result[1]}{$result[0]}',
        '@send[aParam]',
        '  $result[$aParam]',
      ].join('\n'),
      'user.p': [
        '@USE',
        'helper.p',
        '@CLASS',
        'User',
        '@OPTIONS',
        'locals',
        '@run[aOptions]',
        '  $aOptions.var[1]',
        '  ^Helper:writeName[aOptions;1]',
        '  ^Helper:checkName[aOptions]',
        '  ^Helper:send[aOptions]',
        '  ^Helper:send[aOptions.var]',
        '  ^Missing:send[aOptions]',
        '  ^Missing:send[aOptions.var]',
      ].join('\n'),
    });
    const filePath = path.join(dir, 'user.p');
    const uri = pathToFileURL(filePath).href;
    const { file, project } = ws.locate(uri);
    expect(file).toBeDefined();
    expect(project).toBeDefined();
    const diagnostics = missingDiagnostics(
      collectDiagnostics({
        file: file!,
        project,
        rules: onlyRules('missing-variable-sign'),
      }),
    );
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([10, 11]);
    expect(diagnostics.every((item) => item.message.includes('aOptions'))).toBe(true);
  });

  it('ignores class, method and parameter declarations and @OPTIONS content', () => {
    const text = [
      '@CLASS',
      'locals',
      '@OPTIONS',
      'locals',
      '@locals[locals]',
      '  $locals[1]',
      '  $result[ok]',
    ].join('\n');
    expect(missingDiagnostics(diagnose(text))).toEqual([]);
  });

  it('ignores comments, quoted strings, top-level output and declarations', () => {
    const text = [
      'aOptions.var',
      '@CLASS',
      'QuietMissingVariable',
      '@OPTIONS',
      'locals',
      '# aOptions.var',
      '@run[aOptions]',
      '  $aOptions.var[1]',
      '  $result["aOptions.var"]',
      "  $result['aOptions.var']",
      '  $result(("aOptions.var"))',
      '  $result[prefix aOptions.var]',
      '  $result[aOptions.var suffix]',
      '  ($x # aOptions.var',
      '  )',
      'aOptions.var',
    ].join('\n');
    expect(missingDiagnostics(diagnose(text))).toEqual([]);
  });
});
