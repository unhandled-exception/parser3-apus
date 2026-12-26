import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LLM_POLICY_VERSION } from '@parser3-apus/llm-contract';
import type {
  ConnectionProfile,
  EndpointConsentDescriptor,
  LocalDiscoveryDescriptor,
  SettingsPatch,
  Status,
} from '@parser3-apus/llm-contract';
import {
  chooseLlmModelWizard,
  configureLlmWizard,
  consentValue,
  sanitizeUiText,
} from '../packages/extension/src/llm/ui';
import type {
  BoundLlmGateway,
  ConsentFlows,
  DisposableLike,
  EndpointConsentResult,
  InputBoxOptions,
  LanguageStatusItemHandle,
  LlmChooseModelContext,
  LlmUiHost,
  LlmWizardContext,
  LocalDiscoveryConsentResult,
  MessageOptions,
  PromptSetKeyResult,
  QuickPickItem,
  QuickPickOptions,
} from '../packages/extension/src/llm/ui';

const SETTINGS_FILTER = '@ext:unhandled-exception.parser3-apus-code';

function endpointDescriptor(serviceBase: string) {
  const url = new URL(serviceBase);
  const basePath = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  const chat = {
    operation: 'chat' as const,
    method: 'POST' as const,
    pathname: `${basePath}chat/completions`,
    url: `${url.origin}${basePath}chat/completions`,
  };
  return {
    provider: 'openaiCompatible' as const,
    serviceBase,
    origin: url.origin,
    basePath,
    isLoopback: url.hostname === '127.0.0.1' || url.hostname === '[::1]',
    operations: [chat],
    features: [
      {
        feature: 'docs' as const,
        requiredCategories: ['current_code', 'semantic_context'] as const,
        operations: ['chat'] as const,
      },
    ],
    policyVersion: LLM_POLICY_VERSION,
  };
}

function consentDescriptor(serviceBase: string, connectionId: string): EndpointConsentDescriptor {
  const base = endpointDescriptor(serviceBase);
  return {
    kind: 'endpoint',
    ...base,
    hostKey: 'local',
    hostLocation: { kind: 'local' },
    workspaceId: 'ws-1',
    connectionId,
    protocol: 'openaiChatCompletions',
    allowedOperations: base.operations,
    allowedFeatures: ['docs', 'inline_manual', 'inline_auto', 'fix'],
    allowedCategories: ['current_code', 'semantic_context', 'file_paths', 'diagnostics'],
  };
}

function localDiscoveryDescriptor(): LocalDiscoveryDescriptor {
  return {
    kind: 'localDiscovery',
    hostKey: 'local',
    hostLocation: { kind: 'local' },
    probeSetVersion: 1,
    policyVersion: LLM_POLICY_VERSION,
    probes: [
      { runtime: 'ollama', url: 'http://127.0.0.1:11434/api/tags' },
      { runtime: 'lmStudio', url: 'http://127.0.0.1:1234/v1/models' },
      { runtime: 'llamaCpp', url: 'http://127.0.0.1:9931/v1/models' },
    ],
  };
}

class FakeWizardGateway {
  connections: ConnectionProfile[] = [];
  activeConnection = '';
  enabled = false;
  inlineMode: 'off' | 'manual' | 'auto' = 'off';
  trusted = true;
  hostKey = 'local';
  hostLocation: Status['hostLocation'] = { kind: 'local' };
  configError?: Status['configError'];
  keyPresent = false;
  localDiscoveryConsent = false;
  epoch = 1;
  revision = 1;
  readonly consent = new Map<string, { endpoint: boolean; inlineAuto: boolean }>();
  readonly events: string[];
  sendModelsResult: Awaited<ReturnType<BoundLlmGateway['sendModels']>> = {
    ok: true,
    models: [{ id: 'model-a' }, { id: 'model-b' }],
    truncated: false,
  };
  probeResult: Awaited<ReturnType<BoundLlmGateway['probeLocal']>> = {
    ok: true,
    results: [
      { runtime: 'ollama', status: 'ok', models: [{ id: 'qwen2.5-coder:7b' }], truncated: false },
      { runtime: 'lmStudio', status: 'unreachable', models: [], truncated: false },
      { runtime: 'llamaCpp', status: 'unreachable', models: [], truncated: false },
    ],
  };
  testConnectionResult: Awaited<ReturnType<BoundLlmGateway['testConnection']>> = {
    ok: true,
    mode: 'get-models',
  };
  updateSettingsImpl?: (patch: SettingsPatch, base: FakeWizardGateway) => Promise<{ ok: true; status: Status } | { ok: false; code: string }> | { ok: true; status: Status } | { ok: false; code: string };

  constructor(events: string[]) {
    this.events = events;
  }

  static defaultBase(preset: ConnectionProfile['preset']): string | undefined {
    if (preset === 'deepseek') return 'https://api.deepseek.com/';
    if (preset === 'cloudRuEvolution') return 'https://foundation-models.api.cloud.ru/v1/';
    if (preset === 'ollama') return 'http://127.0.0.1:11434/';
    if (preset === 'lmStudio') return 'http://127.0.0.1:1234/';
    if (preset === 'llamaCpp') return 'http://127.0.0.1:9931/';
    return undefined;
  }

  describeEndpoint(profileOrProvider: unknown): { ok: true; descriptor: ReturnType<typeof endpointDescriptor> } | { ok: false; code: 'providerInvalid' | 'baseUrlInvalid' } {
    if (!profileOrProvider || typeof profileOrProvider !== 'object') {
      return { ok: false, code: 'providerInvalid' };
    }
    const profile = profileOrProvider as Partial<ConnectionProfile>;
    const rawBase = profile.baseUrl ?? '';
    const base = rawBase === '' ? FakeWizardGateway.defaultBase(profile.preset) : rawBase;
    if (!base) return { ok: false, code: 'baseUrlInvalid' };
    let url: URL;
    try {
      url = new URL(base);
    } catch {
      return { ok: false, code: 'baseUrlInvalid' };
    }
    const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
      return { ok: false, code: 'baseUrlInvalid' };
    }
    const localPreset = profile.preset === 'ollama' || profile.preset === 'lmStudio' || profile.preset === 'llamaCpp';
    if (localPreset && !loopback) return { ok: false, code: 'baseUrlInvalid' };
    if ((profile.preset === 'deepseek' || profile.preset === 'cloudRuEvolution') && url.pathname !== '/') {
      return { ok: false, code: 'baseUrlInvalid' };
    }
    const basePath = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
    return {
      ok: true,
      descriptor: {
        provider: 'openaiCompatible',
        serviceBase: `${url.origin}${basePath}`,
        origin: url.origin,
        basePath,
        isLoopback: loopback,
        operations: endpointDescriptor(`${url.origin}${basePath}`).operations,
        features: endpointDescriptor(`${url.origin}${basePath}`).features,
        policyVersion: LLM_POLICY_VERSION,
      },
    };
  }

  validateModel(model: string) {
    if (model.length === 0) return { ok: false as const, code: 'modelRequired' as const };
    if (model.length > 128 || /[\u0000-\u001f]/.test(model)) {
      return { ok: false as const, code: 'modelInvalid' as const };
    }
    return { ok: true as const };
  }

  getConsentDescriptor(profile?: unknown) {
    if (profile === undefined) return { ok: true as const, descriptor: localDiscoveryDescriptor() };
    const described = this.describeEndpoint(profile);
    if (!described.ok) return described;
    return {
      ok: true as const,
      descriptor: consentDescriptor(
        described.descriptor.serviceBase,
        this.activeConnection || 'describe',
      ),
    };
  }

  activeProfile(): ConnectionProfile | undefined {
    return this.connections.find((profile) => profile.connectionId === this.activeConnection);
  }

  makeStatus(): Status {
    const active = this.activeProfile();
    const described = active ? this.describeEndpoint(active) : undefined;
    const consent = this.consent.get(active?.connectionId ?? '') ?? {
      endpoint: false,
      inlineAuto: false,
    };
    const keyRequired = active?.preset === 'deepseek' || active?.preset === 'cloudRuEvolution';
    const model = active?.model ?? '';
    const configured =
      !this.configError &&
      model.length > 0 &&
      consent.endpoint &&
      (!keyRequired || this.keyPresent);
    return {
      hostKey: this.hostKey,
      hostLocation: this.hostLocation,
      enabled: this.enabled,
      trusted: this.trusted,
      provider: 'openaiCompatible',
      model,
      ...(active ? { connectionId: active.connectionId, connectionLabel: active.label } : {}),
      ...(described?.ok ? { serviceBase: described.descriptor.serviceBase } : {}),
      inlineMode: this.inlineMode,
      effectiveInlineMode: this.inlineMode,
      modelEmpty: model.length === 0,
      keyRequired,
      keyPresent: this.keyPresent,
      configured,
      ...(this.configError ? { configError: this.configError } : {}),
      consent: {
        endpoint: consent.endpoint,
        inlineAuto: consent.inlineAuto,
        localDiscovery: this.localDiscoveryConsent,
      },
      authBlocked: false,
      cooldownRemainingMs: 0,
      epoch: this.epoch,
      revision: this.revision,
    };
  }

  recheckState(): Status {
    this.events.push('recheck');
    return this.makeStatus();
  }

  getStatus(): Status {
    return this.makeStatus();
  }

  readSettings() {
    const active = this.activeProfile();
    return {
      enabled: this.enabled,
      connections: this.connections.map((profile) => ({ ...profile })),
      activeConnection: this.activeConnection,
      provider: 'openaiCompatible' as const,
      baseUrl: active?.baseUrl ?? '',
      model: active?.model ?? '',
      language: 'ru' as const,
      exclude: [] as string[],
      inlineMode: this.inlineMode,
    };
  }

  async updateSettings(patch: SettingsPatch): Promise<{ ok: true; status: Status } | { ok: false; code: string }> {
    this.events.push('update');
    if (this.updateSettingsImpl) {
      return this.updateSettingsImpl(patch, this);
    }
    return this.applyPatch(patch);
  }

  applyPatch(patch: SettingsPatch): { ok: true; status: Status } | { ok: false; code: string } {
    const previous = this.connections.map((profile) => ({ ...profile }));
    if (patch.connections !== undefined) {
      this.connections = patch.connections.map((profile) => ({ ...profile }));
    }
    if (patch.activeConnection !== undefined) {
      if (this.connections.length > 0 && !this.connections.some((p) => p.connectionId === patch.activeConnection)) {
        return { ok: false, code: 'activeConnectionInvalid' };
      }
      this.activeConnection = patch.activeConnection;
    }
    if (patch.enabled !== undefined) this.enabled = patch.enabled;
    if (patch.model !== undefined) {
      const active = this.activeProfile();
      if (active) active.model = patch.model;
    }
    if (patch.baseUrl !== undefined) {
      const active = this.activeProfile();
      if (active) active.baseUrl = patch.baseUrl;
    }
    for (const profile of this.connections) {
      const before = previous.find((entry) => entry.connectionId === profile.connectionId);
      if (
        before &&
        (before.baseUrl !== profile.baseUrl ||
          before.preset !== profile.preset ||
          before.protocol !== profile.protocol)
      ) {
        this.consent.set(profile.connectionId, { endpoint: false, inlineAuto: false });
      }
    }
    for (const profile of previous) {
      if (!this.connections.some((entry) => entry.connectionId === profile.connectionId)) {
        this.consent.delete(profile.connectionId);
      }
    }
    if (this.activeProfile()) {
      const current = this.consent.get(this.activeConnection);
      if (!current) this.consent.set(this.activeConnection, { endpoint: false, inlineAuto: false });
    }
    this.epoch += 1;
    this.revision += 1;
    return { ok: true, status: this.makeStatus() };
  }

  setEndpointConsent(endpoint: boolean, inlineAuto: boolean): void {
    this.consent.set(this.activeConnection, { endpoint, inlineAuto });
    this.epoch += 1;
    this.revision += 1;
  }

  clearEndpointConsent(): void {
    const current = this.consent.get(this.activeConnection);
    this.consent.set(this.activeConnection, {
      endpoint: false,
      inlineAuto: current?.inlineAuto ?? false,
    });
  }

  async sendModels() {
    this.events.push('sendModels');
    return this.sendModelsResult;
  }

  async probeLocal() {
    this.events.push('probeLocal');
    return this.probeResult;
  }

  async testConnection() {
    this.events.push('testConnection');
    return this.testConnectionResult;
  }
}

class FakeConsentFlows implements ConsentFlows {
  readonly events: string[];
  readonly gateway: FakeWizardGateway;
  policyIntro = true;
  localDiscovery: LocalDiscoveryConsentResult = { ok: true };
  endpoint: EndpointConsentResult = {
    ok: true,
    features: ['docs', 'inline_manual', 'inline_auto', 'fix'],
    inlineAuto: 'granted',
  };
  keyResult: PromptSetKeyResult = { ok: true };
  grantEndpointOnSuccess = true;
  endpointFeatures: readonly string[][] = [];
  endpointOptions: unknown[] = [];
  keyOptions: unknown[] = [];

  constructor(events: string[], gateway: FakeWizardGateway) {
    this.events = events;
    this.gateway = gateway;
  }

  runPolicyIntroFlow(): Promise<boolean> {
    this.events.push('policyIntro');
    return Promise.resolve(this.policyIntro);
  }

  runEndpointConsentFlow(initialFeatures?: readonly string[], options?: unknown): Promise<EndpointConsentResult> {
    this.events.push('endpointConsent');
    this.endpointFeatures.push([...(initialFeatures ?? [])]);
    this.endpointOptions.push(options);
    const result = this.endpoint;
    if (result.ok && this.grantEndpointOnSuccess) {
      this.gateway.setEndpointConsent(true, result.inlineAuto === 'granted');
    }
    return Promise.resolve(result);
  }

  runInlineAutoConsentFlow() {
    return Promise.resolve({ ok: true as const, granted: true as const });
  }

  runLocalDiscoveryConsentFlow(): Promise<LocalDiscoveryConsentResult> {
    this.events.push('localDiscoveryConsent');
    if (this.localDiscovery.ok) {
      this.gateway.localDiscoveryConsent = true;
      this.gateway.epoch += 1;
      this.gateway.revision += 1;
    }
    return Promise.resolve(this.localDiscovery);
  }

  promptSetKey(options?: unknown): Promise<PromptSetKeyResult> {
    this.events.push('promptSetKey');
    this.keyOptions.push(options);
    const result = this.keyResult;
    if (result.ok) {
      this.gateway.keyPresent = true;
      this.gateway.clearEndpointConsent();
      this.gateway.epoch += 1;
    }
    return Promise.resolve(result);
  }

  runManageApiKeyFlow(): Promise<void> {
    this.events.push('manageKey');
    return Promise.resolve();
  }

  dispose(): void {}
}

class FakeHost implements LlmUiHost {
  readonly events: string[];
  readonly quickPicks: Array<{ title?: string; items: readonly QuickPickItem<unknown>[] }> = [];
  readonly inputs: Array<{ title?: string; value?: string; password?: boolean }> = [];
  readonly messages: Array<{ kind: string; message: string; options?: MessageOptions }> = [];
  readonly openedSettings: string[] = [];
  quickPickHandler: (items: readonly QuickPickItem<unknown>[], options?: QuickPickOptions) => unknown = () => undefined;
  inputHandler: (options: InputBoxOptions) => string | undefined = () => undefined;
  messageHandler: (kind: string, message: string, options?: MessageOptions) => string | undefined = () => undefined;

  constructor(events: string[]) {
    this.events = events;
  }

  registerCommand(): DisposableLike {
    return { dispose: () => undefined };
  }
  async executeCommand(): Promise<unknown> {
    return undefined;
  }
  async setContext(): Promise<void> {}
  createLanguageStatusItem(): LanguageStatusItemHandle {
    return { text: '', dispose: () => undefined };
  }
  async showQuickPick<T>(items: readonly QuickPickItem<T>[], options?: QuickPickOptions): Promise<T | readonly T[] | undefined> {
    this.events.push(`quickPick:${options?.title ?? ''}`);
    this.quickPicks.push({ title: options?.title, items: items as readonly QuickPickItem<unknown>[] });
    return this.quickPickHandler(items as readonly QuickPickItem<unknown>[], options) as never;
  }
  async showInputBox(options: InputBoxOptions): Promise<string | undefined> {
    this.events.push(`input:${options.title ?? ''}`);
    this.inputs.push({ title: options.title, value: options.value, password: options.password });
    if (options.validateInput && options.value !== undefined) options.validateInput(options.value);
    return this.inputHandler(options);
  }
  private message(kind: string, message: string, options?: MessageOptions): Promise<string | undefined> {
    this.events.push(`message:${kind}:${message}`);
    this.messages.push({ kind, message, options });
    return Promise.resolve(this.messageHandler(kind, message, options));
  }
  showInformationMessage(message: string, options?: MessageOptions): Promise<string | undefined> {
    return this.message('info', message, options);
  }
  showWarningMessage(message: string, options?: MessageOptions): Promise<string | undefined> {
    return this.message('warning', message, options);
  }
  showErrorMessage(message: string, options?: MessageOptions): Promise<string | undefined> {
    return this.message('error', message, options);
  }
  async openSettings(filter: string): Promise<void> {
    this.events.push('openSettings');
    this.openedSettings.push(filter);
  }
  onDidChangeWindowState(): DisposableLike {
    return { dispose: () => undefined };
  }
  onDidGrantWorkspaceTrust(): DisposableLike {
    return { dispose: () => undefined };
  }
}

function setup(options: { gateway?: FakeWizardGateway; flows?: FakeConsentFlows; host?: FakeHost } = {}) {
  const events: string[] = [];
  const gateway = options.gateway ?? new FakeWizardGateway(events);
  const flows = options.flows ?? new FakeConsentFlows(events, gateway);
  const host = options.host ?? new FakeHost(events);
  const staticMessages: Array<{ kind: string; code: string; actions?: readonly string[] }> = [];
  const notifierCalls: unknown[] = [];
  const ctx: LlmWizardContext = {
    host,
    gateway: gateway as unknown as BoundLlmGateway,
    consentFlows: flows,
    notifier: {
      reportError: (dto, opts) => {
        events.push('notifier');
        notifierCalls.push({ dto, opts });
      },
      reportSuccess: () => undefined,
      reset: () => undefined,
    },
    snooze: {
      isSnoozed: () => false,
      snooze: () => undefined,
      cancel: () => undefined,
      onDidChange: () => ({ dispose: () => undefined }),
      reset: () => undefined,
    },
    showStaticMessage: (kind, code, actions) => {
      events.push(`static:${code}`);
      staticMessages.push({ kind, code, actions });
    },
    sanitizeUiText,
    consentValue,
    refresh: () => gateway.recheckState(),
  };
  const chooseCtx: LlmChooseModelContext = ctx;
  return { ctx, chooseCtx, host, gateway, flows, events, staticMessages, notifierCalls };
}

function deepSeekProfile(overrides: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    connectionId: 'conn-1',
    label: 'DeepSeek',
    protocol: 'openaiChatCompletions',
    preset: 'deepseek',
    baseUrl: '',
    model: '',
    ...overrides,
  };
}

describe('llm wizard: shared guards and choose model', () => {
  it('blocks Configure LLM in Restricted Mode and opens settings on config errors', async () => {
    const { ctx, gateway, host, events, staticMessages } = setup();
    gateway.trusted = false;
    await configureLlmWizard(ctx);
    expect(staticMessages).toEqual([{ kind: 'warning', code: 'untrusted', actions: undefined }]);
    expect(host.quickPicks).toHaveLength(0);
    expect(events).not.toContain('policyIntro');

    gateway.trusted = true;
    gateway.configError = { code: 'excludeInvalid' };
    await configureLlmWizard(ctx);
    expect(staticMessages.at(-1)).toEqual({
      kind: 'error',
      code: 'configError',
      actions: ['openSettings'],
    });
    expect(host.openedSettings).toEqual([SETTINGS_FILTER]);
    expect(events).not.toContain('policyIntro');
  });

  it('choose model guards disabled, consent and trust without network or consent calls', async () => {
    const { chooseCtx, gateway, staticMessages, events } = setup();
    await chooseLlmModelWizard(chooseCtx);
    expect(staticMessages.at(-1)?.code).toBe('disabled');

    gateway.enabled = true;
    await chooseLlmModelWizard(chooseCtx);
    expect(staticMessages.at(-1)?.code).toBe('consentRequired');
    expect(events).not.toContain('sendModels');
    expect(events).not.toContain('endpointConsent');
    expect(events).not.toContain('promptSetKey');

    gateway.connections = [deepSeekProfile({ model: 'old-model' })];
    gateway.activeConnection = 'conn-1';
    gateway.setEndpointConsent(true, false);
    gateway.keyPresent = true;
    gateway.trusted = false;
    await chooseLlmModelWizard(chooseCtx);
    expect(staticMessages.at(-1)?.code).toBe('untrusted');
    expect(events).not.toContain('sendModels');
  });

  it('choose model lists models, falls back to manual input and writes only the model via gateway', async () => {
    const { chooseCtx, gateway, host, events, notifierCalls } = setup();
    gateway.connections = [
      { ...deepSeekProfile(), label: 'Custom', preset: undefined, baseUrl: 'https://gw.example/openai/v1/', model: 'old' },
    ];
    gateway.activeConnection = 'conn-1';
    gateway.enabled = true;
    gateway.setEndpointConsent(true, false);
    gateway.sendModelsResult = { ok: true, models: [{ id: 'new-model' }], truncated: false };
    host.quickPickHandler = (items) => items.find((item) => item.value === 'new-model')?.value;
    await chooseLlmModelWizard(chooseCtx);
    expect(gateway.activeProfile()?.model).toBe('new-model');
    expect(gateway.connections[0]?.baseUrl).toBe('https://gw.example/openai/v1/');
    expect(events).toContain('sendModels');
    expect(events).not.toContain('endpointConsent');
    expect(events).not.toContain('promptSetKey');

    gateway.sendModelsResult = { ok: false, code: 'authRequired', status: 401 } as never;
    host.quickPickHandler = () => undefined;
    host.inputHandler = () => 'manual-model';
    await chooseLlmModelWizard(chooseCtx);
    expect(gateway.activeProfile()?.model).toBe('manual-model');
    expect(notifierCalls.length).toBe(1);

    let validate = '';
    host.quickPickHandler = (items) =>
      items.find((item) => item.label === 'Enter model manually…')?.value;
    host.inputHandler = (options) => {
      validate = options.validateInput?.('') ?? '';
      return undefined;
    };
    gateway.sendModelsResult = { ok: true, models: [], truncated: false };
    await chooseLlmModelWizard(chooseCtx);
    expect(validate).toBe('Enter a valid model identifier.');
  });

  it('choose model aborts without writing when settings change during list dialog', async () => {
    const { chooseCtx, gateway, host, staticMessages } = setup();
    gateway.connections = [
      { ...deepSeekProfile(), label: 'Custom', preset: undefined, baseUrl: 'https://gw.example/', model: 'old' },
    ];
    gateway.activeConnection = 'conn-1';
    gateway.enabled = true;
    gateway.setEndpointConsent(true, false);
    host.quickPickHandler = () => {
      gateway.enabled = false;
      gateway.epoch += 1;
      return 'model-a';
    };
    await chooseLlmModelWizard(chooseCtx);
    expect(gateway.activeProfile()?.model).toBe('old');
    expect(staticMessages.at(-1)?.code).toBe('settingsChanged');
  });
});

describe('llm wizard: add connection flows', () => {
  it('configures DeepSeek in order: endpoint write, key, consent, enable, models, model, test, summary', async () => {
    const { ctx, gateway, host, flows, events } = setup();
    gateway.enabled = false;
    host.quickPickHandler = (items, options) => {
      const title = options?.title ?? '';
      if (title.startsWith('Configure LLM')) return 'deepseek';
      if (title === 'Reasoning effort') return 'high';
      if (title === 'Choose LLM model') return items.find((item) => item.value === 'model-b')?.value;
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) return '';
      if (options.title?.includes('label')) return 'Work DeepSeek';
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'Enable LLM now?') return 'enable';
      if (message === 'Test LLM connection?') return 'test';
      if (message === 'LLM configuration complete.') return 'close';
      return undefined;
    };
    await configureLlmWizard(ctx);
    const profile = gateway.connections[0]!;
    expect(profile).toMatchObject({
      connectionId: 'conn-1',
      label: 'Work DeepSeek',
      preset: 'deepseek',
      baseUrl: '',
      model: 'model-b',
      reasoningEffort: 'high',
    });
    expect(gateway.activeConnection).toBe('conn-1');
    expect(gateway.enabled).toBe(true);
    expect(gateway.consent.get('conn-1')).toEqual({ endpoint: true, inlineAuto: true });
    expect(flows.endpointFeatures[0]).toEqual(['docs', 'inline_manual', 'inline_auto', 'fix']);
    expect(flows.endpointOptions[0]).toEqual({ askInlineAuto: true });
    expect(flows.keyOptions[0]).toEqual({
      provider: 'openaiCompatible',
      serviceBase: 'https://api.deepseek.com/',
    });
    expect(events).not.toContain('probeLocal');
    expect(events).not.toContain('localDiscoveryConsent');
    const order = events.filter((event) =>
      ['policyIntro', 'update', 'promptSetKey', 'endpointConsent', 'sendModels', 'testConnection'].includes(event),
    );
    expect(order.slice(0, 4)).toEqual(['policyIntro', 'update', 'promptSetKey', 'endpointConsent']);
    expect(order.indexOf('promptSetKey')).toBeLessThan(order.indexOf('endpointConsent'));
    expect(order.indexOf('endpointConsent')).toBeLessThan(order.indexOf('sendModels'));
    expect(order.indexOf('sendModels')).toBeLessThan(order.indexOf('testConnection'));
    expect(order.filter((event) => event === 'update').length).toBeGreaterThanOrEqual(2);
    const summary = host.messages.find((entry) => entry.message === 'LLM configuration complete.');
    expect(summary?.options?.detail).toContain('Endpoint: https://api.deepseek.com');
    expect(summary?.options?.detail).not.toContain('/chat/completions');
    expect(summary?.options?.detail).toContain('Model: model-b');
    expect(summary?.options?.detail).toContain('Reasoning effort: high');
  });

  it('handles custom endpoint sendModels failure with notifier and manual model fallback, origin-only summary', async () => {
    const { ctx, gateway, host, flows, events, notifierCalls } = setup();
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'custom';
      if (options?.title === 'Reasoning effort') return 'default';
      if (options?.title === 'Local runtime' || options?.title === ''); // no-op
      const manual = items.find((item) => item.label === 'Enter model manually…');
      return manual?.value;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) return 'https://gw.example/openai/v1/';
      if (options.title?.includes('label')) return 'Gateway';
      if (options.title === 'Choose LLM model') return 'manual-model';
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'Enable LLM now?') return 'enable';
      if (message === 'Test LLM connection?') return 'skip';
      if (message === 'LLM configuration complete.') return 'close';
      return undefined;
    };
    gateway.sendModelsResult = { ok: false, code: 'endpointError' } as never;
    gateway.keyResult = { ok: true };
    await configureLlmWizard(ctx);
    expect(gateway.consent.get('conn-1')).toEqual({ endpoint: true, inlineAuto: true });
    expect(flows.keyOptions[0]).toMatchObject({
      provider: 'openaiCompatible',
      serviceBase: 'https://gw.example/openai/v1/',
    });
    expect(gateway.connections[0]).toMatchObject({
      baseUrl: 'https://gw.example/openai/v1/',
      model: 'manual-model',
    });
    expect(gateway.connections[0]!.preset).toBeUndefined();
    expect(gateway.connections[0]!.reasoningEffort).toBeUndefined();
    expect(notifierCalls).toHaveLength(1);
    const summary = host.messages.find((entry) => entry.message === 'LLM configuration complete.');
    expect(summary?.options?.detail).toContain('Endpoint: https://gw.example');
    expect(summary?.options?.detail).not.toContain('/openai/v1');
    expect(events).toContain('sendModels');
  });

  it('discovers a local model, defaults Ollama reasoning to none, writes discovered model after consent and skips key', async () => {
    const { ctx, gateway, host, flows, events } = setup();
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'local';
      if (options?.title?.startsWith('Local model discovery')) {
        const found = items.find((item) => (item.value as { kind?: string }).kind === 'model');
        return found?.value;
      }
      if (options?.title === 'Reasoning effort') return 'none';
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('label')) return 'Local Ollama';
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'Enable LLM now?') return 'enable';
      if (message === 'Test LLM connection?') return 'skip';
      if (message === 'LLM configuration complete.') return 'close';
      return undefined;
    };
    await configureLlmWizard(ctx);
    const probeIndex = events.indexOf('probeLocal');
    const consentIndex = events.indexOf('endpointConsent');
    expect(events.indexOf('localDiscoveryConsent')).toBeLessThan(probeIndex);
    expect(probeIndex).toBeLessThan(consentIndex);
    expect(events.slice(consentIndex).filter((event) => event === 'update')).toHaveLength(1);
    expect(events).not.toContain('promptSetKey');
    expect(events).not.toContain('sendModels');
    expect(flows.keyOptions).toHaveLength(0);
    expect(gateway.connections[0]).toMatchObject({
      preset: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/',
      model: 'qwen2.5-coder:7b',
      reasoningEffort: 'none',
    });
  });

  it('keeps explicit LLM enablement before probe when the later discovery choice is cancelled', async () => {
    const { ctx, gateway, host, events } = setup();
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'local';
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'Enable LLM now?') return 'enable';
      return undefined;
    };
    await configureLlmWizard(ctx);
    expect(gateway.enabled).toBe(true);
    expect(events).toContain('probeLocal');
    expect(events).not.toContain('endpointConsent');
    expect(gateway.connections).toHaveLength(0);
  });

  it('continues manual local path when discovery consent is cancelled and shows RemoteForward guidance in remote', async () => {
    const { ctx, gateway, host, flows, events } = setup();
    gateway.hostLocation = { kind: 'remote', remoteName: 'ssh-remote', hostIdShort: 'abcdef123456' };
    flows.localDiscovery = { ok: false, reason: 'cancelled' };
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'local';
      if (options?.title === 'Local runtime') return items.find((item) => item.value === 'lmStudio')?.value;
      if (options?.title === 'Reasoning effort') return 'default';
      if (options?.title === 'Choose LLM model') return items.find((item) => item.value === 'Enter model manually…' || item.label === 'Enter model manually…')?.value;
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('Local runtime URL')) return 'http://127.0.0.1:1234/';
      if (options.title?.includes('label')) return 'LM remote';
      if (options.title === 'Choose LLM model') return 'manual-local';
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'Enable LLM now?') return 'cancel';
      if (message === 'Test LLM connection?') return 'skip';
      if (message === 'LLM configuration complete.') return 'close';
      return undefined;
    };
    await configureLlmWizard(ctx);
    expect(events).not.toContain('probeLocal');
    expect(events).not.toContain('sendModels');
    expect(host.messages.some((entry) => entry.message.includes('RemoteForward') && entry.options?.detail?.includes('127.0.0.1:11434'))).toBe(true);
    expect(gateway.connections[0]).toMatchObject({
      preset: 'lmStudio',
      baseUrl: 'http://127.0.0.1:1234/',
      model: 'manual-local',
    });
    expect(gateway.connections[0]!.reasoningEffort).toBeUndefined();
  });

  it('fails closed on local discovery failures and probe errors', async () => {
    const localConsentFailures = [
      ['untrusted', 'untrusted'],
      ['consentStale', 'settingsChanged'],
      ['busy', 'operationInvalid'],
      ['storeUnavailable', 'storeUnavailable'],
      ['descriptorUnavailable', 'configError'],
    ] as const;
    for (const [reason, expectedStatic] of localConsentFailures) {
      const { ctx, host, flows, events, staticMessages } = setup();
      flows.localDiscovery = { ok: false, reason };
      host.quickPickHandler = () => 'local';
      await configureLlmWizard(ctx);
      expect(events, reason).not.toContain('probeLocal');
      expect(host.quickPicks.some((entry) => entry.title === 'Local runtime'), reason).toBe(false);
      expect(staticMessages.at(-1)?.code, reason).toBe(expectedStatic);
    }
    const { ctx, host, gateway, events } = setup();
    host.quickPickHandler = () => 'local';
    host.messageHandler = (kind, message) => (message === 'Enable LLM now?' ? 'enable' : undefined);
    gateway.probeResult = { ok: false, code: 'configError' } as never;
    await configureLlmWizard(ctx);
    expect(events).toContain('probeLocal');
    expect(host.quickPicks.some((entry) => entry.title === 'Local runtime')).toBe(false);

    const cancelled = setup();
    cancelled.gateway.probeResult = { ok: false, code: 'cancelled' } as never;
    cancelled.host.quickPickHandler = () => 'local';
    cancelled.host.messageHandler = (kind, message) => (message === 'Enable LLM now?' ? 'enable' : undefined);
    await configureLlmWizard(cancelled.ctx);
    expect(cancelled.host.quickPicks.some((entry) => entry.title === 'Local runtime')).toBe(false);
  });
});

describe('llm wizard: connections management, consent matrix and finish', () => {
  it('edits an existing connection only after overwrite confirmation and preserves fields without reasoning', async () => {
    const { ctx, gateway, host, flows } = setup();
    gateway.connections = [
      {
        connectionId: 'conn-1',
        label: 'Gateway',
        protocol: 'openaiChatCompletions',
        baseUrl: 'https://old.example/',
        model: 'old-model',
        fimMode: 'chat-fallback',
        capabilities: { chat: true, fim: false, models: true },
      },
    ];
    gateway.activeConnection = 'conn-1';
    gateway.enabled = true;
    gateway.setEndpointConsent(true, true);
    gateway.keyPresent = true;
    let warnings = 0;
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'edit';
      if (options?.title === 'Edit LLM connection') return items[0]?.value;
      if (options?.title?.includes('preset')) return 'custom';
      if (options?.title === 'Reasoning effort') return 'default';
      if (options?.title === 'Choose LLM model') return undefined;
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) return 'https://new.example/openai/v1/';
      if (options.title?.includes('label')) return 'Gateway updated';
      if (options.title === 'Choose LLM model') return undefined;
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'Change LLM endpoint?') {
        warnings += 1;
        return warnings === 1 ? 'cancel' : 'change';
      }
      if (message === 'Test LLM connection?') return 'skip';
      if (message === 'LLM configuration complete.') return 'close';
      return undefined;
    };
    await configureLlmWizard(ctx);
    expect(warnings).toBe(1);
    expect(gateway.connections[0]!.baseUrl).toBe('https://old.example/');
    expect(gateway.consent.get('conn-1')).toEqual({ endpoint: true, inlineAuto: true });

    await configureLlmWizard(ctx);
    expect(warnings).toBe(2);
    expect(gateway.connections[0]).toMatchObject({
      connectionId: 'conn-1',
      label: 'Gateway updated',
      baseUrl: 'https://new.example/openai/v1/',
      model: 'old-model',
      fimMode: 'chat-fallback',
      capabilities: { chat: true, fim: false, models: true },
    });
    expect(gateway.connections[0]!.reasoningEffort).toBeUndefined();
    expect(flows.keyOptions).toHaveLength(1);
  });

  it('removes and switches connections only through gateway updates', async () => {
    const { ctx, gateway, host, events } = setup();
    gateway.connections = [
      deepSeekProfile({ label: 'First', model: 'a' }),
      deepSeekProfile({ connectionId: 'conn-2', label: 'Second', model: 'b' }),
    ];
    gateway.activeConnection = 'conn-1';
    gateway.enabled = true;
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'profile:conn-2';
      return undefined;
    };
    await configureLlmWizard(ctx);
    expect(gateway.activeConnection).toBe('conn-2');
    expect(events.filter((entry) => entry === 'update')).toHaveLength(1);

    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'remove';
      if (options?.title === 'Remove LLM connection') return 'conn-2';
      return undefined;
    };
    host.messageHandler = (kind, message) => (message === 'Remove LLM connection?' ? 'remove' : undefined);
    await configureLlmWizard(ctx);
    expect(gateway.connections.map((profile) => profile.connectionId)).toEqual(['conn-1']);
    expect(gateway.activeConnection).toBe('conn-1');
  });

  it('handles consent failure reasons and external mid-wizard changes fail closed', async () => {
    const { ctx, gateway, host, flows, events, staticMessages } = setup();
    flows.endpoint = { ok: true, features: ['docs'], inlineAuto: 'failed', inlineAutoReason: 'untrusted' };
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'deepseek';
      if (options?.title === 'Reasoning effort') return 'default';
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) return '';
      if (options.title?.includes('label')) return 'Deep';
      return undefined;
    };
    await configureLlmWizard(ctx);
    expect(staticMessages.at(-1)?.code).toBe('untrusted');
    expect(events).not.toContain('sendModels');
    expect(events).not.toContain('probeLocal');

    const second = setup();
    second.flows.endpoint = { ok: false, reason: 'cancelled' };
    second.host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'deepseek';
      if (options?.title === 'Reasoning effort') return 'default';
      return undefined;
    };
    second.host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) return '';
      if (options.title?.includes('label')) return 'Deep';
      return undefined;
    };
    await configureLlmWizard(second.ctx);
    expect(second.gateway.consent.get('conn-1')?.endpoint ?? false).toBe(false);
    expect(second.events).not.toContain('sendModels');

    const third = setup();
    third.host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'deepseek';
      if (options?.title === 'Reasoning effort') return 'default';
      return undefined;
    };
    third.host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) return '';
      if (options.title?.includes('label')) {
        third.gateway.trusted = false;
        return 'Deep';
      }
      return undefined;
    };
    await configureLlmWizard(third.ctx);
    expect(third.events).not.toContain('update');
    expect(third.staticMessages.at(-1)?.code).toBe('untrusted');
  });

  it('offers explicit enable in Finish for disabled configured profile and keeps it disabled on cancel', async () => {
    const { ctx, gateway, host, flows } = setup();
    gateway.enabled = false;
    flows.keyResult = { ok: true };
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'deepseek';
      if (options?.title === 'Reasoning effort') return 'default';
      if (options?.title === 'Choose LLM model') {
        const manual = items.find((item) => item.value === '__manual_model__');
        return manual?.value;
      }
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) return '';
      if (options.title?.includes('label')) return 'Deep';
      if (options.title === 'Choose LLM model') return 'deep-model';
      return undefined;
    };
    let finishAnswer: string | undefined;
    host.messageHandler = (kind, message) => {
      if (message === 'Enable LLM now?') return 'cancel';
      if (message === 'Test LLM connection?') return 'skip';
      if (message === 'LLM configuration complete.') return finishAnswer;
      return undefined;
    };
    await configureLlmWizard(ctx);
    expect(gateway.enabled).toBe(false);
    const complete = host.messages.find((entry) => entry.message === 'LLM configuration complete.');
    expect(complete?.options?.actions?.map((action) => action.id)).toEqual(['enable', 'cancel']);
    finishAnswer = 'enable';
    // The final enable offer is still available when the profile is configured.
    expect(complete?.options?.detail).toContain('Inline mode: requested off; effective off');
  });
});

describe('llm wizard: failure matrices, finish enable and seam boundaries', () => {
  function scriptDeepSeekAdd(host: FakeHost, gateway: FakeWizardGateway): void {
    gateway.enabled = true;
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'deepseek';
      if (options?.title === 'Reasoning effort') return 'default';
      if (options?.title === 'Choose LLM model') return undefined;
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) return '';
      if (options.title?.includes('label')) return 'Deep';
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'Test LLM connection?') return 'skip';
      if (message === 'LLM configuration complete.') return 'close';
      return undefined;
    };
  }

  it('handles the endpoint consent inlineAuto failure matrix without network before valid consent', async () => {
    const cases: Array<{
      readonly reason: NonNullable<Extract<EndpointConsentResult, { ok: true }>['inlineAutoReason']>;
      readonly grantEndpoint?: boolean;
      readonly expectedStatic?: string;
      readonly continues: boolean;
    }> = [
      { reason: 'untrusted', expectedStatic: 'untrusted', continues: false },
      { reason: 'consentStale', expectedStatic: 'settingsChanged', continues: false },
      { reason: 'endpointConsentRequired', grantEndpoint: false, expectedStatic: 'settingsChanged', continues: false },
      { reason: 'endpointConsentRequired', grantEndpoint: true, continues: true },
      { reason: 'subsetInvalid', expectedStatic: 'invalidConsentSelection', continues: true },
      { reason: 'busy', expectedStatic: 'operationInvalid', continues: true },
      { reason: 'storeUnavailable', expectedStatic: 'storeUnavailable', continues: true },
      { reason: 'cancelled', expectedStatic: 'consentRequired', continues: true },
    ];
    for (const entry of cases) {
      const { ctx, gateway, host, flows, events, staticMessages } = setup();
      flows.endpoint = {
        ok: true,
        features: ['docs'],
        inlineAuto: 'failed',
        inlineAutoReason: entry.reason,
      };
      if (entry.grantEndpoint === false) flows.grantEndpointOnSuccess = false;
      scriptDeepSeekAdd(host, gateway);
      await configureLlmWizard(ctx);
      if (entry.expectedStatic) {
        expect(staticMessages.at(-1)?.code, entry.reason).toBe(entry.expectedStatic);
      }
      if (entry.continues) {
        expect(events, `${entry.reason} continue`).toContain('sendModels');
      } else {
        expect(events, `${entry.reason} abort`).not.toContain('sendModels');
      }
    }
  });

  it('preserves a DeepSeek origin override instead of collapsing it to the preset default', async () => {
    const { ctx, gateway, host, events } = setup();
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'deepseek';
      if (options?.title === 'Reasoning effort') return 'default';
      if (options?.title === 'Choose LLM model') return undefined;
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) {
        expect(options.validateInput?.('http://api.deepseek.com/')).toBeTruthy();
        expect(options.validateInput?.('https://proxy.deepseek.example/')).toBeUndefined();
        return 'https://proxy.deepseek.example/';
      }
      if (options.title?.includes('label')) return 'DeepSeek proxy';
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'LLM configuration complete.') return 'close';
      return undefined;
    };
    await configureLlmWizard(ctx);
    expect(gateway.connections[0]).toMatchObject({
      preset: 'deepseek',
      baseUrl: 'https://proxy.deepseek.example/',
    });
    expect(events).toContain('endpointConsent');
  });

  it('offers manual runtime entry when local probe finds no models and handles probe error reasons', async () => {
    const { ctx, gateway, host, events } = setup();
    gateway.enabled = true;
    gateway.probeResult = {
      ok: true,
      results: [
        { runtime: 'ollama', status: 'unreachable', models: [], truncated: false },
        { runtime: 'lmStudio', status: 'timeout', models: [], truncated: false },
        { runtime: 'llamaCpp', status: 'invalidResponse', models: [], truncated: false },
      ],
    };
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'local';
      if (options?.title?.startsWith('Local model discovery')) {
        expect(items.map((item) => item.label)).toEqual(['Enter runtime URL manually…']);
        return items[0]?.value;
      }
      if (options?.title === 'Local runtime') return 'llamaCpp';
      if (options?.title === 'Reasoning effort') return 'default';
      if (options?.title === 'Choose LLM model') return undefined;
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('Local runtime URL')) {
        expect(options.validateInput?.('http://example.com/')).toBeTruthy();
        return 'http://127.0.0.1:9931/';
      }
      if (options.title?.includes('label')) return 'Manual llama';
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'Test LLM connection?') return 'skip';
      if (message === 'LLM configuration complete.') return 'close';
      return undefined;
    };
    await configureLlmWizard(ctx);
    expect(events).toContain('sendModels');
    expect(gateway.connections[0]).toMatchObject({
      preset: 'llamaCpp',
      baseUrl: 'http://127.0.0.1:9931/',
      model: '',
    });

    for (const code of ['untrusted', 'disabled', 'configError', 'consentRequired', 'consentStoreUnavailable', 'consentStale', 'endpointError']) {
      const failed = setup();
      failed.host.quickPickHandler = (items, options) =>
        options?.title?.startsWith('Configure LLM') ? 'local' : undefined;
      failed.gateway.enabled = true;
      failed.gateway.probeResult = { ok: false, code } as never;
      await configureLlmWizard(failed.ctx);
      expect(failed.host.quickPicks.some((entry) => entry.title === 'Local runtime'), code).toBe(false);
      expect(failed.staticMessages.length, code).toBeGreaterThan(0);
    }
  });

  it('accepts the final explicit enable offer in Finish', async () => {
    const { ctx, gateway, host, flows } = setup();
    flows.keyResult = { ok: true };
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'deepseek';
      if (options?.title === 'Reasoning effort') return 'default';
      if (options?.title === 'Choose LLM model') {
        return items.find((item) => item.label === 'Enter model manually…')?.value;
      }
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) return '';
      if (options.title?.includes('label')) return 'Deep';
      if (options.title === 'Choose LLM model') return 'deep-model';
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'Enable LLM now?') return 'cancel';
      if (message === 'Test LLM connection?') return 'skip';
      if (message === 'LLM configuration complete.') return 'enable';
      return undefined;
    };
    await configureLlmWizard(ctx);
    expect(gateway.enabled).toBe(true);
    expect(gateway.activeProfile()?.model).toBe('deep-model');
  });

  it('treats enable update failure as a configuration error instead of a user decline', async () => {
    const { ctx, gateway, host, events, staticMessages } = setup();
    gateway.updateSettingsImpl = (patch, base) => {
      if (patch.enabled === true) return { ok: false, code: 'configError' };
      return base.applyPatch(patch);
    };
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'deepseek';
      if (options?.title === 'Reasoning effort') return 'default';
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('base URL')) return '';
      if (options.title?.includes('label')) return 'Deep';
      return undefined;
    };
    host.messageHandler = (kind, message) => {
      if (message === 'Enable LLM now?') return 'enable';
      return undefined;
    };
    await configureLlmWizard(ctx);
    expect(staticMessages.at(-1)?.code).toBe('configError');
    expect(host.openedSettings).toContain(SETTINGS_FILTER);
    expect(events).not.toContain('sendModels');
    expect(host.inputs.some((input) => input.title === 'Choose LLM model')).toBe(false);
  });

  it('sanitizes hostile model ids and connection labels in pickers and the finish summary', async () => {
    const hostileId = '\u202e\u200b\u2028\u2029<img>$(cmd)';
    const { ctx, gateway, host } = setup();
    gateway.enabled = true;
    gateway.probeResult = {
      ok: true,
      results: [
        { runtime: 'ollama', status: 'ok', models: [{ id: hostileId }], truncated: false },
      ],
    };
    let modelLabel = '';
    host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'local';
      if (options?.title?.startsWith('Local model discovery')) {
        const item = items.find((entry) => (entry.value as { kind?: string }).kind === 'model');
        modelLabel = item?.label ?? '';
        return item?.value;
      }
      if (options?.title === 'Reasoning effort') return 'none';
      return undefined;
    };
    host.inputHandler = (options) => {
      if (options.title?.includes('label')) return 'Bad <img> $(x)\u202e\u2028 label';
      return undefined;
    };
    host.messageHandler = (kind, message) =>
      message === 'LLM configuration complete.' ? 'close' : undefined;
    await configureLlmWizard(ctx);
    expect(modelLabel).not.toContain('\u202e');
    expect(modelLabel).not.toContain('\u2028');
    expect(modelLabel).not.toContain('<img>');
    expect(modelLabel).not.toContain('$(');
    const summary = host.messages.find((entry) => entry.message === 'LLM configuration complete.');
    expect(summary?.options?.detail).not.toContain('<img>');
    expect(summary?.options?.detail).not.toContain('$(');
    expect(summary?.options?.detail).not.toContain('\u202e');
    expect(summary?.options?.detail).not.toContain('\u2028');

    const fallback = setup();
    fallback.gateway.enabled = true;
    fallback.gateway.probeResult = {
      ok: true,
      results: [
        {
          runtime: 'ollama',
          status: 'ok',
          models: [{ id: '\u202e\u200b\u2028' }],
          truncated: false,
        },
      ],
    };
    let fallbackLabel = '';
    let fallbackValue: unknown;
    fallback.host.quickPickHandler = (items, options) => {
      if (options?.title?.startsWith('Configure LLM')) return 'local';
      if (options?.title?.startsWith('Local model discovery')) {
        const item = items.find((entry) => (entry.value as { kind?: string }).kind === 'model');
        fallbackLabel = item?.label ?? '';
        fallbackValue = item?.value;
        return undefined;
      }
      return undefined;
    };
    await configureLlmWizard(fallback.ctx);
    expect(fallbackLabel).toBe('Ollama: (model)');
    expect(fallbackValue).toEqual({
      kind: 'model',
      runtime: 'ollama',
      model: '\u202e\u200b\u2028',
    });
    expect(fallback.events).not.toContain('endpointConsent');
  });

  it('aborts with settingsChanged when state changes during endpoint consent dialogs', async () => {
    const mutations: Array<[string, (gateway: FakeWizardGateway) => void]> = [
      [
        'disable',
        (gateway) => {
          gateway.enabled = false;
          gateway.epoch += 1;
          gateway.revision += 1;
        },
      ],
      [
        'model',
        (gateway) => {
          const profile = gateway.activeProfile()!;
          profile.model = 'external-model';
          gateway.epoch += 1;
          gateway.revision += 1;
        },
      ],
      [
        'profile fields',
        (gateway) => {
          const profile = gateway.activeProfile()!;
          profile.preset = undefined;
          profile.baseUrl = 'https://api.deepseek.com/';
          profile.reasoningEffort = 'high';
          profile.fimMode = 'chat-fallback';
          gateway.revision += 1;
        },
      ],
      [
        'inline mode',
        (gateway) => {
          gateway.inlineMode = 'manual';
          gateway.revision += 1;
        },
      ],
    ];
    for (const [name, mutate] of mutations) {
      const { ctx, gateway, host, flows, events, staticMessages } = setup();
      scriptDeepSeekAdd(host, gateway);
      const original = flows.runEndpointConsentFlow.bind(flows);
      flows.runEndpointConsentFlow = async (features, options) => {
        mutate(gateway);
        return original(features, options);
      };
      await configureLlmWizard(ctx);
      expect(staticMessages.at(-1)?.code, name).toBe('settingsChanged');
      expect(events, name).not.toContain('sendModels');
      expect(events, name).not.toContain('testConnection');
    }
  });

  it('keeps the wizard inside the bound T4a seam and wires hooks in extension activation', () => {
    const wizardSource = fs.readFileSync(
      path.resolve(__dirname, '../packages/extension/src/llm/ui/wizardModel.ts'),
      'utf8',
    );
    for (const forbidden of [
      'beginConsent',
      'confirmConsent',
      'cancelConsent',
      'manageKeys',
      'globalState',
      'SecretStorage',
      'fetch(',
      "from '../core'",
      "from '../gateway'",
      'PROBE_SET',
    ]) {
      expect(wizardSource).not.toContain(forbidden);
    }
    const extensionSource = fs.readFileSync(
      path.resolve(__dirname, '../packages/extension/src/extension.ts'),
      'utf8',
    );
    expect(extensionSource).toContain('configureLlm: configureLlmWizard');
    expect(extensionSource).toContain('chooseModel: chooseLlmModelWizard');
  });
});
