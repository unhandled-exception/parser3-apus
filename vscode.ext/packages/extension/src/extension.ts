import * as cp from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
} from 'vscode-languageclient/node';
import { ClientLifecycle } from './clientLifecycle';
import { configurationChangeEffects } from './configChanges';
import { applyCommentAwareIndent, IndentMode } from './indent';
import {
  buildServerInvocation,
  ServerInvocation,
  spawnServerProcess,
  terminateServerProcess,
  waitForProcessExit,
} from './serverRuntime';

interface ActiveClient {
  client: LanguageClient;
  label: string;
  commandLine: string;
  process?: cp.ChildProcess;
}

let lifecycle: ClientLifecycle<ActiveClient> | undefined;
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
  'option-key',
  'untainted-json-html',
  'call-vs-construct',
  'method-doc-marker',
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
      let stopError: unknown;
      try {
        await active.client.stop();
      } catch (err) {
        stopError = err;
      }
      const exited = await waitForProcessExit(active.process, stopError ? 0 : 1000);
      if (!exited && terminateServerProcess(active.process)) {
        output.appendLine(
          `[warn] language server process killed after stop timeout (${active.commandLine})`,
        );
      }
      try {
        await active.client.dispose();
      } catch {
        // Клиент уже остановлен или недоступен.
      }
      if (stopError) {
        throw new Error(`${(stopError as Error).message} (${active.commandLine})`);
      }
    },
    onStarted: ({ label }) => {
      output.appendLine(`[info] language server started (${label})`);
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

interface WorkspaceLintDiagnostic {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
}

interface LintFileResult {
  uri: string;
  relativePath: string;
  diagnostics: WorkspaceLintDiagnostic[];
}

interface WorkspaceLintResult {
  cancelled: boolean;
  folders: Array<{
    root: string;
    files: Array<{
      uri: string;
      relativePath: string;
      diagnostics: WorkspaceLintDiagnostic[];
    }>;
  }>;
  summary: {
    checkedFiles: number;
    problemFiles: number;
    problems: number;
    errors: number;
    warnings: number;
    informations: number;
  };
}

function pluralRu(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

function lintSummaryMessage(summary: WorkspaceLintResult['summary']): string {
  const problems = `${summary.problems} ${pluralRu(summary.problems, 'проблема', 'проблемы', 'проблем')}`;
  const files = `в\u00a0${summary.problemFiles} ${pluralRu(
    summary.problemFiles,
    'файле',
    'файлах',
    'файлах',
  )}`;
  const errors = `${summary.errors} ${pluralRu(summary.errors, 'ошибка', 'ошибки', 'ошибок')}`;
  const warnings = `${summary.warnings} ${pluralRu(summary.warnings, 'предупреждение', 'предупреждения', 'предупреждений')}`;
  const informations = `${summary.informations} ${pluralRu(
    summary.informations,
    'информационное сообщение',
    'информационных сообщения',
    'информационных сообщений',
  )}`;
  return `${problems} ${files}: ${errors}, ${warnings}, ${informations}`;
}

function formatDiagnosticLines(
  filePath: string,
  diagnostics: WorkspaceLintDiagnostic[],
): string[] {
  return [...diagnostics]
    .sort(
      (a, b) =>
        a.range.start.line - b.range.start.line ||
        a.range.start.character - b.range.start.character ||
        String(a.code ?? '').localeCompare(String(b.code ?? '')),
    )
    .map(
      (diagnostic) =>
        `${filePath}:${diagnostic.range.start.line + 1}:${diagnostic.range.start.character + 1} [${String(diagnostic.code ?? '')}] ${diagnostic.message}`,
    );
}

function formatWorkspaceLintOutput(result: WorkspaceLintResult): string[] {
  const lines: string[] = [];
  for (const folder of result.folders) {
    const files = folder.files.filter((file) => file.diagnostics.length > 0);
    if (files.length === 0) continue;
    lines.push(`> ${folder.root}`);
    for (const file of files) {
      lines.push(...formatDiagnosticLines(file.relativePath, file.diagnostics));
    }
  }
  return lines;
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
  try {
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Parser3 APUS: проверка workspace',
        cancellable: true,
      },
      (_progress, token) =>
        active.client.sendRequest<WorkspaceLintResult>(
          'parser3-apus/lintWorkspace',
          {},
          token,
        ),
    );
    if (result.cancelled) {
      output.appendLine('[info] проверка workspace отменена');
      return;
    }
    if (result.summary.checkedFiles === 0) {
      const message = 'Файлы Parser3 в workspace не найдены';
      output.appendLine(`[info] ${message}`);
      void vscode.window.showInformationMessage(message);
      return;
    }
    const problemLines = formatWorkspaceLintOutput(result);
    if (problemLines.length > 0) {
      output.appendLine(problemLines.join('\n'));
    } else {
      output.appendLine('Проблем не найдено.');
    }
    const summary = result.summary;
    const summaryMessage = lintSummaryMessage(summary);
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
      output.appendLine('[info] проверка workspace отменена');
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
    const diagnostics = formatDiagnosticLines(result.relativePath, result.diagnostics);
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
  await stopClient();
}
