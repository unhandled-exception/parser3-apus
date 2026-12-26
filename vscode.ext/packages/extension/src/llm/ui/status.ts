import type { HostLocation, Status } from '@parser3-apus/llm-contract';
import type { StatusModel } from './types';
import { sanitizeUiText, truncateCodePoints } from './sanitize';

export function formatHostLocation(location: HostLocation): string {
  if (location.kind === 'local') return 'Local';
  const remoteName = sanitizeUiText(location.remoteName, 80);
  return truncateCodePoints(`${remoteName} (host ${location.hostIdShort})`, 80);
}

export function deriveStatusModel(status: Status, snoozed: boolean): StatusModel {
  if (!status.enabled) {
    return {
      visible: false,
      state: 'off',
      text: 'LLM: Off',
      detail: '',
      shortReason: 'Off',
      accessibilityLabel: 'LLM off',
      autoActive: false,
    };
  }
  const autoActive =
    status.enabled &&
    status.trusted &&
    status.inlineMode === 'auto' &&
    status.effectiveInlineMode === 'auto';
  const model = sanitizeUiText(status.model, 64) || '(no model)';
  const host = formatHostLocation(status.hostLocation);
  const storageError =
    status.storageErrors?.keyStoreUnavailable === true ||
    status.storageErrors?.consentStoreUnavailable === true;
  let state: StatusModel['state'];
  let shortReason: string;
  if (!status.trusted) {
    state = 'error';
    shortReason = 'Restricted Mode';
  } else if (status.configError) {
    state = 'error';
    shortReason = 'Configuration error';
  } else if (storageError) {
    state = 'error';
    shortReason = 'Storage unavailable';
  } else if (!status.configured) {
    state = 'unconfigured';
    shortReason = 'Setup required';
  } else if (status.authBlocked) {
    state = 'warning';
    shortReason = 'Auth blocked';
  } else if (status.cooldownRemainingMs > 0) {
    state = 'warning';
    shortReason = 'Rate limited';
  } else if (status.inlineMode !== status.effectiveInlineMode) {
    state = 'warning';
    shortReason = 'Inline mode unavailable';
  } else if (snoozed && autoActive) {
    state = 'warning';
    shortReason = 'Snoozed';
  } else {
    state = 'ready';
    shortReason = 'Ready';
  }
  const text =
    state === 'error'
      ? 'LLM: Error'
      : state === 'unconfigured'
        ? 'LLM: Setup'
        : state === 'warning'
          ? 'LLM: Warning'
          : 'LLM: Ready';
  const provider = sanitizeUiText(status.provider, 64);
  const connection = sanitizeUiText(status.connectionLabel || status.connectionId || '', 64);
  const detail = `${provider} · ${connection ? `${connection} · ` : ''}${model} · ${host} · ${shortReason}`;
  return {
    visible: true,
    state,
    text,
    detail,
    shortReason,
    accessibilityLabel: `${text}; ${provider}; ${model}; ${host}; ${shortReason}`,
    autoActive,
  };
}
