import type { LlmFeature, Status } from '@parser3-apus/llm-contract';
import { isConnectionProfile } from '@parser3-apus/llm-contract';
import type { LlmGateway } from '../gateway';
import { createConsentFlows } from './consentFlows';
import { menuEntries, contextValues } from './menu';
import { createLlmUiNotifier } from './notifier';
import { sanitizeUiText, consentValue } from './sanitize';
import { createInlineSnoozeService } from './snooze';
import { deriveStatusModel } from './status';
import { staticTemplate } from './messageTemplates';
import {
  LLM_COMMANDS,
  type CreateLlmUiControllerOptions,
  type DisposableLike,
  type LanguageStatusItemHandle,
  type BoundLlmGateway,
  type LlmChooseModelContext,
  type LlmUiRuntime,
  type LlmWizardContext,
  type StaticAction,
  type StaticMessageCode,
  type StaticMessageKind,
  type StatusModel,
} from './types';

const ACTION_LABELS: Record<StaticAction, string> = {
  configure: 'Configure LLM',
  manageKey: 'Manage API Key',
  showLog: 'Show LLM Log',
  openSettings: 'Open LLM Settings',
};

const ACTION_COMMANDS: Record<StaticAction, string> = {
  configure: LLM_COMMANDS.configure,
  manageKey: LLM_COMMANDS.manageKey,
  showLog: LLM_COMMANDS.showLog,
  openSettings: LLM_COMMANDS.configure,
};

const STATUS_ITEM_ID = 'parser3-apus.llm';
const STATUS_ITEM_COMMAND = { title: 'Show LLM Actions', command: LLM_COMMANDS.showMenu };

export function createLlmUiController(
  options: CreateLlmUiControllerOptions,
): LlmUiRuntime {
  const { gateway, host, hooks } = options;
  const disposables: DisposableLike[] = [];
  let disposed = false;
  let refreshing = false;
  let refreshAgain = false;
  let statusItem: LanguageStatusItemHandle | undefined;
  let currentStatus: Status;
  let currentModel: StatusModel;

  const snooze = createInlineSnoozeService();
  const notifier = createLlmUiNotifier({ gateway, host });

  const showStaticMessage = (
    kind: StaticMessageKind,
    code: StaticMessageCode,
    actions?: readonly StaticAction[],
  ): void => {
    if (disposed) return;
    const template = staticTemplate(code, kind);
    if (template.silent) return;
    const chosenActions = actions ?? template.actions;
    const buttons = chosenActions.map((action) => ({ id: action, label: ACTION_LABELS[action] }));
    const message = sanitizeUiText(template.text, 240);
    const optionsForHost = { actions: buttons };
    const show =
      kind === 'error'
        ? host.showErrorMessage(message, optionsForHost)
        : kind === 'warning'
          ? host.showWarningMessage(message, optionsForHost)
          : host.showInformationMessage(message, optionsForHost);
    void show.then((selected) => {
      if (!selected) return;
      if (
        selected === 'configure' ||
        selected === 'manageKey' ||
        selected === 'showLog' ||
        selected === 'openSettings'
      ) {
        if (selected === 'openSettings') {
          void host.openSettings('@ext:unhandled-exception.parser3-apus-code');
        } else {
          void host.executeCommand(ACTION_COMMANDS[selected]);
        }
      }
    });
  };

  let lastAppliedRevision = -1;
  let pendingRefresh = false;
  const applyStatus = (status: Status, model: StatusModel): void => {
    if (status.revision < lastAppliedRevision) return;
    lastAppliedRevision = status.revision;
    if (!model.autoActive && snooze.isSnoozed()) snooze.reset('state');
    currentStatus = status;
    currentModel = model;
    if (model.visible) {
      if (!statusItem) {
        statusItem = host.createLanguageStatusItem(STATUS_ITEM_ID, { language: 'parser3' });
        statusItem.name = 'Parser3 LLM';
        statusItem.command = STATUS_ITEM_COMMAND;
      }
      statusItem.text = model.text;
      statusItem.detail = model.detail;
      statusItem.severity = stateSeverity(model.state);
      statusItem.accessibilityInformation = { label: model.accessibilityLabel };
    } else if (statusItem) {
      statusItem.dispose();
      statusItem = undefined;
    }
    const contexts = contextValues(status, model, snooze.isSnoozed());
    for (const [key, value] of Object.entries(contexts)) {
      void host.setContext(key, value);
    }
  };

  const refreshInternal = (): Status => {
    if (disposed) return currentStatus;
    if (refreshing) {
      pendingRefresh = true;
      return currentStatus;
    }
    refreshing = true;
    const first = gateway.recheckState();
    applyStatus(first, deriveStatusModel(first, snooze.isSnoozed()));
    if (pendingRefresh && !disposed) {
      pendingRefresh = false;
      const second = gateway.recheckState();
      applyStatus(second, deriveStatusModel(second, snooze.isSnoozed()));
    }
    pendingRefresh = false;
    refreshing = false;
    return currentStatus;
  };

  const stateSeverity = (state: StatusModel['state']): number => {
    if (state === 'error') return 2;
    if (state === 'warning') return 1;
    return 0;
  };

  const requireTrusted = (): boolean => {
    const status = refreshInternal();
    if (status.trusted) return true;
    showStaticMessage('warning', 'untrusted');
    return false;
  };

  const updateSettingsChecked = async (
    patch: Parameters<LlmGateway['updateSettings']>[0],
  ): Promise<boolean> => {
    const result = await gateway.updateSettings(patch);
    if (!result.ok) {
      showStaticMessage('error', result.code === 'untrusted' ? 'untrusted' : 'configError');
      refreshInternal();
      return false;
    }
    refreshInternal();
    return true;
  };

  const consentFlows = createConsentFlows(gateway, host, {
    showStaticMessage: (kind, code) => showStaticMessage(kind, code),
    refresh: refreshInternal,
  });

  const boundGateway: BoundLlmGateway = {
    recheckState: () => gateway.recheckState(),
    getStatus: () => gateway.getStatus(),
    readSettings: () => gateway.readSettings(),
    describeEndpoint: (profileOrProvider, baseUrl, preset) =>
      gateway.describeEndpoint(profileOrProvider, baseUrl, preset),
    validateModel: (model) => gateway.validateModel(model),
    getConsentDescriptor: (profile) => gateway.getConsentDescriptor(profile),
    updateSettings: (patch) => gateway.updateSettings(patch),
    sendModels: (options) => gateway.sendModels(options),
    testConnection: (options) => gateway.testConnection(options),
    probeLocal: (options) => gateway.probeLocal(options),
  };

  const ctx: LlmWizardContext = {
    host,
    gateway: boundGateway,
    consentFlows,
    notifier,
    snooze,
    showStaticMessage,
    sanitizeUiText,
    consentValue,
    refresh: refreshInternal,
  };

  const configureBaseline = async (): Promise<void> => {
    const status = refreshInternal();
    if (!status.trusted) {
      showStaticMessage('warning', 'untrusted');
      return;
    }
    const items = [
      { label: 'Configure endpoint consent…', value: 'consent' },
      { label: 'Set model…', value: 'model' },
    ];
    if (status.enabled) {
      items.push({ label: 'Disable LLM', value: 'disable' });
    } else if (status.trusted && !status.configError) {
      items.push({ label: 'Enable LLM', value: 'enable' });
    }
    items.push(
      { label: 'Manage connections…', value: 'connections' },
      { label: 'Manage API Key…', value: 'key' },
      { label: 'Open LLM Settings', value: 'settings' },
      { label: 'Cancel', value: 'cancel' },
    );
    const picked = await host.showQuickPick(items, { title: 'Configure LLM' });
    if (typeof picked !== 'string' || picked === 'cancel') return;
    if (picked === 'consent') {
      const result = await consentFlows.runEndpointConsentFlow(['docs'], { askInlineAuto: true });
      if (!result.ok && result.reason === 'untrusted') showStaticMessage('warning', 'untrusted');
      return;
    }
    if (picked === 'model') {
      const current = gateway.readSettings().model ?? '';
      const value = await host.showInputBox({
        title: 'LLM model',
        prompt: 'Enter the model identifier',
        value: current,
        validateInput: (input) => {
          const check = gateway.validateModel(input);
          return check.ok ? undefined : 'Enter a valid model identifier.';
        },
      });
      if (value === undefined) return;
      await updateSettingsChecked({ model: value });
      return;
    }
    if (picked === 'enable') {
      const confirm = await host.showInformationMessage('Enable LLM features?', {
        modal: true,
        actions: [
          { id: 'enable', label: 'Enable' },
          { id: 'cancel', label: 'Cancel' },
        ],
      });
      if (confirm === 'enable') await updateSettingsChecked({ enabled: true });
      return;
    }
    if (picked === 'disable') {
      const confirm = await host.showWarningMessage('Disable LLM features?', {
        modal: true,
        actions: [
          { id: 'disable', label: 'Disable' },
          { id: 'cancel', label: 'Cancel' },
        ],
      });
      if (confirm === 'disable') await updateSettingsChecked({ enabled: false });
      return;
    }
    if (picked === 'connections') {
      await manageConnectionsBaseline();
      return;
    }
    if (picked === 'key') {
      await consentFlows.runManageApiKeyFlow();
      return;
    }
    if (picked === 'settings') {
      await host.openSettings('@ext:unhandled-exception.parser3-apus-code');
    }
  };

  const manageConnectionsBaseline = async (): Promise<void> => {
    const status = refreshInternal();
    if (!status.trusted) {
      showStaticMessage('warning', 'untrusted');
      return;
    }
    const settings = gateway.readSettings();
    const items = settings.connections.map((profile) => ({
      label: sanitizeUiText(profile.label, 64) || sanitizeUiText(profile.connectionId, 64),
      description: `${profile.connectionId}${profile.connectionId === settings.activeConnection ? ' · Active' : ''}`,
      value: `profile:${profile.connectionId}`,
    }));
    items.push(
      { label: 'Add connection…', description: '', value: 'add' },
      { label: 'Edit connection…', description: '', value: 'edit' },
      { label: 'Remove connection…', description: '', value: 'remove' },
      { label: 'Cancel', description: '', value: 'cancel' },
    );
    const picked = await host.showQuickPick(items, { title: 'LLM Connections' });
    if (typeof picked !== 'string' || picked === 'cancel') return;
    if (picked === 'add') {
      const presetPick = await host.showQuickPick(
        [
          { label: 'DeepSeek', value: 'deepseek' as const },
          { label: 'cloud.ru Evolution', value: 'cloudRuEvolution' as const },
          { label: 'Ollama (127.0.0.1:11434)', value: 'ollama' as const },
          { label: 'LM Studio (127.0.0.1:1234)', value: 'lmStudio' as const },
          { label: 'llama.cpp (127.0.0.1:9931)', value: 'llamaCpp' as const },
          { label: 'OpenAI-compatible endpoint', value: 'none' as const },
        ],
        { title: 'Add LLM connection: preset' },
      );
      if (typeof presetPick !== 'string') return;
      const labelValue = await host.showInputBox({
        title: 'Add LLM connection: label',
        prompt: 'Connection label',
        value: presetPick === 'none' ? 'Custom' : presetPick,
        validateInput: (value) => (value.trim().length > 0 && value.length <= 64 ? undefined : 'Enter a label.'),
      });
      if (labelValue === undefined) return;
      const baseUrlValue = await host.showInputBox({
        title: 'Add LLM connection: base URL',
        prompt:
          presetPick === 'none'
            ? 'HTTPS URL (or literal loopback HTTP)'
            : 'Leave empty for the preset default, or enter an origin override',
        value: '',
      });
      if (baseUrlValue === undefined) return;
      const modelValue = await host.showInputBox({
        title: 'Add LLM connection: model',
        prompt: 'Model identifier (can be set later)',
        value: '',
      });
      if (modelValue === undefined) return;
      const connectionId = `conn-${Date.now().toString(36)}-${settings.connections.length + 1}`;
      const profile = {
        connectionId,
        label: labelValue,
        protocol: 'openaiChatCompletions' as const,
        ...(presetPick !== 'none' ? { preset: presetPick } : {}),
        baseUrl: baseUrlValue,
        model: modelValue,
      };
      const ok = await updateSettingsChecked({
        connections: [...settings.connections, profile],
        activeConnection: connectionId,
      });
      if (!ok) showStaticMessage('error', 'configError');
      return;
    }
    if (picked === 'edit') {
      const choosable = settings.connections.map((profile) => ({
        label: sanitizeUiText(profile.label, 64) || profile.connectionId,
        description: profile.connectionId,
        value: profile.connectionId,
      }));
      const chosen = await host.showQuickPick(choosable, { title: 'Edit LLM connection' });
      if (typeof chosen !== 'string') return;
      const existing = settings.connections.find((profile) => profile.connectionId === chosen);
      if (!existing) return;
      const presetPick = await host.showQuickPick(
        [
          { label: 'DeepSeek', value: 'deepseek' as const },
          { label: 'cloud.ru Evolution', value: 'cloudRuEvolution' as const },
          { label: 'Ollama (127.0.0.1:11434)', value: 'ollama' as const },
          { label: 'LM Studio (127.0.0.1:1234)', value: 'lmStudio' as const },
          { label: 'llama.cpp (127.0.0.1:9931)', value: 'llamaCpp' as const },
          { label: 'OpenAI-compatible endpoint', value: 'none' as const },
        ],
        { title: `Edit LLM connection ${existing.connectionId}: preset` },
      );
      if (typeof presetPick !== 'string') return;
      const labelValue = await host.showInputBox({
        title: 'Edit LLM connection: label',
        value: existing.label,
        validateInput: (value) => (value.trim().length > 0 && value.length <= 64 ? undefined : 'Enter a label.'),
      });
      if (labelValue === undefined) return;
      const baseUrlValue = await host.showInputBox({
        title: 'Edit LLM connection: base URL',
        value: existing.baseUrl,
      });
      if (baseUrlValue === undefined) return;
      const modelValue = await host.showInputBox({
        title: 'Edit LLM connection: model',
        value: existing.model,
      });
      if (modelValue === undefined) return;
      const updated = {
        ...existing,
        label: labelValue,
        baseUrl: baseUrlValue,
        model: modelValue,
        ...(presetPick !== 'none' ? { preset: presetPick } : {}),
      };
      if (presetPick === 'none') delete (updated as { preset?: string }).preset;
      const nextConnections = settings.connections.map((profile) =>
        profile.connectionId === chosen ? updated : profile,
      );
      await updateSettingsChecked({ connections: nextConnections });
      return;
    }
    if (picked === 'remove') {
      const removable = settings.connections.map((profile) => ({
        label: sanitizeUiText(profile.label, 64) || profile.connectionId,
        value: profile.connectionId,
      }));
      const chosen = await host.showQuickPick(removable, { title: 'Remove LLM connection' });
      if (typeof chosen !== 'string') return;
      const confirmed = await host.showWarningMessage('Remove LLM connection?', {
        modal: true,
        detail: 'The connection profile, its stored API key and its consent records will be removed.',
        actions: [
          { id: 'remove', label: 'Remove' },
          { id: 'cancel', label: 'Cancel' },
        ],
      });
      if (confirmed !== 'remove') return;
      const nextConnections = settings.connections.filter((profile) => profile.connectionId !== chosen);
      const nextActive =
        settings.activeConnection === chosen ? (nextConnections[0]?.connectionId ?? '') : settings.activeConnection;
      await updateSettingsChecked({ connections: nextConnections, activeConnection: nextActive });
      return;
    }
    if (picked.startsWith('profile:')) {
      const connectionId = picked.slice('profile:'.length);
      if (connectionId === settings.activeConnection) return;
      await updateSettingsChecked({ activeConnection: connectionId });
    }
  };

  const configure = async (): Promise<void> => {
    refreshInternal();
    if (hooks?.configureLlm) {
      await hooks.configureLlm(ctx);
      refreshInternal();
      return;
    }
    await configureBaseline();
  };

  const chooseModelBaseline = async (): Promise<void> => {
    const status = refreshInternal();
    if (!status.trusted) {
      showStaticMessage('warning', 'untrusted');
      return;
    }
    if (status.configError) {
      showStaticMessage('error', 'configError');
      return;
    }
    if (!status.consent.endpoint) {
      showStaticMessage('warning', 'consentRequired');
      return;
    }
    const current = gateway.readSettings().model ?? '';
    const value = await host.showInputBox({
      title: 'Choose LLM model',
      prompt: 'Enter the model identifier',
      value: current,
      validateInput: (input) => {
        const check = gateway.validateModel(input);
        return check.ok ? undefined : 'Enter a valid model identifier.';
      },
    });
    if (value === undefined) return;
    await updateSettingsChecked({ model: value });
  };

  const chooseModel = async (): Promise<void> => {
    refreshInternal();
    if (hooks?.chooseModel) {
      const chooseCtx: LlmChooseModelContext = ctx;
      await hooks.chooseModel(chooseCtx);
      refreshInternal();
      return;
    }
    await chooseModelBaseline();
  };

  const inlineMode = async (): Promise<void> => {
    const status = refreshInternal();
    if (!status.trusted) {
      showStaticMessage('warning', 'untrusted');
      return;
    }
    const reason = deriveStatusModel(status, snooze.isSnoozed()).shortReason;
    const modeDetail = `requested: ${status.inlineMode}; effective: ${status.effectiveInlineMode}; reason: ${reason}`;
    const items = [
      {
        label: 'Off',
        description: 'Disable inline completions',
        detail: modeDetail,
        value: 'off' as const,
      },
      {
        label: 'Manual',
        description: 'Trigger inline completions explicitly',
        detail: modeDetail,
        value: 'manual' as const,
      },
      {
        label: 'Automatic',
        description: 'Suggest completions automatically after a pause',
        detail: modeDetail,
        value: 'auto' as const,
      },
    ];
    const picked = await host.showQuickPick(items, { title: 'Inline Completion Mode' });
    if (typeof picked !== 'string') return;
    if (picked === 'off' || picked === 'manual') {
      await updateSettingsChecked({ inlineMode: picked });
      return;
    }
    const summary = gateway.getConsentSummary();
    if (!summary.ok) {
      showStaticMessage('error', 'storeUnavailable');
      return;
    }
    const endpoint = summary.summary.endpoint;
    if (!endpoint) {
      const flow = await consentFlows.runEndpointConsentFlow(['docs', 'inline_auto'], {
        askInlineAuto: true,
      });
      if (!flow.ok || flow.inlineAuto !== 'granted') {
        refreshInternal();
        return;
      }
    } else if (!endpoint.allowedFeatures.includes('inline_auto')) {
      const flow = await consentFlows.runEndpointConsentFlow(
        [...endpoint.allowedFeatures, 'inline_auto'],
        { askInlineAuto: true },
      );
      if (!flow.ok || flow.inlineAuto !== 'granted') {
        refreshInternal();
        return;
      }
    } else if (!status.consent.inlineAuto) {
      const flow = await consentFlows.runInlineAutoConsentFlow();
      if (!flow.ok) {
        refreshInternal();
        return;
      }
    }
    const after = refreshInternal();
    if (!after.consent.endpoint || !after.consent.inlineAuto) {
      showStaticMessage('warning', 'consentRequired');
      return;
    }
    await updateSettingsChecked({ inlineMode: 'auto' });
  };

  const revoke = async (
    kind: 'endpoint' | 'auto' | 'localDiscovery',
  ): Promise<void> => {
    refreshInternal();
    const labels =
      kind === 'endpoint'
        ? {
            title: 'Revoke LLM Consent?',
            detail:
              'Endpoint and automatic inline consents for this workspace will be removed. Local discovery consent and keys are kept.',
            confirm: 'Revoke',
          }
        : kind === 'auto'
          ? {
              title: 'Revoke Auto Consent?',
              detail:
                'Automatic inline completion consent will be removed. inline.mode is not changed; effective mode becomes manual or off.',
              confirm: 'Revoke',
            }
          : {
              title: 'Revoke Local Discovery Consent?',
              detail: 'Local model discovery consent will be removed. Other consents and keys are kept.',
              confirm: 'Revoke',
            };
    const answer = await host.showWarningMessage(labels.title, {
      modal: true,
      detail: labels.detail,
      actions: [
        { id: 'revoke', label: labels.confirm },
        { id: 'cancel', label: 'Cancel' },
      ],
    });
    if (answer !== 'revoke') return;
    const result =
      kind === 'endpoint'
        ? await gateway.revokeLLMConsent()
        : kind === 'auto'
          ? await gateway.revokeAutoConsent()
          : await gateway.revokeLocalDiscoveryConsent();
    if (!result.ok) {
      showStaticMessage('error', 'storeUnavailable');
      refreshInternal();
      return;
    }
    if (!result.changed) {
      void host.showInformationMessage('Nothing to revoke.');
    }
    refreshInternal();
  };

  const showMenu = async (): Promise<void> => {
    const status = refreshInternal();
    const model = deriveStatusModel(status, snooze.isSnoozed());
    const entries = menuEntries(status, snooze.isSnoozed());
    const idToCommand: Record<string, string> = {
      configure: LLM_COMMANDS.configure,
      switchConnection: LLM_COMMANDS.switchConnection,
      chooseModel: LLM_COMMANDS.chooseModel,
      inlineMode: LLM_COMMANDS.inlineMode,
      snoozeInline: LLM_COMMANDS.snoozeInline,
      cancelSnooze: LLM_COMMANDS.cancelSnooze,
      showLog: LLM_COMMANDS.showLog,
      showLastPrompt: LLM_COMMANDS.showLastPrompt,
      revokeConsent: LLM_COMMANDS.revokeConsent,
      revokeAutoConsent: LLM_COMMANDS.revokeAutoConsent,
      revokeLocalDiscoveryConsent: LLM_COMMANDS.revokeLocalDiscoveryConsent,
      manageKey: LLM_COMMANDS.manageKey,
    };
    const picked = await host.showQuickPick(
      entries.map((entry) => ({
        label: entry.label,
        ...(entry.id === 'inlineMode'
          ? { detail: `requested: ${status.inlineMode}; effective: ${status.effectiveInlineMode}; reason: ${model.shortReason}` }
          : {}),
        value: entry.id,
      })),
      {
        title: `Parser3 LLM — ${model.text}${model.detail ? ` (${model.detail})` : ''}`,
      },
    );
    if (typeof picked !== 'string') return;
    const command = idToCommand[picked];
    if (command) await host.executeCommand(command);
  };

  const switchConnection = async (): Promise<void> => {
    const status = refreshInternal();
    if (!status.trusted) {
      showStaticMessage('warning', 'untrusted');
      return;
    }
    if (!status.enabled) {
      showStaticMessage('warning', 'disabled');
      return;
    }
    const settings = gateway.readSettings();
    if (settings.connections.length === 0) {
      showStaticMessage('warning', 'configError');
      return;
    }
    const picked = await host.showQuickPick(
      settings.connections.map((profile) => ({
        label: sanitizeUiText(profile.label, 64) || sanitizeUiText(profile.connectionId, 64),
        description: profile.connectionId === settings.activeConnection ? 'Active' : profile.connectionId,
        value: profile.connectionId,
      })),
      { title: 'Switch LLM Connection' },
    );
    if (typeof picked !== 'string' || picked === settings.activeConnection) return;
    await updateSettingsChecked({ activeConnection: picked });
  };

  const register = (id: string, handler: (...args: unknown[]) => unknown): void => {
    disposables.push(host.registerCommand(id, handler));
  };

  register(LLM_COMMANDS.configure, async () => configure());
  register(LLM_COMMANDS.chooseModel, async () => chooseModel());
  register(LLM_COMMANDS.inlineMode, async () => inlineMode());
  register(LLM_COMMANDS.snoozeInline, async () => {
    const status = refreshInternal();
    const model = deriveStatusModel(status, snooze.isSnoozed());
    if (!model.autoActive) return;
    snooze.snooze();
    refreshInternal();
  });
  register(LLM_COMMANDS.cancelSnooze, async () => {
    snooze.cancel();
    refreshInternal();
  });
  register(LLM_COMMANDS.showLog, async () => {
    refreshInternal();
    gateway.showLlmLog();
  });
  register(LLM_COMMANDS.showLastPrompt, async () => {
    refreshInternal();
    gateway.showLastPrompt();
  });
  register(LLM_COMMANDS.revokeConsent, async () => revoke('endpoint'));
  register(LLM_COMMANDS.revokeAutoConsent, async () => revoke('auto'));
  register(LLM_COMMANDS.revokeLocalDiscoveryConsent, async () => revoke('localDiscovery'));
  register(LLM_COMMANDS.manageKey, async () => {
    refreshInternal();
    await consentFlows.runManageApiKeyFlow();
  });
  register(LLM_COMMANDS.showMenu, async () => showMenu());
  register(LLM_COMMANDS.switchConnection, async () => switchConnection());

  const offState = gateway.onStateChange(() => {
    if (disposed) return;
    notifier.reset();
    refreshInternal();
  });
  disposables.push({ dispose: () => offState() });
  disposables.push(
    host.onDidChangeWindowState((focused) => {
      if (focused && !disposed) refreshInternal();
    }),
  );
  disposables.push(
    host.onDidGrantWorkspaceTrust(() => {
      if (!disposed) refreshInternal();
    }),
  );
  disposables.push(
    snooze.onDidChange(() => {
      if (!disposed) refreshInternal();
    }),
  );

  currentStatus = gateway.recheckState();
  currentModel = deriveStatusModel(currentStatus, false);
  void host.setContext('parser3-apus.llm.hasPreview', false);
  refreshInternal();

  const runtime: LlmUiRuntime = {
    ...ctx,
    consentFlows,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      consentFlows.dispose();
      for (const disposable of disposables.splice(0)) {
        try {
          disposable.dispose();
        } catch {
          // Игнорируем ошибку dispose слушателя.
        }
      }
      if (statusItem) {
        statusItem.dispose();
        statusItem = undefined;
      }
      snooze.reset('deactivate');
      notifier.reset();
    },
  };
  return runtime;
}

export type { LlmFeature };
