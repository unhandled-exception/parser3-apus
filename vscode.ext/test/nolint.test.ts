import { describe, expect, it } from 'vitest';
import { parse } from '@parser3-apus/parser';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  IndexedFile,
  parseDiagnosticRuleSettings,
} from '../packages/server/src';
import { methodDocsAfterSignature } from '../packages/server/src/doc-comments';

function fileOf(text: string, filePath = 'snippet.p'): IndexedFile {
  return {
    path: filePath,
    uri: `file:///${filePath}`,
    text,
    parse: parse(text, { file: filePath }),
    external: false,
  };
}

function rules(overrides: Partial<DiagnosticRuleSettings> = {}): DiagnosticRuleSettings {
  return { ...DEFAULT_DIAGNOSTIC_RULES, ...overrides };
}

function onlyRules(...enabled: string[]): DiagnosticRuleSettings {
  const result = {} as Record<string, string>;
  for (const id of Object.keys(DEFAULT_DIAGNOSTIC_RULES)) {
    result[id] = enabled.includes(id) ? 'warning' : 'off';
  }
  return result as DiagnosticRuleSettings;
}

function diagnose(text: string, filePath = 'snippet.p', settings = rules()) {
  return collectDiagnostics({ file: fileOf(text, filePath), rules: settings });
}

describe('nolint directives', () => {
  it('suppresses rules for a class and a method with whitespace and stacked scopes', () => {
    const text = [
      '@CLASS',
      'Demo',
      '#\tnolint : undefined-local , option-key',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[$missing]',
      '@second[]',
      '## Документация',
      '#   nolint',
      '  $result[$missing]',
    ].join('\n');
    expect(diagnose(text)).toEqual([]);
  });

  it('adds class and method suppressions together', () => {
    const text = [
      '@CLASS',
      'Demo',
      '# nolint: undefined-local',
      '@OPTIONS',
      'locals',
      '@run[]',
      '# nolint: untainted-html',
      '  $result[$missing]',
      '  $outer[<pre>$inner[^json:string[$aData]]</pre>]',
    ].join('\n');
    expect(diagnose(text)).toEqual([]);
  });

  it('supports #nolint without a space and combines several directives in one zone', () => {
    const text = [
      '@CLASS',
      'Demo',
      '#nolint: undefined-local',
      '# nolint: untainted-html',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[$missing]',
      '  ^taint[html][]',
    ].join('\n');
    expect(diagnose(text)).toEqual([]);
  });

  it('suppresses implicit main and template files from the file header', () => {
    const mainText = ['# nolint: untainted-html', '<div>^json:string[$data]</div>'].join('\n');
    expect(diagnose(mainText)).toEqual([]);
    const templateText = [
      '# nolint: untainted-html',
      '<div>^json:string[$data]</div>',
    ].join('\n');
    expect(diagnose(templateText, 'page.pt')).toEqual([]);
  });

  it('does not apply a method directive before ## documentation or after the first code line', () => {
    const beforeDocs = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '# nolint: undefined-local',
      '## Документация',
      '  $result[$missing]',
    ].join('\n');
    const beforeDocsDiagnostics = diagnose(beforeDocs);
    expect(
      beforeDocsDiagnostics.filter((item) => item.code === 'nolint-directive'),
    ).toHaveLength(1);
    expect(
      beforeDocsDiagnostics.filter((item) => item.code === 'undefined-local'),
    ).toHaveLength(1);

    const afterCode = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '## Документация',
      '  $lValue[1]',
      '# nolint: undefined-local',
      '  $result[$missing]',
    ].join('\n');
    const afterCodeDiagnostics = diagnose(afterCode);
    expect(
      afterCodeDiagnostics.filter((item) => item.code === 'nolint-directive'),
    ).toHaveLength(1);
    expect(
      afterCodeDiagnostics.filter((item) => item.code === 'undefined-local'),
    ).toHaveLength(1);
  });

  it('reports a directive before @CLASS and leaves diagnostics unsuppressed', () => {
    const text = [
      '# nolint',
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[$missing]',
    ].join('\n');
    const diagnostics = diagnose(text);
    expect(diagnostics.map((item) => item.code)).toEqual(
      expect.arrayContaining(['nolint-directive', 'undefined-local']),
    );
    const directive = diagnostics.find((item) => item.code === 'nolint-directive')!;
    expect(directive.range).toEqual({
      start: { line: 0, character: 0 },
      end: { line: 0, character: '# nolint'.length },
    });
  });

  it.each([
    ['bogus', '# nolint: bogus', 'bogus'],
    ['empty list', '# nolint:', 'нет списка правил'],
    ['missing commas', '# nolint: undefined-local option-key', 'запят'],
    ['all', '# nolint: all', 'all'],
    ['nolint-directive id', '# nolint: nolint-directive', 'nolint-directive'],
  ])('reports invalid directive syntax: %s', (_name, directiveLine, expectedText) => {
    const text = [
      '@CLASS',
      'Demo',
      directiveLine,
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[$missing]',
    ].join('\n');
    const diagnostics = diagnose(text);
    const directiveDiagnostics = diagnostics.filter(
      (item) => item.code === 'nolint-directive',
    );
    expect(directiveDiagnostics).toHaveLength(1);
    expect(directiveDiagnostics[0]).toMatchObject({
      code: 'nolint-directive',
      severity: 2,
      source: 'parser3-apus',
      range: {
        start: { line: 2, character: 0 },
      },
    });
    expect(directiveDiagnostics[0]!.message).toContain(expectedText);
    expect(directiveDiagnostics[0]!.message).toContain('nolint');
    // Ошибочная директива ничего не подавляет.
    expect(
      diagnostics.filter((item) => item.code === 'undefined-local'),
    ).toHaveLength(1);
  });

  it('uses active voice for directive syntax and zone messages', () => {
    const messages = (directiveLine: string, afterCode = false) => {
      const lines = [
        '@CLASS',
        'Demo',
        ...(afterCode ? [] : [directiveLine]),
        '@OPTIONS',
        'locals',
        '@run[]',
        ...(afterCode ? ['  $lValue[1]', directiveLine] : []),
        '  $result[$missing]',
      ];
      return diagnose(lines.join('\n'))
        .filter((item) => item.code === 'nolint-directive')
        .map((item) => item.message);
    };
    expect(messages('# nolint:')).toEqual([
      'В\u00a0директиве nolint после «:» нет списка правил',
    ]);
    expect(messages('# nolint: undefined-local,,option-key')).toEqual([
      'Директива nolint содержит пустой ID правила',
    ]);
    expect(messages('# nolint: undefined-local option-key')).toEqual([
      'Разделите правила в\u00a0директиве nolint запятыми: «undefined-local option-key»',
    ]);
    expect(messages('# nolint: nolint-directive')).toEqual([
      'Директива nolint не подавляет правило «nolint-directive»',
    ]);
    expect(messages('# nolint: bogus')).toEqual([
      'Директива nolint ссылается на неизвестное правило «bogus»',
    ]);
    expect(messages('# nolint: undefined-local', true)).toEqual([
      'Директива nolint не действует: разместите её в\u00a0заголовке класса, ведущей зоне метода или в\u00a0начале файла до первой строки кода',
    ]);
  });

  it('never suppresses nolint-directive or parser errors', () => {
    const text = [
      '@CLASS',
      'Demo',
      '# nolint',
      '# nolint: all',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[ok]',
    ].join('\n');
    const directives = diagnose(text).filter((item) => item.code === 'nolint-directive');
    expect(directives).toHaveLength(1);

    const broken = ['# nolint', '@main[]', '$v["unterminated'].join('\n');
    expect(diagnose(broken).some((item) => item.severity === 1)).toBe(true);
  });

  it('ignores directive lines in method documentation and method-doc-marker', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@run[]',
      '## Документация',
      '# nolint: undefined-local',
      '  $result[]',
    ].join('\n');
    expect(diagnose(text, 'snippet.p', onlyRules('method-doc-marker'))).toEqual([]);
    const file = fileOf(text);
    const method = file.parse.symbols.methods.find((item) => !item.implicitMain)!;
    expect(methodDocsAfterSignature(file, method)).toBe('Документация');

    const beforeDocs = [
      '@CLASS',
      'Demo',
      '@run[]',
      '# nolint',
      '## Документация',
      '  $result[]',
    ].join('\n');
    const fileBeforeDocs = fileOf(beforeDocs);
    const methodBeforeDocs = fileBeforeDocs.parse.symbols.methods.find(
      (item) => !item.implicitMain,
    )!;
    expect(methodDocsAfterSignature(fileBeforeDocs, methodBeforeDocs)).toBe('Документация');
  });

  it('ignores nolint-looking lines inside ^rem and multiline strings', () => {
    const remText = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  ^rem{',
      '# nolint: bogus',
      '  }',
      '  $result[$missing]',
    ].join('\n');
    const remDiagnostics = diagnose(remText);
    expect(remDiagnostics.filter((item) => item.code === 'nolint-directive')).toEqual([]);
    expect(remDiagnostics.filter((item) => item.code === 'undefined-local')).toHaveLength(1);

    const stringText = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $s[line1',
      '# nolint: bogus',
      '  line2]',
      '  $result[$missing]',
    ].join('\n');
    const stringDiagnostics = diagnose(stringText);
    expect(stringDiagnostics.filter((item) => item.code === 'nolint-directive')).toEqual([]);
    expect(stringDiagnostics.filter((item) => item.code === 'undefined-local')).toHaveLength(1);
  });

  it('does not extend class suppression to code outside the class', () => {
    const text = [
      '$outer[<pre>$inner[^json:string[$aData]]</pre>]',
      '@CLASS',
      'Demo',
      '# nolint',
      '@OPTIONS',
      'locals',
    ].join('\n');
    const diagnostics = diagnose(text);
    expect(diagnostics.filter((item) => item.code === 'nolint-directive')).toEqual([]);
    expect(diagnostics.filter((item) => item.code === 'untainted-html')).toHaveLength(1);
  });

  it('recognizes the nolint-directive setting', () => {
    expect(parseDiagnosticRuleSettings({ diagnostics: { rules: { 'nolint-directive': 'information' } } })['nolint-directive']).toBe(
      'information',
    );
    const text = ['@CLASS', 'Demo', '# nolint: bogus', '@run[]', '  $result[]'].join('\n');
    expect(
      diagnose(text, 'snippet.p', rules({ 'nolint-directive': 'off' })).filter(
        (item) => item.code === 'nolint-directive',
      ),
    ).toEqual([]);
    const info = diagnose(
      text,
      'snippet.p',
      rules({ 'nolint-directive': 'information' }),
    ).find((item) => item.code === 'nolint-directive');
    expect(info?.severity).toBe(3);
  });
});
