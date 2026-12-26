import { afterEach, describe, expect, it } from 'vitest';
import { loadCatalog } from '@parser3-apus/catalog';
import type { DocAnchor } from '@parser3-apus/llm-contract';
import {
  handleDocsContext,
  handleDocsTrigger,
  handleValidateDocs,
  handleValidateDocsEdit,
} from '../packages/server/src';
import {
  applyLspEdit,
  cleanupTmpDirs,
  createWorkspace,
  posOf,
  requestFor,
  tmpDir,
  untitledRequest,
} from './llm-helpers';

afterEach(cleanupTmpDirs);

function anchorText(anchor: DocAnchor, lines: string[]): string {
  return anchor.prefix + lines.join(anchor.lineEnding) + anchor.suffix;
}

describe('LLM docs target and anchors', () => {
  it('builds insertAfterSignature anchors for LF, CRLF and EOF without EOL', () => {
    for (const eol of ['\n', '\r\n'] as const) {
      const text = `@CLASS${eol}Demo${eol}@run[a]${eol}  $result[$a]${eol}`;
      const fixture = createWorkspace({ 'a.p': text });
      const req = requestFor(fixture, 'a.p');
      const context = handleDocsContext(req, posOf(text, '@run', 2), undefined);
      expect(context.ok).toBe(true);
      if (!context.ok) continue;
      const target = context.result.target;
      expect(target.kind).toBe('method');
      if (target.kind !== 'method') continue;
      expect(target.anchor.mode).toBe('insertAfterSignature');
      expect(target.anchor.lineEnding).toBe(eol);
      expect(target.anchor.prefix).toBe('');
      expect(target.anchor.suffix).toBe(eol);
      const newText = anchorText(target.anchor, ['## Docs.', '## a — param.']);
      const updated = applyLspEdit(text, { range: target.anchor.editRange, newText });
      expect(updated).toBe(
        `@CLASS${eol}Demo${eol}@run[a]${eol}## Docs.${eol}## a — param.${eol}  $result[$a]${eol}`,
      );
      const validated = handleValidateDocsEdit(req, target, {
        range: target.anchor.editRange,
        newText,
      });
      expect(validated.ok && validated.result.valid).toBe(true);
    }
    const eofText = '@CLASS\nDemo\n@run[a]';
    const fixture = createWorkspace({ 'a.p': eofText });
    const req = requestFor(fixture, 'a.p');
    const context = handleDocsContext(req, posOf(eofText, '@run', 2), undefined);
    expect(context.ok).toBe(true);
    if (!context.ok || context.result.target.kind !== 'method') throw new Error('no target');
    const anchor = context.result.target.anchor;
    expect(anchor.mode).toBe('insertAfterSignature');
    expect(anchor.prefix).toBe('\n');
    expect(anchor.suffix).toBe('');
    const newText = anchorText(anchor, ['## Docs.', '## a — param.']);
    expect(applyLspEdit(eofText, { range: anchor.editRange, newText })).toBe(
      '@CLASS\nDemo\n@run[a]\n## Docs.\n## a — param.',
    );
  });

  it('places insertAfterSignature before an existing # nolint line and rejects separated docs', () => {
    const text = '@CLASS\nDemo\n@run[a]\n# nolint: method-doc-args\n  $result[$a]\n';
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const context = handleDocsContext(req, posOf(text, '@run', 2), undefined);
    expect(context.ok).toBe(true);
    if (!context.ok || context.result.target.kind !== 'method') throw new Error('no target');
    const anchor = context.result.target.anchor;
    expect(anchor.mode).toBe('insertAfterSignature');
    const newText = anchorText(anchor, ['## Docs.']);
    const updated = applyLspEdit(text, { range: anchor.editRange, newText });
    expect(updated).toBe(
      '@CLASS\nDemo\n@run[a]\n## Docs.\n# nolint: method-doc-args\n  $result[$a]\n',
    );
    const nolintEdit = handleValidateDocsEdit(req, context.result.target, {
      range: anchor.editRange,
      newText,
    });
    expect(nolintEdit.ok && nolintEdit.result.valid).toBe(true);

    const separated = '@CLASS\nDemo\n@run[a]\n## One.\n# nolint: method-doc-args\n## Two.\n  $result[$a]\n';
    const separatedFixture = createWorkspace({ 'b.p': separated });
    const separatedReq = requestFor(separatedFixture, 'b.p');
    const trigger = handleDocsTrigger(separatedReq, posOf(separated, '@run', 2));
    expect(trigger.ok && trigger.result).toEqual({
      available: false,
      reason: 'unsupportedSymbol',
    });
  });

  it('supports legacy docs above, docs after signature and placeholders', () => {
    const text = '@CLASS\nDemo\n## Legacy above.\n## a — param.\n@run[a]\n  $result[$a]\n';
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const context = handleDocsContext(req, posOf(text, '@run', 2), undefined);
    expect(context.ok).toBe(true);
    if (!context.ok || context.result.target.kind !== 'method') throw new Error('no target');
    expect(context.result.target.anchor.mode).toBe('replaceExistingDocs');
    const docsItem = context.result.items.find((item) => item.label === 'target_docs');
    expect(docsItem?.text).toBe('## Legacy above.\n## a — param.');
    const trigger = handleDocsTrigger(req, posOf(text, '@run', 2));
    expect(trigger.ok && trigger.result.available && trigger.result.action).toBe('regenerate');

    const placeholder = '@CLASS\nDemo\n@run[a]\n##\n  $result[$a]\n';
    const placeholderFixture = createWorkspace({ 'p.p': placeholder });
    const placeholderReq = requestFor(placeholderFixture, 'p.p');
    const placeholderContext = handleDocsContext(placeholderReq, posOf(placeholder, '@run', 2), undefined);
    expect(placeholderContext.ok).toBe(true);
    if (!placeholderContext.ok) throw new Error('no target');
    expect(placeholderContext.result.target.kind).toBe('emptyDocPlaceholder');
    expect(placeholderContext.result.target.anchor.mode).toBe('replacePlaceholder');
    const placeholderTrigger = handleDocsTrigger(placeholderReq, posOf(placeholder, '@run', 2));
    expect(placeholderTrigger.ok && placeholderTrigger.result.available && placeholderTrigger.result.action).toBe('generate');
  });

  it('replaces docs at EOF without EOL and handles CRLF byte-exact', () => {
    const eof = '@CLASS\nDemo\n@run[a]\n## Old.';
    const fixture = createWorkspace({ 'a.p': eof });
    const req = requestFor(fixture, 'a.p');
    const context = handleDocsContext(req, posOf(eof, '@run', 2), undefined);
    if (!context.ok || context.result.target.kind !== 'method') throw new Error('no target');
    const anchor = context.result.target.anchor;
    expect(anchor.mode).toBe('replaceExistingDocs');
    expect(anchor.suffix).toBe('');
    const newText = anchorText(anchor, ['## New.', '## a — param.']);
    expect(applyLspEdit(eof, { range: anchor.editRange, newText })).toBe(
      '@CLASS\nDemo\n@run[a]\n## New.\n## a — param.',
    );

    const crlf = '@CLASS\r\nDemo\r\n@run[a]\r\n## Old.\r\n  $result[$a]\r\n';
    const crlfFixture = createWorkspace({ 'c.p': crlf });
    const crlfReq = requestFor(crlfFixture, 'c.p');
    const crlfContext = handleDocsContext(crlfReq, posOf(crlf, '@run', 2), undefined);
    if (!crlfContext.ok || crlfContext.result.target.kind !== 'method') throw new Error('no target');
    const crlfAnchor = crlfContext.result.target.anchor;
    expect(crlfAnchor.lineEnding).toBe('\r\n');
    const crlfNew = anchorText(crlfAnchor, ['## New.', '## a — param.']);
    expect(applyLspEdit(crlf, { range: crlfAnchor.editRange, newText: crlfNew })).toBe(
      '@CLASS\r\nDemo\r\n@run[a]\r\n## New.\r\n## a — param.\r\n  $result[$a]\r\n',
    );
    const editResult = handleValidateDocsEdit(crlfReq, crlfContext.result.target, {
      range: crlfAnchor.editRange,
      newText: crlfNew,
    });
    expect(editResult.ok && editResult.result.valid).toBe(true);
  });

  it('builds class anchors: header docs, blank lines, unsupported cases and .pt', () => {
    for (const blanks of ['', '\n', '\n\n']) {
      const text = `@CLASS\nDemo\n${blanks}@BASE foo\n@OPTIONS\nlocals\n@run[]\n  $result[1]\n`;
      const fixture = createWorkspace({ 'a.p': text });
      const req = requestFor(fixture, 'a.p');
      const context = handleDocsContext(req, posOf(text, 'Demo', 1), undefined);
      expect(context.ok).toBe(true);
      if (!context.ok || context.result.target.kind !== 'class') throw new Error('no class target');
      const anchor = context.result.target.anchor;
      expect(anchor.mode).toBe('insertAfterClassName');
      expect(anchor.prefix).toBe('\n');
      expect(anchor.suffix).toBe('\n\n');
      const newText = anchorText(anchor, ['## Class docs.']);
      expect(applyLspEdit(text, { range: anchor.editRange, newText })).toBe(
        '@CLASS\nDemo\n\n## Class docs.\n\n@BASE foo\n@OPTIONS\nlocals\n@run[]\n  $result[1]\n',
      );
    }
    const headerDocs = '@CLASS\nDemo\n## Existing class docs.\n\n@BASE foo\n';
    const hf = createWorkspace({ 'h.p': headerDocs });
    const hr = requestFor(hf, 'h.p');
    const hc = handleDocsContext(hr, posOf(headerDocs, 'Demo', 1), undefined);
    if (!hc.ok || hc.result.target.kind !== 'class') throw new Error('no class target');
    expect(hc.result.target.anchor.mode).toBe('replaceExistingDocs');
    expect(hc.result.items.find((item) => item.label === 'target_docs')?.text).toBe(
      '## Existing class docs.',
    );

    for (const bad of [
      '@CLASS\nDemo\n@BASE foo\n## After base.\n',
      '@CLASS\nDemo\n## Above.\n@CLASS\n',
      '@CLASS\nDemo\n## One.\n\n## Two.\n',
      '@CLASS\nDemo\n##\n##\n',
    ]) {
      const fixture = createWorkspace({ 'bad.p': bad });
      const req = requestFor(fixture, 'bad.p');
      const trigger = handleDocsTrigger(req, posOf(bad, bad.includes('@BASE') ? 'Demo' : '@CLASS', 0));
      if (bad.includes('@CLASS\n') && bad.indexOf('@CLASS', 1) > 0) {
        const second = posOf(bad, '@CLASS', 0, 1);
        const secondTrigger = handleDocsTrigger(req, second);
        expect(secondTrigger.ok && secondTrigger.result).toEqual({
          available: false,
          reason: 'unsupportedSymbol',
        });
      } else if (bad.includes('@BASE')) {
        const onName = handleDocsTrigger(req, posOf(bad, 'Demo', 1));
        expect(onName.ok && onName.result).toEqual({
          available: false,
          reason: 'unsupportedSymbol',
        });
      } else {
        expect(trigger.ok && trigger.result).toEqual({
          available: false,
          reason: 'unsupportedSymbol',
        });
      }
    }

    const pt = '@CLASS\nDemo\n@run[a]\n  $result[$a]\n<div>^echo[x]</div>\n';
    const ptFixture = createWorkspace({ 'page.pt': pt });
    const ptReq = requestFor(ptFixture, 'page.pt');
    const ptTrigger = handleDocsTrigger(ptReq, posOf(pt, '@run', 2));
    expect(ptTrigger.ok && ptTrigger.result.available).toBe(true);
    const markupTrigger = handleDocsTrigger(ptReq, posOf(pt, '<div>', 1));
    expect(markupTrigger.ok && markupTrigger.result).toEqual({
      available: false,
      reason: 'unsupportedSymbol',
    });
  });

  it('returns trigger ranges and reports implicit main as unsupported', () => {
    const text = '@CLASS\nDemo\n@run[a]\n## Docs.\n## a — param.\n  $result[$a]\n';
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const trigger = handleDocsTrigger(req, posOf(text, '@run', 2));
    expect(trigger.ok).toBe(true);
    if (!trigger.ok || !trigger.result.available) throw new Error('unavailable');
    expect(trigger.result.action).toBe('regenerate');
    expect(trigger.result.targetKind).toBe('method');
    expect(trigger.result.triggerRanges).toHaveLength(2);
    const noTarget = handleDocsTrigger(req, posOf(text, '$result', 2));
    expect(noTarget.ok && noTarget.result).toEqual({ available: false, reason: 'noTarget' });

    const implicit = '  $result[1]\n';
    const implicitFixture = createWorkspace({ 'main.p': implicit });
    const implicitReq = requestFor(implicitFixture, 'main.p');
    const implicitTrigger = handleDocsTrigger(implicitReq, posOf(implicit, '$result', 2));
    expect(implicitTrigger.ok && implicitTrigger.result).toEqual({
      available: false,
      reason: 'unsupportedSymbol',
    });
  });
});

describe('LLM docsContext', () => {
  const text = [
    '@CLASS',
    'Demo',
    '@OPTIONS',
    'locals',
    '@run[aOptions]',
    '## aOptions.used — option.',
    '## aOptions.unused — option.',
    '  $aOptions.used',
    '  $result[1]',
    '',
  ].join('\n');

  it('collects deterministic provenance-tagged items with option model', () => {
    const fixture = createWorkspace({ 'src/a.p': text });
    const req = requestFor(fixture, 'src/a.p');
    const context = handleDocsContext(req, posOf(text, '@run', 2), undefined);
    expect(context.ok).toBe(true);
    if (!context.ok) return;
    const ids = context.result.items.map((item) => item.id);
    expect(ids).toContain('target_signature');
    expect(ids).toContain('target_docs');
    expect(ids).toContain('class_header');
    expect(ids).toContain('option_model');
    expect(ids).toContain('file_path');
    expect(ids).toEqual([...new Set(ids)]);
    expect(context.result.items.find((item) => item.id === 'option_model')?.text).toContain(
      'aOptions: used',
    );
    const filePath = context.result.items.find((item) => item.id === 'file_path')!;
    expect(filePath.text).toBe('src/a.p');
    expect(filePath.category).toBe('file_paths');
    expect(filePath.source).toBe('workspace');
    const signature = context.result.items.find((item) => item.id === 'target_signature')!;
    expect(signature.category).toBe('current_code');
    expect(signature.range?.start.line).toBe(4);
    const total = context.result.items.reduce((sum, item) => sum + item.text.length, 0);
    expect(context.result.totalChars).toBe(total);
  });


  it('keeps range/text exact for CRLF slices and truncated items', () => {
    const crlf = '@CLASS\r\nDemo\r\n@run[a]\r\n## Old.\r\n## a — param.\r\n  $result[$a]\r\n';
    const fixture = createWorkspace({ 'c.p': crlf });
    const req = requestFor(fixture, 'c.p');
    const context = handleDocsContext(req, posOf(crlf, '@run', 2), 120);
    expect(context.ok).toBe(true);
    if (!context.ok) return;
    const { positionToOffset } = require('@parser3-apus/parser') as typeof import('@parser3-apus/parser');
    for (const item of context.result.items) {
      if (!item.range || item.uri !== req.file.uri) continue;
      const start = positionToOffset(crlf, item.range.start);
      const end = positionToOffset(crlf, item.range.end);
      expect(crlf.slice(start, end), item.id).toBe(item.text);
    }
  });

  it('validates assembled docs edits for class anchors, placeholders and CRLF', () => {
    for (const eol of ['\n', '\r\n'] as const) {
      const text = `@CLASS${eol}Demo${eol}${eol}@BASE foo${eol}@run[]${eol}  $result[1]${eol}`;
      const fixture = createWorkspace({ 'cls.p': text });
      const req = requestFor(fixture, 'cls.p');
      const context = handleDocsContext(req, posOf(text, 'Demo', 1), undefined);
      if (!context.ok || context.result.target.kind !== 'class') throw new Error('no class target');
      const anchor = context.result.target.anchor;
      expect(anchor.mode).toBe('insertAfterClassName');
      const newText = anchorText(anchor, ['## Class docs.', '## Second line.']);
      const result = handleValidateDocsEdit(req, context.result.target, {
        range: anchor.editRange,
        newText,
      });
      expect(result.ok && result.result.valid, eol === '\n' ? 'lf' : 'crlf').toBe(true);
    }
    const placeholder = '@CLASS\nDemo\n@run[a]\n##\n  $result[$a]\n';
    const fixture = createWorkspace({ 'ph.p': placeholder });
    const req = requestFor(fixture, 'ph.p');
    const context = handleDocsContext(req, posOf(placeholder, '@run', 2), undefined);
    if (!context.ok) throw new Error('no placeholder target');
    const anchor = context.result.target.anchor;
    const newText = anchor.prefix + '## Docs.\n## a — param.' + anchor.suffix;
    const result = handleValidateDocsEdit(req, context.result.target, {
      range: anchor.editRange,
      newText,
    });
    expect(result.ok && result.result.valid).toBe(true);
  });

  it('enforces maxChars for mandatory items and truncates optional items', () => {
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const invalid = handleDocsContext(req, posOf(text, '@run', 2), 0);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.reason).toBe('invalidParams');
    const low = handleDocsContext(req, posOf(text, '@run', 2), 10);
    expect(low.ok).toBe(false);
    if (!low.ok) expect(low.reason).toBe('limitExceeded');
    const normal = handleDocsContext(req, posOf(text, '@run', 2), 400);
    expect(normal.ok).toBe(true);
    if (normal.ok) {
      expect(normal.result.totalChars).toBeLessThanOrEqual(400);
      const optional = normal.result.items.find((item) => item.id === 'target_body');
      if (optional) expect(optional.text.length).toBeLessThanOrEqual(4000);
    }
  });

  it('works locally for untitled documents and fails closed when option model is unavailable', () => {
    const untitled = '@CLASS\nDemo\n@run[a]\n  $result[$a]\n';
    const req = untitledRequest(untitled);
    const context = handleDocsContext(req, posOf(untitled, '@run', 2), undefined);
    expect(context.ok).toBe(true);
    if (context.ok) {
      expect(context.result.items.find((item) => item.id === 'file_path')?.text).toBe(
        'untitled',
      );
      expect(context.result.items.find((item) => item.id === 'file_path')?.source).toBe(
        'untitled',
      );
    }
    const withOption = '@CLASS\nDemo\n@run[aOptions]\n## aOptions.x — x.\n  $result[1]\n';
    const optionReq = untitledRequest(withOption);
    const optionContext = handleDocsContext(optionReq, posOf(withOption, '@run', 2), undefined);
    expect(optionContext.ok).toBe(false);
    if (!optionContext.ok) expect(optionContext.reason).toBe('optionModelUnavailable');
    const workspaceReq = requestFor(createWorkspace({ 'w.p': untitled }), 'w.p');
    const localWorkspace = handleDocsContext({ ...workspaceReq, local: true }, posOf(untitled, '@run', 2), undefined);
    expect(localWorkspace.ok).toBe(false);
    if (!localWorkspace.ok) expect(localWorkspace.reason).toBe('indexNotReady');
  });

  it('validates docs grammar and returns optionModelUnavailable / noTarget', () => {
    const fixture = createWorkspace({ 'src/a.p': text });
    const req = requestFor(fixture, 'src/a.p');
    const context = handleDocsContext(req, posOf(text, '@run', 2), undefined);
    if (!context.ok) throw new Error('no target');
    const target = context.result.target;
    expect(handleValidateDocs(req, target, '## Summary\n## aOptions.used — ok.')).toEqual({
      contractVersion: 1,
      ok: true,
      uri: req.file.uri,
      version: 1,
      result: { valid: true, errors: [], errorsTruncated: false },
    });
    const unknown = handleValidateDocs(req, target, '## Summary\n## aOptions.missing — no.');
    expect(unknown.ok).toBe(true);
    if (unknown.ok) {
      expect(unknown.result.valid).toBe(false);
      expect(unknown.result.errors.map((item) => item.code)).toContain('doc.unknown_option');
    }
    const invalidTarget = handleValidateDocs(req, { ...target, symbolName: 'missing' }, '## X.');
    expect(invalidTarget.ok).toBe(false);
    if (!invalidTarget.ok) expect(invalidTarget.reason).toBe('noTarget');
    const untitledTargetReq = untitledRequest('@CLASS\nDemo\n@run[aOptions]\n  $result[1]\n');
    const ut = handleDocsContext(untitledTargetReq, posOf('@CLASS\nDemo\n@run[aOptions]\n  $result[1]\n', '@run', 2), undefined);
    expect(ut.ok).toBe(false);
  });
});

describe('catalog provenance for T3', () => {
  it('marks project layer entries with their source file and keeps user layer distinct', () => {
    const root = tmpDir('p3-cat-root-');
    const cfg = tmpDir('p3-cat-cfg-');
    const builtinPath = `${root}/builtin.json`;
    const projectFile = `${root}/.parser3-apus/catalog.json`;
    const userFile = `${cfg}/catalog.json`;
    const layer = (name: string) => ({
      schemaVersion: 1,
      classes: [{ id: 'class.same', name, methods: [] }],
    });
    const fs = require('fs') as typeof import('fs');
    fs.mkdirSync(`${root}/.parser3-apus`, { recursive: true });
    fs.writeFileSync(builtinPath, JSON.stringify(layer('BuiltinName')));
    fs.writeFileSync(userFile, JSON.stringify(layer('UserName')));
    fs.writeFileSync(projectFile, JSON.stringify(layer('ProjectName')));
    const loaded = loadCatalog({ builtinPath, configDir: cfg, projectRoots: [root] });
    expect(loaded.errors).toEqual([]);
    const winner = loaded.snapshot.classById.get('class.same')!;
    expect(winner.name).toBe('ProjectName');
    expect(winner.origin).toBe('project');
    expect(winner.sourceFile).toBe(projectFile);
    const userLoaded = loadCatalog({ builtinPath, configDir: cfg, projectRoots: [] });
    const userWinner = userLoaded.snapshot.classById.get('class.same')!;
    expect(userWinner.origin).toBe('user');
    expect(userWinner.sourceFile).toBe(userFile);
  });
});
