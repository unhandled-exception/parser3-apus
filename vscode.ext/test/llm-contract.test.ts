import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
  CONTEXT_LABELS,
  DATA_CATEGORIES,
  FIM_MODES,
  FIX_RULE_IDS,
  LLM_CONTRACT_VERSION,
  LLM_UNSUPPORTED_CONTRACT_VERSION_CODE,
  MAX_ENDPOINT_CONSENTS,
  MAX_RESPONSE_BYTES,
  PARSER_SYNTAX_CODES,
  PROBE_SET,
  PROBE_SET_VERSION,
  PROVIDER_IDS,
  PROVIDER_PRESETS,
  PROVIDER_PROTOCOLS,
  REASONING_EFFORTS,
  isConnectionId,
  isConnectionProfile,
  isProviderId,
  isProviderPreset,
  isProviderProtocol,
  isReasoningEffort,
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
    expect(LLM_CONTRACT_VERSION).toBe(3);
    expect(LLM_UNSUPPORTED_CONTRACT_VERSION_CODE).toBe(-32010);
    expect(REASONING_EFFORTS).toEqual(['none', 'low', 'medium', 'high']);
    expect(MAX_ENDPOINT_CONSENTS).toBe(20);
    expect(PROVIDER_IDS).toEqual(['openaiCompatible']);
    expect(PROVIDER_IDS).not.toContain('custom');
    expect(PROVIDER_PROTOCOLS).toEqual(['openaiChatCompletions']);
    expect(PROVIDER_PRESETS).toEqual([
      'deepseek',
      'cloudRuEvolution',
      'lmStudio',
      'llamaCpp',
      'ollama',
    ]);
    expect(PROBE_SET_VERSION).toBe(1);
    expect(PROBE_SET).toEqual([
      'http://127.0.0.1:11434/api/tags',
      'http://127.0.0.1:1234/v1/models',
      'http://127.0.0.1:9931/v1/models',
    ]);
    expect(FIM_MODES).toEqual([
      'deepseek-suffix',
      'ollama-qwen-suffix',
      'ollama-qwen-raw',
      'chat-fallback',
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
      contractVersion: 3,
      fixWithAi: {
        ruleIds: FIX_RULE_IDS,
        parserSyntaxCodes: PARSER_SYNTAX_CODES,
      },
    });
    expect(DATA_CATEGORIES).toContain('local_probe');
    expect(CONTEXT_LABELS).toContain('inline_scope');
  });

  it('exposes closed provider, protocol, preset and connectionId guards', () => {
    expect(isProviderId('openaiCompatible')).toBe(true);
    expect(isProviderId('custom')).toBe(false);
    expect(isProviderId('deepseek')).toBe(false);
    expect(isProviderProtocol('openaiChatCompletions')).toBe(true);
    expect(isProviderProtocol('openaiResponses')).toBe(false);
    expect(isProviderPreset('deepseek')).toBe(true);
    expect(isProviderPreset('cloudRuEvolution')).toBe(true);
    expect(isProviderPreset('custom')).toBe(false);
    expect(isConnectionId('work-deepseek')).toBe(true);
    expect(isConnectionId('local_qwen_2')).toBe(true);
    expect(isConnectionId('')).toBe(false);
    expect(isConnectionId('-leading')).toBe(false);
    expect(isConnectionId('has space')).toBe(false);
    expect(isConnectionId('x'.repeat(65))).toBe(false);
    expect(isReasoningEffort('none')).toBe(true);
    expect(isReasoningEffort('high')).toBe(true);
    expect(isReasoningEffort('max')).toBe(false);
    expect(isReasoningEffort('')).toBe(false);
  });

  it('validates the v3 connection profile schema fail-closed', () => {
    const full = {
      connectionId: 'work-deepseek',
      label: 'Work DeepSeek',
      protocol: 'openaiChatCompletions',
      preset: 'deepseek',
      baseUrl: 'https://api.deepseek.com/',
      model: 'deepseek-chat',
      capabilities: { chat: true, fim: true, models: true },
      fimMode: 'deepseek-suffix',
      reasoningEffort: 'high',
    };
    expect(isConnectionProfile(full)).toBe(true);
    for (const reasoningEffort of REASONING_EFFORTS) {
      expect(isConnectionProfile({ ...full, reasoningEffort }), reasoningEffort).toBe(true);
    }
    expect(
      isConnectionProfile({
        connectionId: 'local-qwen',
        label: 'Local Qwen',
        protocol: 'openaiChatCompletions',
        preset: 'ollama',
        baseUrl: '',
        model: 'qwen2.5-coder:7b',
      }),
    ).toBe(true);
    expect(
      isConnectionProfile({
        connectionId: 'gateway',
        label: 'Gateway',
        protocol: 'openaiChatCompletions',
        baseUrl: 'https://gateway.example/openai/v1/',
        model: '',
      }),
    ).toBe(true);

    expect(isConnectionProfile({ ...full, provider: 'openaiCompatible' })).toBe(false);
    expect(isConnectionProfile({ ...full, protocol: 'openaiResponses' })).toBe(false);
    expect(isConnectionProfile({ ...full, preset: 'custom' })).toBe(false);
    expect(isConnectionProfile({ ...full, extra: true })).toBe(false);
    expect(isConnectionProfile({ ...full, capabilities: { chat: 'yes' } })).toBe(false);
    expect(isConnectionProfile({ ...full, capabilities: { unknown: true } })).toBe(false);
    expect(isConnectionProfile({ ...full, fimMode: 'streaming' })).toBe(false);
    expect(isConnectionProfile({ ...full, fimMode: 'suffix-api' })).toBe(false);
    expect(isConnectionProfile({ ...full, reasoningEffort: 'max' })).toBe(false);
    expect(isConnectionProfile({ ...full, reasoningEffort: '' })).toBe(false);
    expect(isConnectionProfile({ ...full, reasoningEffort: null })).toBe(false);
    expect(isConnectionProfile({ ...full, connectionId: '' })).toBe(false);
    expect(isConnectionProfile({ ...full, connectionId: 'has space' })).toBe(false);
    expect(isConnectionProfile({ ...full, label: '' })).toBe(false);
    expect(isConnectionProfile({ ...full, label: 'bad\nlabel' })).toBe(false);
    expect(isConnectionProfile({ ...full, model: 'x'.repeat(129) })).toBe(false);
    expect(
      isConnectionProfile({
        ...full,
        preset: undefined,
        baseUrl: '',
      }),
    ).toBe(false);
    const withoutProtocol: Record<string, unknown> = { ...full };
    delete withoutProtocol.protocol;
    expect(isConnectionProfile(withoutProtocol)).toBe(false);
    expect(isConnectionProfile(null)).toBe(false);
    expect(isConnectionProfile([])).toBe(false);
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
