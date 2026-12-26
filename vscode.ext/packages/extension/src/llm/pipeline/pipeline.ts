import * as path from 'node:path';
import {
  FEATURE_CONTEXT_CONTRACT,
  LLM_CONTRACT_VERSION,
  LSP_CONTEXT_TIMEOUT_MS,
  LSP_VALIDATE_TIMEOUT_MS,
  MAX_FIX_OUTPUT_CHARS,
  MAX_PROMPT_CHARS,
} from '@parser3-apus/llm-contract';
import type {
  ChatParts,
  ContextItem,
  DocAnchor,
  DocsTarget,
  ExtractionIssue,
  FixDiagnosticRef,
  FixTarget,
  LlmFeature,
  Position,
  Range,
  ReportEvent,
  Status,
  TextPart,
  ValidationIssue,
  ValidationIssueCode,
} from '@parser3-apus/llm-contract';
import { CancellationTokenSource, abortedSignalToken } from './cancellation';
import {
  callDocsContext,
  callDocsTrigger,
  callFixContext,
  callValidateCandidateEdit,
  callValidateDocs,
  callValidateDocsEdit,
  docsAssembly,
  isContractCompatible,
  parseCandidateEol,
  positionOffset,
  validateExtractionResult,
  validateLlmCapabilities,
} from './contract';
import type {
  ActivePipelineClient,
  BuildTemplatesInput,
  CreateEditPipelineOptions,
  DocsProbeCurrent,
  DocsProbeOptions,
  DocsProbeResult,
  EditFeatureAdapter,
  EditPipeline,
  EditRunRequest,
  EditRunResult,
  EditTargetMeta,
  EditTemplates,
  ExtractResult,
  LlmFeatureGate,
  OpenPipelineDocument,
  PipelineCancellationToken,
  PipelineGateway,
  PipelineHost,
  PipelineNotifier,
  PipelinePreviewDiff,
  PipelineShowStaticMessage,
  PipelineTextEdit,
  RetryIssue,
  RunEditOptions,
} from './types';
import type { DisposableLike } from '../ui/types';

const APPLY_COMMAND = 'parser3-apus.llm.applyPreview';
const DISCARD_COMMAND = 'parser3-apus.llm.discardPreview';
const HAS_PREVIEW_CONTEXT = 'parser3-apus.llm.hasPreview';
const MAX_PROBE_CACHE = 50;
const MAX_RETRY_ISSUES = 10;
const PREVIEW_SCHEME = 'parser3-apus-llm-preview';

type StaticSeverity = 'info' | 'warning' | 'error';

const WARNING_STATIC = new Set([
  'untrusted',
  'disabled',
  'consentRequired',
  'keyRequired',
  'modelRequired',
  'settingsChanged',
  'staleVersion',
  'documentChanged',
  'noTarget',
  'unsupportedSymbol',
  'notEligible',
  'indexNotReady',
  'optionModelUnavailable',
  'operationInvalid',
  'invalidConsentSelection',
]);

const CODE_STATIC: Readonly<Record<string, string>> = Object.freeze({
  untrusted: 'untrusted',
  disabled: 'disabled',
  configError: 'configError',
  modelRequired: 'modelRequired',
  consentRequired: 'consentRequired',
  keyRequired: 'keyRequired',
  llmUnavailable: 'llmUnavailable',
  lspTimeout: 'lspTimeout',
  contractError: 'contractError',
  documentChanged: 'documentChanged',
  settingsChanged: 'settingsChanged',
  staleVersion: 'staleVersion',
  documentNotOpen: 'documentNotOpen',
  invalidPosition: 'invalidPosition',
  sourceNotAllowed: 'sourceNotAllowed',
  limitExceeded: 'limitExceeded',
  optionModelUnavailable: 'optionModelUnavailable',
  indexNotReady: 'indexNotReady',
  noTarget: 'noTarget',
  unsupportedSymbol: 'unsupportedSymbol',
  notEligible: 'notEligible',
  previewApplyFailed: 'previewApplyFailed',
  operationInvalid: 'operationInvalid',
  validationFailed: 'validationFailed',
  'output.invalid': 'output.invalid',
  cancelled: 'cancelled',
  aborted: 'cancelled',
  epochChanged: 'settingsChanged',
  consentStale: 'settingsChanged',
  invalidRange: 'validationFailed',
  invalidParams: 'validationFailed',
  targetNotFound: 'validationFailed',
  invalidRequest: 'validationFailed',
});

const SILENT_GATEWAY_CODES = new Set([
  'cancelled',
  'aborted',
  'epochChanged',
  'consentStale',
]);

interface DocumentSnapshot {
  readonly uri: string;
  readonly instance: object;
  readonly version: number;
  readonly text: string;
}

interface PreviewSession {
  readonly id: string;
  readonly feature: 'docs' | 'fix';
  readonly uri: string;
  readonly instance: object;
  readonly version: number;
  readonly epoch: number;
  readonly token: string;
  readonly range: Range;
  readonly newText: string;
  readonly preview: PipelinePreviewDiff;
  readonly previewUri: string;
  readonly createdAt: number;
  state: 'open' | 'applying' | 'closed';
}

interface InFlightProbe {
  readonly key: string;
  readonly uri: string;
  readonly source: CancellationTokenSource;
  promise: Promise<DocsProbeResult>;
  participants: number;
  settled: boolean;
}

interface ProbeWaitOptions {
  readonly signal?: AbortSignal;
  readonly token?: PipelineCancellationToken;
}

function makeCancelSource(): { readonly source: CancellationTokenSource } {
  return { source: new CancellationTokenSource() };
}

function linkToken(
  source: CancellationTokenSource,
  token: PipelineCancellationToken | undefined,
): DisposableLike {
  if (!token) return { dispose: () => undefined };
  if (token.isCancellationRequested) {
    source.cancel();
    return { dispose: () => undefined };
  }
  return token.onCancellationRequested(() => source.cancel());
}

function applyTextEdit(text: string, range: Range, newText: string): string | undefined {
  const start = positionOffset(text, range.start);
  const end = positionOffset(text, range.end);
  if (start === undefined || end === undefined || start > end) return undefined;
  return text.slice(0, start) + newText + text.slice(end);
}

function safePreviewBasename(uri: string): string {
  let raw = uri;
  try {
    raw = new URL(uri).pathname;
  } catch {
    // untitled: и другие схемы могут не разбираться как URL.
  }
  let base = '';
  try {
    base = path.posix.basename(raw);
    base = decodeURIComponent(base);
  } catch {
    base = '';
  }
  if (
    base === '' ||
    base === '.' ||
    base === '..' ||
    base.length > 120 ||
    /[\u0000-\u001f\u007f-\u009f]/.test(base) ||
    /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(base) ||
    /[\u200b-\u200d\u2060\ufeff]/.test(base) ||
    /[\u2028\u2029/\\]/.test(base)
  ) {
    return 'document';
  }
  return base;
}

function sanitizeSessionId(id: string): string | undefined {
  return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : undefined;
}

function validRetryIdentifier(identifier: string | undefined): string | undefined {
  if (!identifier) return undefined;
  return /^[A-Za-z0-9_$.@-]{1,64}$/.test(identifier) ? identifier : undefined;
}

function issuesToRetry(errors: readonly ValidationIssue[]): RetryIssue[] {
  const result: RetryIssue[] = [];
  for (const error of errors.slice(0, MAX_RETRY_ISSUES)) {
    const identifier = validRetryIdentifier(error.identifier);
    result.push({
      code: error.code,
      ...(error.relativeLine !== undefined ? { relativeLine: error.relativeLine } : {}),
      ...(identifier !== undefined ? { identifier } : {}),
    });
  }
  return result;
}

function extractionToRetry(issue: ExtractionIssue): RetryIssue[] {
  return [
    {
      code: issue.code,
      ...(issue.relativeLine !== undefined ? { relativeLine: issue.relativeLine } : {}),
    },
  ];
}

function formatRetryBlock(issues: readonly RetryIssue[]): string {
  const lines = ['Validation errors:'];
  for (const issue of issues.slice(0, MAX_RETRY_ISSUES)) {
    const line = issue.relativeLine !== undefined ? `${issue.code} (line ${issue.relativeLine})` : issue.code;
    const identifier = validRetryIdentifier(issue.identifier);
    lines.push(identifier ? `${line}: ${identifier}` : line);
  }
  return lines.join('\n');
}

function targetMeta(target: DocsTarget | FixTarget): EditTargetMeta {
  if ('anchor' in target) {
    return { kind: target.kind, docAnchorMode: target.anchor.mode };
  }
  return {
    kind: target.kind,
    editableMode: target.editableMode,
    ...(target.kind === 'docsBlock' ? { docAnchorMode: target.docAnchor.mode } : {}),
  };
}

function cloneProbeResult(result: DocsProbeResult): DocsProbeResult {
  if (result.ok && result.available) {
    return {
      ok: true,
      available: true,
      action: result.action,
      targetKind: result.targetKind,
      triggerRanges: result.triggerRanges.map((range) => ({
        start: { ...range.start },
        end: { ...range.end },
      })),
    };
  }
  return result;
}

function staticCodeFor(code: string): string {
  return CODE_STATIC[code] ?? 'validationFailed';
}

function staticKindFor(code: string): StaticSeverity {
  if (code === 'cancelled' || code === 'aborted') return 'info';
  return WARNING_STATIC.has(code) ? 'warning' : 'error';
}

export function createEditPipeline(options: CreateEditPipelineOptions): EditPipeline {
  const { gateway, notifier, showStaticMessage, host } = options;
  const sessions = new Map<string, PreviewSession>();
  const previewContents = new Map<string, string>();
  const probeCache = new Map<string, DocsProbeResult>();
  const inFlight = new Map<string, InFlightProbe>();
  const instanceIds = new WeakMap<object, number>();
  let nextInstanceId = 1;
  let disposed = false;
  let lastEpoch = gateway.getStatus().epoch;
  let lastClientGeneration = host.getActiveClient()?.generation ?? 0;
  let cachedCapabilities:
    | {
        readonly generation: number;
        readonly value: ReturnType<typeof validateLlmCapabilities>;
      }
    | undefined;
  const disposables: DisposableLike[] = [];
  const activeTimers = new Set<{ cancel: () => void }>();

  const instanceId = (instance: object): number => {
    const existing = instanceIds.get(instance);
    if (existing !== undefined) return existing;
    const next = nextInstanceId++;
    instanceIds.set(instance, next);
    return next;
  };

  const reportEvent = (event: ReportEvent): void => {
    try {
      gateway.reportEvent(event);
    } catch {
      // Логирование не должно ломать конвейер.
    }
  };

  const reportGatewayError = (feature: 'docs' | 'fix', error: unknown): void => {
    if (!error || typeof error !== 'object') return;
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && SILENT_GATEWAY_CODES.has(code)) return;
    try {
      notifier.reportError(error, { feature, userInitiated: true });
    } catch {
      // Ошибка notifier не должна ломать cleanup.
    }
  };

  const showFailure = (code: string): void => {
    if (code === 'cancelled' || code === 'aborted' || disposed) return;
    const staticCode = staticCodeFor(code);
    showStaticMessage(staticKindFor(staticCode), staticCode as never);
  };

  const refreshHasPreview = (): void => {
    if (disposed) return;
    try {
      host.setContext(HAS_PREVIEW_CONTEXT, sessions.size > 0);
    } catch {
      // Context key не критичен для cleanup.
    }
  };

  const recheckRaw = (): Status => gateway.recheckState();

  const cancelActiveRuns = (): void => {
    for (const active of [...activeTimers]) active.cancel();
  };

  const invalidateProbeAll = (): void => {
    probeCache.clear();
    for (const probe of [...inFlight.values()]) {
      probe.source.cancel();
    }
    inFlight.clear();
  };

  const invalidateProbeUri = (uri: string): void => {
    for (const key of [...probeCache.keys()]) {
      if (key.startsWith(`${uri}\0`) || key.includes(`\0${uri}\0`)) {
        probeCache.delete(key);
      }
    }
    for (const [key, probe] of [...inFlight.entries()]) {
      if (probe.uri === uri) {
        probe.source.cancel();
        inFlight.delete(key);
      }
    }
  };

  const recheckAndSync = (): Status => {
    const status = recheckRaw();
    if (status.epoch !== lastEpoch) {
      lastEpoch = status.epoch;
      invalidateAllSessions('settingsChanged');
      invalidateProbeAll();
    }
    return status;
  };

  const cleanupSession = (
    session: PreviewSession,
    options: {
      readonly discardToken: boolean;
      readonly closePreview: boolean;
      readonly reportDiscarded: boolean;
      readonly code?: string;
    },
  ): void => {
    if (session.state === 'closed') return;
    const wasOpen = session.state === 'open';
    session.state = 'closed';
    if (sessions.get(session.id) === session) sessions.delete(session.id);
    previewContents.delete(session.previewUri);
    if (options.closePreview) {
      try {
        void host.closePreview(session.preview).catch(() => undefined);
      } catch {
        // Игнорируем ошибку закрытия preview.
      }
    }
    if (options.discardToken) {
      try {
        if (gateway.peekOperation(session.token)) gateway.discardOperation(session.token);
      } catch {
        // Игнорируем ошибку discard токена.
      }
    }
    refreshHasPreview();
    if (wasOpen && options.reportDiscarded) {
      reportEvent({
        event: 'edit_discarded',
        feature: session.feature,
        ...(options.code ? { code: staticCodeFor(options.code) as never } : {}),
      });
    }
  };

  const invalidateSessionsForUri = (uri: string, code: string): void => {
    let affected = false;
    for (const session of [...sessions.values()]) {
      if (session.uri !== uri || session.state !== 'open') continue;
      affected = true;
      cleanupSession(session, {
        discardToken: true,
        closePreview: true,
        reportDiscarded: true,
        code,
      });
    }
    if (affected && code === 'documentChanged') showFailure(code);
  };

  const invalidateAllSessions = (code: string): void => {
    let affected = false;
    for (const session of [...sessions.values()]) {
      if (session.state !== 'open') continue;
      affected = true;
      cleanupSession(session, {
        discardToken: true,
        closePreview: true,
        reportDiscarded: true,
        code,
      });
    }
    if (affected) showFailure(code);
  };

  const capabilitiesFor = (
    active: ActivePipelineClient | undefined,
  ): ReturnType<typeof validateLlmCapabilities> => {
    if (!active) {
      cachedCapabilities = undefined;
      return validateLlmCapabilities(undefined);
    }
    if (cachedCapabilities?.generation === active.generation) {
      return cachedCapabilities.value;
    }
    const value = validateLlmCapabilities(active.capabilities);
    cachedCapabilities = { generation: active.generation, value };
    return value;
  };

  const buildGate = (feature: 'docs' | 'fix'): LlmFeatureGate => {
    const status = recheckRaw();
    const active: ActivePipelineClient | undefined = host.getActiveClient();
    const caps = capabilitiesFor(active);
    const contractOk = Boolean(active) && isContractCompatible(caps);
    const enabled = status.enabled;
    const trusted = status.trusted;
    const configOk = !status.configError && !status.modelEmpty;
    const docsOk = enabled && trusted && configOk && contractOk;
    const fixOk = docsOk && caps.fixWithAiValid;
    const ok = feature === 'fix' ? fixOk : docsOk;
    let reason: string | undefined;
    if (!trusted) reason = 'untrusted';
    else if (!enabled) reason = 'disabled';
    else if (status.configError) reason = 'configError';
    else if (status.modelEmpty) reason = 'modelRequired';
    else if (!contractOk || active === undefined) reason = 'llmUnavailable';
    else if (feature === 'fix' && !caps.fixWithAiValid) reason = 'llmUnavailable';
    return Object.freeze({
      ok,
      enabled,
      trusted,
      configOk,
      clientGeneration: active?.generation ?? 0,
      contractVersion: caps.contractVersion,
      fixWithAiValid: caps.fixWithAiValid,
      fixRuleIds: caps.fixRuleIds,
      parserSyntaxCodes: caps.parserSyntaxCodes,
      ...(reason ? { reason } : {}),
    });
  };

  const getDocsGate = (): LlmFeatureGate => buildGate('docs');
  const getFixGate = (): LlmFeatureGate => buildGate('fix');

  const snapshotFromDocument = (doc: OpenPipelineDocument): DocumentSnapshot => ({
    uri: doc.uri,
    instance: doc.instance ?? doc,
    version: doc.version,
    text: doc.getText(),
  });

  const checkDocumentAlive = (
    snapshot: DocumentSnapshot,
    cancel: PipelineCancellationToken,
  ): { readonly ok: true; readonly doc: OpenPipelineDocument } | { readonly ok: false; readonly code: string } => {
    if (disposed || cancel.isCancellationRequested) return { ok: false, code: 'cancelled' };
    const live = host.getOpenDocument(snapshot.uri);
    if (
      !live ||
      (live.instance ?? live) !== snapshot.instance ||
      live.version !== snapshot.version ||
      live.getText() !== snapshot.text
    ) {
      showFailure('documentChanged');
      return { ok: false, code: 'documentChanged' };
    }
    return { ok: true, doc: live };
  };

  const checkRuntimeAlive = (
    snapshot: DocumentSnapshot,
    initialEpoch: number,
    language: 'ru' | 'en',
    cancel: PipelineCancellationToken,
    initialGeneration: number,
  ): { readonly ok: true; readonly status: Status } | { readonly ok: false; readonly code: string } => {
    const docCheck = checkDocumentAlive(snapshot, cancel);
    if (!docCheck.ok) return docCheck;
    const activeClient = host.getActiveClient();
    if (!activeClient || activeClient.generation !== initialGeneration) {
      showFailure('llmUnavailable');
      return { ok: false, code: 'llmUnavailable' };
    }
    const status = recheckAndSync();
    if (!status.trusted) {
      showFailure('untrusted');
      return { ok: false, code: 'untrusted' };
    }
    if (!status.enabled) {
      showFailure('disabled');
      return { ok: false, code: 'disabled' };
    }
    if (status.configError) {
      showFailure('configError');
      return { ok: false, code: 'configError' };
    }
    if (status.epoch !== initialEpoch) {
      showFailure('settingsChanged');
      return { ok: false, code: 'settingsChanged' };
    }
    if (!status.consent.endpoint) {
      showFailure('consentRequired');
      return { ok: false, code: 'consentRequired' };
    }
    if (status.keyRequired && !status.keyPresent) {
      showFailure('keyRequired');
      return { ok: false, code: 'keyRequired' };
    }
    let currentLanguage: 'ru' | 'en';
    try {
      currentLanguage = gateway.readSettings().language;
    } catch {
      showFailure('settingsChanged');
      return { ok: false, code: 'settingsChanged' };
    }
    if (currentLanguage !== language) {
      showFailure('settingsChanged');
      return { ok: false, code: 'settingsChanged' };
    }
    return { ok: true, status };
  };

  const buildTemplatesSafe = (
    adapter: EditFeatureAdapter,
    input: BuildTemplatesInput,
  ): EditTemplates | undefined => {
    let result: unknown;
    try {
      result = adapter.buildTemplates(input);
    } catch {
      return undefined;
    }
    if (
      !result ||
      typeof result !== 'object' ||
      typeof (result as { system?: unknown }).system !== 'string' ||
      typeof (result as { user?: unknown }).user !== 'string'
    ) {
      return undefined;
    }
    const system = (result as { system: string }).system;
    const user = (result as { user: string }).user;
    if (system.length > MAX_PROMPT_CHARS || user.length > MAX_PROMPT_CHARS) return undefined;
    return { system, user };
  };

  const buildChatParts = (
    templates: EditTemplates,
    items: readonly ContextItem[],
    prepared: readonly { readonly id: string; readonly label: string; readonly category: string }[],
    retryIssues: readonly RetryIssue[],
  ): ChatParts | undefined => {
    const byId = new Map(prepared.map((item) => [item.id, item]));
    const userParts: TextPart[] = [];
    if (templates.user.length > 0) userParts.push({ kind: 'static', text: templates.user });
    for (const item of items) {
      const meta = byId.get(item.id);
      if (!meta || meta.label !== item.label || meta.category !== item.category) {
        return undefined;
      }
      userParts.push({ kind: 'item', id: item.id });
    }
    if (retryIssues.length > 0) {
      userParts.push({ kind: 'static', text: formatRetryBlock(retryIssues) });
    }
    const systemParts: TextPart[] = [{ kind: 'static', text: templates.system }];
    return {
      messages: [
        { role: 'system', parts: systemParts },
        { role: 'user', parts: userParts },
      ],
    };
  };

  const extractionResult = (adapter: EditFeatureAdapter, text: string, meta: EditTargetMeta):
    | { readonly ok: true; readonly result: ExtractResult }
    | { readonly ok: false; readonly code: string } => {
    let raw: unknown;
    try {
      raw = adapter.extract(text, meta);
    } catch {
      return { ok: false, code: 'contractError' };
    }
    const validated = validateExtractionResult(raw);
    if (!validated) return { ok: false, code: 'contractError' };
    return { ok: true, result: validated.result };
  };

  const contextFlags = (feature: 'docs' | 'fix', items: readonly ContextItem[]): Readonly<Record<string, boolean>> => {
    const flags: Record<string, boolean> = {};
    const labels = new Set(items.map((item) => item.label));
    for (const label of FEATURE_CONTEXT_CONTRACT[feature].conditionalRequiredItems) {
      if (labels.has(label)) flags[label] = true;
    }
    return flags;
  };

  const runEditInternal = async (
    adapter: EditFeatureAdapter,
    request: EditRunRequest,
    runOptions: RunEditOptions = {},
  ): Promise<EditRunResult> => {
    if (disposed) return { status: 'cancelled', code: 'cancelled' };
    const feature = adapter.feature;
    if (feature !== 'docs' && feature !== 'fix') {
      showFailure('configError');
      return { status: 'error', code: 'configError' };
    }
    if (feature === 'docs' && !request.position) {
      showFailure('contractError');
      return { status: 'error', code: 'contractError' };
    }
    if (feature === 'fix' && !request.diagnostic) {
      showFailure('contractError');
      return { status: 'error', code: 'contractError' };
    }
    const startNow = host.now();
    const initialDoc = host.getOpenDocument(request.uri);
    if (!initialDoc) {
      showFailure('documentNotOpen');
      return { status: 'skipped', code: 'documentNotOpen' };
    }
    if (
      runOptions.expectedVersion !== undefined &&
      initialDoc.version !== runOptions.expectedVersion
    ) {
      showFailure('staleVersion');
      return { status: 'skipped', code: 'staleVersion' };
    }
    const gate = feature === 'docs' ? getDocsGate() : getFixGate();
    if (!gate.ok) {
      const code = gate.reason ?? 'llmUnavailable';
      showFailure(code);
      return { status: 'skipped', code };
    }
    const initialStatus = recheckAndSync();
    if (!initialStatus.trusted) {
      showFailure('untrusted');
      return { status: 'skipped', code: 'untrusted' };
    }
    if (!initialStatus.enabled) {
      showFailure('disabled');
      return { status: 'skipped', code: 'disabled' };
    }
    if (initialStatus.configError) {
      showFailure('configError');
      return { status: 'skipped', code: 'configError' };
    }
    if (!initialStatus.consent.endpoint) {
      showFailure('consentRequired');
      return { status: 'skipped', code: 'consentRequired' };
    }
    if (initialStatus.keyRequired && !initialStatus.keyPresent) {
      showFailure('keyRequired');
      return { status: 'skipped', code: 'keyRequired' };
    }
    if (initialStatus.modelEmpty) {
      showFailure('modelRequired');
      return { status: 'skipped', code: 'modelRequired' };
    }
    const initialEpoch = initialStatus.epoch;
    const language = gateway.readSettings().language;
    const activeGeneration = host.getActiveClient()?.generation;
    if (activeGeneration === undefined) {
      showFailure('llmUnavailable');
      return { status: 'skipped', code: 'llmUnavailable' };
    }
    const snapshot = snapshotFromDocument(initialDoc);

    let activeToken: string | undefined;
    const discardActiveToken = (): void => {
      if (!activeToken) return;
      try {
        if (gateway.peekOperation(activeToken)) gateway.discardOperation(activeToken);
      } catch {
        // Игнорируем ошибку discard.
      }
      activeToken = undefined;
    };

    try {
      return await host.withProgress(
        {
          title: feature === 'docs' ? 'Parser3 APUS: LLM documentation' : 'Parser3 APUS: LLM fix',
          cancellable: true,
        },
        async (progress, progressToken): Promise<EditRunResult> => {
          const cancel = new CancellationTokenSource();
          const linkProgress = linkToken(cancel, progressToken);
          const linkOption = linkToken(cancel, runOptions.token);
          const abort = new AbortController();
          const offAbort = cancel.token.onCancellationRequested(() => abort.abort());
          const activeEntry = { cancel: () => cancel.cancel() };
          activeTimers.add(activeEntry);
          const isCancelled = (): boolean =>
            disposed || cancel.token.isCancellationRequested;
          const cancelled = (): EditRunResult => {
            discardActiveToken();
            return { status: 'cancelled', code: 'cancelled' };
          };
          try {
            if (isCancelled()) return cancelled();
            progress.report({ message: 'Collecting context…' });
            let ctxResult;
            if (feature === 'docs') {
              ctxResult = await callDocsContext(
                host,
                {
                  uri: snapshot.uri,
                  version: snapshot.version,
                  position: request.position as Position,
                },
                { timeoutMs: LSP_CONTEXT_TIMEOUT_MS, token: cancel.token },
                snapshot.text,
              );
            } else {
              ctxResult = await callFixContext(
                host,
                {
                  uri: snapshot.uri,
                  version: snapshot.version,
                  diagnostic: request.diagnostic as FixDiagnosticRef,
                },
                { timeoutMs: LSP_CONTEXT_TIMEOUT_MS, token: cancel.token },
                snapshot.text,
              );
            }
            if (isCancelled()) return cancelled();
            if (!ctxResult.ok) {
              const code = ctxResult.code;
              if (code === 'cancelled') return cancelled();
              showFailure(code);
              return { status: 'error', code };
            }
            const aliveAfterContext = checkRuntimeAlive(
              snapshot,
              initialEpoch,
              language,
              cancel.token,
              activeGeneration,
            );
            if (!aliveAfterContext.ok) {
              return aliveAfterContext.code === 'cancelled'
                ? cancelled()
                : { status: 'skipped', code: aliveAfterContext.code };
            }
            const target = ctxResult.result.target;
            const items = ctxResult.result.items;
            const meta = targetMeta(target);
            progress.report({ message: 'Preparing context…' });
            const preparedResult = gateway.prepareContext(
              feature,
              { uri: snapshot.uri, version: snapshot.version },
              items,
              contextFlags(feature, items),
            );
            if (!preparedResult.ok) {
              reportGatewayError(feature, preparedResult);
              if (preparedResult.code === 'cancelled') return cancelled();
              return { status: 'error', code: preparedResult.code };
            }
            const handle = preparedResult.handle;
            const preparedMeta = gateway.preparedItems(handle);
            if (preparedMeta.length < items.length) {
              showFailure('contractError');
              return { status: 'error', code: 'contractError' };
            }
            let retryIssues: readonly RetryIssue[] = [];
            let retryUsed = false;
            let candidate: { readonly range: Range; readonly newText: string } | undefined;
            let finalStaticCode = 'validationFailed';

            for (let attempt = 0; attempt < 2; attempt++) {
              if (isCancelled()) return cancelled();
              if (attempt > 0) {
                const aliveRetry = checkRuntimeAlive(
                  snapshot,
                  initialEpoch,
                  language,
                  cancel.token,
                  activeGeneration,
                );
                if (!aliveRetry.ok) {
                  return aliveRetry.code === 'cancelled'
                    ? cancelled()
                    : { status: 'skipped', code: aliveRetry.code };
                }
              }
              const templates = buildTemplatesSafe(adapter, {
                language,
                targetMeta: meta,
                retryCodes: retryIssues,
              });
              if (!templates) {
                showFailure('contractError');
                discardActiveToken();
                return { status: 'error', code: 'contractError' };
              }
              const parts = buildChatParts(templates, items, preparedMeta, retryIssues);
              if (!parts) {
                showFailure('contractError');
                discardActiveToken();
                return { status: 'error', code: 'contractError' };
              }
              progress.report({ message: attempt === 0 ? 'Generating…' : 'Retrying…' });
              const sendStarted = host.now();
              const send = await gateway.sendChat(handle, parts, { signal: abort.signal });
              if (send.ok && send.operationToken) {
                activeToken = String(send.operationToken);
              }
              const durationMs = Math.max(0, Math.round(host.now() - sendStarted));
              if (isCancelled()) return cancelled();
              if (!send.ok) {
                reportEvent({
                  event: 'llm_request',
                  feature,
                  status: 'error',
                  code: send.code,
                  durationMs,
                });
                if (send.code === 'cancelled') return cancelled();
                reportGatewayError(feature, send);
                if (send.code === 'untrusted') showFailure('untrusted');
                return { status: 'error', code: send.code };
              }
              reportEvent({
                event: 'llm_request',
                feature,
                status: 'ok',
                durationMs,
                ...(send.usage
                  ? {
                      tokenCounts: {
                        input: send.usage.inputTokens,
                        output: send.usage.outputTokens,
                        total: send.usage.totalTokens,
                      },
                    }
                  : {}),
              });
              if (!send.operationToken) {
                showFailure('operationInvalid');
                return { status: 'error', code: 'operationInvalid' };
              }
              activeToken = String(send.operationToken);
              const aliveAfterSend = checkRuntimeAlive(
                snapshot,
                initialEpoch,
                language,
                cancel.token,
                activeGeneration,
              );
              if (!aliveAfterSend.ok) {
                discardActiveToken();
                return aliveAfterSend.code === 'cancelled'
                  ? cancelled()
                  : { status: 'skipped', code: aliveAfterSend.code };
              }
              if (!gateway.peekOperation(activeToken)) {
                discardActiveToken();
                showFailure('settingsChanged');
                return { status: 'error', code: 'settingsChanged' };
              }
              progress.report({ message: 'Validating…' });
              const extracted = extractionResult(adapter, send.text, meta);
              if (!extracted.ok) {
                showFailure('contractError');
                discardActiveToken();
                return { status: 'error', code: 'contractError' };
              }
              let issues: RetryIssue[] = [];
              let validationCode: string = 'output.invalid';
              let validationFailed = false;
              if (!extracted.result.ok) {
                issues = extractionToRetry(extracted.result.issue);
                validationCode = extracted.result.issue.code;
                validationFailed = true;
              } else {
                const rawText = extracted.result.text;
                const parsedEol = parseCandidateEol(rawText);
                if (!parsedEol) {
                  issues = [{ code: 'output.invalid' }];
                  validationCode = 'output.invalid';
                  validationFailed = true;
                } else if (feature === 'docs') {
                  const docsTarget = target as DocsTarget;
                  const validateDocs = await callValidateDocs(
                    host,
                    {
                      uri: snapshot.uri,
                      version: snapshot.version,
                      target: docsTarget,
                      candidate: rawText,
                    },
                    { timeoutMs: LSP_VALIDATE_TIMEOUT_MS, token: cancel.token },
                  );
                  if (isCancelled()) return cancelled();
                  if (!validateDocs.ok) {
                    const code = validateDocs.code;
                    if (code === 'cancelled') return cancelled();
                    showFailure(code);
                    discardActiveToken();
                    return { status: 'error', code };
                  }
                  const aliveAfterValidate = checkRuntimeAlive(
                    snapshot,
                    initialEpoch,
                    language,
                    cancel.token,
                    activeGeneration,
                  );
                  if (!aliveAfterValidate.ok) {
                    discardActiveToken();
                    return aliveAfterValidate.code === 'cancelled'
                      ? cancelled()
                      : { status: 'skipped', code: aliveAfterValidate.code };
                  }
                  if (!validateDocs.result.valid) {
                    validationFailed = true;
                    issues =
                      validateDocs.result.errors.length > 0
                        ? issuesToRetry(validateDocs.result.errors)
                        : [{ code: 'output.invalid' }];
                    validationCode = issues[0]?.code ?? 'output.invalid';
                  } else {
                    const newText = docsAssembly(docsTarget.anchor, parsedEol.lines);
                    if (newText.length > MAX_FIX_OUTPUT_CHARS) {
                      issues = [{ code: 'output.invalid' }];
                      validationCode = 'output.invalid';
                      validationFailed = true;
                    } else {
                      const edit = { range: docsTarget.anchor.editRange, newText };
                      const docsEdit = await callValidateDocsEdit(
                        host,
                        {
                          uri: snapshot.uri,
                          version: snapshot.version,
                          target: docsTarget,
                          edit,
                        },
                        { timeoutMs: LSP_VALIDATE_TIMEOUT_MS, token: cancel.token },
                      );
                      if (isCancelled()) return cancelled();
                      if (!docsEdit.ok) {
                        const code = docsEdit.code;
                        if (code === 'cancelled') return cancelled();
                        showFailure(code);
                        discardActiveToken();
                        return { status: 'error', code };
                      }
                      const aliveAfterEdit = checkRuntimeAlive(
                        snapshot,
                        initialEpoch,
                        language,
                        cancel.token,
                        activeGeneration,
                      );
                      if (!aliveAfterEdit.ok) {
                        discardActiveToken();
                        return aliveAfterEdit.code === 'cancelled'
                          ? cancelled()
                          : { status: 'skipped', code: aliveAfterEdit.code };
                      }
                      if (!docsEdit.result.valid) {
                        validationFailed = true;
                        issues =
                          docsEdit.result.errors.length > 0
                            ? issuesToRetry(docsEdit.result.errors)
                            : [{ code: 'output.invalid' }];
                        validationCode = issues[0]?.code ?? 'output.invalid';
                      } else {
                        candidate = edit;
                      }
                    }
                  }
                } else {
                  const fixTarget = target as FixTarget;
                  let edit: { readonly range: Range; readonly newText: string } | undefined;
                  if (fixTarget.kind === 'docsBlock') {
                    const newText = docsAssembly(fixTarget.docAnchor, parsedEol.lines);
                    if (newText.length > MAX_FIX_OUTPUT_CHARS) {
                      issues = [{ code: 'output.invalid' }];
                      validationCode = 'output.invalid';
                      validationFailed = true;
                    } else {
                      edit = { range: fixTarget.docAnchor.editRange, newText };
                    }
                  } else {
                    edit = { range: fixTarget.allowedEditRange, newText: rawText };
                  }
                  if (!validationFailed && edit) {
                    const candidateEdit = await callValidateCandidateEdit(
                      host,
                      {
                        uri: snapshot.uri,
                        version: snapshot.version,
                        diagnostic: request.diagnostic as FixDiagnosticRef,
                        edit,
                      },
                      { timeoutMs: LSP_VALIDATE_TIMEOUT_MS, token: cancel.token },
                    );
                    if (isCancelled()) return cancelled();
                    if (!candidateEdit.ok) {
                      const code = candidateEdit.code;
                      if (code === 'cancelled') return cancelled();
                      showFailure(code);
                      discardActiveToken();
                      return { status: 'error', code };
                    }
                    const aliveAfterEdit = checkRuntimeAlive(
                      snapshot,
                      initialEpoch,
                      language,
                      cancel.token,
                      activeGeneration,
                    );
                    if (!aliveAfterEdit.ok) {
                      discardActiveToken();
                      return aliveAfterEdit.code === 'cancelled'
                        ? cancelled()
                        : { status: 'skipped', code: aliveAfterEdit.code };
                    }
                    if (!candidateEdit.result.valid) {
                      validationFailed = true;
                      issues =
                        candidateEdit.result.errors.length > 0
                          ? issuesToRetry(candidateEdit.result.errors)
                          : [{ code: 'output.invalid' }];
                      validationCode = issues[0]?.code ?? 'output.invalid';
                    } else {
                      candidate = edit;
                    }
                  }
                }
              }
              if (candidate) break;
              if (!validationFailed) {
                showFailure('contractError');
                discardActiveToken();
                return { status: 'error', code: 'contractError' };
              }
              reportEvent({
                event: 'validation_failed',
                feature,
                status: 'error',
                code: validationCode as never,
              });
              if (retryUsed) {
                discardActiveToken();
                finalStaticCode =
                  validationCode === 'output.invalid' ? 'output.invalid' : 'validationFailed';
                showFailure(finalStaticCode);
                return { status: 'error', code: finalStaticCode };
              }
              retryUsed = true;
              const aliveBeforeRetry = checkRuntimeAlive(
                snapshot,
                initialEpoch,
                language,
                cancel.token,
                activeGeneration,
              );
              if (!aliveBeforeRetry.ok) {
                discardActiveToken();
                return aliveBeforeRetry.code === 'cancelled'
                  ? cancelled()
                  : { status: 'skipped', code: aliveBeforeRetry.code };
              }
              if (!activeToken || !gateway.peekOperation(activeToken)) {
                discardActiveToken();
                showFailure('settingsChanged');
                return { status: 'error', code: 'settingsChanged' };
              }
              discardActiveToken();
              retryIssues = issues;
              reportEvent({
                event: 'llm_retry',
                feature,
                code: (issues[0]?.code ?? 'output.invalid') as never,
              });
            }
            if (!candidate || !activeToken) {
              showFailure('contractError');
              discardActiveToken();
              return { status: 'error', code: 'contractError' };
            }
            const aliveBeforePreview = checkRuntimeAlive(
              snapshot,
              initialEpoch,
              language,
              cancel.token,
              activeGeneration,
            );
            if (!aliveBeforePreview.ok) {
              discardActiveToken();
              return aliveBeforePreview.code === 'cancelled'
                ? cancelled()
                : { status: 'skipped', code: aliveBeforePreview.code };
            }
            if (!gateway.peekOperation(activeToken)) {
              discardActiveToken();
              showFailure('settingsChanged');
              return { status: 'error', code: 'settingsChanged' };
            }
            progress.report({ message: 'Opening preview…' });
            let sessionId: string | undefined;
            for (let tries = 0; tries < 4; tries++) {
              const candidateId = sanitizeSessionId(host.cryptoRandomId());
              if (candidateId && !sessions.has(candidateId)) {
                sessionId = candidateId;
                break;
              }
            }
            if (!sessionId) {
              showFailure('contractError');
              discardActiveToken();
              return { status: 'error', code: 'contractError' };
            }
            const previewText = applyTextEdit(snapshot.text, candidate.range, candidate.newText);
            if (previewText === undefined) {
              showFailure('previewApplyFailed');
              discardActiveToken();
              return { status: 'error', code: 'previewApplyFailed' };
            }
            const basename = safePreviewBasename(snapshot.uri);
            const previewUri = `${PREVIEW_SCHEME}:/${sessionId}/${encodeURIComponent(basename)}`;
            const preview: PipelinePreviewDiff = {
              sessionId,
              originalUri: snapshot.uri,
              previewUri,
              title: `Parser3 APUS LLM Preview: ${basename}`,
            };
            const session: PreviewSession = {
              id: sessionId,
              feature,
              uri: snapshot.uri,
              instance: snapshot.instance,
              version: snapshot.version,
              epoch: initialEpoch,
              token: activeToken,
              range: candidate.range,
              newText: candidate.newText,
              preview,
              previewUri,
              createdAt: host.now(),
              state: 'open',
            };
            activeToken = undefined;
            previewContents.set(previewUri, previewText);
            sessions.set(sessionId, session);
            refreshHasPreview();
            try {
              await host.openPreviewDiff(preview);
            } catch {
              cleanupSession(session, {
                discardToken: true,
                closePreview: true,
                reportDiscarded: true,
                code: 'previewApplyFailed',
              });
              showFailure('previewApplyFailed');
              return { status: 'error', code: 'previewApplyFailed' };
            }
            if (isCancelled()) {
              cleanupSession(session, {
                discardToken: true,
                closePreview: true,
                reportDiscarded: true,
                code: 'cancelled',
              });
              return cancelled();
            }
            const aliveAfterDiff = checkRuntimeAlive(
              snapshot,
              initialEpoch,
              language,
              cancel.token,
              activeGeneration,
            );
            if (!aliveAfterDiff.ok) {
              cleanupSession(session, {
                discardToken: true,
                closePreview: true,
                reportDiscarded: true,
                code: aliveAfterDiff.code,
              });
              return aliveAfterDiff.code === 'cancelled'
                ? cancelled()
                : { status: 'skipped', code: aliveAfterDiff.code };
            }
            if (!gateway.peekOperation(session.token)) {
              cleanupSession(session, {
                discardToken: true,
                closePreview: true,
                reportDiscarded: true,
                code: 'settingsChanged',
              });
              showFailure('settingsChanged');
              return { status: 'error', code: 'settingsChanged' };
            }
            const applyAction = `apply:${sessionId}`;
            const discardAction = `discard:${sessionId}`;
            void host
              .showMessage('info', `LLM preview ready: ${basename}`, {
                actions: [
                  { id: applyAction, label: 'Apply' },
                  { id: discardAction, label: 'Discard' },
                ],
              })
              .then((action) => {
                if (disposed) return;
                if (action === applyAction) void applyPreviewInternal(sessionId);
                else if (action === discardAction) void discardPreviewInternal(sessionId);
              });
            reportEvent({
              event: 'edit_preview',
              feature,
              status: 'ok',
              durationMs: Math.max(0, Math.round(host.now() - startNow)),
            });
            return { status: 'preview-opened' };
          } catch (error) {
            if (isCancelled()) return cancelled();
            reportGatewayError(feature, error);
            showFailure('contractError');
            return { status: 'error', code: 'contractError' };
          } finally {
            activeTimers.delete(activeEntry);
            abort.abort();
            offAbort.dispose();
            linkProgress.dispose();
            linkOption.dispose();
            cancel.dispose();
            discardActiveToken();
          }
        },
      );
    } catch {
      discardActiveToken();
      if (disposed) return { status: 'cancelled', code: 'cancelled' };
      showFailure('contractError');
      return { status: 'error', code: 'contractError' };
    }
  };

  const onPreviewTabClosed = (sessionId: string): void => {
    if (disposed) return;
    const session = sessions.get(sessionId);
    if (!session || session.state !== 'open') return;
    cleanupSession(session, {
      discardToken: true,
      closePreview: false,
      reportDiscarded: true,
      code: 'cancelled',
    });
  };

  const resolveSession = async (
    sessionId: string | undefined,
    title: string,
  ): Promise<PreviewSession | undefined> => {
    if (sessionId !== undefined) return sessions.get(sessionId);
    if (sessions.size === 0) return undefined;
    if (sessions.size === 1) return [...sessions.values()][0];
    const picked = await host.showQuickPick(
      [...sessions.values()].map((session) => ({
        label: safePreviewBasename(session.uri),
        description: `${session.feature} · ${session.id.slice(0, 8)}`,
        value: session.id,
      })),
      { title },
    );
    if (typeof picked !== 'string') return undefined;
    return sessions.get(picked);
  };

  const applyPreviewInternal = async (explicitId?: string): Promise<EditRunResult> => {
    if (disposed) return { status: 'cancelled', code: 'cancelled' };
    const session = await resolveSession(explicitId, 'Apply LLM Preview');
    if (!session || session.state !== 'open') {
      return { status: 'skipped', code: 'operationInvalid' };
    }
    const status = recheckRaw();
    if (session.state !== 'open') {
      return { status: 'error', code: 'settingsChanged' };
    }
    if (!status.trusted) {
      cleanupSession(session, { discardToken: true, closePreview: true, reportDiscarded: true, code: 'untrusted' });
      showFailure('untrusted');
      return { status: 'error', code: 'untrusted' };
    }
    if (!status.enabled) {
      cleanupSession(session, { discardToken: true, closePreview: true, reportDiscarded: true, code: 'disabled' });
      showFailure('disabled');
      return { status: 'error', code: 'disabled' };
    }
    if (status.configError) {
      cleanupSession(session, { discardToken: true, closePreview: true, reportDiscarded: true, code: 'configError' });
      showFailure('configError');
      return { status: 'error', code: 'configError' };
    }
    if (status.epoch !== session.epoch) {
      cleanupSession(session, { discardToken: true, closePreview: true, reportDiscarded: true, code: 'settingsChanged' });
      showFailure('settingsChanged');
      return { status: 'error', code: 'settingsChanged' };
    }
    if (!status.consent.endpoint) {
      cleanupSession(session, { discardToken: true, closePreview: true, reportDiscarded: true, code: 'consentRequired' });
      showFailure('consentRequired');
      return { status: 'error', code: 'consentRequired' };
    }
    const live = host.getOpenDocument(session.uri);
    if (!live || (live.instance ?? live) !== session.instance) {
      cleanupSession(session, { discardToken: true, closePreview: true, reportDiscarded: true, code: 'documentChanged' });
      showFailure('documentChanged');
      return { status: 'error', code: 'documentChanged' };
    }
    if (live.version !== session.version) {
      cleanupSession(session, { discardToken: true, closePreview: true, reportDiscarded: true, code: 'documentChanged' });
      showFailure('documentChanged');
      return { status: 'error', code: 'documentChanged' };
    }
    const consumed = gateway.consumeOperation(session.token, {
      uri: session.uri,
      version: session.version,
    });
    if (!consumed.ok) {
      const code =
        consumed.code === 'untrusted'
          ? 'untrusted'
          : consumed.code === 'epochChanged'
            ? 'settingsChanged'
            : 'previewApplyFailed';
      cleanupSession(session, { discardToken: true, closePreview: true, reportDiscarded: true, code });
      showFailure(code);
      return { status: 'error', code };
    }
    session.state = 'applying';
    sessions.delete(session.id);
    refreshHasPreview();
    const edit: PipelineTextEdit = {
      uri: session.uri,
      range: session.range,
      newText: session.newText,
    };
    let appliedPromise: Promise<boolean>;
    try {
      appliedPromise = host.applyEdit(edit);
    } catch {
      appliedPromise = Promise.resolve(false);
    }
    let applied = false;
    try {
      applied = await appliedPromise;
    } catch {
      applied = false;
    }
    if (!applied) {
      cleanupSession(session, {
        discardToken: false,
        closePreview: true,
        reportDiscarded: true,
        code: 'previewApplyFailed',
      });
      showFailure('previewApplyFailed');
      return { status: 'error', code: 'previewApplyFailed' };
    }
    cleanupSession(session, {
      discardToken: false,
      closePreview: true,
      reportDiscarded: false,
    });
    try {
      notifier.reportSuccess(session.feature);
    } catch {
      // Игнорируем ошибку notifier.
    }
    reportEvent({ event: 'edit_applied', feature: session.feature, status: 'ok' });
    return { status: 'applied' };
  };

  const discardPreviewInternal = async (explicitId?: string): Promise<EditRunResult> => {
    if (disposed) return { status: 'cancelled', code: 'cancelled' };
    const session = await resolveSession(explicitId, 'Discard LLM Preview');
    if (!session || session.state !== 'open') {
      return { status: 'skipped', code: 'operationInvalid' };
    }
    cleanupSession(session, {
      discardToken: true,
      closePreview: true,
      reportDiscarded: true,
      code: 'cancelled',
    });
    return { status: 'discarded' };
  };

  const probeResultFromContract = (
    result: Awaited<ReturnType<typeof callDocsTrigger>>,
  ): DocsProbeResult => {
    if (!result.ok) return { ok: false, code: result.code };
    if (result.result.available) {
      return {
        ok: true,
        available: true,
        action: result.result.action,
        targetKind: result.result.targetKind,
        triggerRanges: result.result.triggerRanges.map((range) => ({
          start: { ...range.start },
          end: { ...range.end },
        })),
      };
    }
    return { ok: true, available: false, reason: result.result.reason };
  };

  const runProbe = async (
    current: DocsProbeCurrent,
    position: Position,
    text: string,
    epoch: number,
    generation: number,
    source: CancellationTokenSource,
  ): Promise<DocsProbeResult> => {
    const hostLocation = host;
    const contractResult = await callDocsTrigger(
      hostLocation,
      { uri: current.uri, version: current.version, position },
      { timeoutMs: LSP_CONTEXT_TIMEOUT_MS, token: source.token },
      text,
    );
    if (disposed) return { ok: false, code: 'cancelled' };
    const result = probeResultFromContract(contractResult);
    if (!result.ok) return result;
    const status = recheckRaw();
    const active = host.getActiveClient();
    const live = host.getOpenDocument(current.uri);
    if (
      !status.trusted ||
      !status.enabled ||
      Boolean(status.configError) ||
      status.epoch !== epoch ||
      !active ||
      active.generation !== generation ||
      !live ||
      (live.instance ?? live) !== current.instance ||
      live.version !== current.version ||
      live.getText() !== text
    ) {
      return { ok: false, code: 'staleVersion' };
    }
    return result;
  };

  const waitSharedProbe = (
    entry: InFlightProbe,
    options: ProbeWaitOptions,
  ): Promise<DocsProbeResult> => {
    entry.participants += 1;
    return new Promise((resolve) => {
      let done = false;
      const disposables: DisposableLike[] = [];
      let signalToken: { readonly token: PipelineCancellationToken; dispose(): void } | undefined;
      const cleanup = (): void => {
        for (const disposable of disposables.splice(0)) disposable.dispose();
        signalToken?.dispose();
        signalToken = undefined;
      };
      const finish = (result: DocsProbeResult): void => {
        if (done) return;
        done = true;
        cleanup();
        resolve(result);
      };
      const onCancel = (): void => {
        if (done) return;
        entry.participants -= 1;
        if (entry.participants <= 0) {
          entry.source.cancel();
          if (inFlight.get(entry.key) === entry) inFlight.delete(entry.key);
        }
        finish({ ok: false, code: 'cancelled' });
      };
      if (options.token) {
        if (options.token.isCancellationRequested) {
          onCancel();
          return;
        }
        disposables.push(options.token.onCancellationRequested(onCancel));
      }
      if (options.signal) {
        if (options.signal.aborted) {
          onCancel();
          return;
        }
        signalToken = abortedSignalToken(options.signal);
        if (signalToken.token.isCancellationRequested) {
          onCancel();
          return;
        }
        disposables.push(signalToken.token.onCancellationRequested(onCancel));
      }
      entry.promise.then(
        (result) => finish(result),
        () => finish({ ok: false, code: 'contractError' }),
      );
    });
  };

  const probeDocsTrigger = async (
    current: DocsProbeCurrent,
    position: Position,
    probeOptions: DocsProbeOptions = {},
  ): Promise<DocsProbeResult> => {
    if (disposed) return { ok: false, code: 'cancelled' };
    const gate = getDocsGate();
    if (!gate.ok) {
      invalidateProbeAll();
      return { ok: false, code: gate.reason ?? 'llmUnavailable' };
    }
    const active = host.getActiveClient();
    if (!active) return { ok: false, code: 'llmUnavailable' };
    if (active.generation !== lastClientGeneration) {
      lastClientGeneration = active.generation;
      invalidateProbeAll();
    }
    const doc = host.getOpenDocument(current.uri);
    if (
      !doc ||
      (doc.instance ?? doc) !== current.instance ||
      doc.version !== current.version
    ) {
      return { ok: false, code: 'staleVersion' };
    }
    const text = doc.getText();
    const status = recheckRaw();
    const epoch = status.epoch;
    if (epoch !== lastEpoch) {
      lastEpoch = epoch;
      invalidateProbeAll();
    }
    const key = [
      current.uri,
      String(current.version),
      String(instanceId(current.instance)),
      `${position.line}:${position.character}`,
      String(epoch),
      String(active.generation),
    ].join('\0');
    const cached = probeCache.get(key);
    if (cached) {
      probeCache.delete(key);
      probeCache.set(key, cached);
      return cloneProbeResult(cached);
    }
    const existing = inFlight.get(key);
    if (existing) return waitSharedProbe(existing, probeOptions);
    const source = new CancellationTokenSource();
    const entry: InFlightProbe = {
      key,
      uri: current.uri,
      source,
      promise: Promise.resolve({ ok: false, code: 'cancelled' }),
      participants: 0,
      settled: false,
    };
    const promise = runProbe(current, position, text, epoch, active.generation, source).then(
      (result) => {
        entry.settled = true;
        if (inFlight.get(key) === entry) inFlight.delete(key);
        source.dispose();
        if (disposed) return { ok: false as const, code: 'cancelled' };
        if (result.ok) {
          probeCache.set(key, cloneProbeResult(result));
          while (probeCache.size > MAX_PROBE_CACHE) {
            const oldest = probeCache.keys().next().value as string | undefined;
            if (oldest === undefined) break;
            probeCache.delete(oldest);
          }
        }
        return result;
      },
      () => {
        entry.settled = true;
        if (inFlight.get(key) === entry) inFlight.delete(key);
        source.dispose();
        return { ok: false as const, code: 'contractError' };
      },
    );
    entry.promise = promise;
    inFlight.set(key, entry);
    return waitSharedProbe(entry, probeOptions);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    cancelActiveRuns();
    for (const probe of [...inFlight.values()]) probe.source.cancel();
    inFlight.clear();
    probeCache.clear();
    for (const session of [...sessions.values()]) {
      cleanupSession(session, {
        discardToken: true,
        closePreview: true,
        reportDiscarded: false,
      });
    }
    sessions.clear();
    previewContents.clear();
    refreshHasPreview();
    try {
      host.setContext(HAS_PREVIEW_CONTEXT, false);
    } catch {
      // Игнорируем ошибку context key при dispose.
    }
    for (const disposable of disposables.splice(0)) {
      try {
        disposable.dispose();
      } catch {
        // Игнорируем ошибку dispose.
      }
    }
  };

  const providerDisposable = host.registerPreviewProvider(
    (uri) => previewContents.get(uri) ?? '',
  );
  disposables.push(providerDisposable);
  disposables.push(
    host.onDidChangeDocument((uri) => {
      if (disposed) return;
      invalidateProbeUri(uri);
      invalidateSessionsForUri(uri, 'documentChanged');
    }),
  );
  disposables.push(
    host.onDidCloseDocument((uri) => {
      if (disposed) return;
      invalidateProbeUri(uri);
      invalidateSessionsForUri(uri, 'documentChanged');
    }),
  );
  disposables.push(
    host.onDidClosePreviewTab((sessionId) => {
      if (!disposed) onPreviewTabClosed(sessionId);
    }),
  );
  disposables.push(
    host.onDidChangeClient(() => {
      if (!disposed) {
        probeCache.clear();
        cachedCapabilities = undefined;
      }
    }),
  );
  const offState = gateway.onStateChange((change) => {
    if (disposed) return;
    if (change.cause === 'ephemeralCleared') {
      lastEpoch = change.epoch;
      cancelActiveRuns();
      invalidateAllSessions('settingsChanged');
      invalidateProbeAll();
      return;
    }
    if (change.epoch !== lastEpoch) {
      lastEpoch = change.epoch;
      cancelActiveRuns();
      invalidateAllSessions('settingsChanged');
      invalidateProbeAll();
    }
  });
  disposables.push({ dispose: offState });
  disposables.push(
    host.registerCommand(APPLY_COMMAND, () => applyPreviewInternal()),
  );
  disposables.push(
    host.registerCommand(DISCARD_COMMAND, () => discardPreviewInternal()),
  );
  try {
    host.setContext(HAS_PREVIEW_CONTEXT, false);
  } catch {
    // Игнорируем ошибку context key при старте.
  }

  return {
    getDocsGate,
    getFixGate,
    probeDocsTrigger,
    runEdit: runEditInternal,
    applyPreview: applyPreviewInternal,
    discardPreview: discardPreviewInternal,
    dispose,
  };
}

export { APPLY_COMMAND, DISCARD_COMMAND, HAS_PREVIEW_CONTEXT };
