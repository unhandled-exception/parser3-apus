import type {
  ConnectionCapabilities,
  FimMode,
  LlmErrorKind,
  LlmErrorSubkind,
  ProviderPreset,
  ProviderProtocol,
  ReasoningEffort,
  RequestBuildErrorCode,
} from '@parser3-apus/llm-contract';

export type CoreOperation = 'chat' | 'fim' | 'models';

export type RequestClass =
  | 'inline_auto'
  | 'inline_manual'
  | 'docs_fix'
  | 'chat_cold_start'
  | 'discovery_local'
  | 'models_remote'
  | 'test_connection';

export type ProviderAuthMode = 'none' | 'optional' | 'required';

export type ModelsParser = 'ollama' | 'openai';

export interface ProviderPaths {
  readonly chat: string;
  readonly fim?: string;
  readonly models: string;
}

export interface ProviderDescriptor {
  readonly connectionId?: string;
  readonly protocol: ProviderProtocol;
  readonly preset?: ProviderPreset;
  readonly serviceBase: string;
  readonly origin: string;
  readonly basePath: string;
  readonly isLoopback: boolean;
  readonly auth: ProviderAuthMode;
  readonly paths: ProviderPaths;
  readonly capabilities: Readonly<ConnectionCapabilities>;
  readonly fimAdapters: readonly FimMode[];
  readonly modelsParser: ModelsParser;
  readonly localOnly: boolean;
  readonly allowBasePathOverride: boolean;
  readonly model?: string;
  readonly fimMode?: FimMode;
  readonly reasoningEffort?: ReasoningEffort;
}

export interface LlmError {
  readonly kind: LlmErrorKind;
  readonly subkind?: LlmErrorSubkind;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
}

export type BuildErrorCode = RequestBuildErrorCode;

export type Auth = { readonly kind: 'none' } | { readonly kind: 'bearer'; readonly key: string };

export interface ModelEntry {
  readonly id: string;
}

export const MAX_REQUEST_BODY_BYTES = 1024 * 1024;

export interface LlmUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
}
