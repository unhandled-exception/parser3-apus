import * as vscode from 'vscode';
import type { Position, Range } from '@parser3-apus/llm-contract';
import type {
  DocsProbeCurrent,
  DocsProbeOptions,
  EditFeatureAdapter,
  RunEditOptions,
  EditRunRequest,
  EditPipeline,
  PipelineCancellationToken,
} from '../pipeline';
import type {
  DisposableLike,
  StaticAction,
  StaticMessageCode,
  StaticMessageKind,
} from '../ui/types';
import {
  type DocsActionDocument,
  type DocsActionHost,
  type DocsCodeActionHandler,
} from './docsActionHost';
import type { DocsFeatureRuntime } from './actions';

export interface VscodeDocsActionHostOptions {
  readonly pipeline: EditPipeline;
  readonly runtime: DocsFeatureRuntime;
}

function toRange(range: { start: Position; end: Position }): vscode.Range {
  return new vscode.Range(
    range.start.line,
    range.start.character,
    range.end.line,
    range.end.character,
  );
}

function fromRange(range: vscode.Range): Range {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character },
  };
}

function wrapToken(token: vscode.CancellationToken): PipelineCancellationToken {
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

export function createVscodeDocsActionHost(
  options: VscodeDocsActionHostOptions,
): DocsActionHost {
  const documentWrappers = new WeakMap<vscode.TextDocument, DocsActionDocument>();
  const wrapDocument = (document: vscode.TextDocument): DocsActionDocument => {
    const existing = documentWrappers.get(document);
    if (existing) return existing;
    const instance = {};
    const wrapper: DocsActionDocument = {
      uri: document.uri.toString(),
      instance,
      get version() {
        return document.version;
      },
      get languageId() {
        return document.languageId;
      },
    };
    documentWrappers.set(document, wrapper);
    return wrapper;
  };

  const providerSelector = [
    { scheme: 'file', language: 'parser3' },
    { scheme: 'untitled', language: 'parser3' },
  ];

  return {
    getDocsGate: () => options.pipeline.getDocsGate(),
    getOpenDocument(uri) {
      const document = vscode.workspace.textDocuments.find(
        (candidate) => candidate.uri.toString() === uri,
      );
      return document ? wrapDocument(document) : undefined;
    },
    getActiveDocument() {
      const editor = vscode.window.activeTextEditor;
      return editor ? wrapDocument(editor.document) : undefined;
    },
    getSelections() {
      const editor = vscode.window.activeTextEditor;
      return editor ? editor.selections.map(fromRange) : [];
    },
    getSelection() {
      const editor = vscode.window.activeTextEditor;
      return editor ? fromRange(editor.selection) : undefined;
    },
    probeDocsTrigger(
      current: DocsProbeCurrent,
      position: Position,
      probeOptions?: DocsProbeOptions,
    ) {
      return options.pipeline.probeDocsTrigger(current, position, probeOptions);
    },
    runEdit(
      adapter: EditFeatureAdapter,
      request: EditRunRequest,
      runOptions?: RunEditOptions,
    ) {
      return options.pipeline.runEdit(adapter, request, runOptions);
    },
    registerCommand(commandId, handler): DisposableLike {
      return vscode.commands.registerCommand(commandId, handler);
    },
    registerCodeActionProvider(handler: DocsCodeActionHandler): DisposableLike {
      return vscode.languages.registerCodeActionsProvider(
        providerSelector,
        {
          async provideCodeActions(document, range, context, token) {
            const only = context.only?.value;
            const result = await handler(
              wrapDocument(document),
              fromRange(range),
              { ...(only !== undefined ? { only } : {}) },
              wrapToken(token),
            );
            return result.map((action) => {
              const codeAction = new vscode.CodeAction(
                action.title,
                vscode.CodeActionKind.Refactor,
              );
              codeAction.command = {
                title: action.command.title,
                command: action.command.command,
                arguments: action.command.arguments.map((args) => ({ ...args, position: { ...args.position } })),
              };
              return codeAction;
            });
          },
        },
        { providedCodeActionKinds: [vscode.CodeActionKind.Refactor] },
      );
    },
    showStaticMessage(
      kind: StaticMessageKind,
      code: StaticMessageCode,
      actions?: readonly StaticAction[],
    ): void {
      if (actions) options.runtime.showStaticMessage(kind, code, actions);
      else options.runtime.showStaticMessage(kind, code);
    },
    executeCommand(commandId, ...args): Promise<unknown> {
      return Promise.resolve(vscode.commands.executeCommand(commandId, ...args));
    },
    onDidChangeDocument(listener): DisposableLike {
      return vscode.workspace.onDidChangeTextDocument((event) => {
        listener(event.document.uri.toString());
      });
    },
    onDidChangeActiveEditor(listener): DisposableLike {
      return vscode.window.onDidChangeActiveTextEditor(() => listener());
    },
  };
}
