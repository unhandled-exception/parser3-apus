import {
  DATA_CATEGORIES,
  FEATURE_CONTEXT_CONTRACT,
  LLM_FEATURES,
  LLM_POLICY_VERSION,
  PROBE_SET,
  PROBE_SET_VERSION,
  isProviderId,
  isProviderPreset,
  isProviderProtocol,
} from '@parser3-apus/llm-contract';
import type {
  ConnectionProfile,
  ConsentDescriptor,
  ConsentKind,
  ConsentOperationName,
  DataCategory,
  EndpointConsentDescriptor,
  EndpointDescriptor,
  EndpointFeatureDescriptor,
  EndpointOperationDescriptor,
  InlineAutoConsentDescriptor,
  LlmFeature,
  LocalDiscoveryDescriptor,
  ProviderId,
} from '@parser3-apus/llm-contract';
import { describeConnection, getLocalProbeSpecs, resolveEndpoint } from '../core';
import type { ProviderDescriptor } from '../core';
import type {
  ConsentStoreData,
  HostIdentity,
  StoredEndpointConsent,
  StoredInlineAutoConsent,
  StoredLocalDiscoveryConsent,
} from './types';
import { CONSENT_SCHEMA_VERSION } from './types';

const CONTROL = /[\u0000-\u001f\u007f]/;
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const CONSENT_CATEGORIES: readonly DataCategory[] = Object.freeze([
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
const ALL_OPERATIONS: readonly ConsentOperationName[] = Object.freeze([
  'chat',
  'fim',
  'models',
  'testConnection',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  if (own.length !== keys.length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) return false;
    if (key === '__proto__') return false;
  }
  return true;
}

function isCleanString(value: unknown, max = 2048): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !CONTROL.test(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && ISO_8601.test(value) && !Number.isNaN(Date.parse(value));
}

function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function validUniqueList<T extends string>(
  value: unknown,
  allowed: readonly T[],
  minLength: number,
): value is T[] {
  if (!Array.isArray(value) || value.length < minLength || value.length > allowed.length) return false;
  const seen = new Set<string>();
  for (const item of value) {
    if (!isOneOf(item, allowed)) return false;
    if (seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

function validOperations(value: unknown, allowTestConnection = true): value is EndpointOperationDescriptor[] {
  const allowed = allowTestConnection
    ? ALL_OPERATIONS
    : (['chat', 'fim', 'models'] as const);
  if (!Array.isArray(value) || value.length === 0 || value.length > allowed.length) return false;
  const seen = new Set<string>();
  for (const raw of value) {
    if (!isPlainRecord(raw)) return false;
    if (!hasExactKeys(raw, ['operation', 'method', 'pathname', 'url'])) return false;
    if (!isOneOf(raw.operation, allowed)) return false;
    if (raw.method !== 'GET' && raw.method !== 'POST') return false;
    if (!isCleanString(raw.pathname, 2048) || !raw.pathname.startsWith('/')) return false;
    if (!isCleanString(raw.url, 2048) || CONTROL.test(raw.url)) return false;
    const key = `${raw.operation}\0${raw.method}\0${raw.pathname}`;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

export function validateStoredConsent(
  value: unknown,
  hostKey: string,
  policyVersion: number = LLM_POLICY_VERSION,
  probeSetVersion: number = PROBE_SET_VERSION,
): StoredEndpointConsent | StoredInlineAutoConsent | StoredLocalDiscoveryConsent | undefined {
  if (!isPlainRecord(value)) return undefined;
  const kind = value.kind as ConsentKind;
  if (kind === 'endpoint') {
    const keys = [
      'kind',
      'hostKey',
      'workspaceId',
      'policyVersion',
      'provider',
      'connectionId',
      'protocol',
      'serviceBase',
      'allowedOperations',
      'allowedFeatures',
      'allowedCategories',
      'createdAt',
    ];
    if (!hasExactKeys(value, keys)) return undefined;
    if (value.hostKey !== hostKey || value.policyVersion !== policyVersion) return undefined;
    if (value.provider !== 'openaiCompatible' || !isCleanString(value.serviceBase, 2048)) return undefined;
    if (!isCleanString(value.workspaceId, 128)) return undefined;
    if (!isCleanString(value.connectionId, 64) || !isProviderProtocol(value.protocol)) return undefined;
    if (!validOperations(value.allowedOperations)) return undefined;
    if (!validUniqueList(value.allowedFeatures, LLM_FEATURES, 1)) return undefined;
    if (!validUniqueList(value.allowedCategories, CONSENT_CATEGORIES, 1)) return undefined;
    for (const feature of value.allowedFeatures as LlmFeature[]) {
      for (const cat of FEATURE_CONTEXT_CONTRACT[feature].requiredConsentCategories) {
        if (!(value.allowedCategories as DataCategory[]).includes(cat)) return undefined;
      }
    }
    if (!isIsoTimestamp(value.createdAt)) return undefined;
    return value as unknown as StoredEndpointConsent;
  }
  if (kind === 'inlineAuto') {
    const keys = [
      'kind',
      'hostKey',
      'workspaceId',
      'policyVersion',
      'provider',
      'connectionId',
      'protocol',
      'serviceBase',
      'allowedOperations',
      'allowedCategories',
      'createdAt',
    ];
    if (!hasExactKeys(value, keys)) return undefined;
    if (value.hostKey !== hostKey || value.policyVersion !== policyVersion) return undefined;
    if (value.provider !== 'openaiCompatible' || !isCleanString(value.serviceBase, 2048)) return undefined;
    if (!isCleanString(value.workspaceId, 128)) return undefined;
    if (!isCleanString(value.connectionId, 64) || !isProviderProtocol(value.protocol)) return undefined;
    if (!validOperations(value.allowedOperations, false)) return undefined;
    const ops = value.allowedOperations as EndpointOperationDescriptor[];
    if (ops.some((op) => op.operation !== 'chat' && op.operation !== 'fim')) return undefined;
    if (!validUniqueList(value.allowedCategories, INLINE_CATEGORIES, 1)) return undefined;
    if (!(value.allowedCategories as DataCategory[]).includes('current_code') ||
        !(value.allowedCategories as DataCategory[]).includes('semantic_context')) {
      return undefined;
    }
    if (!isIsoTimestamp(value.createdAt)) return undefined;
    return value as unknown as StoredInlineAutoConsent;
  }
  if (kind === 'localDiscovery') {
    const keys = ['kind', 'hostKey', 'policyVersion', 'probeSetVersion', 'createdAt'];
    if (!hasExactKeys(value, keys)) return undefined;
    if (value.hostKey !== hostKey || value.policyVersion !== policyVersion) return undefined;
    if (value.probeSetVersion !== probeSetVersion) return undefined;
    if (!isIsoTimestamp(value.createdAt)) return undefined;
    return value as unknown as StoredLocalDiscoveryConsent;
  }
  return undefined;
}

export function parseConsentStore(
  raw: unknown,
  hostKey: string,
  options: { allowCorrupted?: boolean } = {},
): { ok: true; data: ConsentStoreData; dirty: boolean } | { ok: false; corrupted: true } {
  if (raw === undefined) {
    return { ok: true, data: { schemaVersion: CONSENT_SCHEMA_VERSION, endpoints: [], inlineAutos: [] }, dirty: false };
  }
  if (!isPlainRecord(raw)) {
    if (options.allowCorrupted) return { ok: true, data: { schemaVersion: CONSENT_SCHEMA_VERSION, endpoints: [], inlineAutos: [] }, dirty: true };
    return { ok: false, corrupted: true };
  }
  for (const key of Object.keys(raw)) {
    if (!['schemaVersion', 'endpoints', 'inlineAutos', 'localDiscovery'].includes(key)) {
      if (options.allowCorrupted) return { ok: true, data: { schemaVersion: CONSENT_SCHEMA_VERSION, endpoints: [], inlineAutos: [] }, dirty: true };
      return { ok: false, corrupted: true };
    }
  }
  if (raw.schemaVersion !== CONSENT_SCHEMA_VERSION) {
    if (options.allowCorrupted) return { ok: true, data: { schemaVersion: CONSENT_SCHEMA_VERSION, endpoints: [], inlineAutos: [] }, dirty: true };
    return { ok: false, corrupted: true };
  }
  let dirty = false;
  const parseList = <T extends 'endpoint' | 'inlineAuto'>(
    value: unknown,
    kind: T,
  ): Extract<StoredEndpointConsent | StoredInlineAutoConsent, { kind: T }>[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 20) {
      dirty = true;
      return [];
    }
    const out: Extract<StoredEndpointConsent | StoredInlineAutoConsent, { kind: T }>[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      const validated = validateStoredConsent(item, hostKey);
      if (!validated || validated.kind !== kind) {
        dirty = true;
        continue;
      }
      const key = `${validated.workspaceId}\0${validated.connectionId}\0${validated.protocol}\0${validated.serviceBase}`;
      if (seen.has(key)) {
        dirty = true;
        continue;
      }
      seen.add(key);
      out.push(validated as Extract<StoredEndpointConsent | StoredInlineAutoConsent, { kind: T }>);
    }
    return out;
  };
  const endpoints = parseList(raw.endpoints, 'endpoint');
  const inlineAutos = parseList(raw.inlineAutos, 'inlineAuto');
  const localDiscovery =
    raw.localDiscovery === undefined ? undefined : validateStoredConsent(raw.localDiscovery, hostKey);
  if (raw.localDiscovery !== undefined && (!localDiscovery || localDiscovery.kind !== 'localDiscovery')) dirty = true;
  const data: ConsentStoreData = {
    schemaVersion: CONSENT_SCHEMA_VERSION,
    endpoints,
    inlineAutos,
    ...(localDiscovery?.kind === 'localDiscovery' ? { localDiscovery } : {}),
  };
  return { ok: true, data, dirty };
}

export function inlineAutoValidForEndpoint(
  auto: StoredInlineAutoConsent | undefined,
  endpoint: StoredEndpointConsent | undefined,
): boolean {
  if (!auto || !endpoint) return false;
  if (
    auto.provider !== endpoint.provider ||
    auto.serviceBase !== endpoint.serviceBase ||
    auto.workspaceId !== endpoint.workspaceId ||
    auto.connectionId !== endpoint.connectionId ||
    auto.protocol !== endpoint.protocol
  ) {
    return false;
  }
  if (!endpoint.allowedFeatures.includes('inline_auto')) return false;
  for (const op of auto.allowedOperations) {
    if (
      !endpoint.allowedOperations.some(
        (candidate) =>
          candidate.operation === op.operation &&
          candidate.method === op.method &&
          candidate.pathname === op.pathname,
      )
    ) {
      return false;
    }
  }
  for (const cat of auto.allowedCategories) {
    if (!endpoint.allowedCategories.includes(cat)) return false;
  }
  return true;
}

export function operationsForDescriptor(descriptor: ProviderDescriptor): EndpointOperationDescriptor[] {
  const operations: EndpointOperationDescriptor[] = [];
  const push = (operation: ConsentOperationName, method: 'GET' | 'POST', pathname: string, url: string) => {
    operations.push(Object.freeze({ operation, method, pathname, url }));
  };
  if (descriptor.capabilities.chat) {
    const chat = resolveEndpoint(descriptor, 'chat');
    if (chat.ok) push('chat', chat.endpoint.method, chat.endpoint.pathname, chat.endpoint.url);
  }
  if (descriptor.paths.fim) {
    const fim = resolveEndpoint(descriptor, 'fim');
    if (fim.ok) push('fim', fim.endpoint.method, fim.endpoint.pathname, fim.endpoint.url);
  }
  if (descriptor.capabilities.models) {
    const models = resolveEndpoint(descriptor, 'models');
    if (models.ok) {
      push('models', models.endpoint.method, models.endpoint.pathname, models.endpoint.url);
      push('testConnection', 'GET', models.endpoint.pathname, models.endpoint.url);
    }
  }
  return operations;
}

export function buildEndpointDescriptor(
  descriptor: ProviderDescriptor,
): EndpointDescriptor {
  const operations = operationsForDescriptor(descriptor);
  const features: EndpointFeatureDescriptor[] = LLM_FEATURES.map((feature) => {
    const contract = FEATURE_CONTEXT_CONTRACT[feature];
    return Object.freeze({
      feature,
      requiredCategories: Object.freeze([...contract.requiredConsentCategories]),
      operations: Object.freeze(
        operations
          .filter((op) => op.operation === 'chat' || op.operation === 'fim')
          .map((op) => op.operation),
      ),
    });
  });
  return Object.freeze({
    provider: 'openaiCompatible',
    serviceBase: descriptor.serviceBase,
    origin: descriptor.origin,
    basePath: descriptor.basePath,
    isLoopback: descriptor.isLoopback,
    operations: Object.freeze(operations),
    features: Object.freeze(features),
    policyVersion: LLM_POLICY_VERSION,
  });
}

export function buildLocalDiscoveryDescriptor(identity: HostIdentity): LocalDiscoveryDescriptor {
  const specs = getLocalProbeSpecs();
  const probes = specs.map((spec) =>
    Object.freeze({ runtime: spec.runtime, url: spec.endpoint.url }),
  );
  return Object.freeze({
    kind: 'localDiscovery',
    hostKey: identity.hostKey,
    hostLocation: identity.hostLocation,
    probeSetVersion: PROBE_SET_VERSION,
    policyVersion: LLM_POLICY_VERSION,
    probes: Object.freeze(probes),
  });
}

export function buildConsentRequestDescriptor(
  identity: HostIdentity,
  kind: ConsentKind,
  descriptor: ProviderDescriptor,
  selection: unknown,
  workspaceId: string,
):
  | { ok: true; descriptor: EndpointConsentDescriptor | InlineAutoConsentDescriptor | LocalDiscoveryDescriptor }
  | { ok: false; code: 'invalidConsentSelection' | 'operationNotAllowed' | 'categoryNotAllowed' } {
  if (kind === 'localDiscovery') {
    if (!isPlainRecord(selection) || Object.keys(selection).length !== 0) {
      return { ok: false, code: 'invalidConsentSelection' };
    }
    return { ok: true, descriptor: buildLocalDiscoveryDescriptor(identity) };
  }
  if (!isPlainRecord(selection)) return { ok: false, code: 'invalidConsentSelection' };
  const ops = selection.operations;
  const features = selection.features;
  const categories = selection.categories;
  const endpoint = buildEndpointDescriptor(descriptor);
  if (kind === 'endpoint') {
    if (
      !Array.isArray(ops) || ops.length === 0 ||
      !validUniqueList(ops, ALL_OPERATIONS, 1) ||
      !Array.isArray(features) || features.length === 0 ||
      !validUniqueList(features, LLM_FEATURES, 1) ||
      !Array.isArray(categories) || categories.length === 0 ||
      !validUniqueList(categories, CONSENT_CATEGORIES, 1)
    ) {
      return { ok: false, code: 'invalidConsentSelection' };
    }
    const endpointOps = endpoint.operations;
    const chosenOps: EndpointOperationDescriptor[] = [];
    for (const op of ops as ConsentOperationName[]) {
      if (op === 'testConnection') {
        const mode = selection.testConnectionMode;
        if (mode !== undefined && mode !== 'get-models') {
          return { ok: false, code: 'operationNotAllowed' };
        }
        const match = endpointOps.find((candidate) => candidate.operation === 'testConnection');
        if (!match) return { ok: false, code: 'operationNotAllowed' };
        chosenOps.push(match);
        continue;
      }
      const matches = endpointOps.filter((candidate) => candidate.operation === op);
      if (matches.length !== 1) return { ok: false, code: 'operationNotAllowed' };
      chosenOps.push(matches[0]!);
    }
    const chosenFeatures = features as LlmFeature[];
    const chosenCats = categories as DataCategory[];
    for (const feature of chosenFeatures) {
      const required = FEATURE_CONTEXT_CONTRACT[feature].requiredConsentCategories;
      for (const cat of required) {
        if (!chosenCats.includes(cat)) return { ok: false, code: 'categoryNotAllowed' };
      }
    }
    const created: EndpointConsentDescriptor = Object.freeze({
      ...endpoint,
      kind: 'endpoint',
      hostKey: identity.hostKey,
      hostLocation: identity.hostLocation,
      workspaceId,
      connectionId: descriptor.connectionId ?? '',
      protocol: descriptor.protocol,
      allowedOperations: Object.freeze(chosenOps),
      allowedFeatures: Object.freeze([...chosenFeatures]),
      allowedCategories: Object.freeze([...chosenCats]),
    });
    return { ok: true, descriptor: created };
  }
  if (
    !Array.isArray(ops) || ops.length === 0 ||
    !validUniqueList(ops, ['chat', 'fim'], 1) ||
    !Array.isArray(categories) || categories.length === 0 ||
    !validUniqueList(categories, INLINE_CATEGORIES, 1)
  ) {
    return { ok: false, code: 'invalidConsentSelection' };
  }
  if (features !== undefined) return { ok: false, code: 'invalidConsentSelection' };
  const chosenCats = categories as DataCategory[];
  if (!chosenCats.includes('current_code') || !chosenCats.includes('semantic_context')) {
    return { ok: false, code: 'categoryNotAllowed' };
  }
  const endpointOps = endpoint.operations;
  const chosenOps: EndpointOperationDescriptor[] = [];
  for (const op of ops as ConsentOperationName[]) {
    const matches = endpointOps.filter((candidate) => candidate.operation === op);
    if (matches.length !== 1) return { ok: false, code: 'operationNotAllowed' };
    chosenOps.push(matches[0]!);
  }
  const created: InlineAutoConsentDescriptor = Object.freeze({
    kind: 'inlineAuto',
    hostKey: identity.hostKey,
    hostLocation: identity.hostLocation,
    workspaceId,
    connectionId: descriptor.connectionId ?? '',
    protocol: descriptor.protocol,
    provider: 'openaiCompatible',
    serviceBase: descriptor.serviceBase,
    allowedOperations: Object.freeze(chosenOps),
    allowedCategories: Object.freeze([...chosenCats]),
    policyVersion: LLM_POLICY_VERSION,
  });
  return { ok: true, descriptor: created };
}

export function storedFromDescriptor(
  descriptor: EndpointConsentDescriptor | InlineAutoConsentDescriptor | LocalDiscoveryDescriptor,
  hostKey: string,
  createdAt: string,
  workspaceId: string,
  connectionId: string,
  protocol: 'openaiChatCompletions',
): StoredEndpointConsent | StoredInlineAutoConsent | StoredLocalDiscoveryConsent {
  if (descriptor.kind === 'endpoint') {
    return {
      kind: 'endpoint',
      hostKey,
      workspaceId,
      policyVersion: descriptor.policyVersion,
      provider: descriptor.provider,
      connectionId,
      protocol,
      serviceBase: descriptor.serviceBase,
      allowedOperations: descriptor.allowedOperations,
      allowedFeatures: descriptor.allowedFeatures,
      allowedCategories: descriptor.allowedCategories,
      createdAt,
    };
  }
  if (descriptor.kind === 'inlineAuto') {
    return {
      kind: 'inlineAuto',
      hostKey,
      workspaceId,
      policyVersion: descriptor.policyVersion,
      provider: descriptor.provider,
      connectionId,
      protocol,
      serviceBase: descriptor.serviceBase,
      allowedOperations: descriptor.allowedOperations,
      allowedCategories: descriptor.allowedCategories,
      createdAt,
    };
  }
  return {
    kind: 'localDiscovery',
    hostKey,
    policyVersion: descriptor.policyVersion,
    probeSetVersion: descriptor.probeSetVersion,
    createdAt,
  };
}

export function describeEndpointProfile(input: unknown): { ok: true; descriptor: ProviderDescriptor } | { ok: false; code: 'providerInvalid' | 'baseUrlInvalid' } {
  if (typeof input === 'string') {
    if (!isProviderId(input)) return { ok: false, code: 'providerInvalid' };
    return { ok: false, code: 'baseUrlInvalid' };
  }
  if (!isPlainRecord(input)) return { ok: false, code: 'providerInvalid' };
  const profile = input as Partial<ConnectionProfile>;
  if (profile.protocol !== undefined && !isProviderProtocol(profile.protocol)) {
    return { ok: false, code: 'providerInvalid' };
  }
  if (profile.preset !== undefined && !isProviderPreset(profile.preset)) {
    return { ok: false, code: 'providerInvalid' };
  }
  if (!isCleanString(profile.connectionId ?? 'describe', 64)) return { ok: false, code: 'providerInvalid' };
  const candidate: ConnectionProfile = {
    connectionId: profile.connectionId ?? 'describe',
    label: profile.label ?? 'Descriptor',
    protocol: profile.protocol ?? 'openaiChatCompletions',
    ...(profile.preset !== undefined ? { preset: profile.preset } : {}),
    baseUrl: profile.baseUrl ?? '',
    model: profile.model ?? '',
    ...(profile.capabilities !== undefined ? { capabilities: profile.capabilities } : {}),
    ...(profile.fimMode !== undefined ? { fimMode: profile.fimMode } : {}),
    ...(profile.reasoningEffort !== undefined
      ? { reasoningEffort: profile.reasoningEffort }
      : {}),
  };
  const resolved = describeConnection(candidate);
  if (!resolved.ok) {
    return { ok: false, code: resolved.code === 'unsupportedProvider' ? 'providerInvalid' : 'baseUrlInvalid' };
  }
  return { ok: true, descriptor: resolved.descriptor };
}
