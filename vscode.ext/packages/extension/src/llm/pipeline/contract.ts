import {
  CONTEXT_LABELS,
  DOCS_MAX_ERRORS,
  EXTRACTION_ISSUE_CODE,
  FIX_RULE_IDS,
  LLM_CONTRACT_VERSION,
  LLM_METHODS,
  LLM_UNSUPPORTED_CONTRACT_VERSION_CODE,
  MAX_DOCUMENT_CHARS,
  MAX_FIX_OUTPUT_CHARS,
  MAX_ITEM_CHARS,
  MAX_ITEMS,
  MAX_PROMPT_CHARS,
  MAX_URL_LENGTH,
  PARSER_SYNTAX_CODES,
  PROVENANCE_SOURCES,
  isT3Reason,
} from '@parser3-apus/llm-contract';
import type {
  ContextItem,
  DocAnchor,
  DocsTarget,
  ExtractionIssue,
  FixDiagnosticRef,
  FixTarget,
  Position,
  Range,
  T3Reason,
  TextEdit,
  ValidateCandidateEditResult,
  ValidateDocsEditResult,
  ValidateDocsResult,
  ValidationIssue,
  ValidationIssueCode,
} from '@parser3-apus/llm-contract';
import { createCancellationTokenSource } from './cancellation';
import type { DisposableLike } from '../ui/types';
import type { PipelineCancellationToken, PipelineHost, ValidatedContext } from './types';

const CONTROL = /[\u0000-\u001f\u007f]/;
const IDENTIFIER = /^[A-Za-z0-9_$.@-]{1,64}$/;
const ASSET_HASH = /^[0-9a-f]{64}$/i;
const MAX_ISSUE_MESSAGE = 1000;
const MAX_SUMMARY_COUNT = 1_000_000;
const MAX_RELATIVE_LINE = 1_000_000;
const MAX_ERRORS = DOCS_MAX_ERRORS;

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
const VALIDATION_CODE_SET = new Set<string>(VALIDATION_CODES);
const ITEM_CATEGORIES = new Set<string>([
  'current_code',
  'semantic_context',
  'file_paths',
  'diagnostics',
]);
const URI_SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const ALLOWED_URI_SCHEMES = new Set(['file', 'untitled', 'parser3-apus-catalog']);
const DOC_KINDS = new Set(['method', 'class', 'emptyDocPlaceholder']);
const FIX_KINDS = new Set(['method', 'class', 'docsBlock', 'syntaxRange']);
const DOC_ANCHOR_MODES = new Set([
  'insertAfterSignature',
  'insertAfterClassName',
  'replaceExistingDocs',
  'replacePlaceholder',
]);
const DOC_EDITABLE_MODES = new Map<string, readonly string[]>([
  ['method', ['fullMethod', 'minimalRange']],
  ['class', ['classHeader']],
  ['docsBlock', ['docsOnly']],
  ['syntaxRange', ['minimalRange']],
]);
const OPERATIONAL_TRIGGER_REASONS = new Set([
  'invalidPosition',
  'staleVersion',
  'documentNotOpen',
  'sourceNotAllowed',
  'invalidParams',
  'limitExceeded',
  'cancelled',
]);
const UNAVAILABLE_TRIGGER_REASONS = new Set(['noTarget', 'unsupportedSymbol']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return false;
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) return false;
  }
  return true;
}

function isBoundedInt(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isBoundedString(value: unknown, min: number, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length >= min &&
    value.length <= max &&
    !CONTROL.test(value)
  );
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isClosedString(value: unknown, set: ReadonlySet<string>): value is string {
  return typeof value === 'string' && set.has(value);
}

interface LineSpan {
  readonly start: number;
  readonly contentEnd: number;
  readonly end: number;
}

export function lineSpans(text: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let start = 0;
  while (true) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline + 1;
    const rawEnd = newline < 0 ? text.length : newline;
    const contentEnd = rawEnd > start && text[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;
    spans.push({ start, contentEnd, end });
    if (newline < 0) break;
    start = newline + 1;
  }
  return spans;
}

export function positionOffset(text: string, position: Position): number | undefined {
  const spans = lineSpans(text);
  if (position.line < 0 || position.line >= spans.length) return undefined;
  const line = spans[position.line]!;
  if (position.character < 0 || position.character > line.contentEnd - line.start) {
    return undefined;
  }
  return line.start + position.character;
}

function parsePositionShape(raw: unknown): Position | undefined {
  if (!isPlainRecord(raw) || !hasExactKeys(raw, ['line', 'character'])) return undefined;
  if (!isBoundedInt(raw.line, 0, Number.MAX_SAFE_INTEGER)) return undefined;
  if (!isBoundedInt(raw.character, 0, Number.MAX_SAFE_INTEGER)) return undefined;
  return { line: raw.line, character: raw.character };
}

function validRange(
  value: unknown,
  text: string,
  allowZero = true,
): { readonly range: Range; readonly start: number; readonly end: number } | undefined {
  if (!isPlainRecord(value) || !hasExactKeys(value, ['start', 'end'])) return undefined;
  const start = parsePositionShape(value.start);
  const end = parsePositionShape(value.end);
  if (!start || !end) return undefined;
  const startOffset = positionOffset(text, start);
  const endOffset = positionOffset(text, end);
  if (startOffset === undefined || endOffset === undefined) return undefined;
  if (startOffset > endOffset) return undefined;
  if (!allowZero && startOffset === endOffset) return undefined;
  return { range: { start, end }, start: startOffset, end: endOffset };
}

function validPosition(value: unknown, text: string): Position | undefined {
  const position = parsePositionShape(value);
  return position === undefined || positionOffset(text, position) === undefined
    ? undefined
    : position;
}

function validDocAnchor(value: unknown, text: string): DocAnchor | undefined {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(value, ['mode', 'editRange', 'lineEnding', 'prefix', 'suffix'])
  ) {
    return undefined;
  }
  if (!isClosedString(value.mode, DOC_ANCHOR_MODES)) return undefined;
  const mode = value.mode as DocAnchor['mode'];
  if (value.lineEnding !== '\n' && value.lineEnding !== '\r\n') return undefined;
  const lineEnding = value.lineEnding;
  const anchorText = (raw: unknown): raw is string =>
    typeof raw === 'string' &&
    raw.length <= MAX_FIX_OUTPUT_CHARS &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw);
  if (!anchorText(value.prefix)) return undefined;
  if (!anchorText(value.suffix)) return undefined;
  const prefix = value.prefix;
  const suffix = value.suffix;
  if (mode === 'replaceExistingDocs' || mode === 'replacePlaceholder') {
    if (prefix !== '' || (suffix !== '' && suffix !== lineEnding)) return undefined;
  } else if (mode === 'insertAfterSignature') {
    if (!((prefix === '' && suffix === lineEnding) || (prefix === lineEnding && suffix === ''))) {
      return undefined;
    }
  } else if (mode === 'insertAfterClassName') {
    if (prefix !== lineEnding || suffix !== lineEnding + lineEnding) return undefined;
  }
  const range = validRange(value.editRange, text, true);
  if (!range) return undefined;
  if (mode === 'insertAfterSignature') {
    if (range.start !== range.end) return undefined;
    const spans = lineSpans(text);
    const atLineBoundary =
      range.start === text.length || spans.some((span) => span.start === range.start);
    if (!atLineBoundary) return undefined;
    if (prefix === lineEnding && range.start !== text.length) return undefined;
  }
  if (
    mode === 'replaceExistingDocs' ||
    mode === 'replacePlaceholder'
  ) {
    // Замена существующего блока не может быть пустой.
    if (range.start === range.end) return undefined;
    if (suffix === lineEnding && !text.slice(0, range.end).endsWith(lineEnding)) return undefined;
  }
  return {
    mode,
    editRange: range.range,
    lineEnding,
    prefix,
    suffix,
  };
}

function validDocsTarget(value: unknown, text: string): DocsTarget | undefined {
  if (!isPlainRecord(value) || !isClosedString(value.kind, DOC_KINDS)) return undefined;
  const kind = value.kind;
  if (kind === 'method') {
    if (
      !hasExactKeys(value, [
        'kind',
        'symbolName',
        'className',
        'symbolRange',
        'anchor',
      ])
    ) {
      return undefined;
    }
    if (
      !isBoundedString(value.symbolName, 1, 256) ||
      CONTROL.test(value.symbolName) ||
      !isBoundedString(value.className, 1, 256) ||
      CONTROL.test(value.className)
    ) {
      return undefined;
    }
    const symbolRange = validRange(value.symbolRange, text, true);
    const anchor = validDocAnchor(value.anchor, text);
    if (!symbolRange || !anchor) return undefined;
    return {
      kind: 'method',
      symbolName: value.symbolName,
      className: value.className,
      symbolRange: symbolRange.range,
      anchor,
    };
  }
  if (kind === 'class') {
    if (!hasExactKeys(value, ['kind', 'symbolName', 'symbolRange', 'anchor'])) return undefined;
    if (!isBoundedString(value.symbolName, 1, 256) || CONTROL.test(value.symbolName)) {
      return undefined;
    }
    const symbolRange = validRange(value.symbolRange, text, true);
    const anchor = validDocAnchor(value.anchor, text);
    if (!symbolRange || !anchor) return undefined;
    return {
      kind: 'class',
      symbolName: value.symbolName,
      symbolRange: symbolRange.range,
      anchor,
    };
  }
  if (
    !hasExactKeys(
      value,
      ['kind', 'symbolKind', 'symbolName', 'symbolRange', 'anchor'],
      ['className'],
    )
  ) {
    return undefined;
  }
  if (value.symbolKind !== 'method' && value.symbolKind !== 'class') return undefined;
  if (!isBoundedString(value.symbolName, 1, 256) || CONTROL.test(value.symbolName)) {
    return undefined;
  }
  if (value.className !== undefined && (!isBoundedString(value.className, 1, 256) || CONTROL.test(value.className))) {
    return undefined;
  }
  const symbolRange = validRange(value.symbolRange, text, true);
  const anchor = validDocAnchor(value.anchor, text);
  if (!symbolRange || !anchor) return undefined;
  return {
    kind: 'emptyDocPlaceholder',
    symbolKind: value.symbolKind,
    symbolName: value.symbolName,
    ...(value.className !== undefined ? { className: value.className } : {}),
    symbolRange: symbolRange.range,
    anchor,
  };
}

function validFixTarget(value: unknown, text: string): FixTarget | undefined {
  if (!isPlainRecord(value) || !isClosedString(value.kind, FIX_KINDS)) return undefined;
  const kind = value.kind;
  if (!isClosedString(value.editableMode, new Set(DOC_EDITABLE_MODES.get(kind) ?? []))) {
    return undefined;
  }
  const editableMode = value.editableMode as FixTarget['editableMode'];
  if (kind === 'method' || kind === 'class' || kind === 'docsBlock') {
    if (
      !hasExactKeys(
        value,
        ['kind', 'symbolRange', 'allowedEditRange', 'targetDiagnosticRange', 'editableMode'],
        kind === 'docsBlock' ? ['docAnchor'] : [],
      )
    ) {
      return undefined;
    }
    const symbolRange = validRange(value.symbolRange, text, true);
    const allowed = validRange(value.allowedEditRange, text, true);
    const diagnostic = validRange(value.targetDiagnosticRange, text, true);
    if (!symbolRange || !allowed || !diagnostic) return undefined;
    if (kind === 'docsBlock') {
      if (!Object.prototype.hasOwnProperty.call(value, 'docAnchor')) return undefined;
      const anchor = validDocAnchor(value.docAnchor, text);
      if (!anchor) return undefined;
      if (
        anchor.editRange.start.line !== allowed.range.start.line ||
        anchor.editRange.start.character !== allowed.range.start.character ||
        anchor.editRange.end.line !== allowed.range.end.line ||
        anchor.editRange.end.character !== allowed.range.end.character
      ) {
        return undefined;
      }
      return {
        kind: 'docsBlock',
        symbolRange: symbolRange.range,
        allowedEditRange: allowed.range,
        targetDiagnosticRange: diagnostic.range,
        editableMode: 'docsOnly',
        docAnchor: anchor,
      };
    }
    if (kind === 'method') {
      return {
        kind: 'method',
        symbolRange: symbolRange.range,
        allowedEditRange: allowed.range,
        targetDiagnosticRange: diagnostic.range,
        editableMode: editableMode === 'fullMethod' ? 'fullMethod' : 'minimalRange',
      };
    }
    return {
      kind: 'class',
      symbolRange: symbolRange.range,
      allowedEditRange: allowed.range,
      targetDiagnosticRange: diagnostic.range,
      editableMode: 'classHeader',
    };
  }
  if (
    !hasExactKeys(
      value,
      ['kind', 'allowedEditRange', 'targetDiagnosticRange', 'editableMode'],
      ['symbolRange'],
    )
  ) {
    return undefined;
  }
  const allowed = validRange(value.allowedEditRange, text, true);
  const diagnostic = validRange(value.targetDiagnosticRange, text, true);
  if (!allowed || !diagnostic) return undefined;
  let symbolRange: Range | undefined;
  if (value.symbolRange !== undefined) {
    const parsed = validRange(value.symbolRange, text, true);
    if (!parsed) return undefined;
    symbolRange = parsed.range;
  }
  return {
    kind: 'syntaxRange',
    ...(symbolRange ? { symbolRange } : {}),
    allowedEditRange: allowed.range,
    targetDiagnosticRange: diagnostic.range,
    editableMode: 'minimalRange',
  };
}

function validContextItem(
  value: unknown,
  text: string,
  currentUri: string,
): ContextItem | undefined {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(
      value,
      ['id', 'label', 'source', 'uri', 'text', 'category'],
      ['assetHash', 'range', 'truncated'],
    )
  ) {
    return undefined;
  }
  if (!isBoundedString(value.id, 1, 128) || !/^[A-Za-z0-9_.-]+$/.test(value.id)) {
    return undefined;
  }
  if (!isClosedString(value.label, new Set(CONTEXT_LABELS))) return undefined;
  if (!isClosedString(value.source, new Set(PROVENANCE_SOURCES))) return undefined;
  if (!isBoundedString(value.uri, 1, MAX_URL_LENGTH)) return undefined;
  const scheme = URI_SCHEME.exec(value.uri)?.[1]?.toLowerCase();
  if (!scheme || !ALLOWED_URI_SCHEMES.has(scheme)) return undefined;
  if (value.source === 'untitled' && scheme !== 'untitled') return undefined;
  if (value.source === 'catalogBuiltin' && scheme !== 'parser3-apus-catalog') return undefined;
  if (
    (value.source === 'workspace' || value.source === 'catalogProject' || value.source === 'external' || value.source === 'catalogUser') &&
    scheme !== 'file'
  ) {
    return undefined;
  }
  if (typeof value.text !== 'string' || value.text.length > MAX_ITEM_CHARS) return undefined;
  if (!isClosedString(value.category, ITEM_CATEGORIES)) return undefined;
  if (value.assetHash !== undefined && (typeof value.assetHash !== 'string' || !ASSET_HASH.test(value.assetHash))) {
    return undefined;
  }
  if (value.truncated !== undefined && !isBoolean(value.truncated)) return undefined;
  let range: Range | undefined;
  if (value.range !== undefined) {
    const parsed =
      value.uri === currentUri ? validRange(value.range, text, true) : parseRangeShape(value.range);
    if (!parsed) return undefined;
    range = parsed.range;
  }
  return {
    id: value.id,
    label: value.label as ContextItem['label'],
    source: value.source as ContextItem['source'],
    uri: value.uri,
    ...(value.assetHash !== undefined ? { assetHash: value.assetHash } : {}),
    ...(range ? { range } : {}),
    text: value.text,
    category: value.category as ContextItem['category'],
    ...(value.truncated === true ? { truncated: true } : {}),
  };
}

function parseRangeShape(value: unknown): { range: Range } | undefined {
  if (!isPlainRecord(value) || !hasExactKeys(value, ['start', 'end'])) return undefined;
  const start = parsePositionShape(value.start);
  const end = parsePositionShape(value.end);
  if (!start || !end) return undefined;
  if (start.line > end.line || (start.line === end.line && start.character > end.character)) {
    return undefined;
  }
  return { range: { start, end } };
}

function validItems(
  value: unknown,
  text: string,
  currentUri: string,
): { readonly items: readonly ContextItem[]; readonly totalChars: number } | undefined {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return undefined;
  const ids = new Set<string>();
  const items: ContextItem[] = [];
  let total = 0;
  for (const raw of value) {
    const item = validContextItem(raw, text, currentUri);
    if (!item || ids.has(item.id)) return undefined;
    ids.add(item.id);
    total += item.text.length;
    if (total > MAX_PROMPT_CHARS) return undefined;
    items.push(item);
  }
  return { items, totalChars: total };
}

function validIssues(value: unknown): ValidationIssue[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_ERRORS) return undefined;
  const issues: ValidationIssue[] = [];
  for (const raw of value) {
    if (
      !isPlainRecord(raw) ||
      !hasExactKeys(raw, ['code', 'message'], ['relativeLine', 'identifier'])
    ) {
      return undefined;
    }
    if (!isClosedString(raw.code, VALIDATION_CODE_SET)) return undefined;
    if (
      !isBoundedString(raw.message, 1, MAX_ISSUE_MESSAGE) ||
      CONTROL.test(raw.message)
    ) {
      return undefined;
    }
    if (
      raw.relativeLine !== undefined &&
      !isBoundedInt(raw.relativeLine, 0, MAX_RELATIVE_LINE)
    ) {
      return undefined;
    }
    if (
      raw.identifier !== undefined &&
      (typeof raw.identifier !== 'string' || !IDENTIFIER.test(raw.identifier))
    ) {
      return undefined;
    }
    issues.push({
      code: raw.code as ValidationIssueCode,
      message: raw.message,
      ...(raw.relativeLine !== undefined ? { relativeLine: raw.relativeLine } : {}),
      ...(raw.identifier !== undefined ? { identifier: raw.identifier } : {}),
    });
  }
  return issues;
}

function validValidationBase(value: Record<string, unknown>): {
  valid: boolean;
  errors: ValidationIssue[];
  errorsTruncated: boolean;
} | undefined {
  if (!isBoolean(value.valid) || !isBoolean(value.errorsTruncated)) return undefined;
  const errors = validIssues(value.errors);
  if (!errors) return undefined;
  if (value.valid && (errors.length !== 0 || value.errorsTruncated)) return undefined;
  return { valid: value.valid, errors, errorsTruncated: value.errorsTruncated };
}

function parseEnvelope(raw: unknown, expected: { uri: string; version: number }):
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly code: string } {
  if (!isPlainRecord(raw) || raw.contractVersion !== LLM_CONTRACT_VERSION) {
    return { ok: false, code: 'contractError' };
  }
  if (raw.ok === true) {
    if (!hasExactKeys(raw, ['contractVersion', 'ok', 'uri', 'version', 'result'])) {
      return { ok: false, code: 'contractError' };
    }
    if (raw.uri !== expected.uri || raw.version !== expected.version) {
      return { ok: false, code: 'contractError' };
    }
    return { ok: true, result: raw.result };
  }
  if (raw.ok === false) {
    if (
      !hasExactKeys(
        raw,
        ['contractVersion', 'ok', 'reason'],
        ['uri', 'version', 'errors'],
      )
    ) {
      return { ok: false, code: 'contractError' };
    }
    if (!isT3Reason(raw.reason)) return { ok: false, code: 'contractError' };
    if (raw.uri !== undefined && raw.uri !== expected.uri) {
      return { ok: false, code: 'contractError' };
    }
    if (raw.version !== undefined) {
      if (!isBoundedInt(raw.version, 0, MAX_DOCUMENT_CHARS)) {
        return { ok: false, code: 'contractError' };
      }
      if (raw.reason !== 'staleVersion' && raw.version !== expected.version) {
        return { ok: false, code: 'contractError' };
      }
    }
    if (raw.errors !== undefined && !validIssues(raw.errors)) {
      return { ok: false, code: 'contractError' };
    }
    return { ok: false, code: raw.reason as T3Reason };
  }
  return { ok: false, code: 'contractError' };
}

interface RequestContext {
  readonly host: PipelineHost;
  readonly timeoutMs: number;
  readonly token: PipelineCancellationToken;
}

async function requestContract(
  context: RequestContext,
  method: string,
  params: Record<string, unknown>,
): Promise<{ readonly ok: true; readonly raw: unknown } | { readonly ok: false; readonly code: string }> {
  const active = context.host.getActiveClient();
  if (!active) return { ok: false, code: 'llmUnavailable' };
  const generation = active.generation;
  const source = createCancellationTokenSource(context.token);
  if (context.token.isCancellationRequested) {
    source.dispose();
    return { ok: false, code: 'cancelled' };
  }
  return new Promise((resolve) => {
    let settled = false;
    let timer: unknown;
    let parentDisposable: DisposableLike = { dispose: () => undefined };
    let clientDisposable: DisposableLike = { dispose: () => undefined };
    const cleanup = (): void => {
      if (timer !== undefined) context.host.clearTimeout(timer);
      timer = undefined;
      clientDisposable.dispose();
      parentDisposable.dispose();
      source.dispose();
    };
    const finish = (
      result: { readonly ok: true; readonly raw: unknown } | { readonly ok: false; readonly code: string },
    ): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    parentDisposable = context.token.onCancellationRequested(() => {
      if (settled) return;
      source.cancel();
      finish({ ok: false, code: 'cancelled' });
    });
    clientDisposable = context.host.onDidChangeClient(() => {
      if (settled) return;
      const current = context.host.getActiveClient();
      if (!current || current.generation !== generation) {
        source.cancel();
        finish({ ok: false, code: 'llmUnavailable' });
      }
    });
    timer = context.host.setTimeout(() => {
      timer = undefined;
      source.cancel();
      finish({ ok: false, code: 'lspTimeout' });
    }, context.timeoutMs);
    const payload = { ...params, contractVersion: LLM_CONTRACT_VERSION };
    context.host
      .requestLsp(method, payload, { token: source.token, timeoutMs: context.timeoutMs })
      .then((raw) => {
        if (settled) return;
        const current = context.host.getActiveClient();
        if (!current || current.generation !== generation) {
          finish({ ok: false, code: 'llmUnavailable' });
          return;
        }
        finish({ ok: true, raw });
      })
      .catch((error: unknown) => {
        if (settled) return;
        const text = error instanceof Error ? error.message : String(error);
        const code = (error as { code?: unknown })?.code;
        if (
          context.token.isCancellationRequested ||
          source.token.isCancellationRequested ||
          code === -32800 ||
          code === 'RequestCancelled' ||
          /cancel/i.test(text)
        ) {
          finish({ ok: false, code: 'cancelled' });
          return;
        }
        if (code === LLM_UNSUPPORTED_CONTRACT_VERSION_CODE) {
          finish({ ok: false, code: 'llmUnavailable' });
          return;
        }
        finish({ ok: false, code: 'contractError' });
      });
  });
}

export interface ContractCallOptions {
  readonly timeoutMs: number;
  readonly token: PipelineCancellationToken;
}

export type ContractResult<T> =
  | { readonly ok: true; readonly result: T }
  | { readonly ok: false; readonly code: string };

export type DocsTriggerWireResult =
  | {
      readonly available: true;
      readonly action: 'generate' | 'regenerate';
      readonly targetKind: 'method' | 'class' | 'emptyDocPlaceholder';
      readonly triggerRanges: readonly Range[];
    }
  | { readonly available: false; readonly reason: string };

export async function callDocsTrigger(
  host: PipelineHost,
  params: { uri: string; version: number; position: Position },
  options: ContractCallOptions,
  text: string,
): Promise<ContractResult<DocsTriggerWireResult>> {
  const response = await requestContract({ host, ...options }, LLM_METHODS.docsTrigger, params);
  if (!response.ok) return response;
  const envelope = parseEnvelope(response.raw, params);
  if (!envelope.ok) return envelope;
  const result = envelope.result;
  if (!isPlainRecord(result) || !isBoolean(result.available)) {
    return { ok: false, code: 'contractError' };
  }
  if (result.available) {
    if (
      !hasExactKeys(result, ['available', 'action', 'targetKind', 'triggerRanges']) ||
      (result.action !== 'generate' && result.action !== 'regenerate') ||
      (result.targetKind !== 'method' &&
        result.targetKind !== 'class' &&
        result.targetKind !== 'emptyDocPlaceholder') ||
      !Array.isArray(result.triggerRanges) ||
      result.triggerRanges.length < 1 ||
      result.triggerRanges.length > 2
    ) {
      return { ok: false, code: 'contractError' };
    }
    const ranges: Range[] = [];
    for (const rawRange of result.triggerRanges) {
      const parsed = validRange(rawRange, text, false);
      if (!parsed) return { ok: false, code: 'contractError' };
      ranges.push(parsed.range);
    }
    return {
      ok: true,
      result: {
        available: true,
        action: result.action,
        targetKind: result.targetKind,
        triggerRanges: ranges,
      },
    };
  }
  if (!hasExactKeys(result, ['available', 'reason']) || typeof result.reason !== 'string') {
    return { ok: false, code: 'contractError' };
  }
  if (OPERATIONAL_TRIGGER_REASONS.has(result.reason)) {
    if (!isT3Reason(result.reason)) return { ok: false, code: 'contractError' };
    return { ok: false, code: result.reason };
  }
  if (!UNAVAILABLE_TRIGGER_REASONS.has(result.reason)) {
    return { ok: false, code: 'contractError' };
  }
  return { ok: true, result: { available: false, reason: result.reason } };
}

export async function callDocsContext(
  host: PipelineHost,
  params: { uri: string; version: number; position: Position },
  options: ContractCallOptions,
  text: string,
): Promise<ContractResult<ValidatedContext<DocsTarget>>> {
  const response = await requestContract({ host, ...options }, LLM_METHODS.docsContext, params);
  if (!response.ok) return response;
  const envelope = parseEnvelope(response.raw, params);
  if (!envelope.ok) return envelope;
  const result = envelope.result;
  if (!isPlainRecord(result) || !hasExactKeys(result, ['target', 'items', 'totalChars'])) {
    return { ok: false, code: 'contractError' };
  }
  const target = validDocsTarget(result.target, text);
  const items = validItems(result.items, text, params.uri);
  if (
    !target ||
    !items ||
    !isBoundedInt(result.totalChars, 0, MAX_PROMPT_CHARS) ||
    result.totalChars !== items.totalChars
  ) {
    return { ok: false, code: 'contractError' };
  }
  return { ok: true, result: { target, items: items.items, totalChars: result.totalChars } };
}

export async function callFixContext(
  host: PipelineHost,
  params: { uri: string; version: number; diagnostic: FixDiagnosticRef },
  options: ContractCallOptions,
  text: string,
): Promise<ContractResult<ValidatedContext<FixTarget>>> {
  const response = await requestContract({ host, ...options }, LLM_METHODS.fixContext, params);
  if (!response.ok) return response;
  const envelope = parseEnvelope(response.raw, params);
  if (!envelope.ok) return envelope;
  const result = envelope.result;
  if (!isPlainRecord(result) || !hasExactKeys(result, ['target', 'items', 'totalChars'])) {
    return { ok: false, code: 'contractError' };
  }
  const target = validFixTarget(result.target, text);
  const items = validItems(result.items, text, params.uri);
  if (
    !target ||
    !items ||
    !isBoundedInt(result.totalChars, 0, MAX_PROMPT_CHARS) ||
    result.totalChars !== items.totalChars
  ) {
    return { ok: false, code: 'contractError' };
  }
  return { ok: true, result: { target, items: items.items, totalChars: result.totalChars } };
}

export async function callValidateDocs(
  host: PipelineHost,
  params: { uri: string; version: number; target: DocsTarget; candidate: string },
  options: ContractCallOptions,
): Promise<ContractResult<ValidateDocsResult>> {
  const response = await requestContract({ host, ...options }, LLM_METHODS.validateDocs, params);
  if (!response.ok) return response;
  const envelope = parseEnvelope(response.raw, params);
  if (!envelope.ok) return envelope;
  const result = envelope.result;
  if (
    !isPlainRecord(result) ||
    !hasExactKeys(result, ['valid', 'errors', 'errorsTruncated'])
  ) {
    return { ok: false, code: 'contractError' };
  }
  const base = validValidationBase(result);
  if (!base) return { ok: false, code: 'contractError' };
  return { ok: true, result: base };
}

export async function callValidateDocsEdit(
  host: PipelineHost,
  params: { uri: string; version: number; target: DocsTarget; edit: TextEdit },
  options: ContractCallOptions,
): Promise<ContractResult<ValidateDocsEditResult>> {
  const response = await requestContract({ host, ...options }, LLM_METHODS.validateDocsEdit, params);
  if (!response.ok) return response;
  const envelope = parseEnvelope(response.raw, params);
  if (!envelope.ok) return envelope;
  const result = envelope.result;
  if (
    !isPlainRecord(result) ||
    !hasExactKeys(result, ['valid', 'errors', 'errorsTruncated', 'summary']) ||
    !isPlainRecord(result.summary) ||
    !hasExactKeys(result.summary, ['parseErrors', 'introducedDiagnostics'])
  ) {
    return { ok: false, code: 'contractError' };
  }
  const base = validValidationBase(result);
  const parseErrors = result.summary.parseErrors;
  const introduced = result.summary.introducedDiagnostics;
  if (
    !base ||
    !isBoundedInt(parseErrors, 0, MAX_SUMMARY_COUNT) ||
    !isBoundedInt(introduced, 0, MAX_SUMMARY_COUNT)
  ) {
    return { ok: false, code: 'contractError' };
  }
  return {
    ok: true,
    result: {
      ...base,
      summary: { parseErrors, introducedDiagnostics: introduced },
    },
  };
}

export async function callValidateCandidateEdit(
  host: PipelineHost,
  params: {
    uri: string;
    version: number;
    diagnostic: FixDiagnosticRef;
    edit: TextEdit;
  },
  options: ContractCallOptions,
): Promise<ContractResult<ValidateCandidateEditResult>> {
  const response = await requestContract(
    { host, ...options },
    LLM_METHODS.validateCandidateEdit,
    params,
  );
  if (!response.ok) return response;
  const envelope = parseEnvelope(response.raw, params);
  if (!envelope.ok) return envelope;
  const result = envelope.result;
  if (
    !isPlainRecord(result) ||
    !hasExactKeys(result, ['valid', 'errors', 'errorsTruncated', 'summary']) ||
    !isPlainRecord(result.summary) ||
    !hasExactKeys(result.summary, ['parseErrors', 'introducedDiagnostics', 'targetResolved']) ||
    !isBoolean(result.summary.targetResolved)
  ) {
    return { ok: false, code: 'contractError' };
  }
  const base = validValidationBase(result);
  const parseErrors = result.summary.parseErrors;
  const introduced = result.summary.introducedDiagnostics;
  if (
    !base ||
    !isBoundedInt(parseErrors, 0, MAX_SUMMARY_COUNT) ||
    !isBoundedInt(introduced, 0, MAX_SUMMARY_COUNT)
  ) {
    return { ok: false, code: 'contractError' };
  }
  return {
    ok: true,
    result: {
      ...base,
      summary: {
        parseErrors,
        introducedDiagnostics: introduced,
        targetResolved: result.summary.targetResolved,
      },
    },
  };
}

export function parseCandidateEol(
  raw: string,
): { readonly lines: readonly string[]; readonly eol: '\n' | '\r\n' } | undefined {
  if (typeof raw !== 'string' || raw.length > MAX_FIX_OUTPUT_CHARS) return undefined;
  const hasCrLf = raw.includes('\r\n');
  const withoutCrLf = raw.replace(/\r\n/g, '');
  if (hasCrLf) {
    if (withoutCrLf.includes('\n') || withoutCrLf.includes('\r')) return undefined;
    return { lines: raw.split('\r\n'), eol: '\r\n' };
  }
  if (raw.includes('\r')) return undefined;
  return { lines: raw.split('\n'), eol: '\n' };
}

export function docsAssembly(anchor: DocAnchor, candidateLines: readonly string[]): string {
  return `${anchor.prefix}${candidateLines.join(anchor.lineEnding)}${anchor.suffix}`;
}

export function validateExtractionResult(
  raw: unknown,
): { readonly ok: true; readonly result: { readonly ok: true; readonly text: string } | { readonly ok: false; readonly issue: ExtractionIssue } } | undefined {
  if (!isPlainRecord(raw) || !isBoolean(raw.ok)) return undefined;
  if (raw.ok) {
    if (!hasExactKeys(raw, ['ok', 'text']) || typeof raw.text !== 'string') return undefined;
    return { ok: true, result: { ok: true, text: raw.text } };
  }
  if (
    !hasExactKeys(raw, ['ok', 'issue']) ||
    !isPlainRecord(raw.issue) ||
    !hasExactKeys(raw.issue, ['code'], ['relativeLine'])
  ) {
    return undefined;
  }
  if (raw.issue.code !== EXTRACTION_ISSUE_CODE) return undefined;
  if (
    raw.issue.relativeLine !== undefined &&
    !isBoundedInt(raw.issue.relativeLine, 0, MAX_RELATIVE_LINE)
  ) {
    return undefined;
  }
  return {
    ok: true,
    result: {
      ok: false,
      issue: {
        code: EXTRACTION_ISSUE_CODE,
        ...(raw.issue.relativeLine !== undefined
          ? { relativeLine: raw.issue.relativeLine }
          : {}),
      },
    },
  };
}

export interface ValidatedCapabilities {
  readonly contractVersion: number;
  readonly fixWithAiValid: boolean;
  readonly fixRuleIds: readonly string[];
  readonly parserSyntaxCodes: readonly string[];
}

export function validateLlmCapabilities(raw: unknown): ValidatedCapabilities {
  if (!isPlainRecord(raw)) {
    return {
      contractVersion: 0,
      fixWithAiValid: false,
      fixRuleIds: [],
      parserSyntaxCodes: [],
    };
  }
  const contractVersion = isBoundedInt(raw.contractVersion, 0, 10_000) ? raw.contractVersion : 0;
  const fix = isPlainRecord(raw.fixWithAi) ? raw.fixWithAi : undefined;
  const ruleIds =
    fix && Array.isArray(fix.ruleIds) && fix.ruleIds.every((value) => typeof value === 'string')
      ? (fix.ruleIds as string[])
      : [];
  const syntaxCodes =
    fix &&
    Array.isArray(fix.parserSyntaxCodes) &&
    fix.parserSyntaxCodes.every((value) => typeof value === 'string')
      ? (fix.parserSyntaxCodes as string[])
      : [];
  const fixWithAiValid =
    fix !== undefined &&
    ruleIds.length === FIX_RULE_IDS.length &&
    syntaxCodes.length === PARSER_SYNTAX_CODES.length &&
    FIX_RULE_IDS.every((id) => ruleIds.includes(id)) &&
    PARSER_SYNTAX_CODES.every((id) => syntaxCodes.includes(id));
  return {
    contractVersion,
    fixWithAiValid,
    fixRuleIds: Object.freeze([...ruleIds]),
    parserSyntaxCodes: Object.freeze([...syntaxCodes]),
  };
}

export function isContractCompatible(capabilities: ValidatedCapabilities): boolean {
  return capabilities.contractVersion === LLM_CONTRACT_VERSION;
}

