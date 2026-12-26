import * as http from 'node:http';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionProfile, ContextItem } from '@parser3-apus/llm-contract';
import { createLlmGateway, deriveHostIdentity, deriveKeyId } from '../packages/extension/src/llm/gateway';
import type { GatewayHost, LlmGateway } from '../packages/extension/src/llm/gateway';
import type { IdentityInput } from '../packages/extension/src/llm/gateway/types';

interface TimerEntry {
  readonly id: number;
  readonly at: number;
  readonly fn: () => void;
}

class FakeHost implements GatewayHost {
  identity: IdentityInput = { hostname: 'test-host', username: 'tester', wslDistro: '' };
  platform: NodeJS.Platform = 'linux';
  trusted = true;
  readonly config = new Map<string, unknown>();
  readonly global = new Map<string, unknown>();
  readonly secretsMap = new Map<string, string>();
  readonly secretListeners = new Set<(key: string) => void>();
  readonly openDocs = new Map<string, number>();
  readonly channels = new Map<string, string[]>();
  readonly promptShows: (string | null)[] = [];
  readonly staticMessages: string[] = [];
  readonly roots: string[] = [];
  builtinHash: string | undefined;
  failGlobalState = false;
  failSecretStore = false;
  failSecretGet = false;
  randomValue = 0.5;
  nowValue = 1000;
  readonly fakeTimers: boolean;
  timers: TimerEntry[] = [];
  private timerSeq = 0;

  constructor(options: { fakeTimers?: boolean } = {}) {
    this.fakeTimers = options.fakeTimers === true;
  }

  now(): number {
    return this.fakeTimers ? this.nowValue : performance.now();
  }

  setTimeout(fn: () => void, ms: number): unknown {
    if (!this.fakeTimers) return setTimeout(fn, ms);
    const entry: TimerEntry = { id: ++this.timerSeq, at: this.nowValue + ms, fn };
    this.timers.push(entry);
    return entry.id;
  }

  clearTimeout(handle: unknown): void {
    if (!this.fakeTimers) {
      clearTimeout(handle as NodeJS.Timeout);
      return;
    }
    this.timers = this.timers.filter((entry) => entry.id !== handle);
  }

  advance(ms: number): void {
    this.nowValue += ms;
    const due = this.timers.filter((entry) => entry.at <= this.nowValue).sort((a, b) => a.at - b.at);
    this.timers = this.timers.filter((entry) => entry.at > this.nowValue);
    for (const entry of due) entry.fn();
  }

  random(): number {
    return this.randomValue;
  }

  isWorkspaceTrusted(): boolean {
    return this.trusted;
  }

  getGlobalSetting(key: string): unknown {
    return this.config.get(key);
  }

  async updateGlobalSettings(values: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(values)) this.config.set(key, value);
  }

  getWorkspaceRoots(): readonly string[] {
    return this.roots;
  }

  getOpenDocument(uri: string): { uri: string; version: number } | undefined {
    const version = this.openDocs.get(uri);
    return version === undefined ? undefined : { uri, version };
  }

  globalState = {
    get: <T>(key: string): T | undefined => this.global.get(key) as T | undefined,
    update: async (key: string, value: unknown): Promise<void> => {
      if (this.failGlobalState) throw new Error('storage down');
      this.global.set(key, value);
    },
  };

  secrets = {
    get: async (key: string): Promise<string | undefined> => {
      if (this.failSecretGet) throw new Error('secret read failed');
      return this.secretsMap.get(key);
    },
    store: async (key: string, value: string): Promise<void> => {
      if (this.failSecretStore) throw new Error('secret store failed');
      this.secretsMap.set(key, value);
    },
    delete: async (key: string): Promise<void> => {
      if (this.failSecretStore) throw new Error('secret delete failed');
      this.secretsMap.delete(key);
    },
    onDidChange: (listener: (key: string) => void): (() => void) => {
      this.secretListeners.add(listener);
      return () => this.secretListeners.delete(listener);
    },
  };

  emitSecretChange(key: string): void {
    for (const listener of [...this.secretListeners]) listener(key);
  }

  createOutputChannel(name: string): { appendLine(line: string): void; show(): void } {
    const lines: string[] = [];
    this.channels.set(name, lines);
    return { appendLine: (line) => lines.push(line), show: () => undefined };
  }

  showLastPrompt(content: string | null): boolean {
    this.promptShows.push(content);
    return content !== null;
  }

  showStaticMessage(text: string): void {
    this.staticMessages.push(text);
  }

  getBuiltinCatalogHash(): string | undefined {
    return this.builtinHash;
  }
}

const tmpDirs: string[] = [];
const servers: http.Server[] = [];

function tmpWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'p3-gw-')));
  tmpDirs.push(dir);
  return dir;
}

async function startServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    count: number,
    body: string,
  ) => void,
): Promise<{ port: number; count: () => number; headers: () => http.IncomingHttpHeaders }> {
  let requests = 0;
  let lastHeaders: http.IncomingHttpHeaders = {};
  const server = http.createServer((req, res) => {
    requests += 1;
    lastHeaders = req.headers;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => handler(req, res, requests, Buffer.concat(chunks).toString('utf8')));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  return { port: address.port, count: () => requests, headers: () => lastHeaders };
}

function localProfile(port: number, id = 'local-1'): ConnectionProfile {
  return {
    connectionId: id,
    label: 'Local gateway',
    protocol: 'openaiChatCompletions',
    baseUrl: `http://127.0.0.1:${port}/`,
    model: 'local-model',
  };
}

function fileItem(
  root: string,
  relative: string,
  overrides: Partial<ContextItem> = {},
): ContextItem {
  const fileUrl = pathToFileURL(path.join(root, relative)).href;
  return {
    id: 'sig',
    label: 'target_signature',
    source: 'workspace',
    uri: fileUrl,
    text: 'method foo()',
    category: 'current_code',
    ...overrides,
  } as ContextItem;
}

function setupWorkspace(host: FakeHost, relative = 'src/app.p'): { root: string; fileUrl: string; uri: string } {
  const root = tmpWorkspace();
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, relative), 'class A {}\n');
  host.roots.push(root);
  const fileUrl = pathToFileURL(path.join(root, relative)).href;
  host.openDocs.set(fileUrl, 1);
  return { root, fileUrl, uri: fileUrl };
}

const DOCS_SELECTION = {
  features: ['docs', 'inline_manual', 'inline_auto'] as const,
  operations: ['chat', 'models', 'testConnection'] as const,
  categories: ['current_code', 'semantic_context', 'file_paths'] as const,
};

async function grantEndpoint(
  gateway: LlmGateway,
  selection: Record<string, unknown> = DOCS_SELECTION,
): Promise<void> {
  const begun = gateway.beginConsent('endpoint', selection as never);
  if (!begun.ok) throw new Error(`begin failed: ${begun.code}`);
  const confirmed = await gateway.confirmConsent(begun.request);
  if (!confirmed.ok) throw new Error(`confirm failed: ${confirmed.code}`);
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('llm gateway: manifest, identity, settings and status', () => {
  it('declares limited untrusted workspaces, workspace extension kind and application-scoped settings', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../packages/extension/package.json'), 'utf8'),
    ) as {
      extensionKind?: string[];
      capabilities?: { untrustedWorkspaces?: { supported?: string; description?: string } };
      contributes?: { configuration?: { properties?: Record<string, Record<string, unknown>> } };
    };
    expect(manifest.extensionKind).toEqual(['workspace']);
    expect(manifest.capabilities?.untrustedWorkspaces?.supported).toBe('limited');
    const properties = manifest.contributes?.configuration?.properties ?? {};
    const expected: Record<string, { type: string; default: unknown }> = {
      'parser3-apus.llm.enabled': { type: 'boolean', default: false },
      'parser3-apus.llm.connections': { type: 'array', default: [] },
      'parser3-apus.llm.activeConnection': { type: 'string', default: '' },
      'parser3-apus.llm.language': { type: 'string', default: 'ru' },
      'parser3-apus.llm.exclude': { type: 'array', default: [] },
      'parser3-apus.inline.mode': { type: 'string', default: 'off' },
    };
    for (const [key, spec] of Object.entries(expected)) {
      expect(properties[key], key).toMatchObject({ ...spec, scope: 'application' });
      expect(typeof properties[key]!.description, key).toBe('string');
    }
    const connections = properties['parser3-apus.llm.connections'] as {
      items?: { properties?: Record<string, Record<string, unknown>> };
    };
    expect(connections.items?.properties?.reasoningEffort).toEqual({
      type: 'string',
      enum: ['none', 'low', 'medium', 'high'],
    });
    for (const setting of Object.values(properties)) {
      if (typeof setting === 'object' && 'description' in setting) {
        expect(String(setting.description)).toMatch(/^[\x20-\x7e]+$/);
      }
    }
  });

  it('derives local and remote host identities and connection-bound key ids deterministically', () => {
    const local = deriveHostIdentity({ hostname: 'h', username: 'u', wslDistro: '' });
    expect(local.hostKey).toBe('local');
    expect(local.hostLocation).toEqual({ kind: 'local' });
    const remote = deriveHostIdentity({
      remoteName: 'ssh-remote',
      hostname: 'secret-host',
      username: 'alice',
      wslDistro: 'Ubuntu',
    });
    expect(remote.hostKey).toMatch(/^remote:ssh-remote:[0-9a-f]{64}$/);
    expect(remote.hostLocation).toMatchObject({ kind: 'remote', remoteName: 'ssh-remote' });
    expect(JSON.stringify(remote.hostLocation)).not.toContain('secret-host');
    expect(JSON.stringify(remote.hostLocation)).not.toContain('alice');
    const same = deriveHostIdentity({
      remoteName: 'ssh-remote',
      hostname: 'secret-host',
      username: 'alice',
      wslDistro: 'Ubuntu',
    });
    expect(same.hostKey).toBe(remote.hostKey);
    const changed = deriveHostIdentity({
      remoteName: 'ssh-remote',
      hostname: 'other-host',
      username: 'alice',
      wslDistro: 'Ubuntu',
    });
    expect(changed.hostKey).not.toBe(remote.hostKey);
    const keyA = deriveKeyId('local', 'conn-a', 'openaiChatCompletions', 'https://api.example/');
    const keyB = deriveKeyId('local', 'conn-b', 'openaiChatCompletions', 'https://api.example/');
    expect(keyA).toMatch(/^parser3-apus\.llm\.key\.v1\.[0-9a-f]{64}$/);
    expect(keyA).not.toBe(keyB);
  });

  it('supports fresh install enable without consent and validates settings patches fail-closed', async () => {
    const host = new FakeHost();
    const gateway = createLlmGateway(host);
    expect(gateway.getStatus()).toMatchObject({
      enabled: false,
      trusted: true,
      configured: false,
      modelEmpty: true,
      consent: { endpoint: false, inlineAuto: false, localDiscovery: false },
    });
    const enabled = await gateway.updateSettings({ enabled: true });
    expect(enabled).toMatchObject({ ok: true, status: { enabled: true, configured: false } });
    expect(host.config.get('parser3-apus.llm.enabled')).toBe(true);
    expect(await gateway.updateSettings({ connections: [{ broken: true }] as never })).toEqual({
      ok: false,
      code: 'configError',
    });
    const invalidReasoning = { ...localProfile(1234), reasoningEffort: 'max' };
    expect(
      await gateway.updateSettings({
        connections: [invalidReasoning as never],
        activeConnection: invalidReasoning.connectionId,
      }),
    ).toEqual({ ok: false, code: 'configError' });
    expect(await gateway.updateSettings({ language: 'de' as never })).toEqual({
      ok: false,
      code: 'configError',
    });
    expect(await gateway.updateSettings({ exclude: ['!secret'] })).toEqual({
      ok: false,
      code: 'configError',
    });
    expect(await gateway.updateSettings({ inlineMode: 'sometimes' as never })).toEqual({
      ok: false,
      code: 'configError',
    });
    host.trusted = false;
    gateway.recheckState();
    expect(await gateway.updateSettings({ enabled: false })).toEqual({
      ok: false,
      code: 'untrusted',
    });
    expect(gateway.getStatus().trusted).toBe(false);
  });

  it('reads settings from global values only and reports profile connection errors', () => {
    const host = new FakeHost();
    const gateway = createLlmGateway(host);
    host.config.set('parser3-apus.llm.language', null);
    host.config.set('parser3-apus.inline.mode', 'bad');
    host.config.set('parser3-apus.llm.connections', [{ broken: true }]);
    host.config.set('parser3-apus.llm.exclude', ['../x']);
    const status = gateway.recheckState();
    expect(status.configError?.code).toBe('connectionInvalid');
    expect(status.inlineMode).toBe('off');
    expect(gateway.readSettings().language).toBe('ru');

    host.config.set('parser3-apus.llm.connections', [localProfile(1234)]);
    host.config.set('parser3-apus.llm.activeConnection', 'missing');
    expect(gateway.recheckState().configError?.code).toBe('activeConnectionInvalid');

    host.config.set('parser3-apus.llm.activeConnection', 'local-1');
    host.config.set('parser3-apus.llm.connections', [localProfile(1234), localProfile(1235, 'local-2')]);
    host.config.set('parser3-apus.llm.exclude', []);
    host.openDocs.clear();
    const ok = gateway.recheckState();
    expect(ok.configError).toBeUndefined();
    expect(ok.serviceBase).toBe('http://127.0.0.1:1234/');
    expect(ok.modelEmpty).toBe(false);
    expect(ok.keyRequired).toBe(false);
  });
});

describe('llm gateway: consent and keys', () => {
  it('creates frozen consent requests, rejects tampering and stale epochs, and writes summaries', async () => {
    const host = new FakeHost();
    const gateway = createLlmGateway(host);
    const profile = localProfile(4555);
    await gateway.updateSettings({ connections: [profile], activeConnection: profile.connectionId });

    const begun = gateway.beginConsent('endpoint', DOCS_SELECTION as never);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(Object.isFrozen(begun.request)).toBe(true);
    expect(Object.isFrozen(begun.request.descriptor)).toBe(true);
    expect(begun.request.descriptor.kind).toBe('endpoint');
    expect(
      (begun.request.descriptor as { allowedOperations: unknown[] }).allowedOperations.length,
    ).toBe(3);

    const tampered = {
      requestId: begun.request.requestId,
      descriptor: {
        ...(begun.request.descriptor as object),
        allowedFeatures: ['fix'],
      },
    } as never;
    expect(await gateway.confirmConsent(tampered)).toEqual({ ok: false, code: 'consentStale' });

    gateway.cancelConsent(begun.request);
    expect(await gateway.confirmConsent(begun.request)).toEqual({ ok: false, code: 'consentStale' });

    const stale = gateway.beginConsent('endpoint', DOCS_SELECTION as never);
    expect(stale.ok).toBe(true);
    if (!stale.ok) return;
    await gateway.updateSettings({ model: 'other-model' });
    expect(await gateway.confirmConsent(stale.request)).toEqual({ ok: false, code: 'consentStale' });

    const fresh = gateway.beginConsent('endpoint', DOCS_SELECTION as never);
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(await gateway.confirmConsent(fresh.request)).toEqual({ ok: true });
    expect(gateway.getStatus().consent.endpoint).toBe(true);
    expect(gateway.getConsentSummary()).toMatchObject({
      ok: true,
      summary: { endpoint: { serviceBase: 'http://127.0.0.1:4555/' } },
    });

    expect(await gateway.beginConsent('endpoint', { features: [], operations: [], categories: [] } as never)).toEqual({
      ok: false,
      code: 'invalidConsentSelection',
    });
    expect(await gateway.beginConsent('endpoint', { ...DOCS_SELECTION, categories: ['current_code'] } as never)).toEqual({
      ok: false,
      code: 'categoryNotAllowed',
    });
    expect(await gateway.beginConsent('localDiscovery', {} as never)).toMatchObject({ ok: true });
    expect(await gateway.beginConsent('localDiscovery', { features: ['docs'] } as never)).toEqual({
      ok: false,
      code: 'invalidConsentSelection',
    });

    host.trusted = false;
    gateway.recheckState();
    expect(await gateway.beginConsent('endpoint', DOCS_SELECTION as never)).toEqual({
      ok: false,
      code: 'untrusted',
    });
  });

  it('revokes consent scopes atomically and keeps sticky storage errors until a successful retry', async () => {
    const host = new FakeHost();
    const gateway = createLlmGateway(host);
    const profile = localProfile(4556);
    await gateway.updateSettings({ connections: [profile], activeConnection: profile.connectionId });
    await grantEndpoint(gateway, undefined);
    const auto = gateway.beginConsent('inlineAuto', {
      operations: ['chat'],
      categories: ['current_code', 'semantic_context'],
    } as never);
    expect(auto.ok).toBe(true);
    if (auto.ok) expect(await gateway.confirmConsent(auto.request)).toEqual({ ok: true });
    const local = gateway.beginConsent('localDiscovery', {} as never);
    if (local.ok) expect(await gateway.confirmConsent(local.request)).toEqual({ ok: true });
    expect(gateway.getStatus().consent).toEqual({ endpoint: true, inlineAuto: true, localDiscovery: true });

    host.failGlobalState = true;
    const failedRevoke = await gateway.revokeLLMConsent();
    expect(failedRevoke).toEqual({ ok: false, code: 'consentStoreUnavailable' });
    const status = gateway.getStatus();
    expect(status.storageErrors?.consentStoreUnavailable).toBe(true);
    expect(status.consent.endpoint).toBe(true);
    expect(gateway.beginConsent('endpoint', DOCS_SELECTION as never)).toEqual({
      ok: false,
      code: 'consentStoreUnavailable',
    });

    host.failGlobalState = false;
    expect(await gateway.revokeLLMConsent()).toEqual({ ok: true, changed: true });
    expect(gateway.getStatus().storageErrors?.consentStoreUnavailable).toBeUndefined();
    expect(gateway.getStatus().consent).toEqual({ endpoint: false, inlineAuto: false, localDiscovery: true });
    expect(gateway.readSettings().inlineMode).toBe('off');
    expect(await gateway.revokeLocalDiscoveryConsent()).toEqual({ ok: true, changed: true });
    expect(gateway.getStatus().consent.localDiscovery).toBe(false);
  });

  it('fails closed when the consent store becomes corrupted and computes effective inline mode consistently', async () => {
    const host = new FakeHost();
    const gateway = createLlmGateway(host);
    const profile = localProfile(4560);
    await gateway.updateSettings({
      connections: [profile],
      activeConnection: profile.connectionId,
      enabled: true,
      inlineMode: 'auto',
    });
    await grantEndpoint(gateway, {
      features: ['inline_auto'],
      operations: ['chat'],
      categories: ['current_code', 'semantic_context'],
    });
    expect(gateway.getStatus().effectiveInlineMode).toBe('off');
    const auto = gateway.beginConsent('inlineAuto', {
      operations: ['chat'],
      categories: ['current_code', 'semantic_context'],
    } as never);
    if (auto.ok) expect(await gateway.confirmConsent(auto.request)).toEqual({ ok: true });
    expect(gateway.getStatus().effectiveInlineMode).toBe('auto');

    const identity = deriveHostIdentity(host.identity);
    host.global.set(identity.consentStoreKey, { schemaVersion: 1, endpoints: 'bad' });
    const status = gateway.recheckState();
    expect(status.consent.endpoint).toBe(false);
    expect(status.consent.inlineAuto).toBe(false);
  });

  it('validates keys, stores them in SecretStorage with a non-secret index, and handles external changes', async () => {
    const host = new FakeHost();
    const gateway = createLlmGateway(host);
    const profile: ConnectionProfile = {
      connectionId: 'ds',
      label: 'DeepSeek',
      protocol: 'openaiChatCompletions',
      preset: 'deepseek',
      baseUrl: '',
      model: 'deepseek-chat',
    };
    await gateway.updateSettings({ connections: [profile], activeConnection: 'ds' });
    const keys = gateway.manageKeys();
    expect(keys.validateKey('valid-placeholder-key')).toEqual({ ok: true });
    expect(keys.validateKey('bad key')).toEqual({ ok: false, code: 'keyInvalid' });
    expect(keys.validateKey('')).toEqual({ ok: false, code: 'keyInvalid' });
    expect(gateway.getStatus()).toMatchObject({ keyRequired: true, keyPresent: false });

    host.trusted = false;
    gateway.recheckState();
    expect(await keys.setKey('valid-placeholder-key')).toEqual({ ok: false, code: 'untrusted' });
    host.trusted = true;
    gateway.recheckState();

    expect(await keys.setKey('valid-placeholder-key')).toEqual({ ok: true });
    expect(gateway.getStatus().keyPresent).toBe(true);
    const listed = keys.listKnownKeys();
    expect(listed).toMatchObject({ ok: true });
    if (listed.ok) {
      expect(listed.keys).toHaveLength(1);
      expect(listed.keys[0]!.isCurrent).toBe(true);
      expect(listed.keys[0]!.origin).toBe('https://api.deepseek.com');
    }
    const keyId = listed.ok ? listed.keys[0]!.keyId : '';
    const beforeEpoch = gateway.getStatus().epoch;
    host.emitSecretChange(keyId);
    expect(gateway.getStatus().epoch).toBe(beforeEpoch);

    host.emitSecretChange(keyId);
    expect(gateway.getStatus().epoch).toBe(beforeEpoch + 1);

    host.secretsMap.delete(keyId);
    host.emitSecretChange(keyId);
    await vi.waitFor(() => expect(gateway.getStatus().keyPresent).toBe(false));
    expect(await keys.removeKey('bad-id')).toEqual({ ok: false, code: 'keyIdInvalid' });
    expect(await keys.removeKey(keyId)).toEqual({ ok: true });
    expect(gateway.getStatus().keyPresent).toBe(false);
    host.failSecretStore = true;
    expect(await keys.setKey('valid-placeholder-key')).toEqual({ ok: false, code: 'keyStoreUnavailable' });
    expect(gateway.getStatus().storageErrors?.keyStoreUnavailable).toBe(true);
  });
});

describe('llm gateway: egress, context and send pipeline', () => {
  it('filters context items through egress rules and exposes metadata without text', async () => {
    const host = new FakeHost();
    host.builtinHash = 'a'.repeat(64);
    const gateway = createLlmGateway(host);
    const { root, fileUrl } = setupWorkspace(host);
    const profile = localProfile(4557);
    await gateway.updateSettings({ connections: [profile], activeConnection: profile.connectionId });
    await grantEndpoint(gateway);

    const valid = fileItem(root, 'src/app.p', { text: 'target body' });
    const builtin: ContextItem = {
      id: 'cat',
      label: 'catalog_fact',
      source: 'catalogBuiltin',
      uri: 'parser3-apus-catalog://builtin',
      assetHash: host.builtinHash,
      text: 'class fact',
      category: 'semantic_context',
    } as ContextItem;
    const prepared = gateway.prepareContext(
      'docs',
      { uri: fileUrl, version: 1 },
      [valid, builtin],
      {},
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(gateway.preparedItems(prepared.handle)).toEqual([
      { id: 'sig', label: 'target_signature', category: 'current_code' },
      { id: 'cat', label: 'catalog_fact', category: 'semantic_context' },
    ]);
    expect(JSON.stringify(gateway.preparedItems(prepared.handle))).not.toContain('target body');
    expect(gateway.preparedItems({} as never)).toEqual([]);

    const missingRequired = gateway.prepareContext(
      'docs',
      { uri: fileUrl, version: 1 },
      [valid],
      { target_docs: true },
    );
    expect(missingRequired).toMatchObject({ ok: false, code: 'requiredItemMissing' });

    const outside = fileItem(root, 'src/app.p', {
      uri: pathToFileURL(path.join(root, '..', 'outside.p')).href,
    });
    expect(gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [outside])).toMatchObject({
      ok: false,
      code: 'sourceNotAllowed',
    });

    const wrongLabel = fileItem(root, 'src/app.p', { label: 'diagnostic', category: 'current_code' });
    const wrongLabelPrepared = gateway.prepareContext(
      'docs',
      { uri: fileUrl, version: 1 },
      [valid, wrongLabel],
    );
    expect(wrongLabelPrepared.ok).toBe(true);

    fs.writeFileSync(path.join(root, '.gitignore'), 'src/ignored.p\n');
    fs.writeFileSync(path.join(root, 'src/ignored.p'), 'x\n');
    const ignored = fileItem(root, 'src/ignored.p');
    expect(gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [ignored])).toMatchObject({
      ok: false,
      code: 'sourceNotAllowed',
    });

    fs.writeFileSync(path.join(root, 'src/.env'), 'SECRET=1\n');
    const sensitive = fileItem(root, 'src/.env');
    expect(gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [sensitive])).toMatchObject({
      ok: false,
      code: 'sourceNotAllowed',
    });

    const wrongPathText = fileItem(root, 'src/app.p', {
      label: 'file_path',
      category: 'file_paths',
      text: '/etc/passwd',
    });
    expect(gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [wrongPathText])).toMatchObject({
      ok: false,
      code: 'sourceNotAllowed',
    });

    host.openDocs.set(fileUrl, 2);
    expect(gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [valid])).toEqual({
      ok: false,
      code: 'sourceNotAllowed',
    });
  });

  it('sends chat requests, scans secrets, enforces send limits and issues one-use operation tokens', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        }),
      );
    });
    const host = new FakeHost();
    const gateway = createLlmGateway(host);
    const { root, fileUrl } = setupWorkspace(host);
    const profile = localProfile(server.port);
    await gateway.updateSettings({ connections: [profile], activeConnection: profile.connectionId, enabled: true });
    await grantEndpoint(gateway);
    const item = fileItem(root, 'src/app.p', { text: 'method body' });
    const prepared = gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [item]);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const parts = {
      messages: [{ role: 'user' as const, parts: [{ kind: 'item' as const, id: 'sig' }] }],
    };
    const first = await gateway.sendChat(prepared.handle, parts);
    expect(first).toMatchObject({
      ok: true,
      text: 'answer',
      usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
    });
    if (!first.ok) return;
    expect(first.operationToken).toBeTruthy();
    expect(server.count()).toBe(1);
    expect(host.promptShows.at(-1)).toContain('method body');
    expect(gateway.peekOperation(first.operationToken!)).toBe(true);

    const second = await gateway.sendChat(prepared.handle, parts);
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(first.operationToken).toBeTruthy();
      expect(gateway.peekOperation(first.operationToken!)).toBe(false);
      expect(gateway.consumeOperation(second.operationToken!, { uri: fileUrl, version: 1 })).toEqual({ ok: true });
      expect(gateway.consumeOperation(second.operationToken!, { uri: fileUrl, version: 1 })).toEqual({
        ok: false,
        code: 'operationInvalid',
      });
    }
    const third = await gateway.sendChat(prepared.handle, parts);
    expect(third).toEqual({ ok: false, code: 'limitExceeded' });
    expect(server.count()).toBe(2);

    const preparedBad = gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [item]);
    if (!preparedBad.ok) throw new Error('prepare failed');
    const badRef = await gateway.sendChat(preparedBad.handle, {
      messages: [{ role: 'user', parts: [{ kind: 'item', id: 'missing' }] }],
    });
    expect(badRef).toEqual({ ok: false, code: 'operationInvalid' });
    const systemItem = await gateway.sendChat(preparedBad.handle, {
      messages: [{ role: 'system', parts: [{ kind: 'item', id: 'sig' }] }],
    });
    expect(systemItem).toEqual({ ok: false, code: 'configError' });

    const blocked = await gateway.sendChat(preparedBad.handle, {
      messages: [
        {
          role: 'user',
          parts: [{ kind: 'static', text: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----' }],
        },
      ],
    });
    expect(blocked).toEqual({ ok: false, code: 'secretDetected' });
    expect(server.count()).toBe(2);
  });

  it('passes reasoning_effort from the active profile and defaults Ollama to none', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = await startServer((_req, res, _count, body) => {
      bodies.push(JSON.parse(body) as Record<string, unknown>);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
    });
    const cases: Array<{ profile: ConnectionProfile; expected: string | undefined }> = [
      {
        profile: { ...localProfile(server.port, 'explicit'), reasoningEffort: 'high' },
        expected: 'high',
      },
      {
        profile: {
          connectionId: 'ollama-1',
          label: 'Ollama',
          protocol: 'openaiChatCompletions',
          preset: 'ollama',
          baseUrl: `http://127.0.0.1:${server.port}/`,
          model: 'qwen2.5-coder:7b',
        },
        expected: 'none',
      },
      {
        profile: localProfile(server.port, 'plain'),
        expected: undefined,
      },
    ];
    for (const entry of cases) {
      const host = new FakeHost();
      const gateway = createLlmGateway(host);
      const { root, fileUrl } = setupWorkspace(host);
      await gateway.updateSettings({
        connections: [entry.profile],
        activeConnection: entry.profile.connectionId,
        enabled: true,
      });
      await grantEndpoint(gateway);
      const prepared = gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [
        fileItem(root, 'src/app.p'),
      ]);
      if (!prepared.ok) throw new Error('prepare failed');
      const result = await gateway.sendChat(prepared.handle, {
        messages: [{ role: 'user', parts: [{ kind: 'static', text: 'hi' }] }],
      });
      expect(result, entry.profile.connectionId).toMatchObject({ ok: true, text: 'ok' });
    }
    expect(bodies).toHaveLength(3);
    expect(bodies[0]!.reasoning_effort).toBe('high');
    expect(bodies[0]!.thinking).toBeUndefined();
    expect(bodies[1]!.reasoning_effort).toBe('none');
    expect(bodies[1]!.thinking).toBeUndefined();
    expect(bodies[2]!.reasoning_effort).toBeUndefined();
    expect(bodies[2]!.thinking).toBeUndefined();
  });

  it('retries one transient failure within the deadline and does not retry 429 or mid-response drops', async () => {
    let mode = 'fail-once';
    let calls = 0;
    const server = await startServer((_req, res) => {
      calls += 1;
      if (mode === 'fail-once' && calls === 1) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      if (mode === 'always-503') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      if (mode === 'rate-limited') {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '7' });
        res.end('{}');
        return;
      }
      if (mode === 'drop-mid') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
        res.write('{"partial":');
        setTimeout(() => res.socket?.destroy(), 10);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
    });
    const host = new FakeHost({ fakeTimers: true });
    const gateway = createLlmGateway(host);
    const { root, fileUrl } = setupWorkspace(host);
    const profile = localProfile(server.port);
    await gateway.updateSettings({ connections: [profile], activeConnection: profile.connectionId, enabled: true });
    await grantEndpoint(gateway);
    const prepared = gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [
      fileItem(root, 'src/app.p'),
    ]);
    if (!prepared.ok) throw new Error('prepare failed');
    const parts = { messages: [{ role: 'user' as const, parts: [{ kind: 'static' as const, text: 'hi' }] }] };
    const pending = gateway.sendChat(prepared.handle, parts);
    await vi.waitFor(() => expect(host.timers.length).toBeGreaterThan(0));
    host.advance(1000);
    await expect(pending).resolves.toMatchObject({ ok: true, text: 'ok' });
    expect(server.count()).toBe(2);
    expect(host.channels.get('Parser3 APUS: LLM')?.join('\n')).toContain('llm_retry');

    mode = 'rate-limited';
    const preparedLimit = gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [
      fileItem(root, 'src/app.p'),
    ]);
    if (!preparedLimit.ok) throw new Error('prepare failed');
    const limited = await gateway.sendChat(preparedLimit.handle, parts);
    expect(limited).toMatchObject({ ok: false, code: 'rateLimited', retryAfterSeconds: 7 });
    expect(server.count()).toBe(3);

    mode = 'drop-mid';
    await gateway.updateSettings({ enabled: false });
    await gateway.updateSettings({ enabled: true });
    const preparedDrop = gateway.prepareContext('docs', { uri: fileUrl, version: 1 }, [
      fileItem(root, 'src/app.p'),
    ]);
    if (!preparedDrop.ok) throw new Error('prepare failed');
    const dropped = await gateway.sendChat(preparedDrop.handle, parts);
    expect(dropped).toMatchObject({
      ok: false,
      code: 'endpointError',
      kind: 'network',
    });
    expect(['connectionReset', 'incompleteBody']).toContain(
      (dropped as { subkind?: string }).subkind,
    );
    expect(server.count()).toBe(4);
  });

  it('authorizes models and test connection only by matching consent grants', async () => {
    let body = '[{"id":"model-a"},{"id":"model-b"}]';
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body === '' ? '{}' : `{"data":${body}}`);
    });
    const host = new FakeHost();
    const gateway = createLlmGateway(host);
    const { fileUrl } = setupWorkspace(host);
    const profile = localProfile(server.port);
    await gateway.updateSettings({ connections: [profile], activeConnection: profile.connectionId, enabled: true });
    await grantEndpoint(gateway, {
      features: ['docs'],
      operations: ['models', 'testConnection'],
      categories: ['current_code', 'semantic_context'],
    });
    const models = await gateway.sendModels();
    expect(models).toEqual({
      ok: true,
      models: [{ id: 'model-a' }, { id: 'model-b' }],
      truncated: false,
    });
    const tested = await gateway.testConnection();
    expect(tested).toEqual({ ok: true, mode: 'get-models' });

    const noGrantProfile = localProfile(server.port, 'no-grant');
    await gateway.updateSettings({
      connections: [noGrantProfile],
      activeConnection: noGrantProfile.connectionId,
    });
    expect(await gateway.sendModels()).toEqual({ ok: false, code: 'consentRequired' });
    expect(await gateway.testConnection()).toEqual({ ok: false, code: 'consentRequired' });
    expect(await gateway.probeLocal()).toEqual({ ok: false, code: 'consentRequired' });
    expect(fileUrl).toBeTruthy();
  });

  it('keeps logs lazy and metadata-only, hides Last Prompt in Restricted Mode and preserves epoch on clearEphemeral', async () => {
    const host = new FakeHost();
    const gateway = createLlmGateway(host);
    expect(host.channels.size).toBe(0);
    gateway.showLlmLog();
    expect(host.channels.size).toBe(1);
    gateway.reportEvent({
      event: 'llm_request',
      feature: 'docs',
      status: 'ok',
      code: 'none',
      durationMs: 10,
      tokenCounts: { input: 1, output: 2, total: 3 },
      extra: 'not allowed',
    } as never);
    gateway.reportEvent({
      event: 'llm_request',
      feature: 'docs',
      durationMs: Number.NaN,
      tokenCounts: { input: -1 },
    } as never);
    gateway.reportEvent({ event: 'bad', feature: 'docs' } as never);
    const lines = host.channels.get('Parser3 APUS: LLM') ?? [];
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      feature: 'docs',
      status: 'ok',
      durationMs: 10,
      tokenCounts: { input: 1, output: 2, total: 3 },
    });
    expect(lines.join('\n')).not.toContain('not allowed');
    expect(gateway.validateModel('')).toEqual({ ok: false, code: 'modelRequired' });
    expect(gateway.validateModel('bad\u0000')).toEqual({ ok: false, code: 'modelInvalid' });
    expect(gateway.validateModel('model-x')).toEqual({ ok: true });

    expect(gateway.showLastPrompt()).toEqual({ opened: false });
    expect(host.promptShows).toHaveLength(0);
    expect(host.staticMessages.length).toBeGreaterThan(0);

    const epoch = gateway.getStatus().epoch;
    const changes: Array<{ epoch: number; cause: string; revision: number }> = [];
    gateway.onStateChange((change) => changes.push(change));
    gateway.clearEphemeral();
    expect(gateway.getStatus().epoch).toBe(epoch);
    expect(changes.at(-1)?.cause).toBe('ephemeralCleared');

    host.trusted = false;
    const status = gateway.recheckState();
    expect(status.trusted).toBe(false);
    expect(status.epoch).toBeGreaterThan(epoch);
    expect(gateway.showLastPrompt()).toEqual({ opened: false });
    expect(host.staticMessages.length).toBeGreaterThan(1);
  });

  it('sends verified FIM requests only from inline label refs and consumes the single FIM attempt', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ response: 'return 1', done: true, done_reason: 'stop' }));
    });
    const host = new FakeHost();
    const profile: ConnectionProfile = {
      connectionId: 'ollama-local',
      label: 'Ollama',
      protocol: 'openaiChatCompletions',
      preset: 'ollama',
      baseUrl: `http://127.0.0.1:${server.port}/`,
      model: 'qwen2.5-coder:7b',
    };
    const allowlist = [
      {
        connectionId: profile.connectionId,
        protocol: profile.protocol,
        serviceBase: `http://127.0.0.1:${server.port}/`,
        model: profile.model,
        mode: 'ollama-qwen-suffix' as const,
      },
    ];
    const gateway = createLlmGateway(host, { fimAllowlist: allowlist });
    const { root, fileUrl } = setupWorkspace(host);
    await gateway.updateSettings({ connections: [profile], activeConnection: profile.connectionId, enabled: true });
    await grantEndpoint(gateway, {
      features: ['inline_manual'],
      operations: ['chat', 'fim'],
      categories: ['current_code', 'semantic_context'],
    });
    const items: ContextItem[] = [
      fileItem(root, 'src/app.p', { id: 'prefix', label: 'inline_prefix', text: 'function ' }),
      fileItem(root, 'src/app.p', { id: 'suffix', label: 'inline_suffix', text: ' end' }),
      fileItem(root, 'src/app.p', { id: 'scope', label: 'inline_scope', text: 'class A' }),
    ];
    const prepared = gateway.prepareContext('inline_manual', { uri: fileUrl, version: 1 }, items);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(gateway.getFimCapability('openaiCompatible', 'qwen2.5-coder:7b')).toEqual({
      kind: 'fim',
      mode: 'ollama-qwen-suffix',
      verified: true,
    });
    const result = await gateway.sendFim(
      prepared.handle,
      {
        prompt: [{ kind: 'item', id: 'prefix' }],
        suffix: [{ kind: 'item', id: 'suffix' }],
      },
      'ollama-qwen-suffix',
    );
    expect(result).toEqual({ ok: true, text: 'return 1' });
    const second = await gateway.sendFim(
      prepared.handle,
      { prompt: [{ kind: 'item', id: 'prefix' }], suffix: [] },
      'ollama-qwen-suffix',
    );
    expect(second).toEqual({ ok: false, code: 'limitExceeded' });

    const wrongPrepared = gateway.prepareContext('inline_manual', { uri: fileUrl, version: 1 }, [
      ...items,
    ]);
    if (!wrongPrepared.ok) throw new Error('prepare failed');
    const wrongLabel = await gateway.sendFim(
      wrongPrepared.handle,
      { prompt: [{ kind: 'item', id: 'scope' }], suffix: [] },
      'ollama-qwen-suffix',
    );
    expect(wrongLabel).toEqual({ ok: false, code: 'notEligible' });
  });

  it('keeps consent per workspace and connection, deletes profile keys, and resets consent on key change', async () => {
    const host = new FakeHost();
    const gateway = createLlmGateway(host);
    const { root } = setupWorkspace(host);
    const profileA = localProfile(4558, 'conn-a');
    const profileB = localProfile(4559, 'conn-b');
    await gateway.updateSettings({
      connections: [profileA, profileB],
      activeConnection: 'conn-a',
      enabled: true,
    });
    await grantEndpoint(gateway);
    expect(gateway.getStatus().consent.endpoint).toBe(true);

    await gateway.updateSettings({ activeConnection: 'conn-b' });
    expect(gateway.getStatus().consent.endpoint).toBe(false);
    await grantEndpoint(gateway);
    expect(gateway.getStatus().consent.endpoint).toBe(true);
    await gateway.updateSettings({ activeConnection: 'conn-a' });
    expect(gateway.getStatus().consent.endpoint).toBe(true);
    await gateway.updateSettings({ activeConnection: 'conn-b' });
    expect(gateway.getStatus().consent.endpoint).toBe(true);

    const rootB = tmpWorkspace();
    host.roots.splice(0, host.roots.length, rootB);
    expect(gateway.getStatus().consent.endpoint).toBe(false);
    await grantEndpoint(gateway);
    expect(gateway.getStatus().consent.endpoint).toBe(true);
    host.roots.splice(0, host.roots.length, root);
    expect(await gateway.revokeLLMConsent()).toEqual({ ok: true, changed: true });
    expect(gateway.getStatus().consent.endpoint).toBe(false);
    host.roots.splice(0, host.roots.length, rootB);
    expect(gateway.getStatus().consent.endpoint).toBe(true);

    host.roots.splice(0, host.roots.length, root);
    const keys = gateway.manageKeys();
    expect(await keys.setKey('valid-placeholder-key')).toEqual({ ok: true });
    await gateway.updateSettings({ activeConnection: 'conn-b' });
    await grantEndpoint(gateway);
    const epochBefore = gateway.getStatus().epoch;
    expect(await keys.setKey('valid-placeholder-key')).toEqual({ ok: true });
    expect(gateway.getStatus().epoch).toBeGreaterThan(epochBefore);
    expect(gateway.getStatus().consent.endpoint).toBe(false);

    await gateway.updateSettings({ connections: [], activeConnection: '' });
    const listed = keys.listKnownKeys();
    expect(listed).toEqual({ ok: true, keys: [] });
    expect(host.secretsMap.size).toBe(0);
  });
});
