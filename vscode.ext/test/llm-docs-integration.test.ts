import { describe, expect, it } from 'vitest';
import {
  LLM_CONTRACT_VERSION,
  llmCapabilities,
  type ChatParts,
  type ContextItem,
  type DocsTarget,
  type ReportEvent,
  type SendResult,
  type Status,
} from '@parser3-apus/llm-contract';
import {
  GENERATE_DOCS_COMMAND,
  docsAdapter,
  registerDocsFeature,
  type DocsActionDocument,
  type DocsActionHost,
  type DocsCodeActionHandler,
} from '../packages/extension/src/llm/docs';
import { createEditPipeline } from '../packages/extension/src/llm/pipeline';
import type {
  ActivePipelineClient,
  DocsProbeCurrent,
  EditFeatureAdapter,
  EditRunOptions,
  EditRunRequest,
  OpenPipelineDocument,
  PipelineGateway,
  PipelineHost,
  PipelinePreviewDiff,
  PipelineRequestOptions,
  PipelineTextEdit,
} from '../packages/extension/src/llm/pipeline';
import { createCancellationTokenSource } from '../packages/extension/src/llm/pipeline/cancellation';
import type { DisposableLike, StaticMessageCode } from '../packages/extension/src/llm/ui/types';

const URI = 'file:///workspace/src/app.p';

function pos(line: number, character: number) {
  return { line, character };
}

function range(startLine: number, startCharacter: number, endLine: number, endCharacter: number) {
  return {
    start: pos(startLine, startCharacter),
    end: pos(endLine, endCharacter),
  };
}

function item(input: {
  id: string;
  label: ContextItem['label'];
  text: string;
  uri?: string;
  source?: ContextItem['source'];
  category?: ContextItem['category'];
  range?: ContextItem['range'];
}): ContextItem {
  return {
    id: input.id,
    label: input.label,
    source: input.source ?? 'workspace',
    uri: input.uri ?? URI,
    ...(input.range ? { range: input.range } : {}),
    text: input.text,
    category: input.category ?? 'current_code',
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

class FakeDocument {
  readonly instance = {};
  version = 1;

  constructor(
    readonly uri: string,
    public text: string,
  ) {}
}

class IntegrationHost implements PipelineHost {
  documents = new Map<string, FakeDocument>();
  previewDiffs: PipelinePreviewDiff[] = [];
  appliedEdits: PipelineTextEdit[] = [];
  messages: Array<{ kind: string; message: string; options?: unknown }> = [];
  staticMessages: Array<{ kind: string; code: StaticMessageCode; actions?: readonly string[] }> = [];
  commands = new Map<string, (...args: unknown[]) => unknown>();
  provider: ((uri: string) => string) | undefined;
  lspCalls: Array<{ method: string; params: Record<string, unknown>; options: PipelineRequestOptions }> = [];
  lspHandler: (method: string, params: Record<string, unknown>) => unknown = () => ({});
  listeners = {
    document: new Set<(uri: string) => void>(),
    close: new Set<(uri: string) => void>(),
    closeTab: new Set<(sessionId: string) => void>(),
    client: new Set<() => void>(),
  };
  activeClient: ActivePipelineClient | undefined = {
    generation: 1,
    capabilities: llmCapabilities(),
  };
  randomCounter = 0;

  openDocument(document: FakeDocument): void {
    this.documents.set(document.uri, document);
  }

  emitDocumentChange(uri: string): void {
    for (const listener of [...this.listeners.document]) listener(uri);
  }

  emitDocumentClose(uri: string): void {
    for (const listener of [...this.listeners.close]) listener(uri);
  }

  withProgress<T>(
    _options: unknown,
    task: (progress: { report(value: { message?: string }): void }, token: { isCancellationRequested: boolean; onCancellationRequested(listener: () => void): DisposableLike }) => Promise<T>,
  ): Promise<T> {
    const source = createCancellationTokenSource();
    return task({ report: () => undefined }, source.token);
  }

  registerPreviewProvider(provider: (uri: string) => string): DisposableLike {
    this.provider = provider;
    return { dispose: () => { if (this.provider === provider) this.provider = undefined; } };
  }

  async openPreviewDiff(preview: PipelinePreviewDiff): Promise<void> {
    this.previewDiffs.push(preview);
  }

  async closePreview(preview: PipelinePreviewDiff): Promise<void> {
    this.previewDiffs = this.previewDiffs.filter((item) => item !== preview);
  }

  getOpenDocument(uri: string): OpenPipelineDocument | undefined {
    const doc = this.documents.get(uri);
    if (!doc) return undefined;
    return {
      uri: doc.uri,
      instance: doc.instance,
      get version() {
        return doc.version;
      },
      getText: () => doc.text,
    };
  }

  async applyEdit(edit: PipelineTextEdit): Promise<boolean> {
    this.appliedEdits.push(edit);
    return true;
  }

  async showMessage(kind: string, message: string, options?: unknown): Promise<string | undefined> {
    this.messages.push({ kind, message, options });
    return undefined;
  }

  async executeCommand(_commandId: string): Promise<unknown> {
    return undefined;
  }

  registerCommand(commandId: string, handler: (...args: unknown[]) => unknown): DisposableLike {
    this.commands.set(commandId, handler);
    return { dispose: () => this.commands.delete(commandId) };
  }

  setContext(): void {
    // no-op
  }

  onDidChangeDocument(listener: (uri: string) => void): DisposableLike {
    this.listeners.document.add(listener);
    return { dispose: () => this.listeners.document.delete(listener) };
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

  getActiveClient(): ActivePipelineClient | undefined {
    return this.activeClient;
  }

  requestLsp(
    method: string,
    params: Record<string, unknown>,
    requestOptions: PipelineRequestOptions,
  ): Promise<unknown> {
    this.lspCalls.push({ method, params, options: requestOptions });
    try {
      return Promise.resolve(this.lspHandler(method, params));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  setTimeout(fn: () => void, ms: number): unknown {
    return setTimeout(fn, ms);
  }

  clearTimeout(handle: unknown): void {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  }

  now(): number {
    return 100;
  }

  cryptoRandomId(): string {
    this.randomCounter += 1;
    return `session-${this.randomCounter}`;
  }
}

class IntegrationGateway implements PipelineGateway {
  status = makeStatus();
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
  prepareCalls: Array<{ feature: string; items: readonly ContextItem[] }> = [];
  sendCalls: Array<{ handle: unknown; parts: ChatParts }> = [];
  reportCalls: ReportEvent[] = [];
  tokens = new Map<string, { uri: string; version: number; consumed: boolean }>();
  discarded: string[] = [];
  consumed: string[] = [];
  sendQueue: SendResult[] = [];
  prepareError: { ok: false; code: string } | undefined;
  currentUri = URI;
  nextToken = 1;
  preparedMeta?: readonly { id: string; label: ContextItem['label']; category: ContextItem['category'] }[];

  onStateChange(_listener: (change: { epoch: number; cause: string; revision: number }) => void): () => void {
    return () => undefined;
  }

  recheckState(): Status {
    return this.status;
  }

  getStatus(): Status {
    return this.status;
  }

  readSettings() {
    return { ...this.settings };
  }

  prepareContext(
    feature: string,
    _current: { uri: string; version: number },
    items: readonly ContextItem[],
  ): { ok: true; handle: object } | { ok: false; code: string } {
    this.prepareCalls.push({ feature, items });
    if (this.prepareError) return this.prepareError;
    return { ok: true, handle: { id: `handle-${this.prepareCalls.length}` } };
  }

  preparedItems(_handle: unknown) {
    if (this.preparedMeta) return this.preparedMeta;
    const last = this.prepareCalls.at(-1);
    return (last?.items ?? []).map((entry) => ({
      id: entry.id,
      label: entry.label,
      category: entry.category,
    }));
  }

  async sendChat(handle: unknown, parts: ChatParts): Promise<SendResult> {
    this.sendCalls.push({ handle, parts });
    const next = this.sendQueue.shift();
    if (!next) return { ok: false, code: 'endpointError' } as never;
    if (next.ok) {
      const token = `op-${this.nextToken++}`;
      this.tokens.set(token, { uri: this.currentUri, version: 1, consumed: false });
      return { ...next, operationToken: token as never };
    }
    return next;
  }

  peekOperation(token: string): boolean {
    const entry = this.tokens.get(token);
    return Boolean(entry && !entry.consumed);
  }

  discardOperation(token: string): void {
    this.discarded.push(token);
    this.tokens.delete(token);
  }

  consumeOperation(
    token: string,
    target: { uri: string; version: number },
  ): { ok: true } | { ok: false; code: string } {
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

function targetFor(
  kind: 'method' | 'class' | 'emptyDocPlaceholder',
  text: string,
): DocsTarget {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  if (kind === 'class') {
    return {
      kind: 'class',
      symbolName: 'Demo',
      symbolRange: range(0, 0, 1, 4),
      anchor: {
        mode: 'insertAfterClassName',
        editRange: range(2, 0, 2, 0),
        lineEnding: eol,
        prefix: eol,
        suffix: eol + eol,
      },
    };
  }
  const signatureLine = lines.findIndex((line) => line.startsWith('@run'));
  if (kind === 'emptyDocPlaceholder') {
    const placeholderLine = lines.findIndex(
      (line, index) => index > signatureLine && line.trim() === '##',
    );
    return {
      kind: 'emptyDocPlaceholder',
      symbolKind: 'method',
      symbolName: 'run',
      className: 'Demo',
      symbolRange: range(signatureLine, 0, signatureLine + 2, 0),
      anchor: {
        mode: 'replacePlaceholder',
        editRange: range(placeholderLine, 0, placeholderLine + 1, 0),
        lineEnding: eol,
        prefix: '',
        suffix: eol,
      },
    };
  }
  const oldDocsLine = lines.findIndex(
    (line, index) => index > signatureLine && line.startsWith('## Old.'),
  );
  if (oldDocsLine >= 0) {
    return {
      kind: 'method',
      symbolName: 'run',
      className: 'Demo',
      symbolRange: range(signatureLine, 0, oldDocsLine + 2, 0),
      anchor: {
        mode: 'replaceExistingDocs',
        editRange: range(oldDocsLine, 0, oldDocsLine + 1, 0),
        lineEnding: eol,
        prefix: '',
        suffix: eol,
      },
    };
  }
  if (text.endsWith(eol)) {
    const editLine = signatureLine + 1;
    return {
      kind: 'method',
      symbolName: 'run',
      className: 'Demo',
      symbolRange: range(signatureLine, 0, lines.length - 1, 0),
      anchor: {
        mode: 'insertAfterSignature',
        editRange: range(editLine, 0, editLine, 0),
        lineEnding: eol,
        prefix: '',
        suffix: eol,
      },
    };
  }
  const signatureLength = lines[signatureLine]!.length;
  return {
    kind: 'method',
    symbolName: 'run',
    className: 'Demo',
    symbolRange: range(signatureLine, 0, signatureLine, signatureLength),
    anchor: {
      mode: 'insertAfterSignature',
      editRange: range(signatureLine, signatureLength, signatureLine, signatureLength),
      lineEnding: eol,
      prefix: eol,
      suffix: '',
    },
  };
}

function contextEnvelope(uri: string, version: number, target: DocsTarget) {
  const source: ContextItem['source'] = uri.startsWith('untitled:') ? 'untitled' : 'workspace';
  const items = [
    item({
      id: 'target_signature',
      label: 'target_signature',
      text: '@run[a]',
      uri,
      source,
      range: target.symbolRange,
    }),
    item({
      id: 'file_path',
      label: 'file_path',
      text: uri.startsWith('untitled:') ? 'Untitled-1' : 'src/app.p',
      uri,
      source,
      category: 'file_paths',
    }),
  ];
  return {
    contractVersion: LLM_CONTRACT_VERSION,
    ok: true as const,
    uri,
    version,
    result: {
      target,
      items,
      totalChars: items.reduce((sum, entry) => sum + entry.text.length, 0),
    },
  };
}

function validateResult(valid: boolean, errors: unknown[] = []) {
  return {
    valid,
    errors,
    errorsTruncated: false,
  };
}

function validateEditResult(valid: boolean, errors: unknown[] = []) {
  return {
    ...validateResult(valid, errors),
    summary: { parseErrors: 0, introducedDiagnostics: 0 },
  };
}

function envelope(uri: string, version: number, result: unknown) {
  return {
    contractVersion: LLM_CONTRACT_VERSION,
    ok: true as const,
    uri,
    version,
    result,
  };
}

function installDocsLsp(
  host: IntegrationHost,
  text: string,
  options: {
    targetKind?: 'method' | 'class' | 'emptyDocPlaceholder';
    validateDocsQueue?: Array<ReturnType<typeof validateResult>>;
    validateEditQueue?: Array<ReturnType<typeof validateEditResult>>;
    validateDocsErrorReason?: string;
    action?: 'generate' | 'regenerate';
    triggerPosition?: { line: number; character: number };
  } = {},
): { target: DocsTarget; calls: string[] } {
  const kind = options.targetKind ?? 'method';
  const target = targetFor(kind, text);
  const validateDocs = options.validateDocsQueue ?? [validateResult(true)];
  const validateEdit = options.validateEditQueue ?? [validateEditResult(true)];
  const calls: string[] = [];
  const triggerLine = options.triggerPosition?.line ?? 2;
  const triggerLineText = text.split(/\r?\n/)[triggerLine] ?? '';
  const triggerRange = range(triggerLine, 0, triggerLine, triggerLineText.length);
  host.lspHandler = (method, params) => {
    calls.push(method);
    if (method === 'parser3-apus/llm/docsTrigger') {
      return envelope(String(params.uri), Number(params.version), {
        available: true,
        action: options.action ?? (kind === 'emptyDocPlaceholder' ? 'generate' : 'regenerate'),
        targetKind: kind,
        triggerRanges: [triggerRange],
      });
    }
    if (method === 'parser3-apus/llm/docsContext') {
      return contextEnvelope(String(params.uri), Number(params.version), target);
    }
    if (method === 'parser3-apus/llm/validateDocs') {
      if (options.validateDocsErrorReason) {
        return {
          contractVersion: LLM_CONTRACT_VERSION,
          ok: false,
          reason: options.validateDocsErrorReason,
          uri: String(params.uri),
          version: Number(params.version),
        };
      }
      const next = validateDocs.length > 1 ? validateDocs.shift()! : validateDocs[0]!;
      return envelope(String(params.uri), Number(params.version), next);
    }
    if (method === 'parser3-apus/llm/validateDocsEdit') {
      const next = validateEdit.length > 1 ? validateEdit.shift()! : validateEdit[0]!;
      return envelope(String(params.uri), Number(params.version), next);
    }
    return {
      contractVersion: LLM_CONTRACT_VERSION,
      ok: false,
      reason: 'invalidParams',
    };
  };
  return { target, calls };
}

function setupIntegration(
  text: string,
  options: { version?: number; uri?: string; status?: Partial<Status> } = {},
) {
  const host = new IntegrationHost();
  const gateway = new IntegrationGateway();
  if (options.status) gateway.status = makeStatus(options.status);
  const document = new FakeDocument(options.uri ?? URI, text);
  document.version = options.version ?? 1;
  gateway.currentUri = document.uri;
  host.openDocument(document);
  let notifierErrors = 0;
  let notifierSuccesses: string[] = [];
  const pipeline = createEditPipeline({
    gateway,
    notifier: {
      reportError: () => {
        notifierErrors += 1;
      },
      reportSuccess: (feature) => {
        notifierSuccesses.push(feature);
      },
      reset: () => undefined,
    },
    showStaticMessage: (kind, code, actions) => {
      host.staticMessages.push({ kind, code, ...(actions ? { actions } : {}) });
    },
    host,
  });
  return {
    host,
    gateway,
    document,
    pipeline,
    notifierErrors: () => notifierErrors,
    notifierSuccesses: () => notifierSuccesses,
  };
}

function docsHost(
  pipeline: ReturnType<typeof createEditPipeline>,
  document: FakeDocument,
  options: { active?: boolean } = {},
): {
  host: DocsActionHost;
  readonly actionHandler: DocsCodeActionHandler | undefined;
  commandHandlers: Map<string, (...args: unknown[]) => unknown>;
  staticMessages: Array<{ kind: string; code: StaticMessageCode; actions?: readonly string[] }>;
} {
  const actionDocument: DocsActionDocument = {
    uri: document.uri,
    get version() {
      return document.version;
    },
    instance: document.instance,
    languageId: 'parser3',
  };
  const commandHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const staticMessages: Array<{ kind: string; code: StaticMessageCode; actions?: readonly string[] }> = [];
  let actionHandler: DocsCodeActionHandler | undefined;
  const host: DocsActionHost = {
    getDocsGate: () => pipeline.getDocsGate(),
    getOpenDocument: (uri) => (uri === actionDocument.uri ? actionDocument : undefined),
    getActiveDocument: () => (options.active === false ? undefined : actionDocument),
    getSelections: () => [range(2, 2, 2, 2)],
    getSelection: () => range(2, 2, 2, 2),
    probeDocsTrigger: (current: DocsProbeCurrent, position, probeOptions) =>
      pipeline.probeDocsTrigger(current, position, probeOptions),
    runEdit: (adapter, request: EditRunRequest, runOptions?: EditRunOptions) =>
      pipeline.runEdit(adapter, request, runOptions),
    registerCommand: (id, handler) => {
      commandHandlers.set(id, handler);
      return { dispose: () => commandHandlers.delete(id) };
    },
    registerCodeActionProvider: (handler) => {
      actionHandler = handler;
      return { dispose: () => { actionHandler = undefined; } };
    },
    showStaticMessage: (kind, code, actions) => {
      staticMessages.push({ kind, code, ...(actions ? { actions } : {}) });
    },
    executeCommand: async () => undefined,
    onDidChangeDocument: () => ({ dispose: () => undefined }),
    onDidChangeActiveEditor: () => ({ dispose: () => undefined }),
  };
  return {
    host,
    get actionHandler() {
      return actionHandler;
    },
    commandHandlers,
    staticMessages,
  };
}

describe('llm docs feature integration with real T5 pipeline', () => {
  it('runs Generate/Regenerate through preview and explicit apply for method, class and placeholder', async () => {
    const texts: Array<{
      name: string;
      text: string;
      kind: 'method' | 'class' | 'emptyDocPlaceholder';
      action: 'generate' | 'regenerate';
      expectedTitle: string;
      expectedRange: ReturnType<typeof range>;
      expectedNewText: string;
      response: string;
      probePosition?: ReturnType<typeof pos>;
    }> = [
      {
        name: 'method',
        text: '@CLASS\nDemo\n@run[a]\n  $result[$a]\n',
        kind: 'method',
        action: 'generate',
        expectedTitle: 'Generate Documentation',
        expectedRange: range(3, 0, 3, 0),
        expectedNewText: '## Summary.\n## a — param.\n',
        response: '## Summary.\n## a — param.',
      },
      {
        name: 'existing docs regenerate',
        text: '@CLASS\nDemo\n@run[a]\n## Old.\n  $result[$a]\n',
        kind: 'method',
        action: 'regenerate',
        expectedTitle: 'Regenerate Documentation',
        expectedRange: range(3, 0, 4, 0),
        expectedNewText: '## New summary.\n## a — param.\n',
        response: '## New summary.\n## a — param.',
      },
      {
        name: 'placeholder',
        text: '@CLASS\nDemo\n@run[a]\n##\n  $result[$a]\n',
        kind: 'emptyDocPlaceholder',
        action: 'generate',
        expectedTitle: 'Generate Documentation',
        expectedRange: range(3, 0, 4, 0),
        expectedNewText: '## Filled.\n## a — param.\n',
        response: '## Filled.\n## a — param.',
      },
      {
        name: 'class',
        text: '@CLASS\nDemo\n\n@BASE foo\n@run[]\n  $result[1]\n',
        kind: 'class',
        action: 'generate',
        expectedTitle: 'Generate Documentation',
        expectedRange: range(2, 0, 2, 0),
        expectedNewText: '\n## Class docs.\n\n',
        response: '## Class docs.',
        probePosition: pos(1, 2),
      },
      {
        name: 'class without blank line',
        text: '@CLASS\nDemo\n@BASE foo\n@run[]\n  $result[1]\n',
        kind: 'class',
        action: 'generate',
        expectedTitle: 'Generate Documentation',
        expectedRange: range(2, 0, 2, 0),
        expectedNewText: '\n## Class docs.\n\n',
        response: '## Class docs.',
        probePosition: pos(1, 2),
      },
      {
        name: 'class with multiple blank lines',
        text: '@CLASS\nDemo\n\n\n@BASE foo\n@run[]\n  $result[1]\n',
        kind: 'class',
        action: 'generate',
        expectedTitle: 'Generate Documentation',
        expectedRange: range(2, 0, 2, 0),
        expectedNewText: '\n## Class docs.\n\n',
        response: '## Class docs.',
        probePosition: pos(1, 2),
      },
      {
        name: 'nolint anchor',
        text: '@CLASS\nDemo\n@run[a]\n# nolint: method-doc-args\n  $result[$a]\n',
        kind: 'method',
        action: 'generate',
        expectedTitle: 'Generate Documentation',
        expectedRange: range(3, 0, 3, 0),
        expectedNewText: '## Summary.\n## a — param.\n',
        response: '## Summary.\n## a — param.',
      },
      {
        name: 'CRLF anchor',
        text: '@CLASS\r\nDemo\r\n@run[a]\r\n  $result[$a]\r\n',
        kind: 'method',
        action: 'generate',
        expectedTitle: 'Generate Documentation',
        expectedRange: range(3, 0, 3, 0),
        expectedNewText: '## Summary.\r\n## a — param.\r\n',
        response: '## Summary.\n## a — param.',
      },
      {
        name: 'EOF without EOL',
        text: '@CLASS\nDemo\n@run[a]',
        kind: 'method',
        action: 'generate',
        expectedTitle: 'Generate Documentation',
        expectedRange: range(2, 7, 2, 7),
        expectedNewText: '\n## Summary.\n## a — param.',
        response: '## Summary.\n## a — param.',
      },
    ];
    for (const testCase of texts) {
      const setupResult = setupIntegration(testCase.text);
      const probePosition = testCase.probePosition ?? pos(2, 2);
      installDocsLsp(setupResult.host, testCase.text, {
        targetKind: testCase.kind,
        action: testCase.action,
        triggerPosition: probePosition,
      });
      setupResult.gateway.sendQueue.push({ ok: true, text: testCase.response });
      const actionHost = docsHost(setupResult.pipeline, setupResult.document);
      const feature = registerDocsFeature({ host: actionHost.host });
      const actions = await actionHost.actionHandler!(
        {
          uri: URI,
          version: 1,
          instance: setupResult.document.instance,
          languageId: 'parser3',
        },
        { start: probePosition, end: probePosition },
        {},
      );
      expect(actions, testCase.name).toHaveLength(1);
      expect(actions[0]!.title, testCase.name).toBe(testCase.expectedTitle);
      expect(
        setupResult.host.lspCalls.filter((call) => call.method === 'parser3-apus/llm/docsTrigger'),
        testCase.name,
      ).toHaveLength(1);
      expect(
        setupResult.host.lspCalls.filter((call) => call.method === 'parser3-apus/llm/docsContext'),
        testCase.name,
      ).toHaveLength(0);
      const handler = actionHost.commandHandlers.get(GENERATE_DOCS_COMMAND)!;
      await handler(actions[0]!.command.arguments[0]);
      expect(setupResult.host.previewDiffs, testCase.name).toHaveLength(1);
      expect(setupResult.host.previewDiffs[0]!.title, testCase.name).toContain('Parser3 APUS LLM Preview:');
      expect(setupResult.host.appliedEdits, testCase.name).toEqual([]);
      expect(setupResult.host.provider?.(setupResult.host.previewDiffs[0]!.previewUri), testCase.name).toContain(
        testCase.response.split('\n')[0],
      );
      expect(await setupResult.pipeline.applyPreview(), testCase.name).toEqual({ status: 'applied' });
      expect(setupResult.host.appliedEdits, testCase.name).toHaveLength(1);
      expect(setupResult.host.appliedEdits[0]!.range, testCase.name).toEqual(testCase.expectedRange);
      expect(setupResult.host.appliedEdits[0]!.newText, testCase.name).toBe(testCase.expectedNewText);
      feature.dispose();
      setupResult.pipeline.dispose();
    }
  });

  it('retries once on invalid docs with closed codes, then previews only valid output', async () => {
    const text = '@CLASS\nDemo\n@run[a]\n  $result[$a]\n';
    const setupResult = setupIntegration(text);
    installDocsLsp(setupResult.host, text, {
      validateDocsQueue: [
        validateResult(false, [
          {
            code: 'doc.unknown_param',
            message: 'SENTINEL_RAW_MESSAGE',
            relativeLine: 2,
            identifier: 'badParam',
          },
        ]),
        validateResult(true),
      ],
    });
    setupResult.gateway.sendQueue.push(
      { ok: true, text: '## Wrong.\n## badParam — bad.' },
      { ok: true, text: '## Summary.\n## a — param.' },
    );
    const result = await setupResult.pipeline.runEdit(
      docsAdapter,
      { uri: URI, position: pos(2, 2) },
      { expectedVersion: 1 },
    );
    expect(result).toEqual({ status: 'preview-opened' });
    expect(setupResult.gateway.sendCalls).toHaveLength(2);
    expect(setupResult.host.previewDiffs).toHaveLength(1);
    expect(setupResult.host.lspCalls.filter((call) => call.method === 'parser3-apus/llm/validateDocs')).toHaveLength(2);
    const retryParts = setupResult.gateway.sendCalls[1]!.parts;
    const retryUser = retryParts.messages[1]!.parts
      .filter((part) => part.kind === 'static')
      .map((part) => (part.kind === 'static' ? part.text : ''))
      .join('\n');
    expect(retryUser).toContain('doc.unknown_param');
    expect(retryUser).not.toContain('SENTINEL_RAW_MESSAGE');
    expect(setupResult.host.appliedEdits).toHaveLength(0);
    setupResult.pipeline.dispose();
  });

  it('stops after second invalid response and on send/version/cancel failures without edits', async () => {
    const text = '@CLASS\nDemo\n@run[a]\n  $result[$a]\n';
    const invalid = validateResult(false, [{ code: 'doc.empty', message: 'empty' }]);
    const twice = setupIntegration(text);
    installDocsLsp(twice.host, text, {
      validateDocsQueue: [invalid, invalid],
    });
    twice.gateway.sendQueue.push(
      { ok: true, text: '## Bad.' },
      { ok: true, text: '## Still bad.' },
    );
    expect(
      await twice.pipeline.runEdit(docsAdapter, { uri: URI, position: pos(2, 2) }, { expectedVersion: 1 }),
    ).toEqual({ status: 'error', code: 'validationFailed' });
    expect(twice.host.previewDiffs).toHaveLength(0);
    expect(twice.host.appliedEdits).toHaveLength(0);
    expect(twice.gateway.sendCalls).toHaveLength(2);
    expect(twice.host.staticMessages.at(-1)).toMatchObject({ code: 'validationFailed' });

    const sendError = setupIntegration(text);
    installDocsLsp(sendError.host, text);
    sendError.gateway.sendQueue.push({ ok: false, code: 'authRequired', kind: 'auth', status: 401 });
    expect(
      await sendError.pipeline.runEdit(docsAdapter, { uri: URI, position: pos(2, 2) }, { expectedVersion: 1 }),
    ).toEqual({ status: 'error', code: 'authRequired' });
    expect(sendError.host.previewDiffs).toHaveLength(0);
    expect(sendError.host.appliedEdits).toHaveLength(0);
    expect(sendError.notifierErrors()).toBe(1);

    const stale = setupIntegration(text);
    installDocsLsp(stale.host, text);
    expect(
      await stale.pipeline.runEdit(docsAdapter, { uri: URI, position: pos(2, 2) }, { expectedVersion: 2 }),
    ).toEqual({ status: 'skipped', code: 'staleVersion' });
    expect(stale.host.lspCalls).toHaveLength(0);
    expect(stale.host.previewDiffs).toHaveLength(0);
    expect(stale.host.staticMessages.at(-1)).toMatchObject({ code: 'staleVersion' });

    const closed = setupIntegration(text);
    installDocsLsp(closed.host, text);
    closed.host.documents.delete(URI);
    closed.host.emitDocumentClose(URI);
    expect(
      await closed.pipeline.runEdit(docsAdapter, { uri: URI, position: pos(2, 2) }, { expectedVersion: 1 }),
    ).toEqual({ status: 'skipped', code: 'documentNotOpen' });
    expect(closed.host.lspCalls).toHaveLength(0);

    const cancelled = setupIntegration(text);
    installDocsLsp(cancelled.host, text);
    const source = createCancellationTokenSource();
    source.cancel();
    expect(
      await cancelled.pipeline.runEdit(
        docsAdapter,
        { uri: URI, position: pos(2, 2) },
        { expectedVersion: 1, token: source.token },
      ),
    ).toEqual({ status: 'cancelled', code: 'cancelled' });
    expect(cancelled.host.lspCalls).toHaveLength(0);
    expect(cancelled.host.previewDiffs).toHaveLength(0);
    expect(cancelled.host.appliedEdits).toHaveLength(0);
  });
  it('supports untitled documents and refuses prepare/egress failures without network', async () => {
    const untitledUri = 'untitled:Untitled-1';
    const text = '@CLASS\nDemo\n@run[a]\n  $result[$a]\n';
    const untitled = setupIntegration(text, { uri: untitledUri });
    installDocsLsp(untitled.host, text, { action: 'generate' });
    untitled.gateway.sendQueue.push({ ok: true, text: '## Summary.\n## a — param.' });
    const actionHost = docsHost(untitled.pipeline, untitled.document);
    const feature = registerDocsFeature({ host: actionHost.host });
    const actions = await actionHost.actionHandler!(
      {
        uri: untitledUri,
        version: 1,
        instance: untitled.document.instance,
        languageId: 'parser3',
      },
      range(2, 2, 2, 2),
      {},
    );
    expect(actions).toHaveLength(1);
    await actionHost.commandHandlers.get(GENERATE_DOCS_COMMAND)!(actions[0]!.command.arguments[0]);
    expect(untitled.host.previewDiffs).toHaveLength(1);
    expect(untitled.host.appliedEdits).toHaveLength(0);
    expect(await untitled.pipeline.applyPreview()).toEqual({ status: 'applied' });
    expect(untitled.host.appliedEdits).toHaveLength(1);
    feature.dispose();
    untitled.pipeline.dispose();

    for (const code of ['sourceNotAllowed', 'filterFailed']) {
      const refused = setupIntegration(text);
      installDocsLsp(refused.host, text, { action: 'generate' });
      refused.gateway.prepareError = { ok: false, code };
      const refusedHost = docsHost(refused.pipeline, refused.document);
      const refusedFeature = registerDocsFeature({ host: refusedHost.host });
      const providerActions = await refusedHost.actionHandler!(
        {
          uri: URI,
          version: 1,
          instance: refused.document.instance,
          languageId: 'parser3',
        },
        range(2, 2, 2, 2),
        {},
      );
      expect(providerActions, code).toHaveLength(1);
      await refusedHost.commandHandlers.get(GENERATE_DOCS_COMMAND)!(
        providerActions[0]!.command.arguments[0],
      );
      expect(refused.gateway.sendCalls, code).toHaveLength(0);
      expect(refused.host.previewDiffs, code).toHaveLength(0);
      expect(refused.host.appliedEdits, code).toHaveLength(0);
      expect(refused.notifierErrors(), code).toBe(1);
      refusedFeature.dispose();
      refused.pipeline.dispose();
    }
  });

  it('maps optionModelUnavailable only from pipeline validation and all send/config/trust failures without edits', async () => {
    const text = '@CLASS\nDemo\n@run[a]\n  $result[$a]\n';
    const optionUnavailable = setupIntegration(text);
    installDocsLsp(optionUnavailable.host, text, {
      action: 'generate',
      validateDocsErrorReason: 'optionModelUnavailable',
    });
    optionUnavailable.gateway.sendQueue.push({ ok: true, text: '## Summary.\n## a.opt — x.' });
    const providerHost = docsHost(optionUnavailable.pipeline, optionUnavailable.document);
    const optionFeature = registerDocsFeature({ host: providerHost.host });
    const action = await providerHost.actionHandler!(
      {
        uri: URI,
        version: 1,
        instance: optionUnavailable.document.instance,
        languageId: 'parser3',
      },
      range(2, 2, 2, 2),
      {},
    );
    expect(action).toHaveLength(1);
    await providerHost.commandHandlers.get(GENERATE_DOCS_COMMAND)!(action[0]!.command.arguments[0]);
    expect(optionUnavailable.host.previewDiffs).toHaveLength(0);
    expect(optionUnavailable.host.appliedEdits).toHaveLength(0);
    expect(optionUnavailable.host.staticMessages.at(-1)).toMatchObject({
      code: 'optionModelUnavailable',
    });
    optionFeature.dispose();
    optionUnavailable.pipeline.dispose();

    const sendErrors: SendResult[] = [
      { ok: false, code: 'authRequired', kind: 'auth', status: 401 },
      { ok: false, code: 'paymentRequired', kind: 'payment', status: 402 },
      { ok: false, code: 'rateLimited', kind: 'rateLimit', status: 429 },
      {
        ok: false,
        code: 'endpointError',
        kind: 'server',
        subkind: 'serverError',
        status: 500,
      },
      { ok: false, code: 'secretDetected' },
      { ok: false, code: 'configError' },
    ];
    for (const sendError of sendErrors) {
      const setupResult = setupIntegration(text);
      installDocsLsp(setupResult.host, text, { action: 'generate' });
      setupResult.gateway.sendQueue.push(sendError);
      const result = await setupResult.pipeline.runEdit(
        docsAdapter,
        { uri: URI, position: pos(2, 2) },
        { expectedVersion: 1 },
      );
      const expectedCode = sendError.ok ? 'ok' : sendError.code;
      expect(result, expectedCode).toEqual({ status: 'error', code: expectedCode });
      expect(setupResult.host.previewDiffs, expectedCode).toHaveLength(0);
      expect(setupResult.host.appliedEdits, expectedCode).toHaveLength(0);
      expect(setupResult.notifierErrors(), expectedCode).toBeGreaterThanOrEqual(1);
      setupResult.pipeline.dispose();
    }

    for (const [name, overrides, expectedCode] of [
      ['configError', { configError: { code: 'connectionInvalid' } }, 'configError'],
      ['untrusted', { trusted: false }, 'untrusted'],
    ] as const) {
      const setupResult = setupIntegration(text, { status: overrides });
      installDocsLsp(setupResult.host, text, { action: 'generate' });
      const result = await setupResult.pipeline.runEdit(
        docsAdapter,
        { uri: URI, position: pos(2, 2) },
        { expectedVersion: 1 },
      );
      expect(result, name).toEqual({ status: 'skipped', code: expectedCode });
      expect(setupResult.host.lspCalls, name).toHaveLength(0);
      expect(setupResult.host.previewDiffs, name).toHaveLength(0);
      expect(setupResult.host.appliedEdits, name).toHaveLength(0);
      setupResult.pipeline.dispose();
    }
  });

});
