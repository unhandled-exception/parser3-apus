import * as http from 'node:http';
import * as https from 'node:https';
import { performance } from 'node:perf_hooks';
import { TextDecoder } from 'node:util';
import {
  CHAT_COLD_START_TIMEOUT_MS,
  DOCS_FIX_TIMEOUT_MS,
  INLINE_AUTO_TIMEOUT_MS,
  INLINE_MANUAL_TIMEOUT_MS,
  MAX_DISCOVERY_BODY,
  MAX_RESPONSE_BYTES,
  MODELS_TIMEOUT_MS,
  PROBE_TIMEOUT_MS,
  TEST_CONNECTION_TIMEOUT_MS,
} from '@parser3-apus/llm-contract';
import type { LlmErrorKind, RequestBuildErrorCode } from '@parser3-apus/llm-contract';
import { isResolvedEndpoint } from './endpoint';
import type { ResolvedEndpoint } from './endpoint';
import type { Auth, CoreOperation, LlmError, RequestClass } from './types';
import { isPlainRecord } from './utils';
import { MAX_REQUEST_BODY_BYTES } from './types';

const REQUEST_CLASSES: readonly RequestClass[] = Object.freeze([
  'inline_auto',
  'inline_manual',
  'docs_fix',
  'chat_cold_start',
  'discovery_local',
  'models_remote',
  'test_connection',
]);

const REQUEST_KEYS = new Set([
  'endpoint',
  'operation',
  'requestClass',
  'serializedBody',
  'auth',
  'signal',
  'deadlineAt',
]);

const KEY_PATTERN = /^[\x21-\x7e]+$/;
const TLS_CERT_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'HOSTNAME_MISMATCH',
]);

export interface HttpJsonRequest {
  readonly endpoint: ResolvedEndpoint;
  readonly operation: CoreOperation;
  readonly requestClass: RequestClass;
  readonly serializedBody?: string;
  readonly auth: Auth;
  readonly signal?: AbortSignal;
  readonly deadlineAt?: number;
}

export type HttpJsonSuccess = {
  readonly ok: true;
  readonly status: number;
  readonly body: unknown;
  readonly rawBody: string;
  readonly responseStarted: true;
};

export type HttpJsonFailure =
  | { readonly ok: false; readonly code: RequestBuildErrorCode; readonly responseStarted: false }
  | {
      readonly ok: false;
      readonly error: LlmError;
      readonly responseStarted: boolean;
    };

export type HttpJsonResult = HttpJsonSuccess | HttpJsonFailure;

export type CoreTransport = (request: HttpJsonRequest) => Promise<HttpJsonResult>;

export interface TransportDeps {
  readonly now?: () => number;
  readonly setTimeout?: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
}

function requestTimeoutMs(requestClass: RequestClass): number {
  switch (requestClass) {
    case 'inline_auto':
      return INLINE_AUTO_TIMEOUT_MS;
    case 'inline_manual':
      return INLINE_MANUAL_TIMEOUT_MS;
    case 'docs_fix':
      return DOCS_FIX_TIMEOUT_MS;
    case 'chat_cold_start':
      return CHAT_COLD_START_TIMEOUT_MS;
    case 'discovery_local':
      return PROBE_TIMEOUT_MS;
    case 'models_remote':
      return MODELS_TIMEOUT_MS;
    case 'test_connection':
      return TEST_CONNECTION_TIMEOUT_MS;
  }
}

function responseLimitBytes(requestClass: RequestClass): number {
  return requestClass === 'discovery_local' ? MAX_DISCOVERY_BODY : MAX_RESPONSE_BYTES;
}

export function isTlsDisabledEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  const raw = env.NODE_TLS_REJECT_UNAUTHORIZED;
  if (raw === undefined) return false;
  return ['0', 'false', 'no', 'off', ''].includes(raw.trim().toLowerCase());
}

export function isProxyEnvEnabled(
  env: Readonly<Record<string, string | undefined>>,
  execArgv: readonly string[],
): boolean {
  const raw = env.NODE_USE_ENV_PROXY;
  if (raw !== undefined && raw.trim() !== '') {
    const normalized = raw.trim().toLowerCase();
    if (!['0', 'false', 'no', 'off'].includes(normalized)) return true;
  }
  return execArgv.some(
    (arg) => arg === '--use-env-proxy' || arg.startsWith('--use-env-proxy='),
  );
}

export function parseRetryAfter(value: unknown, nowMs: number = Date.now()): number | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  let seconds: number;
  if (/^[0-9]+$/.test(trimmed)) {
    seconds = Number(trimmed);
  } else if (/[A-Za-z]/.test(trimmed) && !trimmed.startsWith('-')) {
    const date = Date.parse(trimmed);
    if (Number.isNaN(date)) return undefined;
    seconds = Math.ceil((date - nowMs) / 1000);
  } else {
    return undefined;
  }
  if (!Number.isFinite(seconds)) return undefined;
  return Math.max(0, Math.min(3600, Math.trunc(seconds)));
}

function validKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    key.length <= 4096 &&
    KEY_PATTERN.test(key)
  );
}

function validateRequestShape(
  request: unknown,
): { ok: true; request: HttpJsonRequest } | { ok: false; code: RequestBuildErrorCode } {
  if (!isPlainRecord(request)) return { ok: false, code: 'invalidRequest' };
  for (const key of Object.keys(request)) {
    if (!REQUEST_KEYS.has(key)) return { ok: false, code: 'invalidRequest' };
  }
  const candidate = request as Record<string, unknown>;
  if (!isResolvedEndpoint(candidate.endpoint)) return { ok: false, code: 'invalidRequest' };
  const endpoint = candidate.endpoint;
  if (candidate.operation !== endpoint.operation) return { ok: false, code: 'invalidRequest' };
  if (typeof candidate.requestClass !== 'string' || !REQUEST_CLASSES.includes(candidate.requestClass as RequestClass)) {
    return { ok: false, code: 'invalidRequest' };
  }
  const requestClass = candidate.requestClass as RequestClass;
  if (endpoint.method === 'POST') {
    if (typeof candidate.serializedBody !== 'string') {
      return { ok: false, code: 'invalidRequest' };
    }
    const bytes = Buffer.byteLength(candidate.serializedBody, 'utf8');
    if (bytes > MAX_REQUEST_BODY_BYTES) return { ok: false, code: 'invalidRequest' };
    try {
      JSON.parse(candidate.serializedBody);
    } catch {
      return { ok: false, code: 'invalidRequest' };
    }
  } else if (candidate.serializedBody !== undefined) {
    return { ok: false, code: 'invalidRequest' };
  }
  if (candidate.deadlineAt !== undefined) {
    if (typeof candidate.deadlineAt !== 'number' || !Number.isFinite(candidate.deadlineAt)) {
      return { ok: false, code: 'invalidRequest' };
    }
  }
  if (candidate.signal !== undefined) {
    const signal = candidate.signal as Partial<AbortSignal>;
    if (
      !candidate.signal ||
      typeof candidate.signal !== 'object' ||
      typeof signal.aborted !== 'boolean' ||
      typeof signal.addEventListener !== 'function' ||
      typeof signal.removeEventListener !== 'function'
    ) {
      return { ok: false, code: 'invalidRequest' };
    }
  }
  if (!isPlainRecord(candidate.auth)) return { ok: false, code: 'keyInvalid' };
  const auth = candidate.auth;
  if (auth.kind === 'none') {
    if (Object.keys(auth).length !== 1) return { ok: false, code: 'keyInvalid' };
  } else if (auth.kind === 'bearer') {
    if (Object.keys(auth).length !== 2 || !validKey(auth.key)) {
      return { ok: false, code: 'keyInvalid' };
    }
  } else {
    return { ok: false, code: 'keyInvalid' };
  }
  const authKind = auth.kind;
  if (endpoint.auth === 'required' && authKind !== 'bearer') {
    return { ok: false, code: 'keyInvalid' };
  }
  if (endpoint.auth === 'none' && authKind !== 'none') {
    return { ok: false, code: 'keyInvalid' };
  }
  return { ok: true, request: request as unknown as HttpJsonRequest };
}

function isTlsErrorCode(code: unknown): boolean {
  if (typeof code !== 'string') return false;
  return (
    TLS_CERT_CODES.has(code) ||
    code.startsWith('ERR_TLS_') ||
    code.startsWith('ERR_SSL_') ||
    code.startsWith('CERT_')
  );
}

function classifyErrorCode(code: unknown): LlmError {
  if (isTlsErrorCode(code) || code === 'EPROTO') {
    return { kind: 'tls', subkind: 'certificate' };
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { kind: 'network', subkind: 'dns' };
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return { kind: 'network', subkind: 'connect' };
  }
  return { kind: 'network', subkind: 'connectionReset' };
}

function statusError(status: number, operation: CoreOperation): LlmError {
  if (status >= 300 && status < 400) {
    return { kind: 'http4xx', subkind: 'redirect', status };
  }
  if (status === 401 || status === 403) {
    return { kind: 'auth', subkind: 'httpStatus', status };
  }
  if (status === 402) {
    return { kind: 'payment', subkind: 'httpStatus', status };
  }
  if (status === 429) {
    return { kind: 'rateLimit', subkind: 'httpStatus', status };
  }
  if (status === 404 && (operation === 'chat' || operation === 'fim')) {
    return { kind: 'modelNotFound', subkind: 'httpStatus', status };
  }
  if (status >= 500 && status < 600) {
    return { kind: 'server', subkind: 'httpStatus', status };
  }
  return { kind: 'http4xx', subkind: 'httpStatus', status };
}

function headerString(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function validContentType(value: string | undefined): boolean {
  if (value === undefined) return false;
  const parts = value.split(';').map((part) => part.trim());
  const media = parts.shift()?.toLowerCase();
  if (media !== 'application/json') return false;
  for (const param of parts) {
    const lower = param.toLowerCase();
    if (lower === 'charset=utf-8' || lower === 'charset="utf-8"') continue;
    return false;
  }
  return true;
}

function validContentEncoding(value: string | undefined): boolean {
  if (value === undefined) return true;
  return value.trim().toLowerCase() === 'identity';
}

export function httpJson(
  rawRequest: unknown,
  deps: TransportDeps = {},
): Promise<HttpJsonResult> {
  const validated = validateRequestShape(rawRequest);
  if (!validated.ok) {
    return Promise.resolve({ ok: false, code: validated.code, responseStarted: false });
  }
  const request = validated.request;
  if (isTlsDisabledEnv(process.env)) {
    return Promise.resolve({
      ok: false,
      error: { kind: 'tls', subkind: 'tlsDisabled' },
      responseStarted: false,
    });
  }
  if (isProxyEnvEnabled(process.env, process.execArgv)) {
    return Promise.resolve({
      ok: false,
      error: { kind: 'network', subkind: 'proxyUnsupported' },
      responseStarted: false,
    });
  }
  if (request.signal?.aborted) {
    return Promise.resolve({
      ok: false,
      error: { kind: 'aborted' },
      responseStarted: false,
    });
  }
  const now = deps.now ?? (() => performance.now());
  const schedule = deps.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearSchedule =
    deps.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as NodeJS.Timeout));
  const maxTimeout = requestTimeoutMs(request.requestClass);
  let effectiveTimeout = maxTimeout;
  if (request.deadlineAt !== undefined) {
    const remaining = request.deadlineAt - now();
    if (remaining <= 0) {
      return Promise.resolve({
        ok: false,
        error: { kind: 'timeout' },
        responseStarted: false,
      });
    }
    effectiveTimeout = Math.min(effectiveTimeout, remaining);
  }

  return new Promise<HttpJsonResult>((resolve) => {
    let settled = false;
    let responseStarted = false;
    let timer: unknown;
    let activeResponse: http.IncomingMessage | undefined;
    let abortListener: (() => void) | undefined;
    const endpoint = request.endpoint;
    const url = new URL(endpoint.url);
    const requestHeaders: Record<string, string> = {
      Accept: 'application/json',
      'Accept-Encoding': 'identity',
      Connection: 'close',
      'User-Agent': 'parser3-apus-code',
    };
    let bodyBuffer: Buffer | undefined;
    if (request.requestClass === 'discovery_local') {
      // Discovery-пробы не несут учётных данных и тела.
      if (request.auth.kind !== 'none') {
        resolve({ ok: false, code: 'keyInvalid', responseStarted: false });
        return;
      }
    }
    if (request.serializedBody !== undefined) {
      bodyBuffer = Buffer.from(request.serializedBody, 'utf8');
      requestHeaders['Content-Type'] = 'application/json';
      requestHeaders['Content-Length'] = String(bodyBuffer.length);
    }
    if (request.auth.kind === 'bearer') {
      requestHeaders.Authorization = `Bearer ${request.auth.key}`;
    }

    const cleanup = () => {
      if (timer !== undefined) {
        clearSchedule(timer);
        timer = undefined;
      }
      if (abortListener && request.signal) {
        request.signal.removeEventListener('abort', abortListener);
        abortListener = undefined;
      }
    };

    const settle = (result: HttpJsonResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const destroyAll = () => {
      if (activeResponse && !activeResponse.destroyed) activeResponse.destroy();
      if (!req.destroyed) req.destroy();
    };

    const fail = (error: LlmError, started = responseStarted) => {
      if (settled) return;
      settled = true;
      cleanup();
      destroyAll();
      resolve({ ok: false, error, responseStarted: started });
    };

    const options: https.RequestOptions = {
      protocol: url.protocol,
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port || undefined,
      path: endpoint.pathname,
      method: endpoint.method,
      headers: requestHeaders,
      agent: false,
      ...(url.protocol === 'https:' ? { rejectUnauthorized: true } : {}),
    };
    let req: http.ClientRequest;
    try {
      req = url.protocol === 'https:' ? https.request(options) : http.request(options);
    } catch {
      settle({
        ok: false,
        error: { kind: 'network', subkind: 'connectionReset' },
        responseStarted: false,
      });
      return;
    }

    timer = schedule(() => {
      fail({ kind: 'timeout' });
    }, Math.max(1, effectiveTimeout));

    if (request.signal) {
      abortListener = () => {
        fail({ kind: 'aborted' });
      };
      request.signal.addEventListener('abort', abortListener, { once: true });
      if (request.signal.aborted) {
        fail({ kind: 'aborted' });
        return;
      }
    }

    req.on('socket', (socket) => {
      socket.once('data', () => {
        responseStarted = true;
      });
    });

    req.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      const error = classifyErrorCode(err?.code);
      if (responseStarted && error.kind === 'network') {
        fail({ kind: 'network', subkind: 'connectionReset' }, true);
      } else {
        fail(error, responseStarted);
      }
    });

    req.on('response', (res) => {
      responseStarted = true;
      activeResponse = res;
      const status = res.statusCode ?? 0;
      const rawHeader = headerString(res.headers['retry-after']);
      const retryAfterSeconds = parseRetryAfter(rawHeader, Date.now());
      if (status < 200 || status >= 300) {
        const error = statusError(status, endpoint.operation);
        const withRetry =
          retryAfterSeconds !== undefined ? { ...error, retryAfterSeconds } : error;
        fail(withRetry, true);
        return;
      }
      if (!validContentEncoding(headerString(res.headers['content-encoding']))) {
        fail({ kind: 'invalidResponse', subkind: 'encodingUnsupported' }, true);
        return;
      }
      if (!validContentType(headerString(res.headers['content-type']))) {
        fail({ kind: 'invalidResponse', subkind: 'invalidContentType' }, true);
        return;
      }
      const declaredLengthRaw = headerString(res.headers['content-length']);
      const declaredLength =
        declaredLengthRaw && /^[0-9]+$/.test(declaredLengthRaw)
          ? Number(declaredLengthRaw)
          : undefined;
      const limit = responseLimitBytes(request.requestClass);
      const chunks: Buffer[] = [];
      let received = 0;
      let ended = false;
      res.on('data', (chunk: Buffer) => {
        if (settled) return;
        received += chunk.length;
        if (received > limit) {
          fail({ kind: 'invalidResponse', subkind: 'tooLarge' }, true);
          return;
        }
        chunks.push(chunk);
      });
      res.on('aborted', () => {
        if (settled) return;
        fail({ kind: 'network', subkind: 'incompleteBody' }, true);
      });
      res.on('error', () => {
        if (settled) return;
        fail({ kind: 'network', subkind: 'connectionReset' }, true);
      });
      res.on('close', () => {
        if (settled || ended) return;
        fail({ kind: 'network', subkind: 'incompleteBody' }, true);
      });
      res.on('end', () => {
        if (settled) return;
        ended = true;
        if (res.complete === false || (declaredLength !== undefined && received !== declaredLength)) {
          fail({ kind: 'network', subkind: 'incompleteBody' }, true);
          return;
        }
        let text: string;
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        } catch {
          fail({ kind: 'invalidResponse', subkind: 'invalidJson' }, true);
          return;
        }
        let parsedBody: unknown;
        try {
          parsedBody = JSON.parse(text);
        } catch {
          fail({ kind: 'invalidResponse', subkind: 'invalidJson' }, true);
          return;
        }
        settle({
          ok: true,
          status,
          body: parsedBody,
          rawBody: text,
          responseStarted: true,
        });
      });
    });

    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

export type { LlmErrorKind };
