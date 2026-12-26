import {
  INLINE_AUTO_DEBOUNCE_MS,
  LLM_CONTRACT_VERSION,
  type InlineContextParams,
  type Position,
  type ProviderId,
  type Range,
  type ReportEvent,
  type ReportEventCode,
  type SendResult,
  type Settings,
  type Status,
  type T3Reason,
} from '@parser3-apus/llm-contract';
import {
  buildInlineContextParams,
  planInlineBudget,
  planInlineContext,
  planInlinePrompt,
  postprocessInline,
} from '../index';
import type { EligibleContext } from '../types';
import { InlineCancellationSource } from './cancellation';
import { InlineCache } from './cache';
import { InlineRateLimiter } from './rateLimit';
import { parseInlineContextEnvelope, requestInlineContext } from './t3';
import { isPlainRecord } from './validation';
import type {
  InlineActiveClient,
  InlineClock,
  InlineCompletionItemResult,
  InlineController,
  InlineControllerOptions,
  InlineFeature,
  InlineProviderRequest,
  InlineStatusSnapshot,
  InlineTriggerKind,
} from './types';
import type {
  DisposableLike,
  StaticAction,
  StaticMessageCode,
  StaticMessageKind,
} from '../../ui/types';

const NETWORK_GATEWAY_CODES = new Set<string>([
  'authRequired',
  'paymentRequired',
  'rateLimited',
  'modelNotFound',
  'secretDetected',
  'endpointError',
]);

const SILENT_GATEWAY_CODES = new Set<string>([
  'cancelled',
  'aborted',
  'epochChanged',
  'consentStale',
]);

interface StaticMessage {
  readonly kind: StaticMessageKind;
  readonly code: StaticMessageCode;
  readonly actions?: readonly StaticAction[];
}

interface ActiveEntry {
  readonly id: number;
  readonly triggerKind: InlineTriggerKind;
  readonly uri: string;
  readonly cancelSource: InlineCancellationSource;
  readonly abort: AbortController;
  timer: unknown;
  hasTimer: boolean;
  cancelled: boolean;
  finished: boolean;
  readonly cleanups: DisposableLike[];
  addCleanup(disposable: DisposableLike): void;
  finish(items: readonly InlineCompletionItemResult[]): void;
  cancel(): void;
}

function copyPosition(position: Position): Position {
  return { line: position.line, character: position.character };
}

function copyRange(range: Range): Range {
  return {
    start: copyPosition(range.start),
    end: copyPosition(range.end),
  };
}

function positionsEqual(a: Position, b: Position): boolean {
  return a.line === b.line && a.character === b.character;
}

function rangesEqual(a: Range, b: Range): boolean {
  return positionsEqual(a.start, b.start) && positionsEqual(a.end, b.end);
}

function selectionKey(selection: Range): unknown {
  if (positionsEqual(selection.start, selection.end)) return null;
  return [
    selection.start.line,
    selection.start.character,
    selection.end.line,
    selection.end.character,
  ];
}

function compatibleClient(client: InlineActiveClient | undefined): client is InlineActiveClient {
  if (!client || !isPlainRecord(client.capabilities)) return false;
  return client.capabilities.contractVersion === LLM_CONTRACT_VERSION;
}

function staticForGatewayCode(code: string): StaticMessage | undefined {
  if (SILENT_GATEWAY_CODES.has(code)) return undefined;
  switch (code) {
    case 'untrusted':
      return { kind: 'error', code: 'untrusted' };
    case 'disabled':
      return { kind: 'warning', code: 'disabled', actions: ['configure'] };
    case 'configError':
      return { kind: 'error', code: 'configError' };
    case 'modelRequired':
    case 'modelEmpty':
      return { kind: 'warning', code: 'modelRequired' };
    case 'keyRequired':
      return { kind: 'warning', code: 'keyRequired' };
    case 'keyInvalid':
    case 'keyIdInvalid':
      return { kind: 'warning', code: 'keyInvalid' };
    case 'keyStoreUnavailable':
    case 'consentStoreUnavailable':
      return { kind: 'error', code: 'storeUnavailable' };
    case 'consentRequired':
      return { kind: 'warning', code: 'consentRequired' };
    case 'operationNotAllowed':
      return { kind: 'error', code: 'operationNotAllowed' };
    case 'categoryNotAllowed':
      return { kind: 'error', code: 'categoryNotAllowed' };
    case 'sourceNotAllowed':
      return { kind: 'warning', code: 'sourceNotAllowed' };
    case 'filterFailed':
      return { kind: 'error', code: 'filterFailed' };
    case 'requiredItemMissing':
      return { kind: 'error', code: 'requiredItemMissing' };
    case 'limitExceeded':
      return { kind: 'error', code: 'limitExceeded' };
    case 'notEligible':
      return { kind: 'info', code: 'notEligible' };
    case 'authRequired':
      return { kind: 'warning', code: 'authRequired', actions: ['manageKey'] };
    case 'rateLimited':
      return { kind: 'warning', code: 'rateLimited' };
    case 'operationInvalid':
    case 'invalidConsentSelection':
    default:
      return { kind: 'error', code: 'configError' };
  }
}

function staticForT3Reason(reason: T3Reason | 'lspTimeout' | 'llmUnavailable' | 'contractError'): StaticMessage | undefined {
  if (reason === 'staleVersion' || reason === 'documentNotOpen' || reason === 'cancelled') {
    return undefined;
  }
  if (reason === 'sourceNotAllowed') return { kind: 'warning', code: 'sourceNotAllowed' };
  if (reason === 'lspTimeout') return { kind: 'warning', code: 'lspTimeout' };
  if (reason === 'llmUnavailable') return { kind: 'error', code: 'llmUnavailable' };
  return { kind: 'error', code: 'contractError' };
}

function settingsView(status: Status, settings: Settings): {
  readonly provider: ProviderId;
  readonly model: string;
  readonly language: 'ru' | 'en';
  readonly profile: Settings['connections'][number] | undefined;
} {
  const profile = settings.connections.find(
    (candidate) => candidate.connectionId === settings.activeConnection,
  );
  return {
    provider: settings.provider ?? status.provider,
    model: settings.model ?? status.model,
    language: settings.language === 'en' ? 'en' : 'ru',
    profile,
  };
}

function stateSignature(
  status: Status,
  settings: Settings,
  clientGeneration: number,
): string {
  const { provider, model, language, profile } = settingsView(status, settings);
  return JSON.stringify({
    epoch: status.epoch,
    revision: status.revision,
    enabled: status.enabled,
    trusted: status.trusted,
    provider,
    model,
    language,
    activeConnection: settings.activeConnection,
    baseUrl: settings.baseUrl ?? null,
    inlineMode: status.inlineMode,
    effectiveInlineMode: status.effectiveInlineMode,
    settingsInlineMode: settings.inlineMode,
    settingsEnabled: settings.enabled,
    exclude: settings.exclude,
    connectionId: status.connectionId ?? null,
    connectionLabel: status.connectionLabel ?? profile?.label ?? null,
    protocol: profile?.protocol ?? null,
    serviceBase: status.serviceBase ?? null,
    modelEmpty: status.modelEmpty,
    keyRequired: status.keyRequired,
    keyPresent: status.keyPresent,
    configured: status.configured,
    configError: status.configError?.code ?? null,
    storageErrors: status.storageErrors
      ? {
          keyStoreUnavailable: status.storageErrors.keyStoreUnavailable === true,
          consentStoreUnavailable: status.storageErrors.consentStoreUnavailable === true,
        }
      : null,
    consent: status.consent,
    authBlocked: status.authBlocked,
    cooldownActive: status.cooldownRemainingMs > 0,
    clientGeneration,
  });
}

export function createInlineController(options: InlineControllerOptions): InlineController {
  const { host, gateway, notifier, snooze, showStaticMessage, clock } = options;
  const cache = new InlineCache();
  const rateLimiter = new InlineRateLimiter();
  const disposables: DisposableLike[] = [];
  let disposed = false;
  let requestSeq = 0;
  let active: ActiveEntry | undefined;
  let inRecheck = false;

  const reportEvent = (event: ReportEvent): void => {
    if (disposed) return;
    try {
      gateway.reportEvent(event);
    } catch {
      // Ошибка журнала не должна ломать inline.
    }
  };

  const reportSuccess = (feature: InlineFeature): void => {
    try {
      notifier.reportSuccess(feature);
    } catch {
      // Ошибка notifier не должна ломать inline.
    }
  };

  const showStatic = (message: StaticMessage | undefined, userInitiated: boolean): void => {
    if (!message || !userInitiated || disposed) return;
    try {
      if (message.actions) showStaticMessage(message.kind, message.code, message.actions);
      else showStaticMessage(message.kind, message.code);
    } catch {
      // Ошибка UI не должна ломать inline.
    }
  };

  const isActive = (entry: ActiveEntry): boolean =>
    !disposed &&
    active === entry &&
    !entry.cancelled &&
    !entry.finished &&
    !entry.cancelSource.token.isCancellationRequested;

  const clearEntryTimer = (entry: ActiveEntry): void => {
    if (entry.hasTimer) {
      entry.hasTimer = false;
      try {
        clock.clearTimeout(entry.timer);
      } catch {
        // Игнорируем ошибку таймера.
      }
      entry.timer = undefined;
    }
  };

  const disposeEntry = (entry: ActiveEntry): void => {
    clearEntryTimer(entry);
    for (const cleanup of entry.cleanups.splice(0)) {
      try {
        cleanup.dispose();
      } catch {
        // Игнорируем ошибку dispose.
      }
    }
  };

  const cancelActive = (): void => {
    active?.cancel();
  };

  const recheckGuarded = (): Status => {
    inRecheck = true;
    try {
      return gateway.recheckState();
    } finally {
      inRecheck = false;
    }
  };

  const buildSnapshot = (request: InlineProviderRequest):
    | {
        readonly uri: string;
        readonly version: number;
        readonly instance: object;
        readonly position: Position;
        readonly selection: Range;
        readonly eol: '\n' | '\r\n';
      }
    | undefined => {
    const editor = host.getActiveEditor();
    if (!editor) return undefined;
    const doc = editor.document;
    if (
      doc.uri !== request.document.uri ||
      doc.version !== request.document.version ||
      doc.instance !== request.document.instance
    ) {
      return undefined;
    }
    if (editor.selectedCompletionInfo !== undefined) return undefined;
    return {
      uri: doc.uri,
      version: doc.version,
      instance: doc.instance,
      position: copyPosition(request.position),
      selection: copyRange(editor.selection),
      eol: editor.eol,
    };
  };

  const editorMatches = (snapshot: InlineStatusSnapshot): boolean => {
    const editor = host.getActiveEditor();
    if (!editor) return false;
    const doc = editor.document;
    if (
      doc.uri !== snapshot.uri ||
      doc.version !== snapshot.version ||
      doc.instance !== snapshot.instance
    ) {
      return false;
    }
    if (editor.eol !== snapshot.eol) return false;
    if (!positionsEqual(editor.position, snapshot.position)) return false;
    if (!rangesEqual(editor.selection, snapshot.selection)) return false;
    if (editor.selectedCompletionInfo !== undefined) return false;
    return true;
  };

  const clientMatches = (snapshot: InlineStatusSnapshot): boolean => {
    const client = host.getActiveClient();
    return (
      compatibleClient(client) &&
      client.generation === snapshot.clientGeneration
    );
  };

  const checkStateStillCurrent = (entry: ActiveEntry, snapshot: InlineStatusSnapshot): boolean => {
    if (!isActive(entry)) return false;
    if (!editorMatches(snapshot)) return false;
    if (!clientMatches(snapshot)) return false;
    let status: Status;
    let settings: Settings;
    try {
      status = gateway.recheckState();
      if (!isActive(entry)) return false;
      settings = gateway.readSettings();
    } catch {
      return false;
    }
    if (!isActive(entry)) return false;
    if (!editorMatches(snapshot)) return false;
    if (!clientMatches(snapshot)) return false;
    return stateSignature(status, settings, snapshot.clientGeneration) === snapshot.signature;
  };

  const finishEntry = (
    entry: ActiveEntry,
    items: readonly InlineCompletionItemResult[],
  ): void => {
    if (!entry.finished) {
      entry.finished = true;
      disposeEntry(entry);
      if (active === entry) active = undefined;
      entry.finish(items);
    }
  };

  const finishWithStatic = (
    entry: ActiveEntry,
    snapshot: InlineStatusSnapshot | undefined,
    userInitiated: boolean,
    message: StaticMessage | undefined,
    code?: string,
  ): void => {
    if (!isActive(entry)) return;
    if (message) showStatic(message, userInitiated);
    if (code && snapshot) {
      reportEvent({
        event: 'inline_error',
        feature: snapshot.feature,
        status: 'error',
        code: (code === 'missingRequired' ? 'contractError' : code) as ReportEventCode,
      });
    }
    finishEntry(entry, []);
  };

  const buildItem = (
    text: string,
    snapshot: InlineStatusSnapshot,
  ): InlineCompletionItemResult => {
    const range = {
      start: copyPosition(snapshot.position),
      end: copyPosition(snapshot.position),
    };
    const insertText = snapshot.eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text;
    return { range, insertText };
  };

  const finishSuccess = (
    entry: ActiveEntry,
    snapshot: InlineStatusSnapshot,
    text: string,
  ): void => {
    if (!isActive(entry)) return;
    if (!editorMatches(snapshot) || !clientMatches(snapshot)) {
      finishEntry(entry, []);
      return;
    }
    const item = buildItem(text, snapshot);
    reportSuccess(snapshot.feature);
    finishEntry(entry, [item]);
  };

  const runPipeline = async (
    entry: ActiveEntry,
    request: InlineProviderRequest,
    snapshot: InlineStatusSnapshot,
  ): Promise<void> => {
    try {
      if (!isActive(entry)) return;
      if (snapshot.triggerKind === 'Automatic' && !checkStateStillCurrent(entry, snapshot)) {
        finishEntry(entry, []);
        return;
      }
      const { uri, version, position, selection } = snapshot;
      const params: InlineContextParams = buildInlineContextParams({
        uri,
        version,
        position,
        ...(selectionKey(selection) !== null ? { selection: copyRange(selection) } : {}),
      });
      const t3 = await requestInlineContext({
        host,
        clock,
        params,
        clientGeneration: snapshot.clientGeneration,
        token: entry.cancelSource.token,
      });
      if (!isActive(entry)) return;
      if (!t3.ok) {
        const message = staticForT3Reason(t3.code);
        if (t3.code === 'cancelled') {
          finishEntry(entry, []);
          return;
        }
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          message,
          t3.code === 'llmUnavailable' ? 'llmUnavailable' : t3.code === 'lspTimeout' ? 'lspTimeout' : 'contractError',
        );
        return;
      }
      if (!checkStateStillCurrent(entry, snapshot)) {
        finishEntry(entry, []);
        return;
      }
      const parsed = parseInlineContextEnvelope(t3.raw, { uri, version });
      if (parsed.kind === 'invalid') {
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          { kind: 'error', code: 'contractError' },
          'contractError',
        );
        return;
      }
      if (parsed.kind === 't3Error') {
        const message = staticForT3Reason(parsed.reason);
        if (!message) {
          finishEntry(entry, []);
          return;
        }
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          message,
          parsed.reason,
        );
        return;
      }
      const contextResult = planInlineContext(parsed.envelope, { uri, version });
      if (contextResult.kind === 'error') {
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          { kind: 'error', code: 'contractError' },
          'contractError',
        );
        return;
      }
      if (contextResult.kind === 'skip') {
        reportEvent({
          event: 'inline_skip',
          feature: snapshot.feature,
          status: 'skipped',
          code: contextResult.reason,
        });
        finishEntry(entry, []);
        return;
      }
      const context: EligibleContext = contextResult.context;
      const template = contextResult.template;
      let capability: ReturnType<InlineControllerOptions['gateway']['getFimCapability']>;
      try {
        capability = gateway.getFimCapability(snapshot.provider, snapshot.model);
      } catch {
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          { kind: 'error', code: 'contractError' },
          'contractError',
        );
        return;
      }
      if (
        !capability ||
        (capability.kind !== 'fim' && capability.kind !== 'chat')
      ) {
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          { kind: 'error', code: 'contractError' },
          'contractError',
        );
        return;
      }
      const budget = planInlineBudget({
        context,
        language: snapshot.language,
        template,
        capabilityKind: capability.kind,
      });
      if (!budget.ok) {
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          { kind: 'error', code: 'contractError' },
          'contractError',
        );
        return;
      }
      if (!isActive(entry)) return;
      const items = [context.prefix, context.suffix, ...context.items];
      let preparedResult: ReturnType<InlineControllerOptions['gateway']['prepareContext']>;
      try {
        preparedResult = gateway.prepareContext(snapshot.feature, { uri, version }, items);
      } catch {
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          { kind: 'error', code: 'configError' },
          'configError',
        );
        return;
      }
      if (!preparedResult.ok) {
        if (SILENT_GATEWAY_CODES.has(preparedResult.code)) {
          finishEntry(entry, []);
          return;
        }
        const message = staticForGatewayCode(preparedResult.code);
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          message,
          message ? preparedResult.code : undefined,
        );
        return;
      }
      const prepared = gateway.preparedItems(preparedResult.handle);
      if (!Array.isArray(prepared)) {
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          { kind: 'error', code: 'contractError' },
          'contractError',
        );
        return;
      }
      const prompt = planInlinePrompt({
        context,
        prepared,
        capability,
        language: snapshot.language,
        template,
      });
      if (prompt.kind === 'skip') {
        reportEvent({
          event: 'inline_skip',
          feature: snapshot.feature,
          status: 'skipped',
          code: prompt.reason,
        });
        finishEntry(entry, []);
        return;
      }
      if (prompt.kind === 'error') {
        const code = prompt.code === 'missingRequired' ? 'missingRequired' : 'contractError';
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          { kind: 'error', code },
          code,
        );
        return;
      }
      if (!isActive(entry)) return;
      if (!checkStateStillCurrent(entry, snapshot)) {
        finishEntry(entry, []);
        return;
      }
      if (entry.cancelSource.token.isCancellationRequested || entry.abort.signal.aborted) {
        return;
      }
      const now = clock.now();
      if (!rateLimiter.canRequest(now)) {
        const message: StaticMessage = { kind: 'warning', code: 'tooFrequent' };
        if (snapshot.userInitiated && !disposed) showStaticMessage(message.kind, message.code);
        finishEntry(entry, []);
        return;
      }
      if (entry.cancelSource.token.isCancellationRequested || entry.abort.signal.aborted) {
        return;
      }
      rateLimiter.record(now);
      let send: SendResult;
      try {
        if (prompt.kind === 'fim') {
          send = await gateway.sendFim(preparedResult.handle, prompt.parts, prompt.mode, {
            signal: entry.abort.signal,
          });
        } else {
          send = await gateway.sendChat(preparedResult.handle, prompt.parts, {
            signal: entry.abort.signal,
          });
        }
      } catch {
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          { kind: 'error', code: 'contractError' },
          'contractError',
        );
        return;
      }
      if (!isActive(entry)) return;
      if (!send.ok) {
        if (SILENT_GATEWAY_CODES.has(send.code)) {
          finishEntry(entry, []);
          return;
        }
        if (NETWORK_GATEWAY_CODES.has(send.code)) {
          try {
            notifier.reportError(send, {
              feature: snapshot.feature,
              userInitiated: snapshot.userInitiated,
            });
          } catch {
            // Ошибка notifier не должна ломать inline.
          }
          reportEvent({
            event: 'inline_error',
            feature: snapshot.feature,
            status: 'error',
            code: send.code,
          });
          finishEntry(entry, []);
          return;
        }
        const message = staticForGatewayCode(send.code);
        reportEvent({
          event: 'inline_error',
          feature: snapshot.feature,
          status: 'error',
          code: send.code,
        });
        if (message) showStatic(message, snapshot.userInitiated);
        finishEntry(entry, []);
        return;
      }
      if (!checkStateStillCurrent(entry, snapshot)) {
        finishEntry(entry, []);
        return;
      }
      if (typeof send.text !== 'string') {
        finishWithStatic(
          entry,
          snapshot,
          snapshot.userInitiated,
          { kind: 'error', code: 'contractError' },
          'contractError',
        );
        return;
      }
      const post = postprocessInline({
        raw: send.text,
        prefix: context.prefix.text,
        suffix: context.suffix.text,
        prefixTruncated: context.prefix.truncated === true,
        suffixTruncated: context.suffix.truncated === true,
        template,
      });
      if (!post.ok) {
        reportEvent({
          event: 'inline_skip',
          feature: snapshot.feature,
          status: 'skipped',
          code: post.reason,
        });
        finishEntry(entry, []);
        return;
      }
      if (!checkStateStillCurrent(entry, snapshot)) {
        finishEntry(entry, []);
        return;
      }
      cache.set(snapshot.cacheKey, {
        uri: snapshot.uri,
        feature: snapshot.feature,
        triggerKind: snapshot.triggerKind,
        instance: snapshot.instance,
        version: snapshot.version,
        eol: snapshot.eol,
        text: post.text,
      });
      finishSuccess(entry, snapshot, post.text);
    } catch {
      if (isActive(entry)) {
        const message: StaticMessage = { kind: 'error', code: 'contractError' };
        showStatic(message, snapshot.userInitiated);
        reportEvent({
          event: 'inline_error',
          feature: snapshot.feature,
          status: 'error',
          code: 'contractError',
        });
        finishEntry(entry, []);
      }
    }
  };

  const preflight = (
    request: InlineProviderRequest,
  ): InlineStatusSnapshot | undefined => {
    const triggerKind: InlineTriggerKind =
      request.context.triggerKind === 'Invoke' ? 'Invoke' : 'Automatic';
    const userInitiated = triggerKind === 'Invoke';
    let status: Status;
    try {
      status = recheckGuarded();
    } catch {
      return undefined;
    }
    if (triggerKind === 'Automatic' && status.effectiveInlineMode !== 'auto') {
      return undefined;
    }
    const feature: InlineFeature =
      status.effectiveInlineMode === 'auto'
        ? 'inline_auto'
        : status.effectiveInlineMode === 'manual'
          ? 'inline_manual'
          : status.inlineMode === 'auto'
            ? 'inline_auto'
            : 'inline_manual';
    const isUntitled = request.document.isUntitled || request.document.uri.startsWith('untitled:');
    if (isUntitled && feature === 'inline_auto') return undefined;
    const fail = (message: StaticMessage | undefined): undefined => {
      showStatic(message, userInitiated);
      return undefined;
    };
    if (!status.enabled) {
      return fail({ kind: 'warning', code: 'disabled', actions: ['configure'] });
    }
    if (!status.trusted) return fail({ kind: 'error', code: 'untrusted' });
    if (status.configError) return fail({ kind: 'error', code: 'configError' });
    if (
      status.storageErrors?.keyStoreUnavailable === true ||
      status.storageErrors?.consentStoreUnavailable === true
    ) {
      return fail({ kind: 'error', code: 'storeUnavailable' });
    }
    if (status.modelEmpty) return fail({ kind: 'warning', code: 'modelRequired' });
    if (status.keyRequired && !status.keyPresent) {
      return fail({ kind: 'warning', code: 'keyRequired' });
    }
    if (status.effectiveInlineMode === 'off') {
      return fail({ kind: 'warning', code: 'consentRequired' });
    }
    if (feature === 'inline_auto') {
      if (!status.consent.endpoint || !status.consent.inlineAuto) {
        return fail({ kind: 'warning', code: 'consentRequired' });
      }
    } else if (!status.consent.endpoint) {
      return fail({ kind: 'warning', code: 'consentRequired' });
    }
    if (status.authBlocked) {
      return fail({ kind: 'warning', code: 'authRequired', actions: ['manageKey'] });
    }
    if (status.cooldownRemainingMs > 0) {
      return fail({ kind: 'warning', code: 'rateLimited' });
    }
    if (triggerKind === 'Automatic' && snooze.isSnoozed()) return undefined;
    const client = host.getActiveClient();
    if (!compatibleClient(client)) {
      return fail({ kind: 'error', code: 'llmUnavailable' });
    }
    let settings: Settings;
    try {
      settings = gateway.readSettings();
    } catch {
      return fail({ kind: 'error', code: 'configError' });
    }
    const view = settingsView(status, settings);
    const built = buildSnapshot(request);
    if (!built) return undefined;
    const signature = stateSignature(status, settings, client.generation);
    const cacheKey = JSON.stringify([
      signature,
      feature,
      triggerKind,
      built.uri,
      built.version,
      built.position.line,
      built.position.character,
      selectionKey(built.selection),
      built.eol,
    ]);
    return {
      status,
      settings,
      feature,
      triggerKind,
      userInitiated,
      language: view.language,
      provider: view.provider,
      model: view.model,
      clientGeneration: client.generation,
      signature,
      ...built,
      cacheKey,
    };
  };

  const provideInlineCompletionItems = (
    request: InlineProviderRequest,
  ): Promise<readonly InlineCompletionItemResult[]> => {
    if (disposed) return Promise.resolve([]);
    cancelActive();
    const seq = ++requestSeq;
    let resolvePromise!: (items: readonly InlineCompletionItemResult[]) => void;
    const promise = new Promise<readonly InlineCompletionItemResult[]>((resolve) => {
      resolvePromise = resolve;
    });
    const cancelSource = new InlineCancellationSource();
    const abort = new AbortController();
    const entry: ActiveEntry = {
      id: seq,
      triggerKind:
        request.context.triggerKind === 'Invoke' ? 'Invoke' : 'Automatic',
      uri: request.document.uri,
      cancelSource,
      abort,
      timer: undefined,
      hasTimer: false,
      cancelled: false,
      finished: false,
      cleanups: [],
      addCleanup(disposable) {
        if (this.finished) disposable.dispose();
        else this.cleanups.push(disposable);
      },
      finish(items) {
        for (const cleanup of this.cleanups.splice(0)) {
          try {
            cleanup.dispose();
          } catch {
            // Игнорируем ошибку dispose.
          }
        }
        if (this.timer !== undefined) {
          try {
            clock.clearTimeout(this.timer);
          } catch {
            // Игнорируем ошибку таймера.
          }
          this.timer = undefined;
          this.hasTimer = false;
        }
        cancelSource.dispose();
        resolvePromise(items);
      },
      cancel() {
        if (this.finished) return;
        this.cancelled = true;
        if (active === this) active = undefined;
        if (this.hasTimer) {
          this.hasTimer = false;
          try {
            clock.clearTimeout(this.timer);
          } catch {
            // Игнорируем ошибку таймера.
          }
          this.timer = undefined;
        }
        for (const cleanup of this.cleanups.splice(0)) {
          try {
            cleanup.dispose();
          } catch {
            // Игнорируем ошибку dispose.
          }
        }
        cancelSource.cancel();
        cancelSource.dispose();
        abort.abort();
        this.finished = true;
        resolvePromise([]);
      },
    };
    active = entry;
    entry.addCleanup(
      request.token.onCancellationRequested(() => {
        if (active === entry) entry.cancel();
      }),
    );
    entry.addCleanup(
      cancelSource.token.onCancellationRequested(() => {
        if (!abort.signal.aborted) abort.abort();
      }),
    );
    if (request.token.isCancellationRequested) {
      entry.cancel();
      return promise;
    }
    if (request.context.selectedCompletionInfo !== undefined) {
      entry.cancel();
      return promise;
    }
    const snapshot = preflight(request);
    if (!snapshot || !isActive(entry)) {
      if (isActive(entry)) finishEntry(entry, []);
      return promise;
    }
    if (!editorMatches(snapshot) || !clientMatches(snapshot)) {
      finishEntry(entry, []);
      return promise;
    }
    const cached = cache.get(snapshot.cacheKey);
    if (cached) {
      if (
        cached.uri === snapshot.uri &&
        cached.instance === snapshot.instance &&
        cached.version === snapshot.version &&
        cached.eol === snapshot.eol &&
        cached.feature === snapshot.feature &&
        cached.triggerKind === snapshot.triggerKind &&
        editorMatches(snapshot) &&
        clientMatches(snapshot)
      ) {
        finishSuccess(entry, snapshot, cached.text);
        return promise;
      }
      cache.delete(snapshot.cacheKey);
    }
    if (!rateLimiter.canRequest(clock.now())) {
      if (snapshot.userInitiated && !disposed) {
        showStaticMessage('warning', 'tooFrequent');
      }
      finishEntry(entry, []);
      return promise;
    }
    const start = (): void => {
      if (!isActive(entry)) return;
      void runPipeline(entry, request, snapshot);
    };
    if (snapshot.triggerKind === 'Automatic') {
      entry.hasTimer = true;
      entry.timer = clock.setTimeout(() => {
        entry.hasTimer = false;
        entry.timer = undefined;
        start();
      }, INLINE_AUTO_DEBOUNCE_MS);
    } else {
      start();
    }
    return promise;
  };

  const offState = gateway.onStateChange(() => {
    cache.clear();
    if (!inRecheck) cancelActive();
  });
  disposables.push({ dispose: () => offState() });
  disposables.push(
    host.onDidChangeDocument((uri) => {
      if (disposed) return;
      cache.clearUri(uri);
      if (active && active.uri === uri) cancelActive();
    }),
  );
  disposables.push(
    host.onDidCloseDocument((uri) => {
      if (disposed) return;
      cache.clearUri(uri);
      if (active && active.uri === uri) cancelActive();
    }),
  );
  disposables.push(
    host.onDidChangeSelection(() => {
      if (!disposed) cancelActive();
    }),
  );
  disposables.push(
    host.onDidChangeActiveEditor(() => {
      if (!disposed) cancelActive();
    }),
  );
  disposables.push(
    host.onWindowFocus((focused) => {
      if (!disposed && !focused) cancelActive();
    }),
  );
  disposables.push(
    host.onDidChangeClient(() => {
      if (disposed) return;
      cache.clear();
      cancelActive();
    }),
  );
  disposables.push(
    snooze.onDidChange(() => {
      if (disposed) return;
      cache.clearAutomatic();
      if (active && active.triggerKind === 'Automatic') cancelActive();
    }),
  );

  return {
    provideInlineCompletionItems,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelActive();
      cache.clear();
      rateLimiter.reset();
      for (const disposable of disposables.splice(0)) {
        try {
          disposable.dispose();
        } catch {
          // Игнорируем ошибку dispose слушателя.
        }
      }
    },
  };
}
