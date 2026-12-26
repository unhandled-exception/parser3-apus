import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
  CONTEXT_LABELS,
  DATA_CATEGORIES,
  FIX_RULE_IDS,
  LLM_CONTRACT_VERSION,
  LLM_UNSUPPORTED_CONTRACT_VERSION_CODE,
  MAX_RESPONSE_BYTES,
  PARSER_SYNTAX_CODES,
  PROBE_SET,
  PROBE_SET_VERSION,
  llmCapabilities,
} from '@parser3-apus/llm-contract';
import { DIAGNOSTIC_RULE_IDS } from '../packages/server/src/diagnostics';

const root = path.resolve(__dirname, '..');

function parserErrorCodes(): string[] {
  const source = fs.readFileSync(
    path.join(root, 'packages', 'parser', 'src', 'parser.ts'),
    'utf8',
  );
  const codes = [...source.matchAll(/this\.error\(\s*'([^']+)'/g)].map((match) => match[1]!);
  return [...new Set(codes)].sort();
}

describe('llm-contract', () => {
  it('keeps contract constants and capability allowlists in sync', () => {
    expect(LLM_CONTRACT_VERSION).toBe(1);
    expect(LLM_UNSUPPORTED_CONTRACT_VERSION_CODE).toBe(-32010);
    expect(PROBE_SET_VERSION).toBe(1);
    expect(PROBE_SET).toEqual([
      'http://127.0.0.1:11434/api/tags',
      'http://127.0.0.1:1234/v1/models',
      'http://127.0.0.1:9931/v1/models',
    ]);
    expect(MAX_RESPONSE_BYTES).toBe(1024 * 1024);
    expect([...PARSER_SYNTAX_CODES].sort()).toEqual(parserErrorCodes());
    expect(PARSER_SYNTAX_CODES).toHaveLength(12);
    expect([...FIX_RULE_IDS]).toEqual([
      'invalid-partial-option',
      'call-vs-construct',
      'method-doc-args',
    ]);
    for (const rule of FIX_RULE_IDS) {
      expect(DIAGNOSTIC_RULE_IDS).toContain(rule);
    }
    for (const excluded of [
      'undefined-local',
      'implicit-self-field',
      'missing-locals',
      'option-key',
      'untainted-json-html',
      'method-doc-marker',
      'nolint-directive',
    ]) {
      expect(FIX_RULE_IDS).not.toContain(excluded);
    }
    expect(llmCapabilities()).toEqual({
      contractVersion: 1,
      fixWithAi: {
        ruleIds: FIX_RULE_IDS,
        parserSyntaxCodes: PARSER_SYNTAX_CODES,
      },
    });
    expect(DATA_CATEGORIES).toContain('local_probe');
    expect(CONTEXT_LABELS).toContain('inline_scope');
  });

  it('has no vscode or parser runtime dependencies in the contract package', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'llm-contract', 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    expect(pkg.dependencies ?? {}).toEqual({});
    expect(pkg.devDependencies ?? {}).toEqual({});
    const source = fs.readFileSync(
      path.join(root, 'packages', 'llm-contract', 'src', 'index.ts'),
      'utf8',
    );
    expect(source).not.toContain("from 'vscode");
    expect(source).not.toContain("@parser3-apus/parser");
  });
});
