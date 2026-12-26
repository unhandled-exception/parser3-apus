import { describe, expect, it, vi } from 'vitest';
import {
  LLM_POLICY_VERSION,
  type ConnectionProfile,
  type ConsentRequest,
  type ConsentSummary,
  type EndpointConsentDescriptor,
  type LocalDiscoveryDescriptor,
  type Status,
} from '@parser3-apus/llm-contract';
import { createLlmUiController, deriveStatusModel, menuEntries, sanitizeUiText, consentValue, createInlineSnoozeService } from '../packages/extension/src/llm/ui';
import type {
  DisposableLike,
  LanguageStatusItemHandle,
  LlmUiHost,
  MessageOptions,
  QuickPickItem,
  QuickPickOptions,
} from '../packages/extension/src/llm/ui';
import type { LlmGateway } from '../packages/extension/src/llm/gateway';

const PROFILE: ConnectionProfile = {
  connectionId: 'conn-1',
  label: 'Local Qwen',
  protocol: 'openaiChatCompletions',
  baseUrl: 'http://127.0.0.1:11434/',
  model: 'qwen2.5-coder:7b',
};

function makeStatus(overrides: Partial<Status> = {}): Status {
  return {
    hostKey: 'local',
    hostLocation: { kind: 'local' },
    enabled: true,
    trusted: true,
    provider: 'openaiCompatible',
    model: 'qwen2.5-coder:7b',
    serviceBase: 'http://127.0.0.1:11434/',
    inlineMode: 'off',
    effectiveInlineMode: 'off',
    modelEmpty: false,
    keyRequired: false,
    keyPresent: false,
    configured: true,
    consent: { endpoint: true, inlineAuto: false, localDiscovery: false },
    authBlocked: false,
    cooldownRemainingMs: 0,
    epoch: 1,
    revision: 1,
    ...overrides,
  };
}

function endpointConsentDescriptor(serviceBase = 'https://api.example/'): EndpointConsentDescriptor {
  const origin = new URL(serviceBase).origin;
  const basePath = new URL(serviceBase).pathname.endsWith('/')
    ? new URL(serviceBase).pathname
    : `${new URL(serviceBase).pathname}/`;
  const op = {
    operation: 'chat' as const,
    method: 'POST' as const,
    pathname: `${basePath}chat/completions`,
    url: `${origin}${basePath}chat/completions`,
  };
  return {
    kind: 'endpoint',
    provider: 'openaiCompatible',
    serviceBase,
    origin,
    basePath,
    isLoopback: false,
    operations: [op],
    features: [{ feature: 'docs', requiredCategories: ['current_code', 'semantic_context'], operations: ['chat'] }],
    policyVersion: LLM_POLICY_VERSION,
    hostKey: 'local',
    hostLocation: { kind: 'local' },
    workspaceId: 'ws-1',
    connectionId: PROFILE.connectionId,
    protocol: PROFILE.protocol,
    allowedOperations: [op],
    allowedFeatures: ['docs', 'inline_auto'],
    allowedCategories: ['current_code', 'semantic_context', 'file_paths'],
  };
}

const LOCAL_DESCRIPTOR: LocalDiscoveryDescriptor = {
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

class FakeUiHost implements LlmUiHost {
  readonly handlers = new Map<string, (...args: unknown[]) => unknown>();
  readonly context = new Map<string, unknown>();
  readonly statusItems: Array<LanguageStatusItemHandle & { disposed: boolean }> = [];
  readonly quickPicks: Array<readonly QuickPickItem<unknown>[] | undefined> = [];
  readonly inputs: Array<string | undefined> = [];
  readonly messages: Array<Array<string | undefined>> = [];
  readonly calls: string[] = [];
  readonly openedSettings: string[] = [];
  readonly executed: string[] = [];
  readonly quickPickCalls: Array<{ items: readonly QuickPickItem<unknown>[]; options?: QuickPickOptions }> = [];
  readonly messageCalls: Array<{ kind: string; message: string; options?: MessageOptions }> = [];
  readonly windowListeners = new Set<(focused: boolean) => void>();
  readonly trustListeners = new Set<() => void>();
  quickPickResult: (items: readonly QuickPickItem<unknown>[]) => unknown = () => undefined;
  inputResult: (options: { validateInput?: (v: string) => string | undefined; value?: string }) => string | undefined = () => undefined;
  messageResult: (message: string) => string | undefined = () => undefined;

  registerCommand(id: string, handler: (...args: unknown[]) => unknown): DisposableLike {
    this.handlers.set(id, handler);
    return { dispose: () => this.handlers.delete(id) };
  }
  async executeCommand(id: string): Promise<unknown> {
    this.executed.push(id);
    const handler = this.handlers.get(id);
    return handler ? handler() : undefined;
  }
  async setContext(key: string, value: unknown): Promise<void> {
    this.context.set(key, value);
  }
  createLanguageStatusItem(): LanguageStatusItemHandle & { disposed: boolean } {
    const item: LanguageStatusItemHandle & { disposed: boolean } = {
      text: '',
      detail: undefined,
      command: undefined,
      severity: undefined,
      accessibilityInformation: undefined,
      disposed: false,
      dispose() {
        this.disposed = true;
      },
    };
    this.statusItems.push(item);
    return item;
  }
  async showQuickPick<T>(items: readonly QuickPickItem<T>[], options?: QuickPickOptions): Promise<T | readonly T[] | undefined> {
    this.quickPickCalls.push({ items: items as never, options });
    return this.quickPickResult(items as never) as never;
  }
  async showInputBox(options: { validateInput?: (v: string) => string | undefined; value?: string }): Promise<string | undefined> {
    this.calls.push('inputBox');
    if (options.validateInput && options.value !== undefined) options.validateInput(options.value);
    return this.inputResult(options);
  }
  private message(kind: string, message: string, options?: MessageOptions): Promise<string | undefined> {
    this.calls.push(`message:${kind}`);
    this.messageCalls.push({ kind, message, options });
    return Promise.resolve(this.messageResult(message));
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
    this.openedSettings.push(filter);
  }
  onDidChangeWindowState(listener: (focused: boolean) => void): DisposableLike {
    this.windowListeners.add(listener);
    return { dispose: () => this.windowListeners.delete(listener) };
  }
  onDidGrantWorkspaceTrust(listener: () => void): DisposableLike {
    this.trustListeners.add(listener);
    return { dispose: () => this.trustListeners.delete(listener) };
  }
  focus(): void {
    for (const listener of [...this.windowListeners]) listener(true);
  }
  grantTrust(): void {
    for (const listener of [...this.trustListeners]) listener();
  }
}

class FakeGateway {
  status: Status = makeStatus();
  settings = {
    enabled: true,
    connections: [PROFILE],
    activeConnection: PROFILE.connectionId,
    provider: 'openaiCompatible' as const,
    baseUrl: PROFILE.baseUrl,
    model: PROFILE.model,
    language: 'ru' as const,
    exclude: [] as string[],
    inlineMode: 'off' as const,
  };
  readonly listeners = new Set<(change: { epoch: number; cause: string; revision: number }) => void>();
  summary: { ok: true; summary: ConsentSummary } | { ok: false; code: 'consentStoreUnavailable' } = {
    ok: true,
    summary: {
      endpoint: {
        provider: 'openaiCompatible',
        serviceBase: 'http://127.0.0.1:11434/',
        allowedOperations: endpointConsentDescriptor('http://127.0.0.1:11434/').allowedOperations,
        allowedFeatures: ['docs', 'inline_auto'],
        allowedCategories: ['current_code', 'semantic_context', 'file_paths'],
        createdAt: '2026-12-26T00:00:00.000Z',
      },
    },
  };
  readonly calls: string[] = [];
  readonly updateCalls: unknown[] = [];
  readonly beginCalls: unknown[] = [];
  confirmResult: { ok: true } | { ok: false; code: string } = { ok: true };
  revokeResult: { ok: true; changed: boolean } | { ok: false; code: 'consentStoreUnavailable' } = {
    ok: true,
    changed: true,
  };
  knownKeys: Array<{ keyId: string; hostKey: string; provider: 'openaiCompatible'; origin: string; keyIdSuffix: string; isCurrent: boolean }> = [];
  confirmCalls = 0;
  cancelCalls = 0;
  setKeyResult: { ok: true } | { ok: false; code: string } = { ok: true };
  removeKeyResult: { ok: true } | { ok: false; code: string } = { ok: true };

  onStateChange(listener: (change: { epoch: number; cause: string; revision: number }) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emitState(): void {
    for (const listener of [...this.listeners]) {
      listener({ epoch: this.status.epoch, cause: 'test', revision: ++this.status.revision });
    }
  }
  recheckState(): Status {
    this.calls.push('recheck');
    return this.status;
  }
  getStatus(): Status {
    return this.status;
  }
  readSettings() {
    return { ...this.settings, connections: [...this.settings.connections], exclude: [...this.settings.exclude] };
  }
  async updateSettings(patch: Record<string, unknown>): Promise<{ ok: true; status: Status } | { ok: false; code: string }> {
    this.calls.push('update');
    this.updateCalls.push(patch);
    for (const key of ['enabled', 'inlineMode', 'activeConnection', 'model', 'baseUrl'] as const) {
      if (patch[key] !== undefined) (this.settings as Record<string, unknown>)[key] = patch[key];
    }
    if (patch.enabled !== undefined) this.status = { ...this.status, enabled: patch.enabled as boolean };
    if (patch.model !== undefined) this.status = { ...this.status, model: patch.model as string };
    if (patch.inlineMode !== undefined) {
      this.status = {
        ...this.status,
        inlineMode: patch.inlineMode as Status['inlineMode'],
        effectiveInlineMode:
          patch.inlineMode === 'auto' && this.status.consent.inlineAuto ? 'auto' : (patch.inlineMode as Status['inlineMode']),
      };
    }
    this.calls.push('recheck');
    return { ok: true, status: this.status };
  }
  getConsentDescriptor(profile?: unknown) {
    if (profile === undefined) return { ok: true as const, descriptor: LOCAL_DESCRIPTOR };
    return { ok: true as const, descriptor: endpointConsentDescriptor(this.status.serviceBase) };
  }
  beginConsent(kind: 'endpoint' | 'inlineAuto' | 'localDiscovery', selection: unknown) {
    this.calls.push(`begin:${kind}`);
    this.beginCalls.push(selection);
    const request: ConsentRequest = {
      requestId: `req-${kind}`,
      descriptor:
        kind === 'endpoint'
          ? endpointConsentDescriptor(this.status.serviceBase)
          : kind === 'inlineAuto'
            ? {
                kind: 'inlineAuto' as const,
                hostKey: 'local',
                hostLocation: { kind: 'local' as const },
                workspaceId: 'ws-1',
                connectionId: PROFILE.connectionId,
                protocol: PROFILE.protocol,
                provider: 'openaiCompatible' as const,
                serviceBase: this.status.serviceBase ?? 'http://127.0.0.1:11434/',
                allowedOperations: endpointConsentDescriptor(this.status.serviceBase).allowedOperations.filter(
                  (op) => op.operation === 'chat' || op.operation === 'fim',
                ),
                allowedCategories: ['current_code', 'semantic_context'] as const,
                policyVersion: LLM_POLICY_VERSION,
              }
            : LOCAL_DESCRIPTOR,
    };
    return { ok: true as const, request };
  }
  async confirmConsent(_request: ConsentRequest) {
    this.confirmCalls += 1;
    if (this.confirmResult.ok) {
      if (_request.descriptor.kind === 'inlineAuto') {
        this.status = {
          ...this.status,
          consent: { ...this.status.consent, inlineAuto: true },
          effectiveInlineMode: this.status.inlineMode === 'auto' ? 'auto' : this.status.effectiveInlineMode,
        };
        if (this.summary.ok) {
          this.summary = {
            ok: true,
            summary: {
              ...this.summary.summary,
              inlineAuto: {
                allowedOperations: _request.descriptor.allowedOperations,
                allowedCategories: _request.descriptor.allowedCategories,
                createdAt: '2026-12-26T00:00:00.000Z',
              },
            },
          };
        }
      } else if (_request.descriptor.kind === 'localDiscovery') {
        this.status = { ...this.status, consent: { ...this.status.consent, localDiscovery: true } };
      } else {
        this.status = { ...this.status, consent: { ...this.status.consent, endpoint: true } };
      }
    }
    return this.confirmResult;
  }
  cancelConsent(): void {
    this.cancelCalls += 1;
  }
  getConsentSummary() {
    return this.summary;
  }
  async revokeLLMConsent() {
    this.calls.push('revoke:endpoint');
    if (this.revokeResult.ok) {
      this.status = { ...this.status, consent: { endpoint: false, inlineAuto: false, localDiscovery: this.status.consent.localDiscovery } };
    }
    return this.revokeResult;
  }
  async revokeAutoConsent() {
    this.calls.push('revoke:auto');
    if (this.revokeResult.ok) this.status = { ...this.status, consent: { ...this.status.consent, inlineAuto: false } };
    return this.revokeResult;
  }
  async revokeLocalDiscoveryConsent() {
    this.calls.push('revoke:local');
    if (this.revokeResult.ok) this.status = { ...this.status, consent: { ...this.status.consent, localDiscovery: false } };
    return this.revokeResult;
  }
  showLlmLog(): void {
    this.calls.push('showLog');
  }
  showLastPrompt(): { opened: boolean } {
    this.calls.push('showLastPrompt');
    return { opened: false };
  }
  validateModel(model: string) {
    if (model.length === 0) return { ok: false as const, code: 'modelRequired' as const };
    if (model.length > 128 || /[\u0000-\u001f]/.test(model)) return { ok: false as const, code: 'modelInvalid' as const };
    return { ok: true as const };
  }
  manageKeys() {
    return {
      validateKey: (key: string) =>
        key.length > 0 && !/[\s]/.test(key) ? { ok: true as const } : { ok: false as const, code: 'keyInvalid' as const },
      listKnownKeys: () => ({ ok: true as const, keys: this.knownKeys }),
      setKey: async (key: string) => {
        this.calls.push('setKey');
        if (!key) return { ok: false as const, code: 'keyInvalid' as const };
        return this.setKeyResult;
      },
      removeKey: async () => {
        this.calls.push('removeKey');
        return this.removeKeyResult;
      },
    };
  }
}

function setup(gateway = new FakeGateway(), host = new FakeUiHost(), hooks?: Parameters<typeof createLlmUiController>[0]['hooks']) {
  const runtime = createLlmUiController({ gateway: gateway as unknown as LlmGateway, host, hooks });
  return { gateway, host, runtime };
}

describe('llm ui: sanitize, status, menus and snooze', () => {
  it('sanitizes dynamic UI text and preserves exact consent values only when safe', () => {
    expect(sanitizeUiText('a\n\u0000b\u202ec $(x) [y](command:z) <img> `code`', 100)).toBe(
      'abc $ (x) ［y］(command:z) ‹img› ˋcodeˋ',
    );
    expect(sanitizeUiText('ab\u200ec\u2028d', 100)).toBe('abcd');
    expect(sanitizeUiText('😀😀', 1)).toBe('😀');
    expect(consentValue('https://api.example/chat')).toBe('https://api.example/chat');
    expect(consentValue('https://api.example/\u202e')).toBeNull();
    expect(consentValue('')).toBeNull();
  });

  it('derives all status states, reasons and host locations without leaking URLs', () => {
    expect(deriveStatusModel(makeStatus({ enabled: false }), false)).toMatchObject({
      visible: false,
      state: 'off',
    });
    expect(deriveStatusModel(makeStatus({ trusted: false }), false)).toMatchObject({
      state: 'error',
      text: 'LLM: Error',
      shortReason: 'Restricted Mode',
    });
    expect(deriveStatusModel(makeStatus({ configError: { code: 'modelInvalid' } }), false).shortReason).toBe(
      'Configuration error',
    );
    expect(
      deriveStatusModel(makeStatus({ storageErrors: { consentStoreUnavailable: true } }), false).shortReason,
    ).toBe('Storage unavailable');
    expect(deriveStatusModel(makeStatus({ configured: false }), false)).toMatchObject({
      state: 'unconfigured',
      text: 'LLM: Setup',
      shortReason: 'Setup required',
    });
    expect(deriveStatusModel(makeStatus({ authBlocked: true }), false)).toMatchObject({
      state: 'warning',
      shortReason: 'Auth blocked',
    });
    expect(deriveStatusModel(makeStatus({ cooldownRemainingMs: 5 }), false).shortReason).toBe('Rate limited');
    expect(
      deriveStatusModel(makeStatus({ inlineMode: 'manual', effectiveInlineMode: 'off' }), false).shortReason,
    ).toBe('Inline mode unavailable');
    expect(deriveStatusModel(makeStatus({ inlineMode: 'auto', effectiveInlineMode: 'auto' }), true)).toMatchObject({
      state: 'warning',
      shortReason: 'Snoozed',
      autoActive: true,
    });
    const remote = deriveStatusModel(
      makeStatus({
        hostLocation: { kind: 'remote', remoteName: 'ssh\u202e-remote', hostIdShort: 'abcdef123456' },
        model: 'm'.repeat(200),
      }),
      false,
    );
    expect(remote.detail).not.toContain('http://');
    expect(remote.detail).not.toContain('\u202e');
    expect(remote.detail).toContain('abcdef123456');
    expect(remote.detail).not.toContain('m'.repeat(65));
  });

  it('builds status menu entries and context values according to state', () => {
    const ready = makeStatus({ consent: { endpoint: false, inlineAuto: false, localDiscovery: false } });
    const entries = menuEntries(ready, false).map((entry) => entry.id);
    expect(entries).toEqual(
      expect.arrayContaining(['configure', 'switchConnection', 'chooseModel', 'showLog', 'showLastPrompt', 'manageKey']),
    );
    expect(entries).not.toContain('revokeConsent');
    expect(entries).not.toContain('snoozeInline');
    const withConsent = menuEntries(
      makeStatus({
        consent: { endpoint: true, inlineAuto: true, localDiscovery: true },
        inlineMode: 'auto',
        effectiveInlineMode: 'auto',
      }),
      true,
    ).map((entry) => entry.id);
    expect(withConsent).toEqual(expect.arrayContaining(['cancelSnooze', 'revokeConsent', 'revokeAutoConsent', 'revokeLocalDiscoveryConsent']));
    const snooze = createInlineSnoozeService();
    const changes = vi.fn();
    snooze.onDidChange(changes);
    snooze.snooze();
    expect(snooze.isSnoozed()).toBe(true);
    snooze.snooze();
    expect(changes).toHaveBeenCalledTimes(1);
    snooze.reset('state');
    expect(snooze.isSnoozed()).toBe(false);
  });
});

describe('llm ui: controller, status item, commands and hooks', () => {
  it('creates status item only when enabled and updates context, focus and trust', async () => {
    const gateway = new FakeGateway();
    gateway.status = makeStatus({ enabled: false });
    gateway.settings.enabled = false;
    const host = new FakeUiHost();
    const { runtime } = setup(gateway, host);
    expect(host.statusItems).toHaveLength(0);
    expect(host.context.get('parser3-apus.llm.enabled')).toBe(false);
    expect(host.context.get('parser3-apus.llm.hasPreview')).toBe(false);

    gateway.status = makeStatus({ enabled: true });
    gateway.settings.enabled = true;
    gateway.emitState();
    expect(host.statusItems).toHaveLength(1);
    expect(host.statusItems[0]!.text).toBe('LLM: Ready');
    expect(host.statusItems[0]!.command).toEqual({ title: 'Show LLM Actions', command: 'parser3-apus.llm.showMenu' });
    expect(host.context.get('parser3-apus.llm.hasPreview')).toBe(false);

    gateway.status = { ...makeStatus({ enabled: false }), revision: 5 };
    gateway.emitState();
    expect(host.statusItems[0]!.disposed).toBe(true);

    gateway.status = { ...makeStatus({ trusted: false }), revision: 6 };
    host.focus();
    const activeItem = host.statusItems.at(-1)!;
    expect(activeItem.disposed).toBe(false);
    expect(activeItem.text).toBe('LLM: Error');
    expect(gateway.calls.filter((call) => call === 'recheck').length).toBeGreaterThan(3);
    runtime.dispose();
  });

  it('handles reentrant onStateChange during recheckState without recursion or duplicate storms', () => {
    const gateway = new FakeGateway();
    let reentered = false;
    const original = gateway.recheckState.bind(gateway);
    gateway.recheckState = () => {
      const result = original();
      if (!reentered) {
        reentered = true;
        gateway.emitState();
        gateway.emitState();
      }
      return result;
    };
    const host = new FakeUiHost();
    const { runtime } = setup(gateway, host);
    expect(reentered).toBe(true);
    expect(host.statusItems.length).toBeLessThanOrEqual(1);
    runtime.dispose();
  });

  it('runs baseline configure, model, inline mode, snooze, revoke and log commands safely', async () => {
    const gateway = new FakeGateway();
    const host = new FakeUiHost();
    const { runtime } = setup(gateway, host);

    host.quickPickResult = () => 'model';
    host.inputResult = ({ validateInput }) => {
      expect(validateInput?.('bad\u0000model')).toBeTruthy();
      expect(validateInput?.('good-model')).toBeUndefined();
      return 'good-model';
    };
    await host.executeCommand('parser3-apus.llm.configure');
    expect(gateway.updateCalls).toContainEqual({ model: 'good-model' });

    host.quickPickResult = () => 'manual';
    await host.executeCommand('parser3-apus.llm.inlineMode');
    expect(gateway.updateCalls).toContainEqual({ inlineMode: 'manual' });

    await host.executeCommand('parser3-apus.llm.showLog');
    await host.executeCommand('parser3-apus.llm.showLastPrompt');
    expect(gateway.calls).toEqual(expect.arrayContaining(['showLog', 'showLastPrompt']));

    gateway.status = makeStatus({
      inlineMode: 'auto',
      effectiveInlineMode: 'auto',
      consent: { endpoint: true, inlineAuto: true, localDiscovery: false },
    });
    gateway.emitState();
    await host.executeCommand('parser3-apus.llm.snoozeInline');
    expect(host.context.get('parser3-apus.llm.snoozed')).toBe(true);
    await host.executeCommand('parser3-apus.llm.cancelSnooze');
    expect(host.context.get('parser3-apus.llm.snoozed')).toBe(false);

    host.messageResult = (message) => (message.includes('Revoke') ? 'revoke' : undefined);
    await host.executeCommand('parser3-apus.llm.revokeAutoConsent');
    expect(gateway.calls).toContain('revoke:auto');
    runtime.dispose();
  });

  it('routes configure and chooseModel hooks with bound context helpers', async () => {
    const gateway = new FakeGateway();
    const host = new FakeUiHost();
    const configureLlm = vi.fn(async (ctx) => {
      expect(ctx.sanitizeUiText('<x>')).toBe('‹x›');
      expect(ctx.consentValue('https://a/')).toBe('https://a/');
      expect((ctx.gateway as Record<string, unknown>).beginConsent).toBeUndefined();
      expect((ctx.gateway as Record<string, unknown>).manageKeys).toBeUndefined();
      expect(ctx.gateway.getStatus()).toBe(gateway.status);
    });
    const chooseModel = vi.fn(async () => undefined);
    const { runtime } = setup(gateway, host, { configureLlm, chooseModel });
    await host.executeCommand('parser3-apus.llm.configure');
    await host.executeCommand('parser3-apus.llm.chooseModel');
    expect(configureLlm).toHaveBeenCalledTimes(1);
    expect(chooseModel).toHaveBeenCalledTimes(1);
    runtime.dispose();
  });
});

describe('llm ui: consent flows, keys and notifier', () => {
  it('runs endpoint consent flow with modal descriptor and internal auto chain', async () => {
    const gateway = new FakeGateway();
    const host = new FakeUiHost();
    gateway.status = makeStatus({ consent: { endpoint: false, inlineAuto: false, localDiscovery: false } });
    const { runtime } = setup(gateway, host);
    host.quickPickResult = (items) =>
      items.some((item) => item.value === 'docs') ? ['docs', 'inline_auto'] : ['file_paths'];
    host.messageResult = (message) => (message.includes('endpoint') ? 'allow' : 'allow');
    const result = await runtime.consentFlows.runEndpointConsentFlow(['docs'], { askInlineAuto: true });
    expect(result).toMatchObject({ ok: true, inlineAuto: 'granted' });
    expect(gateway.confirmCalls).toBe(2);
    expect(gateway.cancelCalls).toBe(0);
    expect(host.messageCalls.some((call) => call.options?.detail?.includes('http://127.0.0.1:11434/'))).toBe(true);
    runtime.dispose();
  });

  it('maps trust, busy, declined and stale outcomes and cancels pending consent requests', async () => {
    const gateway = new FakeGateway();
    const host = new FakeUiHost();
    const { runtime } = setup(gateway, host);
    gateway.status = makeStatus({ trusted: false });
    expect(await runtime.consentFlows.runEndpointConsentFlow(['docs'])).toEqual({
      ok: false,
      reason: 'untrusted',
    });
    gateway.status = makeStatus();
    host.quickPickResult = (items) =>
      items.some((item) => item.value === 'docs') ? ['docs'] : [];
    host.messageResult = () => 'cancel';
    expect(await runtime.consentFlows.runEndpointConsentFlow(['docs'])).toEqual({
      ok: false,
      reason: 'cancelled',
    });
    expect(gateway.cancelCalls).toBe(1);

    host.quickPickResult = (items) =>
      items.some((item) => item.value === 'docs') ? ['docs'] : [];
    const first = runtime.consentFlows.runEndpointConsentFlow(['docs']);
    const second = runtime.consentFlows.runEndpointConsentFlow(['docs']);
    await expect(second).resolves.toMatchObject({ ok: false, reason: 'busy' });
    await first;
    runtime.dispose();
  });

  it('validates keys, handles stale endpoints and shows synthetic current entry for empty key list', async () => {
    const gateway = new FakeGateway();
    const host = new FakeUiHost();
    const { runtime } = setup(gateway, host);
    host.inputResult = () => 'placeholder-key';
    expect(await runtime.consentFlows.promptSetKey({ provider: 'wrong' })).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(await runtime.consentFlows.promptSetKey()).toEqual({ ok: true });
    expect(gateway.calls).toContain('setKey');

    gateway.knownKeys = [];
    let offered: string[] = [];
    host.quickPickResult = (items) => {
      offered = items.map((item) => item.label);
      return '__set__';
    };
    host.inputResult = () => undefined;
    await runtime.consentFlows.runManageApiKeyFlow();
    expect(offered).toEqual(['Set API key…', 'Switch LLM Connection…']);
    runtime.dispose();
  });

  it('reports only static notifier errors with dedupe, silent codes and actions', async () => {
    const gateway = new FakeGateway();
    const host = new FakeUiHost();
    const { runtime } = setup(gateway, host);
    runtime.notifier.reportError({ code: 'cancelled' }, { feature: 'docs', userInitiated: true });
    runtime.notifier.reportError(
      { code: 'secretDetected', message: 'sk-leaked', body: 'hidden' },
      { feature: 'docs', userInitiated: true },
    );
    runtime.notifier.reportError(
      { code: 'secretDetected', body: 'hidden' },
      { feature: 'docs', userInitiated: false },
    );
    runtime.notifier.reportError(
      { code: 'secretDetected' },
      { feature: 'docs', userInitiated: true },
    );
    expect(host.messageCalls).toHaveLength(2);
    expect(host.messageCalls[0]!.message).not.toContain('sk-leaked');
    expect(host.messageCalls[0]!.message).not.toContain('hidden');

    runtime.notifier.reportError(
      { code: 'authRequired', status: 401, body: 'key-in-body' },
      { feature: 'docs', userInitiated: true },
    );
    expect(host.messageCalls.at(-1)!.kind).toBe('warning');
    expect(host.messageCalls.at(-1)!.options?.actions?.map((a) => a.id)).toEqual(['manageKey']);
    expect(host.messageCalls.at(-1)!.message).not.toContain('key-in-body');

    runtime.notifier.reportError(
      { code: 'authRequired', status: 401 },
      { feature: 'docs', userInitiated: true },
    );
    expect(
      host.messageCalls.filter((call) => call.options?.actions?.some((a) => a.id === 'manageKey')),
    ).toHaveLength(1);
    runtime.notifier.reportError(
      { code: 'authRequired', status: 401 },
      { feature: 'docs', userInitiated: false },
    );
    expect(
      host.messageCalls.filter((call) => call.options?.actions?.some((a) => a.id === 'manageKey')),
    ).toHaveLength(2);
    runtime.notifier.reset();
    runtime.notifier.reportError(
      { code: 'authRequired', status: 401 },
      { feature: 'docs', userInitiated: true },
    );
    expect(
      host.messageCalls.filter((call) => call.options?.actions?.some((a) => a.id === 'manageKey')),
    ).toHaveLength(3);
    runtime.dispose();
  });

  it('covers closed consent reasons, disabled key management, enable gating and revoke outcomes', async () => {
    const gateway = new FakeGateway();
    const host = new FakeUiHost();
    const { runtime } = setup(gateway, host);
    gateway.summary = {
      ok: true,
      summary: {
        endpoint: {
          provider: 'openaiCompatible',
          serviceBase: 'http://127.0.0.1:11434/',
          allowedOperations: endpointConsentDescriptor('http://127.0.0.1:11434/').allowedOperations,
          allowedFeatures: ['docs'],
          allowedCategories: ['current_code', 'semantic_context'],
          createdAt: '2026-12-26T00:00:00.000Z',
        },
      },
    };
    await expect(runtime.consentFlows.runInlineAutoConsentFlow()).resolves.toEqual({
      ok: false,
      reason: 'endpointConsentRequired',
    });
    const originalDescriptor = gateway.getConsentDescriptor.bind(gateway);
    gateway.getConsentDescriptor = () => ({ ok: false, code: 'configError' }) as never;
    await expect(runtime.consentFlows.runLocalDiscoveryConsentFlow()).resolves.toEqual({
      ok: false,
      reason: 'descriptorUnavailable',
    });
    gateway.getConsentDescriptor = originalDescriptor;

    gateway.status = makeStatus({ enabled: false, trusted: true });
    gateway.emitState();
    let labels: string[] = [];
    host.quickPickResult = (items) => {
      labels = items.map((item) => item.label);
      return '__set__';
    };
    await runtime.consentFlows.runManageApiKeyFlow();
    expect(labels).not.toContain('Switch LLM Connection…');
    expect(gateway.calls).not.toContain('setKey');
    expect(host.messageCalls.some((call) => call.message.includes('disabled'))).toBe(true);

    gateway.updateCalls.length = 0;
    await host.executeCommand('parser3-apus.llm.switchConnection');
    expect(gateway.updateCalls).toHaveLength(0);

    gateway.status = { ...makeStatus({ enabled: false, configError: { code: 'modelInvalid' } }), revision: 10 };
    host.quickPickCalls.length = 0;
    host.quickPickResult = () => 'cancel';
    await host.executeCommand('parser3-apus.llm.configure');
    const configureItems = host.quickPickCalls[0]!.items.map((item) => item.label);
    expect(configureItems).not.toContain('Enable LLM');

    gateway.status = { ...makeStatus(), revision: 11 };
    gateway.revokeResult = { ok: true, changed: false };
    host.messageResult = (message) => (message.includes('Revoke') ? 'revoke' : undefined);
    await host.executeCommand('parser3-apus.llm.revokeAutoConsent');
    expect(host.messageCalls.some((call) => call.message === 'Nothing to revoke.')).toBe(true);
    gateway.revokeResult = { ok: false, code: 'consentStoreUnavailable' };
    await host.executeCommand('parser3-apus.llm.revokeAutoConsent');
    expect(host.messageCalls.some((call) => call.kind === 'error')).toBe(true);
    runtime.dispose();
  });

  it('asserts manifest commands/menus, consent call order, no network before consent and Last Prompt isolation', async () => {
    const manifest = JSON.parse(
      (await import('node:fs')).readFileSync(
        new URL('../packages/extension/package.json', import.meta.url),
        'utf8',
      ),
    ) as {
      contributes?: {
        commands?: Array<{ command: string; title: string; category?: string }>;
        menus?: { commandPalette?: Array<{ command: string; when?: string }> };
      };
    };
    const commands = manifest.contributes?.commands ?? [];
    for (const id of [
      'parser3-apus.llm.configure',
      'parser3-apus.llm.chooseModel',
      'parser3-apus.llm.inlineMode',
      'parser3-apus.llm.snoozeInline',
      'parser3-apus.llm.cancelSnooze',
      'parser3-apus.llm.showLog',
      'parser3-apus.llm.showLastPrompt',
      'parser3-apus.llm.revokeConsent',
      'parser3-apus.llm.revokeAutoConsent',
      'parser3-apus.llm.revokeLocalDiscoveryConsent',
      'parser3-apus.llm.manageKey',
      'parser3-apus.llm.switchConnection',
      'parser3-apus.llm.showMenu',
    ]) {
      expect(commands.find((entry) => entry.command === id), id).toMatchObject({
        category: 'Parser3 APUS',
      });
    }
    const palette = manifest.contributes?.menus?.commandPalette ?? [];
    const whenOf = (id: string) => palette.find((entry) => entry.command === id)?.when;
    const titleOf = (id: string) => commands.find((entry) => entry.command === id)?.title;
    expect(titleOf('parser3-apus.llm.configure')).toBe('Configure LLM');
    expect(titleOf('parser3-apus.llm.chooseModel')).toBe('Choose Model…');
    expect(titleOf('parser3-apus.llm.inlineMode')).toBe('Inline Completion Mode…');
    expect(titleOf('parser3-apus.llm.snoozeInline')).toBe('Snooze Inline Completions');
    expect(titleOf('parser3-apus.llm.cancelSnooze')).toBe('Cancel Snooze');
    expect(titleOf('parser3-apus.llm.showLog')).toBe('Show LLM Log');
    expect(titleOf('parser3-apus.llm.showLastPrompt')).toBe('Show Last Prompt');
    expect(titleOf('parser3-apus.llm.revokeConsent')).toBe('Revoke LLM Consent');
    expect(titleOf('parser3-apus.llm.revokeAutoConsent')).toBe('Revoke Auto Consent');
    expect(titleOf('parser3-apus.llm.revokeLocalDiscoveryConsent')).toBe('Revoke Local Discovery Consent');
    expect(titleOf('parser3-apus.llm.manageKey')).toBe('Manage API Key');
    expect(titleOf('parser3-apus.llm.switchConnection')).toBe('Switch LLM Connection…');
    expect(titleOf('parser3-apus.llm.showMenu')).toBe('Show LLM Actions');
    expect(whenOf('parser3-apus.llm.chooseModel')).toBe('parser3-apus.llm.enabled');
    expect(whenOf('parser3-apus.llm.inlineMode')).toBe('parser3-apus.llm.enabled');
    expect(whenOf('parser3-apus.llm.showLastPrompt')).toBe('parser3-apus.llm.enabled');
    expect(whenOf('parser3-apus.llm.cancelSnooze')).toBe('parser3-apus.llm.snoozed');
    expect(whenOf('parser3-apus.llm.showLog')).toBeUndefined();
    expect(whenOf('parser3-apus.llm.configure')).toBeUndefined();
    expect(whenOf('parser3-apus.llm.manageKey')).toBeUndefined();
    expect(whenOf('parser3-apus.llm.revokeConsent')).toBe('parser3-apus.llm.hasConsent');
    expect(whenOf('parser3-apus.llm.revokeAutoConsent')).toBe('parser3-apus.llm.hasAutoConsent');
    expect(whenOf('parser3-apus.llm.revokeLocalDiscoveryConsent')).toBe('parser3-apus.llm.hasLocalDiscoveryConsent');
    expect(whenOf('parser3-apus.llm.showMenu')).toBe('false');
    expect(whenOf('parser3-apus.llm.switchConnection')).toBe('parser3-apus.llm.enabled && parser3-apus.llm.trusted');
    expect(whenOf('parser3-apus.llm.snoozeInline')).toBe('parser3-apus.llm.enabled && parser3-apus.llm.autoActive && !parser3-apus.llm.snoozed');

    const gateway = new FakeGateway();
    const host = new FakeUiHost();
    const { runtime } = setup(gateway, host);
    const order: string[] = [];
    const originalQuick = host.showQuickPick.bind(host);
    host.showQuickPick = async (items, options) => {
      order.push('quickPick');
      return originalQuick(items, options);
    };
    const originalBegin = gateway.beginConsent.bind(gateway);
    gateway.beginConsent = (kind, selection) => {
      order.push('beginConsent');
      return originalBegin(kind, selection);
    };
    const originalConfirm = gateway.confirmConsent.bind(gateway);
    gateway.confirmConsent = async (request) => {
      order.push('confirmConsent');
      return originalConfirm(request);
    };
    const originalMessage = host.showInformationMessage.bind(host);
    host.showInformationMessage = async (message, options) => {
      if (options?.modal) order.push('modal');
      return originalMessage(message, options);
    };
    host.quickPickResult = (items) =>
      items.some((item) => item.value === 'docs') ? ['docs'] : [];
    host.messageResult = () => 'allow';
    const beforeUpdates = gateway.updateCalls.length;
    const beforeCalls = gateway.calls.length;
    await runtime.consentFlows.runEndpointConsentFlow(['docs'], { askInlineAuto: false });
    expect(order.slice(0, 4)).toEqual(['quickPick', 'quickPick', 'beginConsent', 'modal']);
    expect(order.indexOf('modal')).toBeLessThan(order.indexOf('confirmConsent'));
    expect(gateway.updateCalls.length).toBe(beforeUpdates);
    expect(gateway.calls.slice(beforeCalls).some((call) => call.startsWith('send'))).toBe(false);

    await host.executeCommand('parser3-apus.llm.showLastPrompt');
    expect(gateway.calls).toContain('showLastPrompt');
    expect(host.messageCalls.filter((call) => call.message.includes('Last Prompt'))).toHaveLength(0);
    runtime.dispose();
  });
});
