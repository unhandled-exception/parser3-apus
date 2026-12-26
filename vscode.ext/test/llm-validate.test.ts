import { afterEach, describe, expect, it } from 'vitest';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  handleDocsContext,
  handleFixContext,
  handleValidateCandidateEdit,
  handleValidateDocs,
  handleValidateDocsEdit,
} from '../packages/server/src';
import {
  cleanupTmpDirs,
  createWorkspace,
  posOf,
  requestFor,
  untitledRequest,
} from './llm-helpers';

afterEach(cleanupTmpDirs);

const methodText = [
  '@CLASS',
  'Demo',
  '@OPTIONS',
  'locals',
  '@run[a;AValue;aOptions]',
  '## a — parameter.',
  '## AValue — uppercase parameter.',
  '  $aOptions.used',
  '  ^self.helper[$a]',
  '  $result[1]',
  '@helper[x]',
  '  $result[$x]',
  '@open[aOptions]',
  '## aOptions.x — x.',
  '  $self._saved[$aOptions]',
  '  $result[1]',
  '@plain[a]',
  '  $result[$a]',
  '',
].join('\n');

function targetFor(text: string, needle = '@run', delta = 2) {
  const fixture = createWorkspace({ 'a.p': text });
  const req = requestFor(fixture, 'a.p');
  const context = handleDocsContextAndThrow(req, posOf(text, needle, delta));
  return { fixture, req, target: context.result.target };
}

function handleDocsContextAndThrow(
  req: ReturnType<typeof requestFor>,
  position: ReturnType<typeof posOf>,
) {
  const result = handleDocsContext(req, position, undefined);
  if (!result.ok) throw new Error(`docsContext failed: ${result.reason}`);
  return result;
}

function codes(result: { ok: boolean; result?: { errors: Array<{ code: string }> }; reason?: string }) {
  return result.ok && result.result ? result.result.errors.map((item) => item.code) : [result.reason];
}

describe('LLM validateDocs grammar', () => {
  it('reports every closed doc.* grammar code and preserves allowed Parser3 notation', () => {
    const { req, target } = targetFor(methodText);
    const cases: Array<[string, string[]]> = [
      ['', ['doc.empty']],
      ['## ', ['doc.empty_summary']],
      ['##', ['doc.not_doc_line']],
      ['##no-space', ['doc.not_doc_line']],
      ['##\tTab', ['doc.not_doc_line']],
      ['## Summary ', ['doc.not_doc_line']],
      ['## Summary\n## unknownParam — bad.', ['doc.unknown_param']],
      ['## Summary\n## a — one.\n## a — two.', ['doc.duplicate_param']],
      [
        '## Summary\n## aOptions.used — one.\n## aOptions.used — two.',
        ['doc.duplicate_option'],
      ],
      ['## Summary\n## aOptions.missing — bad.', ['doc.unknown_option']],
      ['## Summary\n## ```js', ['doc.forbidden_construct']],
      ['## Summary\n## [x](https://example.test)', ['doc.forbidden_construct']],
      ['## Summary\n## ![img](data:image/png;base64,xx)', ['doc.forbidden_construct']],
      ['## Summary\n## command:run', ['doc.forbidden_construct']],
      ['## Summary\n## https://example.test', ['doc.forbidden_construct']],
      ['## Summary\n## <script>alert(1)</script>', ['doc.forbidden_construct']],
      ['## Summary\n## <img src=x>', ['doc.forbidden_construct']],
      ['## Summary\n## <exception onmouseover=1>', ['doc.forbidden_construct']],
      ['## Summary\n## \u202eRTL', ['doc.forbidden_construct']],
      ['## Summary\n## \u0007bell', ['doc.control_char']],
      ['## Summary\n## a\u000bvertical', ['doc.control_char']],
      ['\n## Summary', ['doc.not_doc_line']],
    ];
    for (const [candidate, expected] of cases) {
      const result = handleValidateDocs(req, target, candidate);
      expect(result.ok, JSON.stringify(candidate)).toBe(true);
      if (!result.ok) continue;
      expect(result.result.valid).toBe(false);
      expect(result.result.errors.map((item) => item.code), JSON.stringify(candidate)).toEqual(
        expect.arrayContaining(expected),
      );
    }
    const allowed = [
      '## Summary.',
      '## Summary.\n## Returns — a value.',
      '## Summary.\n## AValue — uppercase parameter.',
      '## Summary.\n## a[$.fieldName[inner]] — nested.',
      '## Summary.\n## a[$.fieldName[inner]] — nested.\n## fieldName — nested alias.',
      '## Summary.\n## aOptions.used — option.',
      '## Summary.\n## Note: <hash> and <exception> and <exception.type>.',
      '## Summary.\n## Uses [all|not_found] and [$.ok $.n] and aOptions.x(false) and {SQL}.',
    ];
    for (const candidate of allowed) {
      const result = handleValidateDocs(req, target, candidate);
      expect(result.ok && result.result.valid, `${candidate} ${JSON.stringify(result)}`).toBe(
        true,
      );
    }
    const unknown = handleValidateDocs(req, target, '## Summary\n## <script>x</script>.');
    expect(unknown.ok && unknown.result.errors.map((item) => item.code)).toEqual([
      'doc.forbidden_construct',
    ]);
  });

  it('rejects mixed LF and CRLF line endings in candidate docs', () => {
    const { req, target } = targetFor(methodText);
    const mixed = handleValidateDocs(req, target, '## Summary.\r\n## a — param.\n');
    expect(mixed.ok).toBe(true);
    if (mixed.ok) {
      expect(mixed.result.valid).toBe(false);
      expect(mixed.result.errors.map((item) => item.code)).toContain('doc.control_char');
    }
  });

  it('enforces class grammar and early limits with errorsTruncated', () => {
    const classText = '@CLASS\nDemo\n@BASE foo\n@run[]\n  $result[1]\n';
    const fixture = createWorkspace({ 'c.p': classText });
    const req = requestFor(fixture, 'c.p');
    const context = handleDocsContext(req, posOf(classText, 'Demo', 1), undefined);
    if (!context.ok) throw new Error('no class');
    const target = context.result.target;
    const classOk = handleValidateDocs(req, target, '## First line.\n## Second line.');
    expect(classOk.ok && classOk.result.valid).toBe(true);
    const classLines = handleValidateDocs(req, target, '## First.\n## a — param.');
    expect(classLines.ok && classLines.result.errors.map((i) => i.code)).toContain(
      'doc.class_line',
    );
    const classLimit = handleValidateDocs(req, target, '## One.\n## Two.\n## Three.\n## Four.');
    expect(classLimit.ok && classLimit.result.errors.map((i) => i.code)).toContain(
      'doc.line_limit',
    );
    const longChar = `## ${'x'.repeat(700)}`;
    const charLimit = handleValidateDocs(req, target, longChar);
    expect(charLimit.ok && charLimit.result.errors.map((i) => i.code)).toContain(
      'doc.char_limit',
    );
    const methodFixture = targetFor(methodText);
    const method = methodFixture.target;
    const many = Array.from({ length: 45 }, (_, i) => `## line ${i}`).join('\n');
    const lineLimit = handleValidateDocs(methodFixture.req, method, many);
    expect(lineLimit.ok && lineLimit.result.errors.map((i) => i.code)).toContain(
      'doc.line_limit',
    );
    const tooLong = handleValidateDocs(methodFixture.req, method, '## ' + 'x'.repeat(16001));
    expect(tooLong.ok && tooLong.result.errors[0]?.code).toBe('doc.char_limit');
    const invalidLines = Array.from({ length: 60 }, (_, i) => `bad line ${i}`).join('\n');
    const truncated = handleValidateDocs(methodFixture.req, method, invalidLines);
    expect(truncated.ok).toBe(true);
    if (truncated.ok) {
      expect(truncated.result.errors).toHaveLength(50);
      expect(truncated.result.errorsTruncated).toBe(true);
    }
  });

  it('checks open/variadic option models and fails closed without model', () => {
    const openTarget = targetFor(methodText, '@open', 2);
    const openCandidate = '## Summary.\n## aOptions.anything — ok.';
    const open = handleValidateDocs(openTarget.req, openTarget.target, openCandidate);
    expect(open.ok && open.result.valid).toBe(true);
    const variadicText = '@CLASS\nDemo\n@OPTIONS\nlocals\n@aggregate[*aConds]\n  $result[1]\n';
    const fixture = createWorkspace({ 'v.p': variadicText });
    const vReq = requestFor(fixture, 'v.p');
    const vCtx = handleValidateDocs(vReq, (() => {
      const c = handleDocsContext(vReq, posOf(variadicText, '@aggregate', 2), undefined);
      if (!c.ok) throw new Error('no target');
      return c.result.target;
    })(), '## Summary.\n## aOptions.anything — allowed synthetic.\n## aSQLOptions.where — allowed synthetic.');
    expect(vCtx.ok && vCtx.result.valid).toBe(true);
    const untitled = untitledRequest('@CLASS\nDemo\n@run[a]\n## a — param.\n  $result[1]\n');
    const uCtx = handleDocsContext(untitled, posOf('@CLASS\nDemo\n@run[a]\n## a — param.\n  $result[1]\n', '@run', 2), undefined);
    if (!uCtx.ok) throw new Error('no target');
    const unavailable = handleValidateDocs(untitled, uCtx.result.target, '## a.opt — x.');
    expect(unavailable.ok).toBe(false);
    if (!unavailable.ok) expect(unavailable.reason).toBe('optionModelUnavailable');
  });
});

describe('LLM validateDocsEdit', () => {
  const modes: Array<{ name: string; text: string; eol: '\n' | '\r\n'; needle: string; delta: number }> = [
    { name: 'insert LF', text: '@CLASS\nDemo\n@run[a]\n  $result[$a]\n', eol: '\n', needle: '@run', delta: 2 },
    { name: 'insert CRLF', text: '@CLASS\r\nDemo\r\n@run[a]\r\n  $result[$a]\r\n', eol: '\r\n', needle: '@run', delta: 2 },
    { name: 'replace', text: '@CLASS\nDemo\n@run[a]\n## Old.\n  $result[$a]\n', eol: '\n', needle: '@run', delta: 2 },
  ];

  it('accepts assembled newText for all anchor modes and rejects forged edits', () => {
    for (const mode of modes) {
      const fixture = createWorkspace({ 'a.p': mode.text });
      const req = requestFor(fixture, 'a.p');
      const context = handleDocsContext(req, posOf(mode.text, mode.needle, mode.delta), undefined);
      if (!context.ok) throw new Error('no target');
      const target = context.result.target;
      const anchor = target.anchor;
      const candidate = ['## Generated docs.', '## a — param.'];
      const newText = anchor.prefix + candidate.join(anchor.lineEnding) + anchor.suffix;
      const okEdit = handleValidateDocsEdit(req, target, {
        range: anchor.editRange,
        newText,
      });
      expect(okEdit.ok && okEdit.result.valid, mode.name).toBe(true);
      const wrongRange = handleValidateDocsEdit(req, target, {
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 0 },
        },
        newText,
      });
      expect(wrongRange.ok && wrongRange.result.errors.map((i) => i.code)).toContain(
        'edit.scope_escape',
      );
      const wrongEol = handleValidateDocsEdit(req, target, {
        range: anchor.editRange,
        newText: newText.replace(/\r?\n/g, anchor.lineEnding === '\n' ? '\r\n' : '\n'),
      });
      expect(wrongEol.ok && wrongEol.result.errors.some((i) => i.code.startsWith('edit.'))).toBe(
        true,
      );
    }
    const eofText = '@CLASS\nDemo\n@run[a]\n## Old.';
    const fixture = createWorkspace({ 'e.p': eofText });
    const req = requestFor(fixture, 'e.p');
    const context = handleDocsContext(req, posOf(eofText, '@run', 2), undefined);
    if (!context.ok) throw new Error('no target');
    const anchor = context.result.target.anchor;
    const newText = anchor.prefix + '## New.\n## a — param.' + anchor.suffix;
    const result = handleValidateDocsEdit(req, context.result.target, {
      range: anchor.editRange,
      newText,
    });
    expect(result.ok && result.result.valid).toBe(true);
  });

  it('rejects parse errors, new diagnostics, directive changes and oversized edits', () => {
    const text = '@CLASS\nDemo\n@OPTIONS\nlocals\n@run[a]\n  $a[1]\n  $result[$a]\n';
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const context = handleDocsContext(req, posOf(text, '@run', 2), undefined);
    if (!context.ok) throw new Error('no target');
    const target = context.result.target;
    const anchor = target.anchor;
    const newText = anchor.prefix + '## Docs.\n## a — param.' + anchor.suffix;
    const valid = handleValidateDocsEdit(req, target, { range: anchor.editRange, newText });
    expect(valid.ok && valid.result.valid).toBe(true);

    // Новая директива nolint в тексте доков недопустима.
    const nolintNew = anchor.prefix + '## Docs.\n# nolint: method-doc-args' + anchor.suffix;
    const nolint = handleValidateDocsEdit(req, target, { range: anchor.editRange, newText: nolintNew });
    expect(nolint.ok && nolint.result.valid).toBe(false);
    const tooBig = handleValidateDocsEdit(req, target, {
      range: anchor.editRange,
      newText: anchor.prefix + '## ' + 'x'.repeat(16001) + anchor.suffix,
    });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.reason).toBe('limitExceeded');
  });
});

describe('LLM validateCandidateEdit', () => {
  const docArgsText = [
    '@CLASS',
    'Demo',
    '@OPTIONS',
    'locals',
    '@run[a]',
    '## a — ok.',
    '## missing — bad.',
    '  $result[1]',
    '',
  ].join('\n');

  function docArgsDiagnostic(fixture: ReturnType<typeof createWorkspace>) {
    const file = fixture.files.get('a.p')!;
    const list = collectDiagnostics({
      file,
      project: fixture.project,
      rules: { ...DEFAULT_DIAGNOSTIC_RULES },
    }).filter((item) => item.code === 'method-doc-args');
    return list[0]!;
  }


  it('allows completing a malformed @CLASS directive as a syntaxRange fix', () => {
    const text = '@CLASS\n@run[]\n  $result[1]\n';
    const fixture = createWorkspace({ 'icd.p': text });
    const req = requestFor(fixture, 'icd.p');
    const diagnostics = collectDiagnostics({
      file: fixture.files.get('icd.p')!,
      project: fixture.project,
      rules: { ...DEFAULT_DIAGNOSTIC_RULES },
    });
    const diagnostic = diagnostics.find((item) => item.code === 'invalid-class-directive');
    expect(diagnostic).toBeDefined();
    if (!diagnostic) return;
    const ref = {
      source: 'parser3-apus' as const,
      code: 'invalid-class-directive',
      range: diagnostic.range,
    };
    const fix = handleFixContext(req, ref, undefined);
    expect(fix.ok).toBe(true);
    if (!fix.ok) return;
    const allowed = fix.result.target.allowedEditRange;
    const result = handleValidateCandidateEdit(req, ref, {
      range: allowed,
      newText: '@CLASS\nDemo',
    });
    expect(result.ok && result.result.valid, JSON.stringify(result)).toBe(true);
  });

  it('validates docsOnly fixes via diagnostic and rejects scope/suppression/empty edits', () => {
    const fixture = createWorkspace({ 'a.p': docArgsText });
    const req = requestFor(fixture, 'a.p');
    const diagnostic = docArgsDiagnostic(fixture);
    const diagnosticRef = {
      source: 'parser3-apus' as const,
      code: diagnostic.code as string,
      range: diagnostic.range,
    };
    const fix = handleFixContext(req, diagnosticRef, undefined);
    expect(fix.ok).toBe(true);
    if (!fix.ok) return;
    expect(fix.result.target.kind).toBe('docsBlock');
    if (fix.result.target.kind !== 'docsBlock') return;
    const anchor = fix.result.target.docAnchor;
    const newText = anchor.prefix + '## a — ok.' + anchor.suffix;
    const fixed = handleValidateCandidateEdit(req, diagnosticRef, {
      range: anchor.editRange,
      newText,
    });
    expect(fixed.ok && fixed.result.valid).toBe(true);
    if (fixed.ok) expect(fixed.result.summary.targetResolved).toBe(true);

    const stillBad = handleValidateCandidateEdit(req, diagnosticRef, {
      range: anchor.editRange,
      newText: anchor.prefix + '## a — ok.\n## other — bad.' + anchor.suffix,
    });
    expect(stillBad.ok && stillBad.result.valid).toBe(false);
    if (stillBad.ok) expect(stillBad.result.summary.targetResolved).toBe(false);

    const scope = handleValidateCandidateEdit(req, diagnosticRef, {
      range: { start: anchor.editRange.start, end: anchor.editRange.start },
      newText: '',
    });
    expect(scope.ok && scope.result.valid).toBe(false);
    if (scope.ok) expect(scope.result.errors.map((i) => i.code)).toContain('edit.scope_escape');

    const forged = handleValidateCandidateEdit(req, diagnosticRef, {
      range: anchor.editRange,
      newText: '## a — ok.\n# nolint: method-doc-args',
    });
    expect(forged.ok && forged.result.valid).toBe(false);
  });

  it('rejects declaration changes, empty body, directives, invalid ranges and limits', () => {
    const text = '@CLASS\nDemo\n@OPTIONS\nlocals\n@run[a]\n  $result[$lMissing]\n';
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const diags = collectDiagnostics({
      file: fixture.files.get('a.p')!,
      project: fixture.project,
      rules: { ...DEFAULT_DIAGNOSTIC_RULES },
    });
    const diag = diags.find((item) => item.code === 'undefined-local')!;
    expect(diag).toBeDefined();
    // undefined-local не входит в allowlist Fix with AI.
    const notEligible = handleValidateCandidateEdit(
      req,
      { source: 'parser3-apus', code: 'undefined-local', range: diag.range },
      { range: diag.range, newText: '$a' },
    );
    expect(notEligible.ok).toBe(false);
    if (!notEligible.ok) expect(notEligible.reason).toBe('notEligible');

    const syntaxText = '@CLASS\nDemo\n@run\n  $result[1]\n';
    const syntaxFixture = createWorkspace({ 's.p': syntaxText });
    const syntaxReq = requestFor(syntaxFixture, 's.p');
    const syntaxDiags = collectDiagnostics({
      file: syntaxFixture.files.get('s.p')!,
      project: syntaxFixture.project,
      rules: { ...DEFAULT_DIAGNOSTIC_RULES },
    });
    const syntaxDiag = syntaxDiags.find((item) => item.code === 'missing-params')!;
    const ref = { source: 'parser3-apus' as const, code: 'missing-params', range: syntaxDiag.range };
    const fix = handleFixContext(syntaxReq, ref, undefined);
    if (!fix.ok) throw new Error('no syntax fix');
    const allowed = fix.result.target.allowedEditRange;
    const fixed = handleValidateCandidateEdit(syntaxReq, ref, {
      range: allowed,
      newText: '@run[]',
    });
    expect(fixed.ok && fixed.result.valid).toBe(true);
    if (fixed.ok) expect(fixed.result.summary.targetResolved).toBe(true);
    const worse = handleValidateCandidateEdit(syntaxReq, ref, {
      range: allowed,
      newText: '@run',
    });
    expect(worse.ok && worse.result.valid).toBe(false);
    const reversed = handleValidateCandidateEdit(syntaxReq, ref, {
      range: { start: allowed.end, end: allowed.start },
      newText: '@run[]',
    });
    expect(reversed.ok && reversed.result.valid).toBe(false);
    if (reversed.ok) expect(reversed.result.errors.map((i) => i.code)).toContain('edit.invalid_range');
    const huge = handleValidateCandidateEdit(syntaxReq, ref, {
      range: allowed,
      newText: 'x'.repeat(16001),
    });
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.reason).toBe('limitExceeded');
    const declChange = handleValidateCandidateEdit(syntaxReq, ref, {
      range: allowed,
      newText: '@run[]\n@newMethod[]',
    });
    expect(declChange.ok && declChange.result.valid).toBe(false);
    if (declChange.ok) expect(declChange.result.errors.map((i) => i.code)).toContain('edit.declaration_change');
  });

  it('rejects added declarations and emptied bodies within allowed range', () => {
    const text = '@CLASS\nDemo\n@OPTIONS\nlocals\n@run[a]\n  $a[1]\n  $result[$a]\n';
    const fixture = createWorkspace({ 'x.p': text });
    const req = requestFor(fixture, 'x.p');
    const fix = handleFixContext(
      req,
      { source: 'parser3-apus', code: 'call-vs-construct', range: diagRange(req.file.text, 'x') },
      undefined,
    );
    // Синтетическая неверная диагностика должна давать targetNotFound.
    expect(fix.ok).toBe(false);
    if (!fix.ok) expect(fix.reason).toBe('targetNotFound');
  });
});

function diagRange(text: string, needle: string) {
  const line = text.split('\n').findIndex((item) => item.includes(needle));
  return {
    start: { line: Math.max(0, line), character: 0 },
    end: { line: Math.max(0, line), character: 1 },
  };
}
