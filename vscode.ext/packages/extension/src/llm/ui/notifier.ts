import type { GatewayErrorCode, LlmFeature } from '@parser3-apus/llm-contract';
import type { LlmGateway } from '../gateway';
import { sanitizeUiText } from './sanitize';
import { staticTemplate } from './messageTemplates';
import type { LlmUiHost, LlmUiNotifier, NotifierInput, StaticAction } from './types';

const GATEWAY_CODES = new Set<string>([
  'untrusted', 'disabled', 'configError', 'modelRequired', 'consentRequired', 'consentStale',
  'invalidConsentSelection', 'operationNotAllowed', 'categoryNotAllowed', 'requiredItemMissing',
  'keyRequired', 'keyInvalid', 'keyStoreUnavailable', 'consentStoreUnavailable', 'keyIdInvalid',
  'secretDetected', 'sourceNotAllowed', 'filterFailed', 'limitExceeded', 'notEligible',
  'cancelled', 'epochChanged', 'operationInvalid', 'authRequired', 'paymentRequired', 'rateLimited',
  'modelNotFound', 'endpointError',
]);

const SILENT_CODES = new Set<string>(['cancelled', 'aborted', 'epochChanged', 'consentStale']);
const ACTION_LABELS: Record<StaticAction, string> = {
  configure: 'Configure LLM',
  manageKey: 'Manage API Key',
  showLog: 'Show LLM Log',
  openSettings: 'Open LLM Settings',
};
const ACTION_COMMANDS: Partial<Record<StaticAction, string>> = {
  configure: 'parser3-apus.llm.configure',
  manageKey: 'parser3-apus.llm.manageKey',
  showLog: 'parser3-apus.llm.showLog',
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function sanitizeNotifierInput(raw: unknown): NotifierInput | undefined {
  if (!isPlainRecord(raw)) return undefined;
  if (typeof raw.code !== 'string' || !GATEWAY_CODES.has(raw.code)) return undefined;
  const dto: {
    code: GatewayErrorCode;
    kind?: NotifierInput['kind'];
    subkind?: NotifierInput['subkind'];
    status?: number;
    retryAfterSeconds?: number;
  } = { code: raw.code as GatewayErrorCode };
  if (typeof raw.kind === 'string') dto.kind = raw.kind as NotifierInput['kind'];
  if (typeof raw.subkind === 'string') dto.subkind = raw.subkind as NotifierInput['subkind'];
  if (typeof raw.status === 'number' && Number.isInteger(raw.status) && raw.status >= 100 && raw.status <= 599) {
    dto.status = raw.status;
  }
  if (typeof raw.retryAfterSeconds === 'number' && Number.isInteger(raw.retryAfterSeconds) && raw.retryAfterSeconds >= 0 && raw.retryAfterSeconds <= 3600) {
    dto.retryAfterSeconds = raw.retryAfterSeconds;
  }
  return dto;
}

export function createLlmUiNotifier(options: { readonly gateway: LlmGateway; readonly host: LlmUiHost }): LlmUiNotifier {
  const { gateway, host } = options;
  const seen = new Set<string>();
  const statusKey = (): string => {
    let status;
    try {
      status = gateway.getStatus();
    } catch {
      return 'unknown';
    }
    return `${status.hostKey}\0${status.provider}\0${status.serviceBase ?? ''}`;
  };
  const reportError = (raw: unknown, opts: { feature: LlmFeature; userInitiated: boolean }): void => {
    const dto = sanitizeNotifierInput(raw);
    if (!dto) {
      const key = `${statusKey()}\0${opts.feature}\0generic\0${opts.userInitiated ? 'user' : 'auto'}`;
      if (seen.has(key)) return;
      seen.add(key);
      const message = sanitizeUiText('The LLM operation failed.', 240);
      void host.showErrorMessage(message, {
        actions: [{ id: 'showLog', label: ACTION_LABELS.showLog }],
      });
      return;
    }
    if (SILENT_CODES.has(dto.code)) return;
    if (dto.kind === 'aborted') return;
    const featureGroup = dto.kind ?? opts.feature;
    const errorClass = `${dto.code}:${dto.subkind ?? ''}:${dto.status ?? ''}`;
    const key = `${statusKey()}\0${opts.feature}\0${featureGroup}\0${errorClass}\0${opts.userInitiated ? 'user' : 'auto'}`;
    if (seen.has(key)) return;
    seen.add(key);
    const template = staticTemplate(dto.code, dto.code === 'authRequired' ? 'warning' : 'error');
    if (template.silent) return;
    const message = sanitizeUiText(template.text, 240);
    const actions = template.actions.map((action) => ({ id: action, label: ACTION_LABELS[action] }));
    const optionsForHost = { actions, detail: undefined };
    const report = (): void => {
      if (dto.code === 'authRequired' || dto.code === 'rateLimited' || dto.code === 'paymentRequired') {
        void host.showWarningMessage(message, optionsForHost).then((selected) => {
          if (!selected) return;
          if (selected === 'openSettings') void host.openSettings('@ext:unhandled-exception.parser3-apus-code');
          else if (selected in ACTION_COMMANDS) void host.executeCommand(ACTION_COMMANDS[selected as StaticAction]!);
        });
      } else {
        void host.showErrorMessage(message, optionsForHost).then((selected) => {
          if (!selected) return;
          if (selected === 'openSettings') void host.openSettings('@ext:unhandled-exception.parser3-apus-code');
          else if (selected in ACTION_COMMANDS) void host.executeCommand(ACTION_COMMANDS[selected as StaticAction]!);
        });
      }
    };
    report();
  };
  return {
    reportError,
    reportSuccess: (feature: LlmFeature): void => {
      const prefix = `${statusKey()}\0`;
      for (const key of [...seen]) {
        if (key.startsWith(prefix) && key.includes(`\0${feature}\0`)) seen.delete(key);
      }
    },
    reset: (): void => {
      seen.clear();
    },
  };
}
