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
      expect(diagnostic.message).toContain('^json:string');
      expect(diagnostic.message).not.toContain('Чистый');
      expect(diagnostic.message).toContain('^taint[html][…]');
      expect(diagnostic.message).toContain('^apply-taint[html][…]');
      expect(diagnostic.message).toContain('если в\u00a0данных может быть разметка');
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
    const fix = actions.find((action) => action.title === 'Обернуть в\u00a0^taint[html]');
    expect(fix).toBeDefined();
    expect(applyAction(text, fix!)).toContain(
      '<pre>^taint[html][^json:string[$aData]]</pre>',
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
});
