import { describe, expect, it } from 'vitest';
import type { ConnectionProfile } from '@parser3-apus/llm-contract';
import {
  FIM_MODES,
  PROBE_SET,
} from '@parser3-apus/llm-contract';
import {
  canonicalizeBaseUrl,
  describeConnection,
  describePreset,
  getLocalProbeSpecs,
  getPresetDefinition,
  isResolvedEndpoint,
  resolveEndpoint,
} from '../packages/extension/src/llm/core';
import { createLocalProbeSpec } from '../packages/extension/src/llm/core/models';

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

describe('llm core: URL contract and providers', () => {
  it('canonicalizes HTTPS and literal loopback bases', () => {
    expect(canonicalizeBaseUrl('https://API.DeepSeek.com:443')).toEqual({
      ok: true,
      serviceBase: 'https://api.deepseek.com/',
      origin: 'https://api.deepseek.com',
      basePath: '/',
      isLoopback: false,
    });
    expect(canonicalizeBaseUrl('https://gw.example/openai/v1')).toEqual({
      ok: true,
      serviceBase: 'https://gw.example/openai/v1/',
      origin: 'https://gw.example',
      basePath: '/openai/v1/',
      isLoopback: false,
    });
    for (const url of [
      'http://127.0.0.1:11434',
      'http://127.1.2.3/',
      'http://[::1]:11434/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
    ]) {
      const result = canonicalizeBaseUrl(url);
      expect(result.ok, url).toBe(true);
      if (result.ok) expect(result.isLoopback, url).toBe(true);
    }
    const httpsLocalhost = canonicalizeBaseUrl('https://localhost/');
    expect(httpsLocalhost.ok && httpsLocalhost.isLoopback).toBe(false);
    expect(canonicalizeBaseUrl('https://пример.рф/')).toMatchObject({
      ok: true,
      serviceBase: 'https://xn--e1afmkfd.xn--p1ai/',
    });
  });

  it('rejects unsafe or ambiguous base URLs', () => {
    for (const url of [
      '',
      'ftp://example.com/',
      'https://example.com/path?q=1',
      'https://example.com/path#frag',
      'https://user@example.com/',
      'https://example.com:0/',
      'https://example.com:/',
      'https://example.com:65536/',
      'https://example.com\\path',
      'https://example.com/ whitespace',
      'https://example.com/\u0000',
      'https://example.com/a/../b',
      'https://example.com/a//b',
      'https://example.com/%2e%2e/a',
      'https://example.com/%2f',
      'https://example.com/%5c',
      'https://example.com/%41',
      'https://example.com/%61',
      'https://example.com/%2d',
      'https://example.com/%1f',
      'https://example.com/%00',
      'https://example.com/%7f',
      'https://example.com/%zz',
      'https://[::1/',
      'https://[fe80::1%25eth0]/',
      'https://example.com./',
      'https://example.com。/',
      'https://127.1/',
      'https://2130706433/',
      'https://0x7f000001/',
      'http://localhost:11434/',
      'http://0.0.0.0/',
      'http://[::]/',
      'http://example.com/',
      'https://example.com/%2e',
    ]) {
      expect(canonicalizeBaseUrl(url).ok, url).toBe(false);
    }
    const encoded = canonicalizeBaseUrl('https://example.com/a%3a/b');
    expect(encoded.ok && encoded.serviceBase).toBe('https://example.com/a%3A/b/');
  });

  it('describes profiles, presets and capabilities', () => {
    const deepseek = describeConnection(profile());
    expect(deepseek.ok).toBe(true);
    if (!deepseek.ok) return;
    expect(deepseek.descriptor).toMatchObject({
      connectionId: 'conn-1',
      protocol: 'openaiChatCompletions',
      preset: 'deepseek',
      serviceBase: 'https://api.deepseek.com/',
      auth: 'required',
      paths: {
        chat: 'chat/completions',
        fim: 'beta/completions',
        models: 'models',
      },
      capabilities: { chat: true, fim: true, models: true },
      fimAdapters: ['deepseek-suffix'],
      modelsParser: 'openai',
    });
    expect(Object.isFrozen(deepseek.descriptor)).toBe(true);
    expect(Object.isFrozen(deepseek.descriptor.paths)).toBe(true);
    expect(Object.isFrozen(deepseek.descriptor.capabilities)).toBe(true);
    expect(Object.isFrozen(deepseek.descriptor.fimAdapters)).toBe(true);
    expect(Object.isFrozen(getPresetDefinition('ollama'))).toBe(true);

    const custom = describeConnection(
      profile({
        connectionId: 'gw',
        label: 'Gateway',
        preset: undefined,
        baseUrl: 'https://gateway.example/openai/v1/',
        model: 'custom-model',
      }),
    );
    expect(custom.ok && custom.descriptor).toMatchObject({
      preset: undefined,
      serviceBase: 'https://gateway.example/openai/v1/',
      basePath: '/openai/v1/',
      auth: 'optional',
      paths: { chat: 'chat/completions', models: 'models' },
      capabilities: { chat: true, fim: false, models: true },
      fimAdapters: [],
    });

    const local = describeConnection(
      profile({ preset: 'ollama', baseUrl: '', model: 'qwen2.5-coder:7b' }),
    );
    expect(local.ok && local.descriptor).toMatchObject({
      serviceBase: 'http://127.0.0.1:11434/',
      auth: 'none',
      paths: { chat: 'v1/chat/completions', fim: 'api/generate', models: 'api/tags' },
      modelsParser: 'ollama',
      localOnly: true,
      reasoningEffort: 'none',
    });
    expect(deepseek.ok && deepseek.descriptor.reasoningEffort).toBeUndefined();
    expect(custom.ok && custom.descriptor.reasoningEffort).toBeUndefined();
    const explicitReasoning = describeConnection(profile({ reasoningEffort: 'medium' }));
    expect(explicitReasoning.ok && explicitReasoning.descriptor.reasoningEffort).toBe('medium');
    const ollamaOverride = describeConnection(
      profile({ preset: 'ollama', baseUrl: '', model: 'qwen2.5-coder:7b', reasoningEffort: 'high' }),
    );
    expect(ollamaOverride.ok && ollamaOverride.descriptor.reasoningEffort).toBe('high');
    expect(
      describeConnection(profile({ preset: 'lmStudio', baseUrl: 'http://127.0.0.1:1235/' })),
    ).toMatchObject({ ok: true });
    expect(
      describeConnection(profile({ preset: 'llamaCpp', baseUrl: 'http://127.0.0.1:9931/' })),
    ).toMatchObject({ ok: true });
    expect(
      describeConnection(profile({ preset: 'cloudRuEvolution', baseUrl: '', model: 'm' })),
    ).toMatchObject({ ok: true, descriptor: { capabilities: { fim: false } } });
  });

  it('rejects invalid profiles and disallowed overrides', () => {
    expect(describeConnection(profile({ preset: undefined, baseUrl: '' })).ok).toBe(false);
    expect(
      describeConnection(profile({ preset: 'deepseek', baseUrl: 'https://api.deepseek.com/v1' })).ok,
    ).toBe(false);
    expect(
      describeConnection(profile({ preset: 'deepseek', baseUrl: 'http://api.deepseek.com/' })).ok,
    ).toBe(false);
    expect(
      describeConnection(profile({ preset: 'ollama', baseUrl: 'https://remote.example/' })).ok,
    ).toBe(false);
    expect(
      describeConnection(profile({ preset: undefined, baseUrl: 'http://example.com/' })).ok,
    ).toBe(false);
    expect(
      describeConnection(profile({ preset: undefined, baseUrl: 'http://127.0.0.1:8080/' })).ok,
    ).toBe(true);
    expect(
      describeConnection({
        ...profile(),
        protocol: 'openaiResponses' as ConnectionProfile['protocol'],
      }).ok,
    ).toBe(false);
    expect(
      describeConnection({
        ...profile(),
        reasoningEffort: 'max' as ConnectionProfile['reasoningEffort'],
      }).ok,
    ).toBe(false);
  });

  it('resolves endpoints only for supported operations and freezes them', () => {
    const deepseek = describeConnection(profile());
    expect(deepseek.ok).toBe(true);
    if (!deepseek.ok) return;
    const chat = resolveEndpoint(deepseek.descriptor, 'chat');
    expect(chat.ok).toBe(true);
    if (!chat.ok) return;
    expect(chat.endpoint).toMatchObject({
      url: 'https://api.deepseek.com/chat/completions',
      origin: 'https://api.deepseek.com',
      pathname: '/chat/completions',
      method: 'POST',
      operation: 'chat',
      auth: 'required',
    });
    expect(Object.isFrozen(chat.endpoint)).toBe(true);
    expect(isResolvedEndpoint(chat.endpoint)).toBe(true);
    expect(isResolvedEndpoint({ ...chat.endpoint })).toBe(false);
    const fim = resolveEndpoint(deepseek.descriptor, 'fim');
    expect(fim.ok && fim.endpoint.url).toBe('https://api.deepseek.com/beta/completions');
    const models = resolveEndpoint(deepseek.descriptor, 'models');
    expect(models.ok && models.endpoint).toMatchObject({
      url: 'https://api.deepseek.com/models',
      method: 'GET',
    });

    const custom = describeConnection(
      profile({
        connectionId: 'gw',
        label: 'Gateway',
        preset: undefined,
        baseUrl: 'https://gateway.example/openai/v1/',
        model: 'm',
      }),
    );
    expect(custom.ok).toBe(true);
    if (custom.ok) {
      const resolved = resolveEndpoint(custom.descriptor, 'chat');
      expect(resolved.ok && resolved.endpoint.url).toBe(
        'https://gateway.example/openai/v1/chat/completions',
      );
      expect(resolveEndpoint(custom.descriptor, 'fim')).toMatchObject({
        ok: false,
        code: 'notEligible',
      });
    }

    const cloud = describeConnection(
      profile({ preset: 'cloudRuEvolution', baseUrl: '', model: 'm' }),
    );
    expect(cloud.ok).toBe(true);
    if (cloud.ok) {
      expect(resolveEndpoint(cloud.descriptor, 'fim')).toMatchObject({
        ok: false,
        code: 'notEligible',
      });
    }

    const disabled = describeConnection(
      profile({ capabilities: { chat: false } }),
    );
    expect(disabled.ok && resolveEndpoint(disabled.descriptor, 'chat')).toMatchObject({
      ok: false,
      code: 'notEligible',
    });
  });

  it('keeps probe specs frozen and aligned with the contract probe set and FIM modes', () => {
    const specs = getLocalProbeSpecs();
    expect(Object.isFrozen(specs)).toBe(true);
    expect(specs.map((spec) => spec.runtime)).toEqual(['ollama', 'lmStudio', 'llamaCpp']);
    expect(specs.map((spec) => spec.endpoint.url)).toEqual([...PROBE_SET]);
    for (const spec of specs) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(Object.isFrozen(spec.endpoint)).toBe(true);
      expect(spec.endpoint.operation).toBe('models');
      expect(spec.endpoint.method).toBe('GET');
    }
    const custom = createLocalProbeSpec('ollama', 'http://127.0.0.1:19999/');
    expect(custom.endpoint.url).toBe('http://127.0.0.1:19999/api/tags');
    expect(() => createLocalProbeSpec('ollama', 'http://example.com/')).toThrow();
    expect(FIM_MODES).toContain('deepseek-suffix');
    expect(FIM_MODES).toContain('ollama-qwen-suffix');
    expect(FIM_MODES).toContain('ollama-qwen-raw');
    expect(describePreset('deepseek').preset).toBe('deepseek');
  });
});
