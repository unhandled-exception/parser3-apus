import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INLINE_AUTO_DEBOUNCE_MS,
  INLINE_MAX_REQUESTS_PER_MINUTE,
  LLM_CONTRACT_VERSION,
  LLM_METHODS,
  type ContextItem,
  INLINE_REASONS,
  type InlineReason,
  type FimCapability,
  type FimMode,
  type InlineContextParams,
  type Position,
  type Range,
  type ReportEvent,
  type SendResult,
  type Settings,
  type Status,
} from '@parser3-apus/llm-contract';
import {
  InlineCache,
  InlineRateLimiter,
  createInlineController,
  type InlineActiveClient,
  type InlineActiveEditor,
  type InlineCancellationSource,
  type InlineClock,
  type InlineCompletionItemResult,
  type InlineController,
  type InlineControllerOptions,
  type InlineDocument,
  type InlineGateway,
  type InlineHost,
  type InlineNotifier,
  type InlineProviderRequest,
  type InlineRequestLspOptions,
  type InlineTriggerKind,
} from '../packages/extension/src/llm/inline/provider';
import { InlineCancellationSource as CancelSource } from '../packages/extension/src/llm/inline/provider/cancellation';
import { createInlineSnoozeService } from '../packages/extension/src/llm/ui/snooze';
import { sanitizeReportEvent } from '../packages/extension/src/llm/gateway/logging';
import type { DisposableLike, StaticMessageCode } from '../packages/extension/src/llm/ui/types';

const URI = 'file:///workspace/src/app.p';
const UNTITLED_URI = 'untitled:Untitled-1';
const TEXT = '@CLASS\nDemo\n@run[a]\n  $a[]\n';

function pos(line: number, character: number): Position {
  return { line, character };
}

function zeroRange(position: Position): Range {
  return { start: position, end: position };
}

function makeItem(input: {
  id: string;
  label: ContextItem['label'];
  text: string;
  uri?: string;
  category?: ContextItem['category'];
  range?: Range;
  truncated?: boolean;
}): ContextItem {
  return {
    id: input.id,
    label: input.label,
    source: 'workspace',
    uri: input.uri ?? URI,
    ...(input.range ? { range: input.range } : {}),
    text: input.text,
    category: input.category ?? 'current_code',
    ...(input.truncated ? { truncated: true } : {}),
  };
}

function inlineContextItems(uri = URI): {
  prefix: ContextItem;
  suffix: ContextItem;
  items: ContextItem[];
} {
  return {
    prefix: makeItem({
      id: 'inline_prefix',
      label: 'inline_prefix',
      text: '$a[',
      uri,
      range: { start: pos(3, 5), end: pos(3, 8) },
    }),
    suffix: makeItem({
      id: 'inline_suffix',
      label: 'inline_suffix',
      text: ']\n',
      uri,
      range: { start: pos(3, 8), end: pos(3, 10) },
    }),
    items: [
      makeItem({
        id: 'inline_scope',
        label: 'inline_scope',
        text: '@run[a]',
        uri,
      }),
    ],
  };
}

function inlineEnvelope(
  uri: string,
  version: number,
  options: { template?: boolean; eligible?: false; reason?: string } = {},
): unknown {
  if (options.eligible === false) {
    return {
      contractVersion: LLM_CONTRACT_VERSION,
      ok: true,
      uri,
      version,
      result: { eligible: false, reason: options.reason ?? 'comment' },
    };
  }
  const { prefix, suffix, items } = inlineContextItems(uri);
  const totalChars =
    prefix.text.length +
    suffix.text.length +
    items.reduce((sum, item) => sum + item.text.length, 0);
  return {
    contractVersion: LLM_CONTRACT_VERSION,
    ok: true,
    uri,
    version,
    result: {
      eligible: true,
      template: options.template ?? false,
      prefix,
      suffix,
      items,
      totalChars,
    },
  };
}

function inlineEnvelopeWith(
  uri: string,
  version: number,
  options: {
    prefixText?: string;
    suffixText?: string;
    template?: boolean;
    scopeText?: string;
  } = {},
): unknown {
  const prefixText = options.prefixText ?? '$a[';
  const suffixText = options.suffixText ?? ']\n';
  const scopeText = options.scopeText ?? '@run[a]';
  const prefix = makeItem({
    id: 'inline_prefix',
    label: 'inline_prefix',
    text: prefixText,
    uri,
    range: { start: pos(0, 0), end: pos(0, prefixText.length) },
  });
  const suffix = makeItem({
    id: 'inline_suffix',
    label: 'inline_suffix',
    text: suffixText,
    uri,
    range: { start: pos(0, prefixText.length), end: pos(0, prefixText.length + suffixText.length) },
  });
  const scope = makeItem({
    id: 'inline_scope',
    label: 'inline_scope',
    text: scopeText,
    uri,
  });
  const totalChars =
    prefix.text.length + suffix.text.length + scope.text.length;
  return {
    contractVersion: LLM_CONTRACT_VERSION,
    ok: true,
    uri,
    version,
    result: {
      eligible: true,
      template: options.template ?? false,
      prefix,
      suffix,
      items: [scope],
      totalChars,
    },
  };
}

function makeStatus(overrides: Partial<Status> = {}): Status {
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
    ...overrides,
  };
}

function makeSettings(overrides: Partial<Settings> = {}): Settings {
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
    ...overrides,
  };
}

class FakeDocument implements InlineDocument {
  readonly instance = {};
  version: number;
  text: string;

  constructor(
    readonly uri: string,
    text: string,
    version = 1,
    readonly isUntitled = uri.startsWith('untitled:'),
  ) {
    this.text = text;
    this.version = version;
  }

  change(text: string): void {
    this.text = text;
    this.version += 1;
  }
}

class FakeHost implements InlineHost {
  activeEditor: InlineActiveEditor | undefined;
  activeClient: InlineActiveClient | undefined = {
    generation: 1,
    capabilities: { contractVersion: LLM_CONTRACT_VERSION },
  };
  lspCalls: Array<{ method: string; params: Record<string, unknown>; options: InlineRequestLspOptions }> = [];
  lspHandler: (
    method: string,
    params: Record<string, unknown>,
    options: InlineRequestLspOptions,
  ) => Promise<unknown> | unknown = () => new Promise(() => undefined);
  readonly listeners = {
    document: new Set<(uri: string) => void>(),
    close: new Set<(uri: string) => void>(),
    selection: new Set<() => void>(),
    editor: new Set<() => void>(),
    focus: new Set<(focused: boolean) => void>(),
    client: new Set<() => void>(),
  };

  constructor() {
    this.activeEditor = undefined;
  }

  setActiveDocument(
    document: FakeDocument,
    position = pos(3, 8),
    selection: Range = zeroRange(position),
    eol: '\n' | '\r\n' = '\n',
  ): InlineActiveEditor {
    this.activeEditor = {
      document,
      position: { ...position },
      selection: {
        start: { ...selection.start },
        end: { ...selection.end },
      },
      eol,
    };
    return this.activeEditor;
  }

  moveCursor(position: Position, selection: Range = zeroRange(position)): void {
    if (!this.activeEditor) return;
    this.activeEditor = {
      ...this.activeEditor,
      position: { ...position },
      selection: {
        start: { ...selection.start },
        end: { ...selection.end },
      },
    };
  }

  setEol(eol: '\n' | '\r\n'): void {
    if (!this.activeEditor) return;
    this.activeEditor = { ...this.activeEditor, eol };
  }

  setSelectedCompletionInfo(value: unknown): void {
    if (!this.activeEditor) return;
    this.activeEditor = {
      ...this.activeEditor,
      selectedCompletionInfo: value,
    };
  }

  setClient(client: InlineActiveClient | undefined): void {
    this.activeClient = client;
  }

  fireDocumentChange(uri: string): void {
    for (const listener of [...this.listeners.document]) listener(uri);
  }

  fireCloseDocument(uri: string): void {
    for (const listener of [...this.listeners.close]) listener(uri);
  }

  fireSelectionChange(): void {
    for (const listener of [...this.listeners.selection]) listener();
  }

  fireActiveEditorChange(): void {
    for (const listener of [...this.listeners.editor]) listener();
  }

  fireWindowFocus(focused: boolean): void {
    for (const listener of [...this.listeners.focus]) listener(focused);
  }

  fireClientChange(): void {
    for (const listener of [...this.listeners.client]) listener();
  }

  getActiveEditor(): InlineActiveEditor | undefined {
    return this.activeEditor;
  }

  onDidChangeDocument(listener: (uri: string) => void): DisposableLike {
    this.listeners.document.add(listener);
    return { dispose: () => this.listeners.document.delete(listener) };
  }

  onDidCloseDocument(listener: (uri: string) => void): DisposableLike {
    this.listeners.close.add(listener);
    return { dispose: () => this.listeners.close.delete(listener) };
  }

  onDidChangeSelection(listener: () => void): DisposableLike {
    this.listeners.selection.add(listener);
    return { dispose: () => this.listeners.selection.delete(listener) };
  }

  onDidChangeActiveEditor(listener: () => void): DisposableLike {
    this.listeners.editor.add(listener);
    return { dispose: () => this.listeners.editor.delete(listener) };
  }

  onWindowFocus(listener: (focused: boolean) => void): DisposableLike {
    this.listeners.focus.add(listener);
    return { dispose: () => this.listeners.focus.delete(listener) };
  }

  getActiveClient(): InlineActiveClient | undefined {
    return this.activeClient;
  }

  onDidChangeClient(listener: () => void): DisposableLike {
    this.listeners.client.add(listener);
    return { dispose: () => this.listeners.client.delete(listener) };
  }

  requestLsp(
    method: string,
    params: Record<string, unknown>,
    options: InlineRequestLspOptions,
  ): Promise<unknown> {
    this.lspCalls.push({ method, params, options });
    return Promise.resolve(this.lspHandler(method, params, options));
  }
}

class FakeGateway implements InlineGateway {
  status: Status = makeStatus();
  settings: Settings = makeSettings();
  stateListeners = new Set<(change: { epoch: number; cause: string; revision: number }) => void>();
  prepareCalls: Array<{ feature: string; current: { uri: string; version: number }; items: readonly ContextItem[] }> = [];
  prepareResult: { ok: true; handle: object } | { ok: false; code: string; kind?: string; subkind?: string; status?: number } | undefined;
  preparedItemsOverride: unknown;
  fimCapability: FimCapability = { kind: 'chat', verified: false };
  fimCapabilityCalls: Array<{ provider: string; model: string; mode?: FimMode }> = [];
  sendChatCalls: Array<{ handle: unknown; parts: unknown; signal?: AbortSignal }> = [];
  sendFimCalls: Array<{ handle: unknown; parts: unknown; mode: FimMode; signal?: AbortSignal }> = [];
  sendQueue: Array<SendResult | Promise<SendResult> | (() => Promise<SendResult>)> = [];
  sendChatImpl: ((handle: unknown, parts: unknown, options?: { signal?: AbortSignal }) => Promise<SendResult>) | undefined;
  sendFimImpl: ((handle: unknown, parts: unknown, mode: FimMode, options?: { signal?: AbortSignal }) => Promise<SendResult>) | undefined;
  reportEvents: ReportEvent[] = [];
  recheckCalls = 0;
  recheckImpl: (() => Status) | undefined;
  readSettingsCalls = 0;
  readSettingsImpl: (() => Settings) | undefined;

  recheckState(): Status {
    this.recheckCalls += 1;
    if (this.recheckImpl) return this.recheckImpl();
    return this.status;
  }

  getStatus(): Status {
    return this.status;
  }

  readSettings(): Settings {
    this.readSettingsCalls += 1;
    if (this.readSettingsImpl) return this.readSettingsImpl();
    return this.settings;
  }

  onStateChange(listener: (change: { epoch: number; cause: string; revision: number }) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  emitStateChange(change?: Partial<{ epoch: number; cause: string; revision: number }>): void {
    const next = {
      epoch: change?.epoch ?? this.status.epoch,
      cause: change?.cause ?? 'settingsChanged',
      revision: change?.revision ?? this.status.revision + 1,
    };
    this.status = { ...this.status, epoch: next.epoch, revision: next.revision };
    for (const listener of [...this.stateListeners]) listener(next);
  }

  prepareContext(
    feature: string,
    current: { uri: string; version: number },
    items: readonly ContextItem[],
  ): { ok: true; handle: object } | { ok: false; code: string; kind?: string; subkind?: string; status?: number } {
    this.prepareCalls.push({ feature, current, items });
    if (this.prepareResult) return this.prepareResult;
    return { ok: true, handle: { id: 'handle-1' } };
  }

  preparedItems(_handle: unknown): readonly unknown[] {
    if (this.preparedItemsOverride !== undefined) {
      return this.preparedItemsOverride as readonly unknown[];
    }
    const last = this.prepareCalls.at(-1);
    return (last?.items ?? []).map((item) => ({
      id: item.id,
      label: item.label,
      category: item.category,
      ...(item.truncated ? { truncated: true } : {}),
    }));
  }

  getFimCapability(provider: string, model: string, mode?: FimMode): FimCapability {
    this.fimCapabilityCalls.push({ provider, model, ...(mode !== undefined ? { mode } : {}) });
    return this.fimCapability;
  }

  async sendChat(
    handle: unknown,
    parts: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<SendResult> {
    this.sendChatCalls.push({ handle, parts, ...(options?.signal ? { signal: options.signal } : {}) });
    if (this.sendChatImpl) return this.sendChatImpl(handle, parts, options);
    const next = this.sendQueue.shift();
    if (!next) throw new Error('unexpected sendChat');
    return typeof next === 'function' ? next() : next;
  }

  async sendFim(
    handle: unknown,
    parts: unknown,
    mode: FimMode,
    options?: { signal?: AbortSignal },
  ): Promise<SendResult> {
    this.sendFimCalls.push({ handle, parts, mode, ...(options?.signal ? { signal: options.signal } : {}) });
    if (this.sendFimImpl) return this.sendFimImpl(handle, parts, mode, options);
    const next = this.sendQueue.shift();
    if (!next) throw new Error('unexpected sendFim');
    return typeof next === 'function' ? next() : next;
  }

  reportEvent(event: ReportEvent): void {
    this.reportEvents.push(event);
  }
}

class FakeNotifier implements InlineNotifier {
  errors: Array<{ dto: unknown; feature: string; userInitiated: boolean }> = [];
  successes: string[] = [];

  reportError(
    dto: unknown,
    options: { readonly feature: string; readonly userInitiated: boolean },
  ): void {
    this.errors.push({ dto, ...options });
  }

  reportSuccess(feature: string): void {
    this.successes.push(feature);
  }

  reset(): void {
    // no-op
  }
}

interface Setup {
  host: FakeHost;
  gateway: FakeGateway;
  notifier: FakeNotifier;
  snooze: ReturnType<typeof createInlineSnoozeService>;
  staticMessages: Array<{ kind: string; code: StaticMessageCode; actions?: readonly string[] }>;
  controller: InlineController;
  document: FakeDocument;
  clock: InlineClock;
}

function setup(options: {
  status?: Partial<Status>;
  settings?: Partial<Settings>;
  uri?: string;
  eol?: '\n' | '\r\n';
} = {}): Setup {
  const host = new FakeHost();
  const gateway = new FakeGateway();
  gateway.status = makeStatus(options.status);
  gateway.settings = makeSettings(options.settings);
  const notifier = new FakeNotifier();
  const snooze = createInlineSnoozeService();
  const staticMessages: Array<{ kind: string; code: StaticMessageCode; actions?: readonly string[] }> = [];
  const clock: InlineClock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  };
  const document = new FakeDocument(options.uri ?? URI, TEXT, 1);
  host.setActiveDocument(document, pos(3, 8), zeroRange(pos(3, 8)), options.eol ?? '\n');
  host.lspHandler = (method, params) => {
    if (method === LLM_METHODS.inlineContext) {
      const selection = params.selection as Range | undefined;
      if (selection && (selection.start.line !== selection.end.line || selection.start.character !== selection.end.character)) {
        return inlineEnvelope(String(params.uri), Number(params.version), {
          eligible: false,
          reason: 'selection',
        });
      }
      return inlineEnvelope(String(params.uri), Number(params.version));
    }
    throw new Error(`unexpected LSP method ${method}`);
  };
  const controller = createInlineController({
    host,
    gateway,
    notifier,
    snooze,
    showStaticMessage: (kind, code, actions) => {
      staticMessages.push({ kind, code, actions });
    },
    clock,
  });
  return { host, gateway, notifier, snooze, staticMessages, controller, document, clock };
}

function tokenSource(): CancelSource {
  return new CancelSource();
}

function providerRequest(
  setupResult: Setup,
  overrides: {
    triggerKind?: InlineTriggerKind;
    position?: Position;
    selection?: Range;
    selectedCompletionInfo?: unknown;
    token?: CancelSource;
  } = {},
): InlineProviderRequest {
  const position = overrides.position ?? setupResult.host.activeEditor!.position;
  if (overrides.selection) {
    setupResult.host.moveCursor(position, overrides.selection);
  }
  return {
    document: setupResult.host.activeEditor!.document,
    position,
    context: {
      triggerKind: overrides.triggerKind ?? 'Invoke',
      ...(overrides.selectedCompletionInfo !== undefined
        ? { selectedCompletionInfo: overrides.selectedCompletionInfo }
        : {}),
    },
    token: (overrides.token ?? tokenSource()).token,
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('llm inline provider: happy paths and modes', () => {
  it('returns a single zero-range item from chat fallback and records success', async () => {
    const setupResult = setup();
    setupResult.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    const result = await setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult),
    );
    expect(result).toEqual([
      {
        range: { start: pos(3, 8), end: pos(3, 8) },
        insertText: '$b[1]',
      },
    ]);
    expect(setupResult.host.lspCalls).toHaveLength(1);
    expect(setupResult.host.lspCalls[0]!.method).toBe(LLM_METHODS.inlineContext);
    expect(setupResult.host.lspCalls[0]!.params).toMatchObject({
      contractVersion: LLM_CONTRACT_VERSION,
      uri: URI,
      version: 1,
      position: pos(3, 8),
      maxPrefixChars: 3200,
      maxSuffixChars: 1600,
      maxContextChars: 1800,
    });
    expect(setupResult.host.lspCalls[0]!.params.selection).toBeUndefined();
    expect(setupResult.gateway.prepareCalls).toHaveLength(1);
    expect(setupResult.gateway.prepareCalls[0]).toMatchObject({
      feature: 'inline_manual',
      current: { uri: URI, version: 1 },
    });
    expect(setupResult.gateway.prepareCalls[0]!.items.map((item) => item.id)).toEqual([
      'inline_prefix',
      'inline_suffix',
      'inline_scope',
    ]);
    expect(setupResult.gateway.fimCapabilityCalls).toEqual([
      { provider: 'openaiCompatible', model: 'test-model' },
    ]);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(1);
    expect(setupResult.gateway.sendFimCalls).toHaveLength(0);
    expect(setupResult.notifier.successes).toEqual(['inline_manual']);
    expect(setupResult.notifier.errors).toEqual([]);
    expect(setupResult.staticMessages).toEqual([]);
    expect(setupResult.gateway.reportEvents).toEqual([]);
  });

  it('uses FIM from T7 capability without fallback and keeps opaque mode', async () => {
    const setupResult = setup();
    setupResult.gateway.fimCapability = {
      kind: 'fim',
      mode: 'ollama-qwen-suffix' as FimMode,
      verified: true,
    };
    setupResult.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    const result = await setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult),
    );
    expect(result).toHaveLength(1);
    expect(setupResult.gateway.sendFimCalls).toHaveLength(1);
    expect(setupResult.gateway.sendFimCalls[0]).toMatchObject({
      mode: 'ollama-qwen-suffix',
      parts: {
        prompt: [{ kind: 'item', id: 'inline_prefix' }],
        suffix: [{ kind: 'item', id: 'inline_suffix' }],
      },
    });
    expect(setupResult.gateway.sendChatCalls).toHaveLength(0);
    expect(setupResult.notifier.successes).toEqual(['inline_manual']);
  });

  it('maps settled FIM notEligible to manual info static and never falls back to chat', async () => {
    const setupResult = setup();
    setupResult.gateway.fimCapability = {
      kind: 'fim',
      mode: 'ollama-qwen-suffix' as FimMode,
      verified: true,
    };
    setupResult.gateway.sendQueue.push({ ok: false, code: 'notEligible' });
    const result = await setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult),
    );
    expect(result).toEqual([]);
    expect(setupResult.gateway.sendFimCalls).toHaveLength(1);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(0);
    expect(setupResult.staticMessages).toEqual([
      { kind: 'info', code: 'notEligible', actions: undefined },
    ]);
    expect(setupResult.notifier.successes).toEqual([]);
  });

  it('uses effective auto mode for both Automatic and Invoke without inline_manual consent', async () => {
    const setupResult = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    setupResult.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    const result = await setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult, { triggerKind: 'Invoke' }),
    );
    expect(result).toHaveLength(1);
    expect(setupResult.gateway.prepareCalls[0]!.feature).toBe('inline_auto');
    expect(setupResult.notifier.successes).toEqual(['inline_auto']);
    expect(setupResult.host.lspCalls).toHaveLength(1);
  });

  it('converts LF continuation to document EOL for CRLF documents', async () => {
    const setupResult = setup({ eol: '\r\n' });
    setupResult.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    const result = await setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult, { triggerKind: 'Invoke' }),
    );
    expect(result).toEqual([
      {
        range: { start: pos(3, 8), end: pos(3, 8) },
        insertText: '$b[1]',
      },
    ]);
    // multi-line continuation conversion is checked via postprocess failure/success below
  });
});

describe('llm inline provider: preflight matrix', () => {
  function preflightCase(
    overrides: Partial<Status>,
    expectedManual: { kind: string; code: StaticMessageCode; actions?: readonly string[] } | undefined,
    options: { autoMode?: boolean; setup?: (result: Setup) => void } = {},
  ): void {
    const statusOverrides: Partial<Status> = {
      ...(options.autoMode
        ? {
            inlineMode: 'auto',
            effectiveInlineMode: 'auto',
            consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
          }
        : {}),
      ...overrides,
    };
    const manual = setup({
      status: statusOverrides,
      settings: options.autoMode ? { inlineMode: 'auto' } : {},
    });
    options.setup?.(manual);
    return void manual.controller
      .provideInlineCompletionItems(providerRequest(manual, { triggerKind: 'Invoke' }))
      .then((items) => {
        expect(items).toEqual([]);
        expect(manual.host.lspCalls).toHaveLength(0);
        expect(manual.gateway.prepareCalls).toHaveLength(0);
        expect(manual.gateway.sendChatCalls).toHaveLength(0);
        expect(manual.gateway.sendFimCalls).toHaveLength(0);
        expect(manual.notifier.successes).toEqual([]);
        if (expectedManual) {
          expect(manual.staticMessages).toEqual([
            {
              kind: expectedManual.kind,
              code: expectedManual.code,
              actions: expectedManual.actions,
            },
          ]);
        } else {
          expect(manual.staticMessages).toEqual([]);
        }
        expect(manual.gateway.reportEvents).toEqual([]);
      });
  }

  it('reports closed preflight failures for Invoke and stays silent for Automatic', async () => {
    const cases: Array<{
      name: string;
      overrides: Partial<Status>;
      expected: { kind: string; code: StaticMessageCode; actions?: readonly string[] } | undefined;
      autoMode?: boolean;
      setup?: (result: Setup) => void;
    }> = [
      {
        name: 'disabled',
        overrides: { enabled: false, inlineMode: 'auto', effectiveInlineMode: 'auto', consent: { endpoint: true, inlineAuto: true, localDiscovery: false } },
        expected: { kind: 'warning', code: 'disabled', actions: ['configure'] },
        autoMode: true,
      },
      {
        name: 'untrusted',
        overrides: { trusted: false },
        expected: { kind: 'error', code: 'untrusted' },
      },
      {
        name: 'configError',
        overrides: { configError: { code: 'connectionInvalid' } },
        expected: { kind: 'error', code: 'configError' },
      },
      {
        name: 'keyStoreUnavailable',
        overrides: { storageErrors: { keyStoreUnavailable: true } },
        expected: { kind: 'error', code: 'storeUnavailable' },
      },
      {
        name: 'consentStoreUnavailable',
        overrides: { storageErrors: { consentStoreUnavailable: true } },
        expected: { kind: 'error', code: 'storeUnavailable' },
      },
      {
        name: 'modelEmpty',
        overrides: { modelEmpty: true },
        expected: { kind: 'warning', code: 'modelRequired' },
      },
      {
        name: 'keyRequired',
        overrides: { keyRequired: true, keyPresent: false },
        expected: { kind: 'warning', code: 'keyRequired' },
      },
      {
        name: 'consentRequired',
        overrides: { effectiveInlineMode: 'manual', consent: { endpoint: false, inlineAuto: false, localDiscovery: false } },
        expected: { kind: 'warning', code: 'consentRequired' },
      },
      {
        name: 'authBlocked',
        overrides: { authBlocked: true },
        expected: { kind: 'warning', code: 'authRequired', actions: ['manageKey'] },
      },
      {
        name: 'cooldown',
        overrides: { cooldownRemainingMs: 5000 },
        expected: { kind: 'warning', code: 'rateLimited' },
      },
      {
        name: 'missing client',
        overrides: {},
        expected: { kind: 'error', code: 'llmUnavailable' },
        setup: (result) => result.host.setClient(undefined),
      },
      {
        name: 'old capabilities',
        overrides: {},
        expected: { kind: 'error', code: 'llmUnavailable' },
        setup: (result) =>
          result.host.setClient({
            generation: 1,
            capabilities: { contractVersion: LLM_CONTRACT_VERSION - 1 },
          }),
      },
    ];
    for (const testCase of cases) {
      await preflightCase(testCase.overrides, testCase.expected, testCase);
      const auto = setup({
        status: {
          inlineMode: 'auto',
          effectiveInlineMode: 'auto',
          consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
          ...testCase.overrides,
        },
        settings: { inlineMode: 'auto' },
      });
      testCase.setup?.(auto);
      const autoItems = await auto.controller.provideInlineCompletionItems(
        providerRequest(auto, { triggerKind: 'Automatic' }),
      );
      expect(autoItems, testCase.name).toEqual([]);
      expect(auto.staticMessages, testCase.name).toEqual([]);
      expect(auto.host.lspCalls, testCase.name).toHaveLength(0);
      expect(auto.gateway.prepareCalls, testCase.name).toHaveLength(0);
      expect(auto.gateway.sendChatCalls, testCase.name).toHaveLength(0);
    }
  });

  it('returns [] for Automatic in manual/off and silences consent for untitled auto', async () => {
    const manual = setup();
    expect(
      await manual.controller.provideInlineCompletionItems(
        providerRequest(manual, { triggerKind: 'Automatic' }),
      ),
    ).toEqual([]);
    expect(manual.staticMessages).toEqual([]);
    expect(manual.host.lspCalls).toHaveLength(0);

    const auto = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    auto.snooze.snooze();
    expect(
      await auto.controller.provideInlineCompletionItems(
        providerRequest(auto, { triggerKind: 'Automatic' }),
      ),
    ).toEqual([]);
    expect(auto.staticMessages).toEqual([]);
    expect(auto.host.lspCalls).toHaveLength(0);

    const untitled = setup({
      uri: UNTITLED_URI,
      status: { inlineMode: 'manual', effectiveInlineMode: 'manual' },
    });
    untitled.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    const manualUntitled = await untitled.controller.provideInlineCompletionItems(
      providerRequest(untitled, { triggerKind: 'Invoke' }),
    );
    expect(manualUntitled).toHaveLength(1);

    const untitledAuto = setup({
      uri: UNTITLED_URI,
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    expect(
      await untitledAuto.controller.provideInlineCompletionItems(
        providerRequest(untitledAuto, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(
      await untitledAuto.controller.provideInlineCompletionItems(
        providerRequest(untitledAuto, { triggerKind: 'Automatic' }),
      ),
    ).toEqual([]);
    expect(untitledAuto.staticMessages).toEqual([]);
    expect(untitledAuto.host.lspCalls).toHaveLength(0);
  });

  it('cancels Automatic in-flight/timer on snooze while Invoke in auto survives with its cache', async () => {
    const auto = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    auto.gateway.sendQueue.push({ ok: true, text: '$b[1]' }, { ok: true, text: '$c[2]' });
    auto.snooze.snooze();
    const pendingAuto = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Automatic' }),
    );
    expect(await pendingAuto).toEqual([]);
    await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
    expect(auto.host.lspCalls).toHaveLength(0);
    auto.snooze.cancel();

    const invokeDeferred = deferred<SendResult>();
    auto.gateway.sendChatImpl = () => invokeDeferred.promise;
    const pendingInvoke = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Invoke' }),
    );
    await flush();
    expect(auto.gateway.sendChatCalls).toHaveLength(1);
    auto.snooze.snooze();
    invokeDeferred.resolve({ ok: true, text: '$b[1]' });
    const invokeResult = await pendingInvoke;
    expect(invokeResult).toHaveLength(1);
    expect(auto.notifier.successes).toEqual(['inline_auto']);
    expect(auto.gateway.sendChatCalls).toHaveLength(1);

    auto.gateway.sendChatImpl = undefined;
    auto.gateway.sendQueue.push({ ok: true, text: '$c[2]' });
    auto.snooze.cancel();
    const cachedInvoke = await auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Invoke' }),
    );
    expect(cachedInvoke).toHaveLength(1);
    expect(auto.host.lspCalls).toHaveLength(1);
    expect(auto.gateway.sendChatCalls).toHaveLength(1);
  });
});

describe('llm inline provider: debounce, supersede and cancellation', () => {
  it('debounces Automatic trailing calls by 300ms and runs Invoke immediately', async () => {
    const auto = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    auto.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    const first = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Automatic' }),
    );
    expect(auto.host.lspCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS - 1);
    expect(auto.host.lspCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    const firstResult = await first;
    expect(firstResult).toHaveLength(1);
    expect(auto.host.lspCalls).toHaveLength(1);
    expect(auto.gateway.sendChatCalls).toHaveLength(1);

    const manual = setup();
    manual.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    const invoke = manual.controller.provideInlineCompletionItems(
      providerRequest(manual, { triggerKind: 'Invoke' }),
    );
    expect(manual.host.lspCalls).toHaveLength(1);
    expect(await invoke).toHaveLength(1);
  });

  it('restarts trailing debounce on each Automatic call and cancels the previous promise', async () => {
    const auto = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    auto.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    const first = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Automatic' }),
    );
    await vi.advanceTimersByTimeAsync(200);
    const second = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Automatic' }),
    );
    expect(await first).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(auto.host.lspCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(await second).toHaveLength(1);
    expect(auto.host.lspCalls).toHaveLength(1);
    expect(auto.gateway.sendChatCalls).toHaveLength(1);
  });

  it('supersedes in-flight requests and cancels LSP/AbortSignal with a single in-flight', async () => {
    const setupResult = setup();
    const t3Deferred = deferred<unknown>();
    setupResult.host.lspHandler = () => t3Deferred.promise;
    const first = setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult, { triggerKind: 'Invoke' }),
    );
    await flush();
    expect(setupResult.host.lspCalls).toHaveLength(1);
    const firstToken = setupResult.host.lspCalls[0]!.options.token;
    setupResult.host.lspHandler = (_method, params) =>
      inlineEnvelope(String(params.uri), Number(params.version));
    setupResult.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    const second = setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult, { triggerKind: 'Invoke' }),
    );
    expect(await first).toEqual([]);
    expect(firstToken.isCancellationRequested).toBe(true);
    expect(await second).toHaveLength(1);
    expect(setupResult.host.lspCalls).toHaveLength(2);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(1);
  });

  it('discards selectedCompletionInfo calls and cancels prior requests before returning []', async () => {
    const setupResult = setup();
    const deferredLsp = deferred<unknown>();
    setupResult.host.lspHandler = () => deferredLsp.promise;
    const pending = setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult, { triggerKind: 'Invoke' }),
    );
    await flush();
    const token = setupResult.host.lspCalls[0]!.options.token;
    const selected = await setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult, {
        triggerKind: 'Invoke',
        selectedCompletionInfo: { text: 'foo', range: zeroRange(pos(3, 8)) },
      }),
    );
    expect(selected).toEqual([]);
    expect(await pending).toEqual([]);
    expect(token.isCancellationRequested).toBe(true);
    expect(setupResult.host.lspCalls).toHaveLength(1);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(0);
    expect(setupResult.staticMessages).toEqual([]);
  });

  it('cancels on provider token, document, selection, active editor and window blur without notifications', async () => {
    const events: Array<[string, (s: Setup, token: CancelSource) => void]> = [
      ['token', (_s, token) => token.cancel()],
      ['document', (s) => s.host.fireDocumentChange(URI)],
      ['selection', (s) => s.host.fireSelectionChange()],
      ['editor', (s) => s.host.fireActiveEditorChange()],
      ['blur', (s) => s.host.fireWindowFocus(false)],
      ['close', (s) => s.host.fireCloseDocument(URI)],
    ];
    for (const [name, trigger] of events) {
      const setupResult = setup();
      const lspDeferred = deferred<unknown>();
      setupResult.host.lspHandler = () => lspDeferred.promise;
      const token = tokenSource();
      const pending = setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke', token }),
      );
      await flush();
      const lspToken = setupResult.host.lspCalls[0]!.options.token;
      trigger(setupResult, token);
      expect(await pending, name).toEqual([]);
      expect(lspToken.isCancellationRequested, name).toBe(true);
      expect(setupResult.staticMessages, name).toEqual([]);
      expect(setupResult.notifier.errors, name).toEqual([]);
      expect(setupResult.notifier.successes, name).toEqual([]);
      expect(setupResult.gateway.reportEvents, name).toEqual([]);
      expect(setupResult.gateway.sendChatCalls, name).toHaveLength(0);
    }
  });
});

describe('llm inline provider: T3 context lifecycle and error matrix', () => {
  it('times out inlineContext after 5s, cleans the timer, ignores late responses and reports lspTimeout', async () => {
    const setupResult = setup();
    const late = deferred<unknown>();
    setupResult.host.lspHandler = () => late.promise;
    const pending = setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult, { triggerKind: 'Invoke' }),
    );
    await flush();
    expect(setupResult.host.lspCalls).toHaveLength(1);
    const token = setupResult.host.lspCalls[0]!.options.token;
    await vi.advanceTimersByTimeAsync(4999);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual([]);
    expect(token.isCancellationRequested).toBe(true);
    expect(setupResult.staticMessages).toEqual([{ kind: 'warning', code: 'lspTimeout', actions: undefined }]);
    expect(setupResult.gateway.prepareCalls).toHaveLength(0);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(0);
    expect(setupResult.notifier.successes).toEqual([]);
    expect(setupResult.gateway.reportEvents.at(-1)).toMatchObject({
      event: 'inline_error',
      feature: 'inline_manual',
      status: 'error',
      code: 'lspTimeout',
    });
    expect(vi.getTimerCount()).toBe(0);
    late.resolve(inlineEnvelope(URI, 1));
    await flush();
    expect(setupResult.gateway.prepareCalls).toHaveLength(0);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(0);
  });

  it('maps the closed T3 ok:false matrix with silent/message/static channels', async () => {
    const cases: Array<{
      reason: string;
      expected: { kind: string; code: StaticMessageCode; actions?: readonly string[] } | undefined;
      errorEvent: boolean;
    }> = [
      { reason: 'staleVersion', expected: undefined, errorEvent: false },
      { reason: 'documentNotOpen', expected: undefined, errorEvent: false },
      { reason: 'cancelled', expected: undefined, errorEvent: false },
      { reason: 'sourceNotAllowed', expected: { kind: 'warning', code: 'sourceNotAllowed' }, errorEvent: true },
      { reason: 'invalidParams', expected: { kind: 'error', code: 'contractError' }, errorEvent: true },
      { reason: 'invalidPosition', expected: { kind: 'error', code: 'contractError' }, errorEvent: true },
      { reason: 'invalidRange', expected: { kind: 'error', code: 'contractError' }, errorEvent: true },
      { reason: 'indexNotReady', expected: { kind: 'error', code: 'contractError' }, errorEvent: true },
      { reason: 'limitExceeded', expected: { kind: 'error', code: 'contractError' }, errorEvent: true },
      { reason: 'notEligible', expected: { kind: 'error', code: 'contractError' }, errorEvent: true },
      { reason: 'noTarget', expected: { kind: 'error', code: 'contractError' }, errorEvent: true },
      { reason: 'targetNotFound', expected: { kind: 'error', code: 'contractError' }, errorEvent: true },
      { reason: 'unsupportedSymbol', expected: { kind: 'error', code: 'contractError' }, errorEvent: true },
      { reason: 'optionModelUnavailable', expected: { kind: 'error', code: 'contractError' }, errorEvent: true },
    ];
    for (const testCase of cases) {
      const manual = setup();
      manual.host.lspHandler = () => ({
        contractVersion: LLM_CONTRACT_VERSION,
        ok: false,
        reason: testCase.reason,
      });
      const result = await manual.controller.provideInlineCompletionItems(
        providerRequest(manual, { triggerKind: 'Invoke' }),
      );
      expect(result, testCase.reason).toEqual([]);
      if (testCase.expected) {
        expect(manual.staticMessages, testCase.reason).toEqual([
          { ...testCase.expected, actions: undefined },
        ]);
      } else {
        expect(manual.staticMessages, testCase.reason).toEqual([]);
      }
      expect(manual.gateway.prepareCalls, testCase.reason).toHaveLength(0);
      expect(manual.gateway.sendChatCalls, testCase.reason).toHaveLength(0);
      expect(manual.notifier.errors, testCase.reason).toEqual([]);
      expect(manual.notifier.successes, testCase.reason).toEqual([]);
      if (testCase.errorEvent) {
        expect(manual.gateway.reportEvents, testCase.reason).toHaveLength(1);
        expect(manual.gateway.reportEvents[0]).toMatchObject({
          event: 'inline_error',
          feature: 'inline_manual',
          status: 'error',
          code: testCase.reason === 'notEligible' ? 'notEligible' : testCase.reason,
        });
      } else {
        expect(manual.gateway.reportEvents, testCase.reason).toEqual([]);
      }

      const auto = setup({
        status: {
          inlineMode: 'auto',
          effectiveInlineMode: 'auto',
          consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
        },
        settings: { inlineMode: 'auto' },
      });
      auto.host.lspHandler = manual.host.lspHandler;
      const autoPending = auto.controller.provideInlineCompletionItems(
        providerRequest(auto, { triggerKind: 'Automatic' }),
      );
      await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
      expect(await autoPending, testCase.reason).toEqual([]);
      expect(auto.staticMessages, testCase.reason).toEqual([]);
      expect(auto.notifier.errors, testCase.reason).toEqual([]);
    }
  });

  it('maps unsupported contract errors and malformed envelopes to contractError/llmUnavailable', async () => {
    const bad = setup();
    bad.host.lspHandler = () => {
      const error = new Error('unsupported') as Error & { code?: number };
      error.code = -32010;
      throw error;
    };
    expect(
      await bad.controller.provideInlineCompletionItems(
        providerRequest(bad, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(bad.staticMessages).toEqual([{ kind: 'error', code: 'llmUnavailable', actions: undefined }]);
    expect(bad.gateway.reportEvents[0]).toMatchObject({
      event: 'inline_error',
      code: 'llmUnavailable',
    });

    const echo = setup();
    echo.host.lspHandler = () => inlineEnvelope('file:///other.p', 1);
    expect(
      await echo.controller.provideInlineCompletionItems(
        providerRequest(echo, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(echo.staticMessages).toEqual([{ kind: 'error', code: 'contractError', actions: undefined }]);
    expect(echo.gateway.reportEvents[0]).toMatchObject({
      event: 'inline_error',
      code: 'contractError',
    });

    const malformed = setup();
    malformed.host.lspHandler = () => ({
      contractVersion: LLM_CONTRACT_VERSION,
      ok: true,
      uri: URI,
      version: 1,
      result: { eligible: true, template: false },
      extra: true,
    });
    expect(
      await malformed.controller.provideInlineCompletionItems(
        providerRequest(malformed, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(malformed.staticMessages).toEqual([{ kind: 'error', code: 'contractError', actions: undefined }]);
  });

  it('reports every eligible:false InlineReason as silent inline_skip without prompt or network', async () => {
    const setupResult = setup();
    setupResult.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    for (const reason of INLINE_REASONS) {
      setupResult.host.lspHandler = () =>
        inlineEnvelope(URI, 1, { eligible: false, reason });
      const result = await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      );
      expect(result, reason).toEqual([]);
    }
    expect(setupResult.gateway.prepareCalls).toHaveLength(0);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(0);
    expect(setupResult.staticMessages).toEqual([]);
    expect(setupResult.notifier.errors).toEqual([]);
    expect(setupResult.notifier.successes).toEqual([]);
    expect(setupResult.gateway.reportEvents).toEqual(
      INLINE_REASONS.map((reason) => ({
        event: 'inline_skip',
        feature: 'inline_manual',
        status: 'skipped',
        code: reason,
      })),
    );
  });

  it('passes non-empty selection to T3 and treats selection skip silently', async () => {
    const setupResult = setup();
    const selection: Range = { start: pos(3, 5), end: pos(3, 8) };
    const request = providerRequest(setupResult, {
      triggerKind: 'Invoke',
      position: pos(3, 8),
      selection,
    });
    const result = await setupResult.controller.provideInlineCompletionItems(request);
    expect(result).toEqual([]);
    expect(setupResult.host.lspCalls[0]!.params.selection).toEqual(selection);
    expect(setupResult.gateway.reportEvents).toEqual([
      {
        event: 'inline_skip',
        feature: 'inline_manual',
        status: 'skipped',
        code: 'selection',
      },
    ]);
    expect(setupResult.staticMessages).toEqual([]);
    expect(setupResult.gateway.prepareCalls).toHaveLength(0);
  });

  it('clears cache and cancels requests on client generation changes and old clients', async () => {
    const setupResult = setup();
    setupResult.gateway.sendQueue.push({ ok: true, text: '$b[1]' }, { ok: true, text: '$c[2]' });
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(setupResult.host.lspCalls).toHaveLength(1);
    setupResult.host.setClient({
      generation: 2,
      capabilities: { contractVersion: LLM_CONTRACT_VERSION },
    });
    setupResult.host.fireClientChange();
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(setupResult.host.lspCalls).toHaveLength(2);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(2);

    const pending = setup();
    const deferredLsp = deferred<unknown>();
    pending.host.lspHandler = () => deferredLsp.promise;
    const promise = pending.controller.provideInlineCompletionItems(
      providerRequest(pending, { triggerKind: 'Invoke' }),
    );
    await flush();
    const token = pending.host.lspCalls[0]!.options.token;
    pending.host.setClient({
      generation: 2,
      capabilities: { contractVersion: LLM_CONTRACT_VERSION },
    });
    pending.host.fireClientChange();
    expect(await promise).toEqual([]);
    expect(token.isCancellationRequested).toBe(true);
    expect(pending.staticMessages).toEqual([]);
    expect(pending.gateway.sendChatCalls).toHaveLength(0);
  });

  it('does not let a synchronous recheck emit during preflight cancel the new call, but cancels after an await', async () => {
    const startup = setup();
    let startupEmitted = false;
    startup.gateway.recheckImpl = () => {
      if (!startupEmitted) {
        startupEmitted = true;
        startup.gateway.status = makeStatus({ epoch: 2, revision: 2 });
        startup.gateway.emitStateChange({ epoch: 2, cause: 'recheck', revision: 2 });
      }
      return startup.gateway.status;
    };
    startup.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    expect(
      await startup.controller.provideInlineCompletionItems(
        providerRequest(startup, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(startup.host.lspCalls).toHaveLength(1);
    expect(startup.gateway.sendChatCalls).toHaveLength(1);

    const after = setup();
    let rechecks = 0;
    after.gateway.recheckImpl = () => {
      rechecks += 1;
      if (rechecks === 2) {
        after.gateway.status = makeStatus({ trusted: false, epoch: 2, revision: 2 });
        after.gateway.emitStateChange({ epoch: 2, cause: 'trust', revision: 2 });
      }
      return after.gateway.status;
    };
    after.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    expect(
      await after.controller.provideInlineCompletionItems(
        providerRequest(after, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(after.host.lspCalls).toHaveLength(1);
    expect(after.gateway.prepareCalls).toHaveLength(0);
    expect(after.gateway.sendChatCalls).toHaveLength(0);
    expect(after.notifier.successes).toEqual([]);
    expect(after.staticMessages).toEqual([]);
  });
});

describe('llm inline provider: budget, prepare and prompt matrix', () => {
  it('fails budget contractError before prepare and blocks invalid capabilities', async () => {
    const budget = setup();
    budget.host.lspHandler = (_method, params) =>
      inlineEnvelopeWith(String(params.uri), Number(params.version), {
        prefixText: 'p'.repeat(3201),
        suffixText: '',
      });
    budget.gateway.sendQueue.push({ ok: true, text: 'x' });
    expect(
      await budget.controller.provideInlineCompletionItems(
        providerRequest(budget, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(budget.staticMessages).toEqual([{ kind: 'error', code: 'contractError', actions: undefined }]);
    expect(budget.gateway.prepareCalls).toHaveLength(0);
    expect(budget.gateway.sendChatCalls).toHaveLength(0);
    expect(budget.notifier.errors).toEqual([]);
    expect(budget.gateway.reportEvents.at(-1)).toMatchObject({
      event: 'inline_error',
      code: 'contractError',
    });

    const invalidCapability = setup();
    invalidCapability.gateway.fimCapability = { kind: 'invalid' } as never;
    expect(
      await invalidCapability.controller.provideInlineCompletionItems(
        providerRequest(invalidCapability, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(invalidCapability.staticMessages).toEqual([
      { kind: 'error', code: 'contractError', actions: undefined },
    ]);
    expect(invalidCapability.gateway.prepareCalls).toHaveLength(0);
    expect(invalidCapability.gateway.sendChatCalls).toHaveLength(0);
  });

  it('maps T7 prompt contractError/missingRequired to static errors before send', async () => {
    const missing = setup();
    missing.gateway.preparedItemsOverride = [
      { id: 'inline_prefix', label: 'inline_prefix', category: 'current_code' },
      { id: 'inline_suffix', label: 'inline_suffix', category: 'current_code' },
    ];
    expect(
      await missing.controller.provideInlineCompletionItems(
        providerRequest(missing, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(missing.staticMessages).toEqual([
      { kind: 'error', code: 'missingRequired', actions: undefined },
    ]);
    expect(missing.gateway.prepareCalls).toHaveLength(1);
    expect(missing.gateway.sendChatCalls).toHaveLength(0);
    expect(missing.gateway.reportEvents.at(-1)).toMatchObject({
      event: 'inline_error',
      code: 'contractError',
    });

    const mismatch = setup();
    mismatch.gateway.preparedItemsOverride = [
      { id: 'inline_prefix', label: 'inline_suffix', category: 'current_code' },
      { id: 'inline_suffix', label: 'inline_suffix', category: 'current_code' },
      { id: 'inline_scope', label: 'inline_scope', category: 'current_code' },
    ];
    expect(
      await mismatch.controller.provideInlineCompletionItems(
        providerRequest(mismatch, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(mismatch.staticMessages).toEqual([
      { kind: 'error', code: 'contractError', actions: undefined },
    ]);
    expect(mismatch.gateway.sendChatCalls).toHaveLength(0);
  });

  it('maps every prepareContext error through the closed static table without notifier', async () => {
    const cases: Array<{
      code: string;
      expected: { kind: string; code: StaticMessageCode; actions?: readonly string[] } | undefined;
    }> = [
      { code: 'untrusted', expected: { kind: 'error', code: 'untrusted' } },
      { code: 'disabled', expected: { kind: 'warning', code: 'disabled', actions: ['configure'] } },
      { code: 'configError', expected: { kind: 'error', code: 'configError' } },
      { code: 'modelRequired', expected: { kind: 'warning', code: 'modelRequired' } },
      { code: 'modelEmpty', expected: { kind: 'warning', code: 'modelRequired' } },
      { code: 'keyRequired', expected: { kind: 'warning', code: 'keyRequired' } },
      { code: 'keyInvalid', expected: { kind: 'warning', code: 'keyInvalid' } },
      { code: 'keyIdInvalid', expected: { kind: 'warning', code: 'keyInvalid' } },
      { code: 'keyStoreUnavailable', expected: { kind: 'error', code: 'storeUnavailable' } },
      { code: 'consentStoreUnavailable', expected: { kind: 'error', code: 'storeUnavailable' } },
      { code: 'consentRequired', expected: { kind: 'warning', code: 'consentRequired' } },
      { code: 'operationNotAllowed', expected: { kind: 'error', code: 'operationNotAllowed' } },
      { code: 'categoryNotAllowed', expected: { kind: 'error', code: 'categoryNotAllowed' } },
      { code: 'sourceNotAllowed', expected: { kind: 'warning', code: 'sourceNotAllowed' } },
      { code: 'filterFailed', expected: { kind: 'error', code: 'filterFailed' } },
      { code: 'requiredItemMissing', expected: { kind: 'error', code: 'requiredItemMissing' } },
      { code: 'limitExceeded', expected: { kind: 'error', code: 'limitExceeded' } },
      { code: 'notEligible', expected: { kind: 'info', code: 'notEligible' } },
      { code: 'operationInvalid', expected: { kind: 'error', code: 'configError' } },
      { code: 'invalidConsentSelection', expected: { kind: 'error', code: 'configError' } },
      { code: 'cancelled', expected: undefined },
      { code: 'epochChanged', expected: undefined },
      { code: 'consentStale', expected: undefined },
    ];
    for (const testCase of cases) {
      const setupResult = setup();
      setupResult.gateway.prepareResult = { ok: false, code: testCase.code };
      expect(
        await setupResult.controller.provideInlineCompletionItems(
          providerRequest(setupResult, { triggerKind: 'Invoke' }),
        ),
        testCase.code,
      ).toEqual([]);
      if (testCase.expected) {
        expect(setupResult.staticMessages, testCase.code).toEqual([
          { ...testCase.expected, actions: testCase.expected.actions },
        ]);
        expect(setupResult.gateway.reportEvents, testCase.code).toEqual([
          {
            event: 'inline_error',
            feature: 'inline_manual',
            status: 'error',
            code: testCase.code,
          },
        ]);
      } else {
        expect(setupResult.staticMessages, testCase.code).toEqual([]);
        expect(setupResult.gateway.reportEvents, testCase.code).toEqual([]);
      }
      expect(setupResult.gateway.sendChatCalls, testCase.code).toHaveLength(0);
      expect(setupResult.notifier.errors, testCase.code).toEqual([]);
      expect(setupResult.notifier.successes, testCase.code).toEqual([]);
    }

    const auto = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    auto.gateway.prepareResult = { ok: false, code: 'sourceNotAllowed' };
    const autoPending = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Automatic' }),
    );
    await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
    expect(await autoPending).toEqual([]);
    expect(auto.staticMessages).toEqual([]);
    expect(auto.notifier.errors).toEqual([]);
  });

  it('routes network send errors only to notifier and pre-network errors to static messages', async () => {
    const networkCodes: Array<{ code: string; kind?: string; subkind?: string; status?: number }> = [
      { code: 'authRequired', kind: 'auth', status: 401 },
      { code: 'paymentRequired', kind: 'payment', status: 402 },
      { code: 'rateLimited', kind: 'rateLimit', status: 429 },
      { code: 'modelNotFound', kind: 'modelNotFound', status: 404 },
      { code: 'secretDetected' },
      { code: 'endpointError', kind: 'invalidResponse', subkind: 'invalidJson' },
    ];
    for (const testCase of networkCodes) {
      const manual = setup();
      manual.gateway.sendQueue.push({ ok: false, ...testCase });
      expect(
        await manual.controller.provideInlineCompletionItems(
          providerRequest(manual, { triggerKind: 'Invoke' }),
        ),
        testCase.code,
      ).toEqual([]);
      expect(manual.staticMessages, testCase.code).toEqual([]);
      expect(manual.notifier.errors, testCase.code).toEqual([
        {
          dto: expect.objectContaining(testCase),
          feature: 'inline_manual',
          userInitiated: true,
        },
      ]);
      expect(manual.gateway.reportEvents, testCase.code).toEqual([
        {
          event: 'inline_error',
          feature: 'inline_manual',
          status: 'error',
          code: testCase.code,
        },
      ]);
      expect(manual.notifier.successes, testCase.code).toEqual([]);

      const auto = setup({
        status: {
          inlineMode: 'auto',
          effectiveInlineMode: 'auto',
          consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
        },
        settings: { inlineMode: 'auto' },
      });
      auto.gateway.sendQueue.push({ ok: false, ...testCase });
      const pending = auto.controller.provideInlineCompletionItems(
        providerRequest(auto, { triggerKind: 'Automatic' }),
      );
      await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
      expect(await pending, testCase.code).toEqual([]);
      expect(auto.staticMessages, testCase.code).toEqual([]);
      expect(auto.notifier.errors, testCase.code).toEqual([
        {
          dto: expect.objectContaining(testCase),
          feature: 'inline_auto',
          userInitiated: false,
        },
      ]);
    }

    const preNetworkCases: Array<{
      code: string;
      expected: { kind: string; code: StaticMessageCode; actions?: readonly string[] };
    }> = [
      { code: 'untrusted', expected: { kind: 'error', code: 'untrusted' } },
      { code: 'disabled', expected: { kind: 'warning', code: 'disabled', actions: ['configure'] } },
      { code: 'configError', expected: { kind: 'error', code: 'configError' } },
      { code: 'modelRequired', expected: { kind: 'warning', code: 'modelRequired' } },
      { code: 'keyRequired', expected: { kind: 'warning', code: 'keyRequired' } },
      { code: 'keyInvalid', expected: { kind: 'warning', code: 'keyInvalid' } },
      { code: 'operationNotAllowed', expected: { kind: 'error', code: 'operationNotAllowed' } },
      { code: 'categoryNotAllowed', expected: { kind: 'error', code: 'categoryNotAllowed' } },
      { code: 'sourceNotAllowed', expected: { kind: 'warning', code: 'sourceNotAllowed' } },
      { code: 'filterFailed', expected: { kind: 'error', code: 'filterFailed' } },
      { code: 'requiredItemMissing', expected: { kind: 'error', code: 'requiredItemMissing' } },
      { code: 'limitExceeded', expected: { kind: 'error', code: 'limitExceeded' } },
      { code: 'notEligible', expected: { kind: 'info', code: 'notEligible' } },
    ];
    for (const testCase of preNetworkCases) {
      const manual = setup();
      manual.gateway.sendQueue.push({ ok: false, code: testCase.code });
      expect(
        await manual.controller.provideInlineCompletionItems(
          providerRequest(manual, { triggerKind: 'Invoke' }),
        ),
        testCase.code,
      ).toEqual([]);
      expect(manual.notifier.errors, testCase.code).toEqual([]);
      expect(manual.staticMessages, testCase.code).toEqual([
        { ...testCase.expected, actions: testCase.expected.actions },
      ]);
      expect(manual.gateway.reportEvents, testCase.code).toEqual([
        {
          event: 'inline_error',
          feature: 'inline_manual',
          status: 'error',
          code: testCase.code,
        },
      ]);
    }

    const silent = setup();
    silent.gateway.sendQueue.push({ ok: false, code: 'cancelled' });
    expect(
      await silent.controller.provideInlineCompletionItems(
        providerRequest(silent, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(silent.staticMessages).toEqual([]);
    expect(silent.notifier.errors).toEqual([]);
    expect(silent.gateway.reportEvents).toEqual([]);
    expect(silent.notifier.successes).toEqual([]);
  });
});

describe('llm inline provider: postprocess and result channels', () => {
  it('rejects every postprocess reason silently with closed reportEvent codes and no cache', async () => {
    const cases: Array<{
      reason: string;
      raw: string;
      env?: { prefixText: string; suffixText: string };
    }> = [
      { reason: 'raw_limit', raw: 'x'.repeat(16001) },
      { reason: 'fence', raw: '```\n$a\n```\n```' },
      { reason: 'empty', raw: '   ' },
      { reason: 'repeat', raw: '$a[' },
      { reason: 'limit', raw: `${'a'.repeat(2000)}b` },
      {
        reason: 'multiline',
        raw: 'a\nb',
        env: { prefixText: '$x', suffixText: '' },
      },
      { reason: 'unbalanced', raw: '}' },
    ];
    for (const testCase of cases) {
      const setupResult = setup();
      if (testCase.env) {
        setupResult.host.lspHandler = (_method, params) =>
          inlineEnvelopeWith(String(params.uri), Number(params.version), testCase.env);
      }
      setupResult.gateway.sendQueue.push({ ok: true, text: testCase.raw });
      expect(
        await setupResult.controller.provideInlineCompletionItems(
          providerRequest(setupResult, { triggerKind: 'Invoke' }),
        ),
        testCase.reason,
      ).toEqual([]);
      expect(setupResult.staticMessages, testCase.reason).toEqual([]);
      expect(setupResult.notifier.errors, testCase.reason).toEqual([]);
      expect(setupResult.notifier.successes, testCase.reason).toEqual([]);
      expect(setupResult.gateway.reportEvents, testCase.reason).toEqual([
        {
          event: 'inline_skip',
          feature: 'inline_manual',
          status: 'skipped',
          code: testCase.reason,
        },
      ]);
      for (const event of setupResult.gateway.reportEvents) {
        expect(sanitizeReportEvent(event), testCase.reason).toBeDefined();
      }
    }
  });

  it('converts multiline continuation to CRLF and returns an explicit zero-length range', async () => {
    const setupResult = setup({ eol: '\r\n' });
    setupResult.host.lspHandler = (_method, params) =>
      inlineEnvelopeWith(String(params.uri), Number(params.version), {
        prefixText: '^if($x){',
        suffixText: '}',
      });
    setupResult.gateway.sendQueue.push({ ok: true, text: '$a[1]\n$b[2]' });
    const result = await setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult, { triggerKind: 'Invoke' }),
    );
    expect(result).toEqual([
      {
        range: { start: pos(3, 8), end: pos(3, 8) },
        insertText: '$a[1]\r\n$b[2]',
      },
    ]);
    expect(setupResult.notifier.successes).toEqual(['inline_manual']);
  });
});

describe('llm inline provider: cache and rate limit', () => {
  it('uses exact-key cache hits without LSP, send or report events, and invalidates by document/close/state', async () => {
    const setupResult = setup();
    setupResult.gateway.sendQueue.push(
      { ok: true, text: '$b[1]' },
      { ok: true, text: '$b[1]' },
      { ok: true, text: '$b[1]' },
      { ok: true, text: '$b[1]' },
    );
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(setupResult.host.lspCalls).toHaveLength(1);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(1);
    expect(setupResult.notifier.successes).toEqual(['inline_manual', 'inline_manual']);
    expect(setupResult.gateway.reportEvents).toEqual([]);

    setupResult.document.change('changed');
    setupResult.host.fireDocumentChange(URI);
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(setupResult.host.lspCalls).toHaveLength(2);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(2);

    setupResult.host.fireCloseDocument(URI);
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(setupResult.host.lspCalls).toHaveLength(3);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(3);

    setupResult.gateway.emitStateChange({
      epoch: setupResult.gateway.status.epoch,
      cause: 'ephemeralCleared',
      revision: setupResult.gateway.status.revision + 1,
    });
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(setupResult.host.lspCalls).toHaveLength(4);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(4);
  });

  it('rechecks warm cache against trust, disable and T3 client compatibility', async () => {
    const setupResult = setup();
    setupResult.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(setupResult.host.lspCalls).toHaveLength(1);

    setupResult.gateway.status = { ...setupResult.gateway.status, trusted: false };
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(setupResult.staticMessages.at(-1)).toMatchObject({ kind: 'error', code: 'untrusted' });
    expect(setupResult.host.lspCalls).toHaveLength(1);

    setupResult.gateway.status = { ...setupResult.gateway.status, trusted: true, enabled: false };
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(setupResult.staticMessages.at(-1)).toMatchObject({
      kind: 'warning',
      code: 'disabled',
      actions: ['configure'],
    });
    expect(setupResult.host.lspCalls).toHaveLength(1);

    setupResult.gateway.status = { ...setupResult.gateway.status, enabled: true };
    setupResult.host.setClient({
      generation: setupResult.host.activeClient!.generation,
      capabilities: { contractVersion: LLM_CONTRACT_VERSION - 1 },
    });
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(setupResult.staticMessages.at(-1)).toMatchObject({
      kind: 'error',
      code: 'llmUnavailable',
    });
    expect(setupResult.host.lspCalls).toHaveLength(1);
  });

  it('clears only Automatic cache entries on snooze and preserves Invoke cache in auto mode', async () => {
    const auto = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    auto.gateway.sendQueue.push(
      { ok: true, text: '$b[1]' },
      { ok: true, text: '$b[1]' },
      { ok: true, text: '$b[1]' },
    );
    expect(
      await auto.controller.provideInlineCompletionItems(
        providerRequest(auto, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    const automaticFirst = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Automatic' }),
    );
    await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
    expect(await automaticFirst).toHaveLength(1);
    expect(auto.host.lspCalls).toHaveLength(2);
    expect(auto.gateway.sendChatCalls).toHaveLength(2);

    auto.snooze.snooze();
    expect(
      await auto.controller.provideInlineCompletionItems(
        providerRequest(auto, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(auto.host.lspCalls).toHaveLength(2);
    expect(auto.gateway.sendChatCalls).toHaveLength(2);

    auto.snooze.cancel();
    const automaticSecond = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Automatic' }),
    );
    await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
    expect(await automaticSecond).toHaveLength(1);
    expect(auto.host.lspCalls).toHaveLength(3);
    expect(auto.gateway.sendChatCalls).toHaveLength(3);
  });

  it('enforces 12 requests per rolling minute, keeps cache hits free and refills after 60s', async () => {
    const setupResult = setup();
    for (let i = 0; i < 13; i++) {
      setupResult.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    }
    for (let i = 0; i < INLINE_MAX_REQUESTS_PER_MINUTE; i++) {
      setupResult.host.moveCursor(pos(0, i));
      expect(
        await setupResult.controller.provideInlineCompletionItems(
          providerRequest(setupResult, { triggerKind: 'Invoke' }),
        ),
        `request ${i}`,
      ).toHaveLength(1);
    }
    expect(setupResult.host.lspCalls).toHaveLength(12);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(12);

    setupResult.host.moveCursor(pos(0, 0));
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(setupResult.host.lspCalls).toHaveLength(12);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(12);
    expect(setupResult.notifier.successes).toHaveLength(13);

    setupResult.host.moveCursor(pos(0, 99));
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(setupResult.staticMessages.at(-1)).toMatchObject({
      kind: 'warning',
      code: 'tooFrequent',
    });
    expect(setupResult.host.lspCalls).toHaveLength(12);
    expect(setupResult.gateway.reportEvents).toEqual([]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    expect(setupResult.host.lspCalls).toHaveLength(13);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(13);
  });

  it('keeps Automatic rate-limit responses silent and does not spend quota before send', async () => {
    const auto = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    for (let i = 0; i < 13; i++) {
      auto.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    }
    for (let i = 0; i < INLINE_MAX_REQUESTS_PER_MINUTE; i++) {
      auto.host.moveCursor(pos(0, i));
      const pending = auto.controller.provideInlineCompletionItems(
        providerRequest(auto, { triggerKind: 'Automatic' }),
      );
      await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
      expect(await pending).toHaveLength(1);
    }
    auto.host.moveCursor(pos(0, 99));
    const throttled = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Automatic' }),
    );
    await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
    expect(await throttled).toEqual([]);
    expect(auto.staticMessages).toEqual([]);
    expect(auto.host.lspCalls).toHaveLength(12);
    expect(auto.gateway.sendChatCalls).toHaveLength(12);

    const aborted = setup();
    for (let i = 0; i < 11; i++) {
      aborted.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
      aborted.host.moveCursor(pos(0, i));
      expect(
        await aborted.controller.provideInlineCompletionItems(
          providerRequest(aborted, { triggerKind: 'Invoke' }),
        ),
      ).toHaveLength(1);
    }
    const pendingLsp = deferred<unknown>();
    aborted.host.lspHandler = () => pendingLsp.promise;
    aborted.host.moveCursor(pos(0, 50));
    const token = tokenSource();
    const cancelled = aborted.controller.provideInlineCompletionItems(
      providerRequest(aborted, { triggerKind: 'Invoke', token }),
    );
    await flush();
    token.cancel();
    expect(await cancelled).toEqual([]);
    aborted.host.lspHandler = (_method, params) =>
      inlineEnvelope(String(params.uri), Number(params.version));
    aborted.gateway.sendQueue.push({ ok: true, text: '$b[1]' }, { ok: true, text: '$b[1]' });
    aborted.host.moveCursor(pos(0, 60));
    expect(
      await aborted.controller.provideInlineCompletionItems(
        providerRequest(aborted, { triggerKind: 'Invoke' }),
      ),
    ).toHaveLength(1);
    aborted.host.moveCursor(pos(0, 70));
    expect(
      await aborted.controller.provideInlineCompletionItems(
        providerRequest(aborted, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(aborted.staticMessages.at(-1)).toMatchObject({ code: 'tooFrequent' });
  });

  it('implements bounded LRU cache and rolling limiter independently', () => {
    const cache = new InlineCache();
    const entry = (index: number) => ({
      uri: index % 2 === 0 ? 'file:///a.p' : 'file:///b.p',
      feature: index % 3 === 0 ? ('inline_auto' as const) : ('inline_manual' as const),
      triggerKind: index % 4 === 0 ? ('Automatic' as const) : ('Invoke' as const),
      instance: {},
      version: 1,
      eol: '\n' as const,
      text: `x${index}`,
    });
    for (let i = 0; i < 20; i++) cache.set(`k${i}`, entry(i));
    expect(cache.size).toBe(20);
    expect(cache.get('k0')?.text).toBe('x0');
    cache.set('k20', entry(20));
    expect(cache.size).toBe(20);
    expect(cache.get('k0')?.text).toBe('x0');
    expect(cache.get('k1')).toBeUndefined();
    expect(cache.get('k20')?.text).toBe('x20');
    cache.clearAutomatic();
    expect(cache.get('k0')).toBeUndefined();
    expect(cache.get('k4')).toBeUndefined();
    cache.clearUri('file:///b.p');
    expect(cache.size).toBe(5);
    cache.set('only', entry(2));
    cache.clear();
    expect(cache.size).toBe(0);

    const limiter = new InlineRateLimiter();
    for (let i = 0; i < 12; i++) {
      expect(limiter.canRequest(1000)).toBe(true);
      limiter.record(1000);
    }
    expect(limiter.canRequest(1000)).toBe(false);
    expect(limiter.canRequest(60_999)).toBe(false);
    expect(limiter.canRequest(61_000)).toBe(true);
    limiter.reset();
    expect(limiter.canRequest(61_000)).toBe(true);
  });
});

describe('llm inline provider: final recheck, stale results and dispose', () => {
  it('discards results when document version, cursor or selectedCompletionInfo changes before return', async () => {
    const mutations: Array<{ name: string; mutate: (s: Setup) => void; undo: (s: Setup) => void }> = [
      {
        name: 'version',
        mutate: (s) => s.document.change('changed'),
        undo: () => undefined,
      },
      {
        name: 'cursor',
        mutate: (s) => s.host.moveCursor(pos(0, 0)),
        undo: (s) => s.host.moveCursor(pos(3, 8)),
      },
      {
        name: 'selectedCompletionInfo',
        mutate: (s) => s.host.setSelectedCompletionInfo({ text: 'x', range: zeroRange(pos(3, 8)) }),
        undo: (s) => s.host.setSelectedCompletionInfo(undefined),
      },
    ];
    for (const testCase of mutations) {
      const setupResult = setup();
      const sendDeferred = deferred<SendResult>();
      setupResult.gateway.sendQueue.push(() => sendDeferred.promise, { ok: true, text: '$b[1]' });
      const pending = setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      );
      await flush();
      expect(setupResult.gateway.sendChatCalls, testCase.name).toHaveLength(1);
      testCase.mutate(setupResult);
      sendDeferred.resolve({ ok: true, text: '$b[1]' });
      expect(await pending, testCase.name).toEqual([]);
      expect(setupResult.notifier.successes, testCase.name).toEqual([]);
      expect(setupResult.staticMessages, testCase.name).toEqual([]);
      expect(setupResult.gateway.reportEvents, testCase.name).toEqual([]);
      testCase.undo(setupResult);
      expect(
        await setupResult.controller.provideInlineCompletionItems(
          providerRequest(setupResult, { triggerKind: 'Invoke' }),
        ),
        `${testCase.name} retry`,
      ).toHaveLength(1);
      expect(setupResult.gateway.sendChatCalls, testCase.name).toHaveLength(2);
    }
  });

  it('aborts in-flight sends on cancellation/events and discards late results without success/cache', async () => {
    const events: Array<[string, (s: Setup, token: CancelSource) => void]> = [
      ['token', (_s, token) => token.cancel()],
      ['document', (s) => s.host.fireDocumentChange(URI)],
      ['selection', (s) => s.host.fireSelectionChange()],
      ['editor', (s) => s.host.fireActiveEditorChange()],
      ['blur', (s) => s.host.fireWindowFocus(false)],
      ['state', (s) => s.gateway.emitStateChange({ epoch: 2, cause: 'trust', revision: 2 })],
    ];
    for (const [name, trigger] of events) {
      const setupResult = setup();
      const sendDeferred = deferred<SendResult>();
      setupResult.gateway.sendQueue.push(() => sendDeferred.promise);
      const token = tokenSource();
      const pending = setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke', token }),
      );
      await flush();
      expect(setupResult.gateway.sendChatCalls, name).toHaveLength(1);
      const signal = setupResult.gateway.sendChatCalls[0]!.signal!;
      expect(signal.aborted, name).toBe(false);
      trigger(setupResult, token);
      expect(await pending, name).toEqual([]);
      expect(signal.aborted, name).toBe(true);
      sendDeferred.resolve({ ok: true, text: '$b[1]' });
      await flush();
      expect(setupResult.notifier.successes, name).toEqual([]);
      expect(setupResult.notifier.errors, name).toEqual([]);
      expect(setupResult.staticMessages, name).toEqual([]);
      expect(setupResult.gateway.reportEvents, name).toEqual([]);
    }
  });

  it('discards results when a final recheck emits a state change without routing an error', async () => {
    const setupResult = setup();
    let rechecks = 0;
    setupResult.gateway.recheckImpl = () => {
      rechecks += 1;
      if (rechecks === 5) {
        setupResult.gateway.status = makeStatus({ trusted: false, epoch: 2, revision: 2 });
        setupResult.gateway.emitStateChange({ epoch: 2, cause: 'trust', revision: 2 });
      }
      return setupResult.gateway.status;
    };
    setupResult.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(rechecks).toBeGreaterThanOrEqual(5);
    expect(setupResult.host.lspCalls).toHaveLength(1);
    expect(setupResult.gateway.sendChatCalls).toHaveLength(1);
    expect(setupResult.notifier.successes).toEqual([]);
    expect(setupResult.notifier.errors).toEqual([]);
    expect(setupResult.staticMessages).toEqual([]);
    expect(setupResult.gateway.reportEvents).toEqual([]);
  });

  it('disposes timers, abort, listeners and cache and ignores later calls', async () => {
    const setupResult = setup();
    const deferredLsp = deferred<unknown>();
    setupResult.host.lspHandler = () => deferredLsp.promise;
    const pending = setupResult.controller.provideInlineCompletionItems(
      providerRequest(setupResult, { triggerKind: 'Invoke' }),
    );
    await flush();
    const token = setupResult.host.lspCalls[0]!.options.token;
    setupResult.controller.dispose();
    expect(await pending).toEqual([]);
    expect(token.isCancellationRequested).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(setupResult.host.listeners.document.size).toBe(0);
    expect(setupResult.host.listeners.close.size).toBe(0);
    expect(setupResult.host.listeners.selection.size).toBe(0);
    expect(setupResult.host.listeners.editor.size).toBe(0);
    expect(setupResult.host.listeners.focus.size).toBe(0);
    expect(setupResult.host.listeners.client.size).toBe(0);
    expect(setupResult.gateway.stateListeners.size).toBe(0);
    setupResult.host.lspHandler = () => inlineEnvelope(URI, 1);
    expect(
      await setupResult.controller.provideInlineCompletionItems(
        providerRequest(setupResult, { triggerKind: 'Invoke' }),
      ),
    ).toEqual([]);
    expect(setupResult.host.lspCalls).toHaveLength(1);
  });
});

describe('llm inline provider: adapter and wiring guards', () => {
  it('keeps provider pure modules free of vscode, network, storage and edit APIs', () => {
    const dir = path.resolve(__dirname, '../packages/extension/src/llm/inline/provider');
    const files = fs.readdirSync(dir).filter((file) => file.endsWith('.ts') && file !== 'vscodeInlineAdapter.ts');
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(source, file).not.toMatch(/from ['"]vscode['"]/);
      expect(source, file).not.toMatch(/node:(?:fs|http|https|net|tls|child_process)/);
      expect(source, file).not.toMatch(/SecretStorage|WorkspaceEdit|globalState|workspaceState|vscode\.lm/);
      expect(source, file).not.toMatch(/from ['"][^'"]*\/llm\/core|httpJson/);
      expect(source, file).not.toMatch(/\bfetch\s*\(/);
    }
  });

  it('registers only the inline provider with exact selector and minimal item mapping', () => {
    const adapter = fs.readFileSync(
      path.resolve(__dirname, '../packages/extension/src/llm/inline/provider/vscodeInlineAdapter.ts'),
      'utf8',
    );
    expect(adapter).toContain('registerInlineCompletionItemProvider');
    expect(adapter).toContain("{ scheme: 'file', language: 'parser3' }");
    expect(adapter).toContain("{ scheme: 'untitled', language: 'parser3' }");
    expect(adapter).toContain('new vscode.InlineCompletionItem(');
    expect(adapter).toContain('toVscodeRange(item.range)');
    expect(adapter).toContain('linkInlineCancellation');
    expect(adapter).toContain('vscode.CancellationTokenSource');
    expect(adapter).not.toMatch(/filterText|suppressSuggestions|vscode\.lm\b|WorkspaceEdit|SecretStorage|globalState|workspaceState|getConfiguration/);
    const extension = fs.readFileSync(
      path.resolve(__dirname, '../packages/extension/src/extension.ts'),
      'utf8',
    );
    expect(extension).toContain('registerInlineProvider');
    expect(extension.indexOf('llmInline?.dispose()')).toBeLessThan(
      extension.indexOf('llmUiRuntime?.dispose()'),
    );
  });
});
describe('llm inline provider: snooze in-flight automatic', () => {
  it('cancels an in-flight Automatic send on snooze and aborts its signal', async () => {
    const auto = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    const sendDeferred = deferred<SendResult>();
    auto.gateway.sendChatImpl = () => sendDeferred.promise;
    const pending = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Automatic' }),
    );
    await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
    await flush();
    expect(auto.gateway.sendChatCalls).toHaveLength(1);
    const signal = auto.gateway.sendChatCalls[0]!.signal!;
    auto.snooze.snooze();
    expect(await pending).toEqual([]);
    expect(signal.aborted).toBe(true);
    sendDeferred.resolve({ ok: true, text: '$b[1]' });
    await flush();
    expect(auto.notifier.successes).toEqual([]);
    expect(auto.gateway.reportEvents).toEqual([]);
    expect(auto.staticMessages).toEqual([]);
    auto.snooze.cancel();
    await vi.advanceTimersByTimeAsync(1000);
    expect(auto.host.lspCalls).toHaveLength(1);
  });
});


describe('llm inline provider: untitled effective-off preflight and extra rate/snooze/schema checks', () => {
  it('does not bypass preflight errors for untitled when requested auto is effective off', async () => {
    const cases: Array<{
      overrides: Partial<Status>;
      expected: { kind: string; code: StaticMessageCode; actions?: readonly string[] };
    }> = [
      { overrides: { enabled: false }, expected: { kind: 'warning', code: 'disabled', actions: ['configure'] } },
      { overrides: { trusted: false }, expected: { kind: 'error', code: 'untrusted' } },
      { overrides: { configError: { code: 'connectionInvalid' } }, expected: { kind: 'error', code: 'configError' } },
      {
        overrides: { consent: { endpoint: false, inlineAuto: false, localDiscovery: false } },
        expected: { kind: 'warning', code: 'consentRequired' },
      },
    ];
    for (const testCase of cases) {
      const manual = setup({
        uri: UNTITLED_URI,
        status: {
          inlineMode: 'auto',
          effectiveInlineMode: 'off',
          ...testCase.overrides,
        },
        settings: { inlineMode: 'auto' },
      });
      expect(
        await manual.controller.provideInlineCompletionItems(
          providerRequest(manual, { triggerKind: 'Invoke' }),
        ),
        testCase.expected.code,
      ).toEqual([]);
      expect(manual.staticMessages, testCase.expected.code).toEqual([
        { ...testCase.expected, actions: testCase.expected.actions },
      ]);
      expect(manual.host.lspCalls, testCase.expected.code).toHaveLength(0);

      const automatic = setup({
        uri: UNTITLED_URI,
        status: {
          inlineMode: 'auto',
          effectiveInlineMode: 'off',
          ...testCase.overrides,
        },
        settings: { inlineMode: 'auto' },
      });
      expect(
        await automatic.controller.provideInlineCompletionItems(
          providerRequest(automatic, { triggerKind: 'Automatic' }),
        ),
      ).toEqual([]);
      expect(automatic.staticMessages).toEqual([]);
    }
  });

  it('checks rate limit after Automatic debounce so a freed slot is usable', async () => {
    vi.setSystemTime(0);
    const auto = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    for (let i = 0; i < 13; i++) {
      auto.gateway.sendQueue.push({ ok: true, text: '$b[1]' });
    }
    for (let i = 0; i < INLINE_MAX_REQUESTS_PER_MINUTE; i++) {
      auto.host.moveCursor(pos(0, i));
      const pending = auto.controller.provideInlineCompletionItems(
        providerRequest(auto, { triggerKind: 'Automatic' }),
      );
      await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
      expect(await pending).toHaveLength(1);
    }
    expect(auto.host.lspCalls).toHaveLength(12);
    await vi.advanceTimersByTimeAsync(60_000 - 3600);
    auto.host.moveCursor(pos(0, 99));
    const pending = auto.controller.provideInlineCompletionItems(
      providerRequest(auto, { triggerKind: 'Automatic' }),
    );
    await vi.advanceTimersByTimeAsync(INLINE_AUTO_DEBOUNCE_MS);
    expect(await pending).toHaveLength(1);
    expect(auto.host.lspCalls).toHaveLength(13);
    expect(auto.gateway.sendChatCalls).toHaveLength(13);
  });

  it('does not perform gateway or T3 work when snooze is cancelled without a call', async () => {
    const auto = setup({
      status: {
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
        consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
      },
      settings: { inlineMode: 'auto' },
    });
    const rechecks = auto.gateway.recheckCalls;
    auto.snooze.snooze();
    auto.snooze.cancel();
    await flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(auto.host.lspCalls).toHaveLength(0);
    expect(auto.gateway.prepareCalls).toHaveLength(0);
    expect(auto.gateway.sendChatCalls).toHaveLength(0);
    expect(auto.gateway.recheckCalls).toBe(rechecks);
    expect(auto.staticMessages).toEqual([]);
    expect(auto.notifier.errors).toEqual([]);
  });

  it('keeps reportEvent payloads within the closed schema and drops unknown/raw fields', () => {
    const hostile = sanitizeReportEvent({
      event: 'inline_error',
      feature: 'inline_manual',
      status: 'error',
      code: 'not-a-closed-code',
      raw: 'SENTINEL_RAW_PAYLOAD',
    } as never);
    expect(hostile).toBeDefined();
    expect(hostile?.code).toBeUndefined();
    expect(JSON.stringify(hostile)).not.toContain('SENTINEL_RAW_PAYLOAD');

    const setupResult = setup();
    setupResult.host.lspHandler = () => ({
      contractVersion: LLM_CONTRACT_VERSION,
      ok: false,
      reason: 'invalidParams',
    });
    return setupResult.controller
      .provideInlineCompletionItems(providerRequest(setupResult, { triggerKind: 'Invoke' }))
      .then(() => {
        expect(setupResult.gateway.reportEvents).toHaveLength(1);
        const event = setupResult.gateway.reportEvents[0]!;
        expect(sanitizeReportEvent(event)).toEqual(event);
        expect(event).toEqual({
          event: 'inline_error',
          feature: 'inline_manual',
          status: 'error',
          code: 'invalidParams',
        });
      });
  });
});
