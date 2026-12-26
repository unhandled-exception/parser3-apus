import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { validateCatalog } from '@parser3-apus/catalog';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DocumentManager,
  WorkspaceManager,
  handleDocsContext,
  handleDocsTrigger,
  handleFixContext,
  handleInlineContext,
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

describe('LLM read-only document snapshots', () => {
  it('returns a non-mutating snapshot, stale and not-open results without parse callbacks', () => {
    const onParsed = vi.fn();
    const documents = new DocumentManager(onParsed, 10000);
    documents.open('file:///tmp/a.p', '@CLASS\nDemo\n@run[]\n  $result[1]\n', 1);
    const state = (documents as unknown as { docs: Map<string, any> }).docs.get(
      'file:///tmp/a.p',
    )!;
    const timerBefore = state.timer;
    const snapshot = documents.snapshot('file:///tmp/a.p', 1);
    expect(snapshot.status).toBe('ok');
    if (snapshot.status === 'ok') {
      expect(snapshot.snapshot.text).toContain('@run[]');
      expect(snapshot.snapshot.parsed.symbols.methods[0]?.name).toBe('run');
    }
    expect(onParsed).not.toHaveBeenCalled();
    expect(state.timer).toBe(timerBefore);
    expect(state.parsed).toBeUndefined();
    expect(state.dirty).toBe(true);
    expect(documents.snapshot('file:///tmp/a.p', 2)).toEqual({
      status: 'stale',
      currentVersion: 1,
    });
    expect(documents.snapshot('file:///missing.p', 1)).toEqual({ status: 'notOpen' });
    expect(
      (documents as unknown as { requestParseCache: Map<string, unknown> })
        .requestParseCache.size,
    ).toBe(1);
    for (let version = 2; version <= 40; version++) {
      documents.change('file:///tmp/a.p', [
        { text: `@CLASS\nDemo\n@run[]\n  $result[${version}]\n` },
      ], version);
      documents.snapshot('file:///tmp/a.p', version);
    }
    expect(
      (documents as unknown as { requestParseCache: Map<string, unknown> })
        .requestParseCache.size,
    ).toBeLessThanOrEqual(32);
    documents.close('file:///tmp/a.p');
    expect(
      (documents as unknown as { requestParseCache: Map<string, unknown> })
        .requestParseCache.size,
    ).toBe(0);
    documents.dispose();
  });

  it('keeps project lazy caches out of persistent state in read-only mode', () => {
    const text = '@CLASS\nDemo\n@OPTIONS\nlocals\n@run[a]\n  $result[$a]\n';
    const fixture = createWorkspace({ 'a.p': text });
    const project = fixture.project;
    const visibleBefore = project.visibleFilesCache;
    const result = project.runReadOnly(() => project.getCompletionMethodNames('Demo'));
    expect(result).toContain('run');
    expect(project.knownFieldNamesCache.size).toBe(0);
    expect(project.knownMemberNamesCache.size).toBe(0);
    const req = requestFor(fixture, 'a.p');
    const updateDoc = vi.spyOn(project, 'updateOpenDocument');
    const updateDocAsync = vi.spyOn(project, 'updateOpenDocumentAsync');
    const refreshAsync = vi.spyOn(project, 'refreshMetadataAsync');
    const context = handleDocsContext(req, posOf(text, '@run', 2), undefined);
    expect(context.ok).toBe(true);
    expect(updateDoc).not.toHaveBeenCalled();
    expect(updateDocAsync).not.toHaveBeenCalled();
    expect(refreshAsync).not.toHaveBeenCalled();
    expect(project.overlays.size).toBe(0);
    expect(project.knownFieldNamesCache.size).toBe(0);
    expect(project.knownStorageFieldNamesCache.size).toBe(0);
    expect(project.methodReturnTypesCache.size).toBe(0);
    expect(project.localStaticTypesCache.size).toBe(0);
    expect(project.completionMethodNamesCache.size).toBe(0);
    expect(project.visibleFilesCache).toBe(visibleBefore);
  });
});

describe('LLM contract cancellation', () => {
  it('returns cancelled for every T3 operation when the token is already cancelled', () => {
    const text = '@CLASS\nDemo\n@OPTIONS\nlocals\n@run[a]\n## a — ok.\n  $result[$a]\n';
    const req = requestFor(createWorkspace({ 'a.p': text }), 'a.p');
    const cancelledReq = { ...req, isCancelled: () => true };
    const position = posOf(text, '@run', 2);
    const docsTrigger = handleDocsTrigger(cancelledReq, position);
    expect(!docsTrigger.ok && docsTrigger.reason).toBe('cancelled');
    const docsContext = handleDocsContext(cancelledReq, position, undefined);
    expect(!docsContext.ok && docsContext.reason).toBe('cancelled');
    const inline = handleInlineContext(cancelledReq, { position: posOf(text, '$result', 2) });
    expect(!inline.ok && inline.reason).toBe('cancelled');
    const fix = handleFixContext(
      cancelledReq,
      {
        source: 'parser3-apus',
        code: 'method-doc-args',
        range: { start: { line: 5, character: 3 }, end: { line: 5, character: 4 } },
      },
      undefined,
    );
    expect(!fix.ok && fix.reason).toBe('cancelled');
    const validateDocs = handleValidateDocs(cancelledReq, {}, '## Doc.');
    expect(!validateDocs.ok && validateDocs.reason).toBe('cancelled');
    const validateDocsEdit = handleValidateDocsEdit(cancelledReq, {} as never, {
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      newText: '',
    });
    expect(!validateDocsEdit.ok && validateDocsEdit.reason).toBe('cancelled');
    const validateCandidate = handleValidateCandidateEdit(
      cancelledReq,
      {
        source: 'parser3-apus',
        code: 'method-doc-args',
        range: { start: { line: 5, character: 3 }, end: { line: 5, character: 4 } },
      },
      {
        range: { start: { line: 5, character: 0 }, end: { line: 5, character: 15 } },
        newText: '## a — ok.',
      },
    );
    expect(!validateCandidate.ok && validateCandidate.reason).toBe('cancelled');
    const untitled = untitledRequest('@CLASS\nDemo\n@run[]\n  $result[1]\n');
    const untitledCancelled = handleInlineContext(
      { ...untitled, isCancelled: () => true },
      { position: posOf(untitled.file.text, '$result', 2) },
    );
    expect(!untitledCancelled.ok && untitledCancelled.reason).toBe('cancelled');
  });
});

describe('LLM catalog provenance items', () => {
  it('emits catalogBuiltin with assetHash and catalogProject with source file', () => {
    const root = fs.mkdtempSync('/tmp/p3-llm-cat-');
    const cfg = fs.mkdtempSync('/tmp/p3-llm-cfg-');
    try {
      fs.mkdirSync(path.join(root, '.parser3-apus'), { recursive: true });
      fs.writeFileSync(
        path.join(root, '.parser3-apus', 'catalog.json'),
        JSON.stringify({
          schemaVersion: 1,
          classes: [
            {
              id: 'custom.demo',
              name: 'Custom',
              methods: [{ name: 'ping', callSyntax: 'static', signature: '^Custom:ping' }],
            },
          ],
        }),
      );
      const text = [
        '@CLASS',
        'Demo',
        '@OPTIONS',
        'locals',
        '@run[]',
        '  ^Custom:ping[]',
        '  ^math::md5[test]',
        '  $result[1]',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(root, 'a.p'), text);
        const loaded = validateCatalog({ projectRoots: [root], configDir: cfg });
      const workspace = new WorkspaceManager([root], loaded.snapshot);
      const located = workspace.locate(pathToFileURL(path.join(root, 'a.p')).href);
      const req = {
        file: {
          uri: located.file!.uri,
          version: 1,
          text,
          parsed: located.file!.parse,
          source: 'workspace' as const,
          fsPath: located.file!.path,
          displayPath: 'a.p',
          isTemplate: false,
        },
        project: located.project!,
        catalog: located.project!.getSnapshot(),
        local: false,
      };
      const context = handleDocsContext(req, posOf(text, '@run', 2), undefined);
      expect(context.ok).toBe(true);
      if (!context.ok) return;
      const facts = context.result.items.filter((item) => item.label === 'catalog_fact');
      expect(facts).toHaveLength(2);
      const projectFact = facts.find((item) => item.source === 'catalogProject')!;
      expect(projectFact.uri).toBe(pathToFileURL(path.join(root, '.parser3-apus', 'catalog.json')).href);
      expect(projectFact.assetHash).toBeUndefined();
      const builtinFact = facts.find((item) => item.source === 'catalogBuiltin')!;
      expect(builtinFact.uri).toBe('parser3-apus-catalog://builtin');
      expect(builtinFact.assetHash).toMatch(/^[0-9a-f]{64}$/);
      expect(context.result.items.some((item) => item.source === 'catalogUser')).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(cfg, { recursive: true, force: true });
    }
  });
});
