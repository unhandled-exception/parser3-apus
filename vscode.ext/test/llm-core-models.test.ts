import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectionProfile } from '@parser3-apus/llm-contract';
import { MAX_DISCOVERY_BODY, MAX_MODELS_LOCAL, MAX_MODELS_REMOTE } from '@parser3-apus/llm-contract';
import * as core from '../packages/extension/src/llm/core';
import {
  describeConnection,
  getLocalProbeSpecs,
  listRemoteModels,
  parseModelList,
  probeLocalModels,
  resolveEndpoint,
} from '../packages/extension/src/llm/core';
import { createLocalProbeSpec } from '../packages/extension/src/llm/core/models';
import { httpJson } from '../packages/extension/src/llm/core/transport';
import type { CoreTransport, HttpJsonRequest } from '../packages/extension/src/llm/core/transport';

let server: http.Server;
let port: number;
let requestCount = 0;
let lastAuthHeader: string | undefined;
let lastUrl = '';
let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requestCount += 1;
    lastAuthHeader = req.headers.authorization;
    lastUrl = req.url ?? '';
    handler(req, res);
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

function remoteEndpoint(requestClass = 'models_remote') {
  const profile: ConnectionProfile = {
    connectionId: 'remote-models',
    label: 'Remote models',
    protocol: 'openaiChatCompletions',
    baseUrl: `http://127.0.0.1:${port}/`,
    model: 'm',
  };
  const connection = describeConnection(profile);
  if (!connection.ok) throw new Error('descriptor failed');
  const resolved = resolveEndpoint(connection.descriptor, 'models');
  if (!resolved.ok) throw new Error('endpoint failed');
  return { endpoint: resolved.endpoint, requestClass };
}

describe('llm core: model lists and local discovery', () => {
  it('parses strict model lists with trimming, dedupe, filtering and truncation', () => {
    const openai = parseModelList('openai', {
      data: [
        { id: ' a ', extra: 1 },
        { id: 'a' },
        { id: '' },
        { id: 'bad\u0000id' },
        { id: 'x'.repeat(129) },
        { id: 42 },
        null,
        { id: 'b' },
      ],
      extra: true,
    });
    expect(openai).toEqual({
      ok: true,
      models: [{ id: 'a' }, { id: 'b' }],
      truncated: false,
    });
    const limited = parseModelList('openai', { data: [{ id: 'a' }, { id: 'b' }] }, 1);
    expect(limited).toEqual({ ok: true, models: [{ id: 'a' }], truncated: true });
    const ollama = parseModelList('ollama', {
      models: [{ name: 'a' }, { model: 'b' }, { name: 123, model: 'c' }, { name: 'a' }, { name: '  ' }],
    });
    expect(ollama).toEqual({
      ok: true,
      models: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      truncated: false,
    });
    for (const bad of [null, [], {}, { data: 'x' }]) {
      expect(parseModelList('openai', bad)).toMatchObject({
        ok: false,
        error: { kind: 'invalidResponse', subkind: 'unexpectedField' },
      });
    }
    expect(parseModelList('ollama', { models: {} })).toMatchObject({ ok: false });
    expect(parseModelList('openai', { data: [] }, 0)).toMatchObject({ ok: false });
  });

  it('maps local probe failures to per-runtime statuses without failing the whole call', async () => {
    const specs = [
      createLocalProbeSpec('ollama', 'http://127.0.0.1:19001/'),
      createLocalProbeSpec('lmStudio', 'http://127.0.0.1:19002/'),
      createLocalProbeSpec('llamaCpp', 'http://127.0.0.1:19003/'),
    ];
    const makeTransport = (
      byPort: Record<string, (req: HttpJsonRequest) => Awaited<ReturnType<CoreTransport>>>,
      seen: HttpJsonRequest[],
    ): CoreTransport => async (req) => {
      seen.push(req);
      const portPart = new URL(req.endpoint.url).port;
      return byPort[portPart]!(req);
    };
    const seen: HttpJsonRequest[] = [];
    const results = await probeLocalModels(
      makeTransport(
        {
          '19001': () => ({
            ok: true,
            status: 200,
            body: { models: [{ name: 'alpha' }, { name: 'beta' }] },
            rawBody: '',
            responseStarted: true,
          }),
          '19002': () => ({
            ok: false,
            error: { kind: 'invalidResponse', subkind: 'tooLarge' },
            responseStarted: true,
          }),
          '19003': () => ({
            ok: false,
            error: { kind: 'network', subkind: 'connect' },
            responseStarted: false,
          }),
        },
        seen,
      ),
      specs,
    );
    expect(results.ok).toBe(true);
    expect(results.results.map((item) => [item.runtime, item.status])).toEqual([
      ['ollama', 'ok'],
      ['lmStudio', 'tooLarge'],
      ['llamaCpp', 'unreachable'],
    ]);
    expect(results.results[0]).toMatchObject({
      models: [{ id: 'alpha' }, { id: 'beta' }],
      truncated: false,
    });
    expect(seen).toHaveLength(3);
    for (const request of seen) {
      expect(request.operation).toBe('models');
      expect(request.requestClass).toBe('discovery_local');
      expect(request.auth).toEqual({ kind: 'none' });
    }

    const statusSpecs = [19011, 19012, 19013, 19014].map((portNumber) =>
      createLocalProbeSpec('ollama', `http://127.0.0.1:${portNumber}/`),
    );
    const statusResults = await probeLocalModels(
      makeTransport(
        {
          '19011': () => ({ ok: false, error: { kind: 'timeout' }, responseStarted: false }),
          '19012': () => ({
            ok: false,
            error: { kind: 'invalidResponse', subkind: 'invalidJson' },
            responseStarted: true,
          }),
          '19013': () => ({
            ok: false,
            error: { kind: 'network', subkind: 'dns' },
            responseStarted: false,
          }),
          '19014': () => ({
            ok: true,
            status: 200,
            body: { unexpected: true },
            rawBody: '',
            responseStarted: true,
          }),
        },
        [],
      ),
      statusSpecs,
    );
    expect(statusResults.results.map((item) => item.status)).toEqual([
      'timeout',
      'invalidResponse',
      'network',
      'invalidResponse',
    ]);
  });

  it('probes loopback runtimes over real HTTP without Authorization and truncates at 50', async () => {
    const base = `http://127.0.0.1:${port}/`;
    const specs = [
      createLocalProbeSpec('ollama', base),
      createLocalProbeSpec('lmStudio', base),
    ];
    requestCount = 0;
    lastAuthHeader = 'unset';
    lastUrl = '';
    handler = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/tags') {
        const models = Array.from({ length: MAX_MODELS_LOCAL + 3 }, (_, index) => ({
          name: `qwen-${index}`,
        }));
        res.end(JSON.stringify({ models }));
      } else {
        res.end(JSON.stringify({ data: [{ id: 'local-model' }] }));
      }
    };
    const result = await probeLocalModels(httpJson, specs);
    expect(requestCount).toBe(2);
    expect(lastAuthHeader).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.results[0]).toMatchObject({
      runtime: 'ollama',
      status: 'ok',
      truncated: true,
    });
    expect(result.results[0]!.models).toHaveLength(MAX_MODELS_LOCAL);
    expect(result.results[1]).toMatchObject({
      runtime: 'lmStudio',
      status: 'ok',
      truncated: false,
      models: [{ id: 'local-model' }],
    });

    const specsDefault = getLocalProbeSpecs();
    expect(specsDefault).toHaveLength(3);
  });

  it('calls remote /models only with models endpoints and parses or classifies responses', async () => {
    const { endpoint } = remoteEndpoint();
    requestCount = 0;
    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const data = Array.from({ length: MAX_MODELS_REMOTE + 1 }, (_, index) => ({
        id: `model-${index}`,
      }));
      res.end(JSON.stringify({ data }));
    };
    const bearer = await listRemoteModels(httpJson, {
      endpoint,
      auth: { kind: 'bearer', key: 'remote-placeholder-key' },
    });
    expect(bearer).toMatchObject({ ok: true, truncated: true });
    if (bearer.ok) expect(bearer.models).toHaveLength(MAX_MODELS_REMOTE);
    expect(requestCount).toBe(1);
    expect(lastAuthHeader).toBe('Bearer remote-placeholder-key');
    expect(lastUrl).toBe('/models');
    const endpointUrlBefore = endpoint.url;

    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>not models</html>');
    };
    lastAuthHeader = 'unset';
    const html = await listRemoteModels(httpJson, { endpoint, auth: { kind: 'none' } });
    expect(html).toMatchObject({
      ok: false,
      responseStarted: true,
      error: { kind: 'invalidResponse' },
    });
    expect(lastAuthHeader).toBeUndefined();
    expect(lastUrl).toBe('/models');

    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ unexpected: true }));
    };
    const schema = await listRemoteModels(httpJson, { endpoint, auth: { kind: 'none' } });
    expect(schema).toMatchObject({
      ok: false,
      responseStarted: true,
      error: { kind: 'invalidResponse', subkind: 'unexpectedField' },
    });

    const { endpoint: chatEndpoint } = (() => {
      const profile: ConnectionProfile = {
        connectionId: 'remote-chat',
        label: 'Remote chat',
        protocol: 'openaiChatCompletions',
        baseUrl: `http://127.0.0.1:${port}/`,
        model: 'm',
      };
      const connection = describeConnection(profile);
      if (!connection.ok) throw new Error('descriptor failed');
      const resolved = resolveEndpoint(connection.descriptor, 'chat');
      if (!resolved.ok) throw new Error('endpoint failed');
      return { endpoint: resolved.endpoint };
    })();
    await expect(
      listRemoteModels(httpJson, { endpoint: chatEndpoint, auth: { kind: 'none' } }),
    ).resolves.toEqual({ ok: false, code: 'invalidRequest' });

    const fake: CoreTransport = async () => ({
      ok: true,
      status: 200,
      body: { data: [{ id: 'one' }] },
      rawBody: '',
      responseStarted: true,
    });
    const viaFake = await listRemoteModels(fake, {
      endpoint,
      auth: { kind: 'none' },
      requestClass: 'test_connection',
    });
    expect(viaFake).toEqual({ ok: true, models: [{ id: 'one' }], truncated: false });
    expect(endpoint.url).toBe(endpointUrlBefore);
    expect(new URL(endpoint.url).port).toBe(String(port));
    expect(lastUrl).toBe('/models');
  });

  it('keeps the core pure and does not expose httpJson from the public barrel', () => {
    expect('httpJson' in core).toBe(false);
    const coreDir = path.resolve(__dirname, '../packages/extension/src/llm/core');
    const files = fs.readdirSync(coreDir).filter((name) => name.endsWith('.ts'));
    for (const file of files) {
      const source = fs.readFileSync(path.join(coreDir, file), 'utf8');
      expect(source, file).not.toContain("from 'vscode'");
      expect(source, file).not.toContain('from "vscode"');
    }
    expect(MAX_DISCOVERY_BODY).toBe(256 * 1024);
    expect(MAX_MODELS_REMOTE).toBe(200);
    expect(MAX_MODELS_LOCAL).toBe(50);
  });
});
