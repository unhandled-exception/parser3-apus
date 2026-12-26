import { REASONING_EFFORTS } from '@parser3-apus/llm-contract';
import type {
  ConnectionProfile,
  EndpointDescriptor,
  HostLocation,
  LlmFeature,
  ProviderPreset,
  ReasoningEffort,
  Settings,
  Status,
} from '@parser3-apus/llm-contract';
import { formatHostLocation } from './status';
import type {
  LlmChooseModelContext,
  LlmUiContextBase,
  LlmWizardContext,
  PromptSetKeyResult,
  QuickPickItem,
  QuickPickOptions,
} from './types';

const ALL_FEATURES: readonly LlmFeature[] = ['docs', 'inline_manual', 'inline_auto', 'fix'];
const SETTINGS_FILTER = '@ext:unhandled-exception.parser3-apus-code';
const MANUAL_MODEL = '__manual_model__';
const CANCEL = '__cancel__';
const DEFAULT_REASONING = '__default_reasoning__';

const LOCAL_RUNTIMES = [
  { preset: 'ollama', label: 'Ollama' },
  { preset: 'lmStudio', label: 'LM Studio' },
  { preset: 'llamaCpp', label: 'llama.cpp' },
] as const;

type LocalRuntimePreset = (typeof LOCAL_RUNTIMES)[number]['preset'];
type Scenario = 'deepseek' | 'cloudRuEvolution' | 'local' | 'custom';

interface PreTargetState {
  readonly hostKey: string;
  readonly enabled: boolean;
  readonly connectionId?: string;
  readonly connectionLabel?: string;
  readonly serviceBase?: string;
  readonly model: string;
  readonly inlineMode: string;
  readonly epoch: number;
  readonly revision: number;
  readonly consent: {
    readonly endpoint: boolean;
    readonly inlineAuto: boolean;
    readonly localDiscovery: boolean;
  };
}

interface Target {
  readonly hostKey: string;
  readonly connectionId: string;
  readonly provider: 'openaiCompatible';
  readonly serviceBase: string;
  expectedEpoch: number;
  consent: {
    endpoint: boolean;
    inlineAuto: boolean;
    localDiscovery: boolean;
  };
}

interface LocalEndpointChoice {
  readonly preset: LocalRuntimePreset;
  readonly baseUrl: string;
  readonly draftModel?: string;
}

interface LocalChoiceResult {
  readonly choice: LocalEndpointChoice;
  readonly state: PreTargetState;
}

type LocalSelection =
  | { readonly kind: 'model'; readonly runtime: LocalRuntimePreset; readonly model: string }
  | { readonly kind: 'manual' };

type ModelStageResult =
  | { readonly kind: 'continue'; readonly target: Target }
  | { readonly kind: 'abort'; readonly target: Target };

function showConfigError(ctx: LlmUiContextBase): void {
  ctx.showStaticMessage('error', 'configError', ['openSettings']);
  void ctx.host.openSettings(SETTINGS_FILTER);
}

function showSettingsError(ctx: LlmUiContextBase, code: string): void {
  if (code === 'untrusted') ctx.showStaticMessage('warning', 'untrusted');
  else if (code === 'disabled') ctx.showStaticMessage('warning', 'disabled');
  else showConfigError(ctx);
}

function preTargetGuard(
  ctx: LlmUiContextBase,
  expectedHostKey?: string,
): { readonly ok: true; readonly status: Status } | { readonly ok: false } {
  const status = ctx.refresh();
  if (!status.trusted) {
    ctx.showStaticMessage('warning', 'untrusted');
    return { ok: false };
  }
  if (status.configError) {
    showConfigError(ctx);
    return { ok: false };
  }
  if (expectedHostKey !== undefined && status.hostKey !== expectedHostKey) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return { ok: false };
  }
  return { ok: true, status };
}

function capturePreTarget(status: Status): PreTargetState {
  return {
    hostKey: status.hostKey,
    enabled: status.enabled,
    ...(status.connectionId !== undefined ? { connectionId: status.connectionId } : {}),
    ...(status.connectionLabel !== undefined ? { connectionLabel: status.connectionLabel } : {}),
    ...(status.serviceBase !== undefined ? { serviceBase: status.serviceBase } : {}),
    model: status.model,
    inlineMode: status.inlineMode,
    epoch: status.epoch,
    revision: status.revision,
    consent: {
      endpoint: status.consent.endpoint,
      inlineAuto: status.consent.inlineAuto,
      localDiscovery: status.consent.localDiscovery,
    },
  };
}

function samePreTargetFields(status: Status, state: PreTargetState): boolean {
  return (
    status.connectionId === state.connectionId &&
    status.connectionLabel === state.connectionLabel &&
    status.serviceBase === state.serviceBase &&
    status.model === state.model &&
    status.inlineMode === state.inlineMode
  );
}

function sameConsent(
  status: Status,
  consent: PreTargetState['consent'],
): boolean {
  return (
    status.consent.endpoint === consent.endpoint &&
    status.consent.inlineAuto === consent.inlineAuto &&
    status.consent.localDiscovery === consent.localDiscovery
  );
}

function settingsFingerprint(settings: Settings): string {
  return JSON.stringify({
    enabled: settings.enabled,
    activeConnection: settings.activeConnection,
    connections: settings.connections.map((profile) => ({
      connectionId: profile.connectionId,
      label: profile.label,
      protocol: profile.protocol,
      preset: profile.preset,
      baseUrl: profile.baseUrl,
      model: profile.model,
      capabilities: profile.capabilities
        ? {
            chat: profile.capabilities.chat,
            fim: profile.capabilities.fim,
            models: profile.capabilities.models,
          }
        : undefined,
      fimMode: profile.fimMode,
      reasoningEffort: profile.reasoningEffort,
    })),
    language: settings.language,
    exclude: settings.exclude,
    inlineMode: settings.inlineMode,
  });
}

function checkPreTarget(
  ctx: LlmUiContextBase,
  state: PreTargetState,
): { readonly ok: true; readonly status: Status } | { readonly ok: false } {
  const guarded = preTargetGuard(ctx, state.hostKey);
  if (!guarded.ok) return guarded;
  const status = guarded.status;
  if (
    status.enabled !== state.enabled ||
    !samePreTargetFields(status, state) ||
    status.epoch !== state.epoch ||
    status.revision !== state.revision ||
    !sameConsent(status, state.consent)
  ) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return { ok: false };
  }
  return guarded;
}

function sameTargetFields(status: Status, target: Target): boolean {
  return (
    status.hostKey === target.hostKey &&
    status.provider === target.provider &&
    status.connectionId === target.connectionId &&
    status.serviceBase === target.serviceBase
  );
}

function anchorTarget(target: Target, status: Status): void {
  target.expectedEpoch = status.epoch;
  target.consent = {
    endpoint: status.consent.endpoint,
    inlineAuto: status.consent.inlineAuto,
    localDiscovery: status.consent.localDiscovery,
  };
}

function stableTargetStatus(
  ctx: LlmUiContextBase,
  target: Target,
): { readonly ok: true; readonly status: Status } | { readonly ok: false } {
  const guarded = preTargetGuard(ctx, target.hostKey);
  if (!guarded.ok) return guarded;
  if (!sameTargetFields(guarded.status, target)) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return { ok: false };
  }
  return guarded;
}

function checkTarget(
  ctx: LlmUiContextBase,
  target: Target,
): { readonly ok: true; readonly status: Status } | { readonly ok: false } {
  const stable = stableTargetStatus(ctx, target);
  if (!stable.ok) return stable;
  const status = stable.status;
  if (
    status.epoch !== target.expectedEpoch ||
    status.consent.endpoint !== target.consent.endpoint ||
    status.consent.inlineAuto !== target.consent.inlineAuto ||
    status.consent.localDiscovery !== target.consent.localDiscovery
  ) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return { ok: false };
  }
  return { ok: true, status };
}

async function pickValue<T>(
  ctx: LlmUiContextBase,
  items: readonly QuickPickItem<T>[],
  options?: QuickPickOptions,
): Promise<T | undefined> {
  const picked = await ctx.host.showQuickPick(items, options);
  if (Array.isArray(picked)) return undefined;
  return picked as T | undefined;
}

function endpointProfile(
  preset: ProviderPreset | undefined,
  baseUrl: string,
  model = '',
): ConnectionProfile {
  return {
    connectionId: 'describe',
    label: 'Descriptor',
    protocol: 'openaiChatCompletions',
    ...(preset !== undefined ? { preset } : {}),
    baseUrl,
    model,
  };
}

function describe(ctx: LlmUiContextBase, profile: ConnectionProfile): EndpointDescriptor | undefined {
  const result = ctx.gateway.describeEndpoint(profile);
  return result.ok ? result.descriptor : undefined;
}

async function promptBaseUrl(
  ctx: LlmUiContextBase,
  preset: ProviderPreset | undefined,
  initial: string,
  hostLocation: HostLocation,
): Promise<string | undefined> {
  const isLocal = preset === 'ollama' || preset === 'lmStudio' || preset === 'llamaCpp';
  const value = await ctx.host.showInputBox({
    title: `LLM base URL — ${formatHostLocation(hostLocation)}`,
    prompt: preset
      ? 'Leave empty for the preset default, or enter an origin override'
      : 'Enter an HTTPS URL (or literal loopback HTTP); the base path is preserved',
    value: initial,
    validateInput: (input) => {
      const descriptor = describe(ctx, endpointProfile(preset, input));
      if (descriptor) return undefined;
      return isLocal ? 'Enter a literal loopback URL.' : 'Enter a valid HTTPS base URL.';
    },
  });
  return value;
}

function defaultConnectionLabel(preset: ProviderPreset | undefined): string {
  if (preset === 'deepseek') return 'DeepSeek';
  if (preset === 'cloudRuEvolution') return 'Cloud.ru Evolution';
  if (preset === 'ollama') return 'Ollama';
  if (preset === 'lmStudio') return 'LM Studio';
  if (preset === 'llamaCpp') return 'llama.cpp';
  return 'Custom';
}

async function promptConnectionLabel(
  ctx: LlmUiContextBase,
  preset: ProviderPreset | undefined,
  existing?: ConnectionProfile,
): Promise<string | undefined> {
  const fallback = existing?.label ?? defaultConnectionLabel(preset);
  const value = await ctx.host.showInputBox({
    title: existing ? 'Edit LLM connection: label' : 'Add LLM connection: label',
    prompt: 'Connection label',
    value: fallback,
    validateInput: (input) =>
      input.trim().length > 0 && input.length <= 64 && !/[\u0000-\u001f\u007f]/.test(input)
        ? undefined
        : 'Enter a label.',
  });
  return value;
}

async function promptReasoningEffort(
  ctx: LlmUiContextBase,
  preset: ProviderPreset | undefined,
  existing: ReasoningEffort | undefined,
): Promise<ReasoningEffort | 'default' | undefined> {
  const items: QuickPickItem<ReasoningEffort | 'default'>[] = [];
  if (preset !== 'ollama') {
    items.push({
      label: 'Default (not sent)',
      description: 'Only an explicit value is sent for this preset',
      picked: existing === undefined,
      value: 'default',
    });
  }
  for (const effort of REASONING_EFFORTS) {
    const picked = existing === undefined ? preset === 'ollama' && effort === 'none' : existing === effort;
    items.push({ label: effort, picked, value: effort });
  }
  const picked = await pickValue(ctx, items, {
    title: 'Reasoning effort',
    placeHolder: 'Select reasoning effort for chat requests',
  });
  return picked;
}

function nextConnectionId(connections: readonly ConnectionProfile[]): string {
  let index = 1;
  while (connections.some((profile) => profile.connectionId === `conn-${index}`)) index += 1;
  return `conn-${index}`;
}

function remoteGuidanceText(): string {
  return [
    'Local discovery probes 127.0.0.1 inside the remote extension host or container.',
    'Run the model on the remote host, or forward only the needed port with an explicit loopback bind:',
    'Host my-server',
    '  RemoteForward 127.0.0.1:11434 127.0.0.1:11434',
    'Without an explicit loopback bind and with GatewayPorts yes, the port may be reachable by other machines.',
    'Check that the port is free on the remote host and reconnect after changing the SSH config.',
    'Local Ollama and LM Studio often have no authentication; a forwarded port can be reached by processes and other users on the remote host.',
    'Forward only the needed port and only on a trusted remote host; be especially careful on shared remotes and Codespaces.',
  ].join('\n');
}

function showRemoteGuidance(ctx: LlmUiContextBase): void {
  void ctx.host.showInformationMessage(
    'Local discovery did not find models on the remote host. Run the model on the remote host or configure SSH RemoteForward for only the needed loopback port; automatic tunnels are not created.',
    { detail: remoteGuidanceText() },
  );
}

async function ensureEnabledForTarget(
  ctx: LlmUiContextBase,
  target: Target,
): Promise<'enabled' | 'declined' | 'abort'> {
  const current = checkTarget(ctx, target);
  if (!current.ok) return 'abort';
  if (current.status.enabled) return 'enabled';
  const answer = await ctx.host.showInformationMessage('Enable LLM now?', {
    modal: true,
    detail: 'LLM is disabled. Network requests are allowed only after explicit enablement.',
    actions: [
      { id: 'enable', label: 'Enable' },
      { id: 'cancel', label: 'Cancel' },
    ],
  });
  if (answer !== 'enable') return 'declined';
  const before = checkTarget(ctx, target);
  if (!before.ok) return 'abort';
  const result = await ctx.gateway.updateSettings({ enabled: true });
  if (!result.ok) {
    showSettingsError(ctx, result.code);
    return 'abort';
  }
  const after = ctx.refresh();
  if (!after.trusted) {
    ctx.showStaticMessage('warning', 'untrusted');
    return 'abort';
  }
  if (after.configError) {
    showConfigError(ctx);
    return 'abort';
  }
  if (!after.enabled || !sameTargetFields(after, target)) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return 'abort';
  }
  if (
    after.consent.endpoint !== before.status.consent.endpoint ||
    after.consent.inlineAuto !== before.status.consent.inlineAuto ||
    after.consent.localDiscovery !== before.status.consent.localDiscovery
  ) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return 'abort';
  }
  anchorTarget(target, after);
  return 'enabled';
}

async function ensureEnabledPreTarget(
  ctx: LlmUiContextBase,
  state: PreTargetState,
): Promise<{ readonly kind: 'enabled' | 'declined' | 'abort'; readonly state?: PreTargetState }> {
  const current = checkPreTarget(ctx, state);
  if (!current.ok) return { kind: 'abort' };
  if (current.status.enabled) return { kind: 'enabled', state };
  const answer = await ctx.host.showInformationMessage('Enable LLM now?', {
    modal: true,
    detail: 'LLM is disabled. Network requests are allowed only after explicit enablement.',
    actions: [
      { id: 'enable', label: 'Enable' },
      { id: 'cancel', label: 'Cancel' },
    ],
  });
  if (answer !== 'enable') return { kind: 'declined', state };
  const before = checkPreTarget(ctx, state);
  if (!before.ok) return { kind: 'abort' };
  const result = await ctx.gateway.updateSettings({ enabled: true });
  if (!result.ok) {
    showSettingsError(ctx, result.code);
    return { kind: 'abort' };
  }
  const after = ctx.refresh();
  if (!after.trusted) {
    ctx.showStaticMessage('warning', 'untrusted');
    return { kind: 'abort' };
  }
  if (after.configError) {
    showConfigError(ctx);
    return { kind: 'abort' };
  }
  if (
    !after.enabled ||
    after.hostKey !== state.hostKey ||
    !samePreTargetFields(after, state) ||
    !sameConsent(after, before.status.consent)
  ) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return { kind: 'abort' };
  }
  return { kind: 'enabled', state: capturePreTarget(after) };
}

function localRuntimeLabel(preset: LocalRuntimePreset): string {
  return LOCAL_RUNTIMES.find((runtime) => runtime.preset === preset)?.label ?? preset;
}

async function manualLocalChoice(
  ctx: LlmUiContextBase,
  state: PreTargetState,
): Promise<LocalChoiceResult | undefined> {
  const guarded = checkPreTarget(ctx, state);
  if (!guarded.ok) return undefined;
  const runtime = await pickValue<LocalRuntimePreset | typeof CANCEL>(
    ctx,
    [
      ...LOCAL_RUNTIMES.map((entry) => ({ label: entry.label, value: entry.preset })),
      { label: 'Cancel', value: CANCEL },
    ],
    { title: 'Local runtime' },
  );
  if (runtime === undefined || runtime === CANCEL) return undefined;
  const defaultUrl = describe(ctx, endpointProfile(runtime, ''));
  if (!defaultUrl) {
    showConfigError(ctx);
    return undefined;
  }
  const value = await ctx.host.showInputBox({
    title: `Local runtime URL — ${formatHostLocation(guarded.status.hostLocation)}`,
    prompt: 'Enter the literal loopback URL for this runtime',
    value: defaultUrl.serviceBase,
    validateInput: (input) =>
      describe(ctx, endpointProfile(runtime, input)) ? undefined : 'Enter a literal loopback URL.',
  });
  if (value === undefined) return undefined;
  const resolved = describe(ctx, endpointProfile(runtime, value));
  if (!resolved) {
    showConfigError(ctx);
    return undefined;
  }
  return {
    choice: { preset: runtime, baseUrl: resolved.serviceBase },
    state: capturePreTarget(guarded.status),
  };
}

function mapProbeError(ctx: LlmUiContextBase, code: string): void {
  if (code === 'untrusted') ctx.showStaticMessage('warning', 'untrusted');
  else if (code === 'disabled') ctx.showStaticMessage('warning', 'disabled');
  else if (code === 'configError') showConfigError(ctx);
  else if (code === 'consentRequired') ctx.showStaticMessage('warning', 'consentRequired');
  else if (code === 'consentStoreUnavailable') ctx.showStaticMessage('error', 'storeUnavailable');
  else if (code === 'consentStale') ctx.showStaticMessage('warning', 'settingsChanged');
  else if (code === 'cancelled' || code === 'epochChanged') return;
  else ctx.showStaticMessage('error', 'endpointError');
}

async function chooseLocalEndpoint(
  ctx: LlmUiContextBase,
  initialState: PreTargetState,
): Promise<LocalChoiceResult | undefined> {
  let state = initialState;
  const consent = await ctx.consentFlows.runLocalDiscoveryConsentFlow();
  if (!consent.ok) {
    if (consent.reason === 'cancelled') {
      const guarded = checkPreTarget(ctx, state);
      if (!guarded.ok) return undefined;
      if (guarded.status.hostLocation.kind === 'remote') showRemoteGuidance(ctx);
      return manualLocalChoice(ctx, state);
    }
    if (consent.reason === 'untrusted') {
      ctx.showStaticMessage('warning', 'untrusted');
      return undefined;
    }
    if (consent.reason === 'consentStale') {
      ctx.showStaticMessage('warning', 'settingsChanged');
      return undefined;
    }
    if (consent.reason === 'busy') {
      ctx.showStaticMessage('warning', 'operationInvalid');
      return undefined;
    }
    if (consent.reason === 'descriptorUnavailable') {
      showConfigError(ctx);
      return undefined;
    }
    ctx.showStaticMessage('error', 'storeUnavailable');
    return undefined;
  }
  const afterConsentGuard = preTargetGuard(ctx, state.hostKey);
  if (!afterConsentGuard.ok) return undefined;
  const consentStatus = afterConsentGuard.status;
  if (
    consentStatus.enabled !== state.enabled ||
    !samePreTargetFields(consentStatus, state) ||
    consentStatus.consent.endpoint !== state.consent.endpoint ||
    consentStatus.consent.inlineAuto !== state.consent.inlineAuto ||
    !consentStatus.consent.localDiscovery
  ) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return undefined;
  }
  state = capturePreTarget(consentStatus);
  const enabled = await ensureEnabledPreTarget(ctx, state);
  if (enabled.kind === 'abort') return undefined;
  if (enabled.kind === 'declined') {
    if (consentStatus.hostLocation.kind === 'remote') showRemoteGuidance(ctx);
    return manualLocalChoice(ctx, state);
  }
  state = enabled.state ?? state;
  const probe = await ctx.gateway.probeLocal();
  if (!probe.ok) {
    if (probe.code === 'cancelled' || probe.code === 'epochChanged') return undefined;
    mapProbeError(ctx, probe.code);
    return undefined;
  }
  const items: QuickPickItem<LocalSelection>[] = [];
  let foundModels = false;
  for (const runtime of LOCAL_RUNTIMES) {
    const result = probe.results.find((entry) => entry.runtime === runtime.preset);
    if (!result || result.status !== 'ok' || result.models.length === 0) continue;
    foundModels = true;
    for (const model of result.models) {
      items.push({
        label: `${runtime.label}: ${ctx.sanitizeUiText(model.id, 64) || '(model)'}`,
        description: result.truncated ? 'List truncated' : runtime.label,
        value: { kind: 'model', runtime: runtime.preset, model: model.id },
      });
    }
  }
  items.push({
    label: 'Enter runtime URL manually…',
    description: 'Choose a runtime and enter a literal loopback URL',
    value: { kind: 'manual' },
  });
  if (consentStatus.hostLocation.kind === 'remote' && !foundModels) showRemoteGuidance(ctx);
  const picked = await pickValue(ctx, items, {
    title: `Local model discovery — ${formatHostLocation(consentStatus.hostLocation)}`,
  });
  if (picked === undefined) return undefined;
  if (picked.kind === 'manual') return manualLocalChoice(ctx, state);
  const defaultUrl = describe(ctx, endpointProfile(picked.runtime, ''));
  if (!defaultUrl) {
    showConfigError(ctx);
    return undefined;
  }
  return {
    choice: {
      preset: picked.runtime,
      baseUrl: defaultUrl.serviceBase,
      draftModel: picked.model,
    },
    state,
  };
}

function handleEndpointConsentFailure(ctx: LlmUiContextBase, reason: string): void {
  if (reason === 'cancelled') return;
  if (reason === 'untrusted') ctx.showStaticMessage('warning', 'untrusted');
  else if (reason === 'consentStale') ctx.showStaticMessage('warning', 'settingsChanged');
  else if (reason === 'configError') showConfigError(ctx);
  else if (reason === 'busy') ctx.showStaticMessage('warning', 'operationInvalid');
  else if (reason === 'storeUnavailable') ctx.showStaticMessage('error', 'storeUnavailable');
}

async function writeModel(
  ctx: LlmUiContextBase,
  target: Target,
  value: string,
): Promise<boolean> {
  const checked = checkTarget(ctx, target);
  if (!checked.ok) return false;
  const updated = await ctx.gateway.updateSettings({ model: value });
  if (!updated.ok) {
    showSettingsError(ctx, updated.code);
    return false;
  }
  const after = ctx.refresh();
  if (!after.trusted) {
    ctx.showStaticMessage('warning', 'untrusted');
    return false;
  }
  if (after.configError) {
    showConfigError(ctx);
    return false;
  }
  if (!sameTargetFields(after, target) || after.model !== value) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return false;
  }
  anchorTarget(target, after);
  return true;
}

async function promptManualModel(
  ctx: LlmUiContextBase,
  target: Target,
  prefill: string,
): Promise<ModelStageResult> {
  const value = await ctx.host.showInputBox({
    title: 'Choose LLM model',
    prompt: 'Enter the model identifier',
    value: prefill,
    validateInput: (input) => {
      const check = ctx.gateway.validateModel(input);
      return check.ok ? undefined : 'Enter a valid model identifier.';
    },
  });
  if (value === undefined) return { kind: 'continue', target };
  if (!ctx.gateway.validateModel(value).ok) return { kind: 'continue', target };
  const ok = await writeModel(ctx, target, value);
  return ok ? { kind: 'continue', target } : { kind: 'abort', target };
}

async function modelStage(
  ctx: LlmUiContextBase,
  target: Target,
  draftModel: string | undefined,
): Promise<ModelStageResult> {
  if (draftModel !== undefined) {
    const ok = await writeModel(ctx, target, draftModel);
    return ok ? { kind: 'continue', target } : { kind: 'abort', target };
  }
  const enabled = await ensureEnabledForTarget(ctx, target);
  if (enabled === 'abort') return { kind: 'abort', target };
  const current = checkTarget(ctx, target);
  if (!current.ok) return { kind: 'abort', target };
  const status = current.status;
  if (!status.enabled || !status.consent.endpoint) {
    return promptManualModel(ctx, target, status.model);
  }
  if (status.keyRequired && !status.keyPresent) {
    ctx.showStaticMessage('warning', 'keyRequired');
    return promptManualModel(ctx, target, status.model);
  }
  const models = await ctx.gateway.sendModels();
  if (!models.ok) {
    if (models.code === 'untrusted') {
      ctx.showStaticMessage('warning', 'untrusted');
      return { kind: 'abort', target };
    }
    if (models.code === 'configError') {
      showConfigError(ctx);
      return { kind: 'abort', target };
    }
    if (models.code === 'epochChanged' || models.code === 'cancelled') {
      return { kind: 'abort', target };
    }
    if (models.code === 'disabled') {
      ctx.showStaticMessage('warning', 'disabled');
      return promptManualModel(ctx, target, status.model);
    }
    ctx.notifier.reportError(models, { feature: 'docs', userInitiated: true });
    return promptManualModel(ctx, target, status.model);
  }
  const items: QuickPickItem<string>[] = models.models.map((model) => ({
    label: ctx.sanitizeUiText(model.id, 64) || '(model)',
    description: models.truncated ? 'List truncated' : undefined,
    value: model.id,
  }));
  items.push({ label: 'Enter model manually…', value: MANUAL_MODEL });
  const picked = await pickValue(ctx, items, { title: 'Choose LLM model' });
  if (picked === undefined) return { kind: 'continue', target };
  if (picked === MANUAL_MODEL) return promptManualModel(ctx, target, status.model);
  const ok = await writeModel(ctx, target, picked);
  return ok ? { kind: 'continue', target } : { kind: 'abort', target };
}

async function optionalTestConnection(ctx: LlmUiContextBase, target: Target): Promise<boolean> {
  const checked = checkTarget(ctx, target);
  if (!checked.ok) return false;
  const before = checked.status;
  if (!before.enabled || !before.consent.endpoint) return true;
  if (before.keyRequired && !before.keyPresent) return true;
  const answer = await ctx.host.showInformationMessage('Test LLM connection?', {
    actions: [
      { id: 'test', label: 'Test' },
      { id: 'skip', label: 'Skip' },
    ],
  });
  if (answer !== 'test') return true;
  const pre = checkTarget(ctx, target);
  if (!pre.ok) return false;
  const result = await ctx.gateway.testConnection();
  if (result.ok) {
    await ctx.host.showInformationMessage(`Connection test succeeded (${result.mode}).`);
    return true;
  }
  if (result.code === 'untrusted') {
    ctx.showStaticMessage('warning', 'untrusted');
    return false;
  }
  if (result.code === 'configError') {
    showConfigError(ctx);
    return false;
  }
  ctx.notifier.reportError(result, { feature: 'docs', userInitiated: true });
  return true;
}

function reasoningSummary(profile: ConnectionProfile): string {
  if (profile.reasoningEffort !== undefined) return profile.reasoningEffort;
  return profile.preset === 'ollama' ? 'none (default)' : 'default (not sent)';
}

async function finishWizard(ctx: LlmUiContextBase, target: Target): Promise<void> {
  const checked = checkTarget(ctx, target);
  if (!checked.ok) return;
  const status = checked.status;
  const settings = ctx.gateway.readSettings();
  const active = settings.connections.find((profile) => profile.connectionId === target.connectionId);
  if (!active) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return;
  }
  const descriptor = describe(ctx, active);
  if (!descriptor) {
    showConfigError(ctx);
    return;
  }
  const summary = [
    `Connection: ${ctx.sanitizeUiText(active.label, 64) || ctx.sanitizeUiText(active.connectionId, 64)}`,
    `Provider: ${status.provider}`,
    `Endpoint: ${ctx.sanitizeUiText(descriptor.origin, 200)}`,
    `Model: ${ctx.sanitizeUiText(status.model, 64) || '(no model)'}`,
    `Host: ${formatHostLocation(status.hostLocation)}`,
    `Reasoning effort: ${reasoningSummary(active)}`,
    `Inline mode: requested ${status.inlineMode}; effective ${status.effectiveInlineMode}`,
  ].join('\n');
  const offerEnable = !status.enabled && status.configured && status.trusted;
  const answer = await ctx.host.showInformationMessage('LLM configuration complete.', {
    modal: true,
    detail: summary,
    actions: offerEnable
      ? [
          { id: 'enable', label: 'Enable' },
          { id: 'cancel', label: 'Cancel' },
        ]
      : [{ id: 'close', label: 'Close' }],
  });
  if (!offerEnable || answer !== 'enable') return;
  const before = checkTarget(ctx, target);
  if (!before.ok) return;
  const result = await ctx.gateway.updateSettings({ enabled: true });
  if (!result.ok) {
    showSettingsError(ctx, result.code);
    return;
  }
  const after = ctx.refresh();
  if (!after.trusted) ctx.showStaticMessage('warning', 'untrusted');
  else if (after.configError) showConfigError(ctx);
  else if (!after.enabled || !sameTargetFields(after, target)) {
    ctx.showStaticMessage('warning', 'settingsChanged');
  }
}

interface ProfileWizardInput {
  readonly existing?: ConnectionProfile;
  readonly profile: ConnectionProfile;
  readonly descriptor: EndpointDescriptor;
  readonly draftModel?: string;
  readonly preTargetState: PreTargetState;
}

async function runProfileWizard(ctx: LlmUiContextBase, input: ProfileWizardInput): Promise<void> {
  let profile = input.profile;
  const hostKey = input.preTargetState.hostKey;
  const initial = checkPreTarget(ctx, input.preTargetState);
  if (!initial.ok) return;
  if (input.existing) {
    const existingDescriptor = describe(ctx, input.existing);
    const endpointChanged =
      !existingDescriptor ||
      existingDescriptor.serviceBase !== input.descriptor.serviceBase ||
      input.existing.preset !== profile.preset;
    const activeForExisting = initial.status.connectionId === input.existing.connectionId;
    const hasConsentOrConfigured =
      activeForExisting &&
      (initial.status.consent.endpoint || initial.status.consent.inlineAuto || initial.status.configured);
    if (endpointChanged && (!activeForExisting || hasConsentOrConfigured)) {
      const confirmed = await ctx.host.showWarningMessage('Change LLM endpoint?', {
        modal: true,
        detail:
          'Changing this connection endpoint or preset removes its endpoint and automatic inline consents. The stored key for the old endpoint stays until removed manually.',
        actions: [
          { id: 'change', label: 'Change' },
          { id: 'cancel', label: 'Cancel' },
        ],
      });
      if (confirmed !== 'change') return;
      const recheck = checkPreTarget(ctx, input.preTargetState);
      if (!recheck.ok) return;
    }
  }
  const settings = ctx.gateway.readSettings();
  if (input.existing && !settings.connections.some((entry) => entry.connectionId === profile.connectionId)) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return;
  }
  const nextConnections = input.existing
    ? settings.connections.map((entry) =>
        entry.connectionId === profile.connectionId ? profile : entry,
      )
    : [...settings.connections, profile];
  const update = await ctx.gateway.updateSettings({
    connections: nextConnections,
    activeConnection: profile.connectionId,
  });
  if (!update.ok) {
    showSettingsError(ctx, update.code);
    return;
  }
  const afterWrite = ctx.refresh();
  if (!afterWrite.trusted) {
    ctx.showStaticMessage('warning', 'untrusted');
    return;
  }
  if (afterWrite.configError) {
    showConfigError(ctx);
    return;
  }
  if (
    afterWrite.hostKey !== hostKey ||
    afterWrite.connectionId !== profile.connectionId ||
    afterWrite.provider !== 'openaiCompatible' ||
    afterWrite.serviceBase !== input.descriptor.serviceBase
  ) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return;
  }
  const readBack = ctx.gateway.readSettings().connections.find(
    (entry) => entry.connectionId === profile.connectionId,
  );
  if (readBack) profile = readBack;
  const target: Target = {
    hostKey,
    connectionId: profile.connectionId,
    provider: 'openaiCompatible',
    serviceBase: input.descriptor.serviceBase,
    expectedEpoch: afterWrite.epoch,
    consent: {
      endpoint: afterWrite.consent.endpoint,
      inlineAuto: afterWrite.consent.inlineAuto,
      localDiscovery: afterWrite.consent.localDiscovery,
    },
  };
  if (profile.preset !== 'ollama') {
    // ADR 0023: установка ключа сбрасывает endpoint-согласие подключения,
    // поэтому ключ запрашивается до согласия; сетевых запросов до него нет.
    const preKey = checkTarget(ctx, target);
    if (!preKey.ok) return;
    const keyResult: PromptSetKeyResult = await ctx.consentFlows.promptSetKey({
      provider: target.provider,
      serviceBase: target.serviceBase,
    });
    if (!keyResult.ok) {
      if (keyResult.reason === 'stale') {
        ctx.showStaticMessage('warning', 'settingsChanged');
        return;
      }
      if (keyResult.reason === 'untrusted') {
        ctx.showStaticMessage('warning', 'untrusted');
        return;
      }
      if (keyResult.reason === 'configError') {
        showConfigError(ctx);
        return;
      }
      // Отмена ввода, невалидный ключ или недоступное хранилище не записывают ключ:
      // мастер продолжает ручной настройкой без сетевых шагов.
      const unchanged = checkTarget(ctx, target);
      if (!unchanged.ok) return;
      anchorTarget(target, unchanged.status);
    } else {
      const afterKey = stableTargetStatus(ctx, target);
      if (!afterKey.ok) return;
      anchorTarget(target, afterKey.status);
    }
  }
  const preConsent = checkTarget(ctx, target);
  if (!preConsent.ok) return;
  const preConsentSnapshot = capturePreTarget(preConsent.status);
  const preConsentSettings = settingsFingerprint(ctx.gateway.readSettings());
  const consent = await ctx.consentFlows.runEndpointConsentFlow([...ALL_FEATURES], {
    askInlineAuto: true,
  });
  if (!consent.ok) {
    handleEndpointConsentFailure(ctx, consent.reason);
    return;
  }
  const afterConsent = stableTargetStatus(ctx, target);
  if (!afterConsent.ok) return;
  if (
    afterConsent.status.enabled !== preConsentSnapshot.enabled ||
    !samePreTargetFields(afterConsent.status, preConsentSnapshot) ||
    settingsFingerprint(ctx.gateway.readSettings()) !== preConsentSettings ||
    !afterConsent.status.consent.endpoint
  ) {
    ctx.showStaticMessage('warning', 'settingsChanged');
    return;
  }
  if (consent.inlineAuto === 'failed') {
    const reason = consent.inlineAutoReason;
    if (reason === 'untrusted') {
      ctx.showStaticMessage('warning', 'untrusted');
      return;
    }
    if (reason === 'consentStale') {
      ctx.showStaticMessage('warning', 'settingsChanged');
      return;
    }
    if (reason === 'endpointConsentRequired') {
      if (!afterConsent.status.consent.endpoint) {
        ctx.showStaticMessage('warning', 'settingsChanged');
        return;
      }
    } else if (reason === 'subsetInvalid') {
      ctx.showStaticMessage('error', 'invalidConsentSelection');
    } else if (reason === 'busy') {
      ctx.showStaticMessage('warning', 'operationInvalid');
    } else if (reason === 'storeUnavailable') {
      ctx.showStaticMessage('error', 'storeUnavailable');
    } else if (reason === 'cancelled') {
      ctx.showStaticMessage('warning', 'consentRequired');
    }
  }
  anchorTarget(target, afterConsent.status);

  const modelled = await modelStage(ctx, target, input.draftModel);
  if (modelled.kind === 'abort') return;
  const tested = await optionalTestConnection(ctx, target);
  if (!tested) return;
  await finishWizard(ctx, target);
}

async function selectAddScenario(ctx: LlmUiContextBase, hostLocation: HostLocation): Promise<Scenario | undefined> {
  const picked = await pickValue<Scenario | typeof CANCEL>(
    ctx,
    [
      { label: 'DeepSeek (cloud API)', value: 'deepseek' },
      { label: 'Cloud.ru Evolution (cloud API)', value: 'cloudRuEvolution' },
      { label: 'Local runtime (Ollama / LM Studio / llama.cpp)', value: 'local' },
      { label: 'OpenAI-compatible endpoint', value: 'custom' },
      { label: 'Cancel', value: CANCEL },
    ],
    { title: `Configure LLM — ${formatHostLocation(hostLocation)}` },
  );
  if (picked === undefined || picked === CANCEL) return undefined;
  return picked;
}

async function addConnectionWizard(ctx: LlmUiContextBase, preState: PreTargetState): Promise<void> {
  const guarded = checkPreTarget(ctx, preState);
  if (!guarded.ok) return;
  const scenario = await selectAddScenario(ctx, guarded.status.hostLocation);
  if (!scenario) return;
  let preset: ProviderPreset | undefined;
  let rawBaseUrl = '';
  let draftModel: string | undefined;
  let state = preState;
  if (scenario === 'local') {
    const local = await chooseLocalEndpoint(ctx, state);
    if (!local) return;
    preset = local.choice.preset;
    rawBaseUrl = local.choice.baseUrl;
    draftModel = local.choice.draftModel;
    state = local.state;
  } else if (scenario === 'custom') {
    const value = await promptBaseUrl(ctx, undefined, '', guarded.status.hostLocation);
    if (value === undefined) return;
    rawBaseUrl = value;
  } else {
    preset = scenario;
    const value = await promptBaseUrl(ctx, preset, '', guarded.status.hostLocation);
    if (value === undefined) return;
    rawBaseUrl = value;
  }
  const current = checkPreTarget(ctx, state);
  if (!current.ok) return;
  const label = await promptConnectionLabel(ctx, preset);
  if (label === undefined) return;
  const afterLabel = checkPreTarget(ctx, state);
  if (!afterLabel.ok) return;
  const reasoning = await promptReasoningEffort(ctx, preset, undefined);
  if (reasoning === undefined) return;
  const afterDialogs = checkPreTarget(ctx, state);
  if (!afterDialogs.ok) return;
  const settings = ctx.gateway.readSettings();
  const candidate: ConnectionProfile = {
    connectionId: nextConnectionId(settings.connections),
    label,
    protocol: 'openaiChatCompletions',
    ...(preset !== undefined ? { preset } : {}),
    baseUrl: rawBaseUrl,
    model: '',
    ...(reasoning !== 'default' ? { reasoningEffort: reasoning } : {}),
  };
  const resolved = describe(ctx, candidate);
  if (!resolved) {
    showConfigError(ctx);
    return;
  }
  const storedBaseUrl =
    preset !== undefined && rawBaseUrl.trim() === '' ? '' : resolved.serviceBase;
  const profile: ConnectionProfile = { ...candidate, baseUrl: storedBaseUrl };
  const finalResolved = describe(ctx, profile);
  if (!finalResolved) {
    showConfigError(ctx);
    return;
  }
  await runProfileWizard(ctx, {
    profile,
    descriptor: finalResolved,
    draftModel,
    preTargetState: state,
  });
}

async function editConnectionWizard(ctx: LlmUiContextBase, preState: PreTargetState): Promise<void> {
  const guarded = checkPreTarget(ctx, preState);
  if (!guarded.ok) return;
  const settings = ctx.gateway.readSettings();
  if (settings.connections.length === 0) {
    ctx.showStaticMessage('warning', 'configError');
    return;
  }
  const chosen = await pickValue(
    ctx,
    settings.connections.map((profile) => ({
      label: ctx.sanitizeUiText(profile.label, 64) || ctx.sanitizeUiText(profile.connectionId, 64),
      description: profile.connectionId,
      value: profile.connectionId,
    })),
    { title: 'Edit LLM connection' },
  );
  if (chosen === undefined) return;
  const existing = settings.connections.find((profile) => profile.connectionId === chosen);
  if (!existing) return;
  const presetChoice = await pickValue<string>(
    ctx,
    [
      { label: 'DeepSeek', value: 'deepseek', picked: existing.preset === 'deepseek' },
      {
        label: 'Cloud.ru Evolution',
        value: 'cloudRuEvolution',
        picked: existing.preset === 'cloudRuEvolution',
      },
      { label: 'Ollama', value: 'ollama', picked: existing.preset === 'ollama' },
      { label: 'LM Studio', value: 'lmStudio', picked: existing.preset === 'lmStudio' },
      { label: 'llama.cpp', value: 'llamaCpp', picked: existing.preset === 'llamaCpp' },
      {
        label: 'OpenAI-compatible endpoint',
        value: 'custom',
        picked: existing.preset === undefined,
      },
      { label: 'Cancel', value: CANCEL },
    ],
    { title: `Edit LLM connection: ${ctx.sanitizeUiText(existing.connectionId, 64)} preset` },
  );
  if (presetChoice === undefined || presetChoice === CANCEL) return;
  const preset: ProviderPreset | undefined =
    presetChoice === 'custom' ? undefined : (presetChoice as ProviderPreset);
  const initialBase = existing.preset === preset ? existing.baseUrl : preset ? '' : existing.baseUrl;
  const rawBaseUrl = await promptBaseUrl(
    ctx,
    preset,
    initialBase,
    guarded.status.hostLocation,
  );
  if (rawBaseUrl === undefined) return;
  const afterBase = checkPreTarget(ctx, preState);
  if (!afterBase.ok) return;
  const label = await promptConnectionLabel(ctx, preset, existing);
  if (label === undefined) return;
  const afterLabel = checkPreTarget(ctx, preState);
  if (!afterLabel.ok) return;
  const reasoning = await promptReasoningEffort(ctx, preset, existing.reasoningEffort);
  if (reasoning === undefined) return;
  const afterDialogs = checkPreTarget(ctx, preState);
  if (!afterDialogs.ok) return;
  const candidate: ConnectionProfile = {
    connectionId: existing.connectionId,
    label,
    protocol: existing.protocol,
    ...(preset !== undefined ? { preset } : {}),
    baseUrl: rawBaseUrl,
    model: existing.model,
    ...(existing.capabilities ? { capabilities: existing.capabilities } : {}),
    ...(existing.fimMode ? { fimMode: existing.fimMode } : {}),
    ...(reasoning !== 'default' ? { reasoningEffort: reasoning } : {}),
  };
  const resolved = describe(ctx, candidate);
  if (!resolved) {
    showConfigError(ctx);
    return;
  }
  const storedBaseUrl =
    preset !== undefined && rawBaseUrl.trim() === '' ? '' : resolved.serviceBase;
  const profile: ConnectionProfile = { ...candidate, baseUrl: storedBaseUrl };
  const finalResolved = describe(ctx, profile);
  if (!finalResolved) {
    showConfigError(ctx);
    return;
  }
  await runProfileWizard(ctx, {
    existing,
    profile,
    descriptor: finalResolved,
    preTargetState: preState,
  });
}

async function switchConnectionWizard(
  ctx: LlmUiContextBase,
  preState: PreTargetState,
  connectionId: string,
): Promise<void> {
  const guarded = checkPreTarget(ctx, preState);
  if (!guarded.ok) return;
  const result = await ctx.gateway.updateSettings({ activeConnection: connectionId });
  if (!result.ok) {
    showSettingsError(ctx, result.code);
    return;
  }
  const after = ctx.refresh();
  if (!after.trusted) ctx.showStaticMessage('warning', 'untrusted');
  else if (after.configError) showConfigError(ctx);
  else if (after.connectionId !== connectionId) {
    ctx.showStaticMessage('warning', 'settingsChanged');
  }
}

async function removeConnectionWizard(
  ctx: LlmUiContextBase,
  preState: PreTargetState,
): Promise<void> {
  const guarded = checkPreTarget(ctx, preState);
  if (!guarded.ok) return;
  const settings = ctx.gateway.readSettings();
  if (settings.connections.length === 0) return;
  const chosen = await pickValue(
    ctx,
    settings.connections.map((profile) => ({
      label: ctx.sanitizeUiText(profile.label, 64) || ctx.sanitizeUiText(profile.connectionId, 64),
      description: profile.connectionId,
      value: profile.connectionId,
    })),
    { title: 'Remove LLM connection' },
  );
  if (chosen === undefined) return;
  const confirmed = await ctx.host.showWarningMessage('Remove LLM connection?', {
    modal: true,
    detail:
      'The connection profile, its stored API key and its consent records will be removed.',
    actions: [
      { id: 'remove', label: 'Remove' },
      { id: 'cancel', label: 'Cancel' },
    ],
  });
  if (confirmed !== 'remove') return;
  const afterDialog = checkPreTarget(ctx, preState);
  if (!afterDialog.ok) return;
  const latest = ctx.gateway.readSettings();
  const nextConnections = latest.connections.filter(
    (profile) => profile.connectionId !== chosen,
  );
  const nextActive =
    latest.activeConnection === chosen
      ? (nextConnections[0]?.connectionId ?? '')
      : latest.activeConnection;
  const result = await ctx.gateway.updateSettings({
    connections: nextConnections,
    activeConnection: nextActive,
  });
  if (!result.ok) {
    showSettingsError(ctx, result.code);
    return;
  }
  ctx.refresh();
}

async function toggleEnabledWizard(
  ctx: LlmUiContextBase,
  preState: PreTargetState,
  enable: boolean,
): Promise<void> {
  const guarded = checkPreTarget(ctx, preState);
  if (!guarded.ok) return;
  const answer = await ctx.host.showInformationMessage(
    enable ? 'Enable LLM features?' : 'Disable LLM features?',
    {
      modal: true,
      actions: [
        { id: enable ? 'enable' : 'disable', label: enable ? 'Enable' : 'Disable' },
        { id: 'cancel', label: 'Cancel' },
      ],
    },
  );
  if (answer !== (enable ? 'enable' : 'disable')) return;
  const afterDialog = checkPreTarget(ctx, preState);
  if (!afterDialog.ok) return;
  const result = await ctx.gateway.updateSettings({ enabled: enable });
  if (!result.ok) {
    showSettingsError(ctx, result.code);
    return;
  }
  const after = ctx.refresh();
  if (after.enabled !== enable) ctx.showStaticMessage('warning', 'settingsChanged');
}

async function reviewEndpointConsent(ctx: LlmUiContextBase): Promise<void> {
  const guarded = preTargetGuard(ctx);
  if (!guarded.ok) return;
  if (!guarded.status.connectionId || !guarded.status.serviceBase) {
    showConfigError(ctx);
    return;
  }
  const result = await ctx.consentFlows.runEndpointConsentFlow([...ALL_FEATURES], {
    askInlineAuto: true,
  });
  if (!result.ok) {
    handleEndpointConsentFailure(ctx, result.reason);
    return;
  }
  const after = ctx.refresh();
  if (!after.trusted) ctx.showStaticMessage('warning', 'untrusted');
  else if (after.consent.endpoint !== true) {
    ctx.showStaticMessage('warning', 'settingsChanged');
  }
}

export async function configureLlmWizard(ctx: LlmWizardContext): Promise<void> {
  const initial = preTargetGuard(ctx);
  if (!initial.ok) return;
  const preState = capturePreTarget(initial.status);
  if (!(await ctx.consentFlows.runPolicyIntroFlow())) return;
  const afterIntro = checkPreTarget(ctx, preState);
  if (!afterIntro.ok) return;
  const settings = ctx.gateway.readSettings();
  if (settings.connections.length === 0) {
    await addConnectionWizard(ctx, preState);
    return;
  }
  const status = afterIntro.status;
  const items: QuickPickItem<string>[] = settings.connections.map((profile) => ({
    label: ctx.sanitizeUiText(profile.label, 64) || ctx.sanitizeUiText(profile.connectionId, 64),
    description:
      profile.connectionId === settings.activeConnection ? 'Active' : profile.connectionId,
    value: `profile:${profile.connectionId}`,
  }));
  items.push(
    { label: 'Add connection…', value: 'add' },
    { label: 'Edit connection…', value: 'edit' },
    { label: 'Remove connection…', value: 'remove' },
    { label: 'Configure endpoint consent…', value: 'consent' },
    { label: 'Manage API Key…', value: 'key' },
  );
  if (status.enabled) items.push({ label: 'Disable LLM', value: 'disable' });
  else items.push({ label: 'Enable LLM', value: 'enable' });
  items.push(
    { label: 'Open LLM Settings', value: 'settings' },
    { label: 'Cancel', value: 'cancel' },
  );
  const picked = await pickValue(ctx, items, {
    title: `Configure LLM — ${formatHostLocation(status.hostLocation)}`,
  });
  if (picked === undefined || picked === 'cancel') return;
  if (picked === 'add') {
    await addConnectionWizard(ctx, preState);
    return;
  }
  if (picked === 'edit') {
    await editConnectionWizard(ctx, preState);
    return;
  }
  if (picked === 'remove') {
    await removeConnectionWizard(ctx, preState);
    return;
  }
  if (picked === 'consent') {
    await reviewEndpointConsent(ctx);
    return;
  }
  if (picked === 'key') {
    await ctx.consentFlows.runManageApiKeyFlow();
    return;
  }
  if (picked === 'enable') {
    await toggleEnabledWizard(ctx, preState, true);
    return;
  }
  if (picked === 'disable') {
    await toggleEnabledWizard(ctx, preState, false);
    return;
  }
  if (picked === 'settings') {
    await ctx.host.openSettings(SETTINGS_FILTER);
    return;
  }
  if (picked.startsWith('profile:')) {
    const connectionId = picked.slice('profile:'.length);
    if (connectionId === settings.activeConnection) return;
    await switchConnectionWizard(ctx, preState, connectionId);
  }
}

export async function chooseLlmModelWizard(ctx: LlmChooseModelContext): Promise<void> {
  const initial = preTargetGuard(ctx);
  if (!initial.ok) return;
  const status = initial.status;
  if (!status.enabled) {
    ctx.showStaticMessage('warning', 'disabled');
    return;
  }
  if (!status.consent.endpoint) {
    ctx.showStaticMessage('warning', 'consentRequired');
    return;
  }
  if (!status.connectionId || !status.serviceBase) {
    showConfigError(ctx);
    return;
  }
  const target: Target = {
    hostKey: status.hostKey,
    connectionId: status.connectionId,
    provider: status.provider,
    serviceBase: status.serviceBase,
    expectedEpoch: status.epoch,
    consent: {
      endpoint: status.consent.endpoint,
      inlineAuto: status.consent.inlineAuto,
      localDiscovery: status.consent.localDiscovery,
    },
  };
  const checked = checkTarget(ctx, target);
  if (!checked.ok) return;
  const models = await ctx.gateway.sendModels();
  if (!models.ok) {
    if (models.code === 'untrusted') {
      ctx.showStaticMessage('warning', 'untrusted');
      return;
    }
    if (models.code === 'configError') {
      showConfigError(ctx);
      return;
    }
    if (models.code === 'epochChanged') {
      ctx.showStaticMessage('warning', 'settingsChanged');
      return;
    }
    if (models.code === 'cancelled') return;
    if (models.code === 'disabled') {
      ctx.showStaticMessage('warning', 'disabled');
      return;
    }
    ctx.notifier.reportError(models, { feature: 'docs', userInitiated: true });
    await promptManualModel(ctx, target, status.model);
    return;
  }
  const items: QuickPickItem<string>[] = models.models.map((model) => ({
    label: ctx.sanitizeUiText(model.id, 64) || '(model)',
    description: models.truncated ? 'List truncated' : undefined,
    value: model.id,
  }));
  items.push({ label: 'Enter model manually…', value: MANUAL_MODEL });
  const picked = await pickValue(ctx, items, { title: 'Choose LLM model' });
  if (picked === undefined) return;
  if (picked === MANUAL_MODEL) {
    await promptManualModel(ctx, target, status.model);
    return;
  }
  await writeModel(ctx, target, picked);
}
