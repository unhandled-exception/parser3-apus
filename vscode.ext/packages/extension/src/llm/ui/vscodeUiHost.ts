import * as vscode from 'vscode';
import type {
  DisposableLike,
  InputBoxOptions,
  LanguageStatusItemHandle,
  LlmUiHost,
  MessageOptions,
  QuickPickItem,
  QuickPickOptions,
} from './types';

function mapSeverity(severity: number | undefined): vscode.LanguageStatusSeverity | undefined {
  if (severity === 2) return vscode.LanguageStatusSeverity.Error;
  if (severity === 1) return vscode.LanguageStatusSeverity.Warning;
  if (severity === 0) return vscode.LanguageStatusSeverity.Information;
  return undefined;
}

export function createVscodeUiHost(): LlmUiHost {
  return {
    registerCommand(commandId, handler): DisposableLike {
      return vscode.commands.registerCommand(commandId, handler);
    },
    executeCommand: (commandId) => Promise.resolve(vscode.commands.executeCommand(commandId)),
    setContext: async (key, value) => {
      await vscode.commands.executeCommand('setContext', key, value);
    },
    createLanguageStatusItem(id, selector): LanguageStatusItemHandle {
      const item = vscode.languages.createLanguageStatusItem(id, selector);
      return {
        get name() {
          return item.name;
        },
        set name(value: string | undefined) {
          if (value !== undefined) item.name = value;
        },
        get text() {
          return item.text;
        },
        set text(value: string) {
          item.text = value;
        },
        get detail() {
          return item.detail;
        },
        set detail(value: string | undefined) {
          item.detail = value;
        },
        get command() {
          return item.command as { title: string; command: string } | undefined;
        },
        set command(value: { title: string; command: string } | undefined) {
          item.command = value;
        },
        get severity() {
          return item.severity as unknown as number | undefined;
        },
        set severity(value: number | undefined) {
          const mapped = mapSeverity(value);
          if (mapped !== undefined) item.severity = mapped;
        },
        get accessibilityInformation() {
          return item.accessibilityInformation;
        },
        set accessibilityInformation(value) {
          item.accessibilityInformation = value;
        },
        dispose: () => item.dispose(),
      };
    },
    async showQuickPick<T>(
      items: readonly QuickPickItem<T>[],
      options: QuickPickOptions = {},
    ): Promise<T | readonly T[] | undefined> {
      const wrapped = items.map((item) => ({
        label: item.label,
        ...(item.description !== undefined ? { description: item.description } : {}),
        ...(item.detail !== undefined ? { detail: item.detail } : {}),
        ...(item.picked !== undefined ? { picked: item.picked } : {}),
        value: item.value,
      }));
      if (options.canPickMany) {
        const selected = await vscode.window.showQuickPick(wrapped, {
          title: options.title,
          placeHolder: options.placeHolder,
          canPickMany: true,
        });
        return selected ? selected.map((item) => item.value) : undefined;
      }
      const selected = await vscode.window.showQuickPick(wrapped, {
        title: options.title,
        placeHolder: options.placeHolder,
      });
      return selected ? selected.value : undefined;
    },
    showInputBox: (options: InputBoxOptions) =>
      Promise.resolve(
        vscode.window.showInputBox({
          title: options.title,
          prompt: options.prompt,
          value: options.value,
          password: options.password,
          ignoreFocusOut: options.ignoreFocusOut,
          validateInput: options.validateInput,
        }),
      ),
    showInformationMessage: (message: string, options: MessageOptions = {}) =>
      showMessage('info', message, options),
    showWarningMessage: (message: string, options: MessageOptions = {}) =>
      showMessage('warning', message, options),
    showErrorMessage: (message: string, options: MessageOptions = {}) =>
      showMessage('error', message, options),
    openSettings: async (filter: string) => {
      await vscode.commands.executeCommand('workbench.action.openSettings', filter);
    },
    onDidChangeWindowState: (listener) =>
      vscode.window.onDidChangeWindowState((state) => listener(state.focused)),
    onDidGrantWorkspaceTrust: (listener) =>
      vscode.workspace.onDidGrantWorkspaceTrust(() => listener()),
  };
}

async function showMessage(
  kind: 'info' | 'warning' | 'error',
  message: string,
  options: MessageOptions,
): Promise<string | undefined> {
  const actions = options.actions ?? [];
  const labels = actions.map((action) => action.label);
  const modalOptions: vscode.MessageOptions = {
    ...(options.modal ? { modal: true } : {}),
    ...(options.detail !== undefined ? { detail: options.detail } : {}),
  };
  const args: unknown[] = [];
  if (options.modal || options.detail !== undefined) args.push(modalOptions);
  args.push(...labels);
  let selected: string | undefined;
  if (kind === 'warning') {
    selected = await (vscode.window.showWarningMessage as (...a: unknown[]) => Thenable<string | undefined>)(
      message,
      ...args,
    );
  } else if (kind === 'error') {
    selected = await (vscode.window.showErrorMessage as (...a: unknown[]) => Thenable<string | undefined>)(
      message,
      ...args,
    );
  } else {
    selected = await (vscode.window.showInformationMessage as (...a: unknown[]) => Thenable<string | undefined>)(
      message,
      ...args,
    );
  }
  if (!selected) return undefined;
  const action = actions.find((candidate) => candidate.label === selected);
  return action?.id;
}
