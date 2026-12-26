import {
  INLINE_MODES,
  MAX_EXCLUDE_ENTRIES,
  MAX_EXCLUDE_PATTERN_LENGTH,
  isConnectionProfile,
  validateExcludePatterns,
} from '@parser3-apus/llm-contract';
import type {
  ConfigErrorCode,
  ConnectionProfile,
  InlineMode,
  ProviderId,
  Settings,
  SettingsPatch,
} from '@parser3-apus/llm-contract';
import { describeConnection } from '../core';
import type { ResolvedSettings } from './types';
import { MAX_CONNECTION_PROFILES, SETTING_KEYS } from './types';

const LANGUAGES = ['ru', 'en'] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateModel(model: unknown): { ok: true } | { ok: false; code: 'modelRequired' | 'modelInvalid' } {
  if (typeof model !== 'string') return { ok: false, code: 'modelInvalid' };
  if (model.length === 0) return { ok: false, code: 'modelRequired' };
  if (model.length > 128 || /[\u0000-\u001f\u007f]/.test(model)) {
    return { ok: false, code: 'modelInvalid' };
  }
  if (model.trim().length === 0) return { ok: false, code: 'modelRequired' };
  return { ok: true };
}

function validConnectionList(raw: unknown): raw is ConnectionProfile[] {
  if (!Array.isArray(raw) || raw.length > MAX_CONNECTION_PROFILES) return false;
  const ids = new Set<string>();
  for (const item of raw) {
    if (!isConnectionProfile(item)) return false;
    if (ids.has(item.connectionId)) return false;
    ids.add(item.connectionId);
    const resolved = describeConnection(item);
    if (!resolved.ok) return false;
  }
  return true;
}

function buildResolved(
  raw: {
    enabled: unknown;
    connections: unknown;
    activeConnection: unknown;
    language: unknown;
    exclude: unknown;
    inlineMode: unknown;
  },
): ResolvedSettings {
  const enabled = raw.enabled === true;
  const languageCandidate = raw.language;
  const language: 'ru' | 'en' =
    typeof languageCandidate === 'string' && (LANGUAGES as readonly string[]).includes(languageCandidate)
      ? (languageCandidate as 'ru' | 'en')
      : 'ru';
  const inlineCandidate = raw.inlineMode;
  const inlineMode: InlineMode =
    typeof inlineCandidate === 'string' && (INLINE_MODES as readonly string[]).includes(inlineCandidate)
      ? (inlineCandidate as InlineMode)
      : 'off';
  let configError: ConfigErrorCode | undefined;
  let connections: ConnectionProfile[] = [];
  if (raw.connections === undefined) {
    connections = [];
  } else if (validConnectionList(raw.connections)) {
    connections = raw.connections.map((profile) => ({ ...profile }));
  } else {
    configError = 'connectionInvalid';
  }
  let activeConnection =
    typeof raw.activeConnection === 'string' ? raw.activeConnection : '';
  let activeProfile: ConnectionProfile | undefined;
  if (connections.length === 0) {
    if (activeConnection !== '') configError = configError ?? 'activeConnectionInvalid';
    activeConnection = '';
  } else {
    activeProfile = connections.find((profile) => profile.connectionId === activeConnection);
    if (!activeProfile) configError = configError ?? 'activeConnectionInvalid';
  }
  const excludeResult =
    raw.exclude === undefined
      ? { ok: true as const, patterns: [] }
      : validateExcludePatterns(raw.exclude);
  const exclude = excludeResult.ok
    ? [...excludeResult.patterns]
    : [];
  if (!excludeResult.ok) configError = configError ?? 'excludeInvalid';
  let descriptor: ResolvedSettings['descriptor'];
  if (activeProfile) {
    const resolved = describeConnection(activeProfile);
    if (!resolved.ok) {
      configError = configError ?? (resolved.code === 'invalidRequest' ? 'baseUrlInvalid' : 'connectionInvalid');
    } else {
      descriptor = resolved.descriptor;
    }
  }
  const model = activeProfile?.model ?? '';
  const modelEmpty = model.length === 0;
  if (!modelEmpty) {
    const modelCheck = validateModel(model);
    if (!modelCheck.ok && modelCheck.code === 'modelInvalid') {
      configError = configError ?? 'modelInvalid';
    }
  }
  return Object.freeze({
    enabled,
    connections: Object.freeze(connections),
    activeConnection,
    ...(activeProfile ? { activeProfile: Object.freeze({ ...activeProfile }) } : {}),
    ...(descriptor ? { descriptor } : {}),
    provider: 'openaiCompatible' satisfies ProviderId,
    model,
    baseUrl: activeProfile?.baseUrl ?? '',
    language,
    exclude: Object.freeze(exclude),
    inlineMode,
    ...(configError ? { configError } : {}),
    modelEmpty,
  });
}

export function loadSettings(host: { getGlobalSetting(key: string): unknown }): ResolvedSettings {
  return buildResolved({
    enabled: host.getGlobalSetting(SETTING_KEYS.enabled),
    connections: host.getGlobalSetting(SETTING_KEYS.connections),
    activeConnection: host.getGlobalSetting(SETTING_KEYS.activeConnection),
    language: host.getGlobalSetting(SETTING_KEYS.language),
    exclude: host.getGlobalSetting(SETTING_KEYS.exclude),
    inlineMode: host.getGlobalSetting(SETTING_KEYS.inlineMode),
  });
}

export function settingsView(settings: ResolvedSettings): Settings {
  return Object.freeze({
    enabled: settings.enabled,
    connections: settings.connections,
    activeConnection: settings.activeConnection,
    provider: settings.provider,
    baseUrl: settings.baseUrl,
    model: settings.model,
    language: settings.language,
    exclude: settings.exclude,
    inlineMode: settings.inlineMode,
  });
}

const PATCH_KEYS = new Set([
  'enabled',
  'connections',
  'activeConnection',
  'provider',
  'baseUrl',
  'model',
  'language',
  'exclude',
  'inlineMode',
]);

export type SettingsPatchResult =
  | {
      readonly ok: true;
      readonly next: ResolvedSettings;
      readonly values: Readonly<Record<string, unknown>>;
    }
  | { readonly ok: false; readonly code: 'configError' | 'providerInvalid' | 'baseUrlInvalid' | 'excludeInvalid' | 'modelInvalid' | 'connectionInvalid' | 'activeConnectionInvalid' };

export function computeSettingsPatch(
  base: ResolvedSettings,
  patch: unknown,
): SettingsPatchResult {
  if (!isPlainRecord(patch)) return { ok: false, code: 'configError' };
  for (const key of Object.keys(patch)) {
    if (!PATCH_KEYS.has(key)) return { ok: false, code: 'configError' };
  }
  const typed = patch as SettingsPatch & Record<string, unknown>;
  if (typed.enabled !== undefined && typeof typed.enabled !== 'boolean') {
    return { ok: false, code: 'configError' };
  }
  if (
    typed.language !== undefined &&
    (typed.language !== 'ru' && typed.language !== 'en')
  ) {
    return { ok: false, code: 'configError' };
  }
  if (
    typed.inlineMode !== undefined &&
    (typeof typed.inlineMode !== 'string' || !(INLINE_MODES as readonly string[]).includes(typed.inlineMode))
  ) {
    return { ok: false, code: 'configError' };
  }
  if (typed.exclude !== undefined) {
    if (!Array.isArray(typed.exclude) || typed.exclude.length > MAX_EXCLUDE_ENTRIES) {
      return { ok: false, code: 'excludeInvalid' };
    }
    for (const entry of typed.exclude) {
      if (typeof entry !== 'string' || entry.length > MAX_EXCLUDE_PATTERN_LENGTH) {
        return { ok: false, code: 'excludeInvalid' };
      }
    }
    const validated = validateExcludePatterns(typed.exclude);
    if (!validated.ok) return { ok: false, code: 'excludeInvalid' };
  }
  if (typed.provider !== undefined && typed.provider !== 'openaiCompatible') {
    return { ok: false, code: 'providerInvalid' };
  }
  let connections = base.connections.map((profile) => ({ ...profile }));
  if (typed.connections !== undefined) {
    if (!Array.isArray(typed.connections)) return { ok: false, code: 'connectionInvalid' };
    connections = typed.connections.map((profile) => ({ ...(profile as ConnectionProfile) }));
    if (!validConnectionList(connections)) return { ok: false, code: 'connectionInvalid' };
  }
  let activeConnection = typed.activeConnection ?? base.activeConnection;
  if (typed.activeConnection !== undefined && typeof typed.activeConnection !== 'string') {
    return { ok: false, code: 'activeConnectionInvalid' };
  }
  if (typed.baseUrl !== undefined || typed.model !== undefined) {
    const index = connections.findIndex((profile) => profile.connectionId === activeConnection);
    if (index < 0) return { ok: false, code: 'configError' };
    const current = connections[index]!;
    if (typed.baseUrl !== undefined && typeof typed.baseUrl !== 'string') {
      return { ok: false, code: 'baseUrlInvalid' };
    }
    if (typed.model !== undefined && typeof typed.model !== 'string') {
      return { ok: false, code: 'modelInvalid' };
    }
    connections[index] = {
      ...current,
      ...(typed.baseUrl !== undefined ? { baseUrl: typed.baseUrl } : {}),
      ...(typed.model !== undefined ? { model: typed.model } : {}),
    };
    if (!validConnectionList(connections)) return { ok: false, code: 'baseUrlInvalid' };
  }
  if (connections.length === 0) {
    if (activeConnection !== '') return { ok: false, code: 'activeConnectionInvalid' };
  } else if (!connections.some((profile) => profile.connectionId === activeConnection)) {
    return { ok: false, code: 'activeConnectionInvalid' };
  }
  if (typed.model !== undefined) {
    const modelCheck = validateModel(typed.model);
    if (!modelCheck.ok && modelCheck.code === 'modelInvalid') {
      return { ok: false, code: 'modelInvalid' };
    }
  }
  const next = buildResolved({
    enabled: typed.enabled ?? base.enabled,
    connections,
    activeConnection,
    language: typed.language ?? base.language,
    exclude: typed.exclude ?? base.exclude,
    inlineMode: typed.inlineMode ?? base.inlineMode,
  });
  if (next.configError === 'connectionInvalid') return { ok: false, code: 'connectionInvalid' };
  if (next.configError === 'activeConnectionInvalid') return { ok: false, code: 'activeConnectionInvalid' };
  if (next.configError === 'baseUrlInvalid') return { ok: false, code: 'baseUrlInvalid' };
  if (next.configError === 'excludeInvalid') return { ok: false, code: 'excludeInvalid' };
  if (next.configError === 'modelInvalid') return { ok: false, code: 'modelInvalid' };
  const values: Record<string, unknown> = {};
  if (typed.enabled !== undefined) values[SETTING_KEYS.enabled] = next.enabled;
  if (typed.connections !== undefined || typed.baseUrl !== undefined || typed.model !== undefined) {
    values[SETTING_KEYS.connections] = next.connections;
  }
  if (typed.activeConnection !== undefined) values[SETTING_KEYS.activeConnection] = next.activeConnection;
  if (typed.language !== undefined) values[SETTING_KEYS.language] = next.language;
  if (typed.exclude !== undefined) values[SETTING_KEYS.exclude] = next.exclude;
  if (typed.inlineMode !== undefined) values[SETTING_KEYS.inlineMode] = next.inlineMode;
  return { ok: true, next, values: Object.freeze(values) };
}
