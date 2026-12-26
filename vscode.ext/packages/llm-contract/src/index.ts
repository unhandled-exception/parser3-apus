/** Версия LSP-контракта LLM-слоя. */
export const LLM_CONTRACT_VERSION = 3;

/** Код LSP-ошибки при несовместимой версии контракта в params запроса. */
export const LLM_UNSUPPORTED_CONTRACT_VERSION_CODE = -32010;

/** Тип провайдера задаёт протокол обмена (формат запросов и ответов); вендор задаётся пресетом. */
export type ProviderId = 'openaiCompatible';

export const PROVIDER_IDS: readonly ProviderId[] = Object.freeze(['openaiCompatible']);

/** Протокол обмена, который использует подключение. */
export type ProviderProtocol = 'openaiChatCompletions';

export const PROVIDER_PROTOCOLS: readonly ProviderProtocol[] = Object.freeze([
  'openaiChatCompletions',
]);

/** Пресет подключения: только дефолты base URL, probe и capabilities. */
export type ProviderPreset =
  | 'deepseek'
  | 'cloudRuEvolution'
  | 'lmStudio'
  | 'llamaCpp'
  | 'ollama';

export const PROVIDER_PRESETS: readonly ProviderPreset[] = Object.freeze([
  'deepseek',
  'cloudRuEvolution',
  'lmStudio',
  'llamaCpp',
  'ollama',
]);

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export const REASONING_EFFORTS: readonly ReasoningEffort[] = Object.freeze([
  'none',
  'low',
  'medium',
  'high',
]);

export interface ConnectionCapabilities {
  chat: boolean;
  fim: boolean;
  models: boolean;
}

/** Профиль подключения из пользовательских настроек. */
export interface ConnectionProfile {
  connectionId: string;
  label: string;
  protocol: ProviderProtocol;
  preset?: ProviderPreset;
  baseUrl: string;
  model: string;
  capabilities?: Partial<ConnectionCapabilities>;
  fimMode?: FimMode;
  reasoningEffort?: ReasoningEffort;
}

export type LlmErrorKind =
  | 'auth'
  | 'payment'
  | 'rateLimit'
  | 'server'
  | 'http4xx'
  | 'network'
  | 'tls'
  | 'timeout'
  | 'aborted'
  | 'invalidResponse'
  | 'incomplete'
  | 'modelNotFound';

export type LlmErrorSubkind =
  | 'unauthorized'
  | 'forbidden'
  | 'paymentRequired'
  | 'tooManyRequests'
  | 'serverError'
  | 'redirect'
  | 'badRequest'
  | 'notFound'
  | 'dns'
  | 'connect'
  | 'certificate'
  | 'tlsDisabled'
  | 'responseTooLarge'
  | 'tooLarge'
  | 'invalidJson'
  | 'invalidContentType'
  | 'encodingUnsupported'
  | 'missingContent'
  | 'empty'
  | 'missingFinishReason'
  | 'unexpectedField'
  | 'proxyUnsupported'
  | 'connectionReset'
  | 'incompleteBody'
  | 'httpStatus'
  | 'length'
  | 'contentFilter'
  | 'insufficientSystemResource'
  | 'aborted'
  | 'modelMissing';

export type RequestBuildErrorCode =
  | 'invalidRequest'
  | 'notEligible'
  | 'keyInvalid'
  | 'unsupportedProvider'
  | 'invalidMode';

export const PROBE_SET_VERSION = 1;

export const PROBE_SET: readonly string[] = Object.freeze([
  'http://127.0.0.1:11434/api/tags',
  'http://127.0.0.1:1234/v1/models',
  'http://127.0.0.1:9931/v1/models',
]);

export const MAX_RESPONSE_BYTES = 1024 * 1024;
export const MAX_DISCOVERY_BODY = 256 * 1024;
export const MAX_MODELS_LOCAL = 50;
export const MAX_MODELS_REMOTE = 200;
export const MAX_MODEL_ID_LENGTH = 128;
export const MAX_ENDPOINT_CONSENTS = 20;
export const MAX_CONNECTION_ID_LENGTH = 64;
export const MAX_CONNECTION_LABEL_LENGTH = 64;
export const MAX_TOKENS_INLINE = 256;
export const MAX_TOKENS_DOCS = 512;
export const MAX_TOKENS_FIX = 1024;
export const MAX_TOKENS_HARD = 2048;
export const MAX_PROMPT_CHARS = 32000;
export const MAX_URL_LENGTH = 2048;
export const PROBE_TIMEOUT_MS = 1000;
export const MAX_ITEM_CHARS = 8000;
export const MAX_ITEMS = 64;
export const MAX_DOCUMENT_CHARS = 1_000_000;
export const MAX_INLINE_DOCUMENT_CHARS = 500_000;

export const INLINE_AUTO_TIMEOUT_MS = 5000;
export const INLINE_MANUAL_TIMEOUT_MS = 20000;
export const DOCS_FIX_TIMEOUT_MS = 60000;
export const CHAT_COLD_START_TIMEOUT_MS = 120000;
export const MODELS_TIMEOUT_MS = 20000;
export const TEST_CONNECTION_TIMEOUT_MS = 20000;

export const INLINE_SOFT_CHAR_BUDGET = 8192;
export const INLINE_MAX_PREFIX_CHARS = 3200;
export const INLINE_MAX_SUFFIX_CHARS = 1600;
export const INLINE_MAX_CONTEXT_CHARS = 1800;
export const INLINE_TEMPLATE_BUDGET_CHARS = 1500;
export const MAX_INLINE_CHARS = 2000;
export const MAX_INLINE_LINES = 12;
export const INLINE_AUTO_DEBOUNCE_MS = 300;
export const INLINE_MAX_REQUESTS_PER_MINUTE = 12;
export const INLINE_CACHE_SIZE = 20;
export const INLINE_RAW_MAX_CHARS = 16000;
export const INLINE_RAW_MAX_LINES = 200;
export const LSP_CONTEXT_TIMEOUT_MS = 5000;
export const LSP_VALIDATE_TIMEOUT_MS = 10000;
export const DOCS_TEMPLATE_BUDGET_CHARS = 1500;

export const DOCS_CONTEXT_DEFAULT_CHARS = 8000;
export const DOCS_CONTEXT_MAX_CHARS = 16000;
export const INLINE_DEFAULT_PREFIX_CHARS = 4000;
export const INLINE_DEFAULT_SUFFIX_CHARS = 2000;
export const INLINE_DEFAULT_CONTEXT_CHARS = 6000;
export const INLINE_MAX_PREFIX_PARAM_CHARS = 8000;
export const INLINE_MAX_SUFFIX_PARAM_CHARS = 4000;
export const INLINE_MAX_CONTEXT_PARAM_CHARS = 12000;
export const DOCS_MAX_CHARS = 16000;
export const DOCS_MAX_LINES = 200;
export const DOCS_METHOD_MAX_LINES = 40;
export const DOCS_METHOD_MAX_CHARS = 4000;
export const DOCS_CLASS_MAX_LINES = 3;
export const DOCS_CLASS_MAX_CHARS = 600;
export const DOCS_SUMMARY_MAX_CHARS = 200;
export const DOCS_MAX_ERRORS = 50;
export const MAX_FIX_OUTPUT_CHARS = 16000;
export const MAX_TARGET_BODY_CHARS = 4000;

export type FimMode =
  | 'deepseek-suffix'
  | 'ollama-qwen-suffix'
  | 'ollama-qwen-raw'
  | 'chat-fallback';

export const FIM_MODES: readonly FimMode[] = Object.freeze([
  'deepseek-suffix',
  'ollama-qwen-suffix',
  'ollama-qwen-raw',
  'chat-fallback',
]);

export type TextPart =
  | { readonly kind: 'static'; readonly text: string }
  | { readonly kind: 'item'; readonly id: string };

export interface ChatMessage {
  readonly role: 'system' | 'user';
  readonly parts: readonly TextPart[];
}

export interface ChatParts {
  readonly messages: readonly ChatMessage[];
}

export interface FimParts {
  readonly prompt: readonly TextPart[];
  readonly suffix: readonly TextPart[];
}

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export type DataCategory =
  | 'current_code'
  | 'semantic_context'
  | 'file_paths'
  | 'diagnostics';
export type DataCategoryWithProbe = DataCategory | 'local_probe';

export const DATA_CATEGORIES: readonly DataCategoryWithProbe[] = Object.freeze([
  'current_code',
  'semantic_context',
  'file_paths',
  'diagnostics',
  'local_probe',
]);

export type ProvenanceSource =
  | 'workspace'
  | 'external'
  | 'untitled'
  | 'catalogBuiltin'
  | 'catalogProject'
  | 'catalogUser';

export const PROVENANCE_SOURCES: readonly ProvenanceSource[] = Object.freeze([
  'workspace',
  'external',
  'untitled',
  'catalogBuiltin',
  'catalogProject',
  'catalogUser',
]);

export type ContextLabel =
  | 'file_path'
  | 'target_signature'
  | 'target_docs'
  | 'target_body'
  | 'class_header'
  | 'option_model'
  | 'callee_signature'
  | 'callee_docs'
  | 'catalog_fact'
  | 'neighbor_docs'
  | 'diagnostic'
  | 'inline_scope'
  | 'inline_prefix'
  | 'inline_suffix'
  | 'inline_callee'
  | 'inline_option'
  | 'inline_catalog';

export const CONTEXT_LABELS: readonly ContextLabel[] = Object.freeze([
  'file_path',
  'target_signature',
  'target_docs',
  'target_body',
  'class_header',
  'option_model',
  'callee_signature',
  'callee_docs',
  'catalog_fact',
  'neighbor_docs',
  'diagnostic',
  'inline_scope',
  'inline_prefix',
  'inline_suffix',
  'inline_callee',
  'inline_option',
  'inline_catalog',
]);

export interface ContextItem {
  id: string;
  label: ContextLabel;
  source: ProvenanceSource;
  uri: string;
  assetHash?: string;
  range?: Range;
  text: string;
  category: DataCategory;
  truncated?: boolean;
}

export type LlmFeature = 'docs' | 'inline_manual' | 'inline_auto' | 'fix';

export const LLM_FEATURES: readonly LlmFeature[] = Object.freeze([
  'docs',
  'inline_manual',
  'inline_auto',
  'fix',
]);

export type InlineMode = 'off' | 'manual' | 'auto';

export const INLINE_MODES: readonly InlineMode[] = Object.freeze([
  'off',
  'manual',
  'auto',
]);

export type InlineReason =
  | 'selection'
  | 'parseError'
  | 'rem'
  | 'directive'
  | 'comment'
  | 'declaration'
  | 'string'
  | 'markup'
  | 'unsupported';

export const INLINE_REASONS: readonly InlineReason[] = Object.freeze([
  'selection',
  'parseError',
  'rem',
  'directive',
  'comment',
  'declaration',
  'string',
  'markup',
  'unsupported',
]);

export type T3Reason =
  | 'invalidParams'
  | 'staleVersion'
  | 'documentNotOpen'
  | 'invalidPosition'
  | 'invalidRange'
  | 'noTarget'
  | 'unsupportedSymbol'
  | 'notEligible'
  | 'targetNotFound'
  | 'sourceNotAllowed'
  | 'cancelled'
  | 'limitExceeded'
  | 'optionModelUnavailable'
  | 'indexNotReady';

export const T3_REASONS: readonly T3Reason[] = Object.freeze([
  'invalidParams',
  'staleVersion',
  'documentNotOpen',
  'invalidPosition',
  'invalidRange',
  'noTarget',
  'unsupportedSymbol',
  'notEligible',
  'targetNotFound',
  'sourceNotAllowed',
  'cancelled',
  'limitExceeded',
  'optionModelUnavailable',
  'indexNotReady',
]);

export interface DocAnchor {
  mode:
    | 'insertAfterSignature'
    | 'insertAfterClassName'
    | 'replaceExistingDocs'
    | 'replacePlaceholder';
  editRange: Range;
  lineEnding: '\n' | '\r\n';
  prefix: string;
  suffix: string;
}

export type DocsTarget =
  | {
      kind: 'method';
      symbolName: string;
      className: string;
      symbolRange: Range;
      anchor: DocAnchor;
    }
  | {
      kind: 'class';
      symbolName: string;
      symbolRange: Range;
      anchor: DocAnchor;
    }
  | {
      kind: 'emptyDocPlaceholder';
      symbolKind: 'method' | 'class';
      symbolName: string;
      className?: string;
      symbolRange: Range;
      anchor: DocAnchor;
    };

export type FixTarget =
  | {
      kind: 'method';
      symbolRange: Range;
      allowedEditRange: Range;
      targetDiagnosticRange: Range;
      editableMode: 'fullMethod' | 'minimalRange';
    }
  | {
      kind: 'class';
      symbolRange: Range;
      allowedEditRange: Range;
      targetDiagnosticRange: Range;
      editableMode: 'classHeader';
    }
  | {
      kind: 'docsBlock';
      symbolRange: Range;
      allowedEditRange: Range;
      targetDiagnosticRange: Range;
      editableMode: 'docsOnly';
      docAnchor: DocAnchor;
    }
  | {
      kind: 'syntaxRange';
      symbolRange?: Range;
      allowedEditRange: Range;
      targetDiagnosticRange: Range;
      editableMode: 'minimalRange';
    };

export type ValidationIssueCode =
  | 'doc.empty'
  | 'doc.not_doc_line'
  | 'doc.forbidden_construct'
  | 'doc.control_char'
  | 'doc.line_limit'
  | 'doc.char_limit'
  | 'doc.empty_summary'
  | 'doc.unknown_param'
  | 'doc.unknown_option'
  | 'doc.duplicate_param'
  | 'doc.duplicate_option'
  | 'doc.class_line'
  | 'edit.out_of_range'
  | 'edit.scope_escape'
  | 'edit.directive_change'
  | 'edit.declaration_change'
  | 'edit.new_parse_error'
  | 'edit.new_diagnostic'
  | 'edit.target_unresolved'
  | 'edit.empty_body'
  | 'edit.code_changed'
  | 'edit.limit'
  | 'edit.invalid_range';

export interface ValidationIssue {
  code: ValidationIssueCode;
  message: string;
  relativeLine?: number;
  identifier?: string;
}

export const EXTRACTION_ISSUE_CODE = 'output.invalid' as const;
export const ExtractionIssueCode = EXTRACTION_ISSUE_CODE;
export type ExtractionIssueCode = typeof ExtractionIssueCode;

export interface ExtractionIssue {
  code: typeof EXTRACTION_ISSUE_CODE;
  relativeLine?: number;
}

export const FIX_RULE_IDS: readonly string[] = Object.freeze([
  'invalid-partial-option',
  'call-vs-construct',
  'method-doc-args',
]);

export const PARSER_SYNTAX_CODES: readonly string[] = Object.freeze([
  'bad-method-decl-start',
  'invalid-call',
  'unterminated-block',
  'unterminated-expression',
  'unterminated-string',
  'unterminated-variable',
  'unterminated-group',
  'unterminated-params',
  'invalid-class-directive',
  'invalid-base-directive',
  'invalid-option',
  'missing-params',
]);

export interface LlmCapabilities {
  contractVersion: typeof LLM_CONTRACT_VERSION;
  fixWithAi: {
    ruleIds: readonly string[];
    parserSyntaxCodes: readonly string[];
  };
}

export interface FeatureContextContract {
  requiredConsentCategories: readonly DataCategory[];
  requiredItems: readonly ContextLabel[];
  conditionalRequiredItems: readonly ContextLabel[];
  allowedCategories: readonly DataCategory[];
  allowedLabels: readonly ContextLabel[];
}

const DOCS_LABELS: readonly ContextLabel[] = [
  'file_path',
  'target_signature',
  'target_docs',
  'target_body',
  'class_header',
  'option_model',
  'callee_signature',
  'callee_docs',
  'catalog_fact',
  'neighbor_docs',
];

const INLINE_LABELS: readonly ContextLabel[] = [
  'file_path',
  'inline_scope',
  'inline_prefix',
  'inline_suffix',
  'inline_callee',
  'inline_option',
  'inline_catalog',
];

const FIX_LABELS: readonly ContextLabel[] = [
  'file_path',
  'diagnostic',
  'target_signature',
  'target_docs',
  'target_body',
  'class_header',
  'option_model',
  'callee_signature',
  'callee_docs',
  'catalog_fact',
  'neighbor_docs',
];

const freezeCategories = (...items: DataCategory[]): readonly DataCategory[] => Object.freeze(items);
const freezeLabels = (...items: ContextLabel[]): readonly ContextLabel[] => Object.freeze(items);

export const FEATURE_CONTEXT_CONTRACT: Readonly<
  Record<LlmFeature, FeatureContextContract>
> = Object.freeze({
  docs: Object.freeze({
    requiredConsentCategories: freezeCategories('current_code', 'semantic_context'),
    requiredItems: freezeLabels(),
    conditionalRequiredItems: freezeLabels(
      'target_signature',
      'target_docs',
      'class_header',
      'option_model',
    ),
    allowedCategories: freezeCategories('current_code', 'semantic_context', 'file_paths'),
    allowedLabels: freezeLabels(...DOCS_LABELS),
  }),
  inline_manual: Object.freeze({
    requiredConsentCategories: freezeCategories('current_code', 'semantic_context'),
    requiredItems: freezeLabels('inline_prefix', 'inline_suffix', 'inline_scope'),
    conditionalRequiredItems: freezeLabels(),
    allowedCategories: freezeCategories('current_code', 'semantic_context', 'file_paths'),
    allowedLabels: freezeLabels(...INLINE_LABELS),
  }),
  inline_auto: Object.freeze({
    requiredConsentCategories: freezeCategories('current_code', 'semantic_context'),
    requiredItems: freezeLabels('inline_prefix', 'inline_suffix', 'inline_scope'),
    conditionalRequiredItems: freezeLabels(),
    allowedCategories: freezeCategories('current_code', 'semantic_context', 'file_paths'),
    allowedLabels: freezeLabels(...INLINE_LABELS),
  }),
  fix: Object.freeze({
    requiredConsentCategories: freezeCategories('current_code', 'semantic_context', 'diagnostics'),
    requiredItems: freezeLabels('diagnostic'),
    conditionalRequiredItems: freezeLabels('target_signature', 'target_docs', 'target_body', 'class_header', 'option_model', 'callee_signature', 'callee_docs', 'catalog_fact'),
    allowedCategories: freezeCategories('current_code', 'semantic_context', 'diagnostics', 'file_paths'),
    allowedLabels: freezeLabels(...FIX_LABELS),
  }),
});

export interface OkEnvelope<T> {
  contractVersion: typeof LLM_CONTRACT_VERSION;
  ok: true;
  uri: string;
  version: number;
  result: T;
}

export interface ErrorEnvelope {
  contractVersion: typeof LLM_CONTRACT_VERSION;
  ok: false;
  reason: T3Reason;
  uri?: string;
  version?: number;
  errors?: ValidationIssue[];
}

export type LlmEnvelope<T> = OkEnvelope<T> | ErrorEnvelope;

export interface DocsContextParams {
  contractVersion: number;
  uri: string;
  version: number;
  position: Position;
  maxChars?: number;
}

export interface DocsContextResult {
  target: DocsTarget;
  items: ContextItem[];
  totalChars: number;
}

export interface DocsTriggerParams {
  contractVersion: number;
  uri: string;
  version: number;
  position: Position;
}

export type DocsTriggerResult =
  | {
      available: true;
      action: 'generate' | 'regenerate';
      targetKind: 'method' | 'class' | 'emptyDocPlaceholder';
      triggerRanges: Range[];
    }
  | { available: false; reason: 'noTarget' | 'unsupportedSymbol' };

export interface InlineContextParams {
  contractVersion: number;
  uri: string;
  version: number;
  position: Position;
  selection?: Range;
  maxPrefixChars?: number;
  maxSuffixChars?: number;
  maxContextChars?: number;
}

export type InlineContextResult =
  | { eligible: false; reason: InlineReason }
  | {
      eligible: true;
      template: boolean;
      prefix: ContextItem;
      suffix: ContextItem;
      items: ContextItem[];
      totalChars: number;
    };

export interface FixDiagnosticRef {
  source: 'parser3-apus';
  code: string;
  range: Range;
}

export interface FixContextParams {
  contractVersion: number;
  uri: string;
  version: number;
  diagnostic: FixDiagnosticRef;
  maxChars?: number;
}

export interface FixContextResult {
  target: FixTarget;
  items: ContextItem[];
  totalChars: number;
}

export interface ValidateDocsParams {
  contractVersion: number;
  uri: string;
  version: number;
  target: DocsTarget;
  candidate: string;
}

export interface ValidateDocsResult {
  valid: boolean;
  errors: ValidationIssue[];
  errorsTruncated: boolean;
}

export interface TextEdit {
  range: Range;
  newText: string;
}

export interface ValidateDocsEditParams {
  contractVersion: number;
  uri: string;
  version: number;
  target: DocsTarget;
  edit: TextEdit;
}

export interface ValidateDocsEditResult {
  valid: boolean;
  errors: ValidationIssue[];
  errorsTruncated: boolean;
  summary: {
    parseErrors: number;
    introducedDiagnostics: number;
  };
}

export interface ValidateCandidateEditParams {
  contractVersion: number;
  uri: string;
  version: number;
  diagnostic: FixDiagnosticRef;
  edit: TextEdit;
}

export interface ValidateCandidateEditResult {
  valid: boolean;
  errors: ValidationIssue[];
  errorsTruncated: boolean;
  summary: {
    parseErrors: number;
    introducedDiagnostics: number;
    targetResolved: boolean;
  };
}

export const LLM_METHODS = Object.freeze({
  docsContext: 'parser3-apus/llm/docsContext',
  docsTrigger: 'parser3-apus/llm/docsTrigger',
  inlineContext: 'parser3-apus/llm/inlineContext',
  fixContext: 'parser3-apus/llm/fixContext',
  validateDocs: 'parser3-apus/llm/validateDocs',
  validateDocsEdit: 'parser3-apus/llm/validateDocsEdit',
  validateCandidateEdit: 'parser3-apus/llm/validateCandidateEdit',
});

export function llmCapabilities(): LlmCapabilities {
  return {
    contractVersion: LLM_CONTRACT_VERSION,
    fixWithAi: {
      ruleIds: FIX_RULE_IDS,
      parserSyntaxCodes: PARSER_SYNTAX_CODES,
    },
  };
}

function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

export function isT3Reason(value: unknown): value is T3Reason {
  return isOneOf(value, T3_REASONS);
}

export function isProviderId(value: unknown): value is ProviderId {
  return isOneOf(value, PROVIDER_IDS);
}

export function isProviderProtocol(value: unknown): value is ProviderProtocol {
  return isOneOf(value, PROVIDER_PROTOCOLS);
}

export function isProviderPreset(value: unknown): value is ProviderPreset {
  return isOneOf(value, PROVIDER_PRESETS);
}

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return isOneOf(value, REASONING_EFFORTS);
}

const CONNECTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const CONTROL_CHARS_PATTERN = /[\u0000-\u001f\u007f]/;

export function isConnectionId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_CONNECTION_ID_LENGTH &&
    CONNECTION_ID_PATTERN.test(value)
  );
}

const CONNECTION_PROFILE_KEYS = new Set([
  'connectionId',
  'label',
  'protocol',
  'preset',
  'baseUrl',
  'model',
  'capabilities',
  'fimMode',
  'reasoningEffort',
]);

const CONNECTION_CAPABILITY_KEYS = new Set(['chat', 'fim', 'models']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isCleanString(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maxLength &&
    !CONTROL_CHARS_PATTERN.test(value)
  );
}

function isConnectionCapabilities(
  value: unknown,
): value is Partial<ConnectionCapabilities> {
  if (!isPlainRecord(value)) return false;
  for (const [key, capability] of Object.entries(value)) {
    if (!CONNECTION_CAPABILITY_KEYS.has(key) || typeof capability !== 'boolean') {
      return false;
    }
  }
  return true;
}

export function isConnectionProfile(value: unknown): value is ConnectionProfile {
  if (!isPlainRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (!CONNECTION_PROFILE_KEYS.has(key)) return false;
  }
  if (
    !isConnectionId(value.connectionId) ||
    !isCleanString(value.label, MAX_CONNECTION_LABEL_LENGTH) ||
    value.label.length === 0 ||
    !isProviderProtocol(value.protocol) ||
    (value.preset !== undefined && !isProviderPreset(value.preset)) ||
    !isCleanString(value.baseUrl, MAX_URL_LENGTH) ||
    (value.baseUrl === '' && value.preset === undefined) ||
    !isCleanString(value.model, MAX_MODEL_ID_LENGTH) ||
    (value.capabilities !== undefined && !isConnectionCapabilities(value.capabilities)) ||
    (value.fimMode !== undefined && !isOneOf(value.fimMode, FIM_MODES)) ||
    (value.reasoningEffort !== undefined && !isReasoningEffort(value.reasoningEffort))
  ) {
    return false;
  }
  return true;
}

export const LLM_POLICY_VERSION = 1;
export const MAX_RETRY_AFTER_SECONDS = 60;
export const MAX_EXCLUDE_ENTRIES = 200;
export const MAX_EXCLUDE_PATTERN_LENGTH = 512;
export const MAX_KNOWN_KEYS = 50;
export const MAX_KEY_LENGTH = 4096;

export type ConfigErrorCode =
  | 'providerInvalid'
  | 'baseUrlInvalid'
  | 'excludeInvalid'
  | 'modelInvalid'
  | 'connectionInvalid'
  | 'activeConnectionInvalid';

export type GatewayErrorCode =
  | 'untrusted'
  | 'disabled'
  | 'configError'
  | 'modelRequired'
  | 'consentRequired'
  | 'consentStale'
  | 'invalidConsentSelection'
  | 'operationNotAllowed'
  | 'categoryNotAllowed'
  | 'requiredItemMissing'
  | 'keyRequired'
  | 'keyInvalid'
  | 'keyStoreUnavailable'
  | 'consentStoreUnavailable'
  | 'keyIdInvalid'
  | 'secretDetected'
  | 'sourceNotAllowed'
  | 'filterFailed'
  | 'limitExceeded'
  | 'notEligible'
  | 'cancelled'
  | 'epochChanged'
  | 'operationInvalid'
  | 'authRequired'
  | 'paymentRequired'
  | 'rateLimited'
  | 'modelNotFound'
  | 'endpointError';

export interface ErrorResult {
  readonly ok: false;
  readonly code: GatewayErrorCode;
  readonly kind?: LlmErrorKind;
  readonly subkind?: LlmErrorSubkind;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
}

export interface Usage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
}

export type OperationToken = string & { readonly __operationToken: unique symbol };

export interface Settings {
  readonly enabled: boolean;
  readonly connections: readonly ConnectionProfile[];
  readonly activeConnection: string;
  readonly provider?: ProviderId;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly language: 'ru' | 'en';
  readonly exclude: readonly string[];
  readonly inlineMode: InlineMode;
}

export interface SettingsPatch {
  readonly enabled?: boolean;
  readonly connections?: readonly ConnectionProfile[];
  readonly activeConnection?: string;
  readonly provider?: ProviderId;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly language?: 'ru' | 'en';
  readonly exclude?: readonly string[];
  readonly inlineMode?: InlineMode;
}

export type HostLocation =
  | { readonly kind: 'local' }
  | { readonly kind: 'remote'; readonly remoteName: string; readonly hostIdShort: string };

export interface ConsentStatus {
  readonly endpoint: boolean;
  readonly inlineAuto: boolean;
  readonly localDiscovery: boolean;
}

export interface Status {
  readonly hostKey: string;
  readonly hostLocation: HostLocation;
  readonly enabled: boolean;
  readonly trusted: boolean;
  readonly provider: ProviderId;
  readonly model: string;
  readonly connectionId?: string;
  readonly connectionLabel?: string;
  readonly serviceBase?: string;
  readonly inlineMode: InlineMode;
  readonly effectiveInlineMode: InlineMode;
  readonly modelEmpty: boolean;
  readonly keyRequired: boolean;
  readonly keyPresent: boolean;
  readonly configured: boolean;
  readonly configError?: { readonly code: ConfigErrorCode };
  readonly storageErrors?: {
    readonly keyStoreUnavailable?: boolean;
    readonly consentStoreUnavailable?: boolean;
  };
  readonly consent: ConsentStatus;
  readonly authBlocked: boolean;
  readonly cooldownRemainingMs: number;
  readonly epoch: number;
  readonly revision: number;
}

export type ConsentKind = 'endpoint' | 'inlineAuto' | 'localDiscovery';
export type ConsentOperationName = 'chat' | 'fim' | 'models' | 'testConnection';

export interface EndpointOperationDescriptor {
  readonly operation: ConsentOperationName;
  readonly method: 'GET' | 'POST';
  readonly pathname: string;
  readonly url: string;
}

export interface EndpointFeatureDescriptor {
  readonly feature: LlmFeature;
  readonly requiredCategories: readonly DataCategory[];
  readonly operations: readonly ConsentOperationName[];
}

export interface EndpointDescriptor {
  readonly provider: ProviderId;
  readonly serviceBase: string;
  readonly origin: string;
  readonly basePath: string;
  readonly isLoopback: boolean;
  readonly operations: readonly EndpointOperationDescriptor[];
  readonly features: readonly EndpointFeatureDescriptor[];
  readonly policyVersion: number;
}

export interface EndpointConsentDescriptor extends EndpointDescriptor {
  readonly kind: 'endpoint';
  readonly hostKey: string;
  readonly hostLocation: HostLocation;
  readonly workspaceId: string;
  readonly connectionId: string;
  readonly protocol: ProviderProtocol;
  readonly allowedOperations: readonly EndpointOperationDescriptor[];
  readonly allowedFeatures: readonly LlmFeature[];
  readonly allowedCategories: readonly DataCategory[];
}

export interface InlineAutoConsentDescriptor {
  readonly kind: 'inlineAuto';
  readonly hostKey: string;
  readonly hostLocation: HostLocation;
  readonly workspaceId: string;
  readonly connectionId: string;
  readonly protocol: ProviderProtocol;
  readonly provider: ProviderId;
  readonly serviceBase: string;
  readonly allowedOperations: readonly EndpointOperationDescriptor[];
  readonly allowedCategories: readonly DataCategory[];
  readonly policyVersion: number;
}

export interface LocalDiscoveryProbeDescriptor {
  readonly runtime: 'ollama' | 'lmStudio' | 'llamaCpp';
  readonly url: string;
}

export interface LocalDiscoveryDescriptor {
  readonly kind: 'localDiscovery';
  readonly hostKey: string;
  readonly hostLocation: HostLocation;
  readonly probeSetVersion: number;
  readonly policyVersion: number;
  readonly probes: readonly LocalDiscoveryProbeDescriptor[];
}

export type ConsentDescriptor =
  | EndpointConsentDescriptor
  | InlineAutoConsentDescriptor
  | LocalDiscoveryDescriptor;

export interface ConsentRequest {
  readonly requestId: string;
  readonly descriptor: ConsentDescriptor;
}

export type TestConnectionMode = 'get-models' | 'post-chat';

export type ConsentSelection =
  | {
      readonly features: readonly LlmFeature[];
      readonly operations: readonly ConsentOperationName[];
      readonly categories: readonly DataCategory[];
      readonly testConnectionMode?: TestConnectionMode;
    }
  | Record<string, never>;

export interface EndpointConsentSummary {
  readonly provider: ProviderId;
  readonly serviceBase: string;
  readonly allowedOperations: readonly EndpointOperationDescriptor[];
  readonly allowedFeatures: readonly LlmFeature[];
  readonly allowedCategories: readonly DataCategory[];
  readonly createdAt: string;
}

export interface InlineAutoConsentSummary {
  readonly allowedOperations: readonly EndpointOperationDescriptor[];
  readonly allowedCategories: readonly DataCategory[];
  readonly createdAt: string;
}

export interface LocalDiscoveryConsentSummary {
  readonly probeSetVersion: number;
  readonly createdAt: string;
}

export interface ConsentSummary {
  readonly endpoint?: EndpointConsentSummary;
  readonly inlineAuto?: InlineAutoConsentSummary;
  readonly localDiscovery?: LocalDiscoveryConsentSummary;
}

export interface PreparedItemMetadata {
  readonly id: string;
  readonly label: ContextLabel;
  readonly category: DataCategory;
  readonly truncated?: boolean;
}

export type PreparedContext = { readonly __preparedContext: unique symbol };

export interface SendResultOk {
  readonly ok: true;
  readonly text: string;
  readonly usage?: Usage;
  readonly operationToken?: OperationToken;
}
export type SendResult = SendResultOk | ErrorResult;

export type SendModelsResult =
  | { readonly ok: true; readonly models: readonly { readonly id: string }[]; readonly truncated: boolean }
  | ErrorResult;

export interface LocalProbeItemResult {
  readonly runtime: 'ollama' | 'lmStudio' | 'llamaCpp';
  readonly status: 'ok' | 'unreachable' | 'invalidResponse' | 'timeout' | 'network' | 'tooLarge';
  readonly models: readonly { readonly id: string }[];
  readonly truncated: boolean;
}

export type ProbeLocalResult =
  | { readonly ok: true; readonly results: readonly LocalProbeItemResult[] }
  | ErrorResult;

export type TestConnectionResult =
  | { readonly ok: true; readonly mode: TestConnectionMode }
  | ErrorResult;

export interface KnownKeyInfo {
  readonly keyId: string;
  readonly hostKey: string;
  readonly provider: ProviderId;
  readonly origin: string;
  readonly keyIdSuffix: string;
  readonly isCurrent: boolean;
}

export type ManageKeys = {
  listKnownKeys(): { ok: true; keys: KnownKeyInfo[] } | { ok: false; code: 'keyStoreUnavailable' };
  setKey(key: string): Promise<
    | { ok: true }
    | { ok: false; code: 'keyInvalid' | 'keyStoreUnavailable' | 'configError' | 'untrusted' }
  >;
  removeKey(keyId: string): Promise<
    { ok: true } | { ok: false; code: 'keyIdInvalid' | 'keyStoreUnavailable' }
  >;
  validateKey(key: string): { ok: true } | { ok: false; code: 'keyInvalid' };
};

export type PostprocessReason =
  | 'raw_limit'
  | 'fence'
  | 'empty'
  | 'repeat'
  | 'limit'
  | 'multiline'
  | 'unbalanced';

export type ReportEventCode =
  | GatewayErrorCode
  | ValidationIssueCode
  | ExtractionIssueCode
  | InlineReason
  | T3Reason
  | 'lspTimeout'
  | 'contractError'
  | 'llmUnavailable'
  | 'documentChanged'
  | 'settingsChanged'
  | 'previewApplyFailed'
  | 'cancelled'
  | 'tooFrequent'
  | PostprocessReason
  | 'none';

export type ReportEventName =
  | 'llm_request'
  | 'llm_retry'
  | 'validation_failed'
  | 'edit_preview'
  | 'edit_applied'
  | 'edit_discarded'
  | 'inline_skip'
  | 'inline_error';

export interface ReportEvent {
  readonly event: ReportEventName;
  readonly feature: LlmFeature;
  readonly status?: 'ok' | 'error' | 'skipped';
  readonly code?: ReportEventCode;
  readonly durationMs?: number;
  readonly tokenCounts?: {
    readonly input?: number;
    readonly output?: number;
    readonly total?: number;
  };
}

export * from './path-policy.js';
