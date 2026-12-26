import type {
  ConnectionProfile,
  ConfigErrorCode,
  ConsentDescriptor,
  ConsentKind,
  ConsentOperationName,
  DataCategory,
  EndpointOperationDescriptor,
  ErrorResult,
  GatewayErrorCode,
  HostLocation,
  LlmErrorKind,
  LlmErrorSubkind,
  LlmFeature,
  InlineMode,
} from '@parser3-apus/llm-contract';
import type { ProviderDescriptor } from '../core';

export const SETTING_KEYS = {
  enabled: 'parser3-apus.llm.enabled',
  connections: 'parser3-apus.llm.connections',
  activeConnection: 'parser3-apus.llm.activeConnection',
  language: 'parser3-apus.llm.language',
  exclude: 'parser3-apus.llm.exclude',
  inlineMode: 'parser3-apus.inline.mode',
} as const;

export const CONSENT_KEY_PREFIX = 'parser3-apus.llm.consents.v1.';
export const KEY_ID_PREFIX = 'parser3-apus.llm.key.v1.';
export const KEY_INDEX_KEY = 'parser3-apus.llm.key-index.v1';
export const CONSENT_SCHEMA_VERSION = 1;
export const RETRY_PAUSE_MS = 400;
export const RETRY_JITTER_RATIO = 0.2;
export const MIN_RETRY_REMAINING_MS = 1000;
export const MAX_RETRY_AFTER_SECONDS = 60;
export const MAX_CONNECTION_PROFILES = 50;
export const MAX_ENDPOINT_CONSENTS = 20;

export interface IdentityInput {
  readonly remoteName?: string;
  readonly hostname: string;
  readonly username: string;
  readonly wslDistro: string;
}

export interface HostIdentity {
  readonly hostKey: string;
  readonly hostLocation: HostLocation;
  readonly consentStoreKey: string;
}

export interface GlobalStateAdapter {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Promise<void>;
}

export interface SecretStorageAdapter {
  get(key: string): Promise<string | undefined>;
  store(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  onDidChange?: (listener: (key: string) => void) => () => void;
}

export interface OutputChannelAdapter {
  appendLine(line: string): void;
  show?(): void;
}

export interface GatewayHost {
  readonly identity: IdentityInput;
  readonly platform?: NodeJS.Platform;
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  random(): number;
  isWorkspaceTrusted(): boolean;
  getGlobalSetting(key: string): unknown;
  updateGlobalSettings(values: Record<string, unknown>): Promise<void>;
  getWorkspaceRoots(): readonly string[];
  getOpenDocument(uri: string): { readonly uri: string; readonly version: number } | undefined;
  globalState: GlobalStateAdapter;
  secrets: SecretStorageAdapter;
  createOutputChannel(name: string): OutputChannelAdapter;
  showLastPrompt(content: string | null): boolean;
  showStaticMessage?(text: string): void;
  getBuiltinCatalogHash?(): string | undefined;
  onDidGrantWorkspaceTrust?(listener: () => void): () => void;
  onDidChangeConfiguration?(listener: () => void): () => void;
  onDidChangeWorkspaceFolders?(listener: () => void): () => void;
}

export interface ResolvedSettings {
  readonly enabled: boolean;
  readonly connections: readonly ConnectionProfile[];
  readonly activeConnection: string;
  readonly activeProfile?: ConnectionProfile;
  readonly descriptor?: ProviderDescriptor;
  readonly provider: 'openaiCompatible';
  readonly model: string;
  readonly baseUrl: string;
  readonly language: 'ru' | 'en';
  readonly exclude: readonly string[];
  readonly inlineMode: InlineMode;
  readonly configError?: ConfigErrorCode;
  readonly modelEmpty: boolean;
}

export type StoredEndpointConsent = {
  readonly kind: 'endpoint';
  readonly hostKey: string;
  readonly workspaceId: string;
  readonly policyVersion: number;
  readonly provider: 'openaiCompatible';
  readonly connectionId: string;
  readonly protocol: 'openaiChatCompletions';
  readonly serviceBase: string;
  readonly allowedOperations: readonly EndpointOperationDescriptor[];
  readonly allowedFeatures: readonly LlmFeature[];
  readonly allowedCategories: readonly DataCategory[];
  readonly createdAt: string;
};

export type StoredInlineAutoConsent = {
  readonly kind: 'inlineAuto';
  readonly hostKey: string;
  readonly workspaceId: string;
  readonly policyVersion: number;
  readonly provider: 'openaiCompatible';
  readonly connectionId: string;
  readonly protocol: 'openaiChatCompletions';
  readonly serviceBase: string;
  readonly allowedOperations: readonly EndpointOperationDescriptor[];
  readonly allowedCategories: readonly DataCategory[];
  readonly createdAt: string;
};

export type StoredLocalDiscoveryConsent = {
  readonly kind: 'localDiscovery';
  readonly hostKey: string;
  readonly policyVersion: number;
  readonly probeSetVersion: number;
  readonly createdAt: string;
};

export interface ConsentStoreData {
  readonly schemaVersion: 1;
  readonly endpoints?: readonly StoredEndpointConsent[];
  readonly inlineAutos?: readonly StoredInlineAutoConsent[];
  readonly localDiscovery?: StoredLocalDiscoveryConsent;
}

export interface PendingConsent {
  readonly requestId: string;
  readonly kind: ConsentKind;
  readonly hostKey: string;
  readonly epoch: number;
  readonly descriptor: ConsentDescriptor;
  readonly stored: StoredEndpointConsent | StoredInlineAutoConsent | StoredLocalDiscoveryConsent;
  readonly createdAt: number;
}

export interface KeyIndexEntry {
  readonly keyId: string;
  readonly hostKey: string;
  readonly provider: 'openaiCompatible';
  readonly connectionId: string;
  readonly protocol: string;
  readonly origin: string;
  readonly keyIdSuffix: string;
}

export interface KeyIndexData {
  readonly keys: readonly KeyIndexEntry[];
}

export interface FilteredContextItem {
  readonly id: string;
  readonly label: import('@parser3-apus/llm-contract').ContextLabel;
  readonly category: DataCategory;
  readonly source: import('@parser3-apus/llm-contract').ProvenanceSource;
  readonly uri: string;
  readonly range?: import('@parser3-apus/llm-contract').Range;
  readonly text: string;
  readonly truncated: boolean;
  readonly assetHash?: string;
}

export interface PreparedHandle {
  readonly id: string;
  readonly fingerprint: string;
  readonly epoch: number;
  readonly feature: LlmFeature;
  readonly currentUri: string;
  readonly currentPath?: string;
  readonly version: number;
  readonly items: readonly FilteredContextItem[];
  readonly droppedCounts: Readonly<Record<string, number>>;
  sendChatCount: number;
  sendFimCount: number;
  lastToken?: OperationTokenState;
}

export interface OperationTokenState {
  readonly token: string;
  readonly handleId: string;
  readonly epoch: number;
  readonly feature: LlmFeature;
  readonly targetUri: string;
  readonly targetVersion: number;
  readonly consumed: boolean;
}

export interface GatewayStateChange {
  readonly epoch: number;
  readonly cause: string;
  readonly revision: number;
}

export interface GatewayRuntime {
  readonly host: GatewayHost;
  readonly identity: HostIdentity;
  readonly now: () => number;
  readonly setTimeout: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
  readonly random: () => number;
}

export function errorResult(
  code: GatewayErrorCode,
  extra: Partial<Pick<ErrorResult, 'kind' | 'subkind' | 'status' | 'retryAfterSeconds'>> = {},
): ErrorResult {
  return { ok: false, code, ...extra };
}

export type { ConsentOperationName, EndpointOperationDescriptor, LlmErrorKind, LlmErrorSubkind };
