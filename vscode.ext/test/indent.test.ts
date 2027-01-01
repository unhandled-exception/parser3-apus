import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { applyCommentAwareIndent } from '../packages/extension/src/indent';

const root = path.resolve(__dirname, '..');

describe('comment-aware indentation', () => {
  it('keeps # in column 1 and indents after # ', () => {
    expect(
      applyCommentAwareIndent(
        ['# $x[1]', '#   comment', '  normal', ''],
        'indent',
        2,
        true,
      ),
    ).toEqual(['#   $x[1]', '#     comment', '    normal', '  ']);
  });

  it('outdents after # and normal lines with spaces and tabs', () => {
    expect(
      applyCommentAwareIndent(
        ['#   $x[1]', '# comment', '\tnormal', '  two'],
        'outdent',
        2,
        true,
      ),
    ).toEqual(['# $x[1]', '# comment', 'normal', 'two']);
    expect(
      applyCommentAwareIndent(['#\tcomment', '\tnormal'], 'outdent', 4, false),
    ).toEqual(['#comment', 'normal']);
  });

  it('handles a bare # line and mixed blocks', () => {
    expect(
      applyCommentAwareIndent(['#', '# text', 'plain'], 'indent', 4, false),
    ).toEqual(['# \t', '# \ttext', '\tplain']);
    expect(applyCommentAwareIndent(['#'], 'outdent', 4, false)).toEqual(['#']);
  });

  it('preserves ## doc-comment markers and adjusts indentation after them', () => {
    expect(
      applyCommentAwareIndent(
        ['## text', '### heading', '##', '##   ', '##text', '##\ttext'],
        'indent',
        2,
        true,
      ),
    ).toEqual([
      '##   text',
      '###   heading',
      '##',
      '##   ',
      '##  text',
      '##  \ttext',
    ]);
    expect(
      applyCommentAwareIndent(
        ['##   text', '###  heading', '##\ttext', '## text'],
        'outdent',
        2,
        true,
      ),
    ).toEqual(['## text', '### heading', '##text', '## text']);
    expect(
      applyCommentAwareIndent(['## text', '##'], 'indent', 4, false),
    ).toEqual(['## \ttext', '##']);
  });

  it('leaves decorative comment rules and #@ directives untouched', () => {
    const opaque = [
      '#------------------------------------------------------------------',
      '#====   ',
      '#----\t',
      '#####',
      '#@import ./people_mode.pt',
      '#@base /_base.pt',
    ];
    expect(applyCommentAwareIndent(opaque, 'indent', 2, true)).toEqual(opaque);
    expect(applyCommentAwareIndent(opaque, 'outdent', 2, true)).toEqual(opaque);
  });

  it('declares noIndent lineComment, no blockComment and no insertSpace override', () => {
    const config = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'extension', 'language-configuration.json'), 'utf8'),
    );
    expect(config.comments.lineComment).toEqual({ comment: '#', noIndent: true });
    expect(config.comments.blockComment).toBeUndefined();
    expect(config.comments.insertSpace).toBeUndefined();
  });

  it('declares extension contributions, settings and keybindings', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'extension', 'package.json'), 'utf8'),
    );
    expect(pkg.publisher).toBe('unhandled-exception');
    expect(pkg.name).toBe('parser3-apus-code');
    expect(pkg.activationEvents).toBeUndefined();
    const language = pkg.contributes.languages[0];
    expect(language.id).toBe('parser3');
    expect(language.extensions).toEqual(['.p', '.pt']);
    expect(language.extensions).not.toContain('.html');
    expect(language.configuration).toBe('./language-configuration.json');
    const grammar = pkg.contributes.grammars[0];
    expect(grammar.scopeName).toBe('source.parser3');
    const props = pkg.contributes.configuration.properties;
    expect(props['parser3-apus.server.enabled'].default).toBe(true);
    expect(props['parser3-apus.server.path'].default).toBeNull();
    expect(props['parser3-apus.trace.server'].enum).toEqual(['off', 'messages', 'verbose']);
    expect(props['parser3-apus.indent.commentAware'].default).toBe(true);
    expect(props['parser3-apus.diagnostics.commented-code'].default).toBe('information');
    expect(props['parser3-apus.diagnostics.invalid-partial-option'].default).toBe('warning');
    expect(props['parser3-apus.diagnostics.untainted-html'].default).toBe('warning');
    expect(props['parser3-apus.diagnostics.untainted-json-html']).toBeUndefined();
    expect(props['parser3-apus.diagnostics.method-doc-marker'].default).toBe('warning');
    expect(props['parser3-apus.diagnostics.method-doc-marker-class-prefixes'].type).toBe(
      'array',
    );
    expect(props['parser3-apus.diagnostics.method-doc-marker-class-prefixes'].default).toEqual([
      'pf',
      'aql',
      'apus',
    ]);
    expect(props['parser3-apus.diagnostics.method-doc-args'].default).toBe('warning');
    expect(props['parser3-apus.diagnostics.nolint-directive'].default).toBe('warning');
    expect(Object.keys(props).some((key) => key.includes('sql'))).toBe(false);
    const commands = pkg.contributes.commands.map((c: { command: string }) => c.command);
    expect(commands).toEqual(
      expect.arrayContaining([
        'parser3-apus.restartServer',
        'parser3-apus.validateCatalog',
        'parser3-apus.lintWorkspace',
        'parser3-apus.lintFile',
        'parser3-apus.clearLintDiagnostics',
        'parser3-apus.indentCommentAware',
        'parser3-apus.outdentCommentAware',
      ]),
    );
    const bindings = pkg.contributes.keybindings;
    expect(bindings.some((b: { command: string; key: string }) => b.command === 'parser3-apus.indentCommentAware' && b.key === 'cmd+[BracketRight]')).toBe(true);
    expect(bindings.some((b: { command: string; key: string }) => b.command === 'parser3-apus.outdentCommentAware' && b.key === 'cmd+[BracketLeft]')).toBe(true);
    expect(bindings.some((b: { command: string; key: string }) => b.command === 'parser3-apus.indentCommentAware' && b.key === 'ctrl+[BracketRight]')).toBe(true);
    expect(bindings.some((b: { command: string; key: string }) => b.command === 'parser3-apus.outdentCommentAware' && b.key === 'ctrl+[BracketLeft]')).toBe(true);
    const quickFix = bindings.find(
      (b: { command: string; key: string }) =>
        b.command === 'editor.action.quickFix' && b.key === 'ctrl+[Period]',
    );
    expect(quickFix?.mac).toBe('cmd+[Period]');
    expect(quickFix?.when).toContain('editorTextFocus');
    expect(quickFix?.when).toContain('editorHasCodeActionsProvider');
    expect(quickFix?.when).toContain('!editorReadonly');
    for (const binding of bindings) {
      expect(binding.when).toContain('editorLangId == parser3');
      expect(binding.key).not.toBe('tab');
      expect(binding.key).not.toBe('shift+tab');
      expect(binding.key).not.toBe('cmd+]');
      expect(binding.key).not.toBe('cmd+[');
      expect(binding.key).not.toBe('ctrl+]');
      expect(binding.key).not.toBe('ctrl+[');
    }
  });
});
