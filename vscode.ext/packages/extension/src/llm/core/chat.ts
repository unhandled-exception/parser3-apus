import {
  MAX_MODEL_ID_LENGTH,
  MAX_PROMPT_CHARS,
  MAX_TOKENS_DOCS,
  MAX_TOKENS_FIX,
  MAX_TOKENS_HARD,
  MAX_TOKENS_INLINE,
} from '@parser3-apus/llm-contract';
import type { LlmFeature } from '@parser3-apus/llm-contract';
import type { LlmErrorSubkind } from '@parser3-apus/llm-contract';
import type { BuiltRequest, ResolvedEndpoint } from './endpoint';
import { resolveEndpoint } from './endpoint';
import type {
  BuildErrorCode,
  LlmError,
  LlmUsage,
  ProviderDescriptor,
} from './types';
import { MAX_REQUEST_BODY_BYTES } from './types';
import { CONTROL_CHARS, isNonEmptyValue, isPlainRecord } from './utils';

const ROLES = ['system', 'user', 'assistant'] as const;
export type ChatRole = (typeof ROLES)[number];

export interface ChatMessageInput {
  readonly role: ChatRole;
  readonly content: string;
}

export interface ChatBuildInput {
  readonly model: string;
  readonly messages: readonly ChatMessageInput[];
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly feature?: LlmFeature;
}

export function validModelId(model: unknown): model is string {
  return (
    typeof model === 'string' &&
    model.length >= 1 &&
    model.length <= MAX_MODEL_ID_LENGTH &&
    !CONTROL_CHARS.test(model)
  );
}

export function validateMessages(messages: unknown): messages is ChatMessageInput[] {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  let total = 0;
  for (const message of messages) {
    if (!isPlainRecord(message)) return false;
    const keys = Object.keys(message);
    if (keys.length !== 2 || !('role' in message) || !('content' in message)) return false;
    if (!ROLES.includes(message.role as ChatRole)) return false;
    if (typeof message.content !== 'string') return false;
    total += message.content.length;
    if (total > MAX_PROMPT_CHARS) return false;
  }
  return true;
}

export function validMaxTokens(maxTokens: unknown): maxTokens is number {
  return (
    typeof maxTokens === 'number' &&
    Number.isInteger(maxTokens) &&
    maxTokens >= 1 &&
    maxTokens <= MAX_TOKENS_HARD
  );
}

export function validTemperature(temperature: unknown): temperature is number {
  return (
    typeof temperature === 'number' &&
    Number.isFinite(temperature) &&
    temperature >= 0 &&
    temperature <= 2
  );
}

function defaultMaxTokens(feature: LlmFeature | undefined): number {
  if (feature === 'fix') return MAX_TOKENS_FIX;
  if (feature === 'inline_manual' || feature === 'inline_auto') return MAX_TOKENS_INLINE;
  return MAX_TOKENS_DOCS;
}

function buildChatBody(
  descriptor: ProviderDescriptor,
  input: ChatBuildInput,
): { ok: true; serializedBody: string } | { ok: false; code: BuildErrorCode } {
  if (!validModelId(input.model)) return { ok: false, code: 'invalidRequest' };
  if (!validateMessages(input.messages)) return { ok: false, code: 'invalidRequest' };
  const maxTokens = input.maxTokens ?? defaultMaxTokens(input.feature);
  const temperature = input.temperature ?? 0.2;
  if (!validMaxTokens(maxTokens)) return { ok: false, code: 'invalidRequest' };
  if (!validTemperature(temperature)) return { ok: false, code: 'invalidRequest' };
  const body: Record<string, unknown> = {
    model: input.model,
    messages: input.messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
    max_tokens: maxTokens,
    temperature,
    stream: false,
  };
  if (descriptor.preset === 'deepseek') body.thinking = { type: 'disabled' };
  else if (descriptor.reasoningEffort !== undefined) {
    body.reasoning_effort = descriptor.reasoningEffort;
  }
  const serialized = JSON.stringify(body);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_REQUEST_BODY_BYTES) {
    return { ok: false, code: 'invalidRequest' };
  }
  return { ok: true, serializedBody: serialized };
}

export function buildChatRequest(
  descriptor: ProviderDescriptor,
  input: ChatBuildInput,
): BuiltRequest {
  const endpoint = resolveEndpoint(descriptor, 'chat');
  if (!endpoint.ok) return { ok: false, code: endpoint.code };
  const body = buildChatBody(descriptor, input);
  if (!body.ok) return body;
  return {
    ok: true,
    endpoint: endpoint.endpoint,
    method: endpoint.endpoint.method,
    serializedBody: body.serializedBody,
  };
}

export type TestConnectionMode = 'get-models' | 'post-chat';

export interface TestConnectionRequest {
  readonly ok: true;
  readonly endpoint: ResolvedEndpoint;
  readonly operation: 'models' | 'chat';
  readonly requestClass: 'test_connection';
  readonly method: 'GET' | 'POST';
  readonly pathname: string;
  readonly serializedBody?: string;
}
export type TestConnectionBuildResult =
  | TestConnectionRequest
  | { readonly ok: false; readonly code: BuildErrorCode };

export function buildTestConnectionRequest(
  descriptor: ProviderDescriptor,
  mode: TestConnectionMode,
  model = '',
): TestConnectionBuildResult {
  if (mode !== 'get-models' && mode !== 'post-chat') {
    return { ok: false, code: 'invalidMode' };
  }
  if (mode === 'get-models') {
    const endpoint = resolveEndpoint(descriptor, 'models');
    if (!endpoint.ok) return { ok: false, code: endpoint.code };
    return {
      ok: true,
      endpoint: endpoint.endpoint,
      operation: 'models',
      requestClass: 'test_connection',
      method: endpoint.endpoint.method,
      pathname: endpoint.endpoint.pathname,
    };
  }
  if (!validModelId(model)) return { ok: false, code: 'invalidRequest' };
  const endpoint = resolveEndpoint(descriptor, 'chat');
  if (!endpoint.ok) return { ok: false, code: endpoint.code };
  const body = buildChatBody(descriptor, {
    model,
    messages: [{ role: 'system', content: 'ping' }],
    maxTokens: 1,
    temperature: 0,
  });
  if (!body.ok) return body;
  return {
    ok: true,
    endpoint: endpoint.endpoint,
    operation: 'chat',
    requestClass: 'test_connection',
    method: endpoint.endpoint.method,
    pathname: endpoint.endpoint.pathname,
    serializedBody: body.serializedBody,
  };
}

export type ChatParseResult =
  | { readonly ok: true; readonly text: string; readonly usage?: LlmUsage }
  | { readonly ok: false; readonly error: LlmError };

function validUsageValue(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 100_000_000
  );
}

function parseUsageFields(
  value: unknown,
  inputKey: string,
  outputKey: string,
): LlmUsage | undefined {
  if (!isPlainRecord(value)) return undefined;
  const input = value[inputKey];
  const output = value[outputKey];
  if (!validUsageValue(input) || !validUsageValue(output)) return undefined;
  const total = input + output;
  if (total > 100_000_000) return undefined;
  return { inputTokens: input, outputTokens: output, totalTokens: total };
}

export function parseOpenAiUsage(value: unknown): LlmUsage | undefined {
  return parseUsageFields(value, 'prompt_tokens', 'completion_tokens');
}

export function parseOllamaUsage(value: unknown): LlmUsage | undefined {
  return parseUsageFields(value, 'prompt_eval_count', 'eval_count');
}

function finishReasonError(reason: unknown): LlmError | undefined {
  if (reason === undefined || reason === null) {
    return { kind: 'invalidResponse', subkind: 'missingFinishReason' };
  }
  if (reason === 'stop') return undefined;
  if (typeof reason !== 'string') {
    return { kind: 'invalidResponse', subkind: 'missingFinishReason' };
  }
  let subkind: LlmErrorSubkind = 'incompleteBody';
  if (reason === 'length') subkind = 'length';
  else if (reason === 'content_filter') subkind = 'contentFilter';
  else if (reason === 'insufficient_system_resource') subkind = 'insufficientSystemResource';
  else if (reason === 'aborted') subkind = 'aborted';
  return { kind: 'incomplete', subkind };
}

export interface ParseChatOptions {
  readonly allowEmptyContent?: boolean;
}

function parseChoiceText(
  body: unknown,
  field: 'message' | 'text',
  options: ParseChatOptions,
): ChatParseResult {
  if (!isPlainRecord(body)) {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } };
  }
  const choices = body.choices;
  if (!Array.isArray(choices) || choices.length === 0 || !isPlainRecord(choices[0])) {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'missingContent' } };
  }
  const choice = choices[0];
  const finishError = finishReasonError(choice.finish_reason);
  if (finishError) return { ok: false, error: finishError };
  let text: unknown;
  if (field === 'message') {
    const message = choice.message;
    if (!isPlainRecord(message)) {
      return { ok: false, error: { kind: 'invalidResponse', subkind: 'missingContent' } };
    }
    if (
      isNonEmptyValue(message.reasoning) ||
      isNonEmptyValue(message.thinking) ||
      isNonEmptyValue(message.reasoning_content)
    ) {
      return { ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } };
    }
    if (isNonEmptyValue(message.tool_calls)) {
      return { ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } };
    }
    if (isNonEmptyValue(message.refusal)) {
      return { ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } };
    }
    text = message.content;
  } else {
    text = choice.text;
  }
  if (typeof text !== 'string') {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'missingContent' } };
  }
  if (field === 'message' && text.includes('<think>')) {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } };
  }
  const empty = field === 'message' ? text.trim().length === 0 : text.length === 0;
  if (empty && !options.allowEmptyContent) {
    return { ok: false, error: { kind: 'invalidResponse', subkind: 'empty' } };
  }
  const usage = parseOpenAiUsage(body.usage);
  return usage ? { ok: true, text, usage } : { ok: true, text };
}

export function parseChatResponse(body: unknown, options: ParseChatOptions = {}): ChatParseResult {
  return parseChoiceText(body, 'message', options);
}

export function parseTextCompletionResponse(body: unknown): ChatParseResult {
  return parseChoiceText(body, 'text', {});
}

