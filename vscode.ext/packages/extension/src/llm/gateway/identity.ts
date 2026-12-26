import * as crypto from 'node:crypto';
import type { HostIdentity, IdentityInput } from './types';
import { CONSENT_KEY_PREFIX } from './types';

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function deriveHostIdentity(input: IdentityInput): HostIdentity {
  if (input.remoteName === undefined) {
    return {
      hostKey: 'local',
      hostLocation: { kind: 'local' },
      consentStoreKey: `${CONSENT_KEY_PREFIX}${sha256Hex('parser3-apus.llm.consent.v1\0local')}`,
    };
  }
  const hostId = sha256Hex(
    [
      'parser3-apus.remote-host.v1',
      input.remoteName,
      input.hostname ?? 'unknown',
      input.username ?? 'unknown',
      input.wslDistro ?? '',
    ].join('\0'),
  );
  const hostKey = `remote:${input.remoteName}:${hostId}`;
  return {
    hostKey,
    hostLocation: {
      kind: 'remote',
      remoteName: input.remoteName,
      hostIdShort: hostId.slice(0, 12),
    },
    consentStoreKey: `${CONSENT_KEY_PREFIX}${sha256Hex(`parser3-apus.llm.consent.v1\0${hostKey}`)}`,
  };
}

export function deriveKeyId(
  hostKey: string,
  connectionId: string,
  protocol: string,
  canonicalServiceBase: string,
): string {
  return `parser3-apus.llm.key.v1.${sha256Hex(
    JSON.stringify(['key-v1', hostKey, connectionId, protocol, canonicalServiceBase]),
  )}`;
}
