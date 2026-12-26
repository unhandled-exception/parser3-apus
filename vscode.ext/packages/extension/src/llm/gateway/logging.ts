import type {
  ValidationIssueCode,
  ReportEvent,
  ReportEventCode,
  ReportEventName,
  LlmFeature,
} from '@parser3-apus/llm-contract';
import type { GatewayHost, OutputChannelAdapter } from './types';

const REPORT_EVENTS = new Set<ReportEventName>([
  'llm_request',
  'llm_retry',
  'validation_failed',
  'edit_preview',
  'edit_applied',
  'edit_discarded',
  'inline_skip',
  'inline_error',
]);

const FEATURES = new Set<LlmFeature>(['docs', 'inline_manual', 'inline_auto', 'fix']);

const GATEWAY_CODES: readonly string[] = [
  'untrusted',
  'disabled',
  'configError',
  'modelRequired',
  'consentRequired',
  'consentStale',
  'invalidConsentSelection',
  'operationNotAllowed',
  'categoryNotAllowed',
  'requiredItemMissing',
  'keyRequired',
  'keyInvalid',
  'keyStoreUnavailable',
  'consentStoreUnavailable',
  'keyIdInvalid',
  'secretDetected',
  'sourceNotAllowed',
  'filterFailed',
  'limitExceeded',
  'notEligible',
  'cancelled',
  'epochChanged',
  'operationInvalid',
  'authRequired',
  'paymentRequired',
  'rateLimited',
  'modelNotFound',
  'endpointError',
  'lspTimeout',
  'contractError',
  'llmUnavailable',
  'documentChanged',
  'settingsChanged',
  'previewApplyFailed',
  'tooFrequent',
  'none',
  'raw_limit',
  'fence',
  'empty',
  'repeat',
  'limit',
  'multiline',
  'unbalanced',
];

const KNOWN_CODE_SET = new Set<string>(GATEWAY_CODES);

const VALIDATION_CODES: readonly ValidationIssueCode[] = [
  'doc.empty',
  'doc.not_doc_line',
  'doc.forbidden_construct',
  'doc.control_char',
  'doc.line_limit',
  'doc.char_limit',
  'doc.empty_summary',
  'doc.unknown_param',
  'doc.unknown_option',
  'doc.duplicate_param',
  'doc.duplicate_option',
  'doc.class_line',
  'edit.out_of_range',
  'edit.scope_escape',
  'edit.directive_change',
  'edit.declaration_change',
  'edit.new_parse_error',
  'edit.new_diagnostic',
  'edit.target_unresolved',
  'edit.empty_body',
  'edit.code_changed',
  'edit.limit',
  'edit.invalid_range',
];
for (const code of VALIDATION_CODES) KNOWN_CODE_SET.add(code);
for (const code of [
  'output.invalid',
  'selection',
  'parseError',
  'rem',
  'directive',
  'comment',
  'declaration',
  'string',
  'markup',
  'unsupported',
  'invalidParams',
  'staleVersion',
  'documentNotOpen',
  'invalidPosition',
  'invalidRange',
  'noTarget',
  'unsupportedSymbol',
  'targetNotFound',
  'optionModelUnavailable',
  'indexNotReady',
]) {
  KNOWN_CODE_SET.add(code);
}

export function originOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.origin;
  } catch {
    return '';
  }
}

export function isReportEventCode(value: unknown): value is ReportEventCode {
  return typeof value === 'string' && KNOWN_CODE_SET.has(value);
}

function boundedInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return undefined;
  }
  return value;
}

export function sanitizeReportEvent(raw: unknown): ReportEvent | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (typeof record.event !== 'string' || !REPORT_EVENTS.has(record.event as ReportEventName)) {
    return undefined;
  }
  if (typeof record.feature !== 'string' || !FEATURES.has(record.feature as LlmFeature)) {
    return undefined;
  }
  const event: {
    event: ReportEventName;
    feature: LlmFeature;
    status?: 'ok' | 'error' | 'skipped';
    code?: ReportEventCode;
    durationMs?: number;
    tokenCounts?: { input?: number; output?: number; total?: number };
  } = {
    event: record.event as ReportEventName,
    feature: record.feature as LlmFeature,
  };
  if (record.status === 'ok' || record.status === 'error' || record.status === 'skipped') {
    event.status = record.status;
  }
  if (isReportEventCode(record.code)) event.code = record.code;
  const duration = boundedInt(record.durationMs, 0, 600000);
  if (duration !== undefined) event.durationMs = duration;
  if (record.tokenCounts && typeof record.tokenCounts === 'object' && !Array.isArray(record.tokenCounts)) {
    const counts = record.tokenCounts as Record<string, unknown>;
    const input = boundedInt(counts.input, 0, 100_000_000);
    const output = boundedInt(counts.output, 0, 100_000_000);
    const total = boundedInt(counts.total, 0, 100_000_000);
    const tokenCounts: { input?: number; output?: number; total?: number } = {};
    if (input !== undefined) tokenCounts.input = input;
    if (output !== undefined) tokenCounts.output = output;
    if (total !== undefined) tokenCounts.total = total;
    if (Object.keys(tokenCounts).length > 0) event.tokenCounts = tokenCounts;
  }
  return Object.freeze(event);
}

export interface LogMetadata {
  readonly hostKey: string;
  readonly event?: ReportEventName;
  readonly provider: 'openaiCompatible';
  readonly origin?: string;
  readonly operation?: string;
  readonly feature?: LlmFeature;
  readonly code?: string;
  readonly errorKind?: string;
  readonly status?: string;
  readonly durationMs?: number;
  readonly tokenCounts?: { input?: number; output?: number; total?: number };
}

export class LlmLogger {
  private channel: OutputChannelAdapter | undefined;

  constructor(private readonly host: GatewayHost) {}

  show(): void {
    this.ensureChannel().show?.();
  }

  log(metadata: LogMetadata): void {
    const payload: Record<string, unknown> = {
      ...(metadata.event ? { event: metadata.event } : {}),
      host: metadata.hostKey.startsWith('remote:') ? 'remote' : 'local',
      provider: metadata.provider,
      ...(metadata.origin ? { origin: metadata.origin } : {}),
      ...(metadata.operation ? { operation: metadata.operation } : {}),
      ...(metadata.feature ? { feature: metadata.feature } : {}),
      ...(metadata.code ? { code: metadata.code } : {}),
      ...(metadata.errorKind ? { errorKind: metadata.errorKind } : {}),
      ...(metadata.status ? { status: metadata.status } : {}),
      ...(metadata.durationMs !== undefined ? { durationMs: metadata.durationMs } : {}),
      ...(metadata.tokenCounts ? { tokenCounts: metadata.tokenCounts } : {}),
    };
    this.ensureChannel().appendLine(JSON.stringify(payload));
  }

  private ensureChannel(): OutputChannelAdapter {
    if (!this.channel) this.channel = this.host.createOutputChannel('Parser3 APUS: LLM');
    return this.channel;
  }
}
