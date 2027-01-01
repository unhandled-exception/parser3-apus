/** Наборы правил диагностик, включаемые отдельными сценариями benchmark:lsp. */
export const BENCHMARK_RULE_SETS = {
  untainted: ['untainted-html'],
  methodDoc: ['method-doc-args'],
  optionKey: ['option-key'],
  commentedCode: ['commented-code'],
  unreachableCode: ['unreachable-code'],
  unusedLocal: ['unused-local'],
};

/** Собирает настройки правил: все выключены, перечисленные включены на warning. */
export function benchmarkRuleSettings(defaultRules, enabledRules) {
  const rules = { ...defaultRules };
  for (const key of Object.keys(rules)) rules[key] = 'off';
  for (const rule of enabledRules) {
    if (!Object.hasOwn(rules, rule)) {
      throw new Error(`Unknown benchmark diagnostic rule: ${rule}`);
    }
    rules[rule] = 'warning';
  }
  return rules;
}
