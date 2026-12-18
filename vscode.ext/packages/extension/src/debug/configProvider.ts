import * as vscode from 'vscode';
import {
  DEBUG_TYPE,
  DebugVariableContext,
  resolveDebugConfiguration,
} from './config';

export class Parser3DebugConfigurationProvider
  implements vscode.DebugConfigurationProvider
{
  resolveDebugConfiguration(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration,
  ): vscode.ProviderResult<vscode.DebugConfiguration> {
    let raw: Record<string, unknown> = { ...(config as Record<string, unknown>) };
    if (!raw.type && !raw.request && !raw.name) {
      const editor = vscode.window.activeTextEditor;
      if (
        !editor ||
        editor.document.languageId !== 'parser3' ||
        editor.document.uri.scheme !== 'file'
      ) {
        return undefined;
      }
      raw = {
        type: DEBUG_TYPE,
        request: 'launch',
        name: 'Parser3 APUS: Debug console',
        mode: 'console',
        program: '${file}',
      };
    }
    if (raw.type && raw.type !== DEBUG_TYPE) {
      return config;
    }
    return this.resolve(folder, raw);
  }

  resolveDebugConfigurationWithSubstitutedVariables(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration,
  ): vscode.ProviderResult<vscode.DebugConfiguration> {
    if (config.type && config.type !== DEBUG_TYPE) {
      return config;
    }
    return this.resolve(folder, config as Record<string, unknown>);
  }

  private resolve(
    folder: vscode.WorkspaceFolder | undefined,
    config: Record<string, unknown>,
  ): vscode.DebugConfiguration | undefined {
    try {
      const editor = vscode.window.activeTextEditor;
      const activeFile =
        editor &&
        editor.document.languageId === 'parser3' &&
        editor.document.uri.scheme === 'file'
          ? editor.document.uri.fsPath
          : undefined;
      const workspaceFolder =
        folder?.uri.fsPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const context: DebugVariableContext = {
        workspaceFolder,
        activeFile,
        env: process.env,
        defaultCwd: workspaceFolder ?? process.cwd(),
      };
      const resolved = resolveDebugConfiguration(config, context);
      return resolved as unknown as vscode.DebugConfiguration;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Parser3 APUS: ${message}`);
      return undefined;
    }
  }
}
