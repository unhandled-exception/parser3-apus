import {
  MAX_MODELS_LOCAL,
  MAX_MODELS_REMOTE,
  MAX_MODEL_ID_LENGTH,
} from '@parser3-apus/llm-contract';
import type { ResolvedEndpoint } from './endpoint';
import { resolveEndpoint } from './endpoint';
import { describeConnection, describePreset } from './providers';
import type { CoreTransport, HttpJsonRequest, HttpJsonResult } from './transport';
import type {
  Auth,
  BuildErrorCode,
  LlmError,
  ModelEntry,
  ModelsParser,
} from './types';
import { CONTROL_CHARS, isPlainRecord } from './utils';

export type LocalRuntime = 'ollama' | 'lmStudio' | 'llamaCpp';

export interface LocalProbeSpec {
  readonly runtime: LocalRuntime;
  readonly endpoint: ResolvedEndpoint;
}

function probeSpecFor(runtime: LocalRuntime, baseUrl?: string): LocalProbeSpec {
  let descriptor;
  if (baseUrl === undefined) {
    descriptor = describePreset(runtime);
  } else {
    const connection = describeConnection({
      connectionId: 'local-probe',
      label: 'Local probe',
      protocol: 'openaiChatCompletions',
      preset: runtime,
      baseUrl,
      model: '',
    });
    if (!connection.ok) throw new Error('invalid local probe base URL');
    descriptor = connection.descriptor;
  }
  const resolved = resolveEndpoint(descriptor, 'models');
  if (!resolved.ok) throw new Error('probe endpoint unavailable');
  return Object.freeze({ runtime, endpoint: resolved.endpoint });
}

export function createLocalProbeSpec(runtime: LocalRuntime, baseUrl: string): LocalProbeSpec {
  return probeSpecFor(runtime, baseUrl);
}

export function getLocalProbeSpecs(): readonly LocalProbeSpec[] {
  return Object.freeze([
    probeSpecFor('ollama'),
    probeSpecFor('lmStudio'),
    probeSpecFor('llamaCpp'),
  ]);
}

export type ParseModelListResult =
  | { readonly ok: true; readonly models: readonly ModelEntry[]; readonly truncated: boolean }
  | { readonly ok: false; readonly error: LlmError };

function extractRawIds(parser: ModelsParser, body: unknown): string[] | undefined {
  if (!isPlainRecord(body)) return undefined;
  if (parser === 'ollama') {
    const models = body.models;
    if (!Array.isArray(models)) return undefined;
    const ids: string[] = [];
    for (const item of models) {
      if (!isPlainRecord(item)) continue;
      if (typeof item.name === 'string' && item.name.trim() !== '') ids.push(item.name);
      else if (typeof item.model === 'string') ids.push(item.model);
    }
    return ids;
  }
  const data = body.data;
  if (!Array.isArray(data)) return undefined;
  const ids: string[] = [];
  for (const item of data) {
    if (!isPlainRecord(item)) continue;
    if (typeof item.id === 'string') ids.push(item.id);
  }
  return ids;
}

export function sanitizeModelIds(
  rawIds: readonly string[],
  limit: number,
): { models: readonly ModelEntry[]; truncated: boolean } {
  const seen = new Set<string>();
  const models: ModelEntry[] = [];
  let truncated = false;
  for (const raw of rawIds) {
    const id = raw.trim();
    if (!id || id.length > MAX_MODEL_ID_LENGTH || CONTROL_CHARS.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    if (models.length >= limit) {
      truncated = true;
      continue;
    }
    models.push(Object.freeze({ id }));
  }
  Object.freeze(models);
  return { models, truncated };
}

export function parseModelList(
  parser: ModelsParser,
  body: unknown,
  limit = MAX_MODELS_REMOTE,
): ParseModelListResult {
  if (!Number.isInteger(limit) || limit < 1) {
    return {
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'unexpectedField' },
    };
  }
  const rawIds = extractRawIds(parser, body);
  if (rawIds === undefined) {
    return {
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'unexpectedField' },
    };
  }
  const sanitized = sanitizeModelIds(rawIds, limit);
  return { ok: true, models: sanitized.models, truncated: sanitized.truncated };
}

export type ListModelsResult =
  | { readonly ok: true; readonly models: readonly ModelEntry[]; readonly truncated: boolean }
  | { readonly ok: false; readonly code: BuildErrorCode }
  | {
      readonly ok: false;
      readonly error: LlmError;
      readonly responseStarted: boolean;
    };

export interface ListRemoteModelsOptions {
  readonly endpoint: ResolvedEndpoint;
  readonly auth: Auth;
  readonly signal?: AbortSignal;
  readonly deadlineAt?: number;
  readonly requestClass?: 'models_remote' | 'test_connection';
}

export async function listRemoteModels(
  transport: CoreTransport,
  options: ListRemoteModelsOptions,
): Promise<ListModelsResult> {
  if (
    options.endpoint.operation !== 'models' ||
    options.endpoint.method !== 'GET' ||
    (options.requestClass !== undefined &&
      options.requestClass !== 'models_remote' &&
      options.requestClass !== 'test_connection')
  ) {
    return { ok: false, code: 'invalidRequest' };
  }
  const request: HttpJsonRequest = {
    endpoint: options.endpoint,
    operation: 'models',
    requestClass: options.requestClass ?? 'models_remote',
    auth: options.auth,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.deadlineAt !== undefined ? { deadlineAt: options.deadlineAt } : {}),
  };
  const raw = await transport(request);
  if (!raw.ok) {
    if ('code' in raw) return { ok: false, code: raw.code };
    return { ok: false, error: raw.error, responseStarted: raw.responseStarted };
  }
  const parsed = parseModelList(
    options.endpoint.descriptor.modelsParser,
    raw.body,
    MAX_MODELS_REMOTE,
  );
  if (!parsed.ok) return { ok: false, error: parsed.error, responseStarted: true };
  return { ok: true, models: parsed.models, truncated: parsed.truncated };
}

export type LocalProbeStatus =
  | 'ok'
  | 'unreachable'
  | 'invalidResponse'
  | 'timeout'
  | 'network'
  | 'tooLarge';

export interface LocalProbeResult {
  readonly runtime: LocalRuntime;
  readonly status: LocalProbeStatus;
  readonly models: readonly ModelEntry[];
  readonly truncated: boolean;
}

export interface ProbeLocalModelsResult {
  readonly ok: true;
  readonly results: readonly LocalProbeResult[];
}

function probeErrorStatus(result: Extract<HttpJsonResult, { ok: false }>): LocalProbeStatus {
  if ('code' in result) return 'invalidResponse';
  const error = result.error;
  if (error.kind === 'timeout') return 'timeout';
  if (error.kind === 'network') {
    return error.subkind === 'connect' ? 'unreachable' : 'network';
  }
  if (error.kind === 'tls') return 'network';
  if (error.kind === 'invalidResponse') {
    return error.subkind === 'tooLarge' || error.subkind === 'responseTooLarge'
      ? 'tooLarge'
      : 'invalidResponse';
  }
  return 'invalidResponse';
}

export async function probeLocalModels(
  transport: CoreTransport,
  specs: readonly LocalProbeSpec[] = getLocalProbeSpecs(),
  options: { readonly signal?: AbortSignal } = {},
): Promise<ProbeLocalModelsResult> {
  const results = await Promise.all(
    specs.map(async (spec): Promise<LocalProbeResult> => {
      const request: HttpJsonRequest = {
        endpoint: spec.endpoint,
        operation: 'models',
        requestClass: 'discovery_local',
        auth: { kind: 'none' },
        ...(options.signal ? { signal: options.signal } : {}),
      };
      let raw: HttpJsonResult;
      try {
        raw = await transport(request);
      } catch {
        return Object.freeze({
          runtime: spec.runtime,
          status: 'network',
          models: Object.freeze([]),
          truncated: false,
        });
      }
      if (!raw.ok) {
        return Object.freeze({
          runtime: spec.runtime,
          status: probeErrorStatus(raw),
          models: Object.freeze([]),
          truncated: false,
        });
      }
      const parsed = parseModelList(
        spec.endpoint.descriptor.modelsParser,
        raw.body,
        MAX_MODELS_LOCAL,
      );
      if (!parsed.ok) {
        return Object.freeze({
          runtime: spec.runtime,
          status: 'invalidResponse',
          models: Object.freeze([]),
          truncated: false,
        });
      }
      return Object.freeze({
        runtime: spec.runtime,
        status: 'ok',
        models: parsed.models,
        truncated: parsed.truncated,
      });
    }),
  );
  return { ok: true, results: Object.freeze(results) };
}
