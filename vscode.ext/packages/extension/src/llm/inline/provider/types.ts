import type {
  Position,
  ProviderId,
  Range,
  Status,
} from '@parser3-apus/llm-contract';
import type { LlmGateway } from '../../gateway';
import type {
  DisposableLike,
  InlineSnoozeService,
  LlmUiNotifier,
  StaticAction,
  StaticMessageCode,
  StaticMessageKind,
} from '../../ui/types';

export type InlineFeature = 'inline_auto' | 'inline_manual';
export type InlineTriggerKind = 'Automatic' | 'Invoke';

export interface InlineCancellationToken {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => void): DisposableLike;
}

export interface InlineClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  random(): number;
}

export interface InlineDocument {
  readonly uri: string;
  readonly version: number;
  readonly instance: object;
  readonly isUntitled: boolean;
  getText(): string;
}

export interface InlineActiveEditor {
  readonly document: InlineDocument;
  readonly position: Position;
  readonly selection: Range;
  readonly eol: '\n' | '\r\n';
  readonly selectedCompletionInfo?: unknown;
}

export interface InlineActiveClient {
  readonly generation: number;
  readonly capabilities: unknown;
}

export interface InlineRequestLspOptions {
  readonly token: InlineCancellationToken;
  readonly timeoutMs: number;
}

export interface InlineHost {
  getActiveEditor(): InlineActiveEditor | undefined;
  onDidChangeDocument(listener: (uri: string) => void): DisposableLike;
  onDidCloseDocument(listener: (uri: string) => void): DisposableLike;
  onDidChangeSelection(listener: () => void): DisposableLike;
  onDidChangeActiveEditor(listener: () => void): DisposableLike;
  onWindowFocus(listener: (focused: boolean) => void): DisposableLike;
  getActiveClient(): InlineActiveClient | undefined;
  onDidChangeClient(listener: () => void): DisposableLike;
  requestLsp(
    method: string,
    params: Record<string, unknown>,
    options: InlineRequestLspOptions,
  ): Promise<unknown>;
}

export type InlineGateway = Pick<
  LlmGateway,
  | 'recheckState'
  | 'getStatus'
  | 'readSettings'
  | 'onStateChange'
  | 'prepareContext'
  | 'preparedItems'
  | 'getFimCapability'
  | 'sendFim'
  | 'sendChat'
  | 'reportEvent'
>;

export type InlineNotifier = LlmUiNotifier;

export type InlineShowStaticMessage = (
  kind: StaticMessageKind,
  code: StaticMessageCode,
  actions?: readonly StaticAction[],
) => void;

export interface InlineProviderContextInput {
  readonly triggerKind: InlineTriggerKind;
  readonly selectedCompletionInfo?: unknown;
}

export interface InlineProviderRequest {
  readonly document: InlineDocument;
  readonly position: Position;
  readonly context: InlineProviderContextInput;
  readonly token: InlineCancellationToken;
}

export interface InlineCompletionItemResult {
  readonly range: Range;
  readonly insertText: string;
}

export interface InlineControllerOptions {
  readonly host: InlineHost;
  readonly gateway: InlineGateway;
  readonly notifier: InlineNotifier;
  readonly snooze: InlineSnoozeService;
  readonly showStaticMessage: InlineShowStaticMessage;
  readonly clock: InlineClock;
}

export interface InlineController {
  provideInlineCompletionItems(
    request: InlineProviderRequest,
  ): Promise<readonly InlineCompletionItemResult[]>;
  dispose(): void;
}

export interface InlineStatusSnapshot {
  readonly status: Status;
  readonly settings: ReturnType<InlineGateway['readSettings']>;
  readonly feature: InlineFeature;
  readonly triggerKind: InlineTriggerKind;
  readonly userInitiated: boolean;
  readonly language: 'ru' | 'en';
  readonly provider: ProviderId;
  readonly model: string;
  readonly clientGeneration: number;
  readonly signature: string;
  readonly uri: string;
  readonly version: number;
  readonly instance: object;
  readonly position: Position;
  readonly selection: Range;
  readonly eol: '\n' | '\r\n';
  readonly cacheKey: string;
}
