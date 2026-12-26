import type {
  ChatParts,
  ContextItem,
  ContextLabel,
  FimMode,
  FimParts,
  TextPart,
} from '@parser3-apus/llm-contract';
import { inlineTemplates } from './templates';
import { hasExactKeys, isPlainRecord, validContextItem } from './validation';
import type {
  EligibleContext,
  InlineCapability,
  InlinePromptInput,
  PlanInlinePromptResult,
  PreparedItemMeta,
} from './types';

const LABEL_ORDER: Readonly<Record<string, number>> = Object.freeze({
  inline_scope: 0,
  inline_option: 1,
  inline_callee: 2,
  inline_catalog: 3,
  file_path: 4,
});

const REQUIRED_IDS = ['inline_prefix', 'inline_suffix', 'inline_scope'] as const;

function validCapability(capability: unknown): InlineCapability | undefined {
  if (!isPlainRecord(capability)) return undefined;
  if (capability.kind === 'fim') {
    if (
      !hasExactKeys(capability, ['kind', 'mode', 'verified']) ||
      typeof capability.mode !== 'string' ||
      capability.verified !== true
    ) {
      return undefined;
    }
    return {
      kind: 'fim',
      mode: capability.mode as FimMode,
      verified: true,
    };
  }
  if (capability.kind === 'chat') {
    if (!hasExactKeys(capability, ['kind', 'verified']) || capability.verified !== false) {
      return undefined;
    }
    return { kind: 'chat', verified: false };
  }
  return undefined;
}

function itemSortKey(item: ContextItem): readonly [number, number, string] {
  return [
    item.range?.start.line ?? -1,
    item.range?.start.character ?? -1,
    item.text,
  ];
}

function compareItems(a: ContextItem, b: ContextItem): number {
  const orderA = LABEL_ORDER[a.label] ?? 99;
  const orderB = LABEL_ORDER[b.label] ?? 99;
  if (orderA !== orderB) return orderA - orderB;
  const keyA = itemSortKey(a);
  const keyB = itemSortKey(b);
  if (keyA[0] !== keyB[0]) return keyA[0] - keyB[0];
  if (keyA[1] !== keyB[1]) return keyA[1] - keyB[1];
  return keyA[2] < keyB[2] ? -1 : keyA[2] > keyB[2] ? 1 : 0;
}

function validPrepared(raw: unknown): PreparedItemMeta | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const hasTruncated = Object.prototype.hasOwnProperty.call(raw, 'truncated');
  const baseKeys = ['id', 'label', 'category'];
  if (!hasExactKeys(raw, hasTruncated ? [...baseKeys, 'truncated'] : baseKeys)) {
    return undefined;
  }
  if (hasTruncated && typeof raw.truncated !== 'boolean') return undefined;
  if (
    typeof raw.id !== 'string' ||
    raw.id.length < 1 ||
    raw.id.length > 128 ||
    typeof raw.label !== 'string' ||
    typeof raw.category !== 'string'
  ) {
    return undefined;
  }
  return {
    id: raw.id,
    label: raw.label as ContextLabel,
    category: raw.category as ContextItem['category'],
    ...(raw.truncated === true ? { truncated: true } : {}),
  };
}

export function planInlinePrompt(input: InlinePromptInput): PlanInlinePromptResult {
  if (
    !isPlainRecord(input) ||
    (input.language !== 'ru' && input.language !== 'en') ||
    typeof input.template !== 'boolean' ||
    !isPlainRecord(input.context) ||
    !Array.isArray(input.prepared)
  ) {
    return { kind: 'error', code: 'contractError' };
  }
  const capability = validCapability(input.capability);
  if (!capability) return { kind: 'error', code: 'contractError' };
  const context = input.context as EligibleContext;
  if (
    !isPlainRecord(context.prefix) ||
    !isPlainRecord(context.suffix) ||
    !Array.isArray(context.items)
  ) {
    return { kind: 'error', code: 'contractError' };
  }
  const prefix = validContextItem(context.prefix);
  const suffix = validContextItem(context.suffix);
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
  const t3Items = new Map<string, ContextItem>([
    [prefix.id, prefix],
    [suffix.id, suffix],
  ]);
  for (const rawItem of context.items) {
    const item = validContextItem(rawItem);
    if (!item || !(item.label in LABEL_ORDER) || t3Items.has(item.id)) {
      return { kind: 'error', code: 'contractError' };
    }
    t3Items.set(item.id, item);
  }
  const scopes = context.items.filter(
    (item) => item.id === 'inline_scope' && item.label === 'inline_scope',
  );
  if (scopes.length > 1) return { kind: 'error', code: 'contractError' };
  const preparedById = new Map<string, PreparedItemMeta>();
  for (const rawMeta of input.prepared) {
    const meta = validPrepared(rawMeta);
    if (!meta) return { kind: 'error', code: 'contractError' };
    if (preparedById.has(meta.id)) {
      return {
        kind: 'error',
        code: REQUIRED_IDS.includes(meta.id as (typeof REQUIRED_IDS)[number])
          ? 'missingRequired'
          : 'contractError',
      };
    }
    const t3 = t3Items.get(meta.id);
    if (!t3) return { kind: 'error', code: 'contractError' };
    if (
      t3.label !== meta.label ||
      t3.category !== meta.category ||
      (meta.truncated === true) !== (t3.truncated === true)
    ) {
      return { kind: 'error', code: 'contractError' };
    }
    preparedById.set(meta.id, meta);
  }
  if (scopes.length !== 1) return { kind: 'error', code: 'missingRequired' };
  for (const required of REQUIRED_IDS) {
    if (!preparedById.has(required)) return { kind: 'error', code: 'missingRequired' };
  }
  const surviving = context.items.filter((item) => preparedById.has(item.id));
  if (surviving.length === 0) return { kind: 'error', code: 'missingRequired' };
  surviving.sort(compareItems);

  if (capability.kind === 'fim') {
    const parts: FimParts = {
      prompt: [{ kind: 'item', id: prefix.id }],
      suffix: [{ kind: 'item', id: suffix.id }],
    };
    return { kind: 'fim', mode: capability.mode, parts };
  }

  const templates = inlineTemplates(input.language, input.template);
  const userParts: TextPart[] = [
    { kind: 'static', text: templates.intro },
    { kind: 'static', text: templates.contextMarker },
    ...surviving.map((item): TextPart => ({ kind: 'item', id: item.id })),
    { kind: 'static', text: templates.prefixMarker },
    { kind: 'item', id: prefix.id },
    { kind: 'static', text: templates.suffixMarker },
    { kind: 'item', id: suffix.id },
  ];
  const parts: ChatParts = {
    messages: [
      { role: 'system', parts: [{ kind: 'static', text: templates.system }] },
      { role: 'user', parts: userParts },
    ],
  };
  return { kind: 'chat', parts };
}
