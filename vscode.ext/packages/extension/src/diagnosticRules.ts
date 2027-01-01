export const DIAGNOSTIC_RULE_IDS = [
  'undefined-local',
  'commented-assignment',
  'commented-code',
  'unreachable-code',
  'unused-local',
  'implicit-self-field',
  'missing-locals',
  'invalid-partial-option',
  'option-key',
  'untainted-html',
  'call-vs-construct',
  'method-doc-marker',
  'method-doc-args',
  'nolint-directive',
] as const;

export const DEFAULT_DIAGNOSTIC_RULE_LEVELS: Record<
  (typeof DIAGNOSTIC_RULE_IDS)[number],
  'off' | 'warning' | 'information'
> = {
  'undefined-local': 'warning',
  'commented-assignment': 'warning',
  'commented-code': 'information',
  'unreachable-code': 'warning',
  'unused-local': 'information',
  'implicit-self-field': 'warning',
  'missing-locals': 'warning',
  'invalid-partial-option': 'warning',
  'option-key': 'warning',
  'untainted-html': 'warning',
  'call-vs-construct': 'warning',
  'method-doc-marker': 'warning',
  'method-doc-args': 'warning',
  'nolint-directive': 'warning',
};
