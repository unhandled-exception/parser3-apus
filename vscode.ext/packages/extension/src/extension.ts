import * as cp from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
} from 'vscode-languageclient/node';
import { ClientLifecycle } from './clientLifecycle';
import { createVscodeLlmGateway } from './llm/gateway/vscodeAdapter';
import type { LlmGateway } from './llm/gateway';
import {
  chooseLlmModelWizard,
  configureLlmWizard,
  createLlmUiController,
} from './llm/ui';
import { createEditPipeline } from './llm/pipeline';
import { createVscodePipelineHost } from './llm/pipeline/vscodePipelineHost';
import type { EditPipeline } from './llm/pipeline';
import { registerInlineProvider } from './llm/inline/provider/vscodeInlineAdapter';
import { registerDocsFeature } from './llm/docs';
import { createVscodeDocsActionHost } from './llm/docs/vscodeDocsActionHost';
import type { DisposableLike } from './llm/ui/types';
import { createVscodeUiHost } from './llm/ui/vscodeUiHost';
import type { LlmUiRuntime } from './llm/ui';
import { configurationChangeEffects } from './configChanges';
import { applyCommentAwareIndent, IndentMode } from './indent';
import {
  buildServerInvocation,
  ServerInvocation,
  spawnServerProcess,
  stopServerProcess,
  terminateServerProcess,
} from './serverRuntime';
import {
  appendWorkspaceLintProgressLines,
  createWorkspaceLintStream,
  formatWorkspaceLintCancelled,
  formatWorkspaceLintDiagnosticLines,
  formatWorkspaceLintProgress,
  formatWorkspaceLintSummary,
  pluralRu,
  WORKSPACE_LINT_PROGRESS_NOTIFICATION,
  WorkspaceLintDiagnostic,
  WorkspaceLintProgress,
  WorkspaceLintResult,
} from './workspaceLint';

interface ActiveClient {
  client: LanguageClient;
  label: string;
  commandLine: string;
  process?: cp.ChildProcess;
}

let lifecycle: ClientLifecycle<ActiveClient> | undefined;
let llmGateway: LlmGateway | undefined;
let llmUiRuntime: LlmUiRuntime | undefined;
let llmPipeline: EditPipeline | undefined;
let llmInline: DisposableLike | undefined;
let llmDocs: DisposableLike | undefined;
let llmClientGeneration = 0;
const llmClientListeners = new Set<() => void>();

function notifyLlmClientChanged(): void {
  for (const listener of [...llmClientListeners]) {
    try {
      listener();
    } catch {
      // Ошибка слушателя не должна ломать lifecycle.
    }
  }
}

function subscribeLlmClientChange(listener: () => void): { dispose(): void } {
  llmClientListeners.add(listener);
  return { dispose: () => llmClientListeners.delete(listener) };
}
let output: vscode.OutputChannel;
let extensionContext: vscode.ExtensionContext;
const outputLog: string[] = [];

export interface Parser3ApusExtensionApi {
  getOutputText(): string;
}

function getConfig(uri?: vscode.Uri): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('parser3-apus', uri);
}

function serverConfig(): { enabled: boolean; serverPath: string | null } {
  const config = getConfig();
  return {
    enabled: config.get<boolean>('server.enabled', true),
    serverPath: config.get<string | null>('server.path', null),
  };
}

function bundledServerPath(): string {
  return extensionContext.asAbsolutePath(path.join('dist', 'server.js'));
}

const DIAGNOSTIC_RULE_IDS = [
  'undefined-local',
  'implicit-self-field',
  'missing-locals',
  'invalid-partial-option',
  'option-key',
  'untainted-json-html',
  'call-vs-construct',
  'method-doc-marker',
  'method-doc-args',
  'nolint-directive',
] as const;

function diagnosticRuleSettings(): Record<string, string> {
  const config = getConfig();
  const rules: Record<string, string> = {};
  for (const id of DIAGNOSTIC_RULE_IDS) {
    rules[id] = config.get<string>(`diagnostics.${id}`, 'warning');
  }
  return rules;
}

function languageClientOptions(): LanguageClientOptions {
  return {
    documentSelector: [
      { scheme: 'file', language: 'parser3' },
      { scheme: 'untitled', language: 'parser3' },
    ],
    initializationOptions: {
      diagnostics: { rules: diagnosticRuleSettings() },
    },
    outputChannel: output,
    traceOutputChannel: output,
  };
}

function serverInvocation(args: string[]): ServerInvocation {
  const config = serverConfig();
  return buildServerInvocation(args, {
    serverPath: config.serverPath,
    bundledServerPath: bundledServerPath(),
    execPath: process.execPath,
    env: process.env,
    electronVersion: process.versions.electron,
  });
}

function createClientLifecycle(): ClientLifecycle<ActiveClient> {
  return new ClientLifecycle<ActiveClient>({
    create: () => {
      const invocation = serverInvocation(['--stdio']);
      let child: cp.ChildProcess | undefined;
      const serverOptions: ServerOptions = () => {
        const spawned = spawnServerProcess(invocation);
        child = spawned.child;
        return spawned.ready;
      };
      const client = new LanguageClient(
        'parser3-apus',
        'Parser3 APUS',
        serverOptions,
        languageClientOptions(),
      );
      return {
        client,
        label: invocation.label,
        commandLine: invocation.displayCommand,
        get process() {
          return child;
        },
      };
    },
    start: async (active) => {
      try {
        await active.client.start();
      } catch (err) {
        terminateServerProcess(active.process);
        throw new Error(`${(err as Error).message} (${active.commandLine})`);
      }
    },
    stop: async (active) => {
      await stopServerProcess({
        client: active.client,
        child: active.process,
        commandLine: active.commandLine,
        log: (line) => output.appendLine(line),
      });
    },
    onStarted: ({ label }) => {
      llmClientGeneration += 1;
      notifyLlmClientChanged();
      output.appendLine(`[info] language server started (${label})`);
    },
    onStopped: () => {
      llmClientGeneration += 1;
      notifyLlmClientChanged();
    },
    onStartError: (err) => {
      output.appendLine(`[error] failed to start language server: ${(err as Error).message}`);
      void vscode.window.showErrorMessage(
        `Parser3 APUS: failed to start language server: ${(err as Error).message}`,
      );
    },
    onStopError: (err) => {
      output.appendLine(`[warn] error stopping language server: ${(err as Error).message}`);
    },
  });
}

async function startClient(): Promise<void> {
  const config = serverConfig();
  if (!config.enabled) {
    output.appendLine('[info] Parser3 APUS language server is disabled (parser3-apus.server.enabled = false)');
    return;
  }
  if (!lifecycle) return;
  await lifecycle.start();
}

async function stopClient(): Promise<void> {
  await lifecycle?.stop();
}

async function restartClient(): Promise<void> {
  if (!lifecycle) return;
  const config = serverConfig();
  if (!config.enabled) {
    await lifecycle.stop();
    output.appendLine('[info] Parser3 APUS language server is disabled (parser3-apus.server.enabled = false)');
    return;
  }
  await lifecycle.restart();
}

function validateCatalog(): Promise<boolean> {
  return new Promise((resolve) => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) {
      output.appendLine('Parser3 APUS: Validate Catalog: no workspace folder');
      void vscode.window.showInformationMessage('Parser3 APUS: no workspace folder to validate.');
      resolve(true);
      return;
    }
    let remaining = folders.length;
    let allOk = true;
    for (const folder of folders) {
      output.appendLine(`> Validate Catalog: ${folder.uri.fsPath}`);
      const invocation = serverInvocation([
        'validate-catalog',
        '--workspace',
        folder.uri.fsPath,
      ]);
      let stdout = '';
      let stderr = '';
      let child: cp.ChildProcess;
      try {
        child = cp.spawn(invocation.command, invocation.args, {
          env: invocation.env,
          cwd: folder.uri.fsPath,
        });
      } catch (err) {
        allOk = false;
        output.appendLine(`[error] ${(err as Error).message}`);
        remaining--;
        if (remaining === 0) finish();
        continue;
      }
      child.stdout?.on('data', (data) => {
        const text = String(data);
        stdout += text;
        output.append(text);
      });
      child.stderr?.on('data', (data) => {
        const text = String(data);
        stderr += text;
        output.append(text);
      });
      child.on('error', (err) => {
        allOk = false;
        output.appendLine(`[error] ${err.message}`);
      });
      child.on('close', (code) => {
        if (code !== 0) allOk = false;
        if (stderr && !stdout) output.appendLine(stderr);
        remaining--;
        if (remaining === 0) finish();
      });
    }
    function finish(): void {
      if (allOk) {
        output.appendLine('Parser3 APUS: catalog validation passed.');
        void vscode.window.showInformationMessage('Parser3 APUS: catalog validation passed.');
      } else {
        output.appendLine('Parser3 APUS: catalog validation failed.');
        void vscode.window.showErrorMessage('Parser3 APUS: catalog validation failed. See Output.');
      }
      resolve(allOk);
    }
  });
}

interface LintFileResult {
  uri: string;
  relativePath: string;
  diagnostics: WorkspaceLintDiagnostic[];
}

function reportDisabledServer(): void {
  const message =
    'Parser3 APUS: языковой сервер отключён (parser3-apus.server.enabled = false).';
  output.appendLine(`[warn] ${message}`);
  void vscode.window.showErrorMessage(message);
}

async function lintWorkspaceCommand(): Promise<void> {
  const config = serverConfig();
  if (!config.enabled) {
    reportDisabledServer();
    return;
  }
  if ((vscode.workspace.workspaceFolders ?? []).length === 0) {
    const message = 'Parser3 APUS: откройте папку workspace для проверки.';
    output.appendLine(`[warn] ${message}`);
    void vscode.window.showErrorMessage(message);
    return;
  }
  await startClient();
  const active = lifecycle?.client;
  if (!active) {
    output.appendLine('[error] языковой сервер не запущен');
    return;
  }
  const stream = createWorkspaceLintStream();
  let lastProgress: WorkspaceLintProgress | undefined;
  const reportCancelled = (): void => {
    output.appendLine(`[info] ${formatWorkspaceLintCancelled(lastProgress)}`);
  };
  try {
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Parser3 APUS: проверка workspace',
        cancellable: true,
      },
      (progress, token) => {
        const subscription = active.client.onNotification(
          WORKSPACE_LINT_PROGRESS_NOTIFICATION,
          (update: WorkspaceLintProgress) => {
            lastProgress = update;
            progress.report({ message: formatWorkspaceLintProgress(update) });
            const lines = appendWorkspaceLintProgressLines(stream, update);
            if (lines.length > 0) output.appendLine(lines.join('\n'));
          },
        );
        return active.client
          .sendRequest<WorkspaceLintResult>('parser3-apus/lintWorkspace', {}, token)
          .finally(() => subscription.dispose());
      },
    );
    if (result.cancelled) {
      reportCancelled();
      return;
    }
    if (result.summary.checkedFiles === 0) {
      const message = 'Файлы Parser3 в workspace не найдены';
      output.appendLine(`[info] ${message}`);
      void vscode.window.showInformationMessage(message);
      return;
    }
    const remainingLines = appendWorkspaceLintProgressLines(stream, result);
    if (remainingLines.length > 0) output.appendLine(remainingLines.join('\n'));
    if (stream.printedLines === 0) {
      output.appendLine('Проблем не найдено.');
    }
    const summary = result.summary;
    const summaryMessage = formatWorkspaceLintSummary(summary);
    const checked = `${summary.checkedFiles} ${pluralRu(
      summary.checkedFiles,
      'файл',
      'файла',
      'файлов',
    )}`;
    output.appendLine(`Итог: ${summaryMessage} (проверено ${checked})`);
    void vscode.window
      .showInformationMessage(summaryMessage, 'Открыть Problems', 'Очистить результаты')
      .then((action) => {
        if (action === 'Открыть Problems') {
          void vscode.commands.executeCommand('workbench.actions.view.problems');
        } else if (action === 'Очистить результаты') {
          void clearLintDiagnosticsCommand();
        }
      });
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    if (/cancel/i.test(message)) {
      reportCancelled();
      return;
    }
    output.appendLine(`[error] проверка workspace не удалась: ${message}`);
    void vscode.window.showErrorMessage(
      `Parser3 APUS: проверка workspace не удалась: ${message}`,
    );
  }
}

async function lintFileCommand(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== 'parser3') {
    const message = 'Parser3 APUS: откройте файл Parser3 для проверки.';
    output.appendLine(`[warn] ${message}`);
    void vscode.window.showErrorMessage(message);
    return;
  }
  if (!serverConfig().enabled) {
    reportDisabledServer();
    return;
  }
  await startClient();
  const active = lifecycle?.client;
  if (!active) {
    output.appendLine('[error] языковой сервер не запущен');
    return;
  }
  try {
    const result = await active.client.sendRequest<LintFileResult | null>(
      'parser3-apus/lintFile',
      { uri: editor.document.uri.toString() },
    );
    if (!result) {
      output.appendLine('[warn] файл Parser3 не найден в индексе');
      return;
    }
    const diagnostics = formatWorkspaceLintDiagnosticLines(
      result.relativePath,
      result.diagnostics,
    );
    output.appendLine(`> ${result.relativePath}`);
    output.appendLine(diagnostics.length > 0 ? diagnostics.join('\n') : 'Проблем не найдено.');
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    output.appendLine(`[error] проверка файла не удалась: ${message}`);
    void vscode.window.showErrorMessage(
      `Parser3 APUS: проверка файла не удалась: ${message}`,
    );
  }
}

async function clearLintDiagnosticsCommand(): Promise<void> {
  if (!serverConfig().enabled) return;
  await startClient();
  const active = lifecycle?.client;
  if (!active) return;
  try {
    const result = await active.client.sendRequest<{ cleared: number }>(
      'parser3-apus/clearLintDiagnostics',
      {},
    );
    output.appendLine(
      result.cleared > 0
        ? `[info] результаты проверки очищены (${result.cleared})`
        : '[info] результатов проверки нет',
    );
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    output.appendLine(`[error] не удалось очистить результаты проверки: ${message}`);
  }
}

const REFACTOR_IDENTIFIER_RE =
  /^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*$/;

interface RefactorRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

interface RefactorTarget {
  uri?: unknown;
  range?: {
    start?: { line?: unknown; character?: unknown };
    end?: { line?: unknown; character?: unknown };
  };
}

function validRefactorRange(range: RefactorRange): boolean {
  return (
    range.start.line >= 0 &&
    range.start.character >= 0 &&
    range.end.line >= 0 &&
    range.end.character >= 0 &&
    (range.start.line < range.end.line ||
      (range.start.line === range.end.line &&
        range.start.character < range.end.character))
  );
}

function targetRange(uri: string, target: unknown): RefactorRange | undefined {
  if (!target || typeof target !== 'object') return undefined;
  const candidate = target as RefactorTarget;
  if (candidate.uri !== uri || !candidate.range) return undefined;
  const start = candidate.range.start;
  const end = candidate.range.end;
  if (
    !start ||
    !end ||
    typeof start.line !== 'number' ||
    typeof start.character !== 'number' ||
    typeof end.line !== 'number' ||
    typeof end.character !== 'number'
  ) {
    return undefined;
  }
  const range = {
    start: { line: start.line, character: start.character },
    end: { line: end.line, character: end.character },
  };
  return validRefactorRange(range) ? range : undefined;
}

async function runRefactorCommand(
  kind: 'extractMethod' | 'introduceVariable',
  target?: unknown,
): Promise<void> {
  if (!serverConfig().enabled) {
    reportDisabledServer();
    return;
  }
  const editor = vscode.window.activeTextEditor;
  if (
    !editor ||
    editor.document.languageId !== 'parser3' ||
    !editor.document.uri.path.toLowerCase().endsWith('.p')
  ) {
    const message = 'Parser3 APUS: откройте .p-файл Parser3 для рефакторинга.';
    output.appendLine(`[warn] ${message}`);
    void vscode.window.showErrorMessage(message);
    return;
  }
  const uri = editor.document.uri.toString();
  let range = targetRange(uri, target);
  if (!range) {
    const selection = editor.selection;
    range = {
      start: { line: selection.start.line, character: selection.start.character },
      end: { line: selection.end.line, character: selection.end.character },
    };
    if (!validRefactorRange(range)) {
      const message = 'Parser3 APUS: выделите фрагмент кода для рефакторинга.';
      output.appendLine(`[warn] ${message}`);
      void vscode.window.showErrorMessage(message);
      return;
    }
  }
  const name = await vscode.window.showInputBox({
    prompt: kind === 'extractMethod' ? 'Имя нового метода' : 'Имя новой переменной',
    validateInput: (value) =>
      REFACTOR_IDENTIFIER_RE.test(value)
        ? undefined
        : 'Недопустимое имя идентификатора Parser3',
  });
  if (name === undefined) return;
  await startClient();
  const active = lifecycle?.client;
  if (!active) {
    output.appendLine('[error] языковой сервер не запущен');
    return;
  }
  try {
    const result = await active.client.sendRequest<{
      applied: boolean;
      error?: string;
      notice?: string;
    }>('parser3-apus/refactor', { uri, range, newName: name, kind });
    if (!result?.applied) {
      const message = result?.error ?? 'не удалось выполнить рефакторинг';
      output.appendLine(`[warn] ${message}`);
      void vscode.window.showErrorMessage(`Parser3 APUS: ${message}`);
      return;
    }
    if (result.notice) {
      output.appendLine(`[info] ${result.notice}`);
      void vscode.window.showWarningMessage(result.notice);
    }
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    output.appendLine(`[error] рефакторинг не удался: ${message}`);
    void vscode.window.showErrorMessage(`Parser3 APUS: рефакторинг не удался: ${message}`);
  }
}

async function runCommentAwareIndent(mode: IndentMode): Promise<void> {
  const standardCommand =
    mode === 'indent' ? 'editor.action.indentLines' : 'editor.action.outdentLines';
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== 'parser3') {
    await vscode.commands.executeCommand(standardCommand);
    return;
  }
  const config = getConfig(editor.document.uri);
  if (!config.get<boolean>('indent.commentAware', true)) {
    await vscode.commands.executeCommand(standardCommand);
    return;
  }
  const selections = editor.selections;
  if (selections.length === 0) {
    await vscode.commands.executeCommand(standardCommand);
    return;
  }
  const lineNumbers = new Set<number>();
  for (const sel of selections) {
    let endLine = sel.end.line;
    if (sel.end.character === 0 && endLine > sel.start.line) endLine--;
    for (let line = sel.start.line; line <= endLine; line++) lineNumbers.add(line);
  }
  if (lineNumbers.size === 0) {
    await vscode.commands.executeCommand(standardCommand);
    return;
  }
  const sortedLines = [...lineNumbers].sort((a, b) => a - b);
  const document = editor.document;
  const oldTexts = sortedLines.map((line) => document.lineAt(line).text);
  const tabSize = Number(editor.options.tabSize ?? 4);
  const insertSpaces = editor.options.insertSpaces !== false;
  const newTexts = applyCommentAwareIndent(oldTexts, mode, tabSize, insertSpaces);
  const edit = new vscode.WorkspaceEdit();
  let changed = false;
  for (let i = 0; i < sortedLines.length; i++) {
    if (newTexts[i] === oldTexts[i]) continue;
    changed = true;
    const line = sortedLines[i];
    const lineRange = document.lineAt(line).range;
    edit.replace(
      document.uri,
      new vscode.Range(lineRange.start, lineRange.end),
      newTexts[i],
    );
  }
  if (changed) {
    await vscode.workspace.applyEdit(edit);
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<Parser3ApusExtensionApi> {
  extensionContext = context;
  output = vscode.window.createOutputChannel('Parser3 APUS');
  const originalAppend = output.append.bind(output);
  const originalAppendLine = output.appendLine.bind(output);
  (output as unknown as { append: (value: string) => void }).append = (value: string) => {
    outputLog.push(value);
    originalAppend(value);
  };
  (output as unknown as { appendLine: (value: string) => void }).appendLine = (value: string) => {
    outputLog.push(value + '\n');
    originalAppendLine(value);
  };
  context.subscriptions.push(output);
  lifecycle = createClientLifecycle();
  llmGateway = createVscodeLlmGateway(context);
  llmUiRuntime = createLlmUiController({
    gateway: llmGateway,
    host: createVscodeUiHost(),
    hooks: {
      configureLlm: configureLlmWizard,
      chooseModel: chooseLlmModelWizard,
    },
  });
  const uiRuntime = llmUiRuntime;
  llmPipeline = createEditPipeline({
    gateway: llmGateway,
    notifier: uiRuntime.notifier,
    showStaticMessage: (kind, code, actions) =>
      uiRuntime.showStaticMessage(kind, code, actions),
    host: createVscodePipelineHost({
      getActiveClient: () => {
        if (!serverConfig().enabled) return undefined;
        const active = lifecycle?.client;
        if (!active) return undefined;
        return { client: active.client, generation: llmClientGeneration };
      },
      onDidChangeClient: subscribeLlmClientChange,
    }),
  });
  llmDocs = registerDocsFeature({
    pipeline: llmPipeline,
    runtime: uiRuntime,
    host: createVscodeDocsActionHost({
      pipeline: llmPipeline,
      runtime: uiRuntime,
    }),
  });
  llmInline = registerInlineProvider({
    gateway: llmGateway,
    runtime: uiRuntime,
    getActiveClient: () => {
      if (!serverConfig().enabled) return undefined;
      const active = lifecycle?.client;
      if (!active) return undefined;
      return { client: active.client, generation: llmClientGeneration };
    },
    onDidChangeClient: subscribeLlmClientChange,
  });
  context.subscriptions.push({
    dispose: () => {
      llmInline?.dispose();
      llmInline = undefined;
      llmDocs?.dispose();
      llmDocs = undefined;
      llmUiRuntime?.dispose();
      llmUiRuntime = undefined;
      llmPipeline?.dispose();
      llmPipeline = undefined;
      llmGateway?.dispose();
      llmGateway = undefined;
    },
  });

  context.subscriptions.push(
    vscode.commands.registerCommand('parser3-apus.restartServer', async () => {
      output.appendLine('[info] restarting language server');
      await restartClient();
    }),
    vscode.commands.registerCommand('parser3-apus.validateCatalog', async () => {
      await validateCatalog();
    }),
    vscode.commands.registerCommand('parser3-apus.lintWorkspace', async () => {
      await lintWorkspaceCommand();
    }),
    vscode.commands.registerCommand('parser3-apus.lintFile', async () => {
      await lintFileCommand();
    }),
    vscode.commands.registerCommand('parser3-apus.clearLintDiagnostics', async () => {
      await clearLintDiagnosticsCommand();
    }),
    vscode.commands.registerCommand(
      'parser3-apus.extractMethod',
      async (target?: unknown) => {
        await runRefactorCommand('extractMethod', target);
      },
    ),
    vscode.commands.registerCommand(
      'parser3-apus.introduceVariable',
      async (target?: unknown) => {
        await runRefactorCommand('introduceVariable', target);
      },
    ),
    vscode.commands.registerCommand('parser3-apus.indentCommentAware', async () => {
      await runCommentAwareIndent('indent');
    }),
    vscode.commands.registerCommand('parser3-apus.outdentCommentAware', async () => {
      await runCommentAwareIndent('outdent');
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      const effects = configurationChangeEffects((section) =>
        event.affectsConfiguration(section),
      );
      // Изменение parser3-apus.trace.server vscode-languageclient применяет через setTrace сам.
      if (effects.restartServer) {
        await restartClient();
      }
      if (effects.updateDiagnostics) {
        const active = lifecycle?.client;
        if (active) {
          await active.client.sendNotification('workspace/didChangeConfiguration', {
            settings: { diagnostics: { rules: diagnosticRuleSettings() } },
          });
        }
      }
    }),
    vscode.workspace.onDidOpenTextDocument(async (doc) => {
      if (doc.languageId === 'parser3') {
        await startClient();
      }
    }),
  );

  const hasParser3Doc = vscode.workspace.textDocuments.some((d) => d.languageId === 'parser3');
  if (hasParser3Doc) {
    await startClient();
  }
  return {
    getOutputText: () => outputLog.join(''),
  };
}

export async function deactivate(): Promise<void> {
  llmInline?.dispose();
  llmInline = undefined;
  llmDocs?.dispose();
  llmDocs = undefined;
  llmUiRuntime?.dispose();
  llmUiRuntime = undefined;
  llmPipeline?.dispose();
  llmPipeline = undefined;
  llmGateway?.dispose();
  llmGateway = undefined;
  await stopClient();
}
