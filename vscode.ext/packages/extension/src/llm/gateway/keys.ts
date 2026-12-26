import type { KnownKeyInfo, ManageKeys, ProviderId } from '@parser3-apus/llm-contract';
import { MAX_KEY_LENGTH, MAX_KNOWN_KEYS } from '@parser3-apus/llm-contract';
import { deriveKeyId } from './identity';
import type { GatewayHost, HostIdentity, KeyIndexData, KeyIndexEntry, ResolvedSettings } from './types';
import { KEY_INDEX_KEY, KEY_ID_PREFIX } from './types';

const KEY_PATTERN = /^[\x21-\x7e]+$/;
const KEY_ID_PATTERN = /^parser3-apus\.llm\.key\.v1\.[0-9a-f]{64}$/;
const KNOWN_KEY_KEYS = ['keyId', 'hostKey', 'provider', 'connectionId', 'protocol', 'origin', 'keyIdSuffix'];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateKey(key: unknown): { ok: true } | { ok: false; code: 'keyInvalid' } {
  if (
    typeof key !== 'string' ||
    key.length === 0 ||
    key.length > MAX_KEY_LENGTH ||
    !KEY_PATTERN.test(key)
  ) {
    return { ok: false, code: 'keyInvalid' };
  }
  return { ok: true };
}

export function isValidKeyId(value: unknown): value is string {
  return typeof value === 'string' && KEY_ID_PATTERN.test(value);
}

function validIndexEntry(value: unknown): value is KeyIndexEntry {
  if (!isPlainRecord(value)) return false;
  const own = Object.keys(value);
  if (own.length !== KNOWN_KEY_KEYS.length || !KNOWN_KEY_KEYS.every((key) => key in value)) return false;
  return (
    isValidKeyId(value.keyId) &&
    typeof value.hostKey === 'string' &&
    value.hostKey.length > 0 &&
    value.provider === 'openaiCompatible' &&
    typeof value.connectionId === 'string' &&
    value.connectionId.length > 0 &&
    typeof value.protocol === 'string' &&
    value.protocol.length > 0 &&
    typeof value.origin === 'string' &&
    value.origin.length > 0 &&
    typeof value.keyIdSuffix === 'string' &&
    /^[0-9a-f]{8}$/.test(value.keyIdSuffix)
  );
}

export function parseKeyIndex(raw: unknown): { data: KeyIndexData; dirty: boolean } {
  if (raw === undefined) return { data: { keys: [] }, dirty: false };
  if (!isPlainRecord(raw) || !Array.isArray(raw.keys)) {
    return { data: { keys: [] }, dirty: true };
  }
  const keys: KeyIndexEntry[] = [];
  let dirty = false;
  for (const entry of raw.keys) {
    if (!validIndexEntry(entry)) {
      dirty = true;
      continue;
    }
    if (keys.some((existing) => existing.keyId === entry.keyId)) {
      dirty = true;
      continue;
    }
    if (keys.length >= MAX_KNOWN_KEYS) {
      dirty = true;
      continue;
    }
    keys.push(Object.freeze({ ...entry }));
  }
  return { data: { keys: Object.freeze(keys) }, dirty };
}

export function readKeyIndex(host: GatewayHost): { data: KeyIndexData; dirty: boolean } {
  return parseKeyIndex(host.globalState.get(KEY_INDEX_KEY));
}

export async function writeKeyIndex(host: GatewayHost, data: KeyIndexData): Promise<void> {
  await host.globalState.update(KEY_INDEX_KEY, { keys: data.keys });
}

export interface CurrentKeyTarget {
  readonly keyId: string;
  readonly provider: ProviderId;
  readonly connectionId: string;
  readonly protocol: string;
  readonly origin: string;
  readonly serviceBase: string;
  readonly keyIdSuffix: string;
}

export function currentKeyTarget(
  identity: HostIdentity,
  settings: ResolvedSettings,
): CurrentKeyTarget | undefined {
  const descriptor = settings.descriptor;
  if (!descriptor || settings.configError) return undefined;
  const keyId = deriveKeyId(
    identity.hostKey,
    descriptor.connectionId ?? 'default',
    descriptor.protocol,
    descriptor.serviceBase,
  );
  return {
    keyId,
    provider: 'openaiCompatible',
    connectionId: descriptor.connectionId ?? 'default',
    protocol: descriptor.protocol,
    origin: descriptor.origin,
    serviceBase: descriptor.serviceBase,
    keyIdSuffix: keyId.slice(-8),
  };
}

export function keyPresentInIndex(host: GatewayHost, keyId: string | undefined): boolean {
  if (!keyId) return false;
  return readKeyIndex(host).data.keys.some((entry) => entry.keyId === keyId);
}

export function isOwnKeyIdNamespace(keyId: string): boolean {
  return keyId.startsWith(KEY_ID_PREFIX);
}

export type SetKeyOutcome =
  | { ok: true; keyId: string; target: CurrentKeyTarget }
  | { ok: false; code: 'keyInvalid' | 'keyStoreUnavailable' | 'configError' | 'untrusted' };

export class KeyService {
  private ownEvents = new Map<string, { count: number; expiresAt: number }>();

  constructor(private readonly host: GatewayHost) {}

  markOwnEvent(keyId: string): void {
    const now = this.host.now();
    const current = this.ownEvents.get(keyId);
    if (current && current.expiresAt > now) {
      current.count = Math.min(2, current.count + 1);
    } else {
      this.ownEvents.set(keyId, { count: 1, expiresAt: now + 5000 });
    }
  }

  consumeOwnEvent(keyId: string): boolean {
    const now = this.host.now();
    const current = this.ownEvents.get(keyId);
    if (!current) return false;
    if (current.expiresAt <= now) {
      this.ownEvents.delete(keyId);
      return false;
    }
    current.count -= 1;
    if (current.count <= 0) this.ownEvents.delete(keyId);
    return true;
  }

  async setKey(
    key: unknown,
    options: {
      trusted: boolean;
      target?: CurrentKeyTarget;
      identity: HostIdentity;
    },
  ): Promise<SetKeyOutcome> {
    if (!options.trusted) return { ok: false, code: 'untrusted' };
    if (!options.target) return { ok: false, code: 'configError' };
    const validation = validateKey(key);
    if (!validation.ok) return { ok: false, code: 'keyInvalid' };
    const target = options.target;
    const index = readKeyIndex(this.host);
    const existing = index.data.keys.find((entry) => entry.keyId === target.keyId);
    try {
      this.markOwnEvent(target.keyId);
      await this.host.secrets.store(target.keyId, key as string);
    } catch {
      return { ok: false, code: 'keyStoreUnavailable' };
    }
    const nextKeys = index.data.keys.filter((entry) => entry.keyId !== target.keyId);
    nextKeys.push({
      keyId: target.keyId,
      hostKey: options.identity.hostKey,
      provider: target.provider,
      connectionId: target.connectionId,
      protocol: target.protocol,
      origin: target.origin,
      keyIdSuffix: target.keyIdSuffix,
    });
    try {
      await writeKeyIndex(this.host, { keys: nextKeys });
    } catch {
      if (!existing) {
        // Восстановить прежний секрет нельзя: удаляем новый секрет и сообщаем об ошибке.
        try {
          await this.host.secrets.delete(target.keyId);
        } catch {
          // Игнорируем ошибку отката.
        }
      }
      return { ok: false, code: 'keyStoreUnavailable' };
    }
    return { ok: true, keyId: target.keyId, target };
  }

  async removeKey(
    keyId: unknown,
    hostKey: string,
  ): Promise<
    | { ok: true; removedKeyId: string; connectionId: string }
    | { ok: false; code: 'keyIdInvalid' | 'keyStoreUnavailable' }
  > {
    if (!isValidKeyId(keyId)) return { ok: false, code: 'keyIdInvalid' };
    const index = readKeyIndex(this.host);
    const entry = index.data.keys.find(
      (candidate) => candidate.keyId === keyId && candidate.hostKey === hostKey,
    );
    if (!entry) return { ok: false, code: 'keyIdInvalid' };
    try {
      this.markOwnEvent(keyId);
      await this.host.secrets.delete(keyId);
    } catch {
      return { ok: false, code: 'keyStoreUnavailable' };
    }
    const nextKeys = index.data.keys.filter((candidate) => candidate.keyId !== entry.keyId);
    try {
      await writeKeyIndex(this.host, { keys: nextKeys });
    } catch {
      return { ok: false, code: 'keyStoreUnavailable' };
    }
    return { ok: true, removedKeyId: keyId, connectionId: entry.connectionId };
  }

  async getSecret(keyId: string): Promise<{ ok: true; key: string | null } | { ok: false; code: 'keyStoreUnavailable' }> {
    try {
      const value = await this.host.secrets.get(keyId);
      if (value === undefined) return { ok: true, key: null };
      if (typeof value !== 'string' || !validateKey(value).ok) {
        return { ok: false, code: 'keyStoreUnavailable' };
      }
      return { ok: true, key: value };
    } catch {
      return { ok: false, code: 'keyStoreUnavailable' };
    }
  }
}

export function createManageKeys(
  host: GatewayHost,
  getState: () => {
    trusted: boolean;
    target?: CurrentKeyTarget;
    identity: HostIdentity;
    onKeyChanged: (cause: 'set' | 'remove', keyId: string, connectionId?: string) => void;
    reportStorageError: () => void;
  },
  service: KeyService,
): ManageKeys {
  return {
    listKnownKeys(): { ok: true; keys: KnownKeyInfo[] } | { ok: false; code: 'keyStoreUnavailable' } {
      try {
        const state = getState();
        const index = readKeyIndex(host);
        const keys = index.data.keys
          .filter((entry) => entry.hostKey === state.identity.hostKey)
          .map((entry) => ({
            keyId: entry.keyId,
            hostKey: entry.hostKey,
            provider: entry.provider,
            origin: entry.origin,
            keyIdSuffix: entry.keyIdSuffix,
            isCurrent: entry.keyId === state.target?.keyId,
          }));
        return { ok: true, keys };
      } catch {
        return { ok: false, code: 'keyStoreUnavailable' };
      }
    },
    async setKey(key: string) {
      const state = getState();
      const result = await service.setKey(key, {
        trusted: state.trusted,
        target: state.target,
        identity: state.identity,
      });
      if (!result.ok) {
        if (result.code === 'keyStoreUnavailable') state.reportStorageError();
        return result;
      }
      state.onKeyChanged('set', result.keyId, result.target.connectionId);
      return { ok: true };
    },
    async removeKey(keyId: string) {
      const state = getState();
      const result = await service.removeKey(keyId, state.identity.hostKey);
      if (!result.ok) {
        if (result.code === 'keyStoreUnavailable') state.reportStorageError();
        return result;
      }
      state.onKeyChanged('remove', result.removedKeyId, result.connectionId);
      return { ok: true };
    },
    validateKey(key: string) {
      return validateKey(key);
    },
  };
}
