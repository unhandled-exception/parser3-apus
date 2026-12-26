import type { Status } from '@parser3-apus/llm-contract';
import type { StatusModel } from './types';

export interface MenuEntry {
  readonly id: string;
  readonly label: string;
}

export function autoActive(status: Status): boolean {
  return (
    status.enabled &&
    status.trusted &&
    status.inlineMode === 'auto' &&
    status.effectiveInlineMode === 'auto'
  );
}

export function menuEntries(status: Status, snoozed: boolean): MenuEntry[] {
  const entries: MenuEntry[] = [{ id: 'configure', label: 'Configure LLM…' }];
  if (status.enabled && status.trusted) {
    entries.push({ id: 'switchConnection', label: 'Switch LLM Connection…' });
  }
  if (status.enabled) {
    entries.push({ id: 'chooseModel', label: 'Choose Model…' });
    entries.push({ id: 'inlineMode', label: 'Inline Completion Mode…' });
  }
  if (autoActive(status)) {
    entries.push(
      snoozed
        ? { id: 'cancelSnooze', label: 'Cancel Snooze' }
        : { id: 'snoozeInline', label: 'Snooze Inline Completions' },
    );
  }
  entries.push({ id: 'showLog', label: 'Show LLM Log' });
  if (status.enabled) entries.push({ id: 'showLastPrompt', label: 'Show Last Prompt' });
  if (status.consent.endpoint) entries.push({ id: 'revokeConsent', label: 'Revoke LLM Consent' });
  if (status.consent.inlineAuto) entries.push({ id: 'revokeAutoConsent', label: 'Revoke Auto Consent' });
  if (status.consent.localDiscovery) {
    entries.push({ id: 'revokeLocalDiscoveryConsent', label: 'Revoke Local Discovery Consent' });
  }
  entries.push({ id: 'manageKey', label: 'Manage API Key' });
  return entries;
}

export function contextValues(status: Status, model: StatusModel, snoozed: boolean): Record<string, boolean> {
  return {
    'parser3-apus.llm.enabled': status.enabled,
    'parser3-apus.llm.trusted': status.trusted,
    'parser3-apus.llm.autoActive': model.autoActive,
    'parser3-apus.llm.snoozed': snoozed && model.autoActive,
    'parser3-apus.llm.hasConsent': status.consent.endpoint,
    'parser3-apus.llm.hasAutoConsent': status.consent.inlineAuto,
    'parser3-apus.llm.hasLocalDiscoveryConsent': status.consent.localDiscovery,
  };
}
