import { describe, expect, it } from 'vitest';
import {
  INLINE_RAW_MAX_CHARS,
  INLINE_RAW_MAX_LINES,
  MAX_INLINE_CHARS,
  MAX_INLINE_LINES,
} from '@parser3-apus/llm-contract';
import {
  postprocessInline,
  type InlinePostprocessInput,
} from '../packages/extension/src/llm/inline';
import {
  checkInlineBalance,
  inlineMultilineAllowed,
} from '../packages/extension/src/llm/inline/balance';

function pp(overrides: Partial<InlinePostprocessInput>) {
  return postprocessInline({
    raw: '',
    prefix: '',
    suffix: '',
    prefixTruncated: false,
    suffixTruncated: false,
    template: false,
    ...overrides,
  });
}

function balance(
  candidate: string,
  overrides: Partial<Parameters<typeof checkInlineBalance>[0]> = {},
) {
  return checkInlineBalance({
    prefixTail: '',
    suffixHead: '',
    prefixTruncated: false,
    suffixTruncated: false,
    candidate,
    template: false,
    ...overrides,
  });
}

describe('llm inline postprocess: raw limits, newlines and empty', () => {
  it('rejects raw_length limits before normalization and before later limits', () => {
    expect(pp({ raw: 'x'.repeat(INLINE_RAW_MAX_CHARS + 1) })).toEqual({
      ok: false,
      reason: 'raw_limit',
    });
    expect(pp({ raw: Array.from({ length: INLINE_RAW_MAX_LINES + 1 }, () => 'x').join('\n') }))
      .toEqual({ ok: false, reason: 'raw_limit' });
    expect(pp({ raw: Array.from({ length: INLINE_RAW_MAX_LINES + 1 }, () => 'x').join('\r\n') }))
      .toEqual({ ok: false, reason: 'raw_limit' });
  });

  it('normalizes CRLF/CR for raw, prefix and suffix and strips exactly one trailing newline', () => {
    expect(
      pp({
        raw: '$a[1]\r\n$b[2]\r\n',
        prefix: '$a[1]\r\n',
        suffix: '\r\n$c[3]',
      }),
    ).toEqual({ ok: true, text: '$b[2]', lines: 1, multiline: false });
    expect(pp({ raw: '$a[1]\r$b[2]\r' })).toEqual({
      ok: true,
      text: '$a[1]\n$b[2]',
      lines: 2,
      multiline: true,
    });
    expect(pp({ raw: 'abc\n' })).toEqual({ ok: true, text: 'abc', lines: 1, multiline: false });
    expect(pp({ raw: 'abc\n\n' })).toEqual({
      ok: true,
      text: 'abc\n',
      lines: 2,
      multiline: true,
    });
  });

  it('returns empty for whitespace-only text', () => {
    expect(pp({ raw: '' })).toEqual({ ok: false, reason: 'empty' });
    expect(pp({ raw: '   \n' })).toEqual({ ok: false, reason: 'empty' });
    expect(pp({ raw: '\r\n\r\n' })).toEqual({ ok: false, reason: 'empty' });
  });
});

describe('llm inline postprocess: fence', () => {
  it('strips exactly one outer fence with optional language and trailing newline', () => {
    expect(pp({ raw: '```p\n$result[1]\n```\n' })).toEqual({
      ok: true,
      text: '$result[1]',
      lines: 1,
      multiline: false,
    });
    expect(pp({ raw: '```\n$result[1]\n```' })).toEqual({
      ok: true,
      text: '$result[1]',
      lines: 1,
      multiline: false,
    });
    expect(pp({ raw: '```c++_1.2-3\n$result[1]\n```' })).toEqual({
      ok: true,
      text: '$result[1]',
      lines: 1,
      multiline: false,
    });
  });

  it('rejects non-outer, multiple, middle and unclosed fences', () => {
    const cases = [
      '```\n```',
      '```js\n$a[1]\n```\n```js\n$b[2]\n```',
      '$a[1]\n```\n$b[2]',
      '```js\n$a[1]',
      '```js x\n$a[1]\n```',
      '```\n```js\n$a[1]\n```\n```',
      '```js\n$a[1]\n```\n\n',
    ];
    for (const raw of cases) {
      expect(pp({ raw })).toEqual({ ok: false, reason: 'fence' });
    }
  });

  it('runs unconditional empty check after fence removal', () => {
    expect(pp({ raw: '```js\n   \n```' })).toEqual({ ok: false, reason: 'empty' });
    expect(pp({ raw: '```js\n\n```' })).toEqual({ ok: false, reason: 'empty' });
    expect(pp({ raw: '```\n\t\n```' })).toEqual({ ok: false, reason: 'empty' });
  });
});

describe('llm inline postprocess: echo prefix and suffix overlap', () => {
  it('strips full echoed prefix only with safe length, non-empty and boundary', () => {
    expect(
      pp({
        raw: '$a[1]\n$b[2]',
        prefix: '$a[1]\n',
      }),
    ).toEqual({ ok: true, text: '$b[2]', lines: 1, multiline: false });
    expect(
      pp({
        raw: '^if($x){\n$b[2]',
        prefix: '^if($x){',
        suffix: '}',
      }),
    ).toEqual({ ok: true, text: '\n$b[2]', lines: 2, multiline: true });
    expect(pp({ raw: '$a[1]', prefix: '$a[1]' })).toEqual({ ok: false, reason: 'empty' });
    expect(pp({ raw: '$a[1]$b[2]', prefix: '$a[1]' })).toEqual({
      ok: true,
      text: '$a[1]$b[2]',
      lines: 1,
      multiline: false,
    });
    expect(pp({ raw: 'abcd', prefix: 'abc' })).toEqual({
      ok: true,
      text: 'abcd',
      lines: 1,
      multiline: false,
    });
    expect(pp({ raw: '^x', prefix: '^' })).toEqual({
      ok: true,
      text: '^x',
      lines: 1,
      multiline: false,
    });
    expect(pp({ raw: '    ', prefix: '    ' })).toEqual({ ok: false, reason: 'empty' });
    expect(pp({ raw: '$b[2]', prefix: '    ' })).toEqual({
      ok: true,
      text: '$b[2]',
      lines: 1,
      multiline: false,
    });
  });

  it('strips the last complete echoed prefix line with length and boundary guards', () => {
    expect(
      pp({
        raw: '$b[2]\n',
        prefix: '$a[1]\n$b[2]',
      }),
    ).toEqual({ ok: false, reason: 'empty' });
    expect(
      pp({
        raw: '$b[2]\n$c[3]',
        prefix: '  \n$b[2]\n',
      }),
    ).toEqual({ ok: true, text: '\n$c[3]', lines: 2, multiline: true });
    expect(
      pp({
        raw: '$b[23]',
        prefix: '$a[1]\n$b[2]',
      }),
    ).toEqual({ ok: true, text: '$b[23]', lines: 1, multiline: false });
    expect(
      pp({
        raw: '$b$c[2]',
        prefix: '$a[1]\n$b',
      }),
    ).toEqual({ ok: true, text: '$b$c[2]', lines: 1, multiline: false });
  });

  it('strips only the longest full-line suffix overlap with non-closing start', () => {
    expect(
      pp({
        raw: '$b[2]\n$c[3]\n\n',
        suffix: '$c[3]\n$d[4]',
      }),
    ).toEqual({ ok: true, text: '$b[2]\n', lines: 2, multiline: true });
    expect(
      pp({
        raw: '$a[1]\nline1\nline2\n\n',
        suffix: 'line1\nline2\nrest',
      }),
    ).toEqual({ ok: true, text: '$a[1]\n', lines: 2, multiline: true });
    expect(pp({ raw: '$c[3]\n\n', suffix: '$c[3]\nrest' })).toEqual({
      ok: false,
      reason: 'empty',
    });
  });

  it('fails closed on closing-brace overlap, partial line match and short/blank overlap', () => {
    expect(
      pp({
        raw: '$a[1]\n}abc\n\n',
        prefix: '^if($x){',
        suffix: '}abc\nrest',
      }),
    ).toEqual({ ok: false, reason: 'unbalanced' });
    expect(
      pp({
        raw: 'xabcde\n\n',
        suffix: 'abcde\nrest',
      }),
    ).toEqual({ ok: true, text: 'xabcde\n', lines: 2, multiline: true });
    expect(
      pp({
        raw: '$a[1]\nab\n\n',
        suffix: 'ab\nrest',
      }),
    ).toEqual({ ok: true, text: '$a[1]\nab\n', lines: 3, multiline: true });
    expect(
      pp({
        raw: '$a[1]\n  \n\n',
        suffix: '  \nrest',
      }),
    ).toEqual({ ok: true, text: '$a[1]\n  \n', lines: 3, multiline: true });
  });
});

describe('llm inline postprocess: repeats, limits and multiline policy', () => {
  it('rejects whole-context echo and cyclic repetitions without partial trimming', () => {
    expect(pp({ raw: '$a[1]', suffix: '$a[1]' })).toEqual({ ok: false, reason: 'repeat' });
    expect(pp({ raw: '$a[1]', suffix: '$a[1] ' })).toEqual({ ok: false, reason: 'repeat' });
    expect(pp({ raw: '$a[1]', prefix: '$a[1] ' })).toEqual({ ok: false, reason: 'repeat' });
    expect(pp({ raw: 'abcdabcdabcd' })).toEqual({ ok: false, reason: 'repeat' });
    expect(pp({ raw: 'abcdabcd' })).toEqual({
      ok: true,
      text: 'abcdabcd',
      lines: 1,
      multiline: false,
    });
    expect(pp({ raw: 'abcabcabc' })).toEqual({
      ok: true,
      text: 'abcabcabc',
      lines: 1,
      multiline: false,
    });
  });

  it('rejects over-limit text and line counts without truncation', () => {
    const limitLength = pp({ raw: `${'a'.repeat(MAX_INLINE_CHARS)}b` });
    expect(limitLength).toEqual({ ok: false, reason: 'limit' });
    const maxLength = `${'a'.repeat(MAX_INLINE_CHARS - 1)}b`;
    expect(pp({ raw: maxLength })).toEqual({
      ok: true,
      text: maxLength,
      lines: 1,
      multiline: false,
    });
    const tooManyLines = Array.from({ length: MAX_INLINE_LINES + 1 }, (_, index) => `x${index}`).join('\n');
    expect(pp({ raw: tooManyLines })).toEqual({ ok: false, reason: 'limit' });
    const maxLines = Array.from({ length: MAX_INLINE_LINES }, (_, index) => `x${index}`).join('\n');
    expect(pp({ raw: maxLines })).toEqual({
      ok: true,
      text: maxLines,
      lines: MAX_INLINE_LINES,
      multiline: true,
    });
  });

  it('allows multiline after an opening delimiter or on an indentation-only line', () => {
    expect(
      pp({
        raw: '$a[1]\n$b[2]',
        prefix: '^if($x){',
        suffix: '}',
      }),
    ).toEqual({ ok: true, text: '$a[1]\n$b[2]', lines: 2, multiline: true });
    expect(
      pp({
        raw: '$b[2]\n$c[3]',
        prefix: '$a[1]\n  ',
      }),
    ).toEqual({ ok: true, text: '$b[2]\n$c[3]', lines: 2, multiline: true });
    expect(inlineMultilineAllowed('$a[', false)).toBe(true);
    expect(inlineMultilineAllowed('$a[1]\n\t', false)).toBe(true);
    expect(inlineMultilineAllowed('^if($x){', false)).toBe(true);
    expect(inlineMultilineAllowed('$a["{', false)).toBe(false);
    expect(inlineMultilineAllowed('<style>.a{</style>', true)).toBe(false);
    expect(inlineMultilineAllowed('<script>if(x){</script>', true)).toBe(false);
    expect(inlineMultilineAllowed('^if($x){\n# comment', false)).toBe(false);
    expect(inlineMultilineAllowed('^if(# comment', false)).toBe(false);
    expect(inlineMultilineAllowed('^if($x){\n@USE file', false)).toBe(false);
    expect(inlineMultilineAllowed('^if($x){\n# comment\n$a[', false)).toBe(true);
    expect(inlineMultilineAllowed('$a[1]', false)).toBe(false);
  });

  it('rejects multiline by default without first-line fallback', () => {
    expect(
      pp({
        raw: '$b[2]\n$c[3]',
        prefix: '$a[1]',
      }),
    ).toEqual({ ok: false, reason: 'multiline' });
    expect(
      pp({
        raw: 'x\ny',
        prefix: '<style>.a{</style>',
        template: true,
      }),
    ).toEqual({ ok: false, reason: 'multiline' });
    expect(
      pp({
        raw: '$b[2]\n$c[3]',
        prefix: '^if($x){\n# comment',
        suffix: '\n}',
      }),
    ).toEqual({ ok: false, reason: 'multiline' });
    expect(
      pp({
        raw: '$b[2]\n$c[3]',
        prefix: '^if(# comment',
        suffix: '\n)',
      }),
    ).toEqual({ ok: false, reason: 'multiline' });
  });

  it('checks balance after multiline policy', () => {
    expect(pp({ raw: '}' })).toEqual({ ok: false, reason: 'unbalanced' });
    expect(pp({ raw: '}}', prefix: '{', suffix: '' })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(pp({ raw: 'x\ny', prefix: '$a[1]', suffix: '$b[2]' })).toEqual({
      ok: false,
      reason: 'multiline',
    });
  });
});

describe('llm inline balance scanner', () => {
  it('handles column-1 comments, indented literals, strings and expression comments', () => {
    expect(balance('# } {\n$result[1]')).toEqual({ ok: true });
    expect(balance('  # }')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('$a["\n# }"]')).toEqual({ ok: true });
    expect(balance('\n# }')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('^if($a # comment (nested)\n){}')).toEqual({ ok: true });
    expect(balance('^if($a # comment (nested)){}')).toEqual({ ok: true });
    expect(balance('^if(\n# comment )\n){}')).toEqual({ ok: true });
    expect(balance('^if(^#)')).toEqual({ ok: true });
    expect(balance('^if(^#30)')).toEqual({ ok: true });
    expect(balance('^if(^#ZZ)')).toEqual({ ok: true });
    expect(balance('#@BASE path/{/\n$result[1]')).toEqual({ ok: true });
  });

  it('handles Parser3 escapes, strings and absence of ^\' escape', () => {
    expect(balance('^{ ^[ ^( ^) ^] ^} ^" ^$ ^; ^@ ^: ^^')).toEqual({ ok: true });
    expect(balance('$a["a^"b"]')).toEqual({ ok: true });
    expect(balance("'a^#27b'")).toEqual({ ok: true });
    expect(balance('$a[^^]')).toEqual({ ok: true });
    expect(balance("'a^'b'")).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('$a["^foo[\'x\']"]')).toEqual({ ok: true });
    expect(balance('$a["^foo["x"]')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('$a[^#30]')).toEqual({ ok: true });
    expect(balance('^rem{ $a[1] " } " }')).toEqual({ ok: true });
    expect(balance('^rem{ $a[1]')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('^if($x){$result[$x]}')).toEqual({ ok: true });
    expect(balance('$var[1]')).toEqual({ ok: true });
    expect(balance('$var[1')).toEqual({ ok: false, reason: 'unbalanced' });
  });

  it('enforces prefix neutrality, open prefix brackets and candidate self-containment', () => {
    expect(balance('}', { prefixTail: '{' })).toEqual({ ok: true });
    expect(balance('}', { prefixTail: '{', suffixHead: '}' })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('', { prefixTail: '{', suffixHead: '}' })).toEqual({ ok: true });
    expect(balance('', { prefixTail: '{', suffixHead: ']' })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('{', { suffixHead: '}' })).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('}{', { prefixTail: '{', suffixHead: '}' })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('}}', { prefixTail: '{' })).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('"', { prefixTail: '$a["' })).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance(')', { prefixTail: '^if($a # comment' })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('\n', { prefixTail: '# comment' })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('\n', { prefixTail: '@USE file' })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('</div>', { prefixTail: '<div', template: true })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance(']', { prefixTail: '$a[' })).toEqual({ ok: true });
    expect(balance('', { prefixTail: '$a[', suffixHead: ']' })).toEqual({ ok: true });
    expect(balance('$a[1]', { prefixTruncated: true })).toEqual({ ok: true });
    expect(balance('"', { prefixTail: '$a["', prefixTruncated: true })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
  });

  it('validates suffix compatibility and allows truncation only for the truncated suffix', () => {
    expect(balance('$a[1]', { suffixHead: '"abc', suffixTruncated: true })).toEqual({ ok: true });
    expect(balance('$a[1]', { suffixHead: '"abc', suffixTruncated: false })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('$a[1]', { suffixHead: '$a[', suffixTruncated: true })).toEqual({ ok: true });
    expect(balance('$a[1]', { suffixHead: '$a[', suffixTruncated: false })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('$a[1]', { suffixHead: '# comment', suffixTruncated: false })).toEqual({
      ok: true,
    });
    expect(
      balance('$a[1]', { prefixTail: '{', suffixHead: ']', suffixTruncated: true }),
    ).toEqual({ ok: false, reason: 'unbalanced' });
    expect(
      balance('$a[1]', { prefixTail: '^if($x){', suffixHead: '$b[2]', suffixTruncated: true }),
    ).toEqual({ ok: true });
    expect(
      balance('$a[1]', { prefixTail: '^if($x){', suffixHead: '$b[2]', suffixTruncated: false }),
    ).toEqual({ ok: false, reason: 'unbalanced' });
  });

  it('applies template HTML/comment/script/style states only for template=true', () => {
    expect(balance('<!-- { -->', { template: true })).toEqual({ ok: true });
    expect(balance('<!-- { -->', { template: false })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('<style>.a { color: red; </style>', { template: true })).toEqual({ ok: true });
    expect(balance('<style>.a { color: red; </style>', { template: false })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('<script>var a = [; </script>', { template: true })).toEqual({ ok: true });
    expect(balance('<script>var a = [; </script>', { template: false })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('<div data-x=}>text</div>', { template: true })).toEqual({ ok: true });
    expect(balance('<div data-x=}>text</div>', { template: false })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('<div title="it\'s">text</div>', { template: true })).toEqual({ ok: true });
    expect(balance('<div data-x=l\'it>text</div>', { template: true })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('<div class="^foo[]">$name</div>', { template: true })).toEqual({ ok: true });
    expect(balance('<div class="^foo[">$name</div>', { template: true })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('<!-- ^foo[] -->', { template: true })).toEqual({ ok: true });
    expect(balance('<!-- ^foo[ -->', { template: true })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('<script>var x = ^foo[];</script>', { template: true })).toEqual({ ok: true });
    expect(balance('<script>var x = ^foo[;</script>', { template: true })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('^if($x){<b>$x</b>}', { template: true })).toEqual({ ok: true });
  });

  it('scans Parser3 square arguments in template calls with strings and escapes', () => {
    expect(balance('^foo["["]', { template: true })).toEqual({ ok: true });
    expect(balance('^foo["]', { template: true })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('^foo["a^"b[c]"]', { template: true })).toEqual({ ok: true });
    expect(balance("^foo['a^#27b]']", { template: true })).toEqual({ ok: true });
    expect(balance('$a["["]', { template: true })).toEqual({ ok: true });
    expect(balance('$a["]', { template: true })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
  });

  it('keeps quoted HTML attribute values inside a template tag state', () => {
    expect(balance('<div title="a>b<script>">text</div>', { template: true })).toEqual({
      ok: true,
    });
    expect(balance("<div title='}>' class=\"x\">text</div>", { template: true })).toEqual({
      ok: true,
    });
    expect(balance('<div title="a>b">', { template: true })).toEqual({ ok: true });
  });

  it('handles directive forms and multiline directive continuations', () => {
    const forms = ['@CLASS', '@BASE', '@USE', '@OPTIONS'];
    for (const form of forms) {
      const candidate = `${form} value "unterminated { \n@run[a]\n$result[1]`;
      expect(balance(candidate), form).toEqual({ ok: true });
    }
    expect(balance('@USE first\nsecond [ { " \n@run[a]\n$result[1]')).toEqual({ ok: true });
    expect(balance('  @CLASS value {')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('@CLASS\nDemo\n  $x[1\n@run[a]\n$result[1]')).toEqual({ ok: true });
  });

  it('tracks template HTML tag enter/exit states across Parser3 interpolation', () => {
    expect(
      balance('<script>var s = "^foo[]"; if (a) { b(); }</script><p>ok</p>', {
        template: true,
      }),
    ).toEqual({ ok: true });
    expect(
      balance('<style>.a::after { content: "^foo[]"; }</style><div class="x">y</div>', {
        template: true,
      }),
    ).toEqual({ ok: true });
    expect(balance('<!-- ^foo[] }{ --><div>', { template: true })).toEqual({ ok: true });
  });

  it('rejects candidate-opened strings, comments and HTML states left open', () => {
    expect(balance('"abc')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('$a["abc')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('^if($a # comment')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('<!-- open', { template: true })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
    expect(balance('$a[1]', { prefixTruncated: true })).toEqual({ ok: true });
    expect(balance('$a[1]', { prefixTail: '', prefixTruncated: true })).toEqual({ ok: true });
  });

  it('ignores plain template text quotes and brackets only when template=true', () => {
    expect(balance('Hello (world "quote" [x]', { template: true })).toEqual({ ok: true });
    expect(balance('Hello (world "quote" [x]', { template: false })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
  });

  it('scans a synthetic PF2 template fixture with HTML, chains and template calls', () => {
    const fixture =
      '<section class="catalog">^if($lItems){^lItems.foreach[_;lItem]{<article data-id="^lItem.id[]"><h2>^lItem.title[]</h2></article>}}</section>';
    expect(balance(fixture, { template: true })).toEqual({ ok: true });
    expect(balance(fixture.replace('}}</section>', '}</section>'), { template: true })).toEqual({
      ok: false,
      reason: 'unbalanced',
    });
  });

  it('rejects mismatched closing bracket types and candidate-opened suffix dependency', () => {
    expect(balance('(')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('([)]')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance('([{}])')).toEqual({ ok: true });
    expect(balance(']')).toEqual({ ok: false, reason: 'unbalanced' });
    expect(balance(')', { prefixTail: '(' })).toEqual({ ok: true });
    expect(balance(']', { prefixTail: '(' })).toEqual({ ok: false, reason: 'unbalanced' });
  });
});
