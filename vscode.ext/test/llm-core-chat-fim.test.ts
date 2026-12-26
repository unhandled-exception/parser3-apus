import { describe, expect, it } from 'vitest';
import type { ConnectionProfile } from '@parser3-apus/llm-contract';
import {
  FIM_SMOKE_ALLOWLIST,
  FIM_STOP_SEQUENCES,
  FIM_STOP_TOKEN_IDS,
  RESERVED_FIM_MARKERS,
  buildChatRequest,
  buildFimRequest,
  buildTestConnectionRequest,
  describeConnection,
  getFimCapability,
  getFimModes,
  parseChatResponse,
  parseFimResponse,
  parseTextCompletionResponse,
} from '../packages/extension/src/llm/core';
import type { FimAllowlistEntry, ProviderDescriptor } from '../packages/extension/src/llm/core';

function profile(overrides: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    connectionId: 'conn-1',
    label: 'Test connection',
    protocol: 'openaiChatCompletions',
    preset: 'deepseek',
    baseUrl: '',
    model: 'deepseek-chat',
    ...overrides,
  };
}

function descriptor(overrides: Partial<ConnectionProfile> = {}): ProviderDescriptor {
  const result = describeConnection(profile(overrides));
  if (!result.ok) throw new Error('descriptor failed');
  return result.descriptor;
}

function allowlistFor(target: ProviderDescriptor, model: string, mode: FimAllowlistEntry['mode']): FimAllowlistEntry[] {
  return [
    {
      connectionId: target.connectionId!,
      protocol: target.protocol,
      serviceBase: target.serviceBase,
      model,
      mode,
    },
  ];
}

describe('llm core: chat, FIM and test connection adapters', () => {
  it('builds exact chat request bodies per provider', () => {
    const deepseek = buildChatRequest(descriptor(), {
      model: 'deepseek-chat',
      messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: 'hi' }],
      maxTokens: 512,
      temperature: 0.2,
    });
    expect(deepseek.ok).toBe(true);
    if (!deepseek.ok) return;
    expect(deepseek.method).toBe('POST');
    expect(deepseek.endpoint.pathname).toBe('/chat/completions');
    expect(JSON.parse(deepseek.serializedBody!)).toEqual({
      model: 'deepseek-chat',
      messages: [
        { role: 'system', content: 'rules' },
        { role: 'user', content: 'hi' },
      ],
      max_tokens: 512,
      temperature: 0.2,
      stream: false,
      thinking: { type: 'disabled' },
    });

    for (const preset of ['ollama', 'lmStudio', 'llamaCpp', 'cloudRuEvolution'] as const) {
      const target = descriptor({ preset, baseUrl: '', model: 'm' });
      const built = buildChatRequest(target, {
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 256,
        temperature: 0.2,
      });
      expect(built.ok, preset).toBe(true);
      if (built.ok) {
        const body = JSON.parse(built.serializedBody!) as Record<string, unknown>;
        expect(body.thinking, preset).toBeUndefined();
        expect(body).toEqual({
          model: 'm',
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 256,
          temperature: 0.2,
          stream: false,
          ...(preset === 'ollama' ? { reasoning_effort: 'none' } : {}),
        });
      }
    }

    const reasoningTargets = [
      ...(['ollama', 'lmStudio', 'llamaCpp', 'cloudRuEvolution'] as const).map((preset) =>
        descriptor({ preset, baseUrl: '', model: 'm', reasoningEffort: 'high' }),
      ),
      descriptor({
        connectionId: 'gw-reasoning',
        label: 'Gateway reasoning',
        preset: undefined,
        baseUrl: 'https://gateway.example/openai/v1/',
        model: 'm',
        reasoningEffort: 'high',
      }),
    ];
    for (const target of reasoningTargets) {
      const built = buildChatRequest(target, {
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 256,
        temperature: 0.2,
      });
      expect(built.ok, target.preset ?? 'custom').toBe(true);
      if (built.ok) {
        expect(JSON.parse(built.serializedBody!), target.preset ?? 'custom').toMatchObject({
          reasoning_effort: 'high',
        });
      }
    }

    const ollamaOverride = descriptor({
      preset: 'ollama',
      baseUrl: '',
      model: 'm',
      reasoningEffort: 'low',
    });
    const overridden = buildChatRequest(ollamaOverride, {
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(overridden.ok).toBe(true);
    if (overridden.ok) {
      expect(JSON.parse(overridden.serializedBody!)).toMatchObject({ reasoning_effort: 'low' });
    }

    const deepseekExplicit = buildChatRequest(
      descriptor({ reasoningEffort: 'high' }),
      {
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: 'hi' }],
      },
    );
    expect(deepseekExplicit.ok).toBe(true);
    if (deepseekExplicit.ok) {
      const body = JSON.parse(deepseekExplicit.serializedBody!) as Record<string, unknown>;
      expect(body.thinking).toEqual({ type: 'disabled' });
      expect(body.reasoning_effort).toBeUndefined();
    }

    const gateway = descriptor({
      connectionId: 'gw',
      label: 'Gateway',
      preset: undefined,
      baseUrl: 'https://gateway.example/openai/v1/',
      model: 'm',
    });
    const built = buildChatRequest(gateway, {
      model: 'm',
      messages: [{ role: 'user', content: 'x'.repeat(32_000) }],
      maxTokens: 2048,
      temperature: 2,
    });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.endpoint.url).toBe('https://gateway.example/openai/v1/chat/completions');
  });

  it('applies feature defaults for max_tokens and temperature', () => {
    const target = descriptor();
    const defaults = [
      ['docs', 512],
      ['fix', 1024],
      ['inline_manual', 256],
      ['inline_auto', 256],
    ] as const;
    for (const [feature, maxTokens] of defaults) {
      const built = buildChatRequest(target, {
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: 'hi' }],
        feature,
      });
      expect(built.ok, feature).toBe(true);
      if (built.ok) {
        expect(JSON.parse(built.serializedBody!)).toMatchObject({
          max_tokens: maxTokens,
          temperature: 0.2,
        });
      }
    }
  });

  it('validates chat builder inputs before networking', () => {
    const target = descriptor();
    const valid = {
      model: 'deepseek-chat',
      messages: [{ role: 'user' as const, content: 'hi' }],
      maxTokens: 10,
      temperature: 0.2,
    };
    const invalidInputs = [
      { ...valid, model: '' },
      { ...valid, model: 'bad\u0000model' },
      { ...valid, model: 'x'.repeat(129) },
      { ...valid, messages: [] },
      { ...valid, messages: [{ role: 'tool' as never, content: 'x' }] },
      { ...valid, messages: [{ role: 'user' as const, content: 'x', extra: true } as never] },
      { ...valid, messages: [{ role: 'user' as const, content: 'x'.repeat(32_001) }] },
      { ...valid, maxTokens: 0 },
      { ...valid, maxTokens: 2049 },
      { ...valid, maxTokens: 1.5 },
      { ...valid, temperature: -0.1 },
      { ...valid, temperature: 2.1 },
      { ...valid, temperature: Number.NaN },
    ];
    for (const input of invalidInputs) {
      expect(buildChatRequest(target, input), JSON.stringify(input).slice(0, 80)).toMatchObject({
        ok: false,
        code: 'invalidRequest',
      });
    }
  });

  it('builds test connection requests for both modes', () => {
    const target = descriptor();
    const models = buildTestConnectionRequest(target, 'get-models', '');
    expect(models).toMatchObject({
      ok: true,
      operation: 'models',
      requestClass: 'test_connection',
      method: 'GET',
      pathname: '/models',
    });
    if (models.ok) expect(models.serializedBody).toBeUndefined();

    const chat = buildTestConnectionRequest(target, 'post-chat', 'deepseek-chat');
    expect(chat).toMatchObject({
      ok: true,
      operation: 'chat',
      requestClass: 'test_connection',
      method: 'POST',
      pathname: '/chat/completions',
    });
    if (chat.ok) {
      expect(JSON.parse(chat.serializedBody!)).toEqual({
        model: 'deepseek-chat',
        messages: [{ role: 'system', content: 'ping' }],
        max_tokens: 1,
        temperature: 0,
        stream: false,
        thinking: { type: 'disabled' },
      });
    }
    const ollama = descriptor({ preset: 'ollama', baseUrl: '', model: 'qwen2.5-coder:7b' });
    const ollamaChat = buildTestConnectionRequest(ollama, 'post-chat', 'qwen2.5-coder:7b');
    expect(ollamaChat.ok).toBe(true);
    if (ollamaChat.ok) {
      expect(JSON.parse(ollamaChat.serializedBody!)).toEqual({
        model: 'qwen2.5-coder:7b',
        messages: [{ role: 'system', content: 'ping' }],
        max_tokens: 1,
        temperature: 0,
        stream: false,
        reasoning_effort: 'none',
      });
    }
    expect(buildTestConnectionRequest(target, 'post-chat', '')).toMatchObject({
      ok: false,
      code: 'invalidRequest',
    });
    expect(buildTestConnectionRequest(target, 'bad' as never)).toMatchObject({
      ok: false,
      code: 'invalidMode',
    });
  });

  it('parses chat responses fail-closed', () => {
    const okBody = {
      choices: [
        {
          finish_reason: 'stop',
          message: { content: 'done', reasoning_content: '', tool_calls: [], refusal: null },
        },
        { finish_reason: 'length', message: { content: 'ignored second choice' } },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 99, cost: 1 },
    };
    expect(parseChatResponse(okBody)).toEqual({
      ok: true,
      text: 'done',
      usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
    });
    expect(parseChatResponse({ choices: [{ message: { content: 'x' }, finish_reason: null }] })).toMatchObject({
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'missingFinishReason' },
    });
    for (const finish of ['length', 'content_filter', 'insufficient_system_resource', 'aborted', 'other']) {
      expect(
        parseChatResponse({ choices: [{ message: { content: 'x' }, finish_reason: finish }] }),
      ).toMatchObject({ ok: false, error: { kind: 'incomplete' } });
    }
    expect(parseChatResponse({ choices: [] })).toMatchObject({ ok: false });
    expect(parseChatResponse({ choices: [{ message: { content: 1 }, finish_reason: 'stop' }] })).toMatchObject({
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'missingContent' },
    });
    expect(parseChatResponse({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] })).toMatchObject({
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'empty' },
    });
    expect(
      parseChatResponse(
        { choices: [{ message: { content: '' }, finish_reason: 'stop' }] },
        { allowEmptyContent: true },
      ),
    ).toMatchObject({ ok: true, text: '' });
    const forbiddenFields: Array<[string, unknown, unknown]> = [
      ['reasoning', 'thinking', ''],
      ['thinking', 'thinking', ''],
      ['reasoning_content', 'thinking', ''],
      ['tool_calls', [{}], []],
      ['refusal', 'no', null],
    ];
    for (const [field, nonEmpty, empty] of forbiddenFields) {
      expect(
        parseChatResponse({
          choices: [{ message: { content: 'x', [field]: nonEmpty }, finish_reason: 'stop' }],
        }),
        field,
      ).toMatchObject({ ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } });
      expect(
        parseChatResponse({
          choices: [{ message: { content: 'x', [field]: empty }, finish_reason: 'stop' }],
        }),
        `${field} empty`,
      ).toEqual({ ok: true, text: 'x' });
    }
    for (const content of ['<think>hidden', 'answer <think> hidden', '  <think>  ']) {
      expect(
        parseChatResponse({
          choices: [{ message: { content }, finish_reason: 'stop' }],
        }),
        content,
      ).toMatchObject({ ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } });
    }
    for (const content of [' ', '\n\t  ', '   \n']) {
      expect(
        parseChatResponse({
          choices: [{ message: { content }, finish_reason: 'stop' }],
        }),
        JSON.stringify(content),
      ).toMatchObject({ ok: false, error: { kind: 'invalidResponse', subkind: 'empty' } });
    }
    expect(
      parseChatResponse(
        { choices: [{ message: { content: '   ' }, finish_reason: 'stop' }] },
        { allowEmptyContent: true },
      ),
    ).toMatchObject({ ok: true, text: '   ' });
    expect(
      parseChatResponse({
        choices: [{ message: { content: 'x' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: -1, completion_tokens: 2 },
      }),
    ).toEqual({ ok: true, text: 'x' });
    expect(parseTextCompletionResponse({ choices: [{ text: 'abc', finish_reason: 'stop' }] })).toEqual({
      ok: true,
      text: 'abc',
    });
    expect(parseTextCompletionResponse({ choices: [{ text: '   ', finish_reason: 'stop' }] })).toEqual({
      ok: true,
      text: '   ',
    });
  });

  it('keeps the FIM allowlist empty by default and checks exact tuples', () => {
    expect(Object.isFrozen(FIM_SMOKE_ALLOWLIST)).toBe(true);
    expect(FIM_SMOKE_ALLOWLIST).toEqual([]);
    expect(Object.isFrozen(FIM_STOP_SEQUENCES)).toBe(true);
    expect(Object.isFrozen(FIM_STOP_TOKEN_IDS)).toBe(true);
    expect(FIM_STOP_SEQUENCES).toHaveLength(7);
    expect(FIM_STOP_SEQUENCES).not.toContain('<|fim_middle|>');
    expect(FIM_STOP_TOKEN_IDS).toEqual([151659, 151661, 151662, 151663, 151664, 151643, 151645]);

    const deepseek = descriptor();
    expect(getFimCapability(deepseek, 'deepseek-flash')).toEqual({ kind: 'chat', verified: false });
    const allowed = allowlistFor(deepseek, 'deepseek-flash', 'deepseek-suffix');
    expect(getFimModes(deepseek, 'deepseek-flash', allowed)).toEqual(['deepseek-suffix']);
    expect(Object.isFrozen(getFimModes(deepseek, 'deepseek-flash', allowed))).toBe(true);
    expect(getFimCapability(deepseek, 'deepseek-flash', undefined, allowed)).toEqual({
      kind: 'fim',
      mode: 'deepseek-suffix',
      verified: true,
    });
    expect(getFimCapability(deepseek, 'deepseek-flash', 'deepseek-suffix', allowed)).toEqual({
      kind: 'fim',
      mode: 'deepseek-suffix',
      verified: true,
    });
    expect(getFimCapability(deepseek, 'deepseek-flash', 'ollama-qwen-raw', allowed)).toEqual({
      kind: 'chat',
      verified: false,
    });
    expect(getFimCapability(deepseek, 'other-model', undefined, allowed)).toEqual({
      kind: 'chat',
      verified: false,
    });
    const wrongConnection = [{ ...allowed[0]!, connectionId: 'other' }];
    expect(getFimCapability(deepseek, 'deepseek-flash', undefined, wrongConnection)).toEqual({
      kind: 'chat',
      verified: false,
    });
    const wrongMode = allowlistFor(deepseek, 'deepseek-flash', 'ollama-qwen-raw');
    expect(getFimCapability(deepseek, 'deepseek-flash', undefined, wrongMode)).toEqual({
      kind: 'chat',
      verified: false,
    });
    const forcedFallback = descriptor({ fimMode: 'chat-fallback' });
    expect(
      getFimCapability(forcedFallback, 'deepseek-flash', undefined, allowed),
    ).toEqual({ kind: 'chat', verified: false });
    expect(getFimModes(forcedFallback, 'deepseek-flash', allowed)).toEqual([]);
    const forcedMode = descriptor({ fimMode: 'deepseek-suffix' });
    expect(getFimCapability(forcedMode, 'deepseek-flash', undefined, allowed)).toEqual({
      kind: 'fim',
      mode: 'deepseek-suffix',
      verified: true,
    });
    expect(getFimCapability(forcedMode, 'deepseek-flash', 'other' as never, allowed)).toEqual({
      kind: 'chat',
      verified: false,
    });
  });

  it('builds DeepSeek and Ollama FIM requests and rejects unsafe input', () => {
    const deepseek = descriptor();
    const deepseekAllowlist = allowlistFor(deepseek, 'deepseek-flash', 'deepseek-suffix');
    const builtDeepseek = buildFimRequest(
      deepseek,
      { model: 'deepseek-flash', prompt: 'function ', suffix: ' end', maxTokens: 1024, mode: 'deepseek-suffix' },
      deepseekAllowlist,
    );
    expect(builtDeepseek.ok).toBe(true);
    if (builtDeepseek.ok) {
      expect(builtDeepseek.endpoint.url).toBe('https://api.deepseek.com/beta/completions');
      expect(JSON.parse(builtDeepseek.serializedBody!)).toEqual({
        model: 'deepseek-flash',
        prompt: 'function ',
        suffix: ' end',
        max_tokens: 1024,
        temperature: 0.2,
        stream: false,
      });
    }
    expect(
      buildFimRequest(
        deepseek,
        { model: 'deepseek-flash', prompt: 'p', suffix: 's', maxTokens: 1024, mode: 'deepseek-suffix' },
        [],
      ),
    ).toMatchObject({ ok: false, code: 'notEligible' });
    const markerTargets: Array<{
      target: ProviderDescriptor;
      model: string;
      mode: 'deepseek-suffix' | 'ollama-qwen-suffix' | 'ollama-qwen-raw';
      allowlist: FimAllowlistEntry[];
    }> = [
      {
        target: deepseek,
        model: 'deepseek-flash',
        mode: 'deepseek-suffix',
        allowlist: deepseekAllowlist,
      },
    ];
    for (const mode of ['ollama-qwen-suffix', 'ollama-qwen-raw'] as const) {
      const ollama = descriptor({ preset: 'ollama', baseUrl: '', model: 'qwen2.5-coder:7b' });
      markerTargets.push({
        target: ollama,
        model: 'qwen2.5-coder:7b',
        mode,
        allowlist: allowlistFor(ollama, 'qwen2.5-coder:7b', mode),
      });
    }
    for (const { target, model, mode, allowlist } of markerTargets) {
      for (const marker of RESERVED_FIM_MARKERS) {
        expect(
          buildFimRequest(
            target,
            { model, prompt: `a${marker}b`, suffix: '', maxTokens: 10, mode },
            allowlist,
          ),
          `${mode} ${marker}`,
        ).toMatchObject({ ok: false, code: 'invalidRequest' });
        expect(
          buildFimRequest(
            target,
            { model, prompt: 'a', suffix: `b${marker}`, maxTokens: 10, mode },
            allowlist,
          ),
          `${mode} ${marker}`,
        ).toMatchObject({ ok: false, code: 'invalidRequest' });
      }
    }
    expect(
      buildFimRequest(
        deepseek,
        { model: 'deepseek-flash', prompt: 'p', suffix: '', maxTokens: 2049, mode: 'deepseek-suffix' },
        deepseekAllowlist,
      ),
    ).toMatchObject({ ok: false, code: 'invalidRequest' });

    const ollama = descriptor({ preset: 'ollama', baseUrl: '', model: 'qwen2.5-coder:7b' });
    const suffixAllowlist = allowlistFor(ollama, 'qwen2.5-coder:7b', 'ollama-qwen-suffix');
    const suffix = buildFimRequest(
      ollama,
      { model: 'qwen2.5-coder:7b', prompt: 'pre', suffix: 'suf', maxTokens: 256, mode: 'ollama-qwen-suffix' },
      suffixAllowlist,
    );
    expect(suffix.ok).toBe(true);
    if (suffix.ok) {
      expect(suffix.endpoint.url).toBe('http://127.0.0.1:11434/api/generate');
      expect(JSON.parse(suffix.serializedBody!)).toEqual({
        model: 'qwen2.5-coder:7b',
        prompt: 'pre',
        suffix: 'suf',
        stream: false,
        options: {
          num_predict: 256,
          temperature: 0,
          stop: [...FIM_STOP_SEQUENCES],
        },
      });
    }
    const rawAllowlist = allowlistFor(ollama, 'qwen2.5-coder:7b', 'ollama-qwen-raw');
    const raw = buildFimRequest(
      ollama,
      { model: 'qwen2.5-coder:7b', prompt: 'pre', suffix: 'suf', maxTokens: 256, mode: 'ollama-qwen-raw' },
      rawAllowlist,
    );
    expect(raw.ok).toBe(true);
    if (raw.ok) {
      expect(JSON.parse(raw.serializedBody!)).toEqual({
        model: 'qwen2.5-coder:7b',
        prompt: '<|fim_prefix|>pre<|fim_suffix|>suf<|fim_middle|>',
        raw: true,
        stream: false,
        options: {
          num_predict: 256,
          temperature: 0,
          stop: [...FIM_STOP_SEQUENCES],
        },
      });
    }
  });

  it('parses FIM responses including provider markers and Ollama completion state', () => {
    expect(
      parseFimResponse('deepseek-suffix', {
        choices: [{ text: 'return x', finish_reason: 'stop' }],
        usage: { prompt_tokens: 2, completion_tokens: 2 },
      }),
    ).toEqual({ ok: true, text: 'return x', usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 } });
    expect(
      parseFimResponse('deepseek-suffix', {
        choices: [{ text: 'x<|fim_middle|>', finish_reason: 'stop' }],
      }),
    ).toMatchObject({ ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } });

    expect(
      parseFimResponse('ollama-qwen-suffix', {
        response: 'return 1',
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 5,
        eval_count: 3,
      }),
    ).toEqual({ ok: true, text: 'return 1', usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 } });
    expect(parseFimResponse('ollama-qwen-raw', { response: 'x', done: false })).toMatchObject({
      ok: false,
      error: { kind: 'incomplete', subkind: 'incompleteBody' },
    });
    expect(parseFimResponse('ollama-qwen-raw', { response: 'x', done: true })).toMatchObject({
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'missingFinishReason' },
    });
    expect(
      parseFimResponse('ollama-qwen-raw', { response: 'x', done: true, done_reason: 'length' }),
    ).toMatchObject({ ok: false, error: { kind: 'incomplete', subkind: 'incompleteBody' } });
    expect(
      parseFimResponse('ollama-qwen-raw', {
        response: '',
        done: true,
        done_reason: 'stop',
      }),
    ).toMatchObject({ ok: false, error: { kind: 'invalidResponse', subkind: 'empty' } });
    expect(
      parseFimResponse('ollama-qwen-raw', {
        response: 'x',
        done: true,
        done_reason: 'stop',
        thinking: 'secret',
      }),
    ).toMatchObject({ ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } });
    expect(parseFimResponse('ollama-qwen-raw', { done: true, done_reason: 'stop' })).toMatchObject({
      ok: false,
      error: { kind: 'invalidResponse', subkind: 'missingContent' },
    });
    for (const marker of RESERVED_FIM_MARKERS) {
      expect(
        parseFimResponse('deepseek-suffix', {
          choices: [{ text: `a${marker}b`, finish_reason: 'stop' }],
        }),
        `deepseek ${marker}`,
      ).toMatchObject({ ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } });
      for (const mode of ['ollama-qwen-suffix', 'ollama-qwen-raw'] as const) {
        expect(
          parseFimResponse(mode, {
            response: `a${marker}b`,
            done: true,
            done_reason: 'stop',
          }),
          `${mode} ${marker}`,
        ).toMatchObject({ ok: false, error: { kind: 'invalidResponse', subkind: 'unexpectedField' } });
      }
    }
  });
});
