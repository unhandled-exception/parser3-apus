import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FIX_RULE_IDS,
  LLM_CONTRACT_VERSION,
  LLM_METHODS,
  LLM_UNSUPPORTED_CONTRACT_VERSION_CODE,
  PARSER_SYNTAX_CODES,
  type ChatParts,
  type ContextItem,
  type EndpointConsentDescriptor,
  type LlmCapabilities,
  type ReportEvent,
  type SendResult,
  type Status,
} from '@parser3-apus/llm-contract';
import {
  APPLY_COMMAND,
  DISCARD_COMMAND,
  HAS_PREVIEW_CONTEXT,
  createEditPipeline,
  docsAssembly,
  type ActivePipelineClient,
  type DocsProbeCurrent,
  type EditFeatureAdapter,
  type EditRunResult,
  type EditTemplates,
  type ExtractResult,
  type OpenPipelineDocument,
  type PipelineCancellationToken,
  type PipelineGateway,
  type PipelineHost,
  type PipelineMessageOptions,
  type PipelinePreviewDiff,
  type PipelineProgress,
  type PipelineProgressOptions,
  type PipelineQuickPickItem,
  type PipelineQuickPickOptions,
  type PipelineRequestOptions,
  type PipelineTextEdit,
  type RetryIssue,
} from '../packages/extension/src/llm/pipeline';
import {
  createCancellationTokenSource as createCancelSource,
  linkCancellation,
} from '../packages/extension/src/llm/pipeline/cancellation';
import { sanitizeReportEvent } from '../packages/extension/src/llm/gateway/logging';
import type { DisposableLike, StaticMessageCode } from '../packages/extension/src/llm/ui';

const SOURCE_URI = 'file:///workspace/src/app.p';
const SOURCE_TEXT = '@CLASS\nDemo\n@run[a]\n  $result[1]\n';

interface FakeDocument {
  readonly uri: string;
  version: number;
  readonly instance: object;
  text: string;
}

function position(line: number, character: number) {
  return { line, character };
}

function range(
  startLine: number,
  startCharacter: number,
  endLine: number,
  endCharacter: number,
) {
  return {
    start: position(startLine, startCharacter),
    end: position(endLine, endCharacter),
  };
}

function capabilities(overrides: Partial<LlmCapabilities> = {}): LlmCapabilities {
  return {
    contractVersion: LLM_CONTRACT_VERSION,
    fixWithAi: {
      ruleIds: [...FIX_RULE_IDS],
      parserSyntaxCodes: [...PARSER_SYNTAX_CODES],
    },
    ...overrides,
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
    inlineMode: 'off',
    effectiveInlineMode: 'off',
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

function consentDescriptor(): EndpointConsentDescriptor {
  const op = {
    operation: 'chat' as const,
    method: 'POST' as const,
    pathname: '/v1/chat/completions',
    url: 'http://127.0.0.1:11434/v1/chat/completions',
  };
  return {
    kind: 'endpoint',
    provider: 'openaiCompatible',
    serviceBase: 'http://127.0.0.1:11434/',
    origin: 'http://127.0.0.1:11434',
    basePath: '/',
    isLoopback: true,
    operations: [op],
    features: [
      {
        feature: 'docs',
        requiredCategories: ['current_code', 'semantic_context'],
        operations: ['chat'],
      },
    ],
    policyVersion: 1,
    hostKey: 'local',
    hostLocation: { kind: 'local' },
    workspaceId: 'ws',
    connectionId: 'conn-1',
    protocol: 'openaiChatCompletions',
    allowedOperations: [op],
    allowedFeatures: ['docs', 'fix'],
    allowedCategories: ['current_code', 'semantic_context', 'diagnostics', 'file_paths'],
  };
}

type PreparedMeta = { readonly id: string; readonly label: ContextItem['label']; readonly category: ContextItem['category'] };

class FakePipelineGateway implements PipelineGateway {
  status: Status = makeStatus();
  settings = {
    enabled: true,
    connections: [],
    activeConnection: 'conn-1',
    provider: 'openaiCompatible' as const,
    baseUrl: 'http://127.0.0.1:11434/',
    model: 'test-model',
    language: 'en' as const,
    exclude: [] as string[],
    inlineMode: 'off' as const,
  };
  readonly events: string[];
  readonly stateListeners = new Set<(change: { epoch: number; cause: string; revision: number }) => void>();
  readonly prepareCalls: Array<{ feature: string; items: readonly ContextItem[]; flags?: unknown }> = [];
  readonly sendCalls: Array<{ handle: unknown; parts: ChatParts; signal?: AbortSignal }> = [];
  readonly reportCalls: ReportEvent[] = [];
  readonly tokens = new Map<string, { uri: string; version: number; consumed: boolean }>();
  readonly discarded: string[] = [];
  readonly consumed: string[] = [];
  readonly peekCalls: string[] = [];
  prepareResults = new Map<string, readonly PreparedMeta[]>();
  preparedMeta: readonly PreparedMeta[] | undefined;
  prepareError: { ok: false; code: string } | undefined;
  sendQueue: Array<SendResult | ((signal?: AbortSignal) => Promise<SendResult>)> = [];
  nextToken = 1;

  constructor(events: string[]) {
    this.events = events;
  }

  onStateChange(listener: (change: { epoch: number; cause: string; revision: number }) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  emitState(change: { epoch?: number; cause?: string; revision?: number } = {}): void {
    if (change.epoch !== undefined) this.status = { ...this.status, epoch: change.epoch };
    if (change.revision !== undefined) this.status = { ...this.status, revision: change.revision };
    for (const listener of [...this.stateListeners]) {
      listener({
        epoch: change.epoch ?? this.status.epoch,
        cause: change.cause ?? 'external',
        revision: change.revision ?? this.status.revision,
      });
    }
  }

  recheckState(): Status {
    this.events.push('recheck');
    return this.status;
  }

  getStatus(): Status {
    return this.status;
  }

  readSettings() {
    return {
      ...this.settings,
      connections: [...this.settings.connections],
      exclude: [...this.settings.exclude],
    };
  }

  prepareContext(
    feature: string,
    _current: { uri: string; version: number },
    items: readonly ContextItem[],
    flags?: Readonly<Record<string, boolean>>,
  ): { ok: true; handle: unknown } | { ok: false; code: string } {
    this.events.push('prepareContext');
    this.prepareCalls.push({ feature, items, flags });
    if (this.prepareError) return this.prepareError;
    const handle = { id: `handle-${this.prepareCalls.length}` };
    if (this.preparedMeta !== undefined) {
      this.prepareResults.set(handle.id, this.preparedMeta);
    } else if (!this.prepareResults.has(handle.id)) {
      this.prepareResults.set(
        handle.id,
        items.map((item) => ({ id: item.id, label: item.label, category: item.category })),
      );
    }
    return { ok: true, handle };
  }

  preparedItems(handle: unknown): readonly PreparedMeta[] {
    const id = (handle as { id?: string })?.id ?? '';
    return this.prepareResults.get(id) ?? this.preparedMeta ?? [];
  }

  async sendChat(handle: unknown, parts: ChatParts, options?: { signal?: AbortSignal }): Promise<SendResult> {
    this.sendCalls.push({ handle, parts, signal: options?.signal });
    this.events.push('sendChat');
    const next = this.sendQueue.shift();
    if (!next) return { ok: false, code: 'endpointError' } as never;
    if (typeof next === 'function') return next(options?.signal);
    if (next.ok) {
      const token = `op-${this.nextToken++}`;
      this.tokens.set(token, { uri: SOURCE_URI, version: 1, consumed: false });
      return { ...next, operationToken: token as never };
    }
    return next;
  }

  peekOperation(token: string): boolean {
    this.peekCalls.push(token);
    const entry = this.tokens.get(token);
    return Boolean(entry && !entry.consumed);
  }

  discardOperation(token: string): void {
    this.discarded.push(token);
    this.tokens.delete(token);
  }

  consumeOperation(token: string, target: { uri: string; version: number }): { ok: true } | { ok: false; code: string } {
    const entry = this.tokens.get(token);
    if (!entry || entry.consumed || entry.uri !== target.uri || entry.version !== target.version) {
      this.tokens.delete(token);
      return { ok: false, code: 'operationInvalid' };
    }
    entry.consumed = true;
    this.tokens.delete(token);
    this.consumed.push(token);
    return { ok: true };
  }

  reportEvent(event: ReportEvent): void {
    this.reportCalls.push(event);
  }
}

class FakePipelineHost implements PipelineHost {
  readonly events: string[];
  documents = new Map<string, FakeDocument>();
  provider?: (uri: string) => string;
  readonly previewDiffs: PipelinePreviewDiff[] = [];
  readonly closedPreviews: PipelinePreviewDiff[] = [];
  readonly appliedEdits: PipelineTextEdit[] = [];
  readonly messages: Array<{ kind: string; message: string; options?: PipelineMessageOptions }> = [];
  readonly contexts = new Map<string, unknown>();
  readonly commands = new Map<string, (...args: unknown[]) => unknown>();
  readonly listeners = {
    change: new Set<(uri: string) => void>(),
    close: new Set<(uri: string) => void>(),
    closeTab: new Set<(sessionId: string) => void>(),
    client: new Set<() => void>(),
  };
  readonly lspCalls: Array<{ method: string; params: Record<string, unknown>; options: PipelineRequestOptions }> = [];
  activeClient: ActivePipelineClient | undefined = {
    generation: 1,
    capabilities: capabilities(),
  };
  lspHandler: (
    method: string,
    params: Record<string, unknown>,
    options: PipelineRequestOptions,
  ) => unknown | Promise<unknown> = () => ({});
  applyHandler: (edit: PipelineTextEdit) => boolean | Promise<boolean> = () => true;
  messageHandler: (
    kind: string,
    message: string,
    options?: PipelineMessageOptions,
  ) => string | undefined | Promise<string | undefined> = () => undefined;
  quickPickHandler: <T>(items: readonly PipelineQuickPickItem<T>[]) => T | undefined = () => undefined;
  openDiffHandler?: (preview: PipelinePreviewDiff) => void | Promise<void>;
  openFailure = false;
  nowValue = 1000;
  timers: Array<{ id: number; at: number; fn: () => void }> = [];
  timerId = 0;
  randomId = 0;
  generation = 1;

  constructor(events: string[]) {
    this.events = events;
  }

  withProgress<T>(
    options: PipelineProgressOptions,
    task: (progress: PipelineProgress, token: PipelineCancellationToken) => Promise<T>,
  ): Promise<T> {
    this.events.push(`progress:${options.title}`);
    const source = createCancelSource();
    return task({ report: (value) => this.events.push(`progressMessage:${value.message ?? ''}`) }, source.token);
  }

  registerPreviewProvider(provider: (uri: string) => string): DisposableLike {
    this.provider = provider;
    return { dispose: () => { if (this.provider === provider) this.provider = undefined; } };
  }

  previewContent(uri: string): string {
    return this.provider?.(uri) ?? '';
  }

  async openPreviewDiff(preview: PipelinePreviewDiff): Promise<void> {
    this.events.push(`openPreviewDiff:${preview.sessionId}`);
    if (this.openFailure) throw new Error('diff failed');
    this.previewDiffs.push(preview);
    if (this.openDiffHandler) await this.openDiffHandler(preview);
  }

  async closePreview(preview: PipelinePreviewDiff): Promise<void> {
    this.events.push(`closePreview:${preview.sessionId}`);
    this.closedPreviews.push(preview);
  }

  getOpenDocument(uri: string): OpenPipelineDocument | undefined {
    const doc = this.documents.get(uri);
    if (!doc) return undefined;
    return {
      uri: doc.uri,
      version: doc.version,
      instance: doc.instance,
      getText: () => doc.text,
    };
  }

  async applyEdit(edit: PipelineTextEdit): Promise<boolean> {
    this.events.push('applyEdit');
    this.appliedEdits.push(edit);
    return this.applyHandler(edit);
  }

  showMessage(
    kind: 'info' | 'warning' | 'error',
    message: string,
    options?: PipelineMessageOptions,
  ): Promise<string | undefined> {
    this.events.push(`message:${kind}:${message}`);
    this.messages.push({ kind, message, options });
    return Promise.resolve(this.messageHandler(kind, message, options));
  }

  async showQuickPick<T>(
    items: readonly PipelineQuickPickItem<T>[],
    _options?: PipelineQuickPickOptions,
  ): Promise<T | undefined> {
    return this.quickPickHandler(items);
  }

  async executeCommand(commandId: string): Promise<unknown> {
    return this.commands.get(commandId)?.();
  }

  registerCommand(commandId: string, handler: (...args: unknown[]) => unknown): DisposableLike {
    this.commands.set(commandId, handler);
    return { dispose: () => this.commands.delete(commandId) };
  }

  setContext(key: string, value: unknown): void {
    this.contexts.set(key, value);
  }

  onDidChangeDocument(listener: (uri: string) => void): DisposableLike {
    this.listeners.change.add(listener);
    return { dispose: () => this.listeners.change.delete(listener) };
  }

  onDidCloseDocument(listener: (uri: string) => void): DisposableLike {
    this.listeners.close.add(listener);
    return { dispose: () => this.listeners.close.delete(listener) };
  }

  onDidClosePreviewTab(listener: (sessionId: string) => void): DisposableLike {
    this.listeners.closeTab.add(listener);
    return { dispose: () => this.listeners.closeTab.delete(listener) };
  }

  onDidChangeClient(listener: () => void): DisposableLike {
    this.listeners.client.add(listener);
    return { dispose: () => this.listeners.client.delete(listener) };
  }

  emitClientChange(): void {
    for (const listener of [...this.listeners.client]) listener();
  }

  getActiveClient(): ActivePipelineClient | undefined {
    return this.activeClient;
  }

  requestLsp(
    method: string,
    params: Record<string, unknown>,
    options: PipelineRequestOptions,
  ): Promise<unknown> {
    this.events.push(`lsp:${method}`);
    this.lspCalls.push({ method, params, options });
    return Promise.resolve(this.lspHandler(method, params, options));
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.timerId;
    this.timers.push({ id, at: this.nowValue + ms, fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((timer) => timer.id !== handle);
  }

  advance(ms: number): void {
    this.nowValue += ms;
    const due = this.timers.filter((timer) => timer.at <= this.nowValue).sort((a, b) => a.at - b.at);
    this.timers = this.timers.filter((timer) => timer.at > this.nowValue);
    for (const timer of due) timer.fn();
  }

  now(): number {
    return this.nowValue;
  }

  cryptoRandomId(): string {
    this.randomId += 1;
    return `session-${this.randomId}`;
  }

  emitChange(uri: string): void {
    for (const listener of [...this.listeners.change]) listener(uri);
  }

  emitClose(uri: string): void {
    for (const listener of [...this.listeners.close]) listener(uri);
  }

  emitCloseTab(sessionId: string): void {
    for (const listener of [...this.listeners.closeTab]) listener(sessionId);
  }
}

function setup(options: { withDocument?: boolean; withClient?: boolean } = {}) {
  const events: string[] = [];
  const gateway = new FakePipelineGateway(events);
  const host = new FakePipelineHost(events);
  if (options.withDocument !== false) {
    host.documents.set(SOURCE_URI, {
      uri: SOURCE_URI,
      version: 1,
      instance: {},
      text: SOURCE_TEXT,
    });
  }
  if (options.withClient === false) host.activeClient = undefined;
  const staticMessages: Array<{ kind: string; code: string; actions?: readonly string[] }> = [];
  const notifierErrors: unknown[] = [];
  const notifierSuccesses: string[] = [];
  const pipeline = createEditPipeline({
    gateway,
    notifier: {
      reportError: (dto, opts) => {
        notifierErrors.push({ dto, opts });
      },
      reportSuccess: (feature) => {
        notifierSuccesses.push(feature);
      },
      reset: () => undefined,
    },
    showStaticMessage: (kind, code, actions) => {
      staticMessages.push({ kind, code, actions });
      events.push(`static:${code}`);
    },
    host,
  });
  return { events, gateway, host, pipeline, staticMessages, notifierErrors, notifierSuccesses };
}

function envelope<T>(uri: string, version: number, result: T) {
  return { contractVersion: LLM_CONTRACT_VERSION, ok: true, uri, version, result };
}

function errorEnvelope(uri: string, version: number, reason: string, extra: Record<string, unknown> = {}) {
  return {
    contractVersion: LLM_CONTRACT_VERSION,
    ok: false,
    reason,
    uri,
    version,
    ...extra,
  };
}

function docsContextEnvelope(uri = SOURCE_URI, version = 1) {
  const items: ContextItem[] = [
    {
      id: 'target_signature',
      label: 'target_signature',
      source: 'workspace',
      uri,
      range: range(2, 0, 2, 7),
      text: '@run[a]',
      category: 'current_code',
    },
    {
      id: 'file_path',
      label: 'file_path',
      source: 'workspace',
      uri,
      text: 'src/app.p',
      category: 'file_paths',
    },
  ];
  return envelope(uri, version, {
    target: {
      kind: 'method',
      symbolName: 'run',
      className: 'Demo',
      symbolRange: range(2, 0, 4, 0),
      anchor: {
        mode: 'insertAfterSignature',
        editRange: range(3, 0, 3, 0),
        lineEnding: '\n',
        prefix: '',
        suffix: '\n',
      },
    },
    items,
    totalChars: items.reduce((sum, item) => sum + item.text.length, 0),
  });
}

function fixContextEnvelope(kind: 'docsBlock' | 'method' = 'docsBlock', uri = SOURCE_URI, version = 1) {
  const items: ContextItem[] = [
    {
      id: 'diagnostic',
      label: 'diagnostic',
      source: 'workspace',
      uri,
      range: range(3, 3, 3, 9),
      text: 'method-doc-args: bad',
      category: 'diagnostics',
    },
    {
      id: 'file_path',
      label: 'file_path',
      source: 'workspace',
      uri,
      text: 'src/app.p',
      category: 'file_paths',
    },
  ];
  const target =
    kind === 'docsBlock'
      ? {
          kind: 'docsBlock',
          symbolRange: range(2, 0, 5, 0),
          allowedEditRange: range(3, 0, 4, 0),
          targetDiagnosticRange: range(3, 3, 3, 9),
          editableMode: 'docsOnly',
          docAnchor: {
            mode: 'replaceExistingDocs',
            editRange: range(3, 0, 4, 0),
            lineEnding: '\n',
            prefix: '',
            suffix: '\n',
          },
        }
      : {
          kind: 'method',
          symbolRange: range(2, 0, 5, 0),
          allowedEditRange: range(3, 0, 4, 0),
          targetDiagnosticRange: range(3, 3, 3, 9),
          editableMode: 'minimalRange',
        };
  return envelope(uri, version, {
    target,
    items,
    totalChars: items.reduce((sum, item) => sum + item.text.length, 0),
  });
}

function validateDocsResult(valid = true, errors: unknown[] = []) {
  return { valid, errors, errorsTruncated: false };
}

function validateDocsEditResult(valid = true, errors: unknown[] = []) {
  return {
    valid,
    errors,
    errorsTruncated: false,
    summary: { parseErrors: 0, introducedDiagnostics: 0 },
  };
}

function validateCandidateResult(valid = true, errors: unknown[] = []) {
  return {
    valid,
    errors,
    errorsTruncated: false,
    summary: { parseErrors: 0, introducedDiagnostics: 0, targetResolved: valid },
  };
}

function makeDocsAdapter(overrides: Partial<EditFeatureAdapter> = {}): EditFeatureAdapter {
  const templates: EditTemplates = { system: 'Generate Parser3 ## docs.', user: 'Context sources follow.' };
  const calls: Array<{ input: unknown; text: string; meta: unknown }> = [];
  const adapter: EditFeatureAdapter = {
    feature: 'docs',
    buildTemplates(input) {
      calls.push({ input, text: '', meta: undefined });
      return templates;
    },
    extract(responseText, meta): ExtractResult {
      calls.push({ input: undefined, text: responseText, meta });
      return { ok: true, text: '## Summary.\n## a — param.' };
    },
    ...overrides,
  };
  return adapter;
}

function makeFixAdapter(kind: 'docsBlock' | 'method' = 'docsBlock', overrides: Partial<EditFeatureAdapter> = {}): EditFeatureAdapter {
  return {
    feature: 'fix',
    buildTemplates: () => ({ system: 'Fix Parser3 code.', user: 'Context follows.' }),
    extract: () =>
      kind === 'docsBlock'
        ? { ok: true, text: '## Summary.\n## a — param.' }
        : { ok: true, text: '  $result[2]' },
    ...overrides,
  };
}

function installHappyLsp(
  host: FakePipelineHost,
  methods: Record<string, unknown[] | unknown | ((params: Record<string, unknown>) => unknown)>,
): void {
  host.lspHandler = (method, params) => {
    const value = methods[method];
    if (typeof value === 'function') return (value as (params: Record<string, unknown>) => unknown)(params);
    if (Array.isArray(value)) {
      return value.length > 1 ? value.shift() : value[0];
    }
    return value;
  };
}

function docsLspHandlers() {
  return {
    [LLM_METHODS.docsContext]: [docsContextEnvelope()],
    [LLM_METHODS.validateDocs]: [envelope(SOURCE_URI, 1, validateDocsResult())],
    [LLM_METHODS.validateDocsEdit]: [envelope(SOURCE_URI, 1, validateDocsEditResult())],
  };
}

function fixLspHandlers(kind: 'docsBlock' | 'method' = 'docsBlock') {
  return {
    [LLM_METHODS.fixContext]: [fixContextEnvelope(kind)],
    [LLM_METHODS.validateCandidateEdit]: [envelope(SOURCE_URI, 1, validateCandidateResult())],
  };
}

function okSend(text = '## Summary.\n## a — param.'): SendResult {
  return { ok: true, text };
}

function runWithTimeout<T>(promise: Promise<T>, host: FakePipelineHost) {
  return { promise, host };
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe('llm pipeline: gates and docs trigger probe', () => {
  it('computes cheap gates without T3 calls and validates capabilities per generation', () => {
    const { gateway, host, pipeline, events } = setup();
    expect(pipeline.getDocsGate()).toMatchObject({
      ok: true,
      enabled: true,
      trusted: true,
      configOk: true,
      clientGeneration: 1,
      contractVersion: LLM_CONTRACT_VERSION,
      fixWithAiValid: true,
      fixRuleIds: [...FIX_RULE_IDS],
      parserSyntaxCodes: [...PARSER_SYNTAX_CODES],
    });
    expect(pipeline.getFixGate().ok).toBe(true);
    expect(host.lspCalls).toHaveLength(0);
    expect(events.filter((event) => event.startsWith('lsp:'))).toHaveLength(0);

    gateway.status = makeStatus({ trusted: false });
    expect(pipeline.getDocsGate()).toMatchObject({ ok: false, trusted: false, reason: 'untrusted' });
    gateway.status = makeStatus({ enabled: false });
    expect(pipeline.getDocsGate()).toMatchObject({ ok: false, enabled: false, reason: 'disabled' });
    gateway.status = makeStatus({ configError: { code: 'excludeInvalid' } });
    expect(pipeline.getDocsGate()).toMatchObject({ ok: false, configOk: false, reason: 'configError' });
    gateway.status = makeStatus({ modelEmpty: true });
    expect(pipeline.getDocsGate()).toMatchObject({ ok: false, reason: 'modelRequired' });

    gateway.status = makeStatus();
    host.activeClient = { generation: 2, capabilities: { ...capabilities(), contractVersion: 2 } };
    expect(pipeline.getDocsGate()).toMatchObject({
      ok: false,
      clientGeneration: 2,
      contractVersion: 2,
      reason: 'llmUnavailable',
    });
    host.activeClient = {
      generation: 3,
      capabilities: { contractVersion: LLM_CONTRACT_VERSION, fixWithAi: { ruleIds: null, parserSyntaxCodes: [] } },
    };
    expect(pipeline.getDocsGate()).toMatchObject({ ok: true, fixWithAiValid: false });
    expect(pipeline.getFixGate()).toMatchObject({ ok: false, fixWithAiValid: false });
    host.activeClient = undefined;
    expect(pipeline.getDocsGate()).toMatchObject({ ok: false, clientGeneration: 0, reason: 'llmUnavailable' });
  });

  it('caches docsTrigger with LRU, coalesces waiters, supports cancellation and invalidates on change/reopen', async () => {
    const { host, gateway, pipeline, events } = setup();
    const doc = host.documents.get(SOURCE_URI)!;
    host.documents.set(SOURCE_URI, {
      ...doc,
      instance: doc.instance,
    });
    const triggerResult = envelope(SOURCE_URI, 1, {
      available: true,
      action: 'regenerate',
      targetKind: 'method',
      triggerRanges: [range(2, 0, 2, 7)],
    });
    host.lspHandler = () => triggerResult;
    const current: DocsProbeCurrent = {
      uri: SOURCE_URI,
      version: 1,
      instance: host.documents.get(SOURCE_URI)!.instance,
    };
    const first = await pipeline.probeDocsTrigger(current, position(2, 2));
    expect(first).toMatchObject({ ok: true, available: true, action: 'regenerate' });
    const second = await pipeline.probeDocsTrigger(current, position(2, 2));
    expect(second).toEqual(first);
    expect(host.lspCalls).toHaveLength(1);

    // Coalescing: two waiters share one T3 call; cancellation of one does not cancel the other.
    host.activeClient = { generation: 4, capabilities: capabilities() };
    let resolveLsp: (value: unknown) => void = () => undefined;
    host.lspHandler = () =>
      new Promise((resolve) => {
        resolveLsp = resolve;
      });
    const tokenA = createCancelSource();
    const tokenB = createCancelSource();
    const callA = pipeline.probeDocsTrigger(current, position(3, 1), { token: tokenA.token });
    const callB = pipeline.probeDocsTrigger(current, position(3, 1), { token: tokenB.token });
    await flushMicrotasks();
    expect(host.lspCalls).toHaveLength(2);
    tokenA.cancel();
    await expect(callA).resolves.toEqual({ ok: false, code: 'cancelled' });
    const requestToken = host.lspCalls[1]!.options.token;
    expect(requestToken.isCancellationRequested).toBe(false);
    resolveLsp(triggerResult);
    await expect(callB).resolves.toMatchObject({ ok: true, available: true });

    // Cancel both: shared request token cancels.
    let resolveSecond: (value: unknown) => void = () => undefined;
    host.lspHandler = () =>
      new Promise((resolve) => {
        resolveSecond = resolve;
      });
    const tokenC = createCancelSource();
    const tokenD = createCancelSource();
    const callC = pipeline.probeDocsTrigger(current, position(4, 0), { token: tokenC.token });
    const callD = pipeline.probeDocsTrigger(current, position(4, 0), { token: tokenD.token });
    await flushMicrotasks();
    const sharedToken = host.lspCalls[2]!.options.token;
    tokenC.cancel();
    tokenD.cancel();
    await expect(callC).resolves.toEqual({ ok: false, code: 'cancelled' });
    await expect(callD).resolves.toEqual({ ok: false, code: 'cancelled' });
    expect(sharedToken.isCancellationRequested).toBe(true);
    resolveSecond(triggerResult);

    // Document change invalidates cache and reopen with same URI/version is a miss.
    host.lspHandler = () => triggerResult;
    const before = host.lspCalls.length;
    host.emitChange(SOURCE_URI);
    await pipeline.probeDocsTrigger(current, position(2, 2));
    expect(host.lspCalls.length).toBe(before + 1);
    host.documents.set(SOURCE_URI, {
      uri: SOURCE_URI,
      version: 1,
      instance: {},
      text: SOURCE_TEXT,
    });
    const reopened = current;
    await pipeline.probeDocsTrigger(
      { ...reopened, instance: host.documents.get(SOURCE_URI)!.instance },
      position(2, 2),
    );
    expect(host.lspCalls.length).toBe(before + 2);

    // LRU keeps at most 50 entries.
    host.activeClient = { generation: 5, capabilities: capabilities() };
    host.lspHandler = () =>
      envelope(SOURCE_URI, 1, {
        available: true,
        action: 'generate',
        targetKind: 'method',
        triggerRanges: [range(2, 0, 2, 7)],
      });
    const instances: object[] = [];
    for (let i = 0; i < 55; i++) {
      const instance = {};
      instances.push(instance);
      host.documents.set(SOURCE_URI, { uri: SOURCE_URI, version: 1, instance, text: SOURCE_TEXT });
      await pipeline.probeDocsTrigger({ uri: SOURCE_URI, version: 1, instance }, position(2, 2));
      await pipeline.probeDocsTrigger({ uri: SOURCE_URI, version: 1, instance }, position(2, 2));
    }
    const callsAfterFill = host.lspCalls.length;
    const earliest = instances[0]!;
    host.documents.set(SOURCE_URI, { uri: SOURCE_URI, version: 1, instance: earliest, text: SOURCE_TEXT });
    await pipeline.probeDocsTrigger({ uri: SOURCE_URI, version: 1, instance: earliest }, position(2, 2));
    expect(host.lspCalls.length).toBe(callsAfterFill + 1);
    const latest = instances.at(-1)!;
    host.documents.set(SOURCE_URI, { uri: SOURCE_URI, version: 1, instance: latest, text: SOURCE_TEXT });
    await pipeline.probeDocsTrigger({ uri: SOURCE_URI, version: 1, instance: latest }, position(2, 2));
    expect(host.lspCalls.length).toBe(callsAfterFill + 1);
    gateway.emitState({ epoch: 2, cause: 'settings' });
  });

  it('maps docsTrigger operational and unavailable reasons and times out after LSP_CONTEXT_TIMEOUT_MS', async () => {
    const { host, pipeline, gateway } = setup();
    const current: DocsProbeCurrent = {
      uri: SOURCE_URI,
      version: 1,
      instance: host.documents.get(SOURCE_URI)!.instance,
    };
    host.lspHandler = () =>
      envelope(SOURCE_URI, 1, { available: false, reason: 'noTarget' });
    await expect(pipeline.probeDocsTrigger(current, position(2, 1))).resolves.toEqual({
      ok: true,
      available: false,
      reason: 'noTarget',
    });
    host.activeClient = { generation: 2, capabilities: capabilities() };
    host.lspHandler = () => errorEnvelope(SOURCE_URI, 1, 'sourceNotAllowed');
    await expect(pipeline.probeDocsTrigger(current, position(2, 2))).resolves.toEqual({
      ok: false,
      code: 'sourceNotAllowed',
    });
    host.activeClient = { generation: 3, capabilities: capabilities() };
    host.lspHandler = () =>
      envelope(SOURCE_URI, 1, {
        available: true,
        action: 'generate',
        targetKind: 'method',
        triggerRanges: [range(2, 7, 2, 7)],
      });
    await expect(pipeline.probeDocsTrigger(current, position(2, 3))).resolves.toEqual({
      ok: false,
      code: 'contractError',
    });
    host.activeClient = { generation: 4, capabilities: capabilities() };
    host.lspHandler = () => new Promise(() => undefined);
    const pending = pipeline.probeDocsTrigger(current, position(2, 4));
    await flushMicrotasks();
    const token = host.lspCalls.at(-1)!.options.token;
    host.advance(5000);
    await expect(pending).resolves.toEqual({ ok: false, code: 'lspTimeout' });
    expect(token.isCancellationRequested).toBe(true);
    expect(host.timers).toHaveLength(0);
    host.activeClient = { generation: 5, capabilities: capabilities() };
    let resolveLate: (value: unknown) => void = () => undefined;
    host.lspHandler = () =>
      new Promise((resolve) => {
        resolveLate = resolve;
      });
    const generationPending = pipeline.probeDocsTrigger(current, position(2, 5));
    await flushMicrotasks();
    const generationToken = host.lspCalls.at(-1)!.options.token;
    host.activeClient = { generation: 6, capabilities: capabilities() };
    host.emitClientChange();
    expect(generationToken.isCancellationRequested).toBe(true);
    await expect(generationPending).resolves.toEqual({ ok: false, code: 'llmUnavailable' });
    resolveLate(
      envelope(SOURCE_URI, 1, {
        available: true,
        action: 'generate',
        targetKind: 'method',
        triggerRanges: [range(2, 0, 2, 7)],
      }),
    );
    await flushMicrotasks();
    expect(host.timers).toHaveLength(0);
    gateway.status = makeStatus({ trusted: false });
    await expect(pipeline.probeDocsTrigger(current, position(2, 6))).resolves.toEqual({
      ok: false,
      code: 'untrusted',
    });
  });
});

describe('llm pipeline: runEdit docs/fix preview and apply', () => {
  it('runs docs happy path, builds refs-only ChatParts and applies only the shown candidate', async () => {
    const { host, gateway, pipeline, staticMessages, notifierSuccesses } = setup();
    installHappyLsp(host, docsLspHandlers());
    gateway.sendQueue.push(okSend());
    const buildInputs: unknown[] = [];
    const adapter: EditFeatureAdapter = {
      feature: 'docs',
      buildTemplates(input) {
        buildInputs.push(input);
        return { system: 'Generate ## docs.', user: 'Use the context items.' };
      },
      extract(responseText, meta) {
        expect(responseText).toBe('## Summary.\n## a — param.');
        expect(meta).toEqual({ kind: 'method', docAnchorMode: 'insertAfterSignature' });
        return { ok: true, text: '## Summary.\n## a — param.' };
      },
    };
    const result = await pipeline.runEdit(adapter, { uri: SOURCE_URI, position: position(2, 2) });
    expect(result).toEqual({ status: 'preview-opened' });
    expect(staticMessages).toEqual([]);
    expect(buildInputs).toHaveLength(1);
    expect(buildInputs[0]).toEqual({
      language: 'en',
      targetMeta: { kind: 'method', docAnchorMode: 'insertAfterSignature' },
      retryCodes: [],
    });
    expect(host.lspCalls.map((call) => call.method)).toEqual([
      LLM_METHODS.docsContext,
      LLM_METHODS.validateDocs,
      LLM_METHODS.validateDocsEdit,
    ]);
    expect(gateway.prepareCalls).toHaveLength(1);
    expect(gateway.prepareCalls[0]).toMatchObject({ feature: 'docs' });
    expect(gateway.sendCalls).toHaveLength(1);
    const parts = gateway.sendCalls[0]!.parts;
    expect(parts.messages).toHaveLength(2);
    expect(parts.messages[0]!.parts).toEqual([{ kind: 'static', text: 'Generate ## docs.' }]);
    expect(parts.messages[1]!.parts).toEqual([
      { kind: 'static', text: 'Use the context items.' },
      { kind: 'item', id: 'target_signature' },
      { kind: 'item', id: 'file_path' },
    ]);
    const preview = host.previewDiffs[0]!;
    expect(preview.previewUri).toMatch(/^parser3-apus-llm-preview:\/session-1\/app\.p$/);
    expect(preview.title).toBe('Parser3 APUS LLM Preview: app.p');
    expect(host.provider?.(preview.previewUri)).toBe(
      '@CLASS\nDemo\n@run[a]\n## Summary.\n## a — param.\n  $result[1]\n',
    );
    expect(host.provider?.('parser3-apus-llm-preview:/other/app.p')).toBe('');
    expect(host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(true);
    expect(host.messages.some((message) => message.message === 'LLM preview ready: app.p')).toBe(true);
    expect(host.messages.at(-1)?.options?.actions?.map((action) => action.label)).toEqual([
      'Apply',
      'Discard',
    ]);
    expect(gateway.reportCalls.map((event) => event.event)).toEqual([
      'llm_request',
      'edit_preview',
    ]);

    const applied = await pipeline.applyPreview(preview.sessionId);
    expect(applied).toEqual({ status: 'applied' });
    expect(host.appliedEdits).toHaveLength(1);
    expect(host.appliedEdits[0]).toEqual({
      uri: SOURCE_URI,
      range: range(3, 0, 3, 0),
      newText: '## Summary.\n## a — param.\n',
    });
    expect(gateway.consumed).toEqual(['op-1']);
    expect(gateway.peekOperation('op-1')).toBe(false);
    expect(host.provider?.(preview.previewUri)).toBe('');
    expect(host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    expect(host.closedPreviews).toHaveLength(1);
    expect(notifierSuccesses).toEqual(['docs']);
    expect(gateway.reportCalls.at(-1)).toEqual({
      event: 'edit_applied',
      feature: 'docs',
      status: 'ok',
    });
  });

  it('runs fix docsBlock assembly and minimalRange replacement and supports discard', async () => {
    const docsBlock = setup();
    docsBlock.host.documents.set(SOURCE_URI, {
      uri: SOURCE_URI,
      version: 1,
      instance: {},
      text: '@CLASS\nDemo\n@run[a]\n## old docs.\n  $result[1]\n',
    });
    installHappyLsp(docsBlock.host, fixLspHandlers('docsBlock'));
    docsBlock.gateway.sendQueue.push(okSend());
    const fix = makeFixAdapter('docsBlock');
    const run = await docsBlock.pipeline.runEdit(
      fix,
      {
        uri: SOURCE_URI,
        diagnostic: {
          source: 'parser3-apus',
          code: 'method-doc-args',
          range: range(3, 3, 3, 9),
        },
      },
    );
    expect(run).toEqual({ status: 'preview-opened' });
    expect(docsBlock.host.previewContent(docsBlock.host.previewDiffs[0]!.previewUri)).toBe(
      '@CLASS\nDemo\n@run[a]\n## Summary.\n## a — param.\n  $result[1]\n',
    );
    expect(docsBlock.host.lspCalls.map((call) => call.method)).toEqual([
      LLM_METHODS.fixContext,
      LLM_METHODS.validateCandidateEdit,
    ]);
    const discarded = await docsBlock.pipeline.discardPreview();
    expect(discarded).toEqual({ status: 'discarded' });
    expect(docsBlock.gateway.discarded).toEqual(['op-1']);
    expect(docsBlock.host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    expect(docsBlock.gateway.reportCalls.at(-1)?.event).toBe('edit_discarded');

    const minimal = setup();
    minimal.host.documents.set(SOURCE_URI, {
      uri: SOURCE_URI,
      version: 1,
      instance: {},
      text: '@CLASS\nDemo\n@run[a]\n  $self.upper[1]\n\n',
    });
    installHappyLsp(minimal.host, fixLspHandlers('method'));
    minimal.gateway.sendQueue.push(okSend('  ^self.upper[1]'));
    const adapter: EditFeatureAdapter = {
      feature: 'fix',
      buildTemplates: () => ({ system: 'Fix.', user: 'Context.' }),
      extract: () => ({ ok: true, text: '  ^self.upper[1]' }),
    };
    const result = await minimal.pipeline.runEdit(adapter, {
      uri: SOURCE_URI,
      diagnostic: {
        source: 'parser3-apus',
        code: 'call-vs-construct',
        range: range(3, 2, 3, 18),
      },
    });
    expect(result).toEqual({ status: 'preview-opened' });
    expect(minimal.host.appliedEdits).toEqual([]);
    const applied = await minimal.pipeline.applyPreview();
    expect(applied).toEqual({ status: 'applied' });
    expect(minimal.host.appliedEdits[0]).toEqual({
      uri: SOURCE_URI,
      range: range(3, 0, 4, 0),
      newText: '  ^self.upper[1]',
    });
  });

  it('uses one shared retry budget with closed retry issues and discards both tokens', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    const buildCalls: unknown[] = [];
    const adapter: EditFeatureAdapter = {
      feature: 'docs',
      buildTemplates(input) {
        buildCalls.push(input);
        return { system: 'Generate docs.', user: 'Context.' };
      },
      extract: () => ({ ok: true, text: '## Summary.\n## a — param.' }),
    };
    const invalid = {
      valid: false,
      errors: [
        {
          code: 'doc.unknown_param',
          message: 'SENTINEL_MESSAGE_SHOULD_NOT_LEAK',
          relativeLine: 1,
          identifier: 'badParam',
        },
      ],
      errorsTruncated: false,
    };
    installHappyLsp(host, {
      [LLM_METHODS.docsContext]: [docsContextEnvelope()],
      [LLM_METHODS.validateDocs]: [
        envelope(SOURCE_URI, 1, invalid),
        envelope(SOURCE_URI, 1, validateDocsResult()),
      ],
      [LLM_METHODS.validateDocsEdit]: [envelope(SOURCE_URI, 1, validateDocsEditResult())],
    });
    gateway.sendQueue.push(okSend(), okSend());
    const result = await pipeline.runEdit(adapter, { uri: SOURCE_URI, position: position(2, 2) });
    expect(result).toEqual({ status: 'preview-opened' });
    expect(staticMessages).toEqual([]);
    expect(gateway.sendCalls).toHaveLength(2);
    expect(gateway.discarded).toEqual(['op-1']);
    expect(gateway.tokens.has('op-2')).toBe(true);
    expect(buildCalls).toHaveLength(2);
    expect(buildCalls[1]).toMatchObject({
      retryCodes: [{ code: 'doc.unknown_param', relativeLine: 1, identifier: 'badParam' }],
    });
    const retryParts = gateway.sendCalls[1]!.parts.messages[1]!.parts;
    const retryStatic = retryParts.find(
      (part) => part.kind === 'static' && part.text.includes('doc.unknown_param'),
    );
    expect(retryStatic).toEqual({
      kind: 'static',
      text: 'Validation errors:\ndoc.unknown_param (line 1): badParam',
    });
    expect(JSON.stringify(gateway.sendCalls[1]!.parts)).not.toContain('SENTINEL_MESSAGE_SHOULD_NOT_LEAK');
    expect(gateway.reportCalls.map((event) => event.event)).toEqual([
      'llm_request',
      'validation_failed',
      'llm_retry',
      'llm_request',
      'edit_preview',
    ]);
  });

  it('stops after the second invalid response without a third send and retries output.invalid', async () => {
    const second = setup();
    installHappyLsp(second.host, {
      [LLM_METHODS.docsContext]: [docsContextEnvelope()],
      [LLM_METHODS.validateDocs]: [
        envelope(SOURCE_URI, 1, validateDocsResult(false, [{ code: 'doc.empty', message: 'x' }])),
        envelope(SOURCE_URI, 1, validateDocsResult(false, [{ code: 'doc.empty', message: 'x' }])),
      ],
    });
    second.gateway.sendQueue.push(okSend(), okSend());
    const result = await second.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(result).toEqual({ status: 'error', code: 'validationFailed' });
    expect(second.gateway.sendCalls).toHaveLength(2);
    expect(second.gateway.discarded).toEqual(['op-1', 'op-2']);
    expect(second.host.previewDiffs).toHaveLength(0);
    expect(second.staticMessages.at(-1)?.code).toBe('validationFailed');

    const eol = setup();
    installHappyLsp(eol.host, docsLspHandlers());
    let extractCount = 0;
    const adapter: EditFeatureAdapter = {
      feature: 'docs',
      buildTemplates: () => ({ system: 'sys', user: 'user' }),
      extract: () => {
        extractCount += 1;
        return extractCount === 1
          ? { ok: true, text: '## Mixed\r\n## line\n' }
          : { ok: true, text: '## Summary.\n## a — param.' };
      },
    };
    eol.gateway.sendQueue.push(okSend('first'), okSend('second'));
    const eolResult = await eol.pipeline.runEdit(adapter, {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(eolResult).toEqual({ status: 'preview-opened' });
    expect(eol.gateway.sendCalls).toHaveLength(2);
    expect(JSON.stringify(eol.gateway.sendCalls[1]!.parts)).toContain('output.invalid');

    const extractionFail = setup();
    installHappyLsp(extractionFail.host, {
      [LLM_METHODS.docsContext]: [docsContextEnvelope()],
    });
    extractionFail.gateway.sendQueue.push(okSend(), okSend());
    const badExtract: EditFeatureAdapter = {
      feature: 'docs',
      buildTemplates: () => ({ system: 'sys', user: 'user' }),
      extract: () => ({ ok: false, issue: { code: 'output.invalid', relativeLine: 0 } }),
    };
    const failed = await extractionFail.pipeline.runEdit(badExtract, {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(failed).toEqual({ status: 'error', code: 'output.invalid' });
    expect(extractionFail.gateway.sendCalls).toHaveLength(2);
    expect(extractionFail.gateway.discarded).toEqual(['op-1', 'op-2']);
  });

  it('does not retry network, incomplete, T3 errors or forged adapter extraction', async () => {
    const network = setup();
    installHappyLsp(network.host, docsLspHandlers());
    network.gateway.sendQueue.push({ ok: false, code: 'authRequired', status: 401 } as never);
    const result = await network.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(result).toEqual({ status: 'error', code: 'authRequired' });
    expect(network.gateway.sendCalls).toHaveLength(1);
    expect(network.notifierErrors).toHaveLength(1);

    const forged = setup();
    installHappyLsp(forged.host, docsLspHandlers());
    forged.gateway.sendQueue.push(okSend());
    const forgedAdapter: EditFeatureAdapter = {
      feature: 'docs',
      buildTemplates: () => ({ system: 'sys', user: 'user' }),
      extract: () => ({ ok: true, text: 'x', extra: true }) as never,
    };
    const forgedResult = await forged.pipeline.runEdit(forgedAdapter, {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(forgedResult).toEqual({ status: 'error', code: 'contractError' });
    expect(forged.gateway.sendCalls).toHaveLength(1);
    expect(forged.gateway.discarded).toEqual(['op-1']);

    const t3error = setup();
    installHappyLsp(t3error.host, {
      [LLM_METHODS.docsContext]: [docsContextEnvelope()],
      [LLM_METHODS.validateDocs]: [errorEnvelope(SOURCE_URI, 1, 'optionModelUnavailable')],
    });
    t3error.gateway.sendQueue.push(okSend());
    const t3Result = await t3error.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(t3Result).toEqual({ status: 'error', code: 'optionModelUnavailable' });
    expect(t3error.host.lspCalls.map((call) => call.method)).toEqual([
      LLM_METHODS.docsContext,
      LLM_METHODS.validateDocs,
    ]);
    expect(t3error.gateway.discarded).toEqual(['op-1']);
    expect(t3error.staticMessages.at(-1)?.code).toBe('optionModelUnavailable');
  });
});

describe('llm pipeline: stale, cancellation, trust and preview lifecycle', () => {
  it('rejects expectedVersion mismatch before T3 and detects document/trust changes after await', async () => {
    const early = setup();
    const adapter = makeDocsAdapter();
    const skipped = await early.pipeline.runEdit(
      adapter,
      { uri: SOURCE_URI, position: position(2, 2) },
      { expectedVersion: 2 },
    );
    expect(skipped).toEqual({ status: 'skipped', code: 'staleVersion' });
    expect(early.host.lspCalls).toHaveLength(0);
    expect(early.gateway.sendCalls).toHaveLength(0);
    expect(early.staticMessages.at(-1)?.code).toBe('staleVersion');

    const changed = setup();
    changed.gateway.sendQueue.push(okSend());
    installHappyLsp(changed.host, {
      [LLM_METHODS.docsContext]: [docsContextEnvelope()],
      [LLM_METHODS.validateDocs]: () => {
        const doc = changed.host.documents.get(SOURCE_URI)!;
        doc.version = 2;
        doc.text = `${doc.text} `;
        return envelope(SOURCE_URI, 1, validateDocsResult());
      },
    });
    const changedResult = await changed.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(changedResult).toEqual({ status: 'skipped', code: 'documentChanged' });
    expect(changed.gateway.discarded).toEqual(['op-1']);
    expect(changed.host.previewDiffs).toHaveLength(0);

    const trust = setup();
    trust.gateway.sendQueue.push(okSend());
    installHappyLsp(trust.host, {
      [LLM_METHODS.docsContext]: [docsContextEnvelope()],
      [LLM_METHODS.validateDocs]: [envelope(SOURCE_URI, 1, validateDocsResult())],
      [LLM_METHODS.validateDocsEdit]: () => {
        trust.gateway.status = makeStatus({ trusted: false });
        return envelope(SOURCE_URI, 1, validateDocsEditResult());
      },
    });
    const trustResult = await trust.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(trustResult).toEqual({ status: 'skipped', code: 'untrusted' });
    expect(trust.gateway.discarded).toEqual(['op-1']);
    expect(trust.staticMessages.at(-1)?.code).toBe('untrusted');
    expect(trust.host.previewDiffs).toHaveLength(0);
  });

  it('cancels in-flight send through AbortSignal without preview or static error', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    installHappyLsp(host, docsLspHandlers());
    let started = false;
    gateway.sendQueue.push(
      (signal?: AbortSignal) =>
        new Promise<SendResult>((resolve) => {
          started = true;
          signal?.addEventListener('abort', () => {
            resolve({ ok: false, code: 'cancelled' } as never);
          });
        }),
    );
    const source = createCancelSource();
    const pending = pipeline.runEdit(
      makeDocsAdapter(),
      { uri: SOURCE_URI, position: position(2, 2) },
      { token: source.token },
    );
    await flushMicrotasks();
    expect(started).toBe(true);
    source.cancel();
    await expect(pending).resolves.toEqual({ status: 'cancelled', code: 'cancelled' });
    expect(staticMessages).toEqual([]);
    expect(host.previewDiffs).toHaveLength(0);
    expect(gateway.sendCalls).toHaveLength(1);
  });

  it('rejects apply on version/instance changes, consume failure and applyEdit failure, and handles self-edit', async () => {
    const version = setup();
    installHappyLsp(version.host, docsLspHandlers());
    version.gateway.sendQueue.push(okSend());
    await version.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    const preview = version.host.previewDiffs[0]!;
    const doc = version.host.documents.get(SOURCE_URI)!;
    doc.version = 2;
    doc.text = `${doc.text} `;
    await expect(version.pipeline.applyPreview(preview.sessionId)).resolves.toEqual({
      status: 'error',
      code: 'documentChanged',
    });
    expect(version.host.appliedEdits).toHaveLength(0);
    expect(version.gateway.discarded).toEqual(['op-1']);
    expect(version.host.previewContent(preview.previewUri)).toBe('');

    const reopen = setup();
    installHappyLsp(reopen.host, docsLspHandlers());
    reopen.gateway.sendQueue.push(okSend());
    await reopen.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    const reopenPreview = reopen.host.previewDiffs[0]!;
    const previous = reopen.host.documents.get(SOURCE_URI)!;
    reopen.host.documents.set(SOURCE_URI, {
      uri: SOURCE_URI,
      version: previous.version,
      instance: {},
      text: previous.text,
    });
    await expect(reopen.pipeline.applyPreview(reopenPreview.sessionId)).resolves.toEqual({
      status: 'error',
      code: 'documentChanged',
    });
    expect(reopen.host.appliedEdits).toHaveLength(0);

    const consumeFail = setup();
    installHappyLsp(consumeFail.host, docsLspHandlers());
    consumeFail.gateway.sendQueue.push(okSend());
    await consumeFail.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    consumeFail.gateway.tokens.delete('op-1');
    await expect(consumeFail.pipeline.applyPreview()).resolves.toEqual({
      status: 'error',
      code: 'previewApplyFailed',
    });
    expect(consumeFail.host.appliedEdits).toHaveLength(0);
    expect(consumeFail.staticMessages.at(-1)?.code).toBe('previewApplyFailed');

    const applyFail = setup();
    installHappyLsp(applyFail.host, docsLspHandlers());
    applyFail.gateway.sendQueue.push(okSend());
    applyFail.host.applyHandler = () => false;
    await applyFail.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    await expect(applyFail.pipeline.applyPreview()).resolves.toEqual({
      status: 'error',
      code: 'previewApplyFailed',
    });
    expect(applyFail.host.appliedEdits).toHaveLength(1);
    expect(applyFail.host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    expect(applyFail.host.previewContent(applyFail.host.previewDiffs[0]!.previewUri)).toBe('');

    const selfEdit = setup();
    installHappyLsp(selfEdit.host, docsLspHandlers());
    selfEdit.gateway.sendQueue.push(okSend());
    selfEdit.host.applyHandler = () => {
      selfEdit.host.emitChange(SOURCE_URI);
      return true;
    };
    await selfEdit.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    await expect(selfEdit.pipeline.applyPreview()).resolves.toEqual({ status: 'applied' });
    expect(selfEdit.host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    expect(selfEdit.host.previewContent(selfEdit.host.previewDiffs[0]!.previewUri)).toBe('');
  });

  it('invalidates previews on tab close, document events, gateway epoch and ephemeralCleared', async () => {
    const closedTab = setup();
    installHappyLsp(closedTab.host, docsLspHandlers());
    closedTab.gateway.sendQueue.push(okSend());
    await closedTab.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    const tabSession = closedTab.host.previewDiffs[0]!;
    closedTab.host.emitCloseTab(tabSession.sessionId);
    expect(closedTab.gateway.discarded).toEqual(['op-1']);
    expect(closedTab.host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    expect(closedTab.host.provider?.(tabSession.previewUri)).toBe('');
    await expect(closedTab.pipeline.applyPreview(tabSession.sessionId)).resolves.toEqual({
      status: 'skipped',
      code: 'operationInvalid',
    });

    const change = setup();
    installHappyLsp(change.host, docsLspHandlers());
    change.gateway.sendQueue.push(okSend());
    await change.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    change.host.emitChange(SOURCE_URI);
    expect(change.gateway.discarded).toEqual(['op-1']);
    expect(change.host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    expect(change.staticMessages.at(-1)?.code).toBe('documentChanged');
    await expect(change.pipeline.applyPreview(change.host.previewDiffs[0]!.sessionId)).resolves.toEqual({
      status: 'skipped',
      code: 'operationInvalid',
    });

    const epoch = setup();
    installHappyLsp(epoch.host, docsLspHandlers());
    epoch.gateway.sendQueue.push(okSend());
    await epoch.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    epoch.gateway.emitState({ epoch: 2, cause: 'disable' });
    expect(epoch.gateway.discarded).toEqual(['op-1']);
    expect(epoch.host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    expect(epoch.staticMessages.at(-1)?.code).toBe('settingsChanged');
    expect(epoch.gateway.reportCalls.at(-1)?.event).toBe('edit_discarded');

    const ephemeral = setup();
    installHappyLsp(ephemeral.host, docsLspHandlers());
    ephemeral.gateway.sendQueue.push(okSend());
    await ephemeral.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    ephemeral.gateway.emitState({ epoch: 1, cause: 'ephemeralCleared', revision: 2 });
    expect(ephemeral.gateway.discarded).toEqual(['op-1']);
    expect(ephemeral.host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    expect(ephemeral.staticMessages.at(-1)?.code).toBe('settingsChanged');
  });

  it('ignores stale notification session actions and handles multiple preview QuickPick', async () => {
    const { host, gateway, pipeline } = setup();
    installHappyLsp(host, docsLspHandlers());
    let resolveMessage: (value: string | undefined) => void = () => undefined;
    host.messageHandler = () =>
      new Promise<string | undefined>((resolve) => {
        resolveMessage = resolve;
      });
    gateway.sendQueue.push(okSend());
    await pipeline.runEdit(makeDocsAdapter(), { uri: SOURCE_URI, position: position(2, 2) });
    const first = host.previewDiffs[0]!;
    await pipeline.discardPreview(first.sessionId);
    installHappyLsp(host, docsLspHandlers());
    gateway.sendQueue.push(okSend());
    host.messageHandler = () => undefined;
    await pipeline.runEdit(makeDocsAdapter(), { uri: SOURCE_URI, position: position(2, 2) });
    const second = host.previewDiffs[1]!;
    resolveMessage(`apply:${first.sessionId}`);
    await flushMicrotasks();
    expect(host.appliedEdits).toHaveLength(0);
    await expect(pipeline.applyPreview(second.sessionId)).resolves.toEqual({ status: 'applied' });

    const multi = setup();
    installHappyLsp(multi.host, docsLspHandlers());
    multi.gateway.sendQueue.push(okSend());
    await multi.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    installHappyLsp(multi.host, docsLspHandlers());
    multi.gateway.sendQueue.push(okSend());
    await multi.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(multi.host.previewDiffs).toHaveLength(2);
    multi.host.quickPickHandler = (items) =>
      items.find((item) => item.value === multi.host.previewDiffs[1]!.sessionId)?.value;
    const applied = await multi.pipeline.applyPreview();
    expect(applied).toEqual({ status: 'applied' });
    expect(multi.gateway.consumed).toEqual(['op-2']);
    expect(multi.host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(true);
    await expect(multi.pipeline.discardPreview()).resolves.toEqual({ status: 'discarded' });
    expect(multi.gateway.discarded).toContain('op-1');
    expect(multi.host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
  });
});

describe('llm pipeline: strict contract, seam texts, commands and dispose', () => {
  it('rejects forged T3 envelopes/targets/items and dropped prepared ids before network', async () => {
    const cases: Array<[string, (envelopeValue: Record<string, unknown>, params: Record<string, unknown>) => void]> = [
      [
        'extra envelope key',
        (value) => {
          (value as Record<string, unknown>).extra = true;
        },
      ],
      [
        'wrong echo version',
        (value) => {
          value.version = 99;
        },
      ],
      [
        'wrong echo uri',
        (value) => {
          value.uri = 'file:///other.p';
        },
      ],
      [
        'forged anchor prefix',
        (value) => {
          const result = value.result as { target: { anchor: { mode: string; prefix: string } } };
          result.target.anchor.mode = 'replaceExistingDocs';
          result.target.anchor.prefix = 'forged';
        },
      ],
      [
        'extra item key',
        (value) => {
          const result = value.result as { items: Array<Record<string, unknown>> };
          result.items[0]!.extra = true;
        },
      ],
      [
        'unknown item label',
        (value) => {
          const result = value.result as { items: Array<Record<string, unknown>> };
          result.items[0]!.label = 'unknown_label';
        },
      ],
      [
        'totalChars mismatch',
        (value) => {
          const result = value.result as { totalChars: number };
          result.totalChars += 1;
        },
      ],
      [
        'reversed synthetic range on foreign item',
        (value) => {
          const result = value.result as { items: Array<Record<string, unknown>> };
          result.items[1]!.range = range(2, 2, 1, 0);
        },
      ],
      [
        'local_probe item category',
        (value) => {
          const result = value.result as { items: Array<Record<string, unknown>> };
          result.items[0]!.category = 'local_probe';
        },
      ],
      [
        'forbidden item uri scheme',
        (value) => {
          const result = value.result as { items: Array<Record<string, unknown>> };
          result.items[0]!.uri = 'https://evil.example/a.p';
        },
      ],
    ];
    for (const [name, mutate] of cases) {
      const { host, gateway, pipeline, staticMessages } = setup();
      installHappyLsp(host, {
        [LLM_METHODS.docsContext]: (params: Record<string, unknown>) => {
          const value = docsContextEnvelope() as unknown as Record<string, unknown>;
          mutate(value, params);
          return value;
        },
      });
      gateway.sendQueue.push(okSend());
      const result = await pipeline.runEdit(makeDocsAdapter(), {
        uri: SOURCE_URI,
        position: position(2, 2),
      });
      expect(result, name).toEqual({ status: 'error', code: 'contractError' });
      expect(gateway.sendCalls, name).toHaveLength(0);
      expect(staticMessages.at(-1)?.code, name).toBe('contractError');
    }

    const dropped = setup();
    dropped.gateway.preparedMeta = [
      { id: 'target_signature', label: 'target_signature', category: 'current_code' },
    ];
    installHappyLsp(dropped.host, docsLspHandlers());
    dropped.gateway.sendQueue.push(okSend());
    const droppedResult = await dropped.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(droppedResult).toEqual({ status: 'error', code: 'contractError' });
    expect(dropped.gateway.sendCalls).toHaveLength(0);

    const mismatched = setup();
    mismatched.gateway.preparedMeta = [
      { id: 'target_signature', label: 'target_docs', category: 'current_code' },
      { id: 'file_path', label: 'file_path', category: 'file_paths' },
    ];
    installHappyLsp(mismatched.host, docsLspHandlers());
    mismatched.gateway.sendQueue.push(okSend());
    const mismatchResult = await mismatched.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(mismatchResult).toEqual({ status: 'error', code: 'contractError' });
    expect(mismatched.gateway.sendCalls).toHaveLength(0);

    const forgedExtraction = setup();
    installHappyLsp(forgedExtraction.host, docsLspHandlers());
    forgedExtraction.gateway.sendQueue.push(okSend());
    const adapter: EditFeatureAdapter = {
      feature: 'docs',
      buildTemplates: () => ({ system: 'sys', user: 'user' }),
      extract: () => ({ ok: false, issue: { code: 'bad.code' } }) as never,
    };
    const result = await forgedExtraction.pipeline.runEdit(adapter, {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(result).toEqual({ status: 'error', code: 'contractError' });
    expect(forgedExtraction.gateway.discarded).toEqual(['op-1']);
  });

  it('keeps T3 sentinel text out of static templates and retry blocks', async () => {
    const { host, gateway, pipeline } = setup();
    const sentinel = 'SECRET_T3_SENTINEL_VALUE';
    host.lspHandler = (method, params) => {
      if (method === LLM_METHODS.docsContext) {
        const base = docsContextEnvelope() as unknown as {
          result: {
            target: { symbolName: string };
            items: ContextItem[];
            totalChars: number;
          };
        };
        base.result.target.symbolName = sentinel;
        base.result.items[0]!.text = sentinel;
        base.result.items[1]!.text = sentinel;
        base.result.totalChars = base.result.items.reduce((sum, item) => sum + item.text.length, 0);
        return base;
      }
      if (method === LLM_METHODS.validateDocs) {
        return envelope(SOURCE_URI, 1, validateDocsResult());
      }
      if (method === LLM_METHODS.validateDocsEdit) {
        return envelope(SOURCE_URI, 1, validateDocsEditResult());
      }
      return envelope(params.uri as string, params.version as number, {});
    };
    gateway.sendQueue.push(okSend());
    const buildInputs: unknown[] = [];
    const adapter: EditFeatureAdapter = {
      feature: 'docs',
      buildTemplates(input) {
        buildInputs.push(input);
        return { system: 'Static system.', user: 'Static user.' };
      },
      extract: () => ({ ok: true, text: '## Summary.\n## a — param.' }),
    };
    const result = await pipeline.runEdit(adapter, {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(result).toEqual({ status: 'preview-opened' });
    expect(JSON.stringify(buildInputs)).not.toContain(sentinel);
    const parts = gateway.sendCalls[0]!.parts;
    const staticText = parts.messages
      .flatMap((message) => message.parts)
      .filter((part): part is { kind: 'static'; text: string } => part.kind === 'static')
      .map((part) => part.text)
      .join('\n');
    expect(staticText).not.toContain(sentinel);
    const refs = parts.messages
      .flatMap((message) => message.parts)
      .filter((part): part is { kind: 'item'; id: string } => part.kind === 'item')
      .map((part) => part.id);
    expect(refs).toEqual(['target_signature', 'file_path']);
  });

  it('sanitizes hostile basenames, isolates preview provider URIs and rejects invalid random ids', async () => {
    const hostile = setup();
    const hostileUri = 'file:///workspace/src/%3Cimg%3E.p';
    hostile.host.documents.clear();
    hostile.host.documents.set(hostileUri, {
      uri: hostileUri,
      version: 1,
      instance: {},
      text: SOURCE_TEXT,
    });
    hostile.host.lspHandler = (method, params) => {
      if (method === LLM_METHODS.docsContext) {
        return docsContextEnvelope(hostileUri, 1);
      }
      if (method === LLM_METHODS.validateDocs) {
        return envelope(hostileUri, 1, validateDocsResult());
      }
      if (method === LLM_METHODS.validateDocsEdit) {
        return envelope(hostileUri, 1, validateDocsEditResult());
      }
      return errorEnvelope(hostileUri, 1, 'invalidParams');
    };
    hostile.gateway.tokens.clear();
    // sendChat token target is bound to SOURCE_URI; adjust token target for this doc.
    hostile.gateway.sendQueue.push({
      ok: true,
      text: '## Summary.\n## a — param.',
    });
    const originalSend = hostile.gateway.sendChat.bind(hostile.gateway);
    hostile.gateway.sendChat = async (handle, parts, opts) => {
      const result = await originalSend(handle, parts, opts);
      if (result.ok) {
        const token = String(result.operationToken);
        const entry = hostile.gateway.tokens.get(token);
        if (entry) entry.uri = hostileUri;
      }
      return result;
    };
    const result = await hostile.pipeline.runEdit(makeDocsAdapter(), {
      uri: hostileUri,
      position: position(2, 2),
    });
    expect(result).toEqual({ status: 'preview-opened' });
    const preview = hostile.host.previewDiffs[0]!;
    expect(preview.title).toBe('Parser3 APUS LLM Preview: <img>.p');
    expect(preview.previewUri).toContain('/session-1/%3Cimg%3E.p');
    expect(preview.previewUri).not.toContain('<img>');
    expect(hostile.host.provider?.(preview.previewUri)).toContain('## Summary.');
    expect(hostile.host.provider?.('parser3-apus-llm-preview:/session-9/document')).toBe('');

    const unicode = setup();
    const unicodeUri = 'file:///workspace/src/%D1%84%D0%B0%D0%B9%D0%BB%20one.p';
    unicode.host.documents.clear();
    unicode.host.documents.set(unicodeUri, {
      uri: unicodeUri,
      version: 1,
      instance: {},
      text: SOURCE_TEXT,
    });
    unicode.host.lspHandler = (method, params) => {
      if (method === LLM_METHODS.docsContext) return docsContextEnvelope(unicodeUri, 1);
      if (method === LLM_METHODS.validateDocs) {
        return envelope(unicodeUri, 1, validateDocsResult());
      }
      if (method === LLM_METHODS.validateDocsEdit) {
        return envelope(unicodeUri, 1, validateDocsEditResult());
      }
      return errorEnvelope(unicodeUri, 1, 'invalidParams');
    };
    const unicodeSend = unicode.gateway.sendChat.bind(unicode.gateway);
    unicode.gateway.sendChat = async (handle, parts, opts) => {
      const result = await unicodeSend(handle, parts, opts);
      if (result.ok) {
        const entry = unicode.gateway.tokens.get(String(result.operationToken));
        if (entry) entry.uri = unicodeUri;
      }
      return result;
    };
    unicode.gateway.sendQueue.push({ ok: true, text: '## Summary.\n## a — param.' });
    const unicodeResult = await unicode.pipeline.runEdit(makeDocsAdapter(), {
      uri: unicodeUri,
      position: position(2, 2),
    });
    expect(unicodeResult).toEqual({ status: 'preview-opened' });
    const unicodePreview = unicode.host.previewDiffs[0]!;
    expect(unicodePreview.title).toBe('Parser3 APUS LLM Preview: файл one.p');
    expect(unicodePreview.previewUri).toContain(
      `/${encodeURIComponent('файл one.p')}`,
    );

    const badId = setup();
    installHappyLsp(badId.host, docsLspHandlers());
    badId.host.cryptoRandomId = () => 'bad/id';
    badId.gateway.sendQueue.push(okSend());
    const bad = await badId.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(bad).toEqual({ status: 'error', code: 'contractError' });
    expect(badId.gateway.discarded).toEqual(['op-1']);
    expect(badId.host.previewDiffs).toHaveLength(0);
  });

  it('registers manifest commands and disposes previews, commands, context and listeners', async () => {
    const manifest = JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, '../packages/extension/package.json'),
        'utf8',
      ),
    ) as {
      contributes?: {
        commands?: Array<{ command: string; title: string; category?: string }>;
        menus?: { commandPalette?: Array<{ command: string; when?: string }> };
      };
    };
    const commands = manifest.contributes?.commands ?? [];
    expect(commands).toEqual(
      expect.arrayContaining([
        { command: APPLY_COMMAND, title: 'Apply LLM Preview', category: 'Parser3 APUS' },
        { command: DISCARD_COMMAND, title: 'Discard LLM Preview', category: 'Parser3 APUS' },
      ]),
    );
    const palette = manifest.contributes?.menus?.commandPalette ?? [];
    expect(palette.find((entry) => entry.command === APPLY_COMMAND)?.when).toBe(
      HAS_PREVIEW_CONTEXT,
    );
    expect(palette.find((entry) => entry.command === DISCARD_COMMAND)?.when).toBe(
      HAS_PREVIEW_CONTEXT,
    );

    const { host, gateway, pipeline, events } = setup();
    expect(host.commands.has(APPLY_COMMAND)).toBe(true);
    expect(host.commands.has(DISCARD_COMMAND)).toBe(true);
    expect(host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    installHappyLsp(host, docsLspHandlers());
    gateway.sendQueue.push(okSend());
    await pipeline.runEdit(makeDocsAdapter(), { uri: SOURCE_URI, position: position(2, 2) });
    const preview = host.previewDiffs[0]!;
    expect(host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(true);
    pipeline.dispose();
    expect(host.commands.has(APPLY_COMMAND)).toBe(false);
    expect(host.commands.has(DISCARD_COMMAND)).toBe(false);
    expect(host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    expect(host.provider?.(preview.previewUri)).toBeUndefined();
    expect(gateway.discarded).toEqual(['op-1']);
    expect(host.closedPreviews).toHaveLength(1);
    const eventCount = events.length;
    host.emitChange(SOURCE_URI);
    gateway.emitState({ epoch: 5, cause: 'disable' });
    expect(events.length).toBe(eventCount);
    await expect(pipeline.applyPreview(preview.sessionId)).resolves.toEqual({
      status: 'cancelled',
      code: 'cancelled',
    });
    await expect(
      pipeline.runEdit(makeDocsAdapter(), { uri: SOURCE_URI, position: position(2, 2) }),
    ).resolves.toEqual({ status: 'cancelled', code: 'cancelled' });
  });

  it('cancels active run and invalidates previews on external state event', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    installHappyLsp(host, docsLspHandlers());
    let started = false;
    gateway.sendQueue.push(
      (signal?: AbortSignal) =>
        new Promise<SendResult>((resolve) => {
          started = true;
          signal?.addEventListener('abort', () => {
            resolve({ ok: false, code: 'cancelled' } as never);
          });
        }),
    );
    const pending = pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    await flushMicrotasks();
    expect(started).toBe(true);
    gateway.emitState({ epoch: 2, cause: 'disable' });
    await expect(pending).resolves.toEqual({ status: 'cancelled', code: 'cancelled' });
    expect(staticMessages).toEqual([]);
    expect(host.previewDiffs).toHaveLength(0);
  });
});


describe('llm pipeline: docsAssembly golden cases', () => {
  it('assembles LF, CRLF, EOF, class and placeholder anchors with exact prefix/suffix', () => {
    const base = { editRange: range(0, 0, 0, 0) } as const;
    expect(
      docsAssembly(
        { ...base, mode: 'insertAfterSignature', lineEnding: '\n', prefix: '', suffix: '\n' },
        ['## Summary.', '## a — param.'],
      ),
    ).toBe('## Summary.\n## a — param.\n');
    expect(
      docsAssembly(
        { ...base, mode: 'insertAfterSignature', lineEnding: '\r\n', prefix: '', suffix: '\r\n' },
        ['## Summary.', '## a — param.'],
      ),
    ).toBe('## Summary.\r\n## a — param.\r\n');
    expect(
      docsAssembly(
        { ...base, mode: 'insertAfterSignature', lineEnding: '\n', prefix: '\n', suffix: '' },
        ['## Summary.'],
      ),
    ).toBe('\n## Summary.');
    expect(
      docsAssembly(
        { ...base, mode: 'insertAfterClassName', lineEnding: '\n', prefix: '\n', suffix: '\n\n' },
        ['## Class docs.'],
      ),
    ).toBe('\n## Class docs.\n\n');
    expect(
      docsAssembly(
        { ...base, mode: 'replacePlaceholder', lineEnding: '\n', prefix: '', suffix: '\n' },
        ['## Summary.'],
      ),
    ).toBe('## Summary.\n');
    expect(
      docsAssembly(
        { ...base, mode: 'replaceExistingDocs', lineEnding: '\n', prefix: '', suffix: '' },
        ['## New.'],
      ),
    ).toBe('## New.');
  });

  it('aborts without network when language changes during validation', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    installHappyLsp(host, {
      [LLM_METHODS.docsContext]: [docsContextEnvelope()],
      [LLM_METHODS.validateDocs]: () => {
        gateway.settings = { ...gateway.settings, language: 'ru' };
        return envelope(SOURCE_URI, 1, validateDocsResult());
      },
    });
    gateway.sendQueue.push(okSend());
    const result = await pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(result).toEqual({ status: 'skipped', code: 'settingsChanged' });
    expect(gateway.discarded).toEqual(['op-1']);
    expect(host.previewDiffs).toHaveLength(0);
    expect(staticMessages.at(-1)?.code).toBe('settingsChanged');
  });
});

describe('llm pipeline: remaining contract and lifecycle edge cases', () => {
  it('maps -32010 unsupported contract version to llmUnavailable', async () => {
    const { host, pipeline, staticMessages, gateway } = setup();
    host.lspHandler = () => Promise.reject({ code: LLM_UNSUPPORTED_CONTRACT_VERSION_CODE });
    const current: DocsProbeCurrent = {
      uri: SOURCE_URI,
      version: 1,
      instance: host.documents.get(SOURCE_URI)!.instance,
    };
    await expect(pipeline.probeDocsTrigger(current, position(2, 2))).resolves.toEqual({
      ok: false,
      code: 'llmUnavailable',
    });
    installHappyLsp(host, {});
    host.lspHandler = () => Promise.reject({ code: LLM_UNSUPPORTED_CONTRACT_VERSION_CODE });
    gateway.sendQueue.push(okSend());
    const result = await pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(result).toEqual({ status: 'error', code: 'llmUnavailable' });
    expect(staticMessages.at(-1)?.code).toBe('llmUnavailable');
    expect(gateway.sendCalls).toHaveLength(0);
  });

  it('discards a token when cancellation wins the race after a successful send', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    installHappyLsp(host, docsLspHandlers());
    const source = createCancelSource();
    gateway.sendQueue.push(async () => {
      source.cancel();
      gateway.tokens.set('op-race', { uri: SOURCE_URI, version: 1, consumed: false });
      return { ok: true, text: '## Summary.', operationToken: 'op-race' as never };
    });
    const result = await pipeline.runEdit(
      makeDocsAdapter(),
      { uri: SOURCE_URI, position: position(2, 2) },
      { token: source.token },
    );
    expect(result).toEqual({ status: 'cancelled', code: 'cancelled' });
    expect(gateway.discarded).toContain('op-race');
    expect(gateway.tokens.has('op-race')).toBe(false);
    expect(host.previewDiffs).toHaveLength(0);
    expect(staticMessages).toEqual([]);
  });

  it('does not close previews on same-epoch synchronous recheck emit, but closes on epoch emit', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    installHappyLsp(host, docsLspHandlers());
    gateway.sendQueue.push(okSend());
    await pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    const preview = host.previewDiffs[0]!;
    const original = gateway.recheckState.bind(gateway);
    gateway.recheckState = () => {
      gateway.emitState({ epoch: 1, cause: 'recheckSame', revision: 5 });
      return gateway.status;
    };
    expect(pipeline.getDocsGate().ok).toBe(true);
    expect(host.previewContent(preview.previewUri)).toContain('## Summary.');
    expect(host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(true);
    gateway.status = makeStatus({ epoch: 2, revision: 6 });
    gateway.recheckState = () => {
      gateway.emitState({ epoch: 2, cause: 'recheckEpoch', revision: 6 });
      return gateway.status;
    };
    pipeline.getDocsGate();
    expect(host.previewContent(preview.previewUri)).toBe('');
    expect(host.contexts.get(HAS_PREVIEW_CONTEXT)).toBe(false);
    expect(gateway.discarded).toEqual(['op-1']);
    expect(staticMessages.at(-1)?.code).toBe('settingsChanged');
    gateway.recheckState = original;
  });

  it('applies in synchronous order recheck -> live document -> consumeOperation -> applyEdit', async () => {
    const { host, gateway, pipeline } = setup();
    installHappyLsp(host, docsLspHandlers());
    gateway.sendQueue.push(okSend());
    await pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    const order: string[] = [];
    const originalGet = host.getOpenDocument.bind(host);
    host.getOpenDocument = (uri: string) => {
      order.push('document');
      return originalGet(uri);
    };
    const originalRecheck = gateway.recheckState.bind(gateway);
    gateway.recheckState = () => {
      order.push('recheck');
      return originalRecheck();
    };
    const originalConsume = gateway.consumeOperation.bind(gateway);
    gateway.consumeOperation = (token, target) => {
      order.push('consume');
      return originalConsume(token, target);
    };
    const originalApply = host.applyEdit.bind(host);
    host.applyEdit = async (edit) => {
      order.push('applyEdit');
      return originalApply(edit);
    };
    await expect(pipeline.applyPreview()).resolves.toEqual({ status: 'applied' });
    const relevant = order.filter((entry) =>
      ['recheck', 'document', 'consume', 'applyEdit'].includes(entry),
    );
    expect(relevant.slice(-4)).toEqual(['recheck', 'document', 'consume', 'applyEdit']);
  });

  it('emits all six report events valid against the real T2 sanitizer', async () => {
    const collect: ReportEvent[] = [];
    const retry = setup();
    // First validation fails once, then succeeds on retry.
    installHappyLsp(retry.host, {
      [LLM_METHODS.docsContext]: [docsContextEnvelope()],
      [LLM_METHODS.validateDocs]: [
        envelope(
          SOURCE_URI,
          1,
          validateDocsResult(false, [{ code: 'doc.empty', message: 'bad' }]),
        ),
        envelope(SOURCE_URI, 1, validateDocsResult()),
      ],
      [LLM_METHODS.validateDocsEdit]: [envelope(SOURCE_URI, 1, validateDocsEditResult())],
    });
    retry.gateway.sendQueue.push(okSend(), okSend());
    await retry.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    await retry.pipeline.applyPreview();
    collect.push(...retry.gateway.reportCalls);

    const discard = setup();
    installHappyLsp(discard.host, docsLspHandlers());
    discard.gateway.sendQueue.push(okSend());
    await discard.pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    await discard.pipeline.discardPreview();
    collect.push(...discard.gateway.reportCalls);
    const names = new Set(collect.map((event) => event.event));
    expect(names).toEqual(
      new Set([
        'llm_request',
        'llm_retry',
        'validation_failed',
        'edit_preview',
        'edit_applied',
        'edit_discarded',
      ]),
    );
    for (const event of collect) {
      expect(sanitizeReportEvent(event)).toEqual(event);
    }
  });

  it('aborts before retry when epoch changes after first invalid validation', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    let calls = 0;
    installHappyLsp(host, {
      [LLM_METHODS.docsContext]: [docsContextEnvelope()],
      [LLM_METHODS.validateDocs]: () => {
        calls += 1;
        if (calls === 1) {
          gateway.status = makeStatus({ epoch: 2, revision: 3 });
          return envelope(
            SOURCE_URI,
            1,
            validateDocsResult(false, [{ code: 'doc.empty', message: 'bad' }]),
          );
        }
        return envelope(SOURCE_URI, 1, validateDocsResult());
      },
    });
    gateway.sendQueue.push(okSend(), okSend());
    const result = await pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(result).toEqual({ status: 'skipped', code: 'settingsChanged' });
    expect(gateway.sendCalls).toHaveLength(1);
    expect(gateway.discarded).toEqual(['op-1']);
    expect(staticMessages.at(-1)?.code).toBe('settingsChanged');
  });

  it('aborts before retry when trust or version changes after the first invalid output', async () => {
    for (const kind of ['trust', 'version'] as const) {
      const { host, gateway, pipeline, staticMessages } = setup();
      let calls = 0;
      installHappyLsp(host, {
        [LLM_METHODS.docsContext]: [docsContextEnvelope()],
        [LLM_METHODS.validateDocs]: () => {
          calls += 1;
          if (calls === 1) {
            if (kind === 'trust') {
              gateway.status = makeStatus({ trusted: false, epoch: 2 });
            } else {
              const doc = host.documents.get(SOURCE_URI)!;
              doc.version = 2;
              doc.text = `${doc.text} `;
            }
            return envelope(
              SOURCE_URI,
              1,
              validateDocsResult(false, [{ code: 'doc.empty', message: 'bad' }]),
            );
          }
          return envelope(SOURCE_URI, 1, validateDocsResult());
        },
      });
      gateway.sendQueue.push(okSend(), okSend());
      const result = await pipeline.runEdit(makeDocsAdapter(), {
        uri: SOURCE_URI,
        position: position(2, 2),
      });
      expect(result, kind).toEqual({
        status: 'skipped',
        code: kind === 'trust' ? 'untrusted' : 'documentChanged',
      });
      expect(gateway.sendCalls, kind).toHaveLength(1);
      expect(gateway.discarded, kind).toEqual(['op-1']);
      expect(staticMessages.at(-1)?.code, kind).toBe(
        kind === 'trust' ? 'untrusted' : 'documentChanged',
      );
    }
  });

  it('runs CRLF and EOF anchors through runEdit and applies an untitled document', async () => {
    const cases: Array<{
      readonly name: string;
      readonly uri: string;
      readonly text: string;
      readonly anchor: Record<string, unknown>;
      readonly editRange: ReturnType<typeof range>;
      readonly symbolRange: ReturnType<typeof range>;
      readonly expected: string;
    }> = [
      {
        name: 'crlf',
        uri: SOURCE_URI,
        text: '@CLASS\r\nDemo\r\n@run[a]\r\n  $result[1]\r\n',
        anchor: {
          mode: 'insertAfterSignature',
          editRange: range(3, 0, 3, 0),
          lineEnding: '\r\n',
          prefix: '',
          suffix: '\r\n',
        },
        editRange: range(3, 0, 3, 0),
        symbolRange: range(2, 0, 4, 0),
        expected:
          '@CLASS\r\nDemo\r\n@run[a]\r\n## Summary.\r\n## a — param.\r\n  $result[1]\r\n',
      },
      {
        name: 'eof',
        uri: 'untitled:Untitled-1',
        text: '@CLASS\nDemo\n@run[a]',
        anchor: {
          mode: 'insertAfterSignature',
          editRange: range(2, 7, 2, 7),
          lineEnding: '\n',
          prefix: '\n',
          suffix: '',
        },
        editRange: range(2, 7, 2, 7),
        symbolRange: range(2, 0, 2, 7),
        expected: '@CLASS\nDemo\n@run[a]\n## Summary.\n## a — param.',
      },
    ];
    for (const entry of cases) {
      const { host, gateway, pipeline } = setup();
      host.documents.clear();
      host.documents.set(entry.uri, {
        uri: entry.uri,
        version: 1,
        instance: {},
        text: entry.text,
      });
      const items: ContextItem[] = [
        {
          id: 'target_signature',
          label: 'target_signature',
          source: entry.uri.startsWith('untitled:') ? 'untitled' : 'workspace',
          uri: entry.uri,
          range: range(2, 0, 2, 7),
          text: '@run[a]',
          category: 'current_code',
        },
        {
          id: 'file_path',
          label: 'file_path',
          source: entry.uri.startsWith('untitled:') ? 'untitled' : 'workspace',
          uri: entry.uri,
          text: entry.uri.startsWith('untitled:') ? 'untitled' : 'src/app.p',
          category: 'file_paths',
        },
      ];
      const context = envelope(entry.uri, 1, {
        target: {
          kind: 'method',
          symbolName: 'run',
          className: 'Demo',
          symbolRange: entry.symbolRange,
          anchor: entry.anchor,
        },
        items,
        totalChars: items.reduce((sum, item) => sum + item.text.length, 0),
      });
      const runtimeDoc = host.documents.get(entry.uri)!;
      host.lspHandler = (method, params) => {
        expect(params.uri).toBe(entry.uri);
        if (method === LLM_METHODS.docsContext) return context;
        if (method === LLM_METHODS.validateDocs) {
          return envelope(entry.uri, 1, validateDocsResult());
        }
        if (method === LLM_METHODS.validateDocsEdit) {
          expect((params.edit as { newText: string }).newText).toContain(
            entry.anchor.lineEnding as string,
          );
          return envelope(entry.uri, 1, validateDocsEditResult());
        }
        return errorEnvelope(entry.uri, 1, 'invalidParams');
      };
      const originalSend = gateway.sendChat.bind(gateway);
      gateway.sendChat = async (handle, parts, opts) => {
        const result = await originalSend(handle, parts, opts);
        if (result.ok) {
          const tokenEntry = gateway.tokens.get(String(result.operationToken));
          if (tokenEntry) tokenEntry.uri = entry.uri;
        }
        return result;
      };
      gateway.sendQueue.push({ ok: true, text: '## Summary.\n## a — param.' });
      const result = await pipeline.runEdit(makeDocsAdapter(), {
        uri: entry.uri,
        position: position(2, 2),
      });
      expect(result, entry.name).toEqual({ status: 'preview-opened' });
      const preview = host.previewDiffs[0]!;
      expect(host.previewContent(preview.previewUri), entry.name).toBe(entry.expected);
      if (entry.name === 'eof') {
        expect(preview.previewUri).toContain('/Untitled-1');
        await expect(pipeline.applyPreview()).resolves.toEqual({ status: 'applied' });
        expect(host.appliedEdits[0]).toEqual({
          uri: entry.uri,
          range: entry.editRange,
          newText: '\n## Summary.\n## a — param.',
        });
      }
      expect(runtimeDoc.text).toBe(entry.text);
    }
  });
});


describe('llm pipeline: generation change during runEdit', () => {
  it('aborts with llmUnavailable and discards the token when the client generation changes after send', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    installHappyLsp(host, docsLspHandlers());
    gateway.sendQueue.push(async () => {
      host.activeClient = { generation: 2, capabilities: capabilities() };
      gateway.tokens.set('op-gen', { uri: SOURCE_URI, version: 1, consumed: false });
      return { ok: true, text: '## Summary.\n## a — param.', operationToken: 'op-gen' as never };
    });
    const result = await pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    expect(result).toEqual({ status: 'skipped', code: 'llmUnavailable' });
    expect(gateway.discarded).toEqual(['op-gen']);
    expect(host.previewDiffs).toHaveLength(0);
    expect(staticMessages.at(-1)?.code).toBe('llmUnavailable');
  });
});


describe('llm pipeline: timeout, late response, cancellation bridge and cache', () => {
  it('times out docsContext after LSP_CONTEXT_TIMEOUT_MS and ignores the late response', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    let resolveLate: (value: unknown) => void = () => undefined;
    host.lspHandler = () =>
      new Promise((resolve) => {
        resolveLate = resolve;
      });
    const pending = pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    await flushMicrotasks();
    expect(host.timers).toHaveLength(1);
    host.advance(5000);
    await expect(pending).resolves.toEqual({ status: 'error', code: 'lspTimeout' });
    expect(staticMessages.at(-1)?.code).toBe('lspTimeout');
    expect(gateway.sendCalls).toHaveLength(0);
    expect(host.previewDiffs).toHaveLength(0);
    expect(host.timers).toHaveLength(0);
    resolveLate(docsContextEnvelope());
    await flushMicrotasks();
    expect(host.previewDiffs).toHaveLength(0);
    expect(gateway.sendCalls).toHaveLength(0);
  });

  it('times out validation after LSP_VALIDATE_TIMEOUT_MS and discards the operation token', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    host.lspHandler = (method) => {
      if (method === LLM_METHODS.docsContext) return docsContextEnvelope();
      if (method === LLM_METHODS.validateDocs) return new Promise(() => undefined);
      return errorEnvelope(SOURCE_URI, 1, 'invalidParams');
    };
    gateway.sendQueue.push(okSend());
    const pending = pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    await flushMicrotasks();
    await flushMicrotasks();
    expect(gateway.sendCalls).toHaveLength(1);
    host.advance(10000);
    await expect(pending).resolves.toEqual({ status: 'error', code: 'lspTimeout' });
    expect(staticMessages.at(-1)?.code).toBe('lspTimeout');
    expect(gateway.discarded).toEqual(['op-1']);
    expect(host.previewDiffs).toHaveLength(0);
    expect(host.timers).toHaveLength(0);
  });

  it('times out during the retry validation and discards both tokens', async () => {
    const { host, gateway, pipeline } = setup();
    let validateCalls = 0;
    host.lspHandler = (method) => {
      if (method === LLM_METHODS.docsContext) return docsContextEnvelope();
      if (method === LLM_METHODS.validateDocs) {
        validateCalls += 1;
        if (validateCalls === 1) {
          return envelope(
            SOURCE_URI,
            1,
            validateDocsResult(false, [{ code: 'doc.empty', message: 'bad' }]),
          );
        }
        return new Promise(() => undefined);
      }
      return errorEnvelope(SOURCE_URI, 1, 'invalidParams');
    };
    gateway.sendQueue.push(okSend(), okSend());
    const pending = pipeline.runEdit(makeDocsAdapter(), {
      uri: SOURCE_URI,
      position: position(2, 2),
    });
    for (let i = 0; i < 12; i++) await flushMicrotasks();
    expect(gateway.sendCalls).toHaveLength(2);
    expect(validateCalls).toBe(2);
    host.advance(10000);
    await expect(pending).resolves.toEqual({ status: 'error', code: 'lspTimeout' });
    expect(gateway.discarded).toEqual(['op-1', 'op-2']);
    expect(gateway.tokens.size).toBe(0);
    expect(host.previewDiffs).toHaveLength(0);
    expect(host.timers).toHaveLength(0);
  });

  it('cancels an in-flight T3 request through the cancellation token during runEdit', async () => {
    const { host, gateway, pipeline, staticMessages } = setup();
    host.lspHandler = () => new Promise(() => undefined);
    const source = createCancelSource();
    const pending = pipeline.runEdit(
      makeDocsAdapter(),
      { uri: SOURCE_URI, position: position(2, 2) },
      { token: source.token },
    );
    await flushMicrotasks();
    expect(host.lspCalls).toHaveLength(1);
    const requestToken = host.lspCalls[0]!.options.token;
    expect(requestToken.isCancellationRequested).toBe(false);
    source.cancel();
    await expect(pending).resolves.toEqual({ status: 'cancelled', code: 'cancelled' });
    expect(requestToken.isCancellationRequested).toBe(true);
    expect(staticMessages).toEqual([]);
    expect(gateway.sendCalls).toHaveLength(0);
    expect(host.previewDiffs).toHaveLength(0);
    expect(host.timers).toHaveLength(0);
  });

  it('bridges cancellation to the production cancellation source immediately and once', () => {
    const source = createCancelSource();
    let calls = 0;
    const link = linkCancellation(source.token, () => {
      calls += 1;
    });
    expect(calls).toBe(0);
    source.cancel();
    expect(calls).toBe(1);
    source.cancel();
    expect(calls).toBe(1);
    link.dispose();

    const already = createCancelSource();
    already.cancel();
    let immediate = 0;
    const linkAlready = linkCancellation(already.token, () => {
      immediate += 1;
    });
    expect(immediate).toBe(1);
    linkAlready.dispose();
  });

  it('caches validated capabilities by client generation', () => {
    const { host, pipeline } = setup();
    host.activeClient = { generation: 1, capabilities: capabilities() };
    expect(pipeline.getDocsGate().ok).toBe(true);
    host.activeClient = { generation: 1, capabilities: { contractVersion: 0 } };
    expect(pipeline.getDocsGate()).toMatchObject({
      ok: true,
      contractVersion: LLM_CONTRACT_VERSION,
      fixWithAiValid: true,
    });
    host.activeClient = { generation: 2, capabilities: { contractVersion: 2 } };
    expect(pipeline.getDocsGate()).toMatchObject({
      ok: false,
      contractVersion: 2,
      reason: 'llmUnavailable',
    });
    host.activeClient = undefined;
    expect(pipeline.getDocsGate()).toMatchObject({ ok: false, clientGeneration: 0 });
  });
});
