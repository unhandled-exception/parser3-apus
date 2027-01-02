import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred } from './deferred';

const harness = vi.hoisted(() => {
  const state = {
    initializeHandler: undefined as ((params: any) => Promise<any>) | undefined,
    initializedHandler: undefined as (() => void) | undefined,
    shutdownHandler: undefined as (() => void) | undefined,
    requestHandlers: new Map<string, (params: any, token: any) => any>(),
    diagnostics: [] as Array<{ uri: string; diagnostics: unknown[] }>,
    notifications: [] as Array<{ method: string; params: unknown }>,
  };
  const base: Record<string, any> = {
    console: { info() {}, warn() {}, error() {} },
    onInitialize(handler: (params: any) => Promise<any>) {
      state.initializeHandler = handler;
      return { dispose() {} };
    },
    onInitialized(handler: () => void) {
      state.initializedHandler = handler;
      return { dispose() {} };
    },
    onShutdown(handler: () => void) {
      state.shutdownHandler = handler;
      return { dispose() {} };
    },
    onRequest(method: string, handler: (params: any, token: any) => any) {
      state.requestHandlers.set(method, handler);
      return { dispose() {} };
    },
    sendDiagnostics(message: { uri: string; diagnostics: unknown[] }) {
      state.diagnostics.push(message);
    },
    sendNotification(method: string, params: unknown) {
      state.notifications.push({ method, params });
      return Promise.resolve();
    },
    listen: async () => {},
    languages: {
      semanticTokens: {
        refresh: async () => {},
        on: () => ({ dispose() {} }),
      },
    },
    workspace: {
      onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
      applyEdit: async () => ({ applied: true }),
    },
  };
  const connection = new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      const fallback = () => ({ dispose() {} });
      target[prop as string] = fallback;
      return fallback;
    },
  });
  return { state, connection };
});

vi.mock('vscode-languageserver/node', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vscode-languageserver/node')>();
  return { ...actual, createConnection: () => harness.connection };
});

import * as lintWorkspaceModule from '../packages/server/src/lint-workspace';
import * as diagnosticsModule from '../packages/server/src/diagnostics';
import { DEFAULT_DIAGNOSTIC_RULES } from '../packages/server/src/diagnostics';
import { startServer } from '../packages/server/src/server';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-server-lint-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  harness.state.requestHandlers.clear();
  harness.state.diagnostics.length = 0;
  harness.state.notifications.length = 0;
  harness.state.initializeHandler = undefined;
  harness.state.initializedHandler = undefined;
  harness.state.shutdownHandler = undefined;
  vi.restoreAllMocks();
});

function onlyRule(rule: string): Record<string, string> {
  const rules: Record<string, string> = {};
  for (const id of Object.keys(DEFAULT_DIAGNOSTIC_RULES)) {
    rules[id] = id === rule ? 'warning' : 'off';
  }
  return rules;
}

const EMPTY_SUMMARY = {
  checkedFiles: 0,
  problemFiles: 0,
  problems: 0,
  errors: 0,
  warnings: 0,
  informations: 0,
};

describe('server lintWorkspace single-flight', () => {
  it('isolates a concurrent request with spies and releases the guard', async () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'a.p'), '@CLASS\nA\n@run[]\n  $lA[1]\n');
    fs.writeFileSync(path.join(dir, 'b.p'), '@CLASS\nB\n@run[]\n  $lB[1]\n');
    const previousConfigDir = process.env.PARSER3_APUS_CONFIG_DIR;
    process.env.PARSER3_APUS_CONFIG_DIR = path.join(tmpDir(), 'empty-config');
    const realLint = lintWorkspaceModule.lintWorkspace;
    const lintSpy = vi.spyOn(lintWorkspaceModule, 'lintWorkspace');
    const collectSpy = vi.spyOn(diagnosticsModule, 'collectDiagnostics');
    const sendNotificationSpy = vi.spyOn(harness.connection, 'sendNotification');
    const sendDiagnosticsSpy = vi.spyOn(harness.connection, 'sendDiagnostics');
    try {
      await startServer({ watch: false });
      const lintHandler = harness.state.requestHandlers.get('parser3-apus/lintWorkspace')!;
      const clearHandler = harness.state.requestHandlers.get(
        'parser3-apus/clearLintDiagnostics',
      )!;
      const token = { isCancellationRequested: false };

      const withoutWorkspace = await lintHandler({}, token);
      expect(withoutWorkspace).toEqual({
        cancelled: false,
        folders: [],
        summary: EMPTY_SUMMARY,
      });
      expect(lintSpy).not.toHaveBeenCalled();

      await harness.state.initializeHandler!({
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      harness.state.initializedHandler?.();
      const firstScan = await lintHandler({}, token);
      expect(firstScan.cancelled).toBe(false);
      expect(firstScan.summary.checkedFiles).toBe(2);
      expect(lintSpy).toHaveBeenCalledTimes(1);

      lintSpy.mockClear();
      collectSpy.mockClear();
      sendNotificationSpy.mockClear();
      sendDiagnosticsSpy.mockClear();
      const gate = deferred();
      lintSpy.mockImplementationOnce(async (...args) => {
        await gate.promise;
        return realLint(...args);
      });

      const active = lintHandler({}, token);
      await vi.waitFor(() => expect(lintSpy).toHaveBeenCalledTimes(1));
      const concurrent = await lintHandler({}, token);
      expect(concurrent).toEqual({
        cancelled: true,
        folders: [],
        summary: EMPTY_SUMMARY,
      });
      expect(lintSpy).toHaveBeenCalledTimes(1);
      expect(collectSpy).not.toHaveBeenCalled();
      expect(sendNotificationSpy).not.toHaveBeenCalled();
      expect(sendDiagnosticsSpy).not.toHaveBeenCalled();
      let clearedSettled = false;
      const clearedPromise = Promise.resolve(clearHandler({})).then((result) => {
        clearedSettled = true;
        return result;
      });
      await Promise.resolve();
      expect(clearedSettled).toBe(false);

      gate.resolve();
      const activeResult = await active;
      expect(activeResult.cancelled).toBe(false);
      expect(activeResult.summary.checkedFiles).toBe(2);
      const cleared = await clearedPromise;
      expect(cleared.cleared).toBeGreaterThan(0);
      expect(lintSpy).toHaveBeenCalledTimes(1);
      expect(collectSpy).toHaveBeenCalledTimes(2);
      expect(sendNotificationSpy).toHaveBeenCalled();
      expect(sendDiagnosticsSpy).toHaveBeenCalledTimes(4);

      lintSpy.mockClear();
      const repeated = await lintHandler({}, token);
      expect(repeated.cancelled).toBe(false);
      expect(repeated.summary.checkedFiles).toBe(2);
      expect(lintSpy).toHaveBeenCalledTimes(1);
    } finally {
      harness.state.shutdownHandler?.();
      if (previousConfigDir === undefined) delete process.env.PARSER3_APUS_CONFIG_DIR;
      else process.env.PARSER3_APUS_CONFIG_DIR = previousConfigDir;
    }
  });
});
