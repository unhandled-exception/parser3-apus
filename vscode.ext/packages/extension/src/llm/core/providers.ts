import net from 'node:net';
import { isConnectionProfile, MAX_URL_LENGTH } from '@parser3-apus/llm-contract';
import type {
  ConnectionCapabilities,
  ConnectionProfile,
  FimMode,
  ProviderPreset,
  ProviderProtocol,
  ReasoningEffort,
} from '@parser3-apus/llm-contract';
import type {
  BuildErrorCode,
  ModelsParser,
  ProviderAuthMode,
  ProviderDescriptor,
  ProviderPaths,
} from './types';

export type UrlErrorCode =
  | 'invalidUrl'
  | 'httpNotLoopback'
  | 'unsafePath'
  | 'unsupportedScheme';

export type CanonicalizeResult =
  | {
      readonly ok: true;
      readonly serviceBase: string;
      readonly origin: string;
      readonly basePath: string;
      readonly isLoopback: boolean;
    }
  | { readonly ok: false; readonly code: UrlErrorCode };

export interface PresetDefinition {
  readonly preset: ProviderPreset;
  readonly defaultBaseUrl: string;
  readonly auth: ProviderAuthMode;
  readonly paths: ProviderPaths;
  readonly fimAdapters: readonly FimMode[];
  readonly modelsParser: ModelsParser;
  readonly localOnly: boolean;
  readonly allowBasePathOverride: boolean;
  readonly capabilities: ConnectionCapabilities;
}

const LOCAL_OPENAI_PATHS: ProviderPaths = {
  chat: 'v1/chat/completions',
  models: 'v1/models',
};

function defaultLocalPaths(): ProviderPaths {
  return { chat: 'chat/completions', models: 'models' };
}

const PRESET_DEFINITIONS: Readonly<Record<ProviderPreset, PresetDefinition>> = Object.freeze({
  deepseek: Object.freeze({
    preset: 'deepseek',
    defaultBaseUrl: 'https://api.deepseek.com/',
    auth: 'required',
    paths: Object.freeze({
      chat: 'chat/completions',
      fim: 'beta/completions',
      models: 'models',
    }),
    fimAdapters: Object.freeze(['deepseek-suffix'] as FimMode[]),
    modelsParser: 'openai',
    localOnly: false,
    allowBasePathOverride: false,
    capabilities: Object.freeze({ chat: true, fim: true, models: true }),
  }),
  cloudRuEvolution: Object.freeze({
    preset: 'cloudRuEvolution',
    defaultBaseUrl: 'https://foundation-models.api.cloud.ru/v1/',
    auth: 'required',
    paths: Object.freeze({ ...defaultLocalPaths() }),
    fimAdapters: Object.freeze([] as FimMode[]),
    modelsParser: 'openai',
    localOnly: false,
    allowBasePathOverride: false,
    capabilities: Object.freeze({ chat: true, fim: false, models: true }),
  }),
  lmStudio: Object.freeze({
    preset: 'lmStudio',
    defaultBaseUrl: 'http://127.0.0.1:1234/',
    auth: 'optional',
    paths: Object.freeze(LOCAL_OPENAI_PATHS),
    fimAdapters: Object.freeze([] as FimMode[]),
    modelsParser: 'openai',
    localOnly: true,
    allowBasePathOverride: false,
    capabilities: Object.freeze({ chat: true, fim: false, models: true }),
  }),
  llamaCpp: Object.freeze({
    preset: 'llamaCpp',
    defaultBaseUrl: 'http://127.0.0.1:9931/',
    auth: 'optional',
    paths: Object.freeze(LOCAL_OPENAI_PATHS),
    fimAdapters: Object.freeze([] as FimMode[]),
    modelsParser: 'openai',
    localOnly: true,
    allowBasePathOverride: false,
    capabilities: Object.freeze({ chat: true, fim: false, models: true }),
  }),
  ollama: Object.freeze({
    preset: 'ollama',
    defaultBaseUrl: 'http://127.0.0.1:11434/',
    auth: 'none',
    paths: Object.freeze({
      chat: 'v1/chat/completions',
      fim: 'api/generate',
      models: 'api/tags',
    }),
    fimAdapters: Object.freeze(['ollama-qwen-suffix', 'ollama-qwen-raw'] as FimMode[]),
    modelsParser: 'ollama',
    localOnly: true,
    allowBasePathOverride: false,
    capabilities: Object.freeze({ chat: true, fim: true, models: true }),
  }),
});

const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f\\]/;
const UNRESERVED = /^[A-Za-z0-9\-._~]$/;
const PERCENT_ESCAPE = /^%[0-9A-Fa-f]{2}$/;
const ASCII_HOST = /^[A-Za-z0-9.-]+$/;
const IPV4_LIKE = /^[0-9.]+$/;

function fail(code: UrlErrorCode): CanonicalizeResult {
  return { ok: false, code };
}

function isLoopbackIpv4(host: string): boolean {
  const octets = host.split('.').map((part) => Number(part));
  return octets.length === 4 && octets[0] === 127;
}

function isLoopbackIpv6(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (host === '::1') return true;
  if (!host.startsWith('::ffff:')) return false;
  const rest = host.slice('::ffff:'.length);
  if (net.isIPv4(rest)) return isLoopbackIpv4(rest);
  const groups = rest.split(':');
  if (groups.length !== 2) return false;
  const first = groups[0];
  const second = groups[1];
  if (!first || !second || first.length > 4 || second.length > 4) return false;
  if (!/^[0-9a-f]+$/.test(first) || !/^[0-9a-f]+$/.test(second)) return false;
  const value = (parseInt(first, 16) << 16) | parseInt(second, 16);
  return ((value >>> 24) & 0xff) === 0x7f;
}

function parseAuthority(
  rawAuthority: string,
): { host: string; port: string | undefined } | undefined {
  if (!rawAuthority || rawAuthority.includes('@')) return undefined;
  if (rawAuthority.startsWith('[')) {
    const close = rawAuthority.indexOf(']');
    if (close < 0) return undefined;
    const host = rawAuthority.slice(1, close);
    if (!net.isIPv6(host)) return undefined;
    const tail = rawAuthority.slice(close + 1);
    if (tail === '') return { host: rawAuthority, port: undefined };
    if (!tail.startsWith(':')) return undefined;
    return { host: rawAuthority, port: tail.slice(1) };
  }
  const firstColon = rawAuthority.indexOf(':');
  const lastColon = rawAuthority.lastIndexOf(':');
  if (firstColon !== lastColon) return undefined;
  const host = firstColon < 0 ? rawAuthority : rawAuthority.slice(0, firstColon);
  const port = firstColon < 0 ? undefined : rawAuthority.slice(firstColon + 1);
  if (!host) return undefined;
  return { host, port };
}

function validPort(port: string | undefined): boolean {
  if (port === undefined) return true;
  if (!/^[1-9][0-9]*$/.test(port)) return false;
  const value = Number(port);
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

function validateRawHost(host: string): boolean {
  if (!host) return false;
  if (host.includes('%')) return false;
  if (host.endsWith('.') || host.endsWith('。')) return false;
  if (IPV4_LIKE.test(host)) {
    const parts = host.split('.');
    if (parts.length !== 4) return false;
    for (const part of parts) {
      if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return false;
      if (Number(part) > 255) return false;
    }
    return true;
  }
  return ASCII_HOST.test(host) || /[^\u0000-\u007f]/.test(host);
}

function normalizePathname(rawPath: string): string | undefined {
  if (rawPath === '') return '/';
  if (!rawPath.startsWith('/')) return undefined;
  if (rawPath.includes('//')) return undefined;
  const normalizedSegments: string[] = [];
  for (const segment of rawPath.split('/')) {
    if (segment === '.' || segment === '..') return undefined;
    let output = '';
    let index = 0;
    while (index < segment.length) {
      const char = segment[index]!;
      if (char === '%') {
        const escape = segment.slice(index, index + 3);
        if (!PERCENT_ESCAPE.test(escape)) return undefined;
        const code = parseInt(escape.slice(1), 16);
        if (code <= 0x1f || code === 0x7f) return undefined;
        if (code === 0x2e || code === 0x2f || code === 0x5c) return undefined;
        const decoded = String.fromCharCode(code);
        if (UNRESERVED.test(decoded)) return undefined;
        output += escape.toUpperCase();
        index += 3;
        continue;
      }
      if (char === '\\' || char === '?' || char === '#') return undefined;
      if (char.charCodeAt(0) <= 0x20 || char.charCodeAt(0) === 0x7f) return undefined;
      output += char;
      index += 1;
    }
    normalizedSegments.push(output);
  }
  return normalizedSegments.join('/');
}

export function canonicalizeBaseUrl(raw: unknown): CanonicalizeResult {
  if (typeof raw !== 'string') return fail('invalidUrl');
  if (raw.length === 0 || raw.length > MAX_URL_LENGTH) return fail('invalidUrl');
  if (CONTROL_OR_SPACE.test(raw)) return fail('invalidUrl');
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(raw);
  if (!schemeMatch) return fail('invalidUrl');
  const rawScheme = schemeMatch[1]!.toLowerCase();
  if (rawScheme !== 'http' && rawScheme !== 'https') return fail('unsupportedScheme');
  if (raw.includes('?') || raw.includes('#')) return fail('invalidUrl');
  const afterScheme = raw.slice(schemeMatch[0].length);
  const slash = afterScheme.indexOf('/');
  const authority = slash < 0 ? afterScheme : afterScheme.slice(0, slash);
  const rawPath = slash < 0 ? '' : afterScheme.slice(slash);
  const parsedAuthority = parseAuthority(authority);
  if (!parsedAuthority) return fail('invalidUrl');
  if (!validPort(parsedAuthority.port)) return fail('invalidUrl');
  const rawHost = parsedAuthority.host;
  const bareRawHost = rawHost.startsWith('[') ? rawHost.slice(1, -1) : rawHost;
  if (!rawHost.startsWith('[') && !validateRawHost(rawHost)) return fail('invalidUrl');
  if (bareRawHost.includes('%')) return fail('invalidUrl');
  const normalizedPath = normalizePathname(rawPath);
  if (!normalizedPath) return fail('unsafePath');

  let parsed: URL;
  try {
    parsed = new URL(`${rawScheme}://${authority}${normalizedPath}`);
  } catch {
    return fail('invalidUrl');
  }
  if (parsed.protocol !== `${rawScheme}:`) return fail('invalidUrl');
  if (parsed.username !== '' || parsed.password !== '') return fail('invalidUrl');
  if (parsed.search !== '' || parsed.hash !== '') return fail('invalidUrl');
  if (parsed.pathname !== normalizedPath) return fail('unsafePath');
  let canonicalHost = parsed.hostname.toLowerCase();
  if (canonicalHost.startsWith('[') && canonicalHost.endsWith(']')) {
    canonicalHost = canonicalHost.slice(1, -1);
  }
  if (canonicalHost.endsWith('.') || canonicalHost.includes('%')) return fail('invalidUrl');
  if (net.isIPv4(canonicalHost)) {
    if (!IPV4_LIKE.test(bareRawHost) || bareRawHost !== canonicalHost) return fail('invalidUrl');
  } else if (net.isIPv6(canonicalHost)) {
    if (!rawHost.startsWith('[')) return fail('invalidUrl');
  } else if (canonicalHost.length === 0) {
    return fail('invalidUrl');
  }

  let isLoopback = false;
  if (net.isIPv4(canonicalHost)) isLoopback = isLoopbackIpv4(canonicalHost);
  else if (net.isIPv6(canonicalHost)) isLoopback = isLoopbackIpv6(canonicalHost);
  if (rawScheme === 'http' && !isLoopback) return fail('httpNotLoopback');

  const origin = parsed.origin;
  const basePath = parsed.pathname.endsWith('/') ? parsed.pathname : `${parsed.pathname}/`;
  if (!basePath.startsWith('/') || basePath.includes('//')) return fail('unsafePath');
  return {
    ok: true,
    serviceBase: `${origin}${basePath}`,
    origin,
    basePath,
    isLoopback,
  };
}

export function getPresetDefinition(preset: ProviderPreset): PresetDefinition {
  return PRESET_DEFINITIONS[preset];
}

function freezeDescriptor(descriptor: ProviderDescriptor): ProviderDescriptor {
  Object.freeze(descriptor.paths);
  Object.freeze(descriptor.capabilities);
  Object.freeze(descriptor.fimAdapters);
  return Object.freeze(descriptor);
}

interface DescriptorBase {
  readonly connectionId?: string;
  readonly protocol: ProviderProtocol;
  readonly preset?: ProviderPreset;
  readonly serviceBase: string;
  readonly origin: string;
  readonly basePath: string;
  readonly isLoopback: boolean;
  readonly model?: string;
  readonly fimMode?: FimMode;
  readonly reasoningEffort?: ReasoningEffort;
}

function buildDescriptor(
  base: DescriptorBase,
  def: PresetDefinition | undefined,
  capabilities?: ConnectionCapabilities,
): ProviderDescriptor {
  return freezeDescriptor({
    ...base,
    reasoningEffort: base.reasoningEffort ?? (base.preset === 'ollama' ? 'none' : undefined),
    auth: def?.auth ?? 'optional',
    paths: { ...(def?.paths ?? defaultLocalPaths()) },
    capabilities: capabilities ?? { ...(def?.capabilities ?? { chat: true, fim: false, models: true }) },
    fimAdapters: [...(def?.fimAdapters ?? [])],
    modelsParser: def?.modelsParser ?? 'openai',
    localOnly: def?.localOnly ?? false,
    allowBasePathOverride: def?.allowBasePathOverride ?? true,
  });
}

export function describePreset(preset: ProviderPreset): ProviderDescriptor {
  const def = PRESET_DEFINITIONS[preset];
  const canonical = canonicalizeBaseUrl(def.defaultBaseUrl);
  if (!canonical.ok) throw new Error(`invalid preset base URL: ${preset}`);
  return buildDescriptor(
    {
      protocol: 'openaiChatCompletions' satisfies ProviderProtocol,
      preset,
      serviceBase: canonical.serviceBase,
      origin: canonical.origin,
      basePath: canonical.basePath,
      isLoopback: canonical.isLoopback,
    },
    def,
  );
}

export type DescribeConnectionResult =
  | { readonly ok: true; readonly descriptor: ProviderDescriptor }
  | { readonly ok: false; readonly code: BuildErrorCode };

export function describeConnection(profile: ConnectionProfile): DescribeConnectionResult {
  if (!isConnectionProfile(profile)) return { ok: false, code: 'invalidRequest' };
  if (profile.protocol !== 'openaiChatCompletions') {
    return { ok: false, code: 'unsupportedProvider' };
  }
  const def = profile.preset ? PRESET_DEFINITIONS[profile.preset] : undefined;
  const rawBase = profile.baseUrl === '' ? def?.defaultBaseUrl ?? '' : profile.baseUrl;
  if (!rawBase) return { ok: false, code: 'invalidRequest' };
  const canonical = canonicalizeBaseUrl(rawBase);
  if (!canonical.ok) return { ok: false, code: 'invalidRequest' };
  if (def?.localOnly && !canonical.isLoopback) return { ok: false, code: 'invalidRequest' };
  if (def && !def.allowBasePathOverride && profile.baseUrl !== '' && canonical.basePath !== '/') {
    const defaultCanonical = canonicalizeBaseUrl(def.defaultBaseUrl);
    if (!defaultCanonical.ok || defaultCanonical.serviceBase !== canonical.serviceBase) {
      return { ok: false, code: 'invalidRequest' };
    }
  }
  const capabilities: ConnectionCapabilities = {
    chat: def?.capabilities.chat ?? true,
    fim: def?.capabilities.fim ?? false,
    models: def?.capabilities.models ?? true,
    ...(profile.capabilities ?? {}),
  };
  const descriptor = buildDescriptor(
    {
      connectionId: profile.connectionId,
      protocol: profile.protocol,
      preset: profile.preset,
      serviceBase: canonical.serviceBase,
      origin: canonical.origin,
      basePath: canonical.basePath,
      isLoopback: canonical.isLoopback,
      model: profile.model,
      fimMode: profile.fimMode,
      reasoningEffort: profile.reasoningEffort,
    },
    def,
    capabilities,
  );
  return { ok: true, descriptor };
}

