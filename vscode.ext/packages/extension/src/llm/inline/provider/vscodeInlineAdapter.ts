import { performance } from 'node:perf_hooks';
import * as vscode from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';
import type { LlmGateway } from '../../gateway';
import type { LlmUiRuntime } from '../../ui';
import type { DisposableLike } from '../../ui/types';
import { linkInlineCancellation } from './cancellation';
import { createInlineController } from './controller';
import type {
  InlineActiveClient,
  InlineActiveEditor,
  InlineClock,
  InlineDocument,
  InlineHost,
  InlineProviderRequest,
  InlineRequestLspOptions,
  InlineCancellationToken,
} from './types';

export interface VscodeInlineClient {
  readonly client: LanguageClient;
  readonly generation: number;
}

export interface RegisterInlineProviderOptions {
  readonly gateway: LlmGateway;
  readonly runtime: Pick<LlmUiRuntime, 'notifier' | 'snooze' | 'showStaticMessage'>;
  readonly getActiveClient: () => VscodeInlineClient | undefined;
  readonly onDidChangeClient: (listener: () => void) => DisposableLike;
}

function llmCapabilitiesOf(client: LanguageClient): unknown {
  const capabilities = client.initializeResult?.capabilities as
    | { experimental?: { parser3ApusLlm?: unknown } }
    | undefined;
  return capabilities?.experimental?.parser3ApusLlm;
}

function wrapToken(token: vscode.CancellationToken): InlineCancellationToken {
  return {
    get isCancellationRequested() {
      return token.isCancellationRequested;
    },
    onCancellationRequested: (listener) => {
      const disposable = token.onCancellationRequested(listener);
      return { dispose: () => disposable.dispose() };
    },
  };
}

function toVscodeRange(range: { start: { line: number; character: number }; end: { line: number; character: number } }): vscode.Range {
  return new vscode.Range(
    range.start.line,
    range.start.character,
    range.end.line,
    range.end.character,
  );
}

export function registerInlineProvider(
  options: RegisterInlineProviderOptions,
): DisposableLike {
  const documentWrappers = new WeakMap<vscode.TextDocument, InlineDocument>();
  let latestSelectedCompletionInfo: unknown;

  const wrapDocument = (document: vscode.TextDocument): InlineDocument => {
    const existing = documentWrappers.get(document);
    if (existing) return existing;
    const instance = {};
    const wrapper: InlineDocument = {
      uri: document.uri.toString(),
      instance,
      isUntitled: document.uri.scheme === 'untitled',
      get version() {
        return document.version;
      },
    };
    documentWrappers.set(document, wrapper);
    return wrapper;
  };

  const clock: InlineClock = {
    now: () => performance.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  };

  const host: InlineHost = {
    getActiveEditor(): InlineActiveEditor | undefined {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return undefined;
      const selection = editor.selection;
      return {
        document: wrapDocument(editor.document),
        position: { line: selection.active.line, character: selection.active.character },
        selection: {
          start: { line: selection.start.line, character: selection.start.character },
          end: { line: selection.end.line, character: selection.end.character },
        },
        eol: editor.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n',
        ...(latestSelectedCompletionInfo !== undefined
          ? { selectedCompletionInfo: latestSelectedCompletionInfo }
          : {}),
      };
    },
    onDidChangeDocument: (listener) =>
      vscode.workspace.onDidChangeTextDocument((event) => {
        listener(event.document.uri.toString());
      }),
    onDidCloseDocument: (listener) =>
      vscode.workspace.onDidCloseTextDocument((document) => {
        listener(document.uri.toString());
      }),
    onDidChangeSelection: (listener) =>
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (event.textEditor.document.languageId === 'parser3') listener();
      }),
    onDidChangeActiveEditor: (listener) =>
      vscode.window.onDidChangeActiveTextEditor(() => listener()),
    onWindowFocus: (listener) =>
      vscode.window.onDidChangeWindowState((state) => listener(state.focused)),
    getActiveClient(): InlineActiveClient | undefined {
      const active = options.getActiveClient();
      if (!active) return undefined;
      return {
        generation: active.generation,
        capabilities: llmCapabilitiesOf(active.client),
      };
    },
    onDidChangeClient: (listener) => options.onDidChangeClient(listener),
    async requestLsp(
      method: string,
      params: Record<string, unknown>,
      requestOptions: InlineRequestLspOptions,
    ): Promise<unknown> {
      const active = options.getActiveClient();
      if (!active) throw new Error('LLM language client is unavailable');
      const cts = new vscode.CancellationTokenSource();
      const subscription = linkInlineCancellation(requestOptions.token, () => cts.cancel());
      const timer = setTimeout(() => cts.cancel(), requestOptions.timeoutMs);
      try {
        return await active.client.sendRequest<unknown>(method, params, cts.token);
      } finally {
        clearTimeout(timer);
        subscription.dispose();
        cts.dispose();
      }
    },
  };

  const controller = createInlineController({
    host,
    gateway: options.gateway,
    notifier: options.runtime.notifier,
    snooze: options.runtime.snooze,
    showStaticMessage: (kind, code, actions) =>
      options.runtime.showStaticMessage(kind, code, actions),
    clock,
  });

  const provider = vscode.languages.registerInlineCompletionItemProvider(
    [
      { scheme: 'file', language: 'parser3' },
      { scheme: 'untitled', language: 'parser3' },
    ],
    {
      provideInlineCompletionItems(document, position, context, token) {
        const triggerKind =
          context.triggerKind === vscode.InlineCompletionTriggerKind.Automatic
            ? 'Automatic'
            : 'Invoke';
        latestSelectedCompletionInfo = context.selectedCompletionInfo;
        const request: InlineProviderRequest = {
          document: wrapDocument(document),
          position: { line: position.line, character: position.character },
          context: {
            triggerKind,
            ...(context.selectedCompletionInfo !== undefined
              ? { selectedCompletionInfo: context.selectedCompletionInfo }
              : {}),
          },
          token: wrapToken(token),
        };
        return controller.provideInlineCompletionItems(request).then((items) =>
          items.map(
            (item) =>
              new vscode.InlineCompletionItem(
                item.insertText,
                toVscodeRange(item.range),
              ),
          ),
        );
      },
    },
  );

  return {
    dispose: () => {
      provider.dispose();
      controller.dispose();
    },
  };
}
