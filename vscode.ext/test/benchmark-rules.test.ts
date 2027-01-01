import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
  BENCHMARK_RULE_SETS,
  benchmarkRuleSettings,
} from '../scripts/benchmark-lsp-rules.mjs';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  DIAGNOSTIC_RULE_IDS,
} from '../packages/server/src/diagnostics';

const root = path.resolve(__dirname, '..');

describe('benchmark diagnostic rule settings', () => {
  it('uses only known diagnostic rule ids', () => {
    for (const [name, rules] of Object.entries(BENCHMARK_RULE_SETS)) {
      for (const rule of rules) {
        expect(DIAGNOSTIC_RULE_IDS, `${name}.${rule}`).toContain(rule);
        const settings = benchmarkRuleSettings(DEFAULT_DIAGNOSTIC_RULES, rules);
        expect(settings[rule as keyof typeof settings]).toBe('warning');
        for (const key of Object.keys(settings)) {
          expect(DIAGNOSTIC_RULE_IDS).toContain(key);
          if (key !== rule) expect(settings[key as keyof typeof settings]).toBe('off');
        }
      }
    }
  });

  it('rejects removed or unknown rule ids and keeps the script free of them', () => {
    expect(() =>
      benchmarkRuleSettings(DEFAULT_DIAGNOSTIC_RULES, ['untainted-json-html']),
    ).toThrow(/Unknown benchmark diagnostic rule/);
    const source = fs.readFileSync(
      path.join(root, 'scripts', 'benchmark-lsp.mjs'),
      'utf8',
    );
    expect(source).not.toContain('untainted-json-html');
  });
});
