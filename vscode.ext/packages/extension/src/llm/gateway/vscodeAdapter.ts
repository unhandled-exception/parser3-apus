import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import * as vscode from 'vscode';
import { createLlmGateway } from './gateway';
import type { LlmGateway } from './gateway';
import type { GatewayHost, IdentityInput, OutputChannelAdapter } from './types';

const PROMPT_SCHEME = 'parser3-apus-llm-prompt';
const PROMPT_URI = `${PROMPT_SCHEME}:last-prompt`;

function safeHostname(): string {
  try {
    return os.hostname();
  } catch {
    return 'unknown';
  }
}

function safeUsername(): string {
  try {
    return os.userInfo().username;
  } catch {
    return 'unknown';
  }
}

function workspaceRoots(): string[] {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const roots: string[] = [];
  for (const folder of folders) {
    if (folder.uri.scheme === 'file') roots.push(folder.uri.fsPath);
  }
  return roots;
}

export function createVscodeGatewayHost(
  context: vscode.ExtensionContext,
): GatewayHost {
  const identity: IdentityInput = {
    ...(vscode.env.remoteName !== undefined ? { remoteName: vscode.env.remoteName } : {}),
    hostname: safeHostname(),
    username: safeUsername(),
    wslDistro: process.env.WSL_DISTRO_NAME ?? '',
  };
  let builtinHash: string | undefined;
  let hashLoaded = false;
  let promptContent: string | null = null;
  const promptEmitter = new vscode.EventEmitter<vscode.Uri>();
  let providerRegistered = false;

  const ensureProvider = () => {
    if (providerRegistered) return;
    providerRegistered = true;
    context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider(PROMPT_SCHEME, {
        onDidChange: promptEmitter.event,
        provideTextDocumentContent: () => promptContent ?? '',
      }),
    );
  };

  const showLastPrompt = (content: string | null): boolean => {
    ensureProvider();
    promptContent = content;
    const uri = vscode.Uri.parse(PROMPT_URI);
    promptEmitter.fire(uri);
    if (content === null) {
      return false;
    }
    void vscode.workspace.openTextDocument(uri).then(
      (doc) => vscode.window.showTextDocument(doc, { preview: true, preserveFocus: false }),
      () => undefined,
    );
    return true;
  };

  const getBuiltinCatalogHash = (): string | undefined => {
    if (hashLoaded) return builtinHash;
    hashLoaded = true;
    try {
      const builtinPath = context.asAbsolutePath(path.join('dist', 'builtin.json'));
      builtinHash = crypto.createHash('sha256').update(fs.readFileSync(builtinPath)).digest('hex');
    } catch {
      builtinHash = undefined;
    }
    return builtinHash;
  };

  return {
    identity,
    platform: process.platform,
    now: () => performance.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    random: () => Math.random(),
    isWorkspaceTrusted: () => vscode.workspace.isTrusted === true,
    getGlobalSetting: (key: string) =>
      vscode.workspace.getConfiguration(undefined, null).inspect(key)?.globalValue,
    updateGlobalSettings: async (values) => {
      const config = vscode.workspace.getConfiguration(undefined, null);
      for (const [key, value] of Object.entries(values)) {
        await config.update(key, value, vscode.ConfigurationTarget.Global);
      }
    },
    getWorkspaceRoots: () => workspaceRoots(),
    getOpenDocument: (uri: string) => {
      const found = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri);
      return found ? { uri: found.uri.toString(), version: found.version } : undefined;
    },
    globalState: {
      get: <T>(key: string) => context.globalState.get<T>(key),
      update: async (key, value) => {
        await context.globalState.update(key, value);
      },
    },
    secrets: {
      get: (key) => Promise.resolve(context.secrets.get(key)),
      store: async (key, value) => {
        await context.secrets.store(key, value);
      },
      delete: async (key) => {
        await context.secrets.delete(key);
      },
      onDidChange: (listener) => {
        const disposable = context.secrets.onDidChange((event) => listener(event.key));
        return () => disposable.dispose();
      },
    },
    createOutputChannel: (name): OutputChannelAdapter => {
      const channel = vscode.window.createOutputChannel(name);
      context.subscriptions.push(channel);
      return {
        appendLine: (line) => channel.appendLine(line),
        show: () => channel.show(true),
      };
    },
    showLastPrompt,
    showStaticMessage: (text) => {
      void vscode.window.showInformationMessage(text);
    },
    getBuiltinCatalogHash,
    onDidGrantWorkspaceTrust: (listener) => {
      const disposable = vscode.workspace.onDidGrantWorkspaceTrust(() => listener());
      context.subscriptions.push(disposable);
      return () => disposable.dispose();
    },
    onDidChangeConfiguration: (listener) => {
      const disposable = vscode.workspace.onDidChangeConfiguration((event) => {
        if (
          event.affectsConfiguration('parser3-apus.llm') ||
          event.affectsConfiguration('parser3-apus.inline.mode')
        ) {
          listener();
        }
      });
      context.subscriptions.push(disposable);
      return () => disposable.dispose();
    },
    onDidChangeWorkspaceFolders: (listener) => {
      const disposable = vscode.workspace.onDidChangeWorkspaceFolders(() => listener());
      context.subscriptions.push(disposable);
      return () => disposable.dispose();
    },
  };
}

export function createVscodeLlmGateway(context: vscode.ExtensionContext): LlmGateway {
  return createLlmGateway(createVscodeGatewayHost(context));
}
