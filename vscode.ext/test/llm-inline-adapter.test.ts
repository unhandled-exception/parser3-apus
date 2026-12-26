import { afterEach, describe, expect, it, vi } from 'vitest';
import { LLM_CONTRACT_VERSION, LLM_METHODS, type ContextItem, type Status, type Settings } from '@parser3-apus/llm-contract';

const vscodeMock = vi.hoisted(() => {
  const state = {
    activeEditor: undefined as unknown,
    provider: undefined as
      | {
          provideInlineCompletionItems: (
            document: unknown,
            position: { line: number; character: number },
            context: { triggerKind?: number; selectedCompletionInfo?: unknown },
            token: unknown,
          ) => Promise<unknown>;
        }
      | undefined,
    selector: undefined as unknown,
    providerDisposed: false,
    listeners: {
      document: new Set<unknown>(),
      close: new Set<unknown>(),
      selection: new Set<unknown>(),
      activeEditor: new Set<unknown>(),
      window: new Set<unknown>(),
    },
  };
  class Range {
    readonly start: { line: number; character: number };
    readonly end: { line: number; character: number };
    constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number) {
      this.start = { line: startLine, character: startCharacter };
      this.end = { line: endLine, character: endCharacter };
    }
  }
  class InlineCompletionItem {
    constructor(
      readonly insertText: string,
      readonly range: Range,
    ) {}
  }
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
      if (this.cancelled) return;
      this.cancelled = true;
      for (const listener of [...this.listeners]) listener();
    }
    dispose(): void {
      this.listeners.clear();
    }
  }
  return { state, Range, InlineCompletionItem, CancellationTokenSource };
});

vi.mock('vscode', () => {
  const state = vscodeMock.state;
  const disposableOf = (set: Set<unknown>, listener: unknown) => {
    set.add(listener);
    return { dispose: () => set.delete(listener) };
  };
  return {
    EndOfLine: { LF: 1, CRLF: 2 },
    InlineCompletionTriggerKind: { Invoke: 0, Automatic: 1 },
    Range: vscodeMock.Range,
    InlineCompletionItem: vscodeMock.InlineCompletionItem,
    CancellationTokenSource: vscodeMock.CancellationTokenSource,
    window: {
      get activeTextEditor() {
        return state.activeEditor;
      },
      onDidChangeTextEditorSelection: (listener: unknown) =>
        disposableOf(state.listeners.selection, listener),
      onDidChangeActiveTextEditor: (listener: unknown) =>
        disposableOf(state.listeners.activeEditor, listener),
      onDidChangeWindowState: (listener: unknown) =>
        disposableOf(state.listeners.window, listener),
    },
    workspace: {
      onDidChangeTextDocument: (listener: unknown) =>
        disposableOf(state.listeners.document, listener),
      onDidCloseTextDocument: (listener: unknown) =>
        disposableOf(state.listeners.close, listener),
    },
    languages: {
      registerInlineCompletionItemProvider: (
        selector: unknown,
        provider: NonNullable<typeof state.provider>,
      ) => {
        state.selector = selector;
        state.provider = provider;
        return {
          dispose: () => {
            state.providerDisposed = true;
          },
        };
      },
    },
  };
});

import { registerInlineProvider } from '../packages/extension/src/llm/inline/provider/vscodeInlineAdapter';
import { createInlineSnoozeService } from '../packages/extension/src/llm/ui/snooze';

const URI = 'file:///workspace/src/app.p';
const TEXT = '@CLASS\nDemo\n@run[a]\n  $a[]\n';

function makeStatus(): Status {
  return {
    hostKey: 'local',
    hostLocation: { kind: 'local' },
    enabled: true,
    trusted: true,
    provider: 'openaiCompatible',
    model: 'test-model',
    connectionId: 'conn-1',
    connectionLabel: 'Local',
    serviceBase: 'http://127.0.0.1:11434/',
    inlineMode: 'manual',
    effectiveInlineMode: 'manual',
    modelEmpty: false,
    keyRequired: false,
    keyPresent: true,
    configured: true,
    consent: { endpoint: true, inlineAuto: false, localDiscovery: false },
    authBlocked: false,
    cooldownRemainingMs: 0,
    epoch: 1,
    revision: 1,
  };
}

function makeSettings(): Settings {
  return {
    enabled: true,
    connections: [
      {
        connectionId: 'conn-1',
        label: 'Local',
        protocol: 'openaiChatCompletions',
        preset: 'ollama',
        baseUrl: 'http://127.0.0.1:11434/',
        model: 'test-model',
      },
    ],
    activeConnection: 'conn-1',
    provider: 'openaiCompatible',
    baseUrl: 'http://127.0.0.1:11434/',
    model: 'test-model',
    language: 'ru',
    exclude: [],
    inlineMode: 'manual',
  };
}

function makeDocument(uri = URI) {
  const parsed = new URL(uri);
  return {
    uri: { scheme: parsed.protocol.replace(':', ''), toString: () => uri },
    version: 1,
    eol: 1,
    getText: () => TEXT,
  };
}

function makeGateway() {
  let preparedItems: readonly unknown[] = [];
  const stateListeners = new Set<unknown>();
  const reportEvents: unknown[] = [];
  const status = makeStatus();
  const settings = makeSettings();
  const makeItem = (
    id: string,
    label: ContextItem['label'],
    text: string,
    category: ContextItem['category'] = 'current_code',
  ): ContextItem => ({
    id,
    label,
    source: 'workspace',
    uri: URI,
    text,
    category,
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: text.length } },
  });
  const envelope = {
    contractVersion: LLM_CONTRACT_VERSION,
    ok: true as const,
    uri: URI,
    version: 1,
    result: {
      eligible: true as const,
      template: false,
      prefix: makeItem('inline_prefix', 'inline_prefix', '$a['),
      suffix: makeItem('inline_suffix', 'inline_suffix', ']\n'),
      items: [makeItem('inline_scope', 'inline_scope', '@run[a]')],
      totalChars: '$a['.length + ']\n'.length + '@run[a]'.length,
    },
  };
  const client = {
    initializeResult: {
      capabilities: {
        experimental: {
          parser3ApusLlm: { contractVersion: LLM_CONTRACT_VERSION },
        },
      },
    },
    sendRequest: vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method !== LLM_METHODS.inlineContext) throw new Error(`unexpected ${method}`);
      return envelope;
    }),
  };
  const gateway = {
    recheckState: () => status,
    getStatus: () => status,
    readSettings: () => settings,
    onStateChange: (listener: unknown) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    prepareContext: (_feature: string, _current: unknown, items: readonly ContextItem[]) => {
      preparedItems = items.map((item) => ({
        id: item.id,
        label: item.label,
        category: item.category,
      }));
      return { ok: true as const, handle: {} };
    },
    preparedItems: () => preparedItems,
    getFimCapability: () => ({ kind: 'chat' as const, verified: false as const }),
    sendFim: vi.fn(async () => ({ ok: true as const, text: '$b[1]' })),
    sendChat: vi.fn(async () => ({ ok: true as const, text: '$b[1]' })),
    reportEvent: (event: unknown) => {
      reportEvents.push(event);
    },
  };
  return { gateway, client, stateListeners, reportEvents };
}

afterEach(() => {
  vscodeMock.state.activeEditor = undefined;
  vscodeMock.state.provider = undefined;
  vscodeMock.state.selector = undefined;
  vscodeMock.state.providerDisposed = false;
  for (const set of Object.values(vscodeMock.state.listeners)) set.clear();
  vi.restoreAllMocks();
});

describe('llm inline VS Code adapter', () => {
  it('registers the exact selector, maps items minimally and disposes provider/listeners', async () => {
    const { gateway, client, stateListeners } = makeGateway();
    const document = makeDocument();
    vscodeMock.state.activeEditor = {
      document,
      selection: {
        active: { line: 3, character: 8 },
        start: { line: 3, character: 8 },
        end: { line: 3, character: 8 },
      },
    };
    const notifier = {
      reportError: vi.fn(),
      reportSuccess: vi.fn(),
      reset: vi.fn(),
    };
    const registration = registerInlineProvider({
      gateway: gateway as never,
      runtime: {
        notifier,
        snooze: createInlineSnoozeService(),
        showStaticMessage: vi.fn(),
      },
      getActiveClient: () => ({ client: client as never, generation: 1 }),
      onDidChangeClient: () => ({ dispose: () => undefined }),
    });
    expect(vscodeMock.state.selector).toEqual([
      { scheme: 'file', language: 'parser3' },
      { scheme: 'untitled', language: 'parser3' },
    ]);
    const provider = vscodeMock.state.provider!;
    const token = new vscodeMock.CancellationTokenSource().token;
    const result = (await provider.provideInlineCompletionItems(
      document,
      { line: 3, character: 8 },
      { triggerKind: 0 },
      token,
    )) as Array<InstanceType<typeof vscodeMock.InlineCompletionItem>>;
    expect(result).toHaveLength(1);
    expect(result[0]).toBeInstanceOf(vscodeMock.InlineCompletionItem);
    expect(result[0]!.insertText).toBe('$b[1]');
    expect(result[0]!.range).toBeInstanceOf(vscodeMock.Range);
    expect(result[0]!.range.start).toEqual({ line: 3, character: 8 });
    expect(result[0]!.range.end).toEqual({ line: 3, character: 8 });
    expect((result[0] as unknown as Record<string, unknown>).command).toBeUndefined();
    expect((result[0] as unknown as Record<string, unknown>).filterText).toBeUndefined();
    expect((result[0] as unknown as Record<string, unknown>).suppressSuggestions).toBeUndefined();
    expect(client.sendRequest).toHaveBeenCalledWith(
      LLM_METHODS.inlineContext,
      expect.objectContaining({ contractVersion: LLM_CONTRACT_VERSION }),
      expect.anything(),
    );
    expect(notifier.reportSuccess).toHaveBeenCalledWith('inline_manual');

    const selectedToken = new vscodeMock.CancellationTokenSource().token;
    const selected = await provider.provideInlineCompletionItems(
      document,
      { line: 3, character: 8 },
      { triggerKind: 0, selectedCompletionInfo: { text: 'x' } },
      selectedToken,
    );
    expect(selected).toEqual([]);
    expect(client.sendRequest).toHaveBeenCalledTimes(1);

    expect(stateListeners.size).toBe(1);
    expect(vscodeMock.state.listeners.document.size).toBe(1);
    expect(vscodeMock.state.listeners.selection.size).toBe(1);
    registration.dispose();
    expect(vscodeMock.state.providerDisposed).toBe(true);
    expect(stateListeners.size).toBe(0);
    expect(vscodeMock.state.listeners.document.size).toBe(0);
    expect(vscodeMock.state.listeners.close.size).toBe(0);
    expect(vscodeMock.state.listeners.selection.size).toBe(0);
    expect(vscodeMock.state.listeners.activeEditor.size).toBe(0);
    expect(vscodeMock.state.listeners.window.size).toBe(0);
  });
});
