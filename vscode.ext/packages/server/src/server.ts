import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import {
  CodeActionKind,
  Diagnostic,
  DidChangeTextDocumentParams,
  DidChangeWorkspaceFoldersParams,
  ErrorCodes,
  InitializeParams,
  InitializeResult,
  ProposedFeatures,
  ResponseError,
  createConnection,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { CallSite, ParseResult } from '@parser3-apus/parser';
import { CatalogManager } from '@parser3-apus/catalog';
import { DocumentManager } from './documents';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  collectDiagnostics,
  parseDiagnosticRuleSettings,
} from './diagnostics';
import { getDocumentLinks } from './document-links';
import { getDocumentHighlights } from './highlight';
import { getDefinition, getReferences } from './navigation';
import { getHover } from './hover';
import { getPrepareRename, getRenameEdits } from './rename';
import { getCodeActions, getDiagnosticCodeActions } from './code-actions';
import { getWorkspaceSymbols } from './workspace-symbols';
import { getDocumentSymbols } from './outline';
import {
  isWorkspaceLintFile,
  lintWorkspace,
  WorkspaceLintFileResult,
  WorkspaceLintResult,
} from './lint-workspace';
import { IndexedFile, ProjectIndex, WorkspaceManager } from './project';
import { computeSemanticTokens, semanticTokensLegend } from './semantic';
import { packageVersion } from './version';
import { relativePathInside } from './util';

export interface ServerOptions {
  debounceMs?: number;
  watch?: boolean;
}

function uriToWorkspacePath(uri: string): string | undefined {
  try {
    if (!uri.startsWith('file://')) return undefined;
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}

function isIgnoredUri(project: ProjectIndex | undefined, uri: string): boolean {
  if (!project) return false;
  const fsPath = uriToWorkspacePath(uri);
  return fsPath !== undefined && project.isIgnoredPath(fsPath);
}

function rootPathsFromInitialize(params: InitializeParams): string[] {
  const roots: string[] = [];
  if (params.workspaceFolders && params.workspaceFolders.length > 0) {
    for (const folder of params.workspaceFolders) {
      const folderPath = uriToWorkspacePath(folder.uri);
      if (folderPath) roots.push(folderPath);
    }
  } else if (params.rootUri) {
    const rootPath = uriToWorkspacePath(params.rootUri);
    if (rootPath) roots.push(rootPath);
  } else if (params.rootPath) {
    roots.push(params.rootPath);
  }
  return roots;
}

export async function startServer(options: ServerOptions = {}): Promise<void> {
  const connection = createConnection(ProposedFeatures.all);
  let catalogManager: CatalogManager | undefined;
  let workspace: WorkspaceManager | undefined;
  let roots: string[] = [];
  let diagnosticRules: DiagnosticRuleSettings = { ...DEFAULT_DIAGNOSTIC_RULES };
  let workspaceScan = new Map<string, Diagnostic[]>();
  const fileWatchers: fs.FSWatcher[] = [];
  let documents: DocumentManager;
  let shuttingDown = false;
  let workspaceReady: Promise<void> = Promise.resolve();
  const runWorkspaceTask = <T>(task: () => Promise<T>): Promise<T> => {
    const run = workspaceReady.then(task, task);
    workspaceReady = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const output = (level: 'info' | 'warn' | 'error', message: string): void => {
    const text = `[${level}] ${message}`;
    if (level === 'warn') connection.console.warn(text);
    else if (level === 'error') connection.console.error(text);
    else connection.console.info(text);
  };

  const refreshSemanticTokens = (): void => {
    try {
      connection.languages.semanticTokens.refresh?.();
    } catch {
      // Клиент может не поддерживать refresh.
    }
  };

  const rebuildWorkspaceNow = async (): Promise<void> => {
    if (!catalogManager) return;
    const manager = catalogManager;
    if (!workspace) {
      workspace = await WorkspaceManager.create(roots, manager.getSnapshot(), () => shuttingDown);
    } else {
      await workspace.setRootsAsync(roots, () => shuttingDown);
    }
    await workspace.updateSnapshotsAsync(
      (root) => manager.getSnapshotForRoot(root),
      () => shuttingDown,
    );
  };

  const publishDiagnosticsFor = (
    uri: string,
    parsed?: ParseResult,
    text?: string,
  ): void => {
    if (!workspace) return;
    const located = workspace.locate(uri);
    if (isIgnoredUri(located.project, uri)) {
      connection.sendDiagnostics({ uri, diagnostics: [] });
      return;
    }
    if (!located.file) {
      let parseResult = parsed;
      let content = text;
      if (!parseResult || content === undefined) {
        const state = documents.ensureParsed(uri);
        parseResult = state?.parsed;
        content = state?.document.getText();
      }
      if (!parseResult || content === undefined) {
        connection.sendDiagnostics({ uri, diagnostics: [] });
        return;
      }
      const file: IndexedFile = {
        path: uri,
        uri,
        text: content,
        parse: parseResult,
        external: false,
      };
      connection.sendDiagnostics({
        uri,
        diagnostics: collectDiagnostics({ file, rules: diagnosticRules }),
      });
      return;
    }
    connection.sendDiagnostics({
      uri,
      diagnostics: collectDiagnostics({
        file: located.file,
        project: located.project,
        rules: diagnosticRules,
      }),
    });
  };

  const republishAllDiagnostics = (): void => {
    for (const uri of documents.uris()) publishDiagnosticsFor(uri);
  };

  const refreshWorkspaceScanDiagnostics = (): void => {
    if (!workspace || workspaceScan.size === 0) return;
    const next = new Map<string, Diagnostic[]>();
    for (const uri of workspaceScan.keys()) {
      if (documents.has(uri)) continue;
      const located = workspace.locate(uri);
      if (!located.file || isIgnoredUri(located.project, uri)) {
        connection.sendDiagnostics({ uri, diagnostics: [] });
        continue;
      }
      const diagnostics = collectDiagnostics({
        file: located.file,
        project: located.project,
        rules: diagnosticRules,
      });
      next.set(uri, diagnostics);
      connection.sendDiagnostics({ uri, diagnostics });
    }
    workspaceScan = next;
  };

  const pruneWorkspaceScanDiagnostics = (): void => {
    if (!workspace || workspaceScan.size === 0) return;
    const available = new Set<string>();
    for (const project of workspace.getProjects()) {
      for (const file of project.getFiles()) {
        if (isWorkspaceLintFile(project, file)) available.add(file.path);
      }
    }
    const openUris = new Set(documents.uris());
    for (const uri of [...workspaceScan.keys()]) {
      const located = workspace.locate(uri);
      if (openUris.has(uri)) {
        workspaceScan.delete(uri);
        continue;
      }
      if (!located.file || !available.has(located.file.path)) {
        connection.sendDiagnostics({ uri, diagnostics: [] });
        workspaceScan.delete(uri);
      }
    }
  };

  documents = new DocumentManager((uri, text, parsed) => {
    void runWorkspaceTask(async () => {
      if (workspace) {
        await workspace.updateOpenDocumentAsync(uri, text, parsed, () => shuttingDown);
      }
      publishDiagnosticsFor(uri, parsed, text);
    }).catch((err) => {
      output('warn', `document update failed: ${(err as Error).message}`);
    });
  }, options.debounceMs ?? 40);

  let workspaceWatcherTimer: NodeJS.Timeout | undefined;
  let installFileWatchers = (): void => {};
  const scheduleWorkspaceReload = (): void => {
    if (workspaceWatcherTimer) clearTimeout(workspaceWatcherTimer);
    workspaceWatcherTimer = setTimeout(() => {
      workspaceWatcherTimer = undefined;
      void runWorkspaceTask(async () => {
        await workspace?.reloadAsync(() => shuttingDown);
        installFileWatchers();
        refreshSemanticTokens();
        republishAllDiagnostics();
        pruneWorkspaceScanDiagnostics();
      }).catch((err) => {
        output('warn', `workspace reload failed: ${(err as Error).message}`);
      });
    }, 100);
    if (typeof workspaceWatcherTimer.unref === 'function') workspaceWatcherTimer.unref();
  };

  installFileWatchers = (): void => {
    for (const watcher of fileWatchers) {
      try {
        watcher.close();
      } catch {
        // игнорируем
      }
    }
    fileWatchers.length = 0;
    if (!workspace) return;
    for (const root of roots) {
      try {
        const watcher = fs.watch(root, { recursive: true }, (_event, filename) => {
          const name = filename?.toString() ?? '';
          const isGitignore = /(^|[\\/])\.gitignore$/i.test(name);
          if (name && !/\.(p|pt|html|htm)$/i.test(name) && !isGitignore) return;
          if (name && !isGitignore) {
            const full = path.join(root, name);
            const project = workspace?.findProjectForPath(full);
            if (project?.isIgnoredPath(full)) return;
          }
          scheduleWorkspaceReload();
        });
        watcher.on('error', () => {
          // игнорируем ошибки наблюдения
        });
        fileWatchers.push(watcher);
      } catch {
        // рекурсивное наблюдение может не поддерживаться на некоторых платформах.
      }
    }
    // Наблюдаем за достижимыми внешними файлами (например, целями CLASS_PATH
    // вне workspace и явно указанными .html) и их удалением.
    const isInsideRoot = (filePath: string): boolean =>
      roots.some((root) => relativePathInside(root, filePath) !== undefined);
    const externalDirs = new Map<string, Set<string>>();
    for (const project of workspace.getProjects()) {
      for (const file of project.getFiles()) {
        if (!file.external || isInsideRoot(file.path)) continue;
        const dir = path.dirname(file.path);
        const names = externalDirs.get(dir) ?? new Set<string>();
        names.add(path.basename(file.path));
        externalDirs.set(dir, names);
      }
    }
    for (const [dir, names] of externalDirs) {
      try {
        const watcher = fs.watch(dir, (_event, filename) => {
          if (filename && !names.has(filename.toString())) return;
          scheduleWorkspaceReload();
        });
        watcher.on('error', () => {
          // игнорируем ошибки наблюдения (внешний каталог может исчезнуть)
        });
        fileWatchers.push(watcher);
      } catch {
        // игнорируем недоступные для наблюдения каталоги
      }
    }
  };

  connection.onInitialize(async (params: InitializeParams): Promise<InitializeResult> => {
    roots = rootPathsFromInitialize(params);
    diagnosticRules = parseDiagnosticRuleSettings(params.initializationOptions);
    const watch = options.watch !== false;
    catalogManager = new CatalogManager({
      projectRoots: roots,
      watch,
      debounceMs: 80,
    });
    if (catalogManager.getErrors().length > 0) {
      for (const err of catalogManager.getErrors()) {
        output('warn', `${err.file}${err.pointer}: ${err.message}`);
      }
    }
    workspaceReady = rebuildWorkspaceNow();
    await workspaceReady;
    catalogManager.subscribe((_snapshot, errors) => {
      void runWorkspaceTask(async () => {
        if (workspace) {
          const manager = catalogManager!;
          await workspace.updateSnapshotsAsync(
            (root) => manager.getSnapshotForRoot(root),
            () => shuttingDown,
          );
        }
        if (watch) installFileWatchers();
        if (errors.length > 0) {
          for (const err of errors) output('warn', `${err.file}${err.pointer}: ${err.message}`);
        } else {
          output('info', 'catalog reloaded');
        }
        refreshSemanticTokens();
        republishAllDiagnostics();
        pruneWorkspaceScanDiagnostics();
      }).catch((err) => {
        output('warn', `catalog workspace update failed: ${(err as Error).message}`);
      });
    });
    if (watch) installFileWatchers();
    return {
      capabilities: {
        textDocumentSync: {
          openClose: true,
          change: 2, // инкрементально
          save: { includeText: false },
        },
        definitionProvider: true,
        referencesProvider: true,
        documentHighlightProvider: true,
        hoverProvider: true,
        renameProvider: { prepareProvider: true },
        codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
        documentLinkProvider: { resolveProvider: false },
        documentSymbolProvider: true,
        workspaceSymbolProvider: true,
        semanticTokensProvider: {
          legend: semanticTokensLegend,
          full: true,
        },
        workspace: {
          workspaceFolders: {
            supported: true,
            changeNotifications: true,
          },
        },
      },
      serverInfo: {
        name: 'parser3-apus-lsp',
        version: packageVersion(),
      },
    };
  });

  connection.onInitialized(() => {
    output('info', 'Parser3 APUS language server initialized');
  });

  const isIgnoredDocument = (uri: string): boolean => {
    if (!workspace) return false;
    return isIgnoredUri(workspace.locate(uri).project, uri);
  };

  connection.onDidChangeConfiguration(async (change) => {
    const settings = change.settings as Record<string, unknown> | null | undefined;
    if (!settings || typeof settings !== 'object' || !('diagnostics' in settings)) return;
    diagnosticRules = parseDiagnosticRuleSettings(settings, diagnosticRules);
    await workspaceReady;
    republishAllDiagnostics();
    refreshWorkspaceScanDiagnostics();
  });

  connection.onExit(() => {
    shuttingDown = true;
  });

  connection.onShutdown(() => {
    shuttingDown = true;
    documents.dispose();
    catalogManager?.dispose();
    for (const watcher of fileWatchers) {
      try {
        watcher.close();
      } catch {
        // игнорируем
      }
    }
  });

  connection.onNotification(
    'workspace/didChangeWorkspaceFolders',
    async (params: DidChangeWorkspaceFoldersParams) => {
      const added = params.event.added.map((f) => uriToWorkspacePath(f.uri) ?? '');
      const removed = new Set(
        params.event.removed.map((f) => uriToWorkspacePath(f.uri) ?? ''),
      );
      roots = roots.filter((r) => !removed.has(r)).concat(added.filter(Boolean));
      await runWorkspaceTask(async () => {
        catalogManager?.setProjectRoots(roots);
        await rebuildWorkspaceNow();
        if (options.watch !== false) installFileWatchers();
        refreshSemanticTokens();
        republishAllDiagnostics();
        pruneWorkspaceScanDiagnostics();
      });
    },
  );

  connection.onDidOpenTextDocument((params) => {
    const doc = params.textDocument;
    workspaceScan.delete(doc.uri);
    documents.open(doc.uri, doc.text, doc.version);
  });

  connection.onDidChangeTextDocument((params: DidChangeTextDocumentParams) => {
    documents.change(
      params.textDocument.uri,
      params.contentChanges,
      params.textDocument.version,
    );
  });

  connection.onDidCloseTextDocument((params) => {
    const uri = params.textDocument.uri;
    documents.close(uri);
    workspaceScan.delete(uri);
    void runWorkspaceTask(async () => {
      await workspace?.closeDocumentAsync(uri, () => shuttingDown);
      connection.sendDiagnostics({ uri, diagnostics: [] });
    }).catch((err) => {
      output('warn', `document close update failed: ${(err as Error).message}`);
    });
  });

  connection.onDefinition(async (params) => {
    await workspaceReady;
    if (!workspace || isIgnoredDocument(params.textDocument.uri)) return [];
    documents.ensureParsed(params.textDocument.uri);
    return getDefinition(workspace, params.textDocument.uri, params.position);
  });

  connection.onReferences(async (params) => {
    await workspaceReady;
    if (!workspace || isIgnoredDocument(params.textDocument.uri)) return [];
    documents.ensureParsed(params.textDocument.uri);
    return getReferences(
      workspace,
      params.textDocument.uri,
      params.position,
      params.context.includeDeclaration,
    );
  });

  connection.onHover(async (params) => {
    await workspaceReady;
    if (!workspace || isIgnoredDocument(params.textDocument.uri)) return null;
    documents.ensureParsed(params.textDocument.uri);
    return getHover(workspace, params.textDocument.uri, params.position);
  });

  connection.onPrepareRename(async (params) => {
    await workspaceReady;
    if (!workspace || isIgnoredDocument(params.textDocument.uri)) return null;
    documents.ensureParsed(params.textDocument.uri);
    return getPrepareRename(workspace, params.textDocument.uri, params.position);
  });

  connection.onRenameRequest(async (params) => {
    await workspaceReady;
    if (!workspace || isIgnoredDocument(params.textDocument.uri)) return null;
    documents.ensureParsed(params.textDocument.uri);
    const result = getRenameEdits(
      workspace,
      params.textDocument.uri,
      params.position,
      params.newName,
    );
    if ('error' in result) {
      throw new ResponseError(ErrorCodes.InvalidParams, result.error);
    }
    return result.edit;
  });

  connection.onCodeAction(async (params) => {
    await workspaceReady;
    if (!workspace || isIgnoredDocument(params.textDocument.uri)) return [];
    const state = documents.ensureParsed(params.textDocument.uri);
    const located = workspace.locate(params.textDocument.uri);
    if (!located.file) {
      if (!state) return [];
      const file: IndexedFile = {
        path: params.textDocument.uri,
        uri: params.textDocument.uri,
        text: state.document.getText(),
        parse: state.parsed,
        external: false,
      };
      const diagnostics = collectDiagnostics({ file, rules: diagnosticRules });
      return getDiagnosticCodeActions(file, diagnostics, params.range.start);
    }
    const diagnostics = collectDiagnostics({
      file: located.file,
      project: located.project,
      rules: diagnosticRules,
    });
    return getCodeActions(
      workspace,
      params.textDocument.uri,
      params.range.start,
      diagnostics,
    );
  });

  connection.onDocumentHighlight(async (params) => {
    await workspaceReady;
    if (isIgnoredDocument(params.textDocument.uri)) return null;
    const state = documents.ensureParsed(params.textDocument.uri);
    if (!state) return null;
    const located = workspace?.locate(params.textDocument.uri);
    const file = located?.file;
    const project = located?.project;
    const resolveCall =
      file && project ? (call: CallSite) => project.resolveCall(file, call) : undefined;
    const foreachScopes =
      file && project
        ? project.getForeachBindings(file).map((binding) => binding.scope)
        : undefined;
    return getDocumentHighlights(
      state.parsed,
      state.document.getText(),
      params.position,
      resolveCall,
      foreachScopes,
    );
  });

  connection.onDocumentLinks(async (params) => {
    await workspaceReady;
    if (!workspace) return [];
    documents.ensureParsed(params.textDocument.uri);
    const { file, project } = workspace.locate(params.textDocument.uri);
    if (!file || !project || isIgnoredUri(project, params.textDocument.uri)) return [];
    return getDocumentLinks(file, project);
  });

  connection.onDocumentSymbol(async (params) => {
    await workspaceReady;
    if (isIgnoredDocument(params.textDocument.uri)) return [];
    const state = documents.ensureParsed(params.textDocument.uri);
    if (!state) return [];
    return getDocumentSymbols(state.parsed, state.document.getText());
  });

  connection.onWorkspaceSymbol(async (params) => {
    await workspaceReady;
    if (!workspace) return [];
    return getWorkspaceSymbols(workspace, params.query ?? '');
  });

  connection.languages.semanticTokens.on(async (params) => {
    await workspaceReady;
    if (!workspace) return { data: [] };
    documents.ensureParsed(params.textDocument.uri);
    const { file, project } = workspace.locate(params.textDocument.uri);
    if (!file || !project) return { data: [] };
    return {
      data: computeSemanticTokens(file, project, project.getSnapshot()),
    };
  });

  connection.onExecuteCommand(() => {
    // Команды расширения выполняются в клиенте; на сервере выполнять нечего.
    return null;
  });

  const clearLintDiagnostics = (): number => {
    const clearedUris = new Set<string>(workspaceScan.keys());
    for (const uri of documents.uris()) clearedUris.add(uri);
    for (const uri of clearedUris) connection.sendDiagnostics({ uri, diagnostics: [] });
    workspaceScan.clear();
    return clearedUris.size;
  };

  connection.onRequest('parser3-apus/clearLintDiagnostics', (): { cleared: number } => ({
    cleared: clearLintDiagnostics(),
  }));

  connection.onRequest(
    'parser3-apus/lintFile',
    async (params: unknown): Promise<WorkspaceLintFileResult | null> => {
      await workspaceReady;
      if (!workspace || !params || typeof params !== 'object') return null;
      const uri = (params as { uri?: unknown }).uri;
      if (typeof uri !== 'string') return null;
      clearLintDiagnostics();
      const state = documents.ensureParsed(uri);
      const located = workspace.locate(uri);
      const indexedFile = located.file;
      const project = located.project;
      const fsPath = uriToWorkspacePath(uri);
      let file: IndexedFile | undefined;
      let relativePath = uri;
      if (indexedFile && project) {
        file = indexedFile;
        relativePath = project.relativePathInside(indexedFile.path) ?? uri;
      } else if (state) {
        file = {
          path: fsPath ?? uri,
          uri,
          text: state.document.getText(),
          parse: state.parsed,
          external: false,
        };
        const relPath =
          project && fsPath && project.isIgnoredPath(fsPath)
            ? project.relativePathInside(fsPath)
            : undefined;
        if (relPath) relativePath = relPath;
      }
      if (!file) return null;
      const diagnostics = collectDiagnostics({
        file,
        ...(project ? { project } : {}),
        rules: diagnosticRules,
      });
      connection.sendDiagnostics({ uri, diagnostics });
      workspaceScan = new Map([[uri, diagnostics]]);
      return { uri, relativePath, diagnostics };
    },
  );

  connection.onRequest(
    'parser3-apus/lintWorkspace',
    async (_params: unknown, token): Promise<WorkspaceLintResult> => {
      await workspaceReady;
      if (!workspace) {
        return {
          cancelled: false,
          folders: [],
          summary: {
            checkedFiles: 0,
            problemFiles: 0,
            problems: 0,
            errors: 0,
            warnings: 0,
            informations: 0,
          },
        };
      }
      for (const uri of documents.uris()) documents.ensureParsed(uri);
      const result = await lintWorkspace(
        workspace,
        diagnosticRules,
        () => token.isCancellationRequested,
      );
      if (result.cancelled) return result;
      const next = new Map<string, Diagnostic[]>();
      for (const folder of result.folders) {
        for (const file of folder.files) {
          next.set(file.uri, file.diagnostics);
          connection.sendDiagnostics({ uri: file.uri, diagnostics: file.diagnostics });
        }
      }
      for (const uri of workspaceScan.keys()) {
        if (!next.has(uri)) connection.sendDiagnostics({ uri, diagnostics: [] });
      }
      workspaceScan = next;
      return result;
    },
  );

  await connection.listen();
}
