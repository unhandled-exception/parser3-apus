import {
  INLINE_MAX_CONTEXT_CHARS,
  INLINE_MAX_PREFIX_CHARS,
  INLINE_MAX_SUFFIX_CHARS,
  INLINE_REASONS,
  INLINE_SOFT_CHAR_BUDGET,
  INLINE_TEMPLATE_BUDGET_CHARS,
  LLM_CONTRACT_VERSION,
  MAX_ITEMS,
  type ContextItem,
  type InlineContextParams,
  type InlineReason,
  type Position,
  type Range,
} from '@parser3-apus/llm-contract';
import { inlineTemplateChars } from './templates';
import type {
  EligibleContext,
  InlineBudgetInput,
  InlineContextEnvelope,
  PlanInlineBudgetResult,
  PlanInlineContextExpected,
  PlanInlineContextResult,
} from './types';
import { hasExactKeys, isPlainRecord, validContextItem } from './validation';

const REASONS = new Set<string>(INLINE_REASONS);

export function buildInlineContextParams(input: {
  readonly uri: string;
  readonly version: number;
  readonly position: Position;
  readonly selection?: Range;
}): InlineContextParams {
  return {
    contractVersion: LLM_CONTRACT_VERSION,
    uri: input.uri,
    version: input.version,
    position: { line: input.position.line, character: input.position.character },
    ...(input.selection !== undefined
      ? {
          selection: {
            start: { line: input.selection.start.line, character: input.selection.start.character },
            end: { line: input.selection.end.line, character: input.selection.end.character },
          },
        }
      : {}),
    maxPrefixChars: INLINE_MAX_PREFIX_CHARS,
    maxSuffixChars: INLINE_MAX_SUFFIX_CHARS,
    maxContextChars: INLINE_MAX_CONTEXT_CHARS,
  };
}

export function planInlineContext(
  envelope: InlineContextEnvelope,
  expected: PlanInlineContextExpected,
): PlanInlineContextResult {
  if (
    !isPlainRecord(envelope) ||
    !hasExactKeys(envelope, ['contractVersion', 'ok', 'uri', 'version', 'result']) ||
    envelope.contractVersion !== LLM_CONTRACT_VERSION ||
    envelope.ok !== true ||
    envelope.uri !== expected.uri ||
    envelope.version !== expected.version ||
    !isPlainRecord(envelope.result)
  ) {
    return { kind: 'error', code: 'contractError' };
  }
  const result = envelope.result;
  if (typeof result.eligible !== 'boolean') {
    return { kind: 'error', code: 'contractError' };
  }
  if (!result.eligible) {
    if (
      !hasExactKeys(result, ['eligible', 'reason']) ||
      typeof result.reason !== 'string' ||
      !REASONS.has(result.reason)
    ) {
      return { kind: 'error', code: 'contractError' };
    }
    return { kind: 'skip', reason: result.reason as InlineReason };
  }
  if (
    !hasExactKeys(result, ['eligible', 'template', 'prefix', 'suffix', 'items', 'totalChars']) ||
    typeof result.template !== 'boolean' ||
    !Array.isArray(result.items) ||
    result.items.length > MAX_ITEMS ||
    typeof result.totalChars !== 'number' ||
    !Number.isInteger(result.totalChars) ||
    result.totalChars < 0
  ) {
    return { kind: 'error', code: 'contractError' };
  }
  const prefix = validContextItem(result.prefix);
  const suffix = validContextItem(result.suffix);
  if (
    !prefix ||
    !suffix ||
    prefix.id !== 'inline_prefix' ||
    prefix.label !== 'inline_prefix' ||
    suffix.id !== 'inline_suffix' ||
    suffix.label !== 'inline_suffix'
  ) {
    return { kind: 'error', code: 'contractError' };
  }
  const items: ContextItem[] = [];
  const ids = new Set<string>([prefix.id, suffix.id]);
  for (const rawItem of result.items) {
    const item = validContextItem(rawItem);
    if (!item || ids.has(item.id)) return { kind: 'error', code: 'contractError' };
    ids.add(item.id);
    items.push(item);
  }
  const total = prefix.text.length + suffix.text.length + items.reduce((sum, item) => sum + item.text.length, 0);
  if (result.totalChars !== total) return { kind: 'error', code: 'contractError' };
  const context: EligibleContext = {
    prefix,
    suffix,
    items: Object.freeze(items),
    totalChars: total,
  };
  return { kind: 'ready', context, template: result.template };
}

export function planInlineBudget(input: InlineBudgetInput): PlanInlineBudgetResult {
  if (
    !isPlainRecord(input) ||
    (input.language !== 'ru' && input.language !== 'en') ||
    typeof input.template !== 'boolean' ||
    (input.capabilityKind !== 'fim' && input.capabilityKind !== 'chat') ||
    !isPlainRecord(input.context)
  ) {
    return { ok: false, code: 'contractError' };
  }
  const context = input.context;
  if (
    !isPlainRecord(context.prefix) ||
    typeof context.prefix.text !== 'string' ||
    !isPlainRecord(context.suffix) ||
    typeof context.suffix.text !== 'string' ||
    !Array.isArray(context.items)
  ) {
    return { ok: false, code: 'contractError' };
  }
  const prefixChars = context.prefix.text.length;
  const suffixChars = context.suffix.text.length;
  let itemsChars = 0;
  for (const item of context.items) {
    if (!isPlainRecord(item) || typeof item.text !== 'string') {
      return { ok: false, code: 'contractError' };
    }
    itemsChars += item.text.length;
  }
  if (
    prefixChars > INLINE_MAX_PREFIX_CHARS ||
    suffixChars > INLINE_MAX_SUFFIX_CHARS ||
    itemsChars > INLINE_MAX_CONTEXT_CHARS
  ) {
    return { ok: false, code: 'contractError' };
  }
  const templateChars =
    input.capabilityKind === 'fim' ? 0 : inlineTemplateChars(input.language, input.template);
  if (templateChars > INLINE_TEMPLATE_BUDGET_CHARS) {
    return { ok: false, code: 'contractError' };
  }
  const contextChars = input.capabilityKind === 'fim' ? 0 : itemsChars;
  const totalChars = prefixChars + suffixChars + contextChars + templateChars;
  if (input.capabilityKind === 'fim') {
    if (totalChars > INLINE_MAX_PREFIX_CHARS + INLINE_MAX_SUFFIX_CHARS) {
      return { ok: false, code: 'contractError' };
    }
  } else if (totalChars > INLINE_SOFT_CHAR_BUDGET) {
    return { ok: false, code: 'contractError' };
  }
  return {
    ok: true,
    limitsUsed: {
      prefixChars,
      suffixChars,
      contextChars,
      templateChars,
      totalChars,
    },
  };
}
