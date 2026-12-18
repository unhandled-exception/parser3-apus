import * as vscode from 'vscode';
import { DEBUG_TYPE } from './config';
import { Parser3DebugConfigurationProvider } from './configProvider';
import { Parser3DebugAdapter } from './debugAdapter';

function activeParser3File(): string | undefined {
  const editor = vscode.window.activeTextEditor;
  if (
    editor &&
    editor.document.languageId === 'parser3' &&
    editor.document.uri.scheme === 'file'
  ) {
    return editor.document.uri.fsPath;
  }
  return undefined;
}

export function registerDebugger(
  context: vscode.ExtensionContext,
): void {
  const provider = new Parser3DebugConfigurationProvider();
  const factory: vscode.DebugAdapterDescriptorFactory = {
    createDebugAdapterDescriptor(
      session: vscode.DebugSession,
    ): vscode.ProviderResult<vscode.DebugAdapterDescriptor> {
      const workspaceFolder =
        session.workspaceFolder?.uri.fsPath ??
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const settingPath = vscode.workspace
        .getConfiguration('parser3-apus', session.workspaceFolder?.uri)
        .get<string | null>('debugger.path', null);
      const adapter = new Parser3DebugAdapter({
        settingPath,
        workspaceFolder,
        activeFile: activeParser3File(),
        parentEnv: process.env,
        defaultCwd: workspaceFolder ?? process.cwd(),
      });
      return new vscode.DebugAdapterInlineImplementation(adapter);
    },
  };

  context.subscriptions.push(
    vscode.debug.registerDebugConfigurationProvider(DEBUG_TYPE, provider),
    vscode.debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, factory),
  );
}
