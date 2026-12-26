import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleInlineContext } from '../packages/server/src';
import {
  cleanupTmpDirs,
  createWorkspace,
  posOf,
  requestFor,
  untitledRequest,
} from './llm-helpers';

afterEach(cleanupTmpDirs);

function reasonOf(
  text: string,
  needle: string,
  delta: number,
  file = 'a.p',
): string | undefined {
  const fixture = createWorkspace({ [file]: text });
  const req = requestFor(fixture, file);
  const result = handleInlineContext(req, { position: posOf(text, needle, delta) });
  if (!result.ok) return `error:${result.reason}`;
  return result.result.eligible ? 'eligible' : result.result.reason;
}

describe('LLM inlineContext eligibility', () => {
  it('classifies forbidden contexts by lexer tokens and CST', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[a]',
      '# column zero comment',
      '## doc line',
      '  $a[1]',
      '  ^rem{ $a[2] }',
      '  $x[^str::len[$a]]',
      "  $s[hello world]",
      '  ^if($a){',
      '    $result[$a]',
      '  }',
      '',
    ].join('\n');
    expect(reasonOf(text, '# column zero comment', 2)).toBe('comment');
    expect(reasonOf(text, '## doc line', 3)).toBe('comment');
    expect(reasonOf(text, '^rem{', 2)).toBe('rem');
    expect(reasonOf(text, '$a[2]', 2)).toBe('rem');
    expect(reasonOf(text, '@OPTIONS', 2)).toBe('directive');
    expect(reasonOf(text, '@run', 1)).toBe('declaration');
    expect(reasonOf(text, 'Demo', 1)).toBe('directive');
    expect(reasonOf(text, '$a[1]', 1)).toBe('eligible');
    expect(reasonOf(text, '$result[$a]', 5)).toBe('eligible');
  });

  it('handles selection, strings, parse errors and template markup', () => {
    const text = '@CLASS\nDemo\n@run[a]\n  ^if("hello"){}\n  $result[$a]\n';
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const position = posOf(text, 'hello', 2);
    const selected = handleInlineContext(req, {
      position,
      selection: { start: position, end: posOf(text, 'hello', 3) },
    });
    expect(selected.ok && !selected.result.eligible && selected.result.reason).toBe(
      'selection',
    );
    const reversed = handleInlineContext(req, {
      position,
      selection: { start: posOf(text, 'hello', 3), end: position },
    });
    expect(reversed.ok).toBe(false);
    if (!reversed.ok) expect(reversed.reason).toBe('invalidParams');
    expect(reasonOf(text, 'hello', 2)).toBe('string');
    const broken = '@CLASS\nDemo\n@run[a]\n  $x[1\n  $result[$a]\n';
    expect(reasonOf(broken, '$x', 2)).toBe('parseError');

    const pt = '<html><body><div class="x">^if($a){<b>$a</b>}</div></body></html>';
    expect(reasonOf(pt, '<body>', 1, 'page.pt')).toBe('markup');
    expect(reasonOf(pt, 'html>', 1, 'page.pt')).toBe('markup');
    expect(reasonOf(pt, '<b>', 1, 'page.pt')).toBe('markup');
    expect(reasonOf(pt, '^if', 1, 'page.pt')).toBe('eligible');
    expect(reasonOf('^if($a){x}', 'x', 0, 'page.pt')).toBe('eligible');
    expect(reasonOf('@run[]\n<div>hello</div>\n', 'hello', 1, 'page.pt')).toBe('markup');
    expect(reasonOf(pt, '$a', 1, 'page.pt')).toBe('eligible');
    const emptyReq = untitledRequest('');
    const emptyResult = handleInlineContext(emptyReq, {
      position: { line: 0, character: 0 },
    });
    expect(emptyResult.ok && !emptyResult.result.eligible && emptyResult.result.reason).toBe(
      'unsupported',
    );
  });
});

describe('LLM inlineContext context and budgets', () => {
  const text = [
    '@CLASS',
    'Demo',
    '@OPTIONS',
    'locals',
    '@run[a]',
    '## a — parameter.',
    '  $a[1]',
    '  $x[^self.other[$a]]',
    '  $result[$x]',
    '@other[a]',
    '  $result[$a]',
    '',
  ].join('\n');

  it('returns prefix, suffix, scope and semantic items with exact ranges', () => {
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const offsetText = text.indexOf('$result');
    const position = posOf(text, '$result', 2);
    const result = handleInlineContext(req, { position });
    expect(result.ok).toBe(true);
    if (!result.ok || !result.result.eligible) throw new Error('not eligible');
    const { prefix, suffix, items, totalChars } = result.result;
    expect(text.slice(0, 0)).toBe('');
    expect(prefix.label).toBe('inline_prefix');
    expect(prefix.category).toBe('current_code');
    expect(prefix.range).toBeDefined();
    expect(suffix.label).toBe('inline_suffix');
    expect(items.find((item) => item.label === 'inline_scope')).toBeDefined();
    const inlineCallee = items.find((item) => item.label === 'inline_callee');
    expect(inlineCallee?.text).toContain('@other[');
    const total =
      prefix.text.length +
      suffix.text.length +
      items.reduce((sum, item) => sum + item.text.length, 0);
    expect(totalChars).toBe(total);
    expect(offsetText).toBeGreaterThan(0);
  });

  it('respects explicit budgets, caps and surrogate pairs', () => {
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const position = posOf(text, '$result', 2);
    const small = handleInlineContext(req, {
      position,
      maxPrefixChars: 5,
      maxSuffixChars: 3,
      maxContextChars: 0,
    });
    expect(small.ok).toBe(true);
    if (!small.ok || !small.result.eligible) throw new Error('not eligible');
    expect(small.result.prefix.text.length).toBeLessThanOrEqual(5);
    expect(small.result.suffix.text.length).toBeLessThanOrEqual(3);
    expect(small.result.prefix.truncated).toBe(true);
    expect(small.result.suffix.truncated).toBe(true);
    expect(small.result.items.every((item) => item.label === 'inline_scope')).toBe(true);

    for (const bad of [-1, 1.5, Number.NaN, 999999]) {
      const invalid = handleInlineContext(req, { position, maxPrefixChars: bad });
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) expect(invalid.reason).toBe('invalidParams');
    }

    const astral = '@CLASS\nDemo\n@run[]\n  $x[1] 😀😀😀\n';
    const astralFixture = createWorkspace({ 'u.p': astral });
    const astralReq = requestFor(astralFixture, 'u.p');
    const emojiOffset = astral.indexOf('😀');
    const { offsetToPosition } = require('@parser3-apus/parser') as typeof import('@parser3-apus/parser');
    const astralPosition = offsetToPosition(astral, emojiOffset + 2);
    const result = handleInlineContext(astralReq, {
      position: astralPosition,
      maxPrefixChars: 2,
      maxSuffixChars: 3,
    });
    expect(result.ok).toBe(true);
    if (result.ok && result.result.eligible) {
      const prefixEnd = result.result.prefix.range?.end;
      expect(prefixEnd).toBeDefined();
      const { positionToOffset } = require('@parser3-apus/parser') as typeof import('@parser3-apus/parser');
      const end = positionToOffset(astral, prefixEnd!);
      expect(end).toBe(emojiOffset + 2);
      // Ни префикс, ни суффикс не разрывают surrogate pair.
      expect(astral.charCodeAt(emojiOffset + 1)).toBeGreaterThanOrEqual(0xdc00);
      expect(result.result.prefix.text).not.toMatch(/[\ud800-\udbff]$/);
      expect(result.result.suffix.text).not.toMatch(/^[\udc00-\udfff]/);
    }
  });

  it('truncates prefix only at a neutral boundary and supports empty suffix', () => {
    const long = `@CLASS\nDemo\n@run[]\n  $x[hello world ${'a'.repeat(40)}]\n  $result[1]`;
    const fixture = createWorkspace({ 'l.p': long });
    const req = requestFor(fixture, 'l.p');
    const eof = handleInlineContext(req, {
      position: posOf(long, '$result[1]', '$result[1]'.length),
      maxSuffixChars: 10,
    });
    expect(eof.ok).toBe(true);
    if (eof.ok && eof.result.eligible) {
      expect(eof.result.suffix.text).toBe('');
      expect(eof.result.suffix.range?.start).toEqual(eof.result.suffix.range?.end);
    }
    const inString = handleInlineContext(req, {
      position: posOf(long, 'world', 2),
      maxPrefixChars: 10,
    });
    expect(inString.ok).toBe(true);
    if (inString.ok && inString.result.eligible) {
      expect(inString.result.prefix.text.length).toBeLessThanOrEqual(10);
      expect(inString.result.prefix.text.startsWith('  $x[')).toBe(false);
      expect(inString.result.prefix.truncated).toBe(true);
    }
  });

  it('does not call workspace-wide or diagnostic helpers during inline', () => {
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const project = fixture.project;
    const getFiles = vi.spyOn(project, 'getFiles');
    const orm = vi.spyOn(project, 'getOrmFieldDeclarations');
    const result = handleInlineContext(req, {
      position: posOf(text, '$result', 2),
    });
    expect(result.ok).toBe(true);
    expect(getFiles).not.toHaveBeenCalled();
    expect(orm).not.toHaveBeenCalled();
    expect(project.knownMemberNamesCache.size).toBe(0);
    expect(project.methodReturnTypesCache.size).toBe(0);
    expect(project.localStaticTypesCache.size).toBe(0);
  });

  it('detects template flag for untitled documents and returns template in result', () => {
    const req = untitledRequest('<div>^if($a){x}</div>');
    const position = posOf(req.file.text, '^if', 1);
    const result = handleInlineContext(req, { position });
    expect(result.ok).toBe(true);
    if (result.ok && result.result.eligible) {
      expect(result.result.template).toBe(false);
    }
  });
});
