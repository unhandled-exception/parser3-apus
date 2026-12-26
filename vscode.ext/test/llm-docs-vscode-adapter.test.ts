import { afterEach, describe, expect, it, vi } from 'vitest';
import { LLM_CONTRACT_VERSION, type Position, type Range } from '@parser3-apus/llm-contract';

const vscodeMock = vi.hoisted(() => {
  const state = {
    activeEditor: undefined as
      | {
          document: { uri: { toString(): string }; version: number; languageId: string };
          selection: unknown;
          selections: unknown[];
        }
      | undefined,
    textDocuments: [] as Array<{ uri: { toString(): string }; version: number; languageId: string }>,
    provider: undefined as
      | {
          provideCodeActions: (
            document: unknown,
            range: unknown,
            context: { only?: { value: string } },
            token: unknown,
          ) => Promise<unknown>;
        }
      | undefined,
    selector: undefined as unknown,
    providerOptions: undefined as unknown,
    providerDisposed: false,
    commandDisposed: false,
    commandHandlers: new Map<string, (...args: unknown[]) => unknown>(),
    documentListeners: new Set<unknown>(),
    editorListeners: new Set<unknown>(),
  };
  class PositionClass {
    constructor(
      readonly line: number,
      readonly character: number,
    ) {}
  }
  class Range {
    readonly start: PositionClass;
    readonly end: PositionClass;
    constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number) {
      this.start = new PositionClass(startLine, startCharacter);
      this.end = new PositionClass(endLine, endCharacter);
    }
  }
  class CodeAction {
    command?: { title: string; command: string; arguments?: unknown[] };
    category?: string;
    isPreferred?: boolean;
    constructor(
      readonly title: string,
      readonly kind: string,
    ) {}
  }
  const CodeActionKind = { Refactor: 'refactor' };
  class CancellationTokenSource {
    private cancelled = false;
    private readonly listeners = new Set<() => void>();
    readonly token = {
      get isCancellationRequested() {
        return this.cancelled;
      },
      onCancellationRequested: (listener: () => void) => {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
      },
    };
    cancel(): void {
      this.cancelled = true;
      for (const listener of [...this.listeners]) listener();
    }
    dispose(): void {
      this.listeners.clear();
    }
  }
  return {
    state,
    PositionClass,
    Range,
    CodeAction,
    CodeActionKind,
    CancellationTokenSource,
  };
});

vi.mock('vscode', () => {
  const state = vscodeMock.state;
  return {
    Range: vscodeMock.Range,
    CodeAction: vscodeMock.CodeAction,
    CodeActionKind: vscodeMock.CodeActionKind,
    CancellationTokenSource: vscodeMock.CancellationTokenSource,
    commands: {
      registerCommand: (commandId: string, handler: (...args: unknown[]) => unknown) => {
        state.commandHandlers.set(commandId, handler);
        return {
          dispose: () => {
            state.commandDisposed = true;
            state.commandHandlers.delete(commandId);
          },
        };
      },
      executeCommand: vi.fn(async () => undefined),
    },
    languages: {
      registerCodeActionsProvider: (
        selector: unknown,
        provider: NonNullable<typeof state.provider>,
        options: unknown,
      ) => {
        state.selector = selector;
        state.provider = provider;
        state.providerOptions = options;
        return {
          dispose: () => {
            state.providerDisposed = true;
          },
        };
      },
    },
    workspace: {
      get textDocuments() {
        return state.textDocuments;
      },
      onDidChangeTextDocument: (listener: unknown) => {
        state.documentListeners.add(listener);
        return { dispose: () => state.documentListeners.delete(listener) };
      },
    },
    window: {
      get activeTextEditor() {
        return state.activeEditor;
      },
      onDidChangeActiveTextEditor: (listener: unknown) => {
        state.editorListeners.add(listener);
        return { dispose: () => state.editorListeners.delete(listener) };
      },
    },
  };
});

import { GENERATE_DOCS_COMMAND } from '../packages/extension/src/llm/docs';
import { registerDocsFeature } from '../packages/extension/src/llm/docs';
import { createVscodeDocsActionHost } from '../packages/extension/src/llm/docs/vscodeDocsActionHost';
import type { DocsProbeResult, LlmFeatureGate } from '../packages/extension/src/llm/docs';
import { docsAdapter } from '../packages/extension/src/llm/docs';

const URI = 'file:///workspace/src/app.p';

function gate(overrides: Partial<LlmFeatureGate> = {}): LlmFeatureGate {
  return {
    ok: true,
    enabled: true,
    trusted: true,
    configOk: true,
    clientGeneration: 1,
    contractVersion: LLM_CONTRACT_VERSION,
    fixWithAiValid: false,
    fixRuleIds: [],
    parserSyntaxCodes: [],
    ...overrides,
  };
}

function makeDocument(uri = URI) {
  const parsed = new URL(uri);
  return {
    uri: { scheme: parsed.protocol.replace(':', ''), toString: () => uri },
    version: 3,
    languageId: 'parser3',
  };
}

function makePipeline() {
  let currentGate = gate();
  let probeHandler: () => DocsProbeResult = () => ({
    ok: true,
    available: true,
    action: 'generate',
    targetKind: 'method',
    triggerRanges: [
      {
        start: { line: 3, character: 0 },
        end: { line: 3, character: 8 },
      },
    ],
  });
  const probeCalls: Array<{ current: unknown; position: unknown; options?: unknown }> = [];
  const runEditCalls: Array<{ adapter: unknown; request: unknown; options?: unknown }> = [];
  return {
    pipeline: {
      getDocsGate: () => currentGate,
      probeDocsTrigger: async (current: unknown, position: unknown, options?: unknown) => {
        probeCalls.push({ current, position, ...(options ? { options } : {}) });
        return probeHandler();
      },
      runEdit: async (adapter: unknown, request: unknown, options?: unknown) => {
        runEditCalls.push({ adapter, request, ...(options ? { options } : {}) });
        return { status: 'preview-opened' as const };
      },
    },
    probeCalls,
    runEditCalls,
    setGate(next: LlmFeatureGate) {
      currentGate = next;
    },
    setProbe(next: () => DocsProbeResult) {
      probeHandler = next;
    },
  };
}

afterEach(() => {
  vscodeMock.state.activeEditor = undefined;
  vscodeMock.state.textDocuments = [];
  vscodeMock.state.provider = undefined;
  vscodeMock.state.selector = undefined;
  vscodeMock.state.providerOptions = undefined;
  vscodeMock.state.providerDisposed = false;
  vscodeMock.state.commandDisposed = false;
  vscodeMock.state.commandHandlers.clear();
  vscodeMock.state.documentListeners.clear();
  vscodeMock.state.editorListeners.clear();
  vi.restoreAllMocks();
});

describe('llm docs VS Code action host', () => {
  it('registers provider/command with exact selector and maps code actions and arguments', async () => {
    const pipeline = makePipeline();
    const staticCalls: unknown[] = [];
    const document = makeDocument();
    vscodeMock.state.textDocuments = [document];
    const selection = new vscodeMock.Range(3, 2, 3, 2);
    vscodeMock.state.activeEditor = {
      document,
      selection,
      selections: [selection],
    };
    const host = createVscodeDocsActionHost({
      pipeline: pipeline.pipeline as never,
      runtime: {
        showStaticMessage: (...args: unknown[]) => staticCalls.push(args),
      } as never,
    });
    const feature = registerDocsFeature({ host });
    expect(vscodeMock.state.selector).toEqual([
      { scheme: 'file', language: 'parser3' },
      { scheme: 'untitled', language: 'parser3' },
    ]);
    expect(vscodeMock.state.providerOptions).toEqual({
      providedCodeActionKinds: ['refactor'],
    });

    const provider = vscodeMock.state.provider!;
    const token = new vscodeMock.CancellationTokenSource().token;
    const context = { triggerKind: 0 };
    const actions = (await provider.provideCodeActions(
      document,
      selection,
      context,
      token,
    )) as Array<InstanceType<typeof vscodeMock.CodeAction>>;
    expect(actions).toHaveLength(1);
    expect(actions[0]).toBeInstanceOf(vscodeMock.CodeAction);
    expect(actions[0]!.title).toBe('Generate Documentation');
    expect(actions[0]!.kind).toBe('refactor');
    expect(actions[0]!.command).toEqual({
      title: 'Generate Documentation',
      command: GENERATE_DOCS_COMMAND,
      arguments: [
        {
          uri: URI,
          position: { line: 3, character: 2 },
          version: 3,
        },
      ],
    });
    expect(actions[0]!.category).toBeUndefined();
    expect(pipeline.probeCalls).toHaveLength(1);
    expect(pipeline.probeCalls[0]!.current).toMatchObject({
      uri: URI,
      version: 3,
      instance: expect.any(Object),
    });
    expect(pipeline.probeCalls[0]!.position).toEqual({ line: 3, character: 2 });

    const onlyQuickFix = (await provider.provideCodeActions(
      document,
      selection,
      { only: { value: 'quickfix' } },
      token,
    )) as unknown[];
    expect(onlyQuickFix).toEqual([]);

    const handler = vscodeMock.state.commandHandlers.get(GENERATE_DOCS_COMMAND)!;
    await handler();
    expect(pipeline.runEditCalls).toHaveLength(1);
    expect(pipeline.runEditCalls[0]).toMatchObject({
      adapter: docsAdapter,
      request: { uri: URI, position: { line: 3, character: 2 } },
      options: { expectedVersion: 3 },
    });
    expect(staticCalls).toEqual([]);

    pipeline.setGate(gate({ ok: false, enabled: false, reason: 'disabled' }));
    await handler();
    expect(staticCalls.at(-1)).toEqual(['warning', 'disabled', ['configure']]);
    pipeline.setGate(gate({ ok: false, trusted: false, reason: 'untrusted' }));
    await handler();
    expect(staticCalls.at(-1)).toEqual(['error', 'untrusted']);

    feature.dispose();
    expect(vscodeMock.state.providerDisposed).toBe(true);
    expect(vscodeMock.state.commandDisposed).toBe(true);
    expect(vscodeMock.state.documentListeners.size).toBe(0);
    expect(vscodeMock.state.editorListeners.size).toBe(0);
  });

  it('maps explicit command args to the specified open document and handles missing target', async () => {
    const pipeline = makePipeline();
    const staticCalls: unknown[] = [];
    const document = makeDocument();
    const other = makeDocument('file:///workspace/src/other.p');
    other.version = 5;
    vscodeMock.state.textDocuments = [document, other];
    const selection = new vscodeMock.Range(3, 2, 3, 2);
    vscodeMock.state.activeEditor = {
      document,
      selection,
      selections: [selection],
    };
    const host = createVscodeDocsActionHost({
      pipeline: pipeline.pipeline as never,
      runtime: {
        showStaticMessage: (...args: unknown[]) => staticCalls.push(args),
      } as never,
    });
    const feature = registerDocsFeature({ host });
    const handler = vscodeMock.state.commandHandlers.get(GENERATE_DOCS_COMMAND)!;
    await handler({
      uri: other.uri.toString(),
      position: { line: 1, character: 0 },
      version: 5,
      extra: true,
    });
    expect(pipeline.runEditCalls.at(-1)).toMatchObject({
      request: { uri: other.uri.toString(), position: { line: 1, character: 0 } },
      options: { expectedVersion: 5 },
    });
    await handler({
      uri: 'file:///missing.p',
      position: { line: 0, character: 0 },
      version: 1,
    });
    expect(staticCalls.at(-1)).toEqual(['error', 'documentNotOpen']);
    vscodeMock.state.activeEditor = undefined;
    await handler();
    expect(staticCalls.at(-1)).toEqual(['info', 'noTarget']);
    feature.dispose();
  });
});
