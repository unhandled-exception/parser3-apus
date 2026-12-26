import { afterEach, describe, expect, it } from 'vitest';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  handleDocsContext,
  handleFixContext,
  handleValidateCandidateEdit,
} from '../packages/server/src';
import {
  cleanupTmpDirs,
  createWorkspace,
  posOf,
  requestFor,
  untitledRequest,
} from './llm-helpers';

afterEach(cleanupTmpDirs);

function diagnosticsFor(fixture: ReturnType<typeof createWorkspace>, relative = 'a.p') {
  const file = fixture.files.get(relative)!;
  return collectDiagnostics({
    file,
    project: fixture.project,
    rules: { ...DEFAULT_DIAGNOSTIC_RULES },
  });
}

function refOf(diagnostic: { code: string; range: any }) {
  return {
    source: 'parser3-apus' as const,
    code: diagnostic.code,
    range: diagnostic.range,
  };
}

describe('LLM fixContext', () => {
  it('targets docsBlock for method-doc-args and exposes items and diagnostics', () => {
    const text = [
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
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const diagnostic = diagnosticsFor(fixture).find((item) => item.code === 'method-doc-args')!;
    expect(diagnostic).toBeDefined();
    const result = handleFixContext(req, refOf(diagnostic), undefined);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.target.kind).toBe('docsBlock');
    if (result.result.target.kind !== 'docsBlock') return;
    expect(result.result.target.editableMode).toBe('docsOnly');
    expect(result.result.target.docAnchor.mode).toBe('replaceExistingDocs');
    const labels = result.result.items.map((item) => item.label);
    expect(labels).toContain('diagnostic');
    expect(labels).toContain('target_signature');
    expect(labels).toContain('target_docs');
    expect(labels).toContain('file_path');
    expect(
      result.result.items.reduce((sum, item) => sum + item.text.length, 0),
    ).toBe(result.result.totalChars);
    const diagnosticItem = result.result.items.find((item) => item.label === 'diagnostic')!;
    expect(diagnosticItem.category).toBe('diagnostics');
    expect(diagnosticItem.text).toContain('method-doc-args');
  });

  it('targets classHeader for invalid-partial-option and minimalRange for call-vs-construct', () => {
    const partialText =
      '@CLASS\nDemo\n@early[]\n  $result[1]\n@OPTIONS\npartial\n';
    const partialFixture = createWorkspace({ 'p.p': partialText });
    const partialReq = requestFor(partialFixture, 'p.p');
    const partialDiagnostic = diagnosticsFor(partialFixture, 'p.p').find(
      (item) => item.code === 'invalid-partial-option',
    )!;
    expect(partialDiagnostic).toBeDefined();
    const partialFix = handleFixContext(partialReq, refOf(partialDiagnostic), undefined);
    expect(partialFix.ok).toBe(true);
    if (partialFix.ok) {
      expect(partialFix.result.target.kind).toBe('class');
      if (partialFix.result.target.kind === 'class') {
        expect(partialFix.result.target.editableMode).toBe('classHeader');
      }
      expect(partialFix.result.items.map((item) => item.label)).toContain('class_header');
    }

    const constructText = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $self.upper[1]',
      '@upper[]',
      '  $result[x]',
      '',
    ].join('\n');
    const constructFixture = createWorkspace({ 'c.p': constructText });
    const constructReq = requestFor(constructFixture, 'c.p');
    const constructDiagnostic = diagnosticsFor(constructFixture, 'c.p').find(
      (item) => item.code === 'call-vs-construct',
    )!;
    expect(constructDiagnostic).toBeDefined();
    const constructFix = handleFixContext(constructReq, refOf(constructDiagnostic), undefined);
    expect(constructFix.ok).toBe(true);
    if (!constructFix.ok) return;
    expect(constructFix.result.target.kind).toBe('method');
    if (constructFix.result.target.kind !== 'method') return;
    expect(constructFix.result.target.editableMode).toBe('minimalRange');
    const allowed = constructFix.result.target.allowedEditRange;
    const edit = handleValidateCandidateEdit(constructReq, refOf(constructDiagnostic), {
      range: allowed,
      newText: '  ^self.upper[1]',
    });
    expect(edit.ok && edit.result.valid, JSON.stringify(edit)).toBe(true);
    const directive = handleValidateCandidateEdit(constructReq, refOf(constructDiagnostic), {
      range: allowed,
      newText: '# nolint: call-vs-construct\n  ^self.upper[1]',
    });
    expect(directive.ok && directive.result.valid).toBe(false);
    if (directive.ok) {
      expect(directive.result.errors.map((item) => item.code)).toContain('edit.directive_change');
    }
    const emptyBody = handleValidateCandidateEdit(constructReq, refOf(constructDiagnostic), {
      range: allowed,
      newText: '',
    });
    expect(emptyBody.ok && emptyBody.result.valid).toBe(false);
    if (emptyBody.ok) {
      expect(emptyBody.result.errors.map((item) => item.code)).toContain('edit.empty_body');
    }
    const newParseError = handleValidateCandidateEdit(constructReq, refOf(constructDiagnostic), {
      range: allowed,
      newText: '  ^self.upper[1',
    });
    expect(newParseError.ok && newParseError.result.valid).toBe(false);
    if (newParseError.ok) {
      expect(newParseError.result.errors.map((item) => item.code)).toContain('edit.new_parse_error');
    }
    const newDiagnostic = handleValidateCandidateEdit(constructReq, refOf(constructDiagnostic), {
      range: allowed,
      newText: '  ^self.upper[$missing]',
    });
    expect(newDiagnostic.ok && newDiagnostic.result.valid).toBe(false);
    if (newDiagnostic.ok) {
      expect(newDiagnostic.result.errors.map((item) => item.code)).toContain('edit.new_diagnostic');
    }
    const scope = handleValidateCandidateEdit(constructReq, refOf(constructDiagnostic), {
      range: {
        start: { line: allowed.end.line + 1, character: 0 },
        end: { line: allowed.end.line + 1, character: 0 },
      },
      newText: ' ',
    });
    expect(scope.ok && scope.result.valid).toBe(false);
    if (scope.ok) expect(scope.result.errors.map((item) => item.code)).toContain('edit.scope_escape');
  });


  it('excludes header docs from invalid-partial-option allowedEditRange', () => {
    const text = '@CLASS\nDemo\n## Class docs.\n@BASE foo\n@OPTIONS\npartial\n@run[]\n  $result[1]\n';
    const fixture = createWorkspace({ 'pc.p': text });
    const req = requestFor(fixture, 'pc.p');
    const diagnostic = diagnosticsFor(fixture, 'pc.p').find(
      (item) => item.code === 'invalid-partial-option',
    )!;
    const fix = handleFixContext(req, refOf(diagnostic), undefined);
    expect(fix.ok).toBe(true);
    if (!fix.ok) return;
    const allowed = fix.result.target.allowedEditRange;
    expect(allowed.start.line).toBeGreaterThan(2);
    expect(allowed.end.line).toBeGreaterThanOrEqual(allowed.start.line);
  });

  it('caps callee signature/docs items at eight entries', () => {
    const methods = Array.from({ length: 10 }, (_, i) => [
      `@m${i}[x]`,
      `## m${i} docs.`,
      '  $result[$x]',
    ].join('\n'));
    const calls = Array.from({ length: 10 }, (_, i) => `  ^self.m${i}[1]`);
    const text = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[]',
      ...calls,
      '  $result[1]',
      ...methods,
      '',
    ].join('\n');
    const fixture = createWorkspace({ 'many.p': text });
    const req = requestFor(fixture, 'many.p');
    const context = handleDocsContext(req, posOf(text, '@run', 2), 16000);
    expect(context.ok).toBe(true);
    if (!context.ok) return;
    const calleeItems = context.result.items.filter(
      (item) => item.label === 'callee_signature' || item.label === 'callee_docs',
    );
    expect(calleeItems.length).toBeLessThanOrEqual(8);
  });

  it('rejects non-allowlisted rules, wrong ranges, bad budgets and local workspace', () => {
    const text = '@CLASS\nDemo\n@OPTIONS\nlocals\n@run[a]\n  $result[$lMissing]\n';
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const undef = diagnosticsFor(fixture).find((item) => item.code === 'undefined-local')!;
    const notEligible = handleFixContext(req, refOf(undef), undefined);
    expect(notEligible.ok).toBe(false);
    if (!notEligible.ok) expect(notEligible.reason).toBe('notEligible');
    const unknown = handleFixContext(
      req,
      { source: 'parser3-apus', code: 'no-such-rule', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
      undefined,
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.reason).toBe('notEligible');
    const wrong = handleFixContext(
      req,
      {
        source: 'parser3-apus',
        code: 'invalid-partial-option',
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
      },
      undefined,
    );
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.reason).toBe('targetNotFound');
    const badRange = handleFixContext(
      req,
      {
        source: 'parser3-apus',
        code: 'invalid-partial-option',
        range: { start: { line: 99, character: 0 }, end: { line: 99, character: 1 } },
      },
      undefined,
    );
    expect(badRange.ok).toBe(false);
    if (!badRange.ok) expect(badRange.reason).toBe('invalidRange');
    const localWorkspace = handleFixContext(
      { ...req, local: true },
      refOf(undef),
      undefined,
    );
    expect(localWorkspace.ok).toBe(false);
    if (!localWorkspace.ok) expect(localWorkspace.reason).toBe('indexNotReady');
    const badBudget = handleFixContext(req, refOf(undef), 0);
    expect(badBudget.ok).toBe(false);
    if (!badBudget.ok) expect(badBudget.reason).toBe('invalidParams');
  });

  it('works locally for untitled method-doc-args and returns untitled file_path', () => {
    const text = '@CLASS\nDemo\n@OPTIONS\nlocals\n@run[a]\n## a — ok.\n## missing — bad.\n  $result[1]\n';
    const req = untitledRequest(text);
    const { parse } = require('@parser3-apus/parser') as typeof import('@parser3-apus/parser');
    const file = {
      path: req.file.uri,
      uri: req.file.uri,
      text,
      parse: parse(text, { file: req.file.uri }),
      external: false,
    };
    const diagnostic = collectDiagnostics({
      file,
      rules: { ...DEFAULT_DIAGNOSTIC_RULES },
    }).find((item) => item.code === 'method-doc-args')!;
    expect(diagnostic).toBeDefined();
    const fix = handleFixContext(req, refOf(diagnostic), undefined);
    expect(fix.ok).toBe(true);
    if (fix.ok) {
      expect(fix.result.items.find((item) => item.id === 'file_path')?.text).toBe('untitled');
      expect(fix.result.items.find((item) => item.id === 'file_path')?.source).toBe('untitled');
    }
  });
});
