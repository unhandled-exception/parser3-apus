import type {
  ChatParts,
  ContextItem,
  FimMode,
  FimParts,
  InlineContextResult,
  InlineReason,
  PostprocessReason,
  PreparedItemMetadata,
} from '@parser3-apus/llm-contract';

export type InlineLanguage = 'ru' | 'en';

export type InlineCapability =
  | { readonly kind: 'fim'; readonly mode: FimMode; readonly verified: true }
  | { readonly kind: 'chat'; readonly verified: false };

export interface EligibleContext {
  readonly prefix: ContextItem;
  readonly suffix: ContextItem;
  readonly items: readonly ContextItem[];
  readonly totalChars: number;
}

export interface InlineContextEnvelope {
  readonly contractVersion: number;
  readonly ok: true;
  readonly uri: string;
  readonly version: number;
  readonly result: InlineContextResult;
}

export type PreparedItemMeta = PreparedItemMetadata;

export interface PlanInlineContextExpected {
  readonly uri: string;
  readonly version: number;
}

export type PlanInlineContextResult =
  | { readonly kind: 'skip'; readonly reason: InlineReason }
  | { readonly kind: 'error'; readonly code: 'contractError' }
  | {
      readonly kind: 'ready';
      readonly context: EligibleContext;
      readonly template: boolean;
    };

export interface InlineBudgetInput {
  readonly context: EligibleContext;
  readonly language: InlineLanguage;
  readonly template: boolean;
  readonly capabilityKind: 'fim' | 'chat';
}

export interface InlineLimitsUsed {
  readonly prefixChars: number;
  readonly suffixChars: number;
  readonly contextChars: number;
  readonly templateChars: number;
  readonly totalChars: number;
}

export type PlanInlineBudgetResult =
  | { readonly ok: true; readonly limitsUsed: InlineLimitsUsed }
  | { readonly ok: false; readonly code: 'contractError' };

export interface InlinePromptInput {
  readonly context: EligibleContext;
  readonly prepared: readonly PreparedItemMeta[];
  readonly capability: InlineCapability;
  readonly language: InlineLanguage;
  readonly template: boolean;
}

export type PlanInlinePromptResult =
  | { readonly kind: 'skip'; readonly reason: InlineReason }
  | { readonly kind: 'error'; readonly code: 'contractError' | 'missingRequired' }
  | { readonly kind: 'fim'; readonly mode: FimMode; readonly parts: FimParts }
  | { readonly kind: 'chat'; readonly parts: ChatParts };

export interface InlinePostprocessInput {
  readonly raw: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly prefixTruncated: boolean;
  readonly suffixTruncated: boolean;
  readonly template: boolean;
}

export type InlinePostprocessResult =
  | {
      readonly ok: true;
      readonly text: string;
      readonly lines: number;
      readonly multiline: boolean;
    }
  | { readonly ok: false; readonly reason: PostprocessReason };

export interface InlineBalanceInput {
  readonly prefixTail: string;
  readonly suffixHead: string;
  readonly prefixTruncated: boolean;
  readonly suffixTruncated: boolean;
  readonly candidate: string;
  readonly template: boolean;
}

export type InlineBalanceResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'unbalanced' };
