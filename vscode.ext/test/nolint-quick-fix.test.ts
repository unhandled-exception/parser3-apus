import { describe, expect, it } from 'vitest';
import { parse, positionToOffset } from '@parser3-apus/parser';
import type { CodeAction, Diagnostic } from 'vscode-languageserver/node';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  getCodeActionsForFile,
  IndexedFile,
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

function diagnose(
  text: string,
  filePath = 'snippet.p',
  settings = rules(),
): Diagnostic[] {
  return collectDiagnostics({ file: fileOf(text, filePath), rules: settings });
}

function diagnosticOf(diagnostics: Diagnostic[], code: string, index = 0): Diagnostic {
  const found = diagnostics.filter((item) => item.code === code)[index];
  expect(found).toBeDefined();
  return found!;
}

function actionsAt(
  text: string,
  diagnostic: Diagnostic,
  diagnostics: Diagnostic[] = [diagnostic],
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

function nolintTitles(actions: CodeAction[]): string[] {
  return actions
    .map((action) => action.title)
    .filter((title) => title.startsWith('Подавить правило'));
}

describe('quick fixes for # nolint directives', () => {
  it('offers method and class scopes for method code and inserts at their anchors', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[$missing]',
    ].join('\n');
    const diagnostics = diagnose(text);
    const diagnostic = diagnosticOf(diagnostics, 'undefined-local');
    const actions = actionsAt(text, diagnostic, diagnostics);
    const nolint = actions.filter((action) => action.title.startsWith('Подавить правило'));
    expect(nolint.map((action) => action.title)).toEqual([
      'Подавить правило «undefined-local» в методе',
      'Подавить правило «undefined-local» в классе',
    ]);

    const methodText = applyAction(text, nolint[0]!);
    expect(methodText).toBe(
      [
        '@CLASS',
        'Demo',
        '@OPTIONS',
        'locals',
        '@run[]',
        '# nolint: undefined-local',
        '  $result[$missing]',
      ].join('\n'),
    );
    expect(
      diagnose(methodText).filter((item) => item.code === 'undefined-local'),
    ).toEqual([]);

    const classText = applyAction(text, nolint[1]!);
    expect(classText).toBe(
      [
        '@CLASS',
        'Demo',
        '@OPTIONS',
        'locals',
        '# nolint: undefined-local',
        '@run[]',
        '  $result[$missing]',
      ].join('\n'),
    );
    expect(diagnose(classText).filter((item) => item.code === 'undefined-local')).toEqual([]);
  });

  it('places a method directive after ## docs and before the blank line', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '## Документация метода.',
      '',
      '  $result[$missing]',
    ].join('\n');
    const diagnostics = diagnose(text);
    const diagnostic = diagnosticOf(diagnostics, 'undefined-local');
    const actions = actionsAt(text, diagnostic, diagnostics);
    const methodAction = actions.find(
      (action) => action.title === 'Подавить правило «undefined-local» в методе',
    );
    expect(methodAction).toBeDefined();
    const result = applyAction(text, methodAction!);
    expect(result).toBe(
      [
        '@CLASS',
        'Demo',
        '@OPTIONS',
        'locals',
        '@run[]',
        '## Документация метода.',
        '# nolint: undefined-local',
        '',
        '  $result[$missing]',
      ].join('\n'),
    );
    expect(diagnose(result).filter((item) => item.code === 'undefined-local')).toEqual([]);
  });

  it('appends the rule to the last valid directive in the zone and preserves spacing', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '## Документация метода.',
      '# nolint : option-key  ',
      '  $result[$missing]',
    ].join('\n');
    const diagnostics = diagnose(text);
    const diagnostic = diagnosticOf(diagnostics, 'undefined-local');
    const actions = actionsAt(text, diagnostic, diagnostics);
    const methodAction = actions.find(
      (action) => action.title === 'Подавить правило «undefined-local» в методе',
    );
    expect(methodAction).toBeDefined();
    const result = applyAction(text, methodAction!);
    expect(result).toContain('# nolint : option-key, undefined-local  \n');
    const after = diagnose(result);
    expect(after.filter((item) => item.code === 'undefined-local')).toEqual([]);
    expect(after.filter((item) => item.code === 'nolint-directive')).toEqual([]);
  });

  it('merges into the last valid directive in the class header and ignores malformed ones', () => {
    const text = [
      '@CLASS',
      'Demo',
      '# nolint: option-key',
      '# nolint: bogus',
      '# nolint: untainted-html',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[$missing]',
    ].join('\n');
    const diagnostics = diagnose(text);
    const diagnostic = diagnosticOf(diagnostics, 'undefined-local');
    const actions = actionsAt(text, diagnostic, diagnostics);
    const classAction = actions.find(
      (action) => action.title === 'Подавить правило «undefined-local» в классе',
    );
    expect(classAction).toBeDefined();
    const result = applyAction(text, classAction!);
    expect(result).toContain('# nolint: option-key\n');
    expect(result).toContain('# nolint: bogus\n');
    expect(result).toContain('# nolint: untainted-html, undefined-local\n');
  });

  it('inserts a class directive at the end of the header and keeps malformed directives', () => {
    const text = [
      '@CLASS',
      'Demo',
      '# nolint: bogus',
      '@BASE',
      'Base',
      '@OPTIONS',
      'locals',
      '',
      '@run[]',
      '  $result[$missing]',
      '@CLASS',
      'Base',
      '@run[]',
      '  $result[]',
    ].join('\n');
    const diagnostics = diagnose(text);
    const diagnostic = diagnosticOf(diagnostics, 'undefined-local');
    const actions = actionsAt(text, diagnostic, diagnostics);
    const classAction = actions.find(
      (action) => action.title === 'Подавить правило «undefined-local» в классе',
    );
    expect(classAction).toBeDefined();
    const result = applyAction(text, classAction!);
    expect(result).toContain(
      [
        '@OPTIONS',
        'locals',
        '# nolint: undefined-local',
        '',
        '@run[]',
      ].join('\n'),
    );
    expect(result).toContain('# nolint: bogus\n');
    const after = diagnose(result);
    expect(after.filter((item) => item.code === 'undefined-local')).toEqual([]);
    expect(after.filter((item) => item.code === 'nolint-directive')).toHaveLength(1);
  });

  it('uses CRLF for inserted directive lines', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[$missing]',
      '',
    ].join('\r\n');
    const diagnostics = diagnose(text);
    const diagnostic = diagnosticOf(diagnostics, 'undefined-local');
    const actions = actionsAt(text, diagnostic, diagnostics);
    const methodAction = actions.find(
      (action) => action.title === 'Подавить правило «undefined-local» в методе',
    );
    expect(methodAction).toBeDefined();
    const result = applyAction(text, methodAction!);
    expect(result).toContain('@run[]\r\n# nolint: undefined-local\r\n  $result[$missing]\r\n');
    expect(result.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('offers a file fix for implicit main templates after leading comments', () => {
    const text = ['# Заголовок шаблона', '', '<div>^json:string[$data]</div>'].join('\n');
    const diagnostics = diagnose(text, 'page.pt', onlyRules('untainted-html'));
    const diagnostic = diagnosticOf(diagnostics, 'untainted-html');
    const actions = actionsAt(text, diagnostic, diagnostics, 'page.pt');
    const nolint = actions.filter((action) => action.title.startsWith('Подавить правило'));
    expect(nolint.map((action) => action.title)).toEqual([
      'Подавить правило «untainted-html» в файле',
    ]);
    const result = applyAction(text, nolint[0]!);
    expect(result).toBe(
      [
        '# Заголовок шаблона',
        '',
        '# nolint: untainted-html',
        '<div>^json:string[$data]</div>',
      ].join('\n'),
    );
    expect(
      diagnose(result, 'page.pt', onlyRules('untainted-html')).filter(
        (item) => item.code === 'untainted-html',
      ),
    ).toEqual([]);
  });

  it('offers method and file scopes for explicit main in a template', () => {
    const text = ['@main[aData]', '<div>^json:string[$aData]</div>'].join('\n');
    const settings = onlyRules('untainted-html');
    const diagnostics = diagnose(text, 'page.pt', settings);
    const diagnostic = diagnosticOf(diagnostics, 'untainted-html');
    const actions = actionsAt(text, diagnostic, diagnostics, 'page.pt');
    const nolint = actions.filter((action) => action.title.startsWith('Подавить правило'));
    expect(nolint.map((action) => action.title)).toEqual([
      'Подавить правило «untainted-html» в методе',
      'Подавить правило «untainted-html» в файле',
    ]);
    const fileResult = applyAction(text, nolint[1]!);
    expect(fileResult).toBe(
      [
        '# nolint: untainted-html',
        '@main[aData]',
        '<div>^json:string[$aData]</div>',
      ].join('\n'),
    );
    expect(
      diagnose(fileResult, 'page.pt', settings).filter(
        (item) => item.code === 'untainted-html',
      ),
    ).toEqual([]);
  });

  it('fixes all method doc markers at once and offers only class/file nolint scopes', () => {
    const text = [
      '@CLASS',
      'pfDemo',
      '@m[]',
      '# Первая строка.',
      '# nolint: option-key',
      '# Вторая строка.',
      '  $result[]',
      '@n[]',
      '# Одна строка.',
      '  $result[]',
      '@body[]',
      '  # Не док.',
      '  $result[]',
    ].join('\n');
    const settings = onlyRules('method-doc-marker');
    const diagnostics = diagnose(text, 'snippet.p', settings);
    const markers = diagnostics.filter((item) => item.code === 'method-doc-marker');
    expect(markers).toHaveLength(3);

    const first = markers[0]!;
    const actions = actionsAt(text, first, diagnostics);
    const titles = actions.map((action) => action.title);
    expect(titles).toEqual([
      'Заменить все «#» на «##» в методе',
      'Подавить правило «method-doc-marker» в классе',
    ]);
    const allFix = actions[0]!;
    const fixed = applyAction(text, allFix);
    expect(fixed).toBe(
      [
        '@CLASS',
        'pfDemo',
        '@m[]',
        '## Первая строка.',
        '# nolint: option-key',
        '## Вторая строка.',
        '  $result[]',
        '@n[]',
        '# Одна строка.',
        '  $result[]',
        '@body[]',
        '  # Не док.',
        '  $result[]',
      ].join('\n'),
    );
    expect(
      diagnose(fixed, 'snippet.p', settings).filter(
        (item) => item.code === 'method-doc-marker',
      ),
    ).toEqual([
      expect.objectContaining({ range: expect.objectContaining({ start: { line: 8, character: 0 } }) }),
    ]);

    const singleActions = actionsAt(text, markers[2]!, diagnostics);
    expect(singleActions.map((action) => action.title)).toEqual([
      'Заменить «#» на «##»',
      'Подавить правило «method-doc-marker» в классе',
    ]);
    const singleFixed = applyAction(text, singleActions[0]!);
    expect(singleFixed).toContain('@n[]\n## Одна строка.\n  $result[]');
    expect(singleFixed).toContain('@m[]\n# Первая строка.');
  });

  it('offers a file nolint scope without a method scope for method-doc-marker in a classless .p', () => {
    const text = [
      '@main[]',
      '## Документация.',
      '# Комментарий.',
      '  $result[ok]',
    ].join('\n');
    const settings = onlyRules('method-doc-marker');
    const diagnostics = diagnose(text, 'main.p', settings);
    const diagnostic = diagnosticOf(diagnostics, 'method-doc-marker');
    const actions = actionsAt(text, diagnostic, diagnostics, 'main.p');
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить «#» на «##»',
      'Подавить правило «method-doc-marker» в файле',
    ]);
    const fileFix = actions.find(
      (action) => action.title === 'Подавить правило «method-doc-marker» в файле',
    )!;
    const fixed = applyAction(text, fileFix);
    expect(fixed).toBe(
      [
        '# nolint: method-doc-marker',
        '@main[]',
        '## Документация.',
        '# Комментарий.',
        '  $result[ok]',
      ].join('\n'),
    );
    expect(
      diagnose(fixed, 'main.p', settings).filter((item) => item.code === 'method-doc-marker'),
    ).toEqual([]);
  });

  it('offers a file nolint scope for other rules in a classless .p with explicit main', () => {
    const text = ['@main[aParam]', '  $result[$missing]'].join('\n');
    const diagnostics = diagnose(text, 'main.p');
    const diagnostic = diagnosticOf(diagnostics, 'undefined-local');
    const actions = actionsAt(text, diagnostic, diagnostics, 'main.p');
    expect(nolintTitles(actions)).toEqual([
      'Подавить правило «undefined-local» в методе',
      'Подавить правило «undefined-local» в файле',
    ]);
    const fileFix = actions.find(
      (action) => action.title === 'Подавить правило «undefined-local» в файле',
    )!;
    const fixed = applyAction(text, fileFix);
    expect(fixed).toBe(
      ['# nolint: undefined-local', '@main[aParam]', '  $result[$missing]'].join('\n'),
    );
    expect(
      diagnose(fixed, 'main.p').filter((item) => item.code === 'undefined-local'),
    ).toEqual([]);
  });

  it('offers a file nolint scope for method-doc-marker in a template without class', () => {
    const text = [
      '@run[]',
      '## Документация.',
      '# Комментарий.',
      '  $result[ok]',
    ].join('\n');
    const settings = onlyRules('method-doc-marker');
    const diagnostics = diagnose(text, 'page.pt', settings);
    const diagnostic = diagnosticOf(diagnostics, 'method-doc-marker');
    const actions = actionsAt(text, diagnostic, diagnostics, 'page.pt');
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить «#» на «##»',
      'Подавить правило «method-doc-marker» в файле',
    ]);
  });

  it('places nolint actions after an existing quick fix and orders scopes from narrow to wide', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[aParam]',
      '  $result[$aParamm]',
    ].join('\n');
    const settings = onlyRules('undefined-local');
    const diagnostics = diagnose(text, 'snippet.p', settings);
    const diagnostic = diagnosticOf(diagnostics, 'undefined-local');
    const actions = actionsAt(text, diagnostic, diagnostics);
    expect(actions.map((action) => action.title)).toEqual([
      'Заменить на $aParam',
      'Подавить правило «undefined-local» в методе',
      'Подавить правило «undefined-local» в классе',
    ]);
  });

  it('offers real class suppression for invalid-partial-option', () => {
    const text = [
      '@CLASS',
      'Base',
      '@run[]',
      '  $result[]',
      '@CLASS',
      'Demo',
      '@BASE',
      'Base',
      '@OPTIONS',
      'partial',
      '@run[]',
      '  $result[]',
    ].join('\n');
    const settings = onlyRules('invalid-partial-option');
    const diagnostics = diagnose(text, 'snippet.p', settings);
    const diagnostic = diagnosticOf(diagnostics, 'invalid-partial-option');
    const actions = actionsAt(text, diagnostic, diagnostics);
    expect(actions.map((action) => action.title)).toEqual([
      'Подавить правило «invalid-partial-option» в классе',
    ]);
    const result = applyAction(text, actions[0]!);
    expect(result).toBe(
      [
        '@CLASS',
        'Base',
        '@run[]',
        '  $result[]',
        '@CLASS',
        'Demo',
        '@BASE',
        'Base',
        '@OPTIONS',
        'partial',
        '# nolint: invalid-partial-option',
        '@run[]',
        '  $result[]',
      ].join('\n'),
    );
    const after = diagnose(result, 'snippet.p', settings);
    expect(after.filter((item) => item.code === 'invalid-partial-option')).toEqual([]);
    expect(after.filter((item) => item.code === 'nolint-directive')).toEqual([]);
  });

  it('offers nolint fixes for every suppressible rule but not for parser or nolint diagnostics', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '# nolint: bogus',
      '  $result[ok]',
    ].join('\n');
    const callText = [
      '@CLASS',
      'CallFix',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $lOptions.contains[action]',
    ].join('\n');
    const callPosition = { line: 5, character: 2 };
    const callDiagnostic: Diagnostic = {
      range: { start: callPosition, end: callPosition },
      severity: 2,
      code: 'call-vs-construct',
      source: 'parser3-apus',
      message: 'call-vs-construct',
    };
    const callActions = getCodeActionsForFile(undefined, fileOf(callText), callPosition, [
      callDiagnostic,
    ]);
    expect(callActions.map((action) => action.title)).toEqual([
      'Подавить правило «call-vs-construct» в методе',
      'Подавить правило «call-vs-construct» в классе',
    ]);

    const directiveDiagnostic = diagnosticOf(diagnose(text), 'nolint-directive');
    const directiveActions = actionsAt(text, directiveDiagnostic, [directiveDiagnostic]);
    expect(nolintTitles(directiveActions)).toEqual([]);
    expect(directiveActions).toEqual([]);

    const broken = ['@CLASS', 'Demo', '@run[$x'].join('\n');
    const brokenFile = fileOf(broken);
    const parserDiagnostics = collectDiagnostics({ file: brokenFile, rules: rules() });
    const parseError = parserDiagnostics.find((item) => item.severity === 1)!;
    expect(parseError).toBeDefined();
    expect(nolintTitles(actionsAt(broken, parseError, parserDiagnostics))).toEqual([]);
  });

  it('does not offer a nolint fix for diagnostics outside any allowed zone', () => {
    const text = [
      '$outer[<pre>$inner[^json:string[$aData]]</pre>]',
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
    ].join('\n');
    const settings = onlyRules('untainted-html');
    const diagnostics = diagnose(text, 'snippet.p', settings);
    const diagnostic = diagnosticOf(diagnostics, 'untainted-html');
    const actions = actionsAt(text, diagnostic, diagnostics);
    expect(nolintTitles(actions)).toEqual([]);
  });
});
