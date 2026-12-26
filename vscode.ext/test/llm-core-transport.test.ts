import * as http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionProfile } from '@parser3-apus/llm-contract';
import {
  buildChatRequest,
  describeConnection,
  resolveEndpoint,
} from '../packages/extension/src/llm/core';
import type { ProviderDescriptor, ResolvedEndpoint } from '../packages/extension/src/llm/core';
import {
  httpJson,
  isProxyEnvEnabled,
  isTlsDisabledEnv,
  parseRetryAfter,
} from '../packages/extension/src/llm/core/transport';
import type { HttpJsonRequest, TransportDeps } from '../packages/extension/src/llm/core/transport';

let server: http.Server;
let port: number;
let requestCount = 0;
let connectionCount = 0;
let lastHeaders: http.IncomingHttpHeaders = {};
let lastMethod = '';
let lastUrl = '';
let lastBody = Buffer.alloc(0);
let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
const savedEnv: Record<string, string | undefined> = {};

function customDescriptor(auth = 'optional'): ProviderDescriptor {
  const profile: ConnectionProfile = {
    connectionId: 'local-gw',
    label: 'Local gateway',
    protocol: 'openaiChatCompletions',
    baseUrl: `http://127.0.0.1:${port}/`,
    model: 'm',
  };
  const result = describeConnection(profile);
  if (!result.ok) throw new Error('descriptor failed');
  if (auth === 'none') {
    const ollama = describeConnection({
      connectionId: 'local-ollama',
      label: 'Local Ollama',
      protocol: 'openaiChatCompletions',
      preset: 'ollama',
      baseUrl: `http://127.0.0.1:${port}/`,
      model: 'm',
    });
    if (!ollama.ok) throw new Error('ollama descriptor failed');
    return ollama.descriptor;
  }
  return result.descriptor;
}

function endpoint(operation: 'chat' | 'models' = 'chat', auth = 'optional'): ResolvedEndpoint {
  const resolved = resolveEndpoint(customDescriptor(auth), operation);
  if (!resolved.ok) throw new Error('endpoint failed');
  return resolved.endpoint;
}

function request(overrides: Partial<HttpJsonRequest> = {}): HttpJsonRequest {
  const ep = overrides.endpoint ?? endpoint('chat');
  return {
    endpoint: ep,
    operation: ep.operation,
    requestClass: 'docs_fix',
    ...(ep.method === 'POST' ? { serializedBody: '{"hello":"world"}' } : {}),
    auth: { kind: 'none' },
    ...overrides,
  };
}

function jsonErrorBody(): Buffer {
  return Buffer.from('{"error":{"message":"should-not-leak"}}');
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requestCount += 1;
    lastHeaders = req.headers;
    lastMethod = req.method ?? '';
    lastUrl = req.url ?? '';
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      lastBody = Buffer.concat(chunks);
      handler(req, res);
    });
  });
  server.on('connection', () => {
    connectionCount += 1;
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  port = address.port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  requestCount = 0;
  connectionCount = 0;
  lastHeaders = {};
  lastMethod = '';
  lastUrl = '';
  lastBody = Buffer.alloc(0);
  handler = (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  };
});

afterEach(() => {
  for (const key of ['NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_USE_ENV_PROXY']) {
    if (key in savedEnv) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
      delete savedEnv[key];
    }
  }
});

describe('llm core: HTTP transport', () => {
  it('sends exact headers and body and parses JSON once', async () => {
    const body = '{ "a": "привет" }';
    const result = await httpJson(
      request({
        serializedBody: body,
        auth: { kind: 'bearer', key: 'sk-test-placeholder' },
      }),
    );
    expect(result).toEqual({
      ok: true,
      status: 200,
      body: { ok: true },
      rawBody: '{"ok":true}',
      responseStarted: true,
    });
    expect(requestCount).toBe(1);
    expect(lastMethod).toBe('POST');
    expect(lastUrl).toBe('/chat/completions');
    expect(lastBody.toString('utf8')).toBe(body);
    expect(lastHeaders.accept).toBe('application/json');
    expect(lastHeaders['accept-encoding']).toBe('identity');
    expect(lastHeaders.connection).toBe('close');
    expect(lastHeaders['user-agent']).toBe('parser3-apus-code');
    expect(lastHeaders['content-type']).toBe('application/json');
    expect(lastHeaders['content-length']).toBe(String(Buffer.byteLength(body, 'utf8')));
    expect(lastHeaders.authorization).toBe('Bearer sk-test-placeholder');
    expect(connectionCount).toBe(1);

    const second = await httpJson(request());
    expect(second.ok).toBe(true);
    expect(connectionCount).toBe(2);
    expect(requestCount).toBe(2);
  });

  it('accepts content-type with UTF-8 charset and rejects invalid JSON structures', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'Application/JSON; charset=utf-8' });
      res.end('{"a":1}');
    };
    await expect(httpJson(request())).resolves.toMatchObject({ ok: true, body: { a: 1 } });

    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html></html>');
    };
    await expect(httpJson(request())).resolves.toMatchObject({
      ok: false,
      responseStarted: true,
      error: { kind: 'invalidResponse', subkind: 'invalidContentType' },
    });

    handler = (_req, res) => {
      res.writeHead(200);
      res.end('{}');
    };
    await expect(httpJson(request())).resolves.toMatchObject({
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'invalidContentType' },
    });

    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=windows-1251' });
      res.end('{}');
    };
    await expect(httpJson(request())).resolves.toMatchObject({
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'invalidContentType' },
    });

    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
      res.end('{}');
    };
    await expect(httpJson(request())).resolves.toMatchObject({
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'encodingUnsupported' },
    });

    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{bad json');
    };
    await expect(httpJson(request())).resolves.toMatchObject({
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'invalidJson' },
    });

    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]));
    };
    await expect(httpJson(request())).resolves.toMatchObject({
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'invalidJson' },
    });
  });

  it('validates the closed DTO, auth and body before any network call', async () => {
    const ep = endpoint('chat');
    const invalid: unknown[] = [
      { ...request(), extra: true },
      { ...request(), serializedBody: { a: 1 } },
      { ...request(), serializedBody: '{bad' },
      { ...request(), serializedBody: undefined },
      { ...request({ endpoint: endpoint('models'), serializedBody: '{"a":1}' }) },
      { ...request({ operation: 'models' }) },
      { ...request({ requestClass: 'unknown' }) },
      { ...request({ auth: { kind: 'bearer', key: 'bad key' } }) },
      { ...request({ auth: { kind: 'bearer', key: 'bad\nkey' } }) },
      { ...request({ auth: { kind: 'bearer', key: 'x'.repeat(4097) } }) },
      { ...request({ auth: { kind: 'none', extra: true } }) },
      { ...request({ deadlineAt: Number.NaN }) },
      { ...request({ signal: { aborted: false } }) },
    ];
    for (const candidate of invalid) {
      const result = await httpJson(candidate);
      expect(result, JSON.stringify(candidate)?.slice(0, 100)).toMatchObject({
        ok: false,
        responseStarted: false,
      });
      expect('error' in result ? undefined : 'code' in result ? result.code : undefined).toBeTypeOf('string');
    }
    expect(requestCount).toBe(0);

    const deepseek = describeConnection({
      connectionId: 'ds',
      label: 'DeepSeek',
      protocol: 'openaiChatCompletions',
      preset: 'deepseek',
      baseUrl: '',
      model: 'deepseek-chat',
    });
    if (!deepseek.ok) throw new Error('deepseek failed');
    const dsChat = resolveEndpoint(deepseek.descriptor, 'chat');
    if (!dsChat.ok) throw new Error('ds endpoint failed');
    await expect(
      httpJson({
        endpoint: dsChat.endpoint,
        operation: 'chat',
        requestClass: 'docs_fix',
        serializedBody: '{"a":1}',
        auth: { kind: 'none' },
      }),
    ).resolves.toEqual({ ok: false, code: 'keyInvalid', responseStarted: false });

    const ollamaEndpoint = endpoint('chat', 'none');
    await expect(
      httpJson({
        endpoint: ollamaEndpoint,
        operation: 'chat',
        requestClass: 'docs_fix',
        serializedBody: '{"a":1}',
        auth: { kind: 'bearer', key: 'placeholder-key' },
      }),
    ).resolves.toEqual({ ok: false, code: 'keyInvalid', responseStarted: false });
    expect(requestCount).toBe(0);

    const controller = new AbortController();
    controller.abort();
    await expect(httpJson(request({ signal: controller.signal }))).resolves.toEqual({
      ok: false,
      error: { kind: 'aborted' },
      responseStarted: false,
    });
    expect(requestCount).toBe(0);
  });

  it('classifies non-2xx statuses, redirects and Retry-After without a second request', async () => {
    const cases: Array<{ status: number; operation: 'chat' | 'models'; kind: string; subkind: string; retry?: string }> = [
      { status: 301, operation: 'chat', kind: 'http4xx', subkind: 'redirect' },
      { status: 302, operation: 'chat', kind: 'http4xx', subkind: 'redirect' },
      { status: 303, operation: 'chat', kind: 'http4xx', subkind: 'redirect' },
      { status: 307, operation: 'chat', kind: 'http4xx', subkind: 'redirect' },
      { status: 308, operation: 'chat', kind: 'http4xx', subkind: 'redirect' },
      { status: 401, operation: 'chat', kind: 'auth', subkind: 'httpStatus' },
      { status: 403, operation: 'chat', kind: 'auth', subkind: 'httpStatus' },
      { status: 402, operation: 'chat', kind: 'payment', subkind: 'httpStatus' },
      { status: 429, operation: 'chat', kind: 'rateLimit', subkind: 'httpStatus', retry: '7' },
      { status: 404, operation: 'chat', kind: 'modelNotFound', subkind: 'httpStatus' },
      { status: 404, operation: 'models', kind: 'http4xx', subkind: 'httpStatus' },
      { status: 408, operation: 'chat', kind: 'http4xx', subkind: 'httpStatus' },
      { status: 500, operation: 'chat', kind: 'server', subkind: 'httpStatus' },
      { status: 502, operation: 'chat', kind: 'server', subkind: 'httpStatus' },
      { status: 503, operation: 'chat', kind: 'server', subkind: 'httpStatus' },
      { status: 504, operation: 'chat', kind: 'server', subkind: 'httpStatus' },
    ];
    for (const testCase of cases) {
      requestCount = 0;
      handler = (_req, res) => {
        res.writeHead(testCase.status, {
          'Content-Type': 'application/json',
          ...(testCase.retry ? { 'Retry-After': testCase.retry } : {}),
        });
        res.end(jsonErrorBody());
      };
      const result = await httpJson(request({ endpoint: endpoint(testCase.operation), operation: testCase.operation, ...(testCase.operation === 'models' ? { serializedBody: undefined } : {}) }));
      expect(result, String(testCase.status)).toMatchObject({
        ok: false,
        responseStarted: true,
        error: {
          kind: testCase.kind,
          subkind: testCase.subkind,
          status: testCase.status,
          ...(testCase.retry ? { retryAfterSeconds: 7 } : {}),
        },
      });
      expect(requestCount, String(testCase.status)).toBe(1);
    }

    handler = (_req, res) => {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': new Date(Date.now() + 120_000).toUTCString() });
      res.end('{}');
    };
    const dateResult = await httpJson(request());
    expect(dateResult).toMatchObject({
      ok: false,
      error: { kind: 'rateLimit', retryAfterSeconds: 120 },
    });
  });

  it('caps response bodies and rejects oversized discovery responses', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(Buffer.alloc(256 * 1024 + 16, 0x20));
    };
    const result = await httpJson(
      request({ endpoint: endpoint('models'), operation: 'models', requestClass: 'discovery_local', serializedBody: undefined }),
    );
    expect(result).toMatchObject({
      ok: false,
      responseStarted: true,
      error: { kind: 'invalidResponse', subkind: 'tooLarge' },
    });
  });

  it('caps chunked responses at 1 MiB for default and models_remote requests', async () => {
    handler = (_req, res) => {
      res.on('error', () => {});
      res.writeHead(200, { 'Content-Type': 'application/json' });
      for (let index = 0; index < 17 && !res.destroyed; index += 1) {
        res.write(Buffer.alloc(64 * 1024, 0x20));
      }
      if (!res.destroyed) res.end();
    };
    const models = await httpJson(
      request({
        endpoint: endpoint('models'),
        operation: 'models',
        requestClass: 'models_remote',
        serializedBody: undefined,
      }),
    );
    expect(models).toMatchObject({
      ok: false,
      responseStarted: true,
      error: { kind: 'invalidResponse', subkind: 'tooLarge' },
    });
    const chat = await httpJson(request({ requestClass: 'docs_fix' }));
    expect(chat).toMatchObject({
      ok: false,
      responseStarted: true,
      error: { kind: 'invalidResponse', subkind: 'tooLarge' },
    });
    expect(requestCount).toBe(2);
  });

  it('clears timers and abort listeners on success, abort and timeout', async () => {
    const successController = new AbortController();
    const successClear = vi.fn();
    const successRemove = vi.spyOn(successController.signal, 'removeEventListener');
    const success = await httpJson(request({ signal: successController.signal }), {
      setTimeout: () => 55,
      clearTimeout: successClear,
    });
    expect(success.ok).toBe(true);
    expect(successClear).toHaveBeenCalledWith(55);
    expect(successRemove).toHaveBeenCalled();

    let received: () => void = () => {};
    const gotRequest = new Promise<void>((resolve) => {
      received = resolve;
    });
    handler = () => {
      received();
    };
    const abortController = new AbortController();
    const abortClear = vi.fn();
    const abortRemove = vi.spyOn(abortController.signal, 'removeEventListener');
    const aborted = httpJson(request({ signal: abortController.signal }), {
      setTimeout: () => 66,
      clearTimeout: abortClear,
    });
    await gotRequest;
    abortController.abort();
    await expect(aborted).resolves.toMatchObject({ ok: false, error: { kind: 'aborted' } });
    expect(abortClear).toHaveBeenCalledWith(66);
    expect(abortRemove).toHaveBeenCalled();

    let timeoutFn: (() => void) | undefined;
    const timeoutController = new AbortController();
    const timeoutClear = vi.fn();
    const timeoutRemove = vi.spyOn(timeoutController.signal, 'removeEventListener');
    const timedOut = httpJson(request({ signal: timeoutController.signal }), {
      now: () => 0,
      setTimeout: (fn) => {
        timeoutFn = fn;
        return 77;
      },
      clearTimeout: timeoutClear,
    });
    timeoutFn?.();
    await expect(timedOut).resolves.toMatchObject({ ok: false, error: { kind: 'timeout' } });
    expect(timeoutClear).toHaveBeenCalledWith(77);
    expect(timeoutRemove).toHaveBeenCalled();
  });

  it('classifies drops before and after response headers as network without retry', async () => {
    handler = (req) => {
      req.socket.destroy();
    };
    const before = await httpJson(request());
    expect(before).toMatchObject({
      ok: false,
      responseStarted: false,
      error: { kind: 'network', subkind: 'connectionReset' },
    });
    expect(requestCount).toBe(1);

    requestCount = 0;
    handler = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
      res.write('{"partial":');
      setTimeout(() => req.socket.destroy(), 5);
    };
    const after = await httpJson(request());
    expect(after.ok).toBe(false);
    if (!after.ok && 'error' in after) {
      expect(after.responseStarted).toBe(true);
      expect(after.error.kind).toBe('network');
      expect(['connectionReset', 'incompleteBody']).toContain(after.error.subkind);
    } else {
      throw new Error('expected network failure');
    }
    expect(requestCount).toBe(1);
  });

  it('sends builder serializedBody verbatim without reserialization', async () => {
    const connected = describeConnection({
      connectionId: 'verbatim',
      label: 'Verbatim',
      protocol: 'openaiChatCompletions',
      baseUrl: `http://127.0.0.1:${port}/`,
      model: 'm',
    });
    if (!connected.ok) throw new Error('descriptor failed');
    const built = buildChatRequest(connected.descriptor, {
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 7,
      temperature: 0.2,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const result = await httpJson({
      endpoint: built.endpoint,
      operation: 'chat',
      requestClass: 'docs_fix',
      serializedBody: built.serializedBody,
      auth: { kind: 'none' },
    });
    expect(result.ok).toBe(true);
    expect(lastBody.toString('utf8')).toBe(built.serializedBody);
  });

  it('enforces the deadline remainder and wall-clock timeout via injected scheduler', async () => {
    let scheduled: { fn: () => void; ms: number } | undefined;
    const deps: TransportDeps = {
      now: () => 1000,
      setTimeout: (fn, ms) => {
        scheduled = { fn, ms };
        return 1;
      },
      clearTimeout: () => {
        scheduled = undefined;
      },
    };
    handler = () => {
      // Не отвечаем: таймер транспорта должен прервать запрос.
    };
    const pending = httpJson(
      request({ requestClass: 'inline_auto', deadlineAt: 1300 }),
      deps,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(scheduled?.ms).toBe(300);
    scheduled?.fn();
    await expect(pending).resolves.toEqual({
      ok: false,
      error: { kind: 'timeout' },
      responseStarted: false,
    });
    expect(requestCount).toBe(1);

    requestCount = 0;
    scheduled = undefined;
    const expired = await httpJson(request({ deadlineAt: 1000 }), deps);
    expect(expired).toEqual({
      ok: false,
      error: { kind: 'timeout' },
      responseStarted: false,
    });
    expect(requestCount).toBe(0);
    expect(scheduled).toBeUndefined();

    requestCount = 0;
    scheduled = undefined;
    const discovery = httpJson(
      request({
        endpoint: endpoint('models'),
        operation: 'models',
        requestClass: 'discovery_local',
        serializedBody: undefined,
      }),
      deps,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(scheduled?.ms).toBe(1000);
    scheduled?.fn();
    await expect(discovery).resolves.toMatchObject({
      ok: false,
      error: { kind: 'timeout' },
    });
    expect(requestCount).toBe(1);
  });

  it('does not reset the wall-clock timeout when a response trickles in', async () => {
    let written: () => void = () => {};
    const firstChunk = new Promise<void>((resolve) => {
      written = resolve;
    });
    handler = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"a":');
      written();
      const timer = setTimeout(() => {
        if (!res.destroyed) res.write('1}');
      }, 1000);
      req.on('close', () => clearTimeout(timer));
    };
    let scheduled: { fn: () => void; ms: number } | undefined;
    const deps: TransportDeps = {
      now: () => 0,
      setTimeout: (fn, ms) => {
        scheduled = { fn, ms };
        return 1;
      },
      clearTimeout: () => {
        scheduled = undefined;
      },
    };
    const pending = httpJson(request({ requestClass: 'inline_auto' }), deps);
    await firstChunk;
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(scheduled?.ms).toBe(5000);
    scheduled?.fn();
    await expect(pending).resolves.toMatchObject({
      ok: false,
      responseStarted: true,
      error: { kind: 'timeout' },
    });
    expect(requestCount).toBe(1);
  });

  it('aborts in-flight requests and clears timers and listeners', async () => {
    let received: () => void = () => {};
    const gotRequest = new Promise<void>((resolve) => {
      received = resolve;
    });
    handler = () => {
      received();
    };
    const controller = new AbortController();
    const pending = httpJson(request({ signal: controller.signal }), {
      setTimeout: () => 1,
      clearTimeout: () => {},
    });
    await gotRequest;
    controller.abort();
    await expect(pending).resolves.toMatchObject({
      ok: false,
      responseStarted: false,
      error: { kind: 'aborted' },
    });
    expect(requestCount).toBe(1);
  });

  it('guards disabled TLS verification and proxy env without network', async () => {
    expect(isTlsDisabledEnv({ NODE_TLS_REJECT_UNAUTHORIZED: '0' })).toBe(true);
    expect(isTlsDisabledEnv({ NODE_TLS_REJECT_UNAUTHORIZED: ' false ' })).toBe(true);
    expect(isTlsDisabledEnv({ NODE_TLS_REJECT_UNAUTHORIZED: '' })).toBe(true);
    expect(isTlsDisabledEnv({ NODE_TLS_REJECT_UNAUTHORIZED: '1' })).toBe(false);
    expect(isTlsDisabledEnv({})).toBe(false);
    expect(isProxyEnvEnabled({ NODE_USE_ENV_PROXY: '1' }, [])).toBe(true);
    expect(isProxyEnvEnabled({ NODE_USE_ENV_PROXY: 'off' }, [])).toBe(false);
    expect(isProxyEnvEnabled({}, ['--use-env-proxy'])).toBe(true);
    expect(isProxyEnvEnabled({}, ['--use-env-proxy=1'])).toBe(true);

    savedEnv.NODE_TLS_REJECT_UNAUTHORIZED = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    await expect(httpJson(request())).resolves.toEqual({
      ok: false,
      error: { kind: 'tls', subkind: 'tlsDisabled' },
      responseStarted: false,
    });
    expect(requestCount).toBe(0);
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;

    savedEnv.NODE_USE_ENV_PROXY = process.env.NODE_USE_ENV_PROXY;
    process.env.NODE_USE_ENV_PROXY = '1';
    await expect(httpJson(request())).resolves.toEqual({
      ok: false,
      error: { kind: 'network', subkind: 'proxyUnsupported' },
      responseStarted: false,
    });
    expect(requestCount).toBe(0);
  });

  it('classifies a failed TLS handshake as tls before any response bytes', async () => {
    const profile: ConnectionProfile = {
      connectionId: 'tls-local',
      label: 'TLS local',
      protocol: 'openaiChatCompletions',
      baseUrl: `https://127.0.0.1:${port}/`,
      model: 'm',
    };
    const connection = describeConnection(profile);
    if (!connection.ok) throw new Error('descriptor failed');
    const resolved = resolveEndpoint(connection.descriptor, 'chat');
    if (!resolved.ok) throw new Error('endpoint failed');
    const result = await httpJson({
      endpoint: resolved.endpoint,
      operation: 'chat',
      requestClass: 'docs_fix',
      serializedBody: '{"a":1}',
      auth: { kind: 'none' },
    });
    expect(result).toEqual({
      ok: false,
      error: { kind: 'tls', subkind: 'certificate' },
      responseStarted: false,
    });
  });

  it('parses Retry-After and never leaks keys or response bodies in errors', async () => {
    expect(parseRetryAfter('12', 0)).toBe(12);
    expect(parseRetryAfter('99999', 0)).toBe(3600);
    expect(parseRetryAfter('-5', 0)).toBeUndefined();
    expect(parseRetryAfter('bogus', 0)).toBeUndefined();
    expect(parseRetryAfter(new Date(120_000).toUTCString(), 0)).toBe(120);

    handler = (_req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(jsonErrorBody());
    };
    const key = 'sk-placeholder-not-a-secret';
    const body = '{"hello":"private-payload"}';
    const result = await httpJson(
      request({ serializedBody: body, auth: { kind: 'bearer', key } }),
    );
    expect(result).toMatchObject({ ok: false, error: { kind: 'auth', status: 401 } });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(key);
    expect(serialized).not.toContain(body);
    expect(serialized).not.toContain('should-not-leak');
    expect(serialized).not.toContain('/chat/completions');
  });
});
