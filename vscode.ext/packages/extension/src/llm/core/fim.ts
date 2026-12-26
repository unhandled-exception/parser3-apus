import {
  FIM_MODES,
  MAX_PROMPT_CHARS,
  MAX_TOKENS_HARD,
} from '@parser3-apus/llm-contract';
import type { FimMode, ProviderProtocol } from '@parser3-apus/llm-contract';
import { parseOllamaUsage, parseTextCompletionResponse, validModelId } from './chat';
import type { BuiltRequest } from './endpoint';
import { resolveEndpoint } from './endpoint';
import type { LlmError, LlmUsage, ProviderDescriptor } from './types';
import { MAX_REQUEST_BODY_BYTES } from './types';
import { isNonEmptyValue, isPlainRecord } from './utils';

export const FIM_STOP_SEQUENCES: readonly string[] = Object.freeze([
  '<|fim_prefix|>',
  '<|fim_suffix|>',
  '<|fim_pad|>',
  '<|repo_name|>',
  '<|file_sep|>',
  '<|endoftext|>',
  '<|im_end|>',
]);

export const FIM_STOP_TOKEN_IDS: readonly number[] = Object.freeze([
  151659, 151661, 151662, 151663, 151664, 151643, 151645,
]);

export const RESERVED_FIM_MARKERS: readonly string[] = Object.freeze([
  '<|fim_prefix|>',
  '<|fim_suffix|>',
  '<|fim_middle|>',
  '<|fim_pad|>',
  '<|repo_name|>',
  '<|file_sep|>',
  '<|endoftext|>',
  '<|im_end|>',
]);

export interface FimAllowlistEntry {
  readonly connectionId: string;
  readonly protocol: ProviderProtocol;
  readonly serviceBase: string;
  readonly model: string;
  readonly mode: FimMode;
}

/** Проверенные FIM-пути. Записи добавляются вручную только после live smoke владельца. */
export const FIM_SMOKE_ALLOWLIST: readonly FimAllowlistEntry[] = Object.freeze([]);

export type FimCapability =
  | { readonly kind: 'fim'; readonly mode: FimMode; readonly verified: true }
  | { readonly kind: 'chat'; readonly verified: false };

function isKnownFimMode(mode: unknown): mode is FimMode {
  return typeof mode === 'string' && (FIM_MODES as readonly string[]).includes(mode);
}

function descriptorAdapterSupports(descriptor: ProviderDescriptor, mode: FimMode): boolean {
  return descriptor.capabilities.fim && descriptor.fimAdapters.includes(mode);
}

function matchingAllowlist(
  descriptor: ProviderDescriptor,
  model: string,
  allowlist: readonly FimAllowlistEntry[],
): readonly FimAllowlistEntry[] {
  if (!descriptor.connectionId || !validModelId(model)) return [];
  return allowlist.filter(
    (entry) =>
      entry.connectionId === descriptor.connectionId &&
      entry.protocol === descriptor.protocol &&
      entry.serviceBase === descriptor.serviceBase &&
      entry.model === model &&
      descriptorAdapterSupports(descriptor, entry.mode),
  );
}

export function getFimModes(
  descriptor: ProviderDescriptor,
  model: string,
  allowlist: readonly FimAllowlistEntry[] = FIM_SMOKE_ALLOWLIST,
): readonly FimMode[] {
  const modes: FimMode[] = [];
  for (const entry of matchingAllowlist(descriptor, model, allowlist)) {
    if (!modes.includes(entry.mode)) modes.push(entry.mode);
  }
  if (descriptor.fimMode === 'chat-fallback') return Object.freeze([]);
  if (descriptor.fimMode !== undefined) {
    return Object.freeze(modes.filter((mode) => mode === descriptor.fimMode));
  }
  return Object.freeze(modes);
}

export function getFimCapability(
  descriptor: ProviderDescriptor,
  model: string,
  mode?: FimMode,
  allowlist: readonly FimAllowlistEntry[] = FIM_SMOKE_ALLOWLIST,
): FimCapability {
  if (!descriptor.capabilities.fim || !descriptor.connectionId || !validModelId(model)) {
    return { kind: 'chat', verified: false };
  }
  if (descriptor.fimMode === 'chat-fallback') return { kind: 'chat', verified: false };
  if (mode !== undefined) {
    if (descriptor.fimMode !== undefined && descriptor.fimMode !== mode) {
      return { kind: 'chat', verified: false };
    }
    if (!descriptorAdapterSupports(descriptor, mode)) {
      return { kind: 'chat', verified: false };
    }
    const found = matchingAllowlist(descriptor, model, allowlist).some(
      (entry) => entry.mode === mode,
    );
    return found
      ? { kind: 'fim', mode, verified: true }
      : { kind: 'chat', verified: false };
  }
  const modes = getFimModes(descriptor, model, allowlist);
  const first = modes[0];
  return first !== undefined
    ? { kind: 'fim', mode: first, verified: true }
    : { kind: 'chat', verified: false };
}

export interface FimBuildInput {
  readonly model: string;
  readonly prompt: string;
  readonly suffix?: string;
  readonly maxTokens: number;
  readonly mode: FimMode;
}

function containsReservedMarker(text: string): boolean {
  return RESERVED_FIM_MARKERS.some((marker) => text.includes(marker));
}

function validFimPromptStrings(prompt: unknown, suffix: unknown): boolean {
  if (typeof prompt !== 'string' || typeof suffix !== 'string') return false;
  if (prompt.length + suffix.length > MAX_PROMPT_CHARS) return false;
  return !containsReservedMarker(prompt) && !containsReservedMarker(suffix);
}

function rawFimPrompt(prompt: string, suffix: string): string {
  return `<|fim_prefix|>${prompt}<|fim_suffix|>${suffix}<|fim_middle|>`;
}

export function buildFimRequest(
  descriptor: ProviderDescriptor,
  input: FimBuildInput,
  allowlist: readonly FimAllowlistEntry[] = FIM_SMOKE_ALLOWLIST,
): BuiltRequest {
  if (!isKnownFimMode(input.mode)) return { ok: false, code: 'invalidMode' };
  if (!validModelId(input.model)) return { ok: false, code: 'invalidRequest' };
  const suffix = input.suffix ?? '';
  if (!validFimPromptStrings(input.prompt, suffix)) {
    return { ok: false, code: 'invalidRequest' };
  }
  if (
    typeof input.maxTokens !== 'number' ||
    !Number.isInteger(input.maxTokens) ||
    input.maxTokens < 1 ||
    input.maxTokens > MAX_TOKENS_HARD
  ) {
    return { ok: false, code: 'invalidRequest' };
  }
  const capability = getFimCapability(descriptor, input.model, input.mode, allowlist);
  if (capability.kind !== 'fim') return { ok: false, code: 'notEligible' };
  const endpoint = resolveEndpoint(descriptor, 'fim');
  if (!endpoint.ok) return { ok: false, code: endpoint.code };

  let body: unknown;
  if (descriptor.preset === 'deepseek' && input.mode === 'deepseek-suffix') {
    body = {
      model: input.model,
      prompt: input.prompt,
      suffix,
      max_tokens: input.maxTokens,
      temperature: 0.2,
      stream: false,
    };
  } else if (descriptor.preset === 'ollama' && input.mode === 'ollama-qwen-suffix') {
    body = {
      model: input.model,
      prompt: input.prompt,
      suffix,
      stream: false,
      options: {
        num_predict: input.maxTokens,
        temperature: 0,
        stop: [...FIM_STOP_SEQUENCES],
      },
    };
  } else if (descriptor.preset === 'ollama' && input.mode === 'ollama-qwen-raw') {
    body = {
      model: input.model,
      prompt: rawFimPrompt(input.prompt, suffix),
      raw: true,
      stream: false,
      options: {
        num_predict: input.maxTokens,
        temperature: 0,
        stop: [...FIM_STOP_SEQUENCES],
      },
    };
  } else {
    return { ok: false, code: 'notEligible' };
  }

  const serializedBody = JSON.stringify(body);
  if (Buffer.byteLength(serializedBody, 'utf8') > MAX_REQUEST_BODY_BYTES) {
    return { ok: false, code: 'invalidRequest' };
  }
  return {
    ok: true,
    endpoint: endpoint.endpoint,
    method: endpoint.endpoint.method,
    serializedBody,
  };
}

export type FimParseResult =
  | { readonly ok: true; readonly text: string; readonly usage?: LlmUsage }
  | { readonly ok: false; readonly error: LlmError };

function parseOllamaFimResponse(body: unknown): FimParseResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } };
  }
  const record = body as Record<string, unknown>;
  if (typeof record.response !== 'string') {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'missingContent' } };
  }
  if (isNonEmptyValue(record.thinking)) {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } };
  }
  if (record.done !== true) {
    return { ok: false, error: { kind: 'incomplete', subkind: 'incompleteBody' } };
  }
  if (record.done_reason === undefined) {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'missingFinishReason' } };
  }
  if (record.done_reason !== 'stop') {
    return { ok: false, error: { kind: 'incomplete', subkind: 'incompleteBody' } };
  }
  if (record.response.length === 0) {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'empty' } };
  }
  if (containsReservedMarker(record.response)) {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } };
  }
  const usage = parseOllamaUsage(record);
  return usage ? { ok: true, text: record.response, usage } : { ok: true, text: record.response };
}

export function parseFimResponse(mode: FimMode, body: unknown): FimParseResult {
  if (mode === 'deepseek-suffix') {
    const parsed = parseTextCompletionResponse(body);
    if (!parsed.ok) return parsed;
    if (containsReservedMarker(parsed.text)) {
      return { ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } };
    }
    return parsed;
  }
  if (mode === 'ollama-qwen-suffix' || mode === 'ollama-qwen-raw') {
    return parseOllamaFimResponse(body);
  }
  return { ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } };
}

