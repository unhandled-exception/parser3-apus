import type { StaticAction, StaticMessageCode } from './types';

export interface StaticTemplate {
  readonly text: string;
  readonly actions: readonly StaticAction[];
  readonly silent?: boolean;
}

const TEMPLATES: Record<string, StaticTemplate> = {
  authRequired: {
    text: 'LLM authentication failed. Check or update the API key.',
    actions: ['manageKey'],
  },
  keyRequired: { text: 'An API key is required for the active LLM connection.', actions: ['manageKey'] },
  keyInvalid: { text: 'The API key is invalid.', actions: ['manageKey'] },
  keyStoreUnavailable: { text: 'The API key storage is unavailable.', actions: ['showLog'] },
  consentRequired: { text: 'LLM consent is required before sending requests.', actions: ['configure'] },
  invalidConsentSelection: { text: 'The LLM consent selection is invalid. Review the consent screen.', actions: ['configure'] },
  keyIdInvalid: { text: 'The selected API key identifier is invalid.', actions: ['manageKey'] },
  modelNotFound: { text: 'The configured LLM model was not found by the provider.', actions: ['configure'] },
  endpointError: { text: 'The LLM endpoint request failed.', actions: ['showLog'] },
  categoryNotAllowed: { text: 'The selected LLM consent does not allow this data category.', actions: ['configure'] },
  operationNotAllowed: { text: 'The selected LLM consent does not allow this operation.', actions: ['configure'] },
  untrusted: { text: 'LLM features are disabled in Restricted Mode until the workspace is trusted.', actions: [] },
  disabled: { text: 'LLM features are disabled. Configure and enable LLM first.', actions: ['configure'] },
  configError: { text: 'The LLM configuration is invalid. Fix the LLM settings and try again.', actions: ['configure'] },
  modelRequired: { text: 'Choose an LLM model before using this feature.', actions: ['configure'] },
  modelEmpty: { text: 'The LLM model is not configured.', actions: ['configure'] },
  rateLimited: { text: 'The LLM provider is rate limited. Try again later.', actions: ['showLog'] },
  paymentRequired: { text: 'The LLM provider reported a payment requirement.', actions: ['configure', 'showLog'] },
  secretDetected: {
    text: 'The request was stopped: a secret was detected. Nothing was sent or written to the log.',
    actions: [],
  },
  sourceNotAllowed: { text: 'The current source is not allowed for LLM requests.', actions: ['configure'] },
  filterFailed: { text: 'The LLM source filter failed. Check the workspace files and exclude settings.', actions: ['openSettings'] },
  limitExceeded: { text: 'The LLM request exceeds the configured limits.', actions: [] },
  requiredItemMissing: { text: 'Required LLM context is missing for this request.', actions: [] },
  notEligible: { text: 'This request is not eligible for the current LLM context.', actions: [] },
  storeUnavailable: { text: 'LLM consent storage is unavailable. Retry the action.', actions: ['showLog'] },
  consentStoreUnavailable: { text: 'LLM consent storage is unavailable. Retry the action.', actions: ['showLog'] },
  operationInvalid: { text: 'The LLM operation is no longer valid. Repeat the action.', actions: [] },
  consentStale: { text: '', actions: [], silent: true },
  cancelled: { text: '', actions: [], silent: true },
  aborted: { text: '', actions: [], silent: true },
  epochChanged: { text: '', actions: [], silent: true },
  tooFrequent: { text: 'Too many LLM requests. Slow down or snooze inline completions.', actions: [] },
  lspTimeout: { text: 'The language server did not respond in time.', actions: ['showLog'] },
  contractError: { text: 'The LLM language contract mismatch was detected.', actions: ['showLog'] },
  llmUnavailable: { text: 'LLM features are unavailable right now.', actions: ['configure'] },
  documentChanged: { text: 'The document changed before the LLM result could be applied.', actions: [] },
  settingsChanged: { text: 'LLM settings changed during the operation.', actions: ['configure'] },
  previewApplyFailed: { text: 'The LLM edit preview could not be applied.', actions: [] },
  validationFailed: { text: 'The LLM output did not pass validation.', actions: [] },
  applyRejected: { text: 'The LLM edit was rejected.', actions: [] },
  'output.invalid': { text: 'The LLM output format is invalid.', actions: [] },
  missingRequired: { text: 'Required LLM configuration is missing.', actions: ['configure'] },
  noDiagnostic: { text: 'No matching diagnostic was found for this action.', actions: [] },
  noTarget: { text: 'No supported target was found at the cursor.', actions: [] },
  unsupportedSymbol: { text: 'The symbol is not supported by this LLM action.', actions: [] },
  documentNotOpen: { text: 'Open the document before using LLM features.', actions: [] },
  staleVersion: { text: 'The document version is stale. Reopen or refresh and try again.', actions: [] },
  invalidPosition: { text: 'The cursor position is invalid for this LLM action.', actions: [] },
  indexNotReady: { text: 'The project index is not ready yet.', actions: [] },
  optionModelUnavailable: { text: 'The option model is unavailable for this LLM action.', actions: [] },
};

export function staticTemplate(code: StaticMessageCode | string, kind: 'info' | 'warning' | 'error'): StaticTemplate {
  const known = Object.prototype.hasOwnProperty.call(TEMPLATES, code) ? TEMPLATES[code] : undefined;
  if (known) return known;
  if (kind === 'error') {
    return { text: 'The LLM operation failed.', actions: ['showLog'] };
  }
  if (kind === 'warning') {
    return { text: 'The LLM operation finished with a warning.', actions: [] };
  }
  return { text: 'The LLM operation finished.', actions: [] };
}

export const KNOWN_STATIC_MESSAGE_CODES: readonly string[] = Object.freeze(Object.keys(TEMPLATES));
