import {
  LLM_CONTRACT_VERSION,
  LLM_METHODS,
  LLM_UNSUPPORTED_CONTRACT_VERSION_CODE,
  LSP_CONTEXT_TIMEOUT_MS,
  MAX_DOCUMENT_CHARS,
  isT3Reason,
} from '@parser3-apus/llm-contract';
import type {
  InlineContextParams,
  T3Reason,
} from '@parser3-apus/llm-contract';
import { InlineCancellationSource } from './cancellation';
import { hasExactKeys, isPlainRecord } from './validation';
import type { InlineContextEnvelope } from '../types';
import type { DisposableLike } from '../../ui/types';
import type {
  InlineCancellationToken,
  InlineClock,
  InlineHost,
} from './types';


export type InlineT3RequestResult =
  | { readonly ok: true; readonly raw: unknown }
  | {
      readonly ok: false;
      readonly code: 'cancelled' | 'lspTimeout' | 'llmUnavailable' | 'contractError';
    };

export type ParsedInlineEnvelope =
  | { readonly kind: 'ok'; readonly envelope: InlineContextEnvelope }
  | { readonly kind: 't3Error'; readonly reason: T3Reason }
  | { readonly kind: 'invalid' };

function validErrors(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (const raw of value) {
    if (!isPlainRecord(raw)) return false;
    if (!hasExactKeys(raw, ['code', 'message'], ['relativeLine', 'identifier'])) return false;
    if (typeof raw.code !== 'string' || typeof raw.message !== 'string') return false;
    if (
      raw.relativeLine !== undefined &&
      (typeof raw.relativeLine !== 'number' ||
        !Number.isInteger(raw.relativeLine) ||
        raw.relativeLine < 0)
    ) {
      return false;
    }
    if (raw.identifier !== undefined && typeof raw.identifier !== 'string') return false;
  }
  return true;
}

export function parseInlineContextEnvelope(
  raw: unknown,
  expected: { readonly uri: string; readonly version: number },
): ParsedInlineEnvelope {
  if (!isPlainRecord(raw) || raw.contractVersion !== LLM_CONTRACT_VERSION) {
    return { kind: 'invalid' };
  }
  if (raw.ok === true) {
    if (
      !hasExactKeys(raw, ['contractVersion', 'ok', 'uri', 'version', 'result']) ||
      raw.uri !== expected.uri ||
      raw.version !== expected.version
    ) {
      return { kind: 'invalid' };
    }
    return {
      kind: 'ok',
      envelope: raw as unknown as InlineContextEnvelope,
    };
  }
  if (raw.ok === false) {
    if (
      !hasExactKeys(
        raw,
        ['contractVersion', 'ok', 'reason'],
        ['uri', 'version', 'errors'],
      )
    ) {
      return { kind: 'invalid' };
    }
    if (!isT3Reason(raw.reason)) return { kind: 'invalid' };
    if (raw.uri !== undefined && raw.uri !== expected.uri) return { kind: 'invalid' };
    if (raw.version !== undefined) {
      if (
        typeof raw.version !== 'number' ||
        !Number.isInteger(raw.version) ||
        raw.version < 0 ||
        raw.version > MAX_DOCUMENT_CHARS
      ) {
        return { kind: 'invalid' };
      }
      if (raw.reason !== 'staleVersion' && raw.version !== expected.version) {
        return { kind: 'invalid' };
      }
    }
    if (raw.errors !== undefined && !validErrors(raw.errors)) return { kind: 'invalid' };
    return { kind: 't3Error', reason: raw.reason };
  }
  return { kind: 'invalid' };
}

export function requestInlineContext(options: {
  readonly host: InlineHost;
  readonly clock: InlineClock;
  readonly params: InlineContextParams;
  readonly clientGeneration: number;
  readonly token: InlineCancellationToken;
}): Promise<InlineT3RequestResult> {
  const { host, clock, params, clientGeneration, token } = options;
  if (token.isCancellationRequested) {
    return Promise.resolve({ ok: false, code: 'cancelled' });
  }
  const active = host.getActiveClient();
  if (!active || active.generation !== clientGeneration) {
    return Promise.resolve({ ok: false, code: 'llmUnavailable' });
  }
  return new Promise((resolve) => {
    let settled = false;
    let timer: unknown;
    let cancelReason: 'parent' | 'timeout' | 'client' | 'response' = 'response';
    const source = new InlineCancellationSource();
    const cleanups: DisposableLike[] = [];
    const cleanup = (): void => {
      if (timer !== undefined) {
        clock.clearTimeout(timer);
        timer = undefined;
      }
      for (const disposable of cleanups.splice(0)) {
        try {
          disposable.dispose();
        } catch {
          // Игнорируем ошибку dispose слушателя.
        }
      }
      source.dispose();
    };
    const finish = (result: InlineT3RequestResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    cleanups.push(
      token.onCancellationRequested(() => {
        if (settled) return;
        cancelReason = 'parent';
        source.cancel();
        finish({ ok: false, code: 'cancelled' });
      }),
    );
    cleanups.push(
      host.onDidChangeClient(() => {
        if (settled) return;
        const current = host.getActiveClient();
        if (!current || current.generation !== clientGeneration) {
          cancelReason = 'client';
          source.cancel();
          finish({ ok: false, code: 'llmUnavailable' });
        }
      }),
    );
    timer = clock.setTimeout(() => {
      timer = undefined;
      if (settled) return;
      cancelReason = 'timeout';
      source.cancel();
      finish({ ok: false, code: 'lspTimeout' });
    }, LSP_CONTEXT_TIMEOUT_MS);
    let request: Promise<unknown>;
    try {
      request = host.requestLsp(
        LLM_METHODS.inlineContext,
        params as unknown as Record<string, unknown>,
        { token: source.token, timeoutMs: LSP_CONTEXT_TIMEOUT_MS },
      );
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      if (code === LLM_UNSUPPORTED_CONTRACT_VERSION_CODE) {
        finish({ ok: false, code: 'llmUnavailable' });
        return;
      }
      if (
        code === -32800 ||
        code === 'RequestCancelled' ||
        /cancel/i.test(error instanceof Error ? error.message : String(error))
      ) {
        finish({ ok: false, code: 'cancelled' });
        return;
      }
      finish({ ok: false, code: 'contractError' });
      return;
    }
    Promise.resolve(request).then(
      (raw) => {
        if (settled) return;
        const current = host.getActiveClient();
        if (!current || current.generation !== clientGeneration) {
          finish({ ok: false, code: 'llmUnavailable' });
          return;
        }
        finish({ ok: true, raw });
      },
      (error: unknown) => {
        if (settled) return;
        if (cancelReason === 'timeout') {
          finish({ ok: false, code: 'lspTimeout' });
          return;
        }
        if (cancelReason === 'client') {
          finish({ ok: false, code: 'llmUnavailable' });
          return;
        }
        if (cancelReason === 'parent') {
          finish({ ok: false, code: 'cancelled' });
          return;
        }
        const code = (error as { code?: unknown })?.code;
        if (code === LLM_UNSUPPORTED_CONTRACT_VERSION_CODE) {
          finish({ ok: false, code: 'llmUnavailable' });
          return;
        }
        const text = error instanceof Error ? error.message : String(error);
        if (
          code === -32800 ||
          code === 'RequestCancelled' ||
          token.isCancellationRequested ||
          source.token.isCancellationRequested ||
          /cancel/i.test(text)
        ) {
          finish({ ok: false, code: 'cancelled' });
          return;
        }
        finish({ ok: false, code: 'contractError' });
      },
    );
  });
}
