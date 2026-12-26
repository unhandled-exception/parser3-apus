import {
  FEATURE_CONTEXT_CONTRACT,
  MAX_ITEM_CHARS,
  MAX_URL_LENGTH,
  PROVENANCE_SOURCES,
  type ContextItem,
  type ContextLabel,
  type DataCategory,
  type Position,
  type Range,
} from '@parser3-apus/llm-contract';

const INLINE_CONTRACT = FEATURE_CONTEXT_CONTRACT.inline_manual;
const ITEM_LABELS = new Set<string>(INLINE_CONTRACT.allowedLabels);
const ITEM_CATEGORIES = new Set<string>(INLINE_CONTRACT.allowedCategories);
const SOURCES = new Set<string>(PROVENANCE_SOURCES);
const CONTROL = /[\u0000-\u001f\u007f]/;
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\|~[\\/]|file:)/i;

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function hasExactKeys(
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

function validPosition(value: unknown): Position | undefined {
  if (!isPlainRecord(value) || !hasExactKeys(value, ['line', 'character'])) return undefined;
  if (
    typeof value.line !== 'number' ||
    !Number.isInteger(value.line) ||
    value.line < 0 ||
    typeof value.character !== 'number' ||
    !Number.isInteger(value.character) ||
    value.character < 0
  ) {
    return undefined;
  }
  return { line: value.line, character: value.character };
}

function validRange(value: unknown): Range | undefined {
  if (!isPlainRecord(value) || !hasExactKeys(value, ['start', 'end'])) return undefined;
  const start = validPosition(value.start);
  const end = validPosition(value.end);
  if (!start || !end) return undefined;
  if (start.line > end.line || (start.line === end.line && start.character > end.character)) {
    return undefined;
  }
  return { start, end };
}

export function validContextItem(value: unknown): ContextItem | undefined {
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
  if (
    typeof value.id !== 'string' ||
    value.id.length < 1 ||
    value.id.length > 128 ||
    CONTROL.test(value.id)
  ) {
    return undefined;
  }
  if (typeof value.label !== 'string' || !ITEM_LABELS.has(value.label)) return undefined;
  if (typeof value.source !== 'string' || !SOURCES.has(value.source)) return undefined;
  if (
    typeof value.uri !== 'string' ||
    value.uri.length < 1 ||
    value.uri.length > MAX_URL_LENGTH ||
    CONTROL.test(value.uri)
  ) {
    return undefined;
  }
  if (typeof value.text !== 'string' || value.text.length > MAX_ITEM_CHARS) return undefined;
  if (typeof value.category !== 'string' || !ITEM_CATEGORIES.has(value.category)) {
    return undefined;
  }
  if (value.label === 'file_path' && ABSOLUTE_PATH.test(value.text)) return undefined;
  if (
    value.assetHash !== undefined &&
    (typeof value.assetHash !== 'string' || !/^[0-9a-f]{64}$/i.test(value.assetHash))
  ) {
    return undefined;
  }
  if (value.truncated !== undefined && typeof value.truncated !== 'boolean') return undefined;
  let itemRange: Range | undefined;
  if (value.range !== undefined) {
    itemRange = validRange(value.range);
    if (!itemRange) return undefined;
  }
  return {
    id: value.id,
    label: value.label as ContextLabel,
    source: value.source as ContextItem['source'],
    uri: value.uri,
    ...(value.assetHash !== undefined ? { assetHash: value.assetHash } : {}),
    ...(itemRange ? { range: itemRange } : {}),
    text: value.text,
    category: value.category as DataCategory,
    ...(value.truncated === true ? { truncated: true } : {}),
  };
}
