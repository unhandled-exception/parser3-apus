import * as crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import * as vscode from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';
import type { DisposableLike } from '../ui/types';
import type {
  ActivePipelineClient,
  OpenPipelineDocument,
  PipelineCancellationToken,
  PipelineHost,
  PipelineMessageOptions,
  PipelinePreviewDiff,
  PipelineProgress,
  PipelineProgressOptions,
  PipelineQuickPickItem,
  PipelineQuickPickOptions,
  PipelineRequestOptions,
  PipelineTextEdit,
} from './types';

const PREVIEW_SCHEME = 'parser3-apus-llm-preview';

export interface VscodePipelineClient {
  readonly client: LanguageClient;
  readonly generation: number;
}

export interface VscodePipelineHostOptions {
  readonly getActiveClient: () => VscodePipelineClient | undefined;
}

function llmCapabilitiesOf(client: LanguageClient): unknown {
  const capabilities = client.initializeResult?.capabilities as
    | { experimental?: { parser3ApusLlm?: unknown } }
    | undefined;
  return capabilities?.experimental?.parser3ApusLlm;
}

function toRange(range: { start: { line: number; character: number }; end: { line: number; character: number } }): vscode.Range {
  return new vscode.Range(
    range.start.line,
    range.start.character,
    range.end.line,
    range.end.character,
  );
}

function sessionIdFromPreviewUri(uri: vscode.Uri): string | undefined {
  if (uri.scheme !== PREVIEW_SCHEME) return undefined;
  const parts = uri.path.split('/').filter((part) => part.length > 0);
  if (parts.length < 2) return undefined;
  return /^[A-Za-z0-9_-]{1,128}$/.test(parts[0]!) ? parts[0] : undefined;
}

export function createVscodePipelineHost(
  options: VscodePipelineHostOptions,
): PipelineHost {
  let provider: ((uri: string) => string) | undefined;
  let providerDisposable: vscode.Disposable | undefined;
  const previewContents = new Map<string, string>();
  const documentWrappers = new WeakMap<vscode.TextDocument, OpenPipelineDocument>();

  const wrapDocument = (document: vscode.TextDocument): OpenPipelineDocument => {
    const existing = documentWrappers.get(document);
    if (existing) return existing;
    const instance = {};
    const wrapper: OpenPipelineDocument = {
      uri: document.uri.toString(),
      instance,
      get version() {
        return document.version;
      },
      getText: () => document.getText(),
    };
    documentWrappers.set(document, wrapper);
    return wrapper;
  };

  const host: PipelineHost = {
    withProgress<T>(
      progressOptions: PipelineProgressOptions,
      task: (progress: PipelineProgress, token: PipelineCancellationToken) => Promise<T>,
    ): Promise<T> {
      return Promise.resolve(vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: progressOptions.title,
          cancellable: progressOptions.cancellable,
        },
        (progress, token) =>
          task(
            {
              report: (value) => progress.report(value),
            },
            token as unknown as PipelineCancellationToken,
          ),
      ));
    },
    registerPreviewProvider(nextProvider: (uri: string) => string): DisposableLike {
      provider = nextProvider;
      if (!providerDisposable) {
        providerDisposable = vscode.workspace.registerTextDocumentContentProvider(
          PREVIEW_SCHEME,
          {
            provideTextDocumentContent: (uri) => {
              const key = uri.toString();
              return provider?.(key) ?? previewContents.get(key) ?? '';
            },
          },
        );
      }
      return {
        dispose: () => {
          if (provider === nextProvider) provider = undefined;
          providerDisposable?.dispose();
          providerDisposable = undefined;
        },
      };
    },
    setPreviewContent(uri: string, content: string): void {
      previewContents.set(uri, content);
    },
    clearPreviewContent(uri: string): void {
      previewContents.delete(uri);
    },
    async openPreviewDiff(preview: PipelinePreviewDiff): Promise<void> {
      await vscode.commands.executeCommand(
        'vscode.diff',
        vscode.Uri.parse(preview.originalUri),
        vscode.Uri.parse(preview.previewUri),
        preview.title,
        { preview: true, preserveFocus: false },
      );
    },
    async closePreview(preview: PipelinePreviewDiff): Promise<void> {
      const target = vscode.Uri.parse(preview.previewUri).toString();
      for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
          const input = tab.input;
          if (
            input instanceof vscode.TabInputTextDiff &&
            (input.modified.toString() === target || input.original.toString() === target)
          ) {
            await vscode.window.tabGroups.close(tab);
            return;
          }
        }
      }
    },
    getOpenDocument(uri: string): OpenPipelineDocument | undefined {
      const document = vscode.workspace.textDocuments.find(
        (candidate) => candidate.uri.toString() === uri,
      );
      return document ? wrapDocument(document) : undefined;
    },
    applyEdit(edit: PipelineTextEdit): Promise<boolean> {
      const workspaceEdit = new vscode.WorkspaceEdit();
      workspaceEdit.replace(
        vscode.Uri.parse(edit.uri),
        toRange(edit.range),
        edit.newText,
      );
      return Promise.resolve(vscode.workspace.applyEdit(workspaceEdit));
    },
    async showMessage(
      kind: 'info' | 'warning' | 'error',
      message: string,
      messageOptions: PipelineMessageOptions = {},
    ): Promise<string | undefined> {
      const actions = messageOptions.actions ?? [];
      const labels = actions.map((action) => action.label);
      const options: vscode.MessageOptions = messageOptions.modal ? { modal: true } : {};
      let selected: string | undefined;
      if (kind === 'warning') {
        selected = await vscode.window.showWarningMessage(message, options, ...labels);
      } else if (kind === 'error') {
        selected = await vscode.window.showErrorMessage(message, options, ...labels);
      } else {
        selected = await vscode.window.showInformationMessage(message, options, ...labels);
      }
      if (!selected) return undefined;
      return actions.find((action) => action.label === selected)?.id;
    },
    async showQuickPick<T>(
      items: readonly PipelineQuickPickItem<T>[],
      quickPickOptions: PipelineQuickPickOptions = {},
    ): Promise<T | undefined> {
      const selected = await vscode.window.showQuickPick(
        items.map((item) => ({
          label: item.label,
          ...(item.description !== undefined ? { description: item.description } : {}),
          value: item.value,
        })),
        {
          ...(quickPickOptions.title !== undefined ? { title: quickPickOptions.title } : {}),
          ...(quickPickOptions.placeHolder !== undefined
            ? { placeHolder: quickPickOptions.placeHolder }
            : {}),
        },
      );
      return selected?.value;
    },
    executeCommand(commandId: string): Promise<unknown> {
      return Promise.resolve(vscode.commands.executeCommand(commandId));
    },
    registerCommand(
      commandId: string,
      handler: (...args: unknown[]) => unknown,
    ): DisposableLike {
      return vscode.commands.registerCommand(commandId, handler);
    },
    setContext(key: string, value: unknown): void {
      void vscode.commands.executeCommand('setContext', key, value);
    },
    onDidChangeDocument(listener: (uri: string) => void): DisposableLike {
      return vscode.workspace.onDidChangeTextDocument((event) => {
        listener(event.document.uri.toString());
      });
    },
    onDidCloseDocument(listener: (uri: string) => void): DisposableLike {
      return vscode.workspace.onDidCloseTextDocument((document) => {
        listener(document.uri.toString());
      });
    },
    onDidClosePreviewTab(listener: (sessionId: string) => void): DisposableLike {
      return vscode.window.tabGroups.onDidChangeTabs((event) => {
        for (const tab of event.closed) {
          const input = tab.input;
          if (!(input instanceof vscode.TabInputTextDiff)) continue;
          const sessionId = sessionIdFromPreviewUri(input.modified);
          if (sessionId) listener(sessionId);
        }
      });
    },
    getActiveClient(): ActivePipelineClient | undefined {
      const active = options.getActiveClient();
      if (!active) return undefined;
      return {
        generation: active.generation,
        capabilities: llmCapabilitiesOf(active.client),
      };
    },
    async requestLsp(
      method: string,
      params: Record<string, unknown>,
      requestOptions: PipelineRequestOptions,
    ): Promise<unknown> {
      const active = options.getActiveClient();
      if (!active) throw new Error('LLM language client is unavailable');
      const cts = new vscode.CancellationTokenSource();
      const subscribe = (token: PipelineCancellationToken): DisposableLike => {
        if (token.isCancellationRequested) {
          cts.cancel();
          return { dispose: () => undefined };
        }
        return token.onCancellationRequested(() => cts.cancel());
      };
      const subscription = subscribe(requestOptions.token);
      try {
        return await active.client.sendRequest<unknown>(method, params, cts.token);
      } finally {
        subscription.dispose();
        cts.dispose();
      }
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    now: () => performance.now(),
    cryptoRandomId: () => crypto.randomBytes(16).toString('hex'),
  };
  return host;
}
