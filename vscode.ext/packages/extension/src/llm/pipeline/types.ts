import type {
  ContextItem,
  DocAnchor,
  DocsTarget,
  ExtractionIssue,
  ExtractionIssueCode,
  FixDiagnosticRef,
  FixTarget,
  LlmFeature,
  Position,
  Range,
  ValidationIssueCode,
} from '@parser3-apus/llm-contract';
import type { LlmGateway } from '../gateway';
import type {
  DisposableLike,
  LlmUiNotifier,
  StaticAction,
  StaticMessageCode,
  StaticMessageKind,
} from '../ui/types';

export type PipelineFeature = 'docs' | 'fix';

export type PipelineGateway = Pick<
  LlmGateway,
  | 'recheckState'
  | 'getStatus'
  | 'readSettings'
  | 'onStateChange'
  | 'prepareContext'
  | 'preparedItems'
  | 'sendChat'
  | 'discardOperation'
  | 'consumeOperation'
  | 'peekOperation'
  | 'reportEvent'
>;

export type PipelineShowStaticMessage = (
  kind: StaticMessageKind,
  code: StaticMessageCode,
  actions?: readonly StaticAction[],
) => void;

export interface PipelineNotifier extends LlmUiNotifier {}

export interface PipelineCancellationToken {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => void): DisposableLike;
}

export interface PipelineProgress {
  report(value: { message?: string; increment?: number }): void;
}

export interface PipelineProgressOptions {
  readonly title: string;
  readonly cancellable: boolean;
}

export interface OpenPipelineDocument {
  readonly uri: string;
  readonly version: number;
  readonly instance?: object;
  getText(): string;
}

export interface PipelinePreviewDiff {
  readonly sessionId: string;
  readonly originalUri: string;
  readonly previewUri: string;
  readonly title: string;
}

export interface PipelineTextEdit {
  readonly uri: string;
  readonly range: Range;
  readonly newText: string;
}

export interface PipelineMessageAction {
  readonly id: string;
  readonly label: string;
}

export interface PipelineMessageOptions {
  readonly actions?: readonly PipelineMessageAction[];
  readonly modal?: boolean;
}

export interface PipelineQuickPickItem<T> {
  readonly label: string;
  readonly description?: string;
  readonly value: T;
}

export interface PipelineQuickPickOptions {
  readonly title?: string;
  readonly placeHolder?: string;
}

export interface ActivePipelineClient {
  readonly generation: number;
  readonly capabilities: unknown;
}

export interface PipelineRequestOptions {
  readonly token: PipelineCancellationToken;
  readonly timeoutMs: number;
}

export interface PipelineHost {
  withProgress<T>(
    options: PipelineProgressOptions,
    task: (progress: PipelineProgress, token: PipelineCancellationToken) => Promise<T>,
  ): Promise<T>;
  registerPreviewProvider(provider: (uri: string) => string): DisposableLike;
  setPreviewContent(uri: string, content: string): void;
  clearPreviewContent(uri: string): void;
  openPreviewDiff(preview: PipelinePreviewDiff): Promise<void>;
  closePreview(preview: PipelinePreviewDiff): Promise<void>;
  getOpenDocument(uri: string): OpenPipelineDocument | undefined;
  applyEdit(edit: PipelineTextEdit): Promise<boolean>;
  showMessage(
    kind: 'info' | 'warning' | 'error',
    message: string,
    options?: PipelineMessageOptions,
  ): Promise<string | undefined>;
  showQuickPick<T>(
    items: readonly PipelineQuickPickItem<T>[],
    options?: PipelineQuickPickOptions,
  ): Promise<T | undefined>;
  executeCommand(commandId: string): Promise<unknown>;
  registerCommand(
    commandId: string,
    handler: (...args: unknown[]) => unknown,
  ): DisposableLike;
  setContext(key: string, value: unknown): void;
  onDidChangeDocument(listener: (uri: string) => void): DisposableLike;
  onDidCloseDocument(listener: (uri: string) => void): DisposableLike;
  onDidClosePreviewTab(listener: (sessionId: string) => void): DisposableLike;
  getActiveClient(): ActivePipelineClient | undefined;
  requestLsp(
    method: string,
    params: Record<string, unknown>,
    options: PipelineRequestOptions,
  ): Promise<unknown>;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
  cryptoRandomId(): string;
}

export interface EditTargetMeta {
  readonly kind:
    | DocsTarget['kind']
    | FixTarget['kind'];
  readonly editableMode?: FixTarget['editableMode'];
  readonly docAnchorMode?: DocAnchor['mode'];
}

export interface RetryIssue {
  readonly code: ValidationIssueCode | ExtractionIssueCode;
  readonly relativeLine?: number;
  readonly identifier?: string;
}

export interface BuildTemplatesInput {
  readonly language: 'ru' | 'en';
  readonly targetMeta: EditTargetMeta;
  readonly retryCodes: readonly RetryIssue[];
}

export interface EditTemplates {
  readonly system: string;
  readonly user: string;
}

export type ExtractResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly issue: ExtractionIssue };

export interface EditFeatureAdapter {
  readonly feature: PipelineFeature;
  buildTemplates(input: BuildTemplatesInput): EditTemplates;
  extract(responseText: string, targetMeta: EditTargetMeta): ExtractResult;
}

export type EditRunRequest =
  | { readonly uri: string; readonly position: Position; readonly diagnostic?: never }
  | { readonly uri: string; readonly diagnostic: FixDiagnosticRef; readonly position?: never };

export interface RunEditOptions {
  readonly token?: PipelineCancellationToken;
  readonly expectedVersion?: number;
}

export type EditRunStatus =
  | 'preview-opened'
  | 'applied'
  | 'discarded'
  | 'cancelled'
  | 'error'
  | 'skipped';

export interface EditRunResult {
  readonly status: EditRunStatus;
  readonly code?: string;
}

export interface LlmFeatureGate {
  readonly ok: boolean;
  readonly enabled: boolean;
  readonly trusted: boolean;
  readonly configOk: boolean;
  readonly clientGeneration: number;
  readonly contractVersion: number;
  readonly fixWithAiValid: boolean;
  readonly fixRuleIds: readonly string[];
  readonly parserSyntaxCodes: readonly string[];
  readonly reason?: string;
}

export interface DocsProbeCurrent {
  readonly uri: string;
  readonly version: number;
  readonly instance: object;
}

export interface DocsProbeOptions {
  readonly signal?: AbortSignal;
  readonly token?: PipelineCancellationToken;
}

export type DocsProbeResult =
  | {
      readonly ok: true;
      readonly available: true;
      readonly action: 'generate' | 'regenerate';
      readonly targetKind: 'method' | 'class' | 'emptyDocPlaceholder';
      readonly triggerRanges: readonly Range[];
    }
  | { readonly ok: true; readonly available: false; readonly reason: string }
  | { readonly ok: false; readonly code: string };

export interface EditPipeline {
  getDocsGate(): LlmFeatureGate;
  getFixGate(): LlmFeatureGate;
  probeDocsTrigger(
    current: DocsProbeCurrent,
    position: Position,
    options?: DocsProbeOptions,
  ): Promise<DocsProbeResult>;
  runEdit(
    adapter: EditFeatureAdapter,
    request: EditRunRequest,
    options?: RunEditOptions,
  ): Promise<EditRunResult>;
  applyPreview(sessionId?: string): Promise<EditRunResult>;
  discardPreview(sessionId?: string): Promise<EditRunResult>;
  dispose(): void;
}

export interface CreateEditPipelineOptions {
  readonly gateway: PipelineGateway;
  readonly notifier: PipelineNotifier;
  readonly showStaticMessage: PipelineShowStaticMessage;
  readonly host: PipelineHost;
}

export interface ValidatedContext<T extends DocsTarget | FixTarget> {
  readonly target: T;
  readonly items: readonly ContextItem[];
  readonly totalChars: number;
}
