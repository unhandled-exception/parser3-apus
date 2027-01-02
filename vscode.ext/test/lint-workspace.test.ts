import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateCatalog } from '@parser3-apus/catalog';
import {
  cancelledWorkspaceLintResult,
  DEFAULT_DIAGNOSTIC_RULES,
  lintWorkspace,
  WorkspaceLintProgress,
  WorkspaceLintResult,
  WorkspaceLintSingleFlight,
  WorkspaceManager,
} from '../packages/server/src';
import * as diagnosticsModule from '../packages/server/src/diagnostics';
import { deferred } from './deferred';

const tmpDirs: string[] = [];

const ALL_DIAGNOSTIC_RULES = Object.keys(DEFAULT_DIAGNOSTIC_RULES);

function onlyRule(rule: string): Record<string, string> {
  const rules: Record<string, string> = {};
  for (const id of ALL_DIAGNOSTIC_RULES) rules[id] = id === rule ? 'warning' : 'off';
  return rules;
}

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-workspace-lint-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function setupWorkspace(files: Record<string, string>): Promise<WorkspaceManager> {
  const parent = tmpDir();
  const dir = path.join(parent, 'project');
  const cfg = path.join(parent, 'cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(cfg, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return WorkspaceManager.create([dir], loaded.snapshot);
}

const badText = (name: string): string =>
  `@CLASS\n${name}\n@run[]\n  $l${name}[1]\n`;
const cleanText = (name: string): string => `@CLASS\n${name}\n@run[]\n  $result[ok]\n`;

describe('streaming workspace lint', () => {
  it('checks files in deterministic order, publishes each file immediately and throttles accumulated progress', async () => {
    const workspace = await setupWorkspace({
      'a.p': badText('A'),
      'b.p': cleanText('B'),
      'c.p': cleanText('C'),
      'notes.html': badText('Notes'),
    });
    const events: string[] = [];
    const progress: WorkspaceLintProgress[] = [];
    const ticks = [0, 50, 60, 61];
    let tickIndex = 0;

    const result = await lintWorkspace(
      workspace,
      onlyRule('missing-locals'),
      () => false,
      {
        onFileChecked: (file) => {
          events.push(`file:${file.relativePath}`);
        },
        onProgress: (update) => {
          events.push(`progress:${update.summary.checkedFiles}/${update.totalFiles}`);
          progress.push(update);
        },
        yieldToEventLoop: async () => undefined,
        now: () => ticks[tickIndex++] ?? 61,
        progressIntervalMs: 100,
      },
    );

    expect(result.cancelled).toBe(false);
    expect(result.folders[0].files.map((file) => file.relativePath)).toEqual([
      'a.p',
      'b.p',
      'c.p',
    ]);
    expect(result.folders[0].files[0].diagnostics.some((d) => d.code === 'missing-locals')).toBe(
      true,
    );
    expect(result.folders[0].files[1].diagnostics).toEqual([]);
    expect(result.summary).toMatchObject({
      checkedFiles: 3,
      problemFiles: 1,
      warnings: 1,
      problems: 1,
    });

    expect(events).toEqual([
      'file:a.p',
      'progress:1/3',
      'file:b.p',
      'file:c.p',
    ]);
    expect(progress).toHaveLength(1);
    expect(progress[0].folders).toHaveLength(1);
    expect(progress[0].folders[0].files.map((file) => file.relativePath)).toEqual(['a.p']);
    expect(progress[0].summary).toMatchObject({
      checkedFiles: 1,
      problemFiles: 1,
      problems: 1,
      warnings: 1,
    });
    expect(progress[0].final).toBe(false);
    expect(progress[0].totalFiles).toBe(3);
    expect(result.totalFiles).toBe(3);
  });

  it('sends final partial progress on cancellation and returns the atomic cancelled result', async () => {
    const workspace = await setupWorkspace({
      'a.p': badText('A'),
      'b.p': badText('B'),
      'c.p': badText('C'),
    });
    const events: string[] = [];
    const progress: WorkspaceLintProgress[] = [];
    let cancelled = false;

    const result = await lintWorkspace(
      workspace,
      onlyRule('missing-locals'),
      () => cancelled,
      {
        onFileChecked: (file) => {
          events.push(`file:${file.relativePath}`);
          if (file.relativePath === 'b.p') cancelled = true;
        },
        onProgress: (update) => {
          events.push(`progress:${update.summary.checkedFiles}/${update.totalFiles}`);
          progress.push(update);
        },
        yieldToEventLoop: async () => undefined,
        now: () => 0,
        progressIntervalMs: 100,
      },
    );

    expect(events).toEqual(['file:a.p', 'progress:1/3', 'file:b.p']);
    expect(result).toEqual({
      cancelled: true,
      folders: [],
      summary: {
        checkedFiles: 0,
        problemFiles: 0,
        problems: 0,
        errors: 0,
        warnings: 0,
        informations: 0,
      },
      deferred: [],
      totalFiles: 3,
    });
    expect(progress.at(-1)).toMatchObject({
      totalFiles: 3,
      final: false,
      summary: { checkedFiles: 1, problemFiles: 1, problems: 1 },
    });
    expect(progress.at(-1)?.folders[0].files.map((file) => file.relativePath)).toEqual([
      'a.p',
    ]);
  });

  it('passes strict method-doc-marker class prefixes to workspace lint', async () => {
    const workspace = await setupWorkspace({
      'custom.p': ['@CLASS', 'customDemo', '@m[]', '# Комментарий.', '  $result[ok]'].join('\n'),
      'pf.p': ['@CLASS', 'pfDemo', '@m[]', '# Комментарий.', '  $result[ok]'].join('\n'),
    });
    const result = await lintWorkspace(
      workspace,
      onlyRule('method-doc-marker'),
      () => false,
      { methodDocMarkerClassPrefixes: ['custom'] },
    );
    const diagnosticsByFile = new Map(
      result.folders[0].files.map((file) => [file.relativePath, file.diagnostics] as const),
    );
    expect(diagnosticsByFile.get('custom.p')?.map((item) => item.code)).toEqual([
      'method-doc-marker',
    ]);
    expect(diagnosticsByFile.get('pf.p')).toEqual([]);
  });

  it('treats cancellation requested during the last file as cancelled', async () => {
    const workspace = await setupWorkspace({
      'a.p': badText('A'),
      'b.p': badText('B'),
      'c.p': badText('C'),
    });
    const events: string[] = [];
    const progress: WorkspaceLintProgress[] = [];
    let cancelled = false;
    const result = await lintWorkspace(
      workspace,
      onlyRule('missing-locals'),
      () => cancelled,
      {
        onFileChecked: (file) => {
          events.push(`file:${file.relativePath}`);
          if (file.relativePath === 'c.p') cancelled = true;
        },
        onProgress: (update) => {
          events.push(`progress:${update.summary.checkedFiles}/${update.totalFiles}`);
          progress.push(update);
        },
        yieldToEventLoop: async () => undefined,
        now: () => 0,
        progressIntervalMs: 100,
      },
    );
    expect(result.cancelled).toBe(true);
    expect(events).toEqual([
      'file:a.p',
      'progress:1/3',
      'file:b.p',
      'file:c.p',
    ]);
    expect(progress.at(-1)).toMatchObject({
      totalFiles: 3,
      final: false,
      summary: { checkedFiles: 1, problemFiles: 1, problems: 1 },
    });
  });
  it('defers files before collection, maps roots and results, and reports non-deferred totalFiles', async () => {
    const workspace = await setupWorkspace({
      'a.p': cleanText('A'),
      'b.p': badText('B'),
      'c.p': cleanText('C'),
    });
    const checked: string[] = [];
    const progressed: WorkspaceLintProgress[] = [];
    const deferredSeen: string[] = [];
    const mappedSeen: string[] = [];
    const result = await lintWorkspace(
      workspace,
      onlyRule('missing-locals'),
      () => false,
      {
        deferFile: (meta) => {
          deferredSeen.push(meta.relativePath);
          return meta.relativePath === 'b.p';
        },
        mapFolderRoot: (root) => `/mapped${root}`,
        mapFileResult: (fileResult, meta) => {
          mappedSeen.push(meta.relativePath);
          return {
            ...fileResult,
            relativePath: `mapped:${fileResult.relativePath}`,
          };
        },
        onFileChecked: (file) => checked.push(file.relativePath),
        onProgress: (update) => progressed.push(update),
        yieldToEventLoop: async () => undefined,
        now: () => 0,
        progressIntervalMs: 0,
      },
    );
    expect(deferredSeen.sort()).toEqual(['a.p', 'b.p', 'c.p']);
    expect(mappedSeen).toEqual(['a.p', 'c.p']);
    expect(checked).toEqual(['mapped:a.p', 'mapped:c.p']);
    expect(progressed.every((update) => update.final === false)).toBe(true);
    expect(progressed[0]!.totalFiles).toBe(2);
    expect(result.totalFiles).toBe(3);
    expect(result.folders[0]!.root.startsWith('/mapped')).toBe(true);
    expect(result.folders[0]!.files.map((file) => file.relativePath)).toEqual([
      'mapped:a.p',
      'mapped:c.p',
    ]);
    expect(result.deferred.map((item) => [item.targetIndex, item.meta.relativePath])).toEqual([
      [1, 'b.p'],
    ]);
  });
});

function completedLintResult(checkedFiles = 1): WorkspaceLintResult {
  return {
    cancelled: false,
    folders: [],
    summary: {
      checkedFiles,
      problemFiles: 0,
      problems: 0,
      errors: 0,
      warnings: 0,
      informations: 0,
    },
  };
}

describe('workspace lint single-flight', () => {
  it('does not invoke the active scan function for a concurrent request', async () => {
    const gate = deferred();
    const flight = new WorkspaceLintSingleFlight();
    const run = vi.fn(async () => {
      await gate.promise;
      return completedLintResult(2);
    });
    const first = flight.runIfIdle(run);
    const second = await flight.runIfIdle(run);
    expect(second).toEqual(cancelledWorkspaceLintResult());
    expect(run).toHaveBeenCalledTimes(1);
    gate.resolve();
    await expect(first).resolves.toEqual(completedLintResult(2));
    await expect(flight.runIfIdle(run)).resolves.toEqual(completedLintResult(2));
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not call collectDiagnostics for a concurrent request', async () => {
    const workspace = await setupWorkspace({
      'a.p': badText('A'),
      'b.p': badText('B'),
    });
    const flight = new WorkspaceLintSingleFlight();
    const collectSpy = vi.spyOn(diagnosticsModule, 'collectDiagnostics');
    const gate = deferred();
    const first = flight.runIfIdle(async () => {
      await gate.promise;
      return lintWorkspace(workspace, onlyRule('missing-locals'), () => false, {
        yieldToEventLoop: async () => undefined,
      });
    });
    try {
      const second = await flight.runIfIdle(async () =>
        lintWorkspace(workspace, onlyRule('missing-locals'), () => false),
      );
      expect(second).toEqual(cancelledWorkspaceLintResult());
      expect(collectSpy).not.toHaveBeenCalled();
      gate.resolve();
      await expect(first).resolves.toMatchObject({
        cancelled: false,
        summary: { checkedFiles: 2 },
      });
      expect(collectSpy).toHaveBeenCalledTimes(2);
    } finally {
      gate.resolve();
      collectSpy.mockRestore();
    }
  });

  it('releases the guard after a completed run with an empty summary', async () => {
    const flight = new WorkspaceLintSingleFlight();
    await expect(flight.runIfIdle(async () => completedLintResult(0))).resolves.toEqual(
      completedLintResult(0),
    );
    await expect(flight.runIfIdle(async () => completedLintResult())).resolves.toEqual(
      completedLintResult(),
    );
  });

  it('releases the guard after an error', async () => {
    const flight = new WorkspaceLintSingleFlight();
    await expect(
      flight.runIfIdle(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await expect(flight.runIfIdle(async () => completedLintResult())).resolves.toEqual(
      completedLintResult(),
    );
  });

  it('releases the guard after a cancelled run', async () => {
    const flight = new WorkspaceLintSingleFlight();
    await expect(
      flight.runIfIdle(async () => cancelledWorkspaceLintResult()),
    ).resolves.toEqual(cancelledWorkspaceLintResult());
    await expect(flight.runIfIdle(async () => completedLintResult())).resolves.toEqual(
      completedLintResult(),
    );
  });
});
