import type {
  ConsentRequest,
  ConsentSummary,
  GatewayErrorCode,
  HostLocation,
  LlmErrorKind,
  LlmErrorSubkind,
  LlmFeature,
  Status,
  TestConnectionMode,
} from '@parser3-apus/llm-contract';
import type { LlmGateway } from '../gateway';

export const LLM_COMMANDS = Object.freeze({
  configure: 'parser3-apus.llm.configure',
  chooseModel: 'parser3-apus.llm.chooseModel',
  inlineMode: 'parser3-apus.llm.inlineMode',
  snoozeInline: 'parser3-apus.llm.snoozeInline',
  cancelSnooze: 'parser3-apus.llm.cancelSnooze',
  showLog: 'parser3-apus.llm.showLog',
  showLastPrompt: 'parser3-apus.llm.showLastPrompt',
  revokeConsent: 'parser3-apus.llm.revokeConsent',
  revokeAutoConsent: 'parser3-apus.llm.revokeAutoConsent',
  revokeLocalDiscoveryConsent: 'parser3-apus.llm.revokeLocalDiscoveryConsent',
  manageKey: 'parser3-apus.llm.manageKey',
  showMenu: 'parser3-apus.llm.showMenu',
  switchConnection: 'parser3-apus.llm.switchConnection',
});

export type StaticAction = 'configure' | 'manageKey' | 'showLog' | 'openSettings';

export type StaticMessageKind = 'info' | 'warning' | 'error';

export type StaticMessageCode =
  | 'lspTimeout'
  | 'contractError'
  | 'llmUnavailable'
  | 'documentChanged'
  | 'settingsChanged'
  | 'previewApplyFailed'
  | 'output.invalid'
  | 'validationFailed'
  | 'applyRejected'
  | 'cancelled'
  | 'untrusted'
  | 'configError'
  | 'consentRequired'
  | 'storeUnavailable'
  | 'tooFrequent'
  | 'disabled'
  | 'sourceNotAllowed'
  | 'keyRequired'
  | 'modelRequired'
  | 'rateLimited'
  | 'authRequired'
  | 'secretDetected'
  | 'documentNotOpen'
  | 'noTarget'
  | 'unsupportedSymbol'
  | 'staleVersion'
  | 'invalidPosition'
  | 'indexNotReady'
  | 'optionModelUnavailable'
  | 'limitExceeded'
  | 'noDiagnostic'
  | 'operationNotAllowed'
  | 'categoryNotAllowed'
  | 'filterFailed'
  | 'requiredItemMissing'
  | 'keyInvalid'
  | 'modelEmpty'
  | 'missingRequired'
  | 'notEligible'
  | 'keyStoreUnavailable'
  | 'endpointError'
  | 'operationInvalid'
  | 'invalidConsentSelection';

export interface DisposableLike {
  dispose(): void;
}

export interface UiActionButton {
  readonly id: string;
  readonly label: string;
}

export interface MessageOptions {
  readonly modal?: boolean;
  readonly detail?: string;
  readonly actions?: readonly UiActionButton[];
}

export interface QuickPickItem<T> {
  readonly label: string;
  readonly description?: string;
  readonly detail?: string;
  readonly picked?: boolean;
  readonly value: T;
}

export interface QuickPickOptions {
  readonly title?: string;
  readonly placeHolder?: string;
  readonly canPickMany?: boolean;
}

export interface InputBoxOptions {
  readonly title?: string;
  readonly prompt?: string;
  readonly value?: string;
  readonly password?: boolean;
  readonly ignoreFocusOut?: boolean;
  readonly validateInput?: (value: string) => string | undefined;
}

export interface LanguageStatusItemHandle extends DisposableLike {
  name?: string;
  text: string;
  detail?: string;
  command?: { readonly title: string; readonly command: string };
  severity?: number;
  accessibilityInformation?: { readonly label: string };
}

export interface LlmUiHost {
  registerCommand(commandId: string, handler: (...args: unknown[]) => unknown): DisposableLike;
  executeCommand(commandId: string): Promise<unknown>;
  setContext(key: string, value: unknown): Promise<void>;
  createLanguageStatusItem(
    id: string,
    selector: { readonly language: string },
  ): LanguageStatusItemHandle;
  showQuickPick<T>(
    items: readonly QuickPickItem<T>[],
    options?: QuickPickOptions,
  ): Promise<T | readonly T[] | undefined>;
  showInputBox(options: InputBoxOptions): Promise<string | undefined>;
  showInformationMessage(message: string, options?: MessageOptions): Promise<string | undefined>;
  showWarningMessage(message: string, options?: MessageOptions): Promise<string | undefined>;
  showErrorMessage(message: string, options?: MessageOptions): Promise<string | undefined>;
  openSettings(filter: string): Promise<void>;
  onDidChangeWindowState(listener: (focused: boolean) => void): DisposableLike;
  onDidGrantWorkspaceTrust(listener: () => void): DisposableLike;
}

export interface NotifierInput {
  readonly code: GatewayErrorCode;
  readonly kind?: LlmErrorKind;
  readonly subkind?: LlmErrorSubkind;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
}

export interface LlmUiNotifier {
  reportError(dto: unknown, options: { readonly feature: LlmFeature; readonly userInitiated: boolean }): void;
  reportSuccess(feature: LlmFeature): void;
  reset(): void;
}

export interface InlineSnoozeService {
  isSnoozed(): boolean;
  snooze(): void;
  cancel(): void;
  onDidChange(listener: () => void): DisposableLike;
  reset(reason?: string): void;
}

export type EndpointConsentFailureReason =
  | 'cancelled'
  | 'consentStale'
  | 'untrusted'
  | 'configError'
  | 'busy'
  | 'storeUnavailable';

export type EndpointInlineAutoReason =
  | 'endpointConsentRequired'
  | 'cancelled'
  | 'consentStale'
  | 'untrusted'
  | 'subsetInvalid'
  | 'busy'
  | 'storeUnavailable';

export type InlineAutoConsentFailureReason =
  | 'endpointConsentRequired'
  | 'cancelled'
  | 'consentStale'
  | 'untrusted'
  | 'subsetInvalid'
  | 'busy'
  | 'storeUnavailable';

export type LocalDiscoveryFailureReason =
  | 'cancelled'
  | 'consentStale'
  | 'untrusted'
  | 'busy'
  | 'storeUnavailable'
  | 'descriptorUnavailable';

export type EndpointConsentResult =
  | {
      readonly ok: true;
      readonly features: readonly LlmFeature[];
      readonly inlineAuto: 'granted' | 'declined' | 'notRequested' | 'failed';
      readonly inlineAutoReason?: EndpointInlineAutoReason;
    }
  | { readonly ok: false; readonly reason: EndpointConsentFailureReason };

export type InlineAutoConsentResult =
  | { readonly ok: true; readonly granted: true }
  | { readonly ok: false; readonly reason: InlineAutoConsentFailureReason };

export type LocalDiscoveryConsentResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: LocalDiscoveryFailureReason };

export type PromptSetKeyResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | 'cancelled'
        | 'stale'
        | 'keyInvalid'
        | 'keyStoreUnavailable'
        | 'untrusted'
        | 'configError';
    };

export interface PromptSetKeyOptions {
  readonly provider?: string;
  readonly serviceBase?: string;
}

export interface ConsentFlows {
  runPolicyIntroFlow(): Promise<boolean>;
  runEndpointConsentFlow(
    initialFeatures?: readonly LlmFeature[],
    options?: { readonly askInlineAuto?: boolean },
  ): Promise<EndpointConsentResult>;
  runInlineAutoConsentFlow(): Promise<InlineAutoConsentResult>;
  runLocalDiscoveryConsentFlow(): Promise<LocalDiscoveryConsentResult>;
  promptSetKey(options?: PromptSetKeyOptions): Promise<PromptSetKeyResult>;
  runManageApiKeyFlow(): Promise<void>;
  dispose(): void;
}

export type BoundLlmGateway = Pick<
  LlmGateway,
  | 'recheckState'
  | 'getStatus'
  | 'readSettings'
  | 'describeEndpoint'
  | 'validateModel'
  | 'getConsentDescriptor'
  | 'updateSettings'
  | 'sendModels'
  | 'testConnection'
  | 'probeLocal'
>;

export interface LlmUiContextBase {
  readonly host: LlmUiHost;
  readonly gateway: BoundLlmGateway;
  readonly consentFlows: ConsentFlows;
  readonly notifier: LlmUiNotifier;
  readonly snooze: InlineSnoozeService;
  readonly showStaticMessage: (
    kind: StaticMessageKind,
    code: StaticMessageCode,
    actions?: readonly StaticAction[],
  ) => void;
  readonly sanitizeUiText: (text: string, maxCodePoints?: number) => string;
  readonly consentValue: (value: string, maxLength?: number) => string | null;
  readonly refresh: () => Status;
}

export type LlmWizardContext = LlmUiContextBase;
export type LlmChooseModelContext = LlmUiContextBase;

export interface LlmUiHooks {
  readonly configureLlm?: (ctx: LlmWizardContext) => Promise<void>;
  readonly chooseModel?: (ctx: LlmChooseModelContext) => Promise<void>;
}

export interface CreateLlmUiControllerOptions {
  readonly gateway: LlmGateway;
  readonly host: LlmUiHost;
  readonly hooks?: LlmUiHooks;
}

export interface LlmUiRuntime extends LlmUiContextBase {
  readonly dispose: () => void;
}

export interface StatusModel {
  readonly visible: boolean;
  readonly state: 'off' | 'error' | 'unconfigured' | 'warning' | 'ready';
  readonly text: string;
  readonly detail: string;
  readonly shortReason: string;
  readonly accessibilityLabel: string;
  readonly autoActive: boolean;
}

export function isOkResult<T extends { readonly ok: boolean }>(value: T): value is Extract<T, { ok: true }> {
  return value.ok;
}

export type { ConsentRequest, ConsentSummary, HostLocation, TestConnectionMode };
