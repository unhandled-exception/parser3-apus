import { describe, expect, it } from 'vitest';
import { parse } from '@parser3-apus/parser';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES,
  DiagnosticRuleSettings,
  getCodeActionsForFile,
  IndexedFile,
  parseMethodDocMarkerClassPrefixes,
} from '../packages/server/src';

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

function diagnose(
  text: string,
  filePath = 'snippet.p',
  prefixes?: readonly string[],
) {
  return collectDiagnostics({
    file: fileOf(text, filePath),
    rules: onlyRules('method-doc-marker'),
    ...(prefixes ? { methodDocMarkerClassPrefixes: prefixes } : {}),
  });
}

describe('method-doc-marker', () => {
  it('does not diagnose a pure # comment block by default', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@m[]',
      '# Комментарий к следующему коду.',
      '  $result[ok]',
      '',
    ].join('\n');
    expect(diagnose(text)).toEqual([]);
  });

  it('does not diagnose a pure # block in a classless .p script', () => {
    const text = ['@main[]', '# Комментарий к следующему коду.', '  $result[ok]', ''].join('\n');
    expect(diagnose(text, 'main.p')).toEqual([]);
  });

  it('diagnoses single # lines inside a mixed ##/# block', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@m[]',
      '## Документация метода.',
      '# Вторая строка документации.',
      '  $result[ok]',
      '',
    ].join('\n');
    const diagnostics = diagnose(text);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: 'method-doc-marker',
      range: { start: { line: 4, character: 0 }, end: { line: 4, character: 1 } },
    });
  });

  it('diagnoses a pure # block in classes matching default strict prefixes', () => {
    for (const className of [
      'pfClass',
      'pfSQLTable',
      'aqlProfileCore',
      'apusClass',
      'apusЁлка',
      'pfЁлка',
      'pf𐐀Class',
    ]) {
      const text = [
        '@CLASS',
        className,
        '@m[]',
        '# Комментарий.',
        '  $result[ok]',
        '',
      ].join('\n');
      const diagnostics = diagnose(text);
      expect(diagnostics, className).toHaveLength(1);
      expect(diagnostics[0]?.code).toBe('method-doc-marker');
    }
  });

  it('does not enable strict mode for names without prefix + uppercase Unicode letter', () => {
    for (const className of ['pf2foo', 'pfoo', 'pf', 'PfClass', 'apusfoo', 'apus', 'ApusClass']) {
      const text = [
        '@CLASS',
        className,
        '@m[]',
        '# Комментарий.',
        '  $result[ok]',
        '',
      ].join('\n');
      expect(diagnose(text), className).toEqual([]);
    }
  });

  it('honors configured strict prefixes and disables strict mode with an empty list', () => {
    const custom = [
      '@CLASS',
      'customDemo',
      '@m[]',
      '# Комментарий.',
      '  $result[ok]',
      '',
    ].join('\n');
    expect(diagnose(custom, 'snippet.p', ['custom'])).toHaveLength(1);
    expect(diagnose(custom, 'snippet.p', ['pf'])).toEqual([]);
    const pf = ['@CLASS', 'pfDemo', '@m[]', '# Комментарий.', '  $result[ok]', ''].join('\n');
    expect(diagnose(pf, 'snippet.p', [])).toEqual([]);
    const apus = [
      '@CLASS',
      'apusDemo',
      '@m[]',
      '# Комментарий.',
      '  $result[ok]',
      '',
    ].join('\n');
    expect(diagnose(apus)).toHaveLength(1);
    expect(diagnose(apus, 'snippet.p', ['custom'])).toEqual([]);
    expect(diagnose(apus, 'snippet.p', ['apus'])).toHaveLength(1);
  });

  it('ignores blank lines, #@ directives and nolint directive lines when classifying a block', () => {
    const text = [
      '@CLASS',
      'pfDemo',
      '@m[]',
      '#@use lib/used.p',
      '# nolint: option-key',
      '# Комментарий.',
      '  $result[ok]',
      '@n[]',
      '',
      '# Комментарий после пустой строки.',
      '  $result[ok]',
      '',
    ].join('\n');
    const diagnostics = diagnose(text);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.range.start.line).toBe(5);
  });

  it('does not offer a marker quick fix for a stale diagnostic in a non-strict pure # block', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@m[]',
      '# Комментарий.',
      '  $result[ok]',
      '',
    ].join('\n');
    const file = fileOf(text);
    const stale = {
      range: {
        start: { line: 3, character: 0 },
        end: { line: 3, character: 1 },
      },
      severity: 2 as const,
      code: 'method-doc-marker',
      source: 'parser3-apus',
      message: 'В документации метода @m используйте «##» вместо одиночного «#»',
    };
    const actions = getCodeActionsForFile(
      undefined,
      file,
      { line: 3, character: 0 },
      [stale],
      undefined,
      ['pf', 'aql'],
    );
    expect(actions.some((action) => action.title.includes('Заменить'))).toBe(false);

    const customText = [
      '@CLASS',
      'customDemo',
      '@m[]',
      '# Комментарий.',
      '  $result[ok]',
      '',
    ].join('\n');
    const customFile = fileOf(customText);
    const withCustom = getCodeActionsForFile(
      undefined,
      customFile,
      { line: 3, character: 0 },
      [stale],
      undefined,
      ['custom'],
    );
    expect(withCustom.some((action) => action.title.includes('Заменить'))).toBe(true);
    const withPf = getCodeActionsForFile(
      undefined,
      customFile,
      { line: 3, character: 0 },
      [stale],
      undefined,
      ['pf'],
    );
    expect(withPf.some((action) => action.title.includes('Заменить'))).toBe(false);

    const apusText = [
      '@CLASS',
      'apusDemo',
      '@m[]',
      '# Комментарий.',
      '  $result[ok]',
      '',
    ].join('\n');
    const apusFile = fileOf(apusText);
    const withDefault = getCodeActionsForFile(
      undefined,
      apusFile,
      { line: 3, character: 0 },
      [stale],
    );
    expect(withDefault.some((action) => action.title.includes('Заменить'))).toBe(true);
  });

  it('parses strict class prefixes from settings with defaults and normalization', () => {
    expect([...DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES]).toEqual(['pf', 'aql', 'apus']);
    expect(parseMethodDocMarkerClassPrefixes(undefined)).toEqual(['pf', 'aql', 'apus']);
    expect(
      parseMethodDocMarkerClassPrefixes({ diagnostics: { rules: {} } }, ['custom']),
    ).toEqual(['custom']);
    expect(
      parseMethodDocMarkerClassPrefixes({
        diagnostics: {
          methodDocMarkerClassPrefixes: [' custom ', '', 42, 'pf', 'custom', '  '],
        },
      }),
    ).toEqual(['custom', 'pf']);
    expect(
      parseMethodDocMarkerClassPrefixes({
        diagnostics: { methodDocMarkerClassPrefixes: [] },
      }),
    ).toEqual([]);
    expect(
      parseMethodDocMarkerClassPrefixes(
        { diagnostics: { methodDocMarkerClassPrefixes: 'pf' } },
        ['keep'],
      ),
    ).toEqual(['keep']);
  });
});
