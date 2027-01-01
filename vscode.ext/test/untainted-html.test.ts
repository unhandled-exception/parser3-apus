import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { parse, positionToOffset } from '@parser3-apus/parser';
import type { CodeAction, Diagnostic } from 'vscode-languageserver/node';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  getCodeActionsForFile,
  IndexedFile,
  parseDiagnosticRuleSettings,
} from '../packages/server/src';

const root = path.resolve(__dirname, '..');

function fileOf(text: string, filePath = 'page.pt'): IndexedFile {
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

function diagnose(text: string, filePath = 'page.pt'): Diagnostic[] {
  return collectDiagnostics({
    file: fileOf(text, filePath),
    rules: onlyRules('untainted-html'),
  });
}

function applyAction(text: string, action: CodeAction): string {
  const edits = Object.values(action.edit?.changes ?? {})[0] ?? [];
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

describe('untainted-html diagnostic', () => {
  it('replaces the old rule id and setting without aliases', () => {
    expect(DEFAULT_DIAGNOSTIC_RULES['untainted-html']).toBe('warning');
    expect(
      (DEFAULT_DIAGNOSTIC_RULES as Record<string, unknown>)['untainted-json-html'],
    ).toBeUndefined();
    const settings = parseDiagnosticRuleSettings(
      { rules: { 'untainted-json-html': 'off' } },
      DEFAULT_DIAGNOSTIC_RULES,
    );
    expect(settings['untainted-html']).toBe('warning');
    expect((settings as Record<string, unknown>)['untainted-json-html']).toBeUndefined();
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(root, 'packages', 'extension', 'package.json'),
        'utf8',
      ),
    ) as {
      contributes?: { configuration?: { properties?: Record<string, { default?: string }> } };
    };
    const properties = manifest.contributes?.configuration?.properties ?? {};
    expect(properties['parser3-apus.diagnostics.untainted-html']?.default).toBe('warning');
    expect(properties['parser3-apus.diagnostics.untainted-json-html']).toBeUndefined();
    const oldDirective = [
      '# nolint: untainted-json-html',
      '<div>^json:string[$data]</div>',
      '',
    ].join('\n');
    const directiveDiagnostics = collectDiagnostics({
      file: fileOf(oldDirective),
      rules: onlyRules('untainted-html', 'nolint-directive'),
    });
    expect(directiveDiagnostics.some((item) => item.code === 'nolint-directive')).toBe(true);
    expect(directiveDiagnostics.some((item) => item.code === 'untainted-html')).toBe(true);
  });

  it('warns about ^json:string in HTML text and attributes with the actual call text', () => {
    const text = [
      '@main[aData]',
      '<pre>^json:string[$aData]</pre>',
      '<div data-json="^json:string[$aData]"></div>',
      '',
    ].join('\n');
    const diagnostics = diagnose(text);
    expect(diagnostics.map((item) => item.code)).toEqual(['untainted-html', 'untainted-html']);
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([1, 2]);
    for (const diagnostic of diagnostics) {
      expect(diagnostic.message).toBe(
        'Результат ^json:string попадает в\u00a0HTML без экранирования; оберните его в\u00a0^taint[…] или ^taint[html][…], если в\u00a0данных может быть разметка',
      );
      expect(diagnostic.message).not.toContain('Чистый');
      expect(diagnostic.message).not.toContain('^apply-taint[html]');
    }
  });

  it('offers the taint quick fix only for the emitted json warning', () => {
    const text = ['@main[aData]', '<pre>^json:string[$aData]</pre>', ''].join('\n');
    const diagnostics = diagnose(text);
    const diagnostic = diagnostics[0]!;
    const actions = getCodeActionsForFile(
      undefined,
      fileOf(text),
      diagnostic.range.start,
      diagnostics,
    );
    const fix = actions.find((action) => action.title === 'Обернуть в\u00a0^taint[…]');
    expect(fix).toBeDefined();
    expect(applyAction(text, fix!)).toContain(
      '<pre>^taint[^json:string[$aData]]</pre>',
    );

    const safe = ['@main[aData]', '<pre>^date.sql-string[^date::now[]]</pre>', ''].join(
      '\n',
    );
    expect(diagnose(safe)).toEqual([]);
    expect(
      getCodeActionsForFile(undefined, fileOf(safe), { line: 1, character: 7 }, []),
    ).toEqual([]);
  });

  it('ignores date.sql-string and math md5/digest/uuid even in HTML', () => {
    const text = [
      '@main[aData]',
      '<div>^date.sql-string[^date::now[]]</div>',
      '<div>^math:md5[$aData]</div>',
      '<div>^math:digest[$aData;md5]</div>',
      '<div>^math:uuid[]</div>',
      '',
    ].join('\n');
    expect(diagnose(text)).toEqual([]);
  });

  it('does not treat dynamic name parts as output', () => {
    const text = [
      '@main[aData]',
      '  $lStrPeriod[^lPeriod.sql-string[^date.sql-string[date]]]',
      '  $lTotalStat.[${lStrPeriod}_2]',
      '  $lTotalStat.[${lStrPeriod}_1]',
      '  $lRaw[^json:string[$aData]]',
      '  $lHash[^hash::create[]]',
      '  $lHash.[$lRaw]',
      '  $lObj[^hash::create[]]',
      '  $lObj.$lRaw',
      '',
    ].join('\n');
    expect(diagnose(text)).toEqual([]);
  });

  it('ignores control-flow conditions and script/style contents', () => {
    const text = [
      '@main[aData]',
      '  $lSafe[^json:string[$aData]]',
      '  ^if($lSafe){ok}',
      '  <script>^json:string[$aData]</script>',
      '<script type="text/javascript">$lSafe</script>',
      '  <style>^json:string[$aData]</style>',
      '',
    ].join('\n');
    expect(diagnose(text)).toEqual([]);
  });

  it('treats only switch/case square conditions as non-output and keeps bodies checked', () => {
    const safe = [
      '@main[aData]',
      '  $lRaw[^json:string[$aData]]',
      '  ^switch[$lRaw]{^case[1]{one}}',
      '  ^case[$lRaw]{one}',
      '  ^switch[^json:string[$aData]]{^case[1]{one}}',
      '  ^case[^json:string[$aData]]{one}',
      '  ^switch[^string:trim[^json:string[$aData]]]{^case[1]{one}}',
      '  ^case[^string:trim[^json:string[$aData]]]{one}',
      '',
    ].join('\n');
    expect(diagnose(safe)).toEqual([]);
    const cases = [
      ['$lRaw', '<div>$lRaw</div>'],
      ['$lRaw', '  ^case[1]{$lRaw}'],
      ['$lRaw', '  ^switch[1]{$lRaw}'],
      [null, '  ^case[1]{^json:string[$aData]}'],
      [null, '  ^switch[1]{^json:string[$aData]}'],
      ['$lRaw', '  ^hash.foreach[$k;$lRaw]{ok}'],
      ['$lRaw', '  <div>^Foo:switch[$lRaw]</div>'],
      [null, '  <div>^Foo:switch[^json:string[$aData]]</div>'],
      ['$lRaw', '  ^lObj.switch[$lRaw]'],
      [null, '  ^lObj.case[^json:string[$aData]]'],
      [null, '  ^if(^string:trim[^json:string[$aData]]){ok}'],
    ] as const;
    for (const [assignment, usage] of cases) {
      const text = [
        '@main[aData]',
        ...(assignment ? [`  ${assignment}[^json:string[$aData]]`] : []),
        usage,
        '',
      ].join('\n');
      const diagnostics = diagnose(text);
      expect(diagnostics, text).toHaveLength(1);
      expect(diagnostics[0]?.code).toBe('untainted-html');
      expect(diagnostics[0]?.range.start.line).toBe(1);
    }
  });

  it('suppresses switch/case square conditions in non-template HTML strings', () => {
    const text = [
      '@CLASS',
      'Page',
      '@OPTIONS',
      'locals',
      '@run[aData]',
      '  $lRaw[^json:string[$aData]]',
      '  $result[<div>$out[^switch[$lRaw]]</div>]',
      '  $result2[<div>$out[^switch[^json:string[$aData]]]</div>]',
      '  $result3[<div>$out[^case[1]{^json:string[$aData]}]</div>]',
      '',
    ].join('\n');
    const diagnostics = diagnose(text, 'snippet.p');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.range.start.line).toBe(8);
  });

  it('still treats ordinary call arguments as potential output', () => {
    const text = [
      '@main[aData]',
      '  $lRaw[^json:string[$aData]]',
      '  ^include[part.p;$lRaw]',
      '',
    ].join('\n');
    const diagnostics = diagnose(text);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: 'untainted-html',
      message: expect.stringContaining('^json:string'),
    });
    expect(diagnostics[0]!.range.start.line).toBe(1);
  });

  it('suppresses taint wrappers inside HTML strings in non-template files', () => {
    for (const line of [
      '  $result[<div>^taint[$lRaw]</div>]',
      '  $result[<div>^taint[html;$lRaw]</div>]',
      '  $result[<div>^taint[html][$lRaw]</div>]',
    ]) {
      const text = [
        '@CLASS',
        'Page',
        '@OPTIONS',
        'locals',
        '@run[aData]',
        '  $lRaw[^json:string[$aData]]',
        line,
        '',
      ].join('\n');
      expect(diagnose(text, 'snippet.p'), line.trim()).toEqual([]);
    }
  });

  it('does not suppress taint methods on objects or classes', () => {
    const objectText = [
      '@main[aData]',
      '  $lObj[^hash::create[]]',
      '<div>^lObj.taint[^json:string[$aData]]</div>',
      '',
    ].join('\n');
    expect(diagnose(objectText)).toHaveLength(1);
    const classText = [
      '@main[aData]',
      '<div>^Class:taint[^json:string[$aData]]</div>',
      '',
    ].join('\n');
    expect(diagnose(classText)).toHaveLength(1);
  });

  it('keeps the HTML-string warning for non-template files', () => {
    const text = [
      '@CLASS',
      'Page',
      '@run[]',
      '  $result[<pre>$output[^json:string[$data]]</pre>]',
      '',
    ].join('\n');
    const diagnostics = diagnose(text, 'snippet.p');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.code).toBe('untainted-html');
  });

  it('suppresses ^taint[...] without language and ^taint[html][...] wrappers', () => {
    const text = [
      '@main[aData;aValue]',
      '  $lStr[^taint[^json:string[$aData;$.indent(true)]]]',
      '<div>$lStr</div>',
      '  $lRaw[^json:string[$aData]]',
      '<div>^taint[html;$lRaw]</div>',
      '<div>^taint[html][^json:string[$aData]]</div>',
      '<div>^taint[html; ^json:string[$aData]]</div>',
      '<div>^taint[$lRaw]</div>',
      '<div>^taint[^json:string[$aValue]]</div>',
      '',
    ].join('\n');
    expect(diagnose(text)).toEqual([]);
  });

  it('does not suppress curly, round, bare-language and apply-taint forms', () => {
    for (const line of [
      '  ^taint[html]{^json:string[$aData]}',
      '  ^taint[]{^json:string[$aData]}',
      '  ^taint[as-is][^json:string[$aData]]',
      '  ^taint[js][^json:string[$aData]]',
      '  ^untaint[html]{^json:string[$aData]}',
      '  ^apply-taint[html][^json:string[$aData]]',
    ]) {
      const text = ['@main[aData]', line, ''].join('\n');
      const diagnostics = diagnose(text);
      expect(diagnostics, line.trim()).toHaveLength(1);
      expect(diagnostics[0]?.code).toBe('untainted-html');
    }
    const round = [
      '@main[aData]',
      '  $lRaw[^json:string[$aData]]',
      '  ^taint[html]($lRaw)',
      '',
    ].join('\n');
    const diagnostics = diagnose(round);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.range.start.line).toBe(1);
  });

  it('closes script/style diagnostics ranges only on tag-name boundaries', () => {
    const text = [
      '@main[aData]',
      '  <script>',
      '    ^json:string[$aData]',
      '  </scripture>',
      '  </script-x>',
      '    ^json:string[$aData]',
      '  </script >',
      '    ^json:string[$aData]',
      '  <style>',
      '    ^json:string[$aData]',
      '  </styles>',
      '  </style-x>',
      '    ^json:string[$aData]',
      '  </style/>',
      '    ^json:string[$aData]',
      '  <script-foo>',
      '    ^json:string[$aData]',
      '  <style-foo>',
      '    ^json:string[$aData]',
      '',
    ].join('\n');
    const diagnostics = diagnose(text);
    expect(diagnostics.map((d) => d.range.start.line)).toEqual([7, 14, 16, 18]);
  });
});
