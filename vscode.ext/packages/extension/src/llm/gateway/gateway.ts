import {
  FEATURE_CONTEXT_CONTRACT,
  LLM_POLICY_VERSION,
  MAX_PROMPT_CHARS,
  MAX_RETRY_AFTER_SECONDS,
  MAX_TOKENS_INLINE,
  PROBE_SET_VERSION,
  isProviderId,
  parseStrictFileUri,
} from '@parser3-apus/llm-contract';
import type {
  ChatParts,
  ConsentDescriptor,
  ConsentKind,
  ConsentOperationName,
  ConsentRequest,
  ConsentSelection,
  ConsentSummary,
  ContextItem,
  DataCategory,
  EndpointConsentDescriptor,
  EndpointDescriptor,
  EndpointOperationDescriptor,
  ErrorResult,
  FimMode,
  FimParts,
  HostLocation,
  LlmErrorKind,
  LlmErrorSubkind,
  LlmFeature,
  PreparedContext,
  PreparedItemMetadata,
  ProbeLocalResult,
  ProviderId,
  ReportEvent,
  SendModelsResult,
  SendResult,
  Settings,
  SettingsPatch,
  Status,
  TestConnectionResult,
  TextPart,
} from '@parser3-apus/llm-contract';
import {
  FIM_SMOKE_ALLOWLIST,
  buildChatRequest,
  buildFimRequest,
  buildTestConnectionRequest,
  describeConnection,
  getFimCapability as coreGetFimCapability,
  listRemoteModels,
  parseChatResponse,
  parseFimResponse,
  probeLocalModels,
  resolveEndpoint,
} from '../core';
import type { Auth, ProviderDescriptor, RequestClass } from '../core';
import {
  buildConsentRequestDescriptor,
  buildEndpointDescriptor,
  buildLocalDiscoveryDescriptor,
  describeEndpointProfile,
  inlineAutoValidForEndpoint,
  parseConsentStore,
  storedFromDescriptor,
  validateStoredConsent,
} from './consent';
import { evaluateWorkspacePath, filterContextItems, metadataForItems } from './egress';
import { deriveHostIdentity, sha256Hex } from './identity';
import {
  KeyService,
  createManageKeys,
  currentKeyTarget,
  keyPresentInIndex,
  readKeyIndex,
  validateKey,
  writeKeyIndex,
} from './keys';
import { LlmLogger, originOf, sanitizeReportEvent } from './logging';
import { computeSettingsPatch, loadSettings, settingsView, validateModel } from './settings';
import { scanForSecrets } from './secretscan';
import { httpJson } from '../core/transport';
import type { HttpJsonRequest, HttpJsonResult } from '../core/transport';
import type {
  ConsentStoreData,
  FilteredContextItem,
  GatewayHost,
  GatewayStateChange,
  KeyIndexEntry,
  OperationTokenState,
  PendingConsent,
  PreparedHandle,
  ResolvedSettings,
  StoredEndpointConsent,
  StoredInlineAutoConsent,
  StoredLocalDiscoveryConsent,
} from './types';
import {
  KEY_ID_PREFIX,
  MAX_ENDPOINT_CONSENTS,
  MIN_RETRY_REMAINING_MS,
  RETRY_JITTER_RATIO,
  RETRY_PAUSE_MS,
  errorResult,
} from './types';

type Listener = (change: GatewayStateChange) => void;

interface LoopState {
  readonly controller: AbortController;
  detach: () => void;
}

const TIMEOUT_BY_CLASS: Readonly<Record<RequestClass, number>> = Object.freeze({
  inline_auto: 5000,
  inline_manual: 20000,
  docs_fix: 60000,
  chat_cold_start: 120000,
  discovery_local: 1000,
  models_remote: 20000,
  test_connection: 20000,
});

const ALL_CATEGORIES: readonly DataCategory[] = Object.freeze([
  'current_code',
  'semantic_context',
  'file_paths',
  'diagnostics',
]);
const INLINE_CATEGORIES: readonly DataCategory[] = Object.freeze([
  'current_code',
  'semantic_context',
  'file_paths',
]);
const FIM_LABELS = new Set(['inline_prefix', 'inline_suffix']);
const CONSENT_OWN_KEYS = new Set(['endpoint', 'inlineAuto', 'localDiscovery', 'schemaVersion']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isoNow(ms: number): string {
  return new Date(ms).toISOString();
}

function consentRecordValidForEndpoint(
  endpoint: StoredEndpointConsent,
  descriptor: ProviderDescriptor,
): boolean {
  return endpoint.provider === 'openaiCompatible' && endpoint.serviceBase === descriptor.serviceBase;
}

export class LlmGatewayImpl {
  private readonly host: GatewayHost;
  private readonly derivedIdentity;
  private readonly logger: LlmLogger;
  private readonly keyService: KeyService;
  private settings: ResolvedSettings;
  private trusted: boolean;
  private consent: ConsentStoreData = { schemaVersion: 1 };
  private consentStoreUnavailable = false;
  private keyStoreUnavailable = false;
  private missingKeyIds = new Set<string>();
  private epoch = 0;
  private revision = 0;
  private readonly listeners = new Set<Listener>();
  private pendingConsents = new Map<string, PendingConsent>();
  private issuedConsentRequests = new WeakSet<object>();
  private handles = new WeakMap<object, PreparedHandle>();
  private handleById = new Map<string, PreparedHandle>();
  private tokens = new Map<string, OperationTokenState>();
  private inFlight = new Set<LoopState>();
  private authBlocked = new Set<string>();
  private cooldownUntil = new Map<string, number>();
  private lastPrompt: string | null = null;
  private ephemeralGeneration = 0;
  private disposed = false;
  private settingsWriteQueue: Promise<void> = Promise.resolve();
  private readonly fimAllowlist;

  constructor(
    host: GatewayHost,
    options: { readonly fimAllowlist?: typeof FIM_SMOKE_ALLOWLIST } = {},
  ) {
    this.host = host;
    this.fimAllowlist = options.fimAllowlist ?? FIM_SMOKE_ALLOWLIST;
    this.derivedIdentity = deriveHostIdentity(host.identity);
    this.logger = new LlmLogger(host);
    this.keyService = new KeyService(host);
    this.trusted = host.isWorkspaceTrusted();
    this.settings = loadSettings(host);
    this.initializeStores();
    this.host.secrets.onDidChange?.((keyId) => this.onSecretChanged(keyId));
    this.host.onDidGrantWorkspaceTrust?.(() => this.syncTrust('trustGranted'));
    this.host.onDidChangeConfiguration?.(() => {
      this.recheckState();
    });
    this.host.onDidChangeWorkspaceFolders?.(() => {
      this.bumpEpoch('workspaceFolders', { clearLastPrompt: true });
    });
  }

  private workspaceId(): string {
    const roots = this.host
      .getWorkspaceRoots()
      .map((root) => root.replace(/\\/g, '/'))
      .sort();
    return sha256Hex(['parser3-apus.llm.workspace.v1', ...roots].join('\0'));
  }

  private consentPayload(data: ConsentStoreData): Record<string, unknown> {
    return {
      schemaVersion: 1,
      endpoints: [...(data.endpoints ?? [])],
      inlineAutos: [...(data.inlineAutos ?? [])],
      ...(data.localDiscovery ? { localDiscovery: data.localDiscovery } : {}),
    };
  }

  private sameEndpointKey(
    a: StoredEndpointConsent | StoredInlineAutoConsent,
    b: StoredEndpointConsent | StoredInlineAutoConsent,
  ): boolean {
    return (
      a.workspaceId === b.workspaceId &&
      a.connectionId === b.connectionId &&
      a.protocol === b.protocol &&
      a.serviceBase === b.serviceBase
    );
  }

  private writeConsentDataAsync(data: ConsentStoreData): void {
    try {
      void Promise.resolve(
        this.host.globalState.update(this.derivedIdentity.consentStoreKey, this.consentPayload(data)),
      )
        .then(() => {
          if (this.consentStoreUnavailable) {
            this.consentStoreUnavailable = false;
            this.emitStateChange('storageRecovered');
          }
        })
        .catch(() => {
          this.consentStoreUnavailable = true;
          this.emitStateChange('storageError');
        });
    } catch {
      this.consentStoreUnavailable = true;
      this.emitStateChange('storageError');
    }
  }

  private removeConsentRecords(
    predicate: (record: StoredEndpointConsent | StoredInlineAutoConsent) => boolean,
  ): void {
    const endpoints = (this.consent.endpoints ?? []).filter((record) => !predicate(record));
    const inlineAutos = (this.consent.inlineAutos ?? []).filter((record) => !predicate(record));
    if (
      endpoints.length === (this.consent.endpoints ?? []).length &&
      inlineAutos.length === (this.consent.inlineAutos ?? []).length
    ) {
      return;
    }
    const next: ConsentStoreData = {
      schemaVersion: 1,
      endpoints,
      inlineAutos,
      ...(this.consent.localDiscovery ? { localDiscovery: this.consent.localDiscovery } : {}),
    };
    this.consent = next;
    this.writeConsentDataAsync(next);
  }

  private initializeStores(): void {
    const raw = this.host.globalState.get(this.derivedIdentity.consentStoreKey);
    const parsed = parseConsentStore(raw, this.derivedIdentity.hostKey, { allowCorrupted: true });
    if (!parsed.ok) {
      this.consent = { schemaVersion: 1 };
      this.tryCleanupConsentStore(this.consent);
      return;
    }
    let data = parsed.data;
    const endpoints = data.endpoints ?? [];
    const validAutos = (data.inlineAutos ?? []).filter((auto) =>
      endpoints.some((endpoint) => inlineAutoValidForEndpoint(auto, endpoint)),
    );
    if (validAutos.length !== (data.inlineAutos ?? []).length) {
      data = { ...data, inlineAutos: validAutos };
      parsed.dirty = true;
    }
    this.consent = { schemaVersion: 1, endpoints, inlineAutos: validAutos, ...(data.localDiscovery ? { localDiscovery: data.localDiscovery } : {}) };
    if (parsed.dirty || raw !== undefined) {
      const rawOk = parseConsentStore(raw, this.derivedIdentity.hostKey, { allowCorrupted: false });
      if (!rawOk.ok || rawOk.dirty) this.tryCleanupConsentStore(data);
    }
    const index = readKeyIndex(this.host);
    if (index.dirty) {
      void writeKeyIndex(this.host, index.data).catch(() => {
        this.keyStoreUnavailable = true;
        this.emitStateChange('storageError');
      });
    }
  }

  private tryCleanupConsentStore(data: ConsentStoreData): void {
    try {
      void Promise.resolve(
        this.host.globalState.update(this.derivedIdentity.consentStoreKey, this.consentPayload(data)),
      )
        .then(() => {
          if (this.consentStoreUnavailable) {
            this.consentStoreUnavailable = false;
            this.emitStateChange('storageRecovered');
          }
        })
        .catch(() => {
          this.consentStoreUnavailable = true;
          this.emitStateChange('storageError');
        });
    } catch {
      this.consentStoreUnavailable = true;
      this.emitStateChange('storageError');
    }
  }

  private emitStateChange(cause: string): void {
    this.revision += 1;
    const change: GatewayStateChange = { epoch: this.epoch, cause, revision: this.revision };
    for (const listener of [...this.listeners]) {
      try {
        listener(change);
      } catch {
        // Ошибка слушателя не должна ломать gateway.
      }
    }
  }

  private bumpEpoch(cause: string, options: { clearLastPrompt?: boolean; resetCooldown?: boolean; resetAuthBlock?: boolean; removeTokens?: boolean } = {}): void {
    this.epoch += 1;
    for (const state of [...this.inFlight]) {
      state.detach();
      state.controller.abort();
      this.inFlight.delete(state);
    }
    this.pendingConsents.clear();
    this.tokens.clear();
    if (options.removeTokens !== false) {
      this.handleById.clear();
    }
    if (options.clearLastPrompt !== false) this.clearLastPrompt();
    if (options.resetCooldown) this.cooldownUntil.clear();
    if (options.resetAuthBlock) this.authBlocked.clear();
    this.emitStateChange(cause);
  }

  private clearLastPrompt(): void {
    this.lastPrompt = null;
    try {
      this.host.showLastPrompt(null);
    } catch {
      // Ошибка хоста не должна ломать сброс состояния.
    }
  }

  private connectionIdForKeyId(keyId: string): string | undefined {
    const entry = readKeyIndex(this.host).data.keys.find((candidate) => candidate.keyId === keyId);
    return entry?.connectionId ?? this.settings.activeProfile?.connectionId;
  }

  private onSecretChanged(keyId: string): void {
    if (!keyId.startsWith(KEY_ID_PREFIX)) return;
    if (this.keyService.consumeOwnEvent(keyId)) return;
    const connectionId = this.connectionIdForKeyId(keyId);
    if (connectionId) {
      this.removeConsentRecords((record) => record.connectionId === connectionId);
    }
    this.recheckSecretPresence(keyId);
    this.bumpEpoch('secretChanged', {
      clearLastPrompt: true,
      resetAuthBlock: true,
      resetCooldown: false,
    });
  }

  private recheckSecretPresence(keyId: string): void {
    void this.host.secrets
      .get(keyId)
      .then((value) => {
        if (value === undefined) this.missingKeyIds.add(keyId);
        else this.missingKeyIds.delete(keyId);
        this.emitStateChange('secretPresence');
      })
      .catch(() => {
        this.keyStoreUnavailable = true;
        this.emitStateChange('storageError');
      });
  }

  private syncTrust(cause: string): void {
    const nowTrusted = this.host.isWorkspaceTrusted();
    if (nowTrusted === this.trusted) return;
    this.trusted = nowTrusted;
    if (!nowTrusted) {
      this.bumpEpoch(cause, {
        clearLastPrompt: true,
        resetCooldown: true,
        resetAuthBlock: false,
      });
      this.clearLastPrompt();
    } else {
      this.emitStateChange(cause);
    }
  }

  recheckState(): Status {
    this.syncTrust('recheck');
    const rawConsent = this.host.globalState.get(this.derivedIdentity.consentStoreKey);
    const parsedConsent = parseConsentStore(rawConsent, this.derivedIdentity.hostKey, { allowCorrupted: false });
    if (parsedConsent.ok && !parsedConsent.dirty) {
      if (JSON.stringify(this.consentPayload(parsedConsent.data)) !== JSON.stringify(this.consentPayload(this.consent))) {
        this.consent = parsedConsent.data;
        this.bumpEpoch('consentReload');
      }
    } else {
      const empty: ConsentStoreData = { schemaVersion: 1, endpoints: [], inlineAutos: [] };
      const changed =
        (this.consent.endpoints ?? []).length > 0 ||
        (this.consent.inlineAutos ?? []).length > 0 ||
        this.consent.localDiscovery !== undefined;
      this.consent = empty;
      if (changed) this.bumpEpoch('consentCorrupted');
      if (rawConsent !== undefined) this.tryCleanupConsentStore(empty);
    }
    const keyIndex = readKeyIndex(this.host);
    if (keyIndex.dirty) {
      void writeKeyIndex(this.host, keyIndex.data).catch(() => {
        this.keyStoreUnavailable = true;
        this.emitStateChange('storageError');
      });
    }
    const reloaded = loadSettings(this.host);
    const comparable = (value: ResolvedSettings) =>
      JSON.stringify({
        view: settingsView(value),
        configError: value.configError ?? null,
        modelEmpty: value.modelEmpty,
      });
    if (comparable(reloaded) !== comparable(this.settings)) {
      const prev = this.settings;
      this.settings = reloaded;
      this.applySettingsTransition(prev, reloaded, 'recheck');
    }
    return this.getStatus();
  }

  private applySettingsTransition(prev: ResolvedSettings, next: ResolvedSettings, cause: string): void {
    const prevBase = prev.descriptor?.serviceBase;
    const nextBase = next.descriptor?.serviceBase;
    const prevId = prev.activeProfile?.connectionId;
    const nextId = next.activeProfile?.connectionId;
    const endpointChanged =
      prevBase !== nextBase ||
      prev.descriptor?.origin !== next.descriptor?.origin ||
      prev.descriptor?.protocol !== next.descriptor?.protocol;
    const sameConnectionChanged =
      endpointChanged && prevId !== undefined && nextId !== undefined && prevId === nextId;
    if (!next.enabled && prev.enabled) {
      this.bumpEpoch(cause, { clearLastPrompt: true, resetCooldown: true, resetAuthBlock: true });
      return;
    }
    if (sameConnectionChanged) {
      this.bumpEpoch(cause, { clearLastPrompt: true, resetCooldown: true, resetAuthBlock: true });
      this.removeConsentRecords((record) => record.connectionId === prevId);
      return;
    }
    if (endpointChanged) {
      this.bumpEpoch(cause, { clearLastPrompt: true, resetCooldown: true, resetAuthBlock: true });
      return;
    }
    if (prev.model !== next.model) {
      this.bumpEpoch(cause, { clearLastPrompt: true, resetCooldown: false, resetAuthBlock: false });
      return;
    }
    if (
      prev.exclude.join('\0') !== next.exclude.join('\0') ||
      prev.language !== next.language
    ) {
      this.bumpEpoch(cause, { clearLastPrompt: true, resetCooldown: false, resetAuthBlock: false });
      return;
    }
    if (prev.inlineMode !== next.inlineMode) {
      if (prev.inlineMode === 'auto' && next.inlineMode !== 'auto') {
        const workspaceId = this.workspaceId();
        this.removeConsentRecords(
          (record) => record.kind === 'inlineAuto' && record.workspaceId === workspaceId,
        );
        this.bumpEpoch('inlineModeChanged', { clearLastPrompt: true });
        return;
      }
      this.emitStateChange(cause);
      return;
    }
    this.emitStateChange(cause);
  }

  private removeEndpointConsentsNow(): void {
    const connectionId = this.settings.activeProfile?.connectionId;
    if (!connectionId) return;
    this.removeConsentRecords((record) => record.connectionId === connectionId);
  }

  private async persistConsent(next: ConsentStoreData): Promise<boolean> {
    try {
      await this.host.globalState.update(
        this.derivedIdentity.consentStoreKey,
        this.consentPayload(next),
      );
      this.consent = {
        schemaVersion: 1,
        endpoints: [...(next.endpoints ?? [])],
        inlineAutos: [...(next.inlineAutos ?? [])],
        ...(next.localDiscovery ? { localDiscovery: next.localDiscovery } : {}),
      };
      this.consentStoreUnavailable = false;
      return true;
    } catch {
      this.consentStoreUnavailable = true;
      this.emitStateChange('storageError');
      return false;
    }
  }

  private async removeKeysForConnections(connectionIds: readonly string[]): Promise<void> {
    if (connectionIds.length === 0) return;
    const index = readKeyIndex(this.host);
    const remaining: KeyIndexEntry[] = [];
    let changed = false;
    for (const entry of index.data.keys) {
      if (entry.hostKey !== this.derivedIdentity.hostKey || !connectionIds.includes(entry.connectionId)) {
        remaining.push(entry);
        continue;
      }
      try {
        this.keyService.markOwnEvent(entry.keyId);
        await this.host.secrets.delete(entry.keyId);
        changed = true;
      } catch {
        this.keyStoreUnavailable = true;
        this.emitStateChange('storageError');
        remaining.push(entry);
      }
    }
    if (!changed) return;
    try {
      await writeKeyIndex(this.host, { keys: remaining });
    } catch {
      this.keyStoreUnavailable = true;
      this.emitStateChange('storageError');
    }
  }

  readSettings(): Settings {
    return settingsView(this.settings);
  }

  async updateSettings(patch: SettingsPatch): Promise<{ ok: true; status: Status } | { ok: false; code: string }> {
    this.syncTrust('updateSettings');
    if (!this.trusted) return { ok: false, code: 'untrusted' };
    const result = computeSettingsPatch(this.settings, patch);
    if (!result.ok) return { ok: false, code: 'configError' };
    const prev = this.settings;
    this.settings = result.next;
    this.applySettingsTransition(prev, result.next, 'settings');
    const prevById = new Map(prev.connections.map((profile) => [profile.connectionId, profile]));
    const nextIds = new Set(result.next.connections.map((profile) => profile.connectionId));
    const removedIds = prev.connections
      .map((profile) => profile.connectionId)
      .filter((id) => !nextIds.has(id));
    const changedIds: string[] = [];
    for (const profile of result.next.connections) {
      const before = prevById.get(profile.connectionId);
      if (
        before &&
        (before.baseUrl !== profile.baseUrl ||
          before.preset !== profile.preset ||
          before.protocol !== profile.protocol)
      ) {
        changedIds.push(profile.connectionId);
      }
    }
    const go = async () => {
      const values = result.values;
      if (Object.keys(values).length > 0) {
        await this.settingsWriteQueue.catch(() => {});
        await this.host.updateGlobalSettings(values);
      }
    };
    try {
      await go();
    } catch {
      return { ok: false, code: 'configError' };
    }
    if (changedIds.length > 0) {
      this.removeConsentRecords((record) => changedIds.includes(record.connectionId));
    }
    if (removedIds.length > 0) {
      this.removeConsentRecords((record) => removedIds.includes(record.connectionId));
      await this.removeKeysForConnections(removedIds);
    }
    return { ok: true, status: this.getStatus() };
  }

  getStatus(): Status {
    const settings = this.settings;
    const descriptor = settings.descriptor;
    const target = currentKeyTarget(this.derivedIdentity, settings);
    const keyPresent = Boolean(target && keyPresentInIndex(this.host, target.keyId) && !this.missingKeyIds.has(target.keyId));
    const endpointConsent = this.validEndpointConsent();
    const autoConsent = this.validInlineAutoConsent(endpointConsent);
    const consent = {
      endpoint: Boolean(endpointConsent),
      inlineAuto: Boolean(autoConsent),
      localDiscovery: Boolean(this.validLocalDiscoveryConsent()),
    };
    const keyRequired = descriptor?.auth === 'required';
    const trusted = this.trusted;
    const enabled = settings.enabled;
    const endpointManual =
      consent.endpoint === true && endpointConsent?.allowedFeatures.includes('inline_manual') === true;
    const endpointAuto =
      consent.endpoint === true &&
      consent.inlineAuto === true &&
      endpointConsent?.allowedFeatures.includes('inline_auto') === true;
    const effectiveInlineMode =
      !trusted || !enabled
        ? 'off'
        : settings.inlineMode === 'auto'
          ? endpointAuto
            ? 'auto'
            : endpointManual
              ? 'manual'
              : 'off'
          : settings.inlineMode === 'manual'
            ? endpointManual
              ? 'manual'
              : 'off'
            : 'off';
    const configError = settings.configError;
    const configured =
      !configError &&
      !settings.modelEmpty &&
      consent.endpoint &&
      (!keyRequired || keyPresent);
    const authBlocked = descriptor ? this.authBlocked.has(descriptor.serviceBase) : false;
    const cooldown = descriptor ? this.cooldownUntil.get(descriptor.serviceBase) : undefined;
    const cooldownRemainingMs = cooldown && cooldown > this.host.now() ? cooldown - this.host.now() : 0;
    const storageErrors: { keyStoreUnavailable?: boolean; consentStoreUnavailable?: boolean } = {};
    if (this.keyStoreUnavailable) storageErrors.keyStoreUnavailable = true;
    if (this.consentStoreUnavailable) storageErrors.consentStoreUnavailable = true;
    return Object.freeze({
      hostKey: this.derivedIdentity.hostKey,
      hostLocation: this.derivedIdentity.hostLocation,
      enabled,
      trusted,
      provider: 'openaiCompatible',
      model: settings.model,
      ...(settings.activeProfile ? { connectionId: settings.activeProfile.connectionId, connectionLabel: settings.activeProfile.label } : {}),
      ...(descriptor ? { serviceBase: descriptor.serviceBase } : {}),
      inlineMode: settings.inlineMode,
      effectiveInlineMode,
      modelEmpty: settings.modelEmpty,
      keyRequired: Boolean(keyRequired),
      keyPresent,
      configured,
      ...(configError ? { configError: { code: configError } } : {}),
      ...(Object.keys(storageErrors).length > 0 ? { storageErrors } : {}),
      consent,
      authBlocked,
      cooldownRemainingMs,
      epoch: this.epoch,
      revision: this.revision,
    });
  }

  onStateChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private validEndpointConsent(): StoredEndpointConsent | undefined {
    const descriptor = this.settings.descriptor;
    if (!descriptor) return undefined;
    const connectionId = this.settings.activeProfile?.connectionId;
    if (!connectionId) return undefined;
    const workspaceId = this.workspaceId();
    const endpoint = (this.consent.endpoints ?? []).find(
      (record) =>
        record.hostKey === this.derivedIdentity.hostKey &&
        record.workspaceId === workspaceId &&
        record.policyVersion === LLM_POLICY_VERSION &&
        record.connectionId === connectionId &&
        record.protocol === descriptor.protocol &&
        consentRecordValidForEndpoint(record, descriptor),
    );
    return endpoint;
  }

  private validInlineAutoConsent(endpoint: StoredEndpointConsent | undefined): StoredInlineAutoConsent | undefined {
    if (!endpoint) return undefined;
    const workspaceId = this.workspaceId();
    const auto = (this.consent.inlineAutos ?? []).find(
      (record) =>
        record.hostKey === this.derivedIdentity.hostKey &&
        record.policyVersion === LLM_POLICY_VERSION &&
        record.workspaceId === workspaceId &&
        record.connectionId === endpoint.connectionId &&
        record.protocol === endpoint.protocol &&
        record.serviceBase === endpoint.serviceBase &&
        inlineAutoValidForEndpoint(record, endpoint),
    );
    return auto;
  }

  private validLocalDiscoveryConsent(): StoredLocalDiscoveryConsent | undefined {
    const local = this.consent.localDiscovery;
    if (!local) return undefined;
    if (
      local.hostKey !== this.derivedIdentity.hostKey ||
      local.policyVersion !== LLM_POLICY_VERSION ||
      local.probeSetVersion !== PROBE_SET_VERSION
    ) {
      return undefined;
    }
    return local;
  }

  describeEndpoint(profileOrProvider: unknown, baseUrl?: unknown, preset?: unknown): { ok: true; descriptor: EndpointDescriptor } | { ok: false; code: 'providerInvalid' | 'baseUrlInvalid' } {
    let descriptor: ProviderDescriptor | undefined;
    if (isPlainRecord(profileOrProvider)) {
      const resolved = describeEndpointProfile(profileOrProvider);
      if (!resolved.ok) return resolved;
      descriptor = resolved.descriptor;
    } else {
      if (typeof profileOrProvider !== 'string' || !isProviderId(profileOrProvider)) {
        return { ok: false, code: 'providerInvalid' };
      }
      const candidatePreset = typeof preset === 'string' ? preset : undefined;
      if (candidatePreset !== undefined && !['deepseek', 'cloudRuEvolution', 'lmStudio', 'llamaCpp', 'ollama'].includes(candidatePreset)) {
        return { ok: false, code: 'providerInvalid' };
      }
      const resolved = describeConnection({
        connectionId: 'describe',
        label: 'Descriptor',
        protocol: 'openaiChatCompletions',
        ...(candidatePreset ? { preset: candidatePreset as never } : {}),
        baseUrl: typeof baseUrl === 'string' ? baseUrl : '',
        model: '',
      });
      if (!resolved.ok) return { ok: false, code: 'baseUrlInvalid' };
      descriptor = resolved.descriptor;
    }
    return { ok: true, descriptor: buildEndpointDescriptor(descriptor) };
  }

  getConsentDescriptor(profile?: unknown): { ok: true; descriptor: EndpointConsentDescriptor | import('@parser3-apus/llm-contract').LocalDiscoveryDescriptor } | { ok: false; code: 'providerInvalid' | 'baseUrlInvalid' } {
    if (profile === undefined) {
      return { ok: true, descriptor: buildLocalDiscoveryDescriptor(this.derivedIdentity) };
    }
    const described = this.describeEndpoint(profile);
    if (!described.ok) return described;
    const descriptor = described.descriptor;
    return {
      ok: true,
      descriptor: Object.freeze({
        ...descriptor,
        kind: 'endpoint',
        hostKey: this.derivedIdentity.hostKey,
        hostLocation: this.derivedIdentity.hostLocation,
        workspaceId: this.workspaceId(),
        connectionId: this.settings.activeProfile?.connectionId ?? 'describe',
        protocol: 'openaiChatCompletions' as const,
        allowedOperations: descriptor.operations,
        allowedFeatures: Object.freeze(['docs', 'inline_manual', 'inline_auto', 'fix'] as LlmFeature[]),
        allowedCategories: ALL_CATEGORIES,
      }),
    };
  }

  beginConsent(kind: ConsentKind, selection: ConsentSelection | Record<string, never>): { ok: true; request: ConsentRequest } | { ok: false; code: string } {
    this.syncTrust('beginConsent');
    if (!this.trusted) return { ok: false, code: 'untrusted' };
    if (this.consentStoreUnavailable) return { ok: false, code: 'consentStoreUnavailable' };
    if (kind !== 'endpoint' && kind !== 'inlineAuto' && kind !== 'localDiscovery') {
      return { ok: false, code: 'invalidConsentSelection' };
    }
    let descriptor: ProviderDescriptor | undefined;
    if (kind !== 'localDiscovery') {
      if (this.settings.configError || !this.settings.descriptor) {
        return { ok: false, code: 'configError' };
      }
      descriptor = this.settings.descriptor;
    }
    const workspaceId = this.workspaceId();
    const built = buildConsentRequestDescriptor(
      this.derivedIdentity,
      kind,
      descriptor ?? ({} as ProviderDescriptor),
      selection,
      workspaceId,
    );
    if (!built.ok) return { ok: false, code: built.code };
    if (kind === 'inlineAuto') {
      const endpoint = this.validEndpointConsent();
      if (!endpoint || !endpoint.allowedFeatures.includes('inline_auto')) {
        return { ok: false, code: 'operationNotAllowed' };
      }
    }
    const requestId = `consent-${this.host.random().toString(16).slice(2)}-${this.epoch}`;
    const createdAt = isoNow(this.host.now());
    const stored = storedFromDescriptor(
      built.descriptor,
      this.derivedIdentity.hostKey,
      createdAt,
      workspaceId,
      this.settings.activeProfile?.connectionId ?? '',
      this.settings.descriptor?.protocol ?? 'openaiChatCompletions',
    );
    const pending: PendingConsent = {
      requestId,
      kind,
      hostKey: this.derivedIdentity.hostKey,
      epoch: this.epoch,
      descriptor: built.descriptor,
      stored,
      createdAt: this.host.now(),
    };
    this.pendingConsents.set(requestId, pending);
    const request: ConsentRequest = Object.freeze({
      requestId,
      descriptor: built.descriptor,
    });
    this.issuedConsentRequests.add(request);
    return { ok: true, request };
  }

  async confirmConsent(request: ConsentRequest): Promise<{ ok: true } | { ok: false; code: string }> {
    this.syncTrust('confirmConsent');
    if (!this.trusted) return { ok: false, code: 'untrusted' };
    if (!isPlainRecord(request) || typeof request.requestId !== 'string') {
      return { ok: false, code: 'consentStale' };
    }
    const pending = this.pendingConsents.get(request.requestId);
    if (!pending || !this.issuedConsentRequests.has(request)) {
      return { ok: false, code: 'consentStale' };
    }
    if (pending.epoch !== this.epoch) return { ok: false, code: 'consentStale' };
    if (JSON.stringify(request.descriptor) !== JSON.stringify(pending.descriptor)) {
      return { ok: false, code: 'consentStale' };
    }
    if (pending.hostKey !== this.derivedIdentity.hostKey) return { ok: false, code: 'consentStale' };
    if (pending.kind === 'endpoint') {
      const descriptor = this.settings.descriptor;
      if (!descriptor || this.settings.configError) return { ok: false, code: 'configError' };
      if (pending.descriptor.kind !== 'endpoint') return { ok: false, code: 'consentStale' };
      if (pending.descriptor.serviceBase !== descriptor.serviceBase) {
        return { ok: false, code: 'consentStale' };
      }
    }
    if (pending.kind === 'inlineAuto') {
      const endpoint = this.validEndpointConsent();
      if (!endpoint) return { ok: false, code: 'operationNotAllowed' };
      if (!endpoint.allowedFeatures.includes('inline_auto')) return { ok: false, code: 'operationNotAllowed' };
      if (pending.stored.kind !== 'inlineAuto') return { ok: false, code: 'consentStale' };
      for (const op of pending.stored.allowedOperations) {
        if (!endpoint.allowedOperations.some((candidate) => candidate.operation === op.operation && candidate.method === op.method && candidate.pathname === op.pathname)) {
          return { ok: false, code: 'operationNotAllowed' };
        }
      }
      for (const cat of pending.stored.allowedCategories) {
        if (!endpoint.allowedCategories.includes(cat)) return { ok: false, code: 'categoryNotAllowed' };
      }
    }
    if ('workspaceId' in pending.stored && pending.stored.workspaceId !== this.workspaceId()) {
      return { ok: false, code: 'consentStale' };
    }
    let next: ConsentStoreData;
    const endpoints = [...(this.consent.endpoints ?? [])];
    const inlineAutos = [...(this.consent.inlineAutos ?? [])];
    if (pending.stored.kind === 'endpoint') {
      const existing = endpoints.some((record) => this.sameEndpointKey(record, pending.stored as StoredEndpointConsent));
      if (!existing && endpoints.length >= MAX_ENDPOINT_CONSENTS) {
        return { ok: false, code: 'invalidConsentSelection' };
      }
      const nextEndpoints = [
        ...endpoints.filter((record) => !this.sameEndpointKey(record, pending.stored as StoredEndpointConsent)),
        pending.stored,
      ];
      const nextAutos = inlineAutos
        .filter((record) => !this.sameEndpointKey(record, pending.stored as StoredEndpointConsent))
        .concat(
          inlineAutos.filter(
            (record) =>
              this.sameEndpointKey(record, pending.stored as StoredEndpointConsent) &&
              inlineAutoValidForEndpoint(record, pending.stored as StoredEndpointConsent),
          ),
        );
      next = {
        schemaVersion: 1,
        endpoints: nextEndpoints,
        inlineAutos: nextAutos,
        ...(this.consent.localDiscovery ? { localDiscovery: this.consent.localDiscovery } : {}),
      };
    } else if (pending.stored.kind === 'inlineAuto') {
      const nextAutos = [
        ...inlineAutos.filter((record) => !this.sameEndpointKey(record, pending.stored as StoredInlineAutoConsent)),
        pending.stored,
      ];
      next = { ...this.consent, schemaVersion: 1, endpoints, inlineAutos: nextAutos };
    } else {
      next = { ...this.consent, schemaVersion: 1, endpoints, inlineAutos, localDiscovery: pending.stored };
    }
    const ok = await this.persistConsent(next);
    this.pendingConsents.delete(pending.requestId);
    if (!ok) return { ok: false, code: 'consentStoreUnavailable' };
    this.bumpEpoch('consent');
    return { ok: true };
  }

  cancelConsent(request: ConsentRequest): void {
    if (isPlainRecord(request) && typeof request.requestId === 'string') {
      this.pendingConsents.delete(request.requestId);
    }
  }

  async revokeLLMConsent(): Promise<{ ok: true; changed: boolean } | { ok: false; code: 'consentStoreUnavailable' }> {
    const workspaceId = this.workspaceId();
    const endpoints = (this.consent.endpoints ?? []).filter((record) => record.workspaceId !== workspaceId);
    const inlineAutos = (this.consent.inlineAutos ?? []).filter((record) => record.workspaceId !== workspaceId);
    const changed =
      endpoints.length !== (this.consent.endpoints ?? []).length ||
      inlineAutos.length !== (this.consent.inlineAutos ?? []).length;
    const next: ConsentStoreData = {
      schemaVersion: 1,
      endpoints,
      inlineAutos,
      ...(this.consent.localDiscovery ? { localDiscovery: this.consent.localDiscovery } : {}),
    };
    const ok = await this.persistConsent(next);
    this.bumpEpoch('revokeConsent', {
      clearLastPrompt: true,
      resetCooldown: true,
      resetAuthBlock: true,
    });
    if (!ok) return { ok: false, code: 'consentStoreUnavailable' };
    return { ok: true, changed };
  }

  async revokeAutoConsent(): Promise<{ ok: true; changed: boolean } | { ok: false; code: 'consentStoreUnavailable' }> {
    const workspaceId = this.workspaceId();
    const inlineAutos = (this.consent.inlineAutos ?? []).filter((record) => record.workspaceId !== workspaceId);
    const changed = inlineAutos.length !== (this.consent.inlineAutos ?? []).length;
    const next: ConsentStoreData = { ...this.consent, schemaVersion: 1, inlineAutos };
    const ok = await this.persistConsent(next);
    this.bumpEpoch('revokeAutoConsent', { clearLastPrompt: true });
    if (!ok) return { ok: false, code: 'consentStoreUnavailable' };
    return { ok: true, changed };
  }

  async revokeLocalDiscoveryConsent(): Promise<{ ok: true; changed: boolean } | { ok: false; code: 'consentStoreUnavailable' }> {
    const changed = Boolean(this.consent.localDiscovery);
    const next: ConsentStoreData = { ...this.consent, schemaVersion: 1, localDiscovery: undefined };
    const ok = await this.persistConsent(next);
    this.epoch += 1;
    for (const state of [...this.inFlight]) {
      state.detach();
      state.controller.abort();
      this.inFlight.delete(state);
    }
    this.emitStateChange('revokeLocalDiscovery');
    if (!ok) return { ok: false, code: 'consentStoreUnavailable' };
    return { ok: true, changed };
  }

  getConsentSummary(): { ok: true; summary: ConsentSummary } | { ok: false; code: 'consentStoreUnavailable' } {
    if (this.consentStoreUnavailable) return { ok: false, code: 'consentStoreUnavailable' };
    const endpoint = this.validEndpointConsent();
    const auto = this.validInlineAutoConsent(endpoint);
    const local = this.validLocalDiscoveryConsent();
    const summary: {
      endpoint?: ConsentSummary['endpoint'];
      inlineAuto?: ConsentSummary['inlineAuto'];
      localDiscovery?: ConsentSummary['localDiscovery'];
    } = {};
    if (endpoint) {
      summary.endpoint = {
        provider: endpoint.provider,
        serviceBase: endpoint.serviceBase,
        allowedOperations: endpoint.allowedOperations,
        allowedFeatures: endpoint.allowedFeatures,
        allowedCategories: endpoint.allowedCategories,
        createdAt: endpoint.createdAt,
      };
    }
    if (auto) {
      summary.inlineAuto = {
        allowedOperations: auto.allowedOperations,
        allowedCategories: auto.allowedCategories,
        createdAt: auto.createdAt,
      };
    }
    if (local) {
      summary.localDiscovery = {
        probeSetVersion: local.probeSetVersion,
        createdAt: local.createdAt,
      };
    }
    return { ok: true, summary };
  }

  showLlmLog(): void {
    this.logger.show();
  }

  showLastPrompt(): { opened: boolean } {
    this.recheckState();
    if (!this.trusted) {
      this.clearLastPrompt();
      this.host.showStaticMessage?.('LLM features are disabled until the workspace is trusted.');
      return { opened: false };
    }
    if (!this.lastPrompt) {
      this.host.showStaticMessage?.('No LLM prompt has been sent yet.');
      return { opened: false };
    }
    const opened = this.host.showLastPrompt(this.lastPrompt);
    return { opened };
  }

  clearEphemeral(): void {
    this.ephemeralGeneration += 1;
    this.clearLastPrompt();
    this.tokens.clear();
    this.handleById.clear();
    this.pendingConsents.clear();
    this.emitStateChange('ephemeralCleared');
  }

  reportEvent(raw: ReportEvent): void {
    const event = sanitizeReportEvent(raw);
    if (!event) return;
    this.logger.log({
      event: event.event,
      hostKey: this.derivedIdentity.hostKey,
      provider: 'openaiCompatible',
      feature: event.feature,
      ...(event.code ? { code: event.code } : {}),
      ...(event.status ? { status: event.status } : {}),
      ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
      ...(event.tokenCounts ? { tokenCounts: event.tokenCounts } : {}),
    });
  }

  validateModel(model: string): { ok: true } | { ok: false; code: 'modelRequired' | 'modelInvalid' } {
    return validateModel(model);
  }

  prepareContext(
    feature: LlmFeature,
    current: { uri: string; version: number },
    items: readonly ContextItem[],
    contextFlags?: Readonly<Record<string, boolean>>,
  ): { ok: true; handle: PreparedContext } | ErrorResult {
    this.syncTrust('prepareContext');
    if (!this.trusted) return errorResult('untrusted');
    if (this.settings.configError) return errorResult('configError');
    if (!this.settings.descriptor) return errorResult('configError');
    const endpoint = this.validEndpointConsent();
    if (!endpoint) return errorResult('consentRequired');
    if (!endpoint.allowedFeatures.includes(feature)) return errorResult('operationNotAllowed');
    const filtered = filterContextItems(this.host, this.settings, endpoint, {
      feature,
      current,
      items,
      ...(contextFlags ? { contextFlags } : {}),
    });
    if (!filtered.ok) {
      if (feature === 'inline_auto' && (filtered.code === 'sourceNotAllowed' || filtered.code === 'filterFailed')) {
        return errorResult('notEligible');
      }
      return errorResult(filtered.code);
    }
    const handleId = `handle-${this.host.random().toString(16).slice(2)}-${this.revision}`;
    const fingerprint = sha256Hex(
      JSON.stringify({
        feature,
        uri: current.uri,
        version: current.version,
        epoch: this.epoch,
        items: filtered.items.map((item) => [item.id, item.uri, item.label, item.category, item.text]),
      }),
    );
    const storedItems: FilteredContextItem[] = filtered.items.map((item) =>
      Object.freeze({
        id: item.id,
        label: item.label,
        category: item.category,
        source: item.source,
        uri: item.uri,
        ...(item.range ? { range: item.range } : {}),
        text: item.text,
        truncated: item.truncated === true,
        ...(item.assetHash ? { assetHash: item.assetHash } : {}),
      }),
    );
    const handle: PreparedHandle = {
      id: handleId,
      fingerprint,
      epoch: this.epoch,
      feature,
      currentUri: current.uri,
      currentPath: filtered.currentPath,
      version: current.version,
      items: Object.freeze(storedItems),
      droppedCounts: Object.freeze({ ...filtered.droppedCounts }),
      sendChatCount: 0,
      sendFimCount: 0,
    };
    const opaque = Object.freeze({ __preparedContext: undefined }) as unknown as PreparedContext;
    this.handles.set(opaque, handle);
    this.handleById.set(handleId, handle);
    return { ok: true, handle: opaque };
  }

  preparedItems(handle: PreparedContext): readonly PreparedItemMetadata[] {
    const stored = this.handles.get(handle as unknown as object);
    if (!stored) return Object.freeze([]);
    return metadataForItems(stored.items as unknown as ContextItem[]);
  }

  getFimCapability(provider: ProviderId, model: string, mode?: FimMode): { kind: 'fim'; mode: FimMode; verified: true } | { kind: 'chat'; verified: false } {
    if (!isProviderId(provider) || !this.settings.descriptor) return { kind: 'chat', verified: false };
    return coreGetFimCapability(this.settings.descriptor, model, mode, this.fimAllowlist);
  }

  consumeOperation(token: string, target: { uri: string; version: number }): { ok: true } | ErrorResult {
    this.recheckState();
    const state = this.tokens.get(token);
    if (!state || state.consumed) return errorResult('operationInvalid');
    if (!this.trusted) {
      this.tokens.delete(token);
      return errorResult('untrusted');
    }
    if (state.epoch !== this.epoch) {
      this.tokens.delete(token);
      return errorResult('epochChanged');
    }
    const handle = this.handleById.get(state.handleId);
    if (!handle || target.uri !== state.targetUri || target.version !== state.targetVersion) {
      this.tokens.delete(token);
      return errorResult('operationInvalid');
    }
    this.tokens.delete(token);
    return { ok: true };
  }

  discardOperation(token: string): void {
    if (!this.tokens.get(token)) return;
    this.tokens.delete(token);
  }

  peekOperation(token: string): boolean {
    const state = this.tokens.get(token);
    return Boolean(state && !state.consumed && state.epoch === this.epoch);
  }

  private tokenFor(handle: PreparedHandle): OperationTokenState | undefined {
    if (!handle.lastToken) return undefined;
    return this.tokens.get(handle.lastToken.token);
  }

  private issueToken(handle: PreparedHandle, feature: LlmFeature): string {
    if (feature !== 'docs' && feature !== 'fix') return '';
    const previous = handle.lastToken;
    if (previous) this.tokens.delete(previous.token);
    const token = `op-${this.host.random().toString(16).slice(2)}-${this.host.now()}`;
    const state: OperationTokenState = {
      token,
      handleId: handle.id,
      epoch: this.epoch,
      feature,
      targetUri: handle.currentUri,
      targetVersion: handle.version,
      consumed: false,
    };
    this.tokens.set(token, state);
    const updated: PreparedHandle = { ...handle, lastToken: state };
    this.handleById.set(handle.id, updated);
    return token;
  }

  private updateHandle(handle: PreparedHandle): void {
    this.handleById.set(handle.id, handle);
  }

  manageKeys(): ReturnType<typeof createManageKeys> {
    return createManageKeys(
      this.host,
      () => ({
        trusted: (this.syncTrust('manageKeys'), this.trusted),
        target: currentKeyTarget(this.derivedIdentity, this.settings),
        identity: this.derivedIdentity,
        onKeyChanged: (cause, keyId, removedConnectionId) => {
          const connectionId =
            removedConnectionId ??
            this.connectionIdForKeyId(keyId) ??
            this.settings.activeProfile?.connectionId;
          if (connectionId) {
            this.removeConsentRecords((record) => record.connectionId === connectionId);
          }
          if (cause === 'set') this.missingKeyIds.delete(keyId);
          this.bumpEpoch('keyChanged', {
            clearLastPrompt: true,
            resetAuthBlock: true,
            resetCooldown: false,
          });
        },
        reportStorageError: () => {
          this.keyStoreUnavailable = true;
          this.emitStateChange('storageError');
        },
      }),
      this.keyService,
    );
  }

  private requireNetworkReady(): ErrorResult | undefined {
    this.recheckState();
    if (!this.trusted) return errorResult('untrusted');
    if (this.consentStoreUnavailable) return errorResult('consentStoreUnavailable');
    if (this.settings.configError) return errorResult('configError');
    if (!this.settings.enabled) return errorResult('disabled');
    if (!this.settings.descriptor) return errorResult('configError');
    return undefined;
  }

  private mapEndpointError(error: { kind: LlmErrorKind; subkind?: LlmErrorSubkind; status?: number; retryAfterSeconds?: number }): ErrorResult {
    switch (error.kind) {
      case 'auth':
        return errorResult('authRequired', { kind: error.kind, subkind: error.subkind, status: error.status });
      case 'payment':
        return errorResult('paymentRequired', { kind: error.kind, subkind: error.subkind, status: error.status });
      case 'rateLimit': {
        const seconds = Math.min(MAX_RETRY_AFTER_SECONDS, error.retryAfterSeconds ?? 0);
        return errorResult('rateLimited', {
          kind: error.kind,
          subkind: error.subkind,
          status: error.status,
          ...(error.retryAfterSeconds !== undefined ? { retryAfterSeconds: seconds } : {}),
        });
      }
      case 'modelNotFound':
        return errorResult('modelNotFound', { kind: error.kind, subkind: error.subkind, status: error.status });
      case 'aborted':
        return errorResult('cancelled');
      default:
        return errorResult('endpointError', {
          kind: error.kind,
          ...(error.subkind ? { subkind: error.subkind } : {}),
          ...(error.status !== undefined ? { status: error.status } : {}),
          ...(error.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: Math.min(MAX_RETRY_AFTER_SECONDS, error.retryAfterSeconds) }
            : {}),
        });
    }
  }

  private createLoopState(signal?: AbortSignal): { state: LoopState; signal: AbortSignal } {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const state: LoopState = {
      controller,
      detach: () => {
        if (signal) signal.removeEventListener('abort', onAbort);
      },
    };
    this.inFlight.add(state);
    return { state, signal: controller.signal };
  }

  private finishLoopState(state: LoopState): void {
    state.detach();
    this.inFlight.delete(state);
  }

  private isRetryable(result: Extract<HttpJsonResult, { ok: false }>): boolean {
    if ('code' in result) return false;
    if (result.error.kind === 'network' && !result.responseStarted) return true;
    if (result.error.kind === 'server' && (result.error.status === 502 || result.error.status === 503 || result.error.status === 504)) {
      return true;
    }
    return false;
  }

  private waitWithSignal(ms: number, state: LoopState): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const signal = state.controller.signal;
      let timer: unknown;
      const onAbort = () => {
        finish(false);
      };
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        this.host.clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(ok);
      };
      if (signal.aborted) {
        resolve(false);
        return;
      }
      timer = this.host.setTimeout(() => finish(!signal.aborted), ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async callWithRetry(
    request: HttpJsonRequest,
    requestClass: RequestClass,
    state: LoopState,
    feature: LlmFeature,
    startEpoch: number,
  ): Promise<{ ok: true; result: Extract<HttpJsonResult, { ok: true }> } | { ok: false; error: ErrorResult }> {
    const start = this.host.now();
    const deadlineAt = start + TIMEOUT_BY_CLASS[requestClass];
    const callOnce = (remainingDeadline: number) =>
      httpJson(
        { ...request, deadlineAt: remainingDeadline },
        {
          now: () => this.host.now(),
          setTimeout: (fn, ms) => this.host.setTimeout(fn, ms),
          clearTimeout: (handle) => this.host.clearTimeout(handle),
        },
      );
    let result = await callOnce(deadlineAt);
    if (result.ok) return { ok: true, result };
    if ('code' in result) return { ok: false, error: this.mapBuildError(result.code) };
    if (!this.isRetryable(result)) {
      return { ok: false, error: this.mapEndpointError(result.error) };
    }
    const firstError = result.error;
    const jitter = 1 + (this.host.random() * 2 - 1) * RETRY_JITTER_RATIO;
    const pause = Math.round(RETRY_PAUSE_MS * jitter);
    if (deadlineAt - (this.host.now() + pause) < MIN_RETRY_REMAINING_MS) {
      return { ok: false, error: this.mapEndpointError(firstError) };
    }
    this.logger.log({
      event: 'llm_retry',
      hostKey: this.derivedIdentity.hostKey,
      provider: 'openaiCompatible',
      origin: request.endpoint.origin,
      feature,
      operation: request.operation,
      errorKind: firstError.kind,
      status: 'error',
      durationMs: Math.max(0, Math.round(this.host.now() - start)),
    });
    const waited = await this.waitWithSignal(pause, state);
    if (!waited) return { ok: false, error: errorResult('cancelled') };
    if (state.controller.signal.aborted) return { ok: false, error: errorResult('cancelled') };
    const check = this.recheckForSending(request);
    if (check) return { ok: false, error: check };
    if (this.epoch !== startEpoch) return { ok: false, error: errorResult('epochChanged') };
    if (this.settings.modelEmpty) return { ok: false, error: errorResult('modelRequired') };
    const currentDescriptor = this.settings.descriptor;
    if (!currentDescriptor) return { ok: false, error: errorResult('configError') };
    const keyCheck = await this.fetchKey(currentDescriptor, currentDescriptor.auth === 'required');
    if (!keyCheck.ok) return { ok: false, error: keyCheck.error };
    if (
      request.auth.kind === 'bearer' &&
      (keyCheck.auth.kind !== 'bearer' || keyCheck.auth.key !== request.auth.key)
    ) {
      return { ok: false, error: errorResult('keyInvalid') };
    }
    if (this.epoch !== startEpoch) return { ok: false, error: errorResult('epochChanged') };
    result = await callOnce(deadlineAt);
    if (result.ok) return { ok: true, result };
    if ('code' in result) return { ok: false, error: this.mapBuildError(result.code) };
    return { ok: false, error: this.mapEndpointError(result.error) };
  }

  private mapBuildError(code: string): ErrorResult {
    switch (code) {
      case 'keyInvalid':
        return errorResult('keyInvalid');
      case 'notEligible':
        return errorResult('notEligible');
      case 'invalidMode':
        return errorResult('notEligible');
      case 'unsupportedProvider':
      case 'invalidRequest':
      default:
        return errorResult('configError');
    }
  }

  private recheckBasicForNetwork(startEpoch?: number): ErrorResult | undefined {
    this.recheckState();
    if (!this.trusted) return errorResult('untrusted');
    if (this.consentStoreUnavailable) return errorResult('consentStoreUnavailable');
    if (this.settings.configError) return errorResult('configError');
    if (!this.settings.enabled) return errorResult('disabled');
    if (!this.settings.descriptor) return errorResult('configError');
    if (startEpoch !== undefined && this.epoch !== startEpoch) return errorResult('epochChanged');
    return undefined;
  }

  private recheckForSending(request: HttpJsonRequest): ErrorResult | undefined {
    const basic = this.recheckBasicForNetwork();
    if (basic) return basic;
    const consent = this.validEndpointConsent();
    if (!consent) return errorResult('consentRequired');
    if (!consent.allowedOperations.some((op) => op.operation === request.operation && op.method === request.endpoint.method && op.pathname === request.endpoint.pathname)) {
      return errorResult('operationNotAllowed');
    }
    return undefined;
  }

  private async fetchKey(
    descriptor: ProviderDescriptor,
    requireKey: boolean,
  ): Promise<{ ok: true; auth: Auth; keyId?: string } | { ok: false; error: ErrorResult }> {
    const target = currentKeyTarget(this.derivedIdentity, this.settings);
    if (descriptor.auth === 'none') return { ok: true, auth: { kind: 'none' } };
    if (!target) {
      if (requireKey) return { ok: false, error: errorResult('keyRequired') };
      return { ok: true, auth: { kind: 'none' } };
    }
    const secret = await this.keyService.getSecret(target.keyId);
    if (!secret.ok) {
      this.keyStoreUnavailable = true;
      this.emitStateChange('storageError');
      return { ok: false, error: errorResult('keyStoreUnavailable') };
    }
    this.keyStoreUnavailable = false;
    if (secret.key === null) {
      if (descriptor.auth === 'required' && requireKey) return { ok: false, error: errorResult('keyRequired') };
      return { ok: true, auth: { kind: 'none' } };
    }
    return { ok: true, auth: { kind: 'bearer', key: secret.key }, keyId: target.keyId };
  }

  private partsToText(parts: readonly TextPart[], handle: PreparedHandle, forFim: boolean): { ok: true; text: string } | ErrorResult {
    let text = '';
    for (const raw of parts) {
      if (!isPlainRecord(raw)) return errorResult('configError');
      const keys = Object.keys(raw);
      if (raw.kind === 'static') {
        if (keys.length !== 2 || typeof raw.text !== 'string') return errorResult('configError');
        text += raw.text;
      } else if (raw.kind === 'item') {
        if (keys.length !== 2 || typeof raw.id !== 'string') return errorResult('configError');
        const item = handle.items.find((candidate) => candidate.id === raw.id);
        if (!item) return errorResult('operationInvalid');
        if (forFim && (!FIM_LABELS.has(item.label) || item.category !== 'current_code')) {
          return errorResult('notEligible');
        }
        text += item.text;
      } else {
        return errorResult('configError');
      }
    }
    return { ok: true, text };
  }

  private validateChatParts(parts: unknown): parts is ChatParts {
    if (!isPlainRecord(parts)) return false;
    if (Object.keys(parts).length !== 1 || !Array.isArray(parts.messages) || parts.messages.length === 0) return false;
    for (const message of parts.messages) {
      if (!isPlainRecord(message)) return false;
      if (Object.keys(message).length !== 2) return false;
      if (message.role !== 'system' && message.role !== 'user') return false;
      if (!Array.isArray(message.parts) || message.parts.length === 0) return false;
      for (const part of message.parts) {
        if (!isPlainRecord(part)) return false;
        if (part.kind === 'static') {
          if (Object.keys(part).length !== 2 || typeof part.text !== 'string') return false;
        } else if (part.kind === 'item') {
          if (Object.keys(part).length !== 2 || typeof part.id !== 'string') return false;
          if (message.role === 'system') return false;
        } else {
          return false;
        }
      }
    }
    return true;
  }

  private validateFimParts(parts: unknown): parts is FimParts {
    if (!isPlainRecord(parts)) return false;
    if (Object.keys(parts).length !== 2) return false;
    for (const field of ['prompt', 'suffix'] as const) {
      const value = parts[field];
      if (!Array.isArray(value)) return false;
      for (const part of value) {
        if (!isPlainRecord(part)) return false;
        if (part.kind === 'static') {
          if (Object.keys(part).length !== 2 || typeof part.text !== 'string') return false;
        } else if (part.kind === 'item') {
          if (Object.keys(part).length !== 2 || typeof part.id !== 'string') return false;
        } else {
          return false;
        }
      }
    }
    return true;
  }

  private checkHandleForSend(handle: PreparedHandle, signal?: AbortSignal): ErrorResult | undefined {
    this.recheckState();
    if (!this.trusted) return errorResult('untrusted');
    if (this.consentStoreUnavailable) return errorResult('consentStoreUnavailable');
    const openDoc = this.host.getOpenDocument(handle.currentUri);
    if (!openDoc || openDoc.version !== handle.version) return errorResult('operationInvalid');
    for (const item of handle.items) {
      if (item.source === 'workspace' || item.source === 'catalogProject') {
        const parsed = parseStrictFileUri(item.uri, this.host.platform ?? process.platform);
        if (!parsed.ok) return errorResult('sourceNotAllowed');
        const evaluated = evaluateWorkspacePath(this.host, parsed.path, this.settings);
        if (!evaluated.ok) return errorResult(evaluated.code);
      }
    }
    if (this.settings.configError) return errorResult('configError');
    if (!this.settings.enabled) return errorResult('disabled');
    if (!this.settings.descriptor) return errorResult('configError');
    if (handle.epoch !== this.epoch) return errorResult('epochChanged');
    if (!this.settings.model) {
      return errorResult('modelRequired');
    }
    if (signal?.aborted) return errorResult('cancelled');
    const endpoint = this.validEndpointConsent();
    if (!endpoint) return errorResult('consentRequired');
    if (!endpoint.allowedFeatures.includes(handle.feature)) return errorResult('operationNotAllowed');
    if (handle.feature === 'inline_auto' && this.getStatus().effectiveInlineMode !== 'auto') {
      return errorResult('consentRequired');
    }
    const blocked = this.checkEndpointBlocked(this.settings.descriptor);
    if (blocked) return blocked;
    return undefined;
  }

  private checkConsentForSend(
    endpoint: StoredEndpointConsent,
    operation: ConsentOperationName,
    method: 'GET' | 'POST',
    pathname: string,
  ): ErrorResult | undefined {
    const match = endpoint.allowedOperations.some(
      (op) => op.operation === operation && op.method === method && op.pathname === pathname,
    );
    if (!match) return errorResult('operationNotAllowed');
    return undefined;
  }

  async sendChat(
    handle: PreparedContext,
    parts: ChatParts,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<SendResult> {
    const stored = this.handles.get(handle as unknown as object);
    if (!stored) return errorResult('operationInvalid');
    const handleError = this.checkHandleForSend(stored, options.signal);
    if (handleError) return handleError;
    if (!this.validateChatParts(parts)) return errorResult('configError');
    if (stored.feature === 'docs' || stored.feature === 'fix') {
      if (stored.sendChatCount >= 2) return errorResult('limitExceeded');
    } else if (stored.sendChatCount >= 1) {
      return errorResult('limitExceeded');
    }
    const descriptor = this.settings.descriptor!;
    const endpointConsent = this.validEndpointConsent()!;
    if (stored.feature === 'inline_auto') {
      const auto = this.validInlineAutoConsent(endpointConsent);
      if (!auto || this.settings.inlineMode !== 'auto' || !endpointConsent.allowedFeatures.includes('inline_auto')) {
        return errorResult('consentRequired');
      }
      if (!auto.allowedCategories.includes('current_code') || !auto.allowedCategories.includes('semantic_context')) {
        return errorResult('categoryNotAllowed');
      }
    }
    const renderedMessages: { role: 'system' | 'user'; content: string }[] = [];
    const scanParts: string[] = [];
    let totalChars = 0;
    for (const message of parts.messages) {
      const textResult = this.partsToText(message.parts, stored, false);
      if (!('ok' in textResult) || !textResult.ok) return textResult as ErrorResult;
      totalChars += textResult.text.length;
      if (totalChars > MAX_PROMPT_CHARS) return errorResult('limitExceeded');
      renderedMessages.push({ role: message.role, content: textResult.text });
      scanParts.push(textResult.text);
    }
    if (
      scanForSecrets(stored.items.map((item) => item.text)) ||
      scanParts.some((text) => scanForSecrets([text])) ||
      scanForSecrets(scanParts)
    ) {
      return errorResult('secretDetected');
    }
    const chatEndpoint = resolveEndpoint(descriptor, 'chat');
    if (!chatEndpoint.ok) return errorResult('configError');
    const build = buildChatRequest(descriptor, {
      model: this.settings.model,
      messages: renderedMessages,
      feature: stored.feature,
    });
    if (!build.ok) return this.mapBuildError(build.code);
    if (
      scanForSecrets([build.serializedBody!]) ||
      scanForSecrets([...scanParts, build.serializedBody!])
    ) {
      return errorResult('secretDetected');
    }
    const allowedCategories =
      stored.feature === 'inline_auto'
        ? this.validInlineAutoConsent(endpointConsent)?.allowedCategories ?? []
        : endpointConsent.allowedCategories;
    for (const item of stored.items) {
      if (!allowedCategories.includes(item.category)) {
        return errorResult('categoryNotAllowed');
      }
    }
    const requestClass: RequestClass =
      descriptor.localOnly && stored.feature !== 'inline_auto' && stored.feature !== 'inline_manual'
        ? 'chat_cold_start'
        : stored.feature === 'inline_auto'
          ? 'inline_auto'
          : stored.feature === 'inline_manual'
            ? 'inline_manual'
            : 'docs_fix';
    const requireKey = descriptor.auth === 'required';
    if (requireKey && !currentKeyTarget(this.derivedIdentity, this.settings)) return errorResult('keyRequired');
    const startEpoch = this.epoch;
    const startGeneration = this.ephemeralGeneration;
    const keyResult = await this.fetchKey(descriptor, requireKey);
    if (!keyResult.ok) return keyResult.error;
    if (this.epoch !== startEpoch || this.ephemeralGeneration !== startGeneration) return errorResult('epochChanged');
    if (this.consentStoreUnavailable) return errorResult('consentStoreUnavailable');
    const afterKey = this.recheckForSending({
      endpoint: chatEndpoint.endpoint,
      operation: 'chat',
      requestClass,
      auth: keyResult.auth,
    });
    if (afterKey) return afterKey;
    if (options.signal?.aborted) return errorResult('cancelled');
    const promptPayload = JSON.stringify({
      model: this.settings.model,
      messages: renderedMessages,
      params: { stream: false },
    });
    this.lastPrompt = promptPayload;
    try {
      this.host.showLastPrompt(promptPayload);
    } catch {
      // Ошибка хоста не блокирует запрос.
    }
    const loop = this.createLoopState(options.signal);
    try {
      const result = await this.callWithRetry(
        {
          endpoint: chatEndpoint.endpoint,
          operation: 'chat',
          requestClass,
          serializedBody: build.serializedBody!,
          auth: keyResult.auth,
          signal: loop.signal,
        },
        requestClass,
        loop.state,
        stored.feature,
        startEpoch,
      );
      if (!result.ok) {
        if (result.error.code === 'cancelled' && this.epoch !== startEpoch) {
          return errorResult('epochChanged');
        }
        this.afterFailedExchange(descriptor, result.error);
        return result.error;
      }
      const parsed = parseChatResponse(result.result.body);
      if (!parsed.ok) return this.mapEndpointError(parsed.error);
      this.recheckState();
      if (this.epoch !== startEpoch || this.ephemeralGeneration !== startGeneration) {
        return errorResult('epochChanged');
      }
      if (!this.trusted) return errorResult('untrusted');
      stored.sendChatCount += 1;
      this.updateHandle(stored);
      const token = this.issueToken(stored, stored.feature);
      const updatedHandle = this.handleById.get(stored.id);
      if (updatedHandle) this.handles.set(handle as unknown as object, updatedHandle);
      const usage = parsed.usage
        ? {
            inputTokens: parsed.usage.inputTokens,
            outputTokens: parsed.usage.outputTokens,
            totalTokens: parsed.usage.totalTokens,
          }
        : undefined;
      this.logger.log({
        event: 'llm_request',
        hostKey: this.derivedIdentity.hostKey,
        provider: 'openaiCompatible',
        origin: descriptor.origin,
        feature: stored.feature,
        operation: 'chat',
        status: 'ok',
        ...(usage ? { tokenCounts: { input: usage.inputTokens, output: usage.outputTokens, total: usage.totalTokens } } : {}),
      });
      return {
        ok: true,
        text: parsed.text,
        ...(usage ? { usage } : {}),
        ...(token ? { operationToken: token as never } : {}),
      };
    } finally {
      this.finishLoopState(loop.state);
    }
  }

  async sendFim(
    handle: PreparedContext,
    parts: FimParts,
    mode: FimMode,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<SendResult> {
    const stored = this.handles.get(handle as unknown as object);
    if (!stored) return errorResult('operationInvalid');
    const handleError = this.checkHandleForSend(stored, options.signal);
    if (handleError) return handleError;
    if (!this.validateFimParts(parts)) return errorResult('configError');
    if (stored.sendFimCount >= 1) return errorResult('limitExceeded');
    if (stored.feature !== 'inline_auto' && stored.feature !== 'inline_manual') {
      return errorResult('notEligible');
    }
    const descriptor = this.settings.descriptor!;
    const endpointConsent = this.validEndpointConsent()!;
    if (stored.feature === 'inline_auto') {
      const auto = this.validInlineAutoConsent(endpointConsent);
      if (
        !auto ||
        this.settings.inlineMode !== 'auto' ||
        this.getStatus().effectiveInlineMode !== 'auto'
      ) {
        return errorResult('consentRequired');
      }
      if (!auto.allowedOperations.some((op) => op.operation === 'fim')) return errorResult('operationNotAllowed');
    }
    const promptResult = this.partsToText(parts.prompt, stored, true);
    if (!('ok' in promptResult) || !promptResult.ok) return promptResult as ErrorResult;
    const suffixResult = this.partsToText(parts.suffix, stored, true);
    if (!('ok' in suffixResult) || !suffixResult.ok) return suffixResult as ErrorResult;
    const scanParts = [promptResult.text, suffixResult.text];
    if (scanForSecrets(scanParts) || scanForSecrets(stored.items.map((item) => item.text))) {
      return errorResult('secretDetected');
    }
    const capability = coreGetFimCapability(descriptor, this.settings.model, mode, this.fimAllowlist);
    if (capability.kind !== 'fim') return errorResult('notEligible');
    const build = buildFimRequest(
      descriptor,
      {
        model: this.settings.model,
        prompt: promptResult.text,
        suffix: suffixResult.text,
        maxTokens: MAX_TOKENS_INLINE,
        mode,
      },
      this.fimAllowlist,
    );
    if (!build.ok) return this.mapBuildError(build.code);
    if (scanForSecrets([build.serializedBody!])) return errorResult('secretDetected');
    const requestClass: RequestClass =
      stored.feature === 'inline_auto' ? 'inline_auto' : 'inline_manual';
    const startEpoch = this.epoch;
    const startGeneration = this.ephemeralGeneration;
    const keyResult = await this.fetchKey(descriptor, descriptor.auth === 'required');
    if (!keyResult.ok) return keyResult.error;
    if (this.epoch !== startEpoch || this.ephemeralGeneration !== startGeneration) return errorResult('epochChanged');
    if (this.consentStoreUnavailable) return errorResult('consentStoreUnavailable');
    const afterKey = this.recheckForSending({
      endpoint: build.endpoint,
      operation: 'fim',
      requestClass,
      auth: keyResult.auth,
    });
    if (afterKey) return afterKey;
    if (options.signal?.aborted) return errorResult('cancelled');
    this.lastPrompt = JSON.stringify({
      model: this.settings.model,
      prompt: promptResult.text,
      suffix: suffixResult.text,
      params: { mode, temperature: 0 },
    });
    try {
      this.host.showLastPrompt(this.lastPrompt);
    } catch {
      // Игнорируем ошибку хоста.
    }
    const loop = this.createLoopState(options.signal);
    try {
      const result = await this.callWithRetry(
        {
          endpoint: build.endpoint,
          operation: 'fim',
          requestClass,
          serializedBody: build.serializedBody!,
          auth: keyResult.auth,
          signal: loop.signal,
        },
        requestClass,
        loop.state,
        stored.feature,
        startEpoch,
      );
      if (!result.ok) {
        this.afterFailedExchange(descriptor, result.error);
        return result.error;
      }
      const parsed = parseFimResponse(mode, result.result.body);
      if (!parsed.ok) return this.mapEndpointError(parsed.error);
      this.recheckState();
      if (this.epoch !== startEpoch || this.ephemeralGeneration !== startGeneration) {
        return errorResult('epochChanged');
      }
      if (!this.trusted) return errorResult('untrusted');
      stored.sendFimCount += 1;
      this.updateHandle(stored);
      const usage = parsed.usage
        ? {
            inputTokens: parsed.usage.inputTokens,
            outputTokens: parsed.usage.outputTokens,
            totalTokens: parsed.usage.totalTokens,
          }
        : undefined;
      return { ok: true, text: parsed.text, ...(usage ? { usage } : {}) };
    } finally {
      this.finishLoopState(loop.state);
    }
  }

  private afterFailedExchange(descriptor: ProviderDescriptor, error: ErrorResult): void {
    if (error.kind === 'auth') this.authBlocked.add(descriptor.serviceBase);
    if (error.kind === 'rateLimit' && error.retryAfterSeconds !== undefined) {
      const seconds = Math.min(MAX_RETRY_AFTER_SECONDS, error.retryAfterSeconds);
      this.cooldownUntil.set(descriptor.serviceBase, this.host.now() + seconds * 1000);
    }
    this.logger.log({
      event: 'llm_request',
      hostKey: this.derivedIdentity.hostKey,
      provider: 'openaiCompatible',
      origin: descriptor.origin,
      code: error.code,
      ...(error.kind ? { errorKind: error.kind } : {}),
      status: 'error',
    });
  }

  private checkEndpointBlocked(descriptor: ProviderDescriptor): ErrorResult | undefined {
    if (this.authBlocked.has(descriptor.serviceBase)) return errorResult('authRequired');
    const until = this.cooldownUntil.get(descriptor.serviceBase);
    if (until !== undefined && until > this.host.now()) {
      return errorResult('rateLimited', {
        retryAfterSeconds: Math.ceil((until - this.host.now()) / 1000),
      });
    }
    return undefined;
  }

  async sendModels(options: { readonly signal?: AbortSignal } = {}): Promise<SendModelsResult> {
    const readyError = this.requireNetworkReady();
    if (readyError) return readyError;
    const descriptor = this.settings.descriptor!;
    const endpointConsent = this.validEndpointConsent();
    if (!endpointConsent) return errorResult('consentRequired');
    const endpoint = resolveEndpoint(descriptor, 'models');
    if (!endpoint.ok) return this.mapBuildError(endpoint.code);
    const opError = this.checkConsentForSend(endpointConsent, 'models', 'GET', endpoint.endpoint.pathname);
    if (opError) return opError;
    const blocked = this.checkEndpointBlocked(descriptor);
    if (blocked) return blocked;
    const startEpoch = this.epoch;
    const keyResult = await this.fetchKey(descriptor, false);
    if (!keyResult.ok) return keyResult.error;
    const afterKey = this.recheckBasicForNetwork(startEpoch);
    if (afterKey) return afterKey;
    const consentAfterKey = this.validEndpointConsent();
    if (!consentAfterKey) return errorResult('consentRequired');
    const opAfterKey = this.checkConsentForSend(consentAfterKey, 'models', 'GET', endpoint.endpoint.pathname);
    if (opAfterKey) return opAfterKey;
    if (options.signal?.aborted) return errorResult('cancelled');
    const loop = this.createLoopState(options.signal);
    try {
      const result = await listRemoteModels(
        (request) =>
          httpJson(
            { ...request, signal: loop.signal },
            {
              now: () => this.host.now(),
              setTimeout: (fn, ms) => this.host.setTimeout(fn, ms),
              clearTimeout: (handle) => this.host.clearTimeout(handle),
            },
          ),
        {
          endpoint: endpoint.endpoint,
          auth: keyResult.auth,
          requestClass: 'models_remote',
        },
      );
      if (!result.ok) {
        if ('code' in result) return this.mapBuildError(result.code);
        const mapped = this.mapEndpointError(result.error);
        this.afterFailedExchange(descriptor, mapped);
        return mapped;
      }
      this.recheckState();
      if (this.epoch !== startEpoch) return errorResult('epochChanged');
      return {
        ok: true,
        models: result.models.map((model) => ({ id: model.id })),
        truncated: result.truncated,
      };
    } finally {
      this.finishLoopState(loop.state);
    }
  }

  async testConnection(options: { readonly signal?: AbortSignal } = {}): Promise<TestConnectionResult> {
    const readyError = this.requireNetworkReady();
    if (readyError) return readyError;
    const descriptor = this.settings.descriptor!;
    const endpointConsent = this.validEndpointConsent();
    if (!endpointConsent) return errorResult('consentRequired');
    const built = buildTestConnectionRequest(descriptor, 'get-models', '');
    if (!built.ok) return this.mapBuildError(built.code);
    const grant = endpointConsent.allowedOperations.find(
      (op) =>
        op.operation === 'testConnection' &&
        op.method === built.method &&
        op.pathname === built.pathname,
    );
    if (!grant) return errorResult('operationNotAllowed');
    const blocked = this.checkEndpointBlocked(descriptor);
    if (blocked) return blocked;
    const startEpoch = this.epoch;
    const keyResult = await this.fetchKey(descriptor, false);
    if (!keyResult.ok) return keyResult.error;
    const afterKey = this.recheckBasicForNetwork(startEpoch);
    if (afterKey) return afterKey;
    const consentAfterKey = this.validEndpointConsent();
    if (!consentAfterKey) return errorResult('consentRequired');
    const grantAfterKey = consentAfterKey.allowedOperations.some(
      (op) => op.operation === 'testConnection' && op.method === built.method && op.pathname === built.pathname,
    );
    if (!grantAfterKey) return errorResult('operationNotAllowed');
    if (options.signal?.aborted) return errorResult('cancelled');
    const loop = this.createLoopState(options.signal);
    try {
      const result = await httpJson(
        {
          endpoint: built.endpoint,
          operation: built.operation,
          requestClass: 'test_connection',
          ...(built.serializedBody !== undefined ? { serializedBody: built.serializedBody } : {}),
          auth: keyResult.auth,
          signal: loop.signal,
        },
        {
          now: () => this.host.now(),
          setTimeout: (fn, ms) => this.host.setTimeout(fn, ms),
          clearTimeout: (handle) => this.host.clearTimeout(handle),
        },
      );
      if (!result.ok) {
        const mapped = 'code' in result ? this.mapBuildError(result.code) : this.mapEndpointError(result.error);
        this.afterFailedExchange(descriptor, mapped);
        return mapped;
      }
      this.recheckState();
      if (this.epoch !== startEpoch) return errorResult('epochChanged');
      if (!this.trusted) return errorResult('untrusted');
      return { ok: true, mode: 'get-models' };
    } finally {
      this.finishLoopState(loop.state);
    }
  }

  async probeLocal(options: { readonly signal?: AbortSignal } = {}): Promise<ProbeLocalResult> {
    this.recheckState();
    if (!this.trusted) return errorResult('untrusted');
    if (this.consentStoreUnavailable) return errorResult('consentStoreUnavailable');
    if (this.settings.configError) return errorResult('configError');
    if (!this.settings.enabled) return errorResult('disabled');
    if (!this.validLocalDiscoveryConsent()) return errorResult('consentRequired');
    const startEpoch = this.epoch;
    const loop = this.createLoopState(options.signal);
    try {
      const result = await probeLocalModels(
        (request) =>
          httpJson(
            { ...request, signal: loop.signal },
            {
              now: () => this.host.now(),
              setTimeout: (fn, ms) => this.host.setTimeout(fn, ms),
              clearTimeout: (handle) => this.host.clearTimeout(handle),
            },
          ),
      );
      this.recheckState();
      if (this.epoch !== startEpoch) return errorResult('epochChanged');
      if (!this.trusted) return errorResult('untrusted');
      return {
        ok: true,
        results: result.results.map((item) => ({
          runtime: item.runtime,
          status: item.status,
          models: item.models.map((model) => ({ id: model.id })),
          truncated: item.truncated,
        })),
      };
    } finally {
      this.finishLoopState(loop.state);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.epoch += 1;
    for (const state of [...this.inFlight]) {
      state.detach();
      state.controller.abort();
    }
    this.inFlight.clear();
    this.pendingConsents.clear();
    this.tokens.clear();
    this.handleById.clear();
    this.clearLastPrompt();
    this.cooldownUntil.clear();
    this.authBlocked.clear();
  }
}

export function createLlmGateway(host: GatewayHost, options?: { readonly fimAllowlist?: typeof FIM_SMOKE_ALLOWLIST }) {
  const impl = new LlmGatewayImpl(host, options);
  return {
    readSettings: () => impl.readSettings(),
    updateSettings: (patch: SettingsPatch) => impl.updateSettings(patch),
    describeEndpoint: (profileOrProvider: unknown, baseUrl?: unknown, preset?: unknown) =>
      impl.describeEndpoint(profileOrProvider, baseUrl, preset),
    getConsentDescriptor: (profile?: unknown) => impl.getConsentDescriptor(profile),
    beginConsent: (kind: ConsentKind, selection: ConsentSelection | Record<string, never>) =>
      impl.beginConsent(kind, selection),
    confirmConsent: (request: ConsentRequest) => impl.confirmConsent(request),
    cancelConsent: (request: ConsentRequest) => impl.cancelConsent(request),
    revokeLLMConsent: () => impl.revokeLLMConsent(),
    revokeAutoConsent: () => impl.revokeAutoConsent(),
    revokeLocalDiscoveryConsent: () => impl.revokeLocalDiscoveryConsent(),
    getConsentSummary: () => impl.getConsentSummary(),
    getStatus: () => impl.getStatus(),
    recheckState: () => impl.recheckState(),
    onStateChange: (listener: Listener) => impl.onStateChange(listener),
    showLlmLog: () => impl.showLlmLog(),
    showLastPrompt: () => impl.showLastPrompt(),
    clearEphemeral: () => impl.clearEphemeral(),
    reportEvent: (event: ReportEvent) => impl.reportEvent(event),
    validateModel: (model: string) => impl.validateModel(model),
    manageKeys: () => impl.manageKeys(),
    prepareContext: (
      feature: LlmFeature,
      current: { uri: string; version: number },
      items: readonly ContextItem[],
      contextFlags?: Readonly<Record<string, boolean>>,
    ) => impl.prepareContext(feature, current, items, contextFlags),
    preparedItems: (handle: PreparedContext) => impl.preparedItems(handle),
    sendChat: (handle: PreparedContext, parts: ChatParts, options?: { signal?: AbortSignal }) =>
      impl.sendChat(handle, parts, options),
    sendFim: (handle: PreparedContext, parts: FimParts, mode: FimMode, options?: { signal?: AbortSignal }) =>
      impl.sendFim(handle, parts, mode, options),
    sendModels: (options?: { signal?: AbortSignal }) => impl.sendModels(options),
    testConnection: (options?: { signal?: AbortSignal }) => impl.testConnection(options),
    probeLocal: (options?: { signal?: AbortSignal }) => impl.probeLocal(options),
    getFimCapability: (provider: ProviderId, model: string, mode?: FimMode) =>
      impl.getFimCapability(provider, model, mode),
    consumeOperation: (token: string, target: { uri: string; version: number }) =>
      impl.consumeOperation(token, target),
    discardOperation: (token: string) => impl.discardOperation(token),
    peekOperation: (token: string) => impl.peekOperation(token),
    dispose: () => impl.dispose(),
  };
}

export type LlmGateway = ReturnType<typeof createLlmGateway>;
