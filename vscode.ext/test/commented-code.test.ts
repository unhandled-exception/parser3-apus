import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateCatalog } from '@parser3-apus/catalog';
import { parse, positionToOffset } from '@parser3-apus/parser';
import type { CodeAction, Diagnostic } from 'vscode-languageserver/node';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DIAGNOSTIC_RULE_IDS,
  DiagnosticRuleSettings,
  getCodeActionsForFile,
  IndexedFile,
  LOCAL_DIAGNOSTIC_RULE_IDS,
  parseDiagnosticRuleSettings,
  SUPPRESSIBLE_RULES,
  WorkspaceManager,
} from '../packages/server/src';
import * as diagnosticsModule from '../packages/server/src/diagnostics';
import { analyzeCommentedCode } from '../packages/server/src/commented-code';
import * as variables from '../packages/server/src/variables';

const MESSAGE =
  'Блок закомментированного кода; удалите его или пометьте «# nolint: commented-code», если он нужен намеренно';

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
  settings: DiagnosticRuleSettings = onlyRules('commented-code'),
  filePath = 'snippet.p',
): Diagnostic[] {
  return collectDiagnostics({ file: fileOf(text, filePath), rules: settings });
}

function commentedDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics.filter((item) => item.code === 'commented-code');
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

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('commented-code rule settings', () => {
  it('is a local suppressible rule with information default and accepts overrides', () => {
    expect(DIAGNOSTIC_RULE_IDS).toContain('commented-code');
    expect(DEFAULT_DIAGNOSTIC_RULES['commented-code']).toBe('information');
    expect(LOCAL_DIAGNOSTIC_RULE_IDS.has('commented-code')).toBe(true);
    expect(SUPPRESSIBLE_RULES.has('commented-code')).toBe(true);
    expect(parseDiagnosticRuleSettings({ 'commented-code': 'off' })['commented-code']).toBe('off');
    expect(
      parseDiagnosticRuleSettings({ 'commented-code': 'warning' })['commented-code'],
    ).toBe('warning');
    expect(diagnose(['# ^call[]', '# $value[1]'].join('\n'), DEFAULT_DIAGNOSTIC_RULES)).toMatchObject([
      { code: 'commented-code', severity: 3, source: 'parser3-apus', message: MESSAGE },
    ]);
    expect(diagnose(['# ^call[]', '# $value[1]'].join('\n'), onlyRules('commented-code'))).toMatchObject([
      { code: 'commented-code', severity: 2, message: MESSAGE },
    ]);
    expect(
      commentedDiagnostics(
        diagnose(
          ['# ^call[]', '# $value[1]'].join('\n'),
          { ...DEFAULT_DIAGNOSTIC_RULES, 'commented-code': 'off' },
        ),
      ),
    ).toEqual([]);
  });
});

describe('commented-code blocks and heuristics', () => {
  it('reports a code-like block range including inner prose and empty comment lines', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@run[]',
      '# $lValue[1]',
      '#',
      '# ^if($lValue){',
      '#   $result[ok]',
      '# }',
      '# Просто комментарий.',
      '  $result[ok]',
    ].join('\n');
    const diagnostics = commentedDiagnostics(diagnose(text));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toBe(MESSAGE);
    expect(diagnostics[0]?.range).toEqual({
      start: { line: 3, character: 0 },
      end: { line: 8, character: '# Просто комментарий.'.length },
    });
  });

  it('recognizes call, variable, property, method and structural anchors', () => {
    for (const block of [
      ['# ^call[1]', '# ^other{2}'],
      ['# ^a[]', '# $x[1]'],
      ['# $lValue[1]', '# $lOther(2)'],
      ['# $.key[1]', '# $self.field[2]'],
      ['# @method[]', '# $aOptions.limit[1]'],
      ['# ^if($flag){', '# }'],
      ['# ^foreach($items;i){', '# $i[1]'],
      ['# ^return[1]', '# $result[ok]'],
    ]) {
      const diagnostics = commentedDiagnostics(diagnose(block.join('\n')));
      expect(diagnostics, block.join(' / ')).toHaveLength(1);
    }
  });

  it('enforces the boundary thresholds from the spec', () => {
    const pass = [
      ['# ^call[]', '# }', '# prose'],
      ['# ^call[]', '# }', '# prose one', '# prose two'],
      ['# ^call[]', '# ])', '# prose'],
    ];
    for (const lines of pass) {
      expect(commentedDiagnostics(diagnose(lines.join('\n'))), lines.join(' / ')).toHaveLength(1);
    }
    const fail = [
      ['# ^call[]', '# }', '# prose one', '# prose two', '# prose three'],
      ['# }', '# )'],
      ['# ^call[]'],
      ['# ^call[]', '# prose without anchor'],
      ['# Просто $var без скобок', '# Упоминание ^call без аргументов'],
      ['# ^call[]', '# ('],
      ['# ^call[]', '# ['],
      ['# ^call[]', '# ;'],
      ['# Просто $var (описание)', '# ^call (пример)'],
      ['# @method [args]', '# $var (описание)'],
    ];
    for (const lines of fail) {
      expect(commentedDiagnostics(diagnose(lines.join('\n'))), lines.join(' / ')).toEqual([]);
    }
  });

  it('excludes marker lines from the heuristic denominator', () => {
    const suppressed = analyzeCommentedCode(
      fileOf(
        [
          '# nolint: commented-code',
          '# ^call[]',
          '# }',
          '# prose one',
          '# prose two',
        ].join('\n'),
      ),
    );
    expect(suppressed.blocks).toHaveLength(1);
    expect(suppressed.blocks[0]).toMatchObject({
      suppressed: true,
      matchesHeuristic: true,
    });
    const tooMuchProse = analyzeCommentedCode(
      fileOf(
        ['# ^call[]', '# }', '# prose one', '# prose two', '# prose three'].join('\n'),
      ),
    );
    expect(tooMuchProse.blocks[0]?.matchesHeuristic).toBe(false);
  });

  it('excludes docs, header tails, expression comments, html comments, rem and indented hashes', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@run[] # ^call[] $x[1]',
      '## ^call[]',
      '## $x[1]',
      '  # ^call[]',
      '  # $x[1]',
      '  ^if(true # ^call[] $x[1]',
      '  ){$result[ok]}',
      '  ^rem{',
      '# ^call[]',
      '# $x[1]',
      '  }',
      '<div><!-- <div>^call[] $x[1]</div> --></div>',
      '',
    ].join('\n');
    expect(commentedDiagnostics(diagnose(text))).toEqual([]);
  });

  it('breaks blocks on blank lines, ## docs and #@ directives', () => {
    for (const separator of ['', '## doc', '#@base page.pt']) {
      const text = ['# ^call[]', separator, '# $x[1]'].join('\n');
      expect(commentedDiagnostics(diagnose(text)), JSON.stringify(separator)).toEqual([]);
    }
    const template = ['# ^call[]', '# $x[1]', ''].join('\n');
    expect(commentedDiagnostics(diagnose(template, onlyRules('commented-code'), 'page.pt'))).toHaveLength(1);
  });
});

describe('commented-code nolint suppression', () => {
  it('suppresses a block with a marker on its first or last line without nolint-directive', () => {
    const first = [
      '@CLASS',
      'Demo',
      '@run[]',
      '  $result[ok]',
      '# nolint: commented-code',
      '# ^call[]',
      '# $x[1]',
    ].join('\n');
    const last = [
      '@CLASS',
      'Demo',
      '@run[]',
      '  $result[ok]',
      '# ^call[]',
      '# $x[1]',
      '# nolint: commented-code',
    ].join('\n');
    for (const text of [first, last]) {
      const diagnostics = diagnose(text, onlyRules('commented-code', 'nolint-directive'));
      expect(diagnostics).toEqual([]);
    }
  });

  it('splits blocks at a marker and does not suppress the following block', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@run[]',
      '  $result[ok]',
      '# ^callA[]',
      '# $a[1]',
      '# nolint: commented-code',
      '# ^callB[]',
      '# $b[1]',
    ].join('\n');
    const diagnostics = diagnose(text, onlyRules('commented-code', 'nolint-directive'));
    expect(diagnostics.map((item) => item.code)).toEqual(['commented-code']);
    expect(diagnostics[0]?.range).toEqual({
      start: { line: 7, character: 0 },
      end: { line: 8, character: '# $b[1]'.length },
    });
  });

  it('prefers block adjacency over the method leading zone but keeps a standalone zone marker', () => {
    const adjacent = [
      '@CLASS',
      'Demo',
      '@run[]',
      '# nolint: commented-code',
      '# ^callA[]',
      '# $a[1]',
      '  $result[ok]',
      '# ^callB[]',
      '# $b[1]',
    ].join('\n');
    const adjacentDiagnostics = commentedDiagnostics(
      diagnose(adjacent, onlyRules('commented-code', 'nolint-directive')),
    );
    expect(adjacentDiagnostics).toHaveLength(1);
    expect(adjacentDiagnostics[0]?.range.start.line).toBe(7);

    const zoneOnly = [
      '@CLASS',
      'Demo',
      '@run[]',
      '# nolint: commented-code',
      '  $result[ok]',
      '# ^call[]',
      '# $x[1]',
    ].join('\n');
    expect(diagnose(zoneOnly, onlyRules('commented-code', 'nolint-directive'))).toEqual([]);

    const fileZone = [
      '# nolint: commented-code',
      '',
      '# ^call[]',
      '# $x[1]',
    ].join('\n');
    expect(diagnose(fileZone, onlyRules('commented-code', 'nolint-directive'))).toEqual([]);
  });

  it('suppresses both adjacent blocks when two markers are consecutive', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@run[]',
      '  $result[ok]',
      '# ^callA[]',
      '# $a[1]',
      '# nolint: commented-code',
      '# nolint: commented-code',
      '# ^callB[]',
      '# $b[1]',
    ].join('\n');
    expect(diagnose(text, onlyRules('commented-code', 'nolint-directive'))).toEqual([]);
  });

  it('accepts a marker-only block without diagnostics', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@run[]',
      '  $result[ok]',
      '# nolint: commented-code',
    ].join('\n');
    expect(diagnose(text, onlyRules('commented-code', 'nolint-directive'))).toEqual([]);
  });
});

describe('commented-code cache invalidation', () => {
  it('recomputes blocks after reparsing an edited open document', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-commented-code-'));
    tmpDirs.push(parent);
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const filePath = path.join(dir, 'main.p');
    const initial = ['@CLASS', 'Demo', '@OPTIONS', 'locals', '@run[]', '  $result[ok]', '# ^call[]', '# $x[1]', ''].join('\n');
    fs.writeFileSync(filePath, initial);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const uri = pathToFileURL(fs.realpathSync(filePath)).href;
    const settings = onlyRules('commented-code');
    const locate = () => ws.locate(uri);
    expect(
      collectDiagnostics({
        file: locate().file!,
        project: locate().project,
        rules: settings,
      }).filter((item) => item.code === 'commented-code'),
    ).toHaveLength(1);
    const edited = ['@CLASS', 'Demo', '@OPTIONS', 'locals', '@run[]', '  $result[ok]', '# Просто проза.', ''].join('\n');
    await ws.updateOpenDocumentAsync(uri, edited, parse(edited, { file: fs.realpathSync(filePath) }));
    expect(
      collectDiagnostics({
        file: locate().file!,
        project: locate().project,
        rules: settings,
      }).filter((item) => item.code === 'commented-code'),
    ).toEqual([]);
  });
});

describe('commented-code quick fix', () => {
  it('inserts the block marker and removes the diagnostic with no generic nolint actions', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@run[]',
      '  $result[ok]',
      '# ^call[]',
      '# $x[1]',
      '  $done[1]',
    ].join('\n');
    const diagnostics = diagnose(text, onlyRules('commented-code', 'nolint-directive'));
    expect(diagnostics).toHaveLength(1);
    const action = actionsAt(text, diagnostics[0]!, diagnostics)[0]!;
    expect(action.title).toBe('Пометить как намеренный комментарий');
    const actions = actionsAt(text, diagnostics[0]!, diagnostics);
    expect(actions.map((item) => item.title)).toEqual([
      'Пометить как намеренный комментарий',
    ]);
    const fixed = applyAction(text, action);
    expect(fixed).toBe(
      [
        '@CLASS',
        'Demo',
        '@run[]',
        '  $result[ok]',
        '# nolint: commented-code',
        '# ^call[]',
        '# $x[1]',
        '  $done[1]',
      ].join('\n'),
    );
    expect(diagnose(fixed, onlyRules('commented-code', 'nolint-directive'))).toEqual([]);
  });

  it('removes the diagnostic after a quick fix following an existing marker', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@run[]',
      '  $result[ok]',
      '# ^callA[]',
      '# $a[1]',
      '# nolint: commented-code',
      '# ^callB[]',
      '# $b[1]',
    ].join('\n');
    const diagnostics = diagnose(text, onlyRules('commented-code', 'nolint-directive'));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.range.start.line).toBe(7);
    const actions = actionsAt(text, diagnostics[0]!, diagnostics);
    expect(actions.map((item) => item.title)).toEqual([
      'Пометить как намеренный комментарий',
    ]);
    const fixed = applyAction(text, actions[0]!);
    expect(fixed).toContain(
      ['# nolint: commented-code', '# nolint: commented-code', '# ^callB[]'].join(
        '\n',
      ),
    );
    expect(diagnose(fixed, onlyRules('commented-code', 'nolint-directive'))).toEqual([]);
  });

  it('preserves CRLF line endings', () => {
    const text = ['@CLASS', 'Demo', '@run[]', '  $result[ok]', '# ^call[]', '# $x[1]'].join('\r\n');
    const diagnostics = diagnose(text, onlyRules('commented-code'));
    const action = actionsAt(text, diagnostics[0]!, diagnostics)[0]!;
    expect(applyAction(text, action)).toBe(
      [
        '@CLASS',
        'Demo',
        '@run[]',
        '  $result[ok]',
        '# nolint: commented-code',
        '# ^call[]',
        '# $x[1]',
      ].join('\r\n'),
    );
  });

  it('in a leading zone adds a block marker rather than suppressing the whole method', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@run[]',
      '# ^callA[]',
      '# $a[1]',
      '  $result[ok]',
      '# ^callB[]',
      '# $b[1]',
    ].join('\n');
    const diagnostics = diagnose(text, onlyRules('commented-code', 'nolint-directive'));
    expect(diagnostics).toHaveLength(2);
    const first = diagnostics.find((item) => item.range.start.line === 3)!;
    const actions = actionsAt(text, first, diagnostics);
    expect(actions.map((item) => item.title)).toEqual([
      'Пометить как намеренный комментарий',
    ]);
    const fixed = applyAction(text, actions[0]!);
    const remaining = commentedDiagnostics(
      diagnose(fixed, onlyRules('commented-code', 'nolint-directive')),
    );
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.range.start.line).toBe(7);
  });

  it('does not call collectDiagnostics or buildVariableIndex on quick fix', () => {
    const text = ['@CLASS', 'Demo', '@run[]', '  $result[ok]', '# ^call[]', '# $x[1]'].join('\n');
    const file = fileOf(text);
    const diagnostics = collectDiagnostics({
      file,
      rules: onlyRules('commented-code'),
    });
    const collectSpy = vi.spyOn(diagnosticsModule, 'collectDiagnostics');
    const buildVariableIndex = vi.spyOn(variables, 'buildVariableIndex');
    try {
      const actions = getCodeActionsForFile(undefined, file, diagnostics[0]!.range.start, diagnostics);
      expect(actions.map((item) => item.title)).toEqual([
        'Пометить как намеренный комментарий',
      ]);
      expect(collectSpy).not.toHaveBeenCalled();
      expect(buildVariableIndex).not.toHaveBeenCalled();
    } finally {
      collectSpy.mockRestore();
      buildVariableIndex.mockRestore();
    }
  });
});
