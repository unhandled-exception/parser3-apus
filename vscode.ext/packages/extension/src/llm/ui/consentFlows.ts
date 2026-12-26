import {
  FEATURE_CONTEXT_CONTRACT,
  isConnectionProfile,
} from '@parser3-apus/llm-contract';
import type {
  ConsentRequest,
  ConnectionProfile,
  DataCategory,
  LlmFeature,
  Status,
} from '@parser3-apus/llm-contract';
import type { LlmGateway } from '../gateway';
import { buildConsentDetail, buildPolicyIntroDetail } from './consentText';
import { formatHostLocation } from './status';
import { sanitizeUiText } from './sanitize';
import type {
  EndpointConsentFailureReason,
  EndpointInlineAutoReason,
  InlineAutoConsentFailureReason,
  LocalDiscoveryFailureReason,
  ConsentFlows,
  EndpointConsentResult,
  InlineAutoConsentResult,
  LlmUiHost,
  LocalDiscoveryConsentResult,
  PromptSetKeyOptions,
  PromptSetKeyResult,
  StaticMessageCode,
  StaticMessageKind,
} from './types';

const FEATURES: readonly LlmFeature[] = ['docs', 'inline_manual', 'inline_auto', 'fix'];

export interface ConsentFlowHelpers {
  readonly showStaticMessage: (kind: StaticMessageKind, code: StaticMessageCode) => void;
  readonly refresh: () => Status;
}

function activeProfile(status: Status, gateway: LlmGateway): ConnectionProfile | undefined {
  const settings = gateway.readSettings();
  return settings.connections.find((profile) => profile.connectionId === settings.activeConnection);
}

function mapEndpointConsentError(code: string): EndpointConsentFailureReason {
  if (code === 'untrusted') return 'untrusted';
  if (code === 'consentStale') return 'consentStale';
  if (code === 'consentStoreUnavailable') return 'storeUnavailable';
  return 'configError';
}

function mapInlineAutoError(code: string): InlineAutoConsentFailureReason {
  if (code === 'untrusted') return 'untrusted';
  if (code === 'consentStale') return 'consentStale';
  if (code === 'consentStoreUnavailable') return 'storeUnavailable';
  if (code === 'operationNotAllowed' || code === 'categoryNotAllowed') return 'subsetInvalid';
  if (code === 'invalidConsentSelection') return 'subsetInvalid';
  return 'subsetInvalid';
}

function mapLocalDiscoveryError(code: string): LocalDiscoveryFailureReason {
  if (code === 'untrusted') return 'untrusted';
  if (code === 'consentStale') return 'consentStale';
  if (code === 'consentStoreUnavailable') return 'storeUnavailable';
  return 'storeUnavailable';
}

export function createConsentFlows(
  gateway: LlmGateway,
  host: LlmUiHost,
  helpers: ConsentFlowHelpers,
): ConsentFlows {
  let activeFlow = false;
  let disposed = false;
  const pending = new Set<ConsentRequest>();

  const trusted = (): boolean => {
    const status = gateway.recheckState();
    if (status.trusted) return true;
    helpers.showStaticMessage('warning', 'untrusted');
    return false;
  };

  const acquire = (): boolean => {
    if (disposed) return false;
    if (activeFlow) {
      void host.showWarningMessage('Another LLM dialog is already open.');
      return false;
    }
    activeFlow = true;
    return true;
  };

  const release = (): void => {
    activeFlow = false;
    for (const request of pending) gateway.cancelConsent(request);
    pending.clear();
  };

  const runPolicyIntroFlow = async (): Promise<boolean> => {
    if (!trusted()) return false;
    const status = gateway.recheckState();
    const answer = await host.showInformationMessage('Allow LLM features in Parser3 APUS?', {
      modal: true,
      detail: buildPolicyIntroDetail(formatHostLocation(status.hostLocation)),
      actions: [
        { id: 'continue', label: 'Continue' },
        { id: 'cancel', label: 'Cancel' },
      ],
    });
    return answer === 'continue';
  };

  const runInlineAutoConsentFlowInternal = async (): Promise<InlineAutoConsentResult> => {
    if (!trusted()) return { ok: false, reason: 'untrusted' };
    const summary = gateway.getConsentSummary();
    if (!summary.ok) {
      helpers.showStaticMessage('error', 'storeUnavailable');
      return { ok: false, reason: 'storeUnavailable' };
    }
    const endpoint = summary.summary.endpoint;
    if (!endpoint || !endpoint.allowedFeatures.includes('inline_auto')) {
      helpers.showStaticMessage('warning', 'consentRequired');
      return { ok: false, reason: 'endpointConsentRequired' };
    }
    if (
      !endpoint.allowedCategories.includes('current_code') ||
      !endpoint.allowedCategories.includes('semantic_context')
    ) {
      helpers.showStaticMessage('error', 'categoryNotAllowed');
      return { ok: false, reason: 'subsetInvalid' };
    }
    const ops = endpoint.allowedOperations.filter(
      (op) => op.operation === 'chat' || op.operation === 'fim',
    );
    if (ops.length === 0) {
      helpers.showStaticMessage('error', 'operationNotAllowed');
      return { ok: false, reason: 'subsetInvalid' };
    }
    const categories: DataCategory[] = ['current_code', 'semantic_context'];
    if (endpoint.allowedCategories.includes('file_paths')) {
      const optional = await host.showQuickPick(
        [
          {
            label: 'File paths',
            description: 'Optional: include relative file paths in automatic inline requests',
            picked: false,
            value: 'file_paths' as DataCategory,
          },
        ],
        {
          title: 'Automatic inline completion consent: categories',
          canPickMany: true,
          placeHolder: 'Current code and semantic context are always required',
        },
      );
      if (optional === undefined) return { ok: false, reason: 'cancelled' };
      const picked = Array.isArray(optional) ? optional : [optional];
      if (picked.includes('file_paths')) categories.push('file_paths');
    }
    const begun = gateway.beginConsent('inlineAuto', {
      operations: ops.map((op) => op.operation),
      categories,
    } as never);
    if (!begun.ok) {
      const reason = mapInlineAutoError(begun.code);
      helpers.showStaticMessage('error', reason === 'untrusted' ? 'untrusted' : 'configError');
      return { ok: false, reason };
    }
    const request = begun.request;
    pending.add(request);
    const detail = buildConsentDetail(request.descriptor);
    if (detail === null) {
      gateway.cancelConsent(request);
      pending.delete(request);
      helpers.showStaticMessage('error', 'configError');
      return { ok: false, reason: 'subsetInvalid' };
    }
    const answer = await host.showInformationMessage(
      'Allow automatic inline completion for this endpoint?',
      {
        modal: true,
        detail,
        actions: [
          { id: 'allow', label: 'Allow' },
          { id: 'cancel', label: 'Cancel' },
        ],
      },
    );
    pending.delete(request);
    if (answer !== 'allow') {
      gateway.cancelConsent(request);
      void host.showInformationMessage('Automatic inline completion was not enabled.');
      return { ok: false, reason: 'cancelled' };
    }
    if (disposed) {
      gateway.cancelConsent(request);
      return { ok: false, reason: 'cancelled' };
    }
    const confirmed = await gateway.confirmConsent(request);
    if (!confirmed.ok) {
      gateway.cancelConsent(request);
      const reason = mapInlineAutoError(confirmed.code);
      helpers.showStaticMessage(
        'error',
        reason === 'untrusted' ? 'untrusted' : reason === 'storeUnavailable' ? 'storeUnavailable' : 'configError',
      );
      return { ok: false, reason };
    }
    const status = helpers.refresh();
    const summaryAfter = gateway.getConsentSummary();
    const ok =
      status.consent.endpoint &&
      status.consent.inlineAuto &&
      summaryAfter.ok &&
      Boolean(summaryAfter.summary.inlineAuto);
    if (!ok) {
      helpers.showStaticMessage('error', 'storeUnavailable');
      return { ok: false, reason: 'subsetInvalid' };
    }
    return { ok: true, granted: true };
  };

  const runInlineAutoConsentFlow = async (): Promise<InlineAutoConsentResult> => {
    if (!acquire()) return { ok: false, reason: 'busy' };
    try {
      return await runInlineAutoConsentFlowInternal();
    } finally {
      release();
    }
  };

  const runEndpointConsentFlow = async (
    initialFeatures?: readonly LlmFeature[],
    options: { readonly askInlineAuto?: boolean } = {},
  ): Promise<EndpointConsentResult> => {
    if (!acquire()) return { ok: false, reason: 'busy' };
    try {
      if (!trusted()) return { ok: false, reason: 'untrusted' };
      const status = gateway.recheckState();
      if (status.configError) {
        helpers.showStaticMessage('error', 'configError');
        return { ok: false, reason: 'configError' };
      }
      const profile = activeProfile(status, gateway);
      if (!profile || !isConnectionProfile(profile)) {
        helpers.showStaticMessage('error', 'configError');
        return { ok: false, reason: 'configError' };
      }
      const descriptor = gateway.getConsentDescriptor(profile);
      if (!descriptor.ok || descriptor.descriptor.kind !== 'endpoint') {
        helpers.showStaticMessage('error', 'configError');
        return { ok: false, reason: 'configError' };
      }
      const selected = await host.showQuickPick(
        FEATURES.map((feature) => ({
          label: feature,
          description: `Required categories: ${FEATURE_CONTEXT_CONTRACT[feature].requiredConsentCategories.join(', ')}`,
          detail:
            feature === 'inline_auto'
              ? 'Requires a separate automatic inline consent after endpoint consent'
              : undefined,
          picked: initialFeatures ? initialFeatures.includes(feature) : feature === 'docs',
          value: feature,
        })),
        {
          title: 'Endpoint consent: features',
          placeHolder: 'Select LLM features',
          canPickMany: true,
        },
      );
      if (selected === undefined) return { ok: false, reason: 'cancelled' };
      const features = (Array.isArray(selected) ? selected : [selected]) as LlmFeature[];
      if (features.length === 0) {
        helpers.showStaticMessage('error', 'validationFailed');
        return { ok: false, reason: 'cancelled' };
      }
      const mandatory = new Set<DataCategory>();
      for (const feature of features) {
        for (const cat of FEATURE_CONTEXT_CONTRACT[feature].requiredConsentCategories) {
          mandatory.add(cat);
        }
      }
      const optional = await host.showQuickPick(
        [
          {
            label: 'File paths',
            description: 'Optional: include relative file paths',
            picked: false,
            value: 'file_paths' as DataCategory,
          },
        ],
        {
          title: 'Endpoint consent: optional categories',
          canPickMany: true,
          placeHolder: 'Required categories are always included',
        },
      );
      if (optional === undefined) return { ok: false, reason: 'cancelled' };
      const categories = [...mandatory];
      const picked = Array.isArray(optional) ? optional : [optional];
      if (picked.includes('file_paths') && !categories.includes('file_paths')) {
        categories.push('file_paths');
      }
      const operations = descriptor.descriptor.allowedOperations.map((op: { operation: string }) => op.operation);
      const begun = gateway.beginConsent('endpoint', {
        features,
        operations,
        categories,
      } as never);
      if (!begun.ok) {
        const reason = mapEndpointConsentError(begun.code);
        helpers.showStaticMessage(
          'error',
          reason === 'untrusted'
            ? 'untrusted'
            : reason === 'consentStale'
              ? 'settingsChanged'
              : reason === 'storeUnavailable'
                ? 'storeUnavailable'
                : 'configError',
        );
        return { ok: false, reason };
      }
      const request = begun.request;
      pending.add(request);
      const detail = buildConsentDetail(request.descriptor);
      if (detail === null) {
        gateway.cancelConsent(request);
        pending.delete(request);
        helpers.showStaticMessage('error', 'configError');
        return { ok: false, reason: 'configError' };
      }
      const answer = await host.showInformationMessage('Allow LLM endpoint access?', {
        modal: true,
        detail,
        actions: [
          { id: 'allow', label: 'Allow' },
          { id: 'cancel', label: 'Cancel' },
        ],
      });
      pending.delete(request);
      if (answer !== 'allow') {
        gateway.cancelConsent(request);
        return { ok: false, reason: 'cancelled' };
      }
      if (disposed) {
        gateway.cancelConsent(request);
        return { ok: false, reason: 'cancelled' };
      }
      const confirmed = await gateway.confirmConsent(request);
      if (!confirmed.ok) {
        gateway.cancelConsent(request);
        const reason = mapEndpointConsentError(confirmed.code);
        helpers.showStaticMessage(
          'error',
          reason === 'untrusted'
            ? 'untrusted'
            : reason === 'consentStale'
              ? 'settingsChanged'
              : reason === 'storeUnavailable'
                ? 'storeUnavailable'
                : 'configError',
        );
        return { ok: false, reason };
      }
      const after = helpers.refresh();
      let inlineAuto: EndpointConsentResult extends infer T
        ? T extends { ok: true; inlineAuto: infer I }
          ? I
          : never
        : never = 'notRequested';
      let inlineAutoReason: EndpointInlineAutoReason | undefined = undefined;
      if (features.includes('inline_auto')) {
        if (after.consent.inlineAuto === true) {
          inlineAuto = 'granted';
        } else if (options.askInlineAuto !== false) {
          const autoResult = await runInlineAutoConsentFlowInternal();
          if (autoResult.ok) {
            inlineAuto = 'granted';
          } else if (autoResult.reason === 'cancelled') {
            inlineAuto = 'declined';
          } else {
            inlineAuto = 'failed';
            inlineAutoReason = autoResult.reason;
          }
        }
      }
      return {
        ok: true,
        features,
        inlineAuto,
        ...(inlineAutoReason ? { inlineAutoReason } : {}),
      };
    } finally {
      release();
    }
  };

  const runLocalDiscoveryConsentFlow = async (): Promise<LocalDiscoveryConsentResult> => {
    if (!acquire()) return { ok: false, reason: 'busy' };
    try {
      if (!trusted()) return { ok: false, reason: 'untrusted' };
      const descriptor = gateway.getConsentDescriptor();
      if (!descriptor.ok) {
        helpers.showStaticMessage('error', 'configError');
        return { ok: false, reason: 'descriptorUnavailable' };
      }
      const detail = buildConsentDetail(descriptor.descriptor);
      if (detail === null) {
        helpers.showStaticMessage('error', 'configError');
        return { ok: false, reason: 'descriptorUnavailable' };
      }
      const begun = gateway.beginConsent('localDiscovery', {} as never);
      if (!begun.ok) {
        const reason = mapLocalDiscoveryError(begun.code);
        helpers.showStaticMessage(
          'error',
          reason === 'untrusted'
            ? 'untrusted'
            : reason === 'storeUnavailable'
              ? 'storeUnavailable'
              : 'configError',
        );
        return { ok: false, reason };
      }
      const request = begun.request;
      pending.add(request);
      const answer = await host.showInformationMessage('Allow local model discovery probes?', {
        modal: true,
        detail,
        actions: [
          { id: 'allow', label: 'Allow' },
          { id: 'cancel', label: 'Cancel' },
        ],
      });
      pending.delete(request);
      if (answer !== 'allow') {
        gateway.cancelConsent(request);
        return { ok: false, reason: 'cancelled' };
      }
      if (disposed) {
        gateway.cancelConsent(request);
        return { ok: false, reason: 'cancelled' };
      }
      const confirmed = await gateway.confirmConsent(request);
      if (!confirmed.ok) {
        gateway.cancelConsent(request);
        const reason = mapLocalDiscoveryError(confirmed.code);
        helpers.showStaticMessage(
          'error',
          reason === 'untrusted'
            ? 'untrusted'
            : reason === 'storeUnavailable'
              ? 'storeUnavailable'
              : 'configError',
        );
        return { ok: false, reason };
      }
      const status = helpers.refresh();
      const summary = gateway.getConsentSummary();
      if (!status.consent.localDiscovery || !summary.ok || !summary.summary.localDiscovery) {
        helpers.showStaticMessage('error', 'storeUnavailable');
        return { ok: false, reason: 'storeUnavailable' };
      }
      return { ok: true };
    } finally {
      release();
    }
  };

  const promptSetKeyInternal = async (options: PromptSetKeyOptions = {}): Promise<PromptSetKeyResult> => {
    if (!trusted()) return { ok: false, reason: 'untrusted' };
    const before = gateway.recheckState();
    if (!before.trusted) {
      helpers.showStaticMessage('warning', 'untrusted');
      return { ok: false, reason: 'untrusted' };
    }
    if (before.configError) {
      helpers.showStaticMessage('error', 'configError');
      return { ok: false, reason: 'configError' };
    }
    if (
      (options.provider !== undefined && options.provider !== before.provider) ||
      (options.serviceBase !== undefined && options.serviceBase !== before.serviceBase)
    ) {
      return { ok: false, reason: 'stale' };
    }
    const targetEpoch = before.epoch;
    const targetServiceBase = before.serviceBase;
    const value = await host.showInputBox({
      title: 'LLM API key',
      prompt: 'Enter the API key for the active LLM connection',
      password: true,
      ignoreFocusOut: true,
      validateInput: (input) =>
        input.length > 0 && !gateway.manageKeys().validateKey(input).ok
          ? 'The API key is invalid.'
          : undefined,
    });
    if (value === undefined || value.length === 0) return { ok: false, reason: 'cancelled' };
    const after = gateway.recheckState();
    if (
      !after.trusted ||
      after.epoch !== targetEpoch ||
      after.serviceBase !== targetServiceBase ||
      after.provider !== before.provider
    ) {
      return { ok: false, reason: 'stale' };
    }
    const result = await gateway.manageKeys().setKey(value);
    if (!result.ok) {
      const reason = result.code;
      helpers.showStaticMessage(
        'error',
        reason === 'untrusted'
          ? 'untrusted'
          : reason === 'keyInvalid'
            ? 'keyInvalid'
            : reason === 'keyStoreUnavailable'
              ? 'keyStoreUnavailable'
              : 'configError',
      );
      return { ok: false, reason };
    }
    helpers.refresh();
    return { ok: true };
  };

  const runManageApiKeyFlowInternal = async (): Promise<void> => {
    const listed = gateway.manageKeys().listKnownKeys();
    if (!listed.ok) {
      helpers.showStaticMessage('error', 'keyStoreUnavailable');
      return;
    }
    const status = gateway.recheckState();
    const currentConnection = sanitizeUiText(
      status.connectionLabel || status.connectionId || 'Active connection',
      64,
    );
    const current = listed.keys.find((key) => key.isCurrent);
    const items: { label: string; description?: string; value: string }[] = [
      {
        label: current ? 'Change API key…' : 'Set API key…',
        description: `Active: ${currentConnection}`,
        value: '__set__',
      },
    ];
    if (status.enabled && status.trusted) {
      items.push({
        label: 'Switch LLM Connection…',
        description: 'Choose another active connection before managing its key',
        value: '__switch__',
      });
    }
    if (current) {
      items.push({
        label: 'Remove API key…',
        description: `${sanitizeUiText(current.origin, 80)} · …${current.keyIdSuffix}`,
        value: `remove:${current.keyId}`,
      });
    }
    for (const key of listed.keys) {
      if (key.isCurrent) continue;
      items.push({
        label: 'Remove known key…',
        description: `${sanitizeUiText(key.origin, 80)} · …${key.keyIdSuffix}`,
        value: `remove:${key.keyId}`,
      });
    }
    const picked = await host.showQuickPick(items, { title: 'Manage API Key' });
    if (typeof picked !== 'string') return;
    if (picked === '__switch__') {
      await host.executeCommand('parser3-apus.llm.switchConnection');
      return;
    }
    if (picked === '__set__') {
      const status = gateway.recheckState();
      if (!status.trusted) {
        helpers.showStaticMessage('warning', 'untrusted');
        return;
      }
      if (!status.enabled) {
        helpers.showStaticMessage('warning', 'disabled');
        return;
      }
      await promptSetKeyInternal({ provider: status.provider, serviceBase: status.serviceBase });
      return;
    }
    const keyId = picked.slice('remove:'.length);
    const answer = await host.showWarningMessage(
      'Remove this API key from SecretStorage?',
      {
        modal: true,
        actions: [
          { id: 'remove', label: 'Remove' },
          { id: 'cancel', label: 'Cancel' },
        ],
      },
    );
    if (answer !== 'remove') return;
    const removed = await gateway.manageKeys().removeKey(keyId);
    if (!removed.ok) {
      helpers.showStaticMessage(
        'error',
        removed.code === 'keyStoreUnavailable' ? 'keyStoreUnavailable' : 'keyInvalid',
      );
      return;
    }
    helpers.refresh();
  };

  const runPolicyIntroFlowGuarded = async (): Promise<boolean> => {
    if (!acquire()) return false;
    try {
      return await runPolicyIntroFlow();
    } finally {
      release();
    }
  };

  const promptSetKey = async (options: PromptSetKeyOptions = {}): Promise<PromptSetKeyResult> => {
    if (!acquire()) return { ok: false, reason: 'cancelled' };
    try {
      return await promptSetKeyInternal(options);
    } finally {
      release();
    }
  };

  const runManageApiKeyFlow = async (): Promise<void> => {
    if (!acquire()) return;
    try {
      await runManageApiKeyFlowInternal();
    } finally {
      release();
    }
  };

  return {
    runPolicyIntroFlow: runPolicyIntroFlowGuarded,
    runEndpointConsentFlow,
    runInlineAutoConsentFlow,
    runLocalDiscoveryConsentFlow,
    promptSetKey,
    runManageApiKeyFlow,
    dispose: () => {
      disposed = true;
      for (const request of pending) gateway.cancelConsent(request);
      pending.clear();
    },
  };
}
