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
import { CallSite, ParseResult, parse } from '@parser3-apus/parser';
import { CatalogManager, NormalizedSnapshot } from '@parser3-apus/catalog';
import {
  LLM_CONTRACT_VERSION,
  LLM_METHODS,
  LLM_UNSUPPORTED_CONTRACT_VERSION_CODE,
  llmCapabilities,
} from '@parser3-apus/llm-contract';
import type {
  DocsTarget,
  FixDiagnosticRef,
  InlineContextParams,
  LlmEnvelope,
  TextEdit,
} from '@parser3-apus/llm-contract';
import { DocumentManager } from './documents';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  collectDiagnostics,
  localDiagnosticRuleSettings,
  parseDiagnosticRuleSettings,
} from './diagnostics';
import { getDocumentLinks, getLocalDocumentLinks } from './document-links';
import { getDocumentHighlights } from './highlight';
import { getDefinition, getReferences } from './navigation';
import { getHoverForFile } from './hover';
import { getCompletionsForFile } from './completion';
import { getSignatureHelpForFile } from './signature-help';
import { getPrepareRename, getRenameEdits } from './rename';
import {
  getExtractMethodEdits,
  getIntroduceVariableEdits,
  getRefactorCodeActionsForFile,
  type RefactorResult,
} from './refactor';
import {
  PublishedDiagnosticsSnapshot,
  getCodeActionsForFile,
  resolveCodeActionDiagnostics,
} from './code-actions';
import { getWorkspaceSymbols } from './workspace-symbols';
import { getDocumentSymbols } from './outline';
import {
  isWorkspaceLintFile,
  lintWorkspace,
  WORKSPACE_LINT_PROGRESS_NOTIFICATION,
  WorkspaceLintFileResult,
  WorkspaceLintResult,
} from './lint-workspace';
import { IndexedFile, ProjectIndex, WorkspaceManager } from './project';
import { computeLocalSemanticTokens, computeSemanticTokens, semanticTokensLegend } from './semantic';
import { packageVersion } from './version';
import { relativePathInside } from './util';
import { DocumentSnapshot } from './documents';
import { LlmRequestBase, RequestFile, errorEnvelope } from './llm/shared';
import { handleDocsContext, handleDocsTrigger } from './llm/docs';
import { handleInlineContext } from './llm/inline';
import { handleFixContext } from './llm/fix';
import {
  handleValidateCandidateEdit,
  handleValidateDocs,
  handleValidateDocsEdit,
} from './llm/validate';

const METADATA_REFRESH_DELAY_MS = 350;
const INCREMENTAL_SYNC_DELAY_MS = 100;

interface SendDiagnosticsOptions {
  text?: string;
  onlyIfChanged?: boolean;
}

interface PublishDiagnosticsOptions extends SendDiagnosticsOptions {
  parsed?: ParseResult;
}

export interface ServerOptions {
  debounceMs?: number;
  watch?: boolean;
}

interface RefactorPosition {
  line: number;
  character: number;
}

function isRefactorPosition(value: unknown): value is RefactorPosition {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { line?: unknown; character?: unknown };
  return (
    typeof candidate.line === 'number' &&
    Number.isInteger(candidate.line) &&
    candidate.line >= 0 &&
    typeof candidate.character === 'number' &&
    Number.isInteger(candidate.character) &&
    candidate.character >= 0
  );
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

function sameDiagnostics(a: Diagnostic[], b: Diagnostic[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.source !== right.source ||
      left.code !== right.code ||
      left.severity !== right.severity ||
      left.message !== right.message ||
      left.range.start.line !== right.range.start.line ||
      left.range.start.character !== right.range.start.character ||
      left.range.end.line !== right.range.end.line ||
      left.range.end.character !== right.range.end.character ||
      JSON.stringify(left.data) !== JSON.stringify(right.data)
    ) {
      return false;
    }
  }
  return true;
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
  const publishedDiagnostics = new Map<string, PublishedDiagnosticsSnapshot>();
  const sendDiagnostics = (
    uri: string,
    diagnostics: Diagnostic[],
    options: SendDiagnosticsOptions = {},
  ): void => {
    const { text, onlyIfChanged = false } = options;
    const previous = publishedDiagnostics.get(uri);
    if (
      onlyIfChanged &&
      previous &&
      previous.text === text &&
      sameDiagnostics(previous.diagnostics, diagnostics)
    ) {
      return;
    }
    const nextText = text !== undefined ? text : previous?.text;
    publishedDiagnostics.set(uri, {
      diagnostics,
      ...(nextText !== undefined ? { text: nextText } : {}),
    });
    connection.sendDiagnostics({ uri, diagnostics });
  };
  const fileWatchers: fs.FSWatcher[] = [];
  let documents: DocumentManager;
  let shuttingDown = false;
  let workspaceSettled = false;
  let workspaceBusy = false;
  let workspaceReady: Promise<void> = Promise.resolve();
  const runWorkspaceTask = <T>(task: () => Promise<T>): Promise<T> => {
    const execute = async (): Promise<T> => {
      workspaceBusy = true;
      try {
        return await task();
      } finally {
        workspaceBusy = false;
      }
    };
    const run = workspaceReady.then(execute, execute);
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
  const profileEnabled = process.env.PARSER3_APUS_PROFILE === '1';
  const profile = (label: string, started: number): void => {
    if (!profileEnabled) return;
    output('info', `[profile] ${label}: ${(performance.now() - started).toFixed(1)} ms`);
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

  const localDiagnosticRules = (): DiagnosticRuleSettings =>
    localDiagnosticRuleSettings(diagnosticRules);

  const publishDiagnosticsFor = (
    uri: string,
    options: PublishDiagnosticsOptions = {},
  ): void => {
    const { parsed, text, onlyIfChanged = false } = options;
    if (!workspace) return;
    const located = workspace.locate(uri);
    if (isIgnoredUri(located.project, uri)) {
      sendDiagnostics(uri, [], { onlyIfChanged });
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
        sendDiagnostics(uri, [], { onlyIfChanged });
        return;
      }
      const file: IndexedFile = {
        path: uri,
        uri,
        text: content,
        parse: parseResult,
        external: false,
      };
      sendDiagnostics(
        uri,
        collectDiagnostics({
          file,
          rules: localDiagnosticRuleSettings(diagnosticRules),
        }),
        { text: content, onlyIfChanged },
      );
      return;
    }
    sendDiagnostics(
      uri,
      collectDiagnostics({
        file: located.file,
        project: located.project,
        rules: diagnosticRules,
      }),
      { text: located.file.text, onlyIfChanged },
    );
  };

  const localFileFor = (uri: string, text: string, parsed: ParseResult): IndexedFile => ({
    path: uriToWorkspacePath(uri) ?? uri,
    uri,
    text,
    parse: parsed,
    external: false,
  });

  const publishLocalDiagnosticsFor = (
    uri: string,
    parsed?: ParseResult,
    text?: string,
  ): void => {
    if (workspace) {
      const located = workspace.locate(uri);
      if (isIgnoredUri(located.project, uri)) {
        sendDiagnostics(uri, []);
        return;
      }
    }
    let parseResult = parsed;
    let content = text;
    if (!parseResult || content === undefined) {
      const state = documents.ensureParsed(uri);
      parseResult = state?.parsed;
      content = state?.document.getText();
    }
    if (!parseResult || content === undefined) return;
    const file = localFileFor(uri, content, parseResult);
    sendDiagnostics(
      uri,
      collectDiagnostics({ file, rules: localDiagnosticRules() }),
      { text: content },
    );
  };

  const republishAllDiagnostics = (): void => {
    for (const uri of documents.uris()) {
      publishDiagnosticsFor(uri, { onlyIfChanged: true });
    }
  };

  const refreshWorkspaceScanDiagnostics = (): void => {
    if (!workspace || workspaceScan.size === 0) return;
    const next = new Map<string, Diagnostic[]>();
    for (const uri of workspaceScan.keys()) {
      if (documents.has(uri)) continue;
      const located = workspace.locate(uri);
      if (!located.file || isIgnoredUri(located.project, uri)) {
        sendDiagnostics(uri, []);
        continue;
      }
      const diagnostics = collectDiagnostics({
        file: located.file,
        project: located.project,
        rules: diagnosticRules,
      });
      next.set(uri, diagnostics);
      sendDiagnostics(uri, diagnostics);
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
        sendDiagnostics(uri, []);
        workspaceScan.delete(uri);
      }
    }
  };

  const finishDocumentMetadataUpdate = (): void => {
    if (shuttingDown) return;
    republishAllDiagnostics();
    pruneWorkspaceScanDiagnostics();
  };

  let metadataDirty = false;
  let workspaceMutationVersion = 0;
  const markMetadataDirty = (): void => {
    metadataDirty = true;
    workspaceMutationVersion++;
  };
  let metadataRefreshPromise: Promise<void> | undefined;
  let metadataRefreshTimer: NodeJS.Timeout | undefined;
  const runMetadataRefresh = (): Promise<void> => {
    if (metadataRefreshPromise) return metadataRefreshPromise;
    if (!workspace || shuttingDown) return Promise.resolve();
    const version = workspaceMutationVersion;
    const refresh = runWorkspaceTask(async () => {
      const started = performance.now();
      await workspace?.refreshMetadataAsync(() => shuttingDown);
      profile('metadata refresh', started);
    })
      .then(() => {
        if (shuttingDown) return;
        if (workspaceMutationVersion === version) metadataDirty = false;
        workspaceSettled = true;
        refreshSemanticTokens();
        republishAllDiagnostics();
        pruneWorkspaceScanDiagnostics();
      })
      .catch((err) => {
        output('warn', `workspace metadata refresh failed: ${(err as Error).message}`);
      })
      .finally(() => {
        metadataRefreshPromise = undefined;
        if (metadataDirty && !shuttingDown) scheduleMetadataRefresh();
      });
    metadataRefreshPromise = refresh;
    return refresh;
  };

  const scheduleMetadataRefresh = (): void => {
    if (shuttingDown) return;
    markMetadataDirty();
    if (metadataRefreshTimer) clearTimeout(metadataRefreshTimer);
    metadataRefreshTimer = setTimeout(() => {
      metadataRefreshTimer = undefined;
      void runMetadataRefresh();
    }, METADATA_REFRESH_DELAY_MS);
    if (typeof metadataRefreshTimer.unref === 'function') metadataRefreshTimer.unref();
  };

  const ensureMetadataFresh = async (): Promise<void> => {
    if (workspaceWatcherTimer) {
      clearTimeout(workspaceWatcherTimer);
      workspaceWatcherTimer = undefined;
      const version = workspaceMutationVersion;
      await runWorkspaceTask(async () => {
        await workspace?.reloadAsync(() => shuttingDown);
        installFileWatchers();
      });
      if (workspaceMutationVersion === version) metadataDirty = false;
      workspaceSettled = true;
      finishDocumentMetadataUpdate();
      refreshSemanticTokens();
    }
    if (incrementalSyncTimer) {
      clearTimeout(incrementalSyncTimer);
      incrementalSyncTimer = undefined;
      const paths = [...pendingIncrementalPaths];
      pendingIncrementalPaths.clear();
      await runWorkspaceTask(async () => {
        await workspace?.syncPathsFromDiskAsync(paths, () => shuttingDown);
      });
      finishDocumentMetadataUpdate();
    }
    if (metadataRefreshPromise) await metadataRefreshPromise;
    if (!metadataDirty) return;
    if (metadataRefreshTimer) {
      clearTimeout(metadataRefreshTimer);
      metadataRefreshTimer = undefined;
    }
    await runMetadataRefresh();
  };

  const usableWorkspace = (): WorkspaceManager | undefined =>
    workspace &&
    workspaceSettled &&
    !workspaceBusy &&
    !metadataDirty &&
    !metadataRefreshPromise &&
    !workspaceWatcherTimer &&
    !incrementalSyncTimer
      ? workspace
      : undefined;

  const pathInsideAnyRoot = (fsPath: string): { root: string; relative: string } | undefined => {
    const realPath = (() => {
      try {
        return fs.realpathSync.native(fsPath);
      } catch {
        return path.resolve(fsPath);
      }
    })();
    for (const root of roots) {
      const realRoot = (() => {
        try {
          return fs.realpathSync.native(root);
        } catch {
          return path.resolve(root);
        }
      })();
      const rel = path.relative(realRoot, realPath);
      if (rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))) {
        return { root: realRoot, relative: rel.split(path.sep).join('/') };
      }
    }
    return undefined;
  };

  const buildLlmRequest = (
    snapshot: { uri: string; version: number; text: string; parsed: ParseResult },
    mode: 'workspaceRequired' | 'inline',
  ):
    | { ok: true; req: LlmRequestBase }
    | { ok: false; envelope: ReturnType<typeof errorEnvelope> } => {
    const uri = snapshot.uri;
    const notAllowed = () =>
      ({ ok: false as const, envelope: errorEnvelope('sourceNotAllowed', uri, snapshot.version) });
    let source: 'workspace' | 'untitled';
    let fsPath: string | undefined;
    let displayPath: string;
    let parsed = snapshot.parsed;
    let isTemplate = parsed.isTemplate;
    if (uri.startsWith('untitled:')) {
      source = 'untitled';
      displayPath = 'untitled';
      if (!isTemplate && /(^|\n)#@[A-Za-z]/.test(snapshot.text)) {
        parsed = parse(snapshot.text, { file: `${uri}.pt` });
        isTemplate = true;
      }
    } else if (uri.startsWith('file://')) {
      let url: URL;
      try {
        url = new URL(uri);
      } catch {
        return notAllowed();
      }
      if (
        url.protocol !== 'file:' ||
        url.host !== '' ||
        url.username !== '' ||
        url.password !== '' ||
        url.search !== '' ||
        url.hash !== ''
      ) {
        return notAllowed();
      }
      try {
        fsPath = fileURLToPath(uri);
      } catch {
        return notAllowed();
      }
      const inside = pathInsideAnyRoot(fsPath);
      if (!inside) return notAllowed();
      source = 'workspace';
      displayPath = inside.relative || 'file';
    } else {
      return notAllowed();
    }
    const usable = usableWorkspace();
    let project: ProjectIndex | undefined;
    if (source === 'workspace') {
      if (mode === 'workspaceRequired' && !usable) {
        return { ok: false, envelope: errorEnvelope('indexNotReady', uri, snapshot.version) };
      }
      if (usable && fsPath) {
        const located = usable.locate(uri);
        const candidateProject = located.project;
        if (candidateProject) {
          const ignored = candidateProject.runReadOnly(() =>
            candidateProject.isIgnoredPath(fsPath!),
          );
          if (ignored) return notAllowed();
          const indexed = located.file ?? candidateProject.getFile(fsPath);
          if (indexed?.external) return notAllowed();
          if (mode === 'workspaceRequired') {
            if (!indexed || indexed.text !== snapshot.text) {
              return { ok: false, envelope: errorEnvelope('indexNotReady', uri, snapshot.version) };
            }
            project = candidateProject;
            displayPath = candidateProject.relativePathInside(indexed.path) ?? displayPath;
          } else if (indexed && indexed.text === snapshot.text) {
            project = candidateProject;
            displayPath = candidateProject.relativePathInside(indexed.path) ?? displayPath;
          }
        } else if (mode === 'workspaceRequired') {
          return { ok: false, envelope: errorEnvelope('indexNotReady', uri, snapshot.version) };
        }
      }
    }
    if (source === 'workspace' && mode === 'workspaceRequired' && !project) {
      return { ok: false, envelope: errorEnvelope('indexNotReady', uri, snapshot.version) };
    }
    const catalog: NormalizedSnapshot | undefined =
      project?.getSnapshot() ?? catalogManager?.getSnapshot();
    if (!catalog) {
      return { ok: false, envelope: errorEnvelope('indexNotReady', uri, snapshot.version) };
    }
    const file: RequestFile = {
      uri,
      version: snapshot.version,
      text: snapshot.text,
      parsed,
      source,
      ...(fsPath !== undefined ? { fsPath } : {}),
      displayPath,
      isTemplate,
    };
    return {
      ok: true,
      req: {
        file,
        ...(project !== undefined ? { project } : {}),
        catalog,
        local: project === undefined,
      },
    };
  };

  const getLlmSnapshot = (
    uriInput: unknown,
    versionInput: unknown,
  ):
    | { ok: true; snapshot: DocumentSnapshot }
    | { ok: false; envelope: ReturnType<typeof errorEnvelope> } => {
    const echoUri = typeof uriInput === 'string' ? uriInput : undefined;
    if (
      typeof uriInput !== 'string' ||
      typeof versionInput !== 'number' ||
      !Number.isInteger(versionInput) ||
      versionInput < 0
    ) {
      return { ok: false, envelope: errorEnvelope('invalidParams', echoUri) };
    }
    const result = documents.snapshot(uriInput, versionInput);
    if (result.status === 'notOpen') {
      return { ok: false, envelope: errorEnvelope('documentNotOpen', uriInput) };
    }
    if (result.status === 'stale') {
      return {
        ok: false,
        envelope: errorEnvelope('staleVersion', uriInput, result.currentVersion),
      };
    }
    return { ok: true, snapshot: result.snapshot };
  };

  const validLlmPosition = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    const p = value as { line?: unknown; character?: unknown };
    return (
      typeof p.line === 'number' &&
      typeof p.character === 'number' &&
      Number.isInteger(p.line) &&
      Number.isInteger(p.character) &&
      p.line >= 0 &&
      p.character >= 0
    );
  };

  const validLlmRange = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    const r = value as { start?: unknown; end?: unknown };
    return validLlmPosition(r.start) && validLlmPosition(r.end);
  };

  const requireLlmParams = (params: unknown): Record<string, unknown> => {
    if (
      !params ||
      typeof params !== 'object' ||
      (params as { contractVersion?: unknown }).contractVersion !== LLM_CONTRACT_VERSION
    ) {
      throw new ResponseError(
        LLM_UNSUPPORTED_CONTRACT_VERSION_CODE,
        'Unsupported LLM contract version',
      );
    }
    return params as Record<string, unknown>;
  };

  const freshOpenDocument = (
    uri: string,
    text: string,
  ): { workspace: WorkspaceManager; file: IndexedFile; project: ProjectIndex } | undefined => {
    const usable = usableWorkspace();
    if (!usable) return undefined;
    const located = usable.locate(uri);
    if (!located.file || !located.project || located.file.text !== text) return undefined;
    return { workspace: usable, file: located.file, project: located.project };
  };

  const pendingIncrementalPaths = new Set<string>();
  let incrementalSyncTimer: NodeJS.Timeout | undefined;
  const scheduleIncrementalSync = (filePath: string): void => {
    if (shuttingDown) return;
    pendingIncrementalPaths.add(filePath);
    if (incrementalSyncTimer) clearTimeout(incrementalSyncTimer);
    incrementalSyncTimer = setTimeout(() => {
      incrementalSyncTimer = undefined;
      const paths = [...pendingIncrementalPaths];
      pendingIncrementalPaths.clear();
      void runWorkspaceTask(async () => {
        const started = performance.now();
        await workspace?.syncPathsFromDiskAsync(paths, () => shuttingDown);
        profile(`incremental sync (${paths.length} file(s))`, started);
      })
        .then(() => {
          if (shuttingDown) return;
          installFileWatchers();
          finishDocumentMetadataUpdate();
        })
        .catch((err) => {
          output('warn', `incremental workspace sync failed: ${(err as Error).message}`);
        });
    }, INCREMENTAL_SYNC_DELAY_MS);
    if (typeof incrementalSyncTimer.unref === 'function') incrementalSyncTimer.unref();
  };

  documents = new DocumentManager((uri, text, parsed) => {
    if (!workspace || !uriToWorkspacePath(uri)) {
      publishLocalDiagnosticsFor(uri, parsed, text);
      return;
    }
    const located = workspace.locate(uri);
    if (located.project && isIgnoredUri(located.project, uri)) {
      sendDiagnostics(uri, []);
      return;
    }
    if (!located.project) {
      publishLocalDiagnosticsFor(uri, parsed, text);
      return;
    }
    if (located.file && located.file.text === text) {
      if (usableWorkspace()) {
        publishDiagnosticsFor(uri, { parsed, text, onlyIfChanged: true });
      } else {
        void ensureMetadataFresh()
          .then(() => {
            if (!shuttingDown) {
              publishDiagnosticsFor(uri, { parsed, text, onlyIfChanged: true });
            }
          })
          .catch((err) => {
            output('warn', `document diagnostics update failed: ${(err as Error).message}`);
          });
      }
      return;
    }
    void runWorkspaceTask(async () => {
      await workspace?.updateOpenDocumentAsync(uri, text, parsed, () => shuttingDown, false);
    })
      .then(() => {
        finishDocumentMetadataUpdate();
      })
      .catch((err) => {
        output('warn', `document update failed: ${(err as Error).message}`);
      });
  }, options.debounceMs ?? 40);

  let workspaceWatcherTimer: NodeJS.Timeout | undefined;
  let installFileWatchers = (): void => {};
  const scheduleWorkspaceReload = (): void => {
    markMetadataDirty();
    if (workspaceWatcherTimer) clearTimeout(workspaceWatcherTimer);
    workspaceWatcherTimer = setTimeout(() => {
      workspaceWatcherTimer = undefined;
      const version = workspaceMutationVersion;
      void runWorkspaceTask(async () => {
        await workspace?.reloadAsync(() => shuttingDown);
        installFileWatchers();
      })
        .then(() => {
          if (shuttingDown) return;
          if (workspaceMutationVersion === version && !workspaceWatcherTimer) {
            metadataDirty = false;
          }
          workspaceSettled = true;
          refreshSemanticTokens();
          republishAllDiagnostics();
          pruneWorkspaceScanDiagnostics();
        })
        .catch((err) => {
          output('warn', `workspace reload failed: ${(err as Error).message}`);
        });
    }, 100);
    if (typeof workspaceWatcherTimer.unref === 'function') workspaceWatcherTimer.unref();
  };

  const pathHasIndexedFilesUnder = (target: string): boolean =>
    workspace?.getProjects().some((project) =>
      project.getFiles().some(
        (file) =>
          file.path === target || file.path.startsWith(`${target}${path.sep}`),
      ),
    ) ?? false;

  let lastWatcherSignature = '';
  installFileWatchers = (): void => {
    if (!workspace) return;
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
    const signature = JSON.stringify([
      roots,
      [...externalDirs.entries()]
        .map(([dir, names]) => [dir, [...names].sort()])
        .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
    ]);
    if (signature === lastWatcherSignature && fileWatchers.length > 0) return;
    lastWatcherSignature = signature;
    for (const watcher of fileWatchers) {
      try {
        watcher.close();
      } catch {
        // игнорируем
      }
    }
    fileWatchers.length = 0;
    const isSkippedWatchPath = (name: string): boolean =>
      name
        .split(/[\\/]/)
        .some(
          (segment) =>
            segment === '.git' ||
            segment === 'node_modules' ||
            segment === '.parser3-apus',
        );
    for (const root of roots) {
      try {
        const watcher = fs.watch(root, { recursive: true }, (_event, filename) => {
          const name = filename?.toString() ?? '';
          if (!name) {
            scheduleWorkspaceReload();
            return;
          }
          if (isSkippedWatchPath(name)) return;
          const full = path.join(root, name);
          const isGitignore = /(^|[\\/])\.gitignore$/i.test(name);
          if (isGitignore || workspace?.requiresFullReloadForPath(full)) {
            scheduleWorkspaceReload();
            return;
          }
          if (!/\.(p|pt|html|htm)$/i.test(name)) {
            let isDirectory = false;
            try {
              isDirectory = fs.statSync(full).isDirectory();
            } catch {
              // Путь удалён или переименован.
            }
            if (isDirectory) {
              const project = workspace?.findProjectForPath(full);
              if (project && !project.isIgnoredPath(full, true)) scheduleWorkspaceReload();
              return;
            }
            if (pathHasIndexedFilesUnder(full)) {
              scheduleWorkspaceReload();
            }
            return;
          }
          const project = workspace?.findProjectForPath(full);
          if (project?.isIgnoredPath(full)) return;
          scheduleIncrementalSync(full);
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
    for (const [dir, names] of externalDirs) {
      try {
        const watcher = fs.watch(dir, (_event, filename) => {
          if (filename && !names.has(filename.toString())) return;
          if (!filename) {
            scheduleWorkspaceReload();
            return;
          }
          const full = path.join(dir, filename.toString());
          if (workspace?.requiresFullReloadForPath(full)) {
            scheduleWorkspaceReload();
          } else {
            scheduleIncrementalSync(full);
          }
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
    const initialWorkspace = WorkspaceManager.createDeferred(
      roots,
      catalogManager.getSnapshot(),
    );
    workspace = initialWorkspace;
    const initialTask = runWorkspaceTask(async () => {
      const started = performance.now();
      await initialWorkspace.updateSnapshotsAsync(
        (root) => catalogManager!.getSnapshotForRoot(root),
        () => shuttingDown,
      );
      profile('initial workspace index', started);
      workspaceSettled = true;
    });
    workspaceReady = initialTask
      .then(() => {
        if (shuttingDown) return;
        if (watch) installFileWatchers();
        refreshSemanticTokens();
        republishAllDiagnostics();
        pruneWorkspaceScanDiagnostics();
      })
      .catch((err) => {
        output('warn', `workspace initialization failed: ${(err as Error).message}`);
      });
    catalogManager.subscribe((_snapshot, errors) => {
      markMetadataDirty();
      const version = workspaceMutationVersion;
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
      })
        .then(() => {
          if (shuttingDown) return;
          if (workspaceMutationVersion === version) metadataDirty = false;
          workspaceSettled = true;
          refreshSemanticTokens();
          republishAllDiagnostics();
          pruneWorkspaceScanDiagnostics();
        })
        .catch((err) => {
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
        completionProvider: {
          triggerCharacters: ['^', '$', '.', ':', '@', '#'],
        },
        signatureHelpProvider: {
          triggerCharacters: ['[', '(', ';'],
        },
        renameProvider: { prepareProvider: true },
        codeActionProvider: {
          codeActionKinds: [CodeActionKind.QuickFix, CodeActionKind.RefactorExtract],
        },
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
        experimental: {
          parser3ApusLlm: llmCapabilities(),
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
    if (metadataRefreshTimer) clearTimeout(metadataRefreshTimer);
    if (incrementalSyncTimer) clearTimeout(incrementalSyncTimer);
    if (workspaceWatcherTimer) clearTimeout(workspaceWatcherTimer);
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
      markMetadataDirty();
      const version = workspaceMutationVersion;
      await runWorkspaceTask(async () => {
        catalogManager?.setProjectRoots(roots);
        await rebuildWorkspaceNow();
      });
      if (shuttingDown) return;
      if (workspaceMutationVersion === version) metadataDirty = false;
      workspaceSettled = true;
      if (options.watch !== false) installFileWatchers();
      refreshSemanticTokens();
      republishAllDiagnostics();
      pruneWorkspaceScanDiagnostics();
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
    sendDiagnostics(uri, []);
    void runWorkspaceTask(async () => {
      await workspace?.closeDocumentAsync(uri, () => shuttingDown);
    })
      .then(() => {
        finishDocumentMetadataUpdate();
      })
      .catch((err) => {
        output('warn', `document close update failed: ${(err as Error).message}`);
      });
  });

  connection.onDefinition(async (params, token) => {
    if (token.isCancellationRequested) return [];
    await workspaceReady;
    if (token.isCancellationRequested) return [];
    await ensureMetadataFresh();
    if (token.isCancellationRequested) return [];
    if (!workspace || isIgnoredDocument(params.textDocument.uri)) return [];
    documents.ensureParsed(params.textDocument.uri);
    return getDefinition(
      workspace,
      params.textDocument.uri,
      params.position,
      () => token.isCancellationRequested,
    );
  });

  connection.onReferences(async (params, token) => {
    if (token.isCancellationRequested) return [];
    await workspaceReady;
    if (token.isCancellationRequested) return [];
    await ensureMetadataFresh();
    if (token.isCancellationRequested) return [];
    if (!workspace || isIgnoredDocument(params.textDocument.uri)) return [];
    documents.ensureParsed(params.textDocument.uri);
    return getReferences(
      workspace,
      params.textDocument.uri,
      params.position,
      params.context.includeDeclaration,
      () => token.isCancellationRequested,
    );
  });

  connection.onHover(async (params, token) => {
    if (token.isCancellationRequested || !workspace) return null;
    const uri = params.textDocument.uri;
    const located = workspace.locate(uri);
    if (located.project && isIgnoredUri(located.project, uri)) return null;
    const state = documents.ensureParsed(uri);
    if (state && located.project) {
      const text = state.document.getText();
      const fresh = freshOpenDocument(uri, text);
      const file = fresh ? fresh.file : localFileFor(uri, text, state.parsed);
      return getHoverForFile(fresh?.project ?? located.project, file, params.position, {
        isCancelled: () => token.isCancellationRequested,
        useVariableIndex: fresh !== undefined,
      });
    }
    // Закрытый файл берём из готового индекса, не дожидаясь его обновления.
    if (located.file && located.project && usableWorkspace()) {
      return getHoverForFile(located.project, located.file, params.position, {
        isCancelled: () => token.isCancellationRequested,
      });
    }
    return null;
  });

  connection.onCompletion(async (params, token) => {
    if (token.isCancellationRequested || !workspace) return [];
    const uri = params.textDocument.uri;
    const located = workspace.locate(uri);
    if (located.project && isIgnoredUri(located.project, uri)) return [];
    const state = documents.ensureParsed(uri);
    if (state && located.project) {
      const text = state.document.getText();
      const fresh = freshOpenDocument(uri, text);
      const file = fresh ? fresh.file : localFileFor(uri, text, state.parsed);
      return getCompletionsForFile(fresh?.project ?? located.project, file, params.position, {
        isCancelled: () => token.isCancellationRequested,
      });
    }
    if (located.file && located.project && usableWorkspace()) {
      return getCompletionsForFile(located.project, located.file, params.position, {
        isCancelled: () => token.isCancellationRequested,
      });
    }
    return [];
  });

  connection.onSignatureHelp(async (params, token) => {
    if (token.isCancellationRequested || !workspace) return null;
    const uri = params.textDocument.uri;
    const located = workspace.locate(uri);
    if (located.project && isIgnoredUri(located.project, uri)) return null;
    const state = documents.ensureParsed(uri);
    if (state && located.project) {
      const text = state.document.getText();
      const fresh = freshOpenDocument(uri, text);
      const file = fresh ? fresh.file : localFileFor(uri, text, state.parsed);
      return getSignatureHelpForFile(fresh?.project ?? located.project, file, params.position, {
        isCancelled: () => token.isCancellationRequested,
      });
    }
    if (located.file && located.project && usableWorkspace()) {
      return getSignatureHelpForFile(located.project, located.file, params.position, {
        isCancelled: () => token.isCancellationRequested,
      });
    }
    return null;
  });

  connection.onPrepareRename(async (params, token) => {
    if (token.isCancellationRequested) return null;
    await workspaceReady;
    if (token.isCancellationRequested) return null;
    await ensureMetadataFresh();
    if (token.isCancellationRequested) return null;
    if (!workspace || isIgnoredDocument(params.textDocument.uri)) return null;
    documents.ensureParsed(params.textDocument.uri);
    return getPrepareRename(
      workspace,
      params.textDocument.uri,
      params.position,
      () => token.isCancellationRequested,
    );
  });

  connection.onRenameRequest(async (params, token) => {
    if (token.isCancellationRequested) return null;
    await workspaceReady;
    if (token.isCancellationRequested) return null;
    await ensureMetadataFresh();
    if (token.isCancellationRequested) return null;
    if (!workspace || isIgnoredDocument(params.textDocument.uri)) return null;
    documents.ensureParsed(params.textDocument.uri);
    const result = getRenameEdits(
      workspace,
      params.textDocument.uri,
      params.position,
      params.newName,
      () => token.isCancellationRequested,
    );
    if (token.isCancellationRequested) return null;
    if ('error' in result) {
      throw new ResponseError(ErrorCodes.InvalidParams, result.error);
    }
    return result.edit;
  });

  connection.onCodeAction(async (params, token) => {
    if (token.isCancellationRequested) return [];
    const uri = params.textDocument.uri;
    const state = documents.ensureParsed(uri);
    if (!state) return [];
    if (isIgnoredDocument(uri)) return [];
    const localFile = localFileFor(uri, state.document.getText(), state.parsed);
    const diagnostics = resolveCodeActionDiagnostics(
      localFile,
      params.context.diagnostics ?? [],
      publishedDiagnostics.get(uri),
      diagnosticRules,
      () => token.isCancellationRequested,
    );
    if (token.isCancellationRequested) return [];
    const fresh = freshOpenDocument(uri, localFile.text);
    const actions = getCodeActionsForFile(
      fresh?.project,
      fresh?.file ?? localFile,
      params.range.start,
      diagnostics,
      () => token.isCancellationRequested,
    );
    const located = workspace?.locate(uri);
    const refactorProject = fresh?.project ?? located?.project;
    if (!refactorProject) return actions;
    const refactorActions = getRefactorCodeActionsForFile(
      refactorProject,
      fresh?.file ?? localFile,
      params.range,
      () => token.isCancellationRequested,
    );
    return [...actions, ...refactorActions];
  });

  connection.onDocumentHighlight(async (params, token) => {
    if (token.isCancellationRequested) return null;
    if (isIgnoredDocument(params.textDocument.uri)) return null;
    const state = documents.ensureParsed(params.textDocument.uri);
    if (!state) return null;
    if (token.isCancellationRequested) return null;
    let resolveCall: Parameters<typeof getDocumentHighlights>[3];
    let foreachScopes: Parameters<typeof getDocumentHighlights>[4];
    const fresh = freshOpenDocument(params.textDocument.uri, state.document.getText());
    if (fresh) {
      const project = fresh.project;
      const file = fresh.file;
      resolveCall = (call: CallSite) => project.resolveCall(file, call);
      foreachScopes = project.getForeachBindings(file).map((binding) => binding.scope);
    }
    return getDocumentHighlights(
      state.parsed,
      state.document.getText(),
      params.position,
      resolveCall,
      foreachScopes,
    );
  });

  connection.onDocumentLinks(async (params) => {
    const state = documents.ensureParsed(params.textDocument.uri);
    if (!state) return [];
    if (isIgnoredDocument(params.textDocument.uri)) return [];
    const text = state.document.getText();
    const localFile = localFileFor(params.textDocument.uri, text, state.parsed);
    const fresh = freshOpenDocument(params.textDocument.uri, text);
    if (fresh) return getDocumentLinks(fresh.file, fresh.project);
    const project = workspace?.locate(params.textDocument.uri).project;
    return getLocalDocumentLinks(localFile, project?.getDocumentRoot());
  });

  connection.onDocumentSymbol(async (params) => {
    if (isIgnoredDocument(params.textDocument.uri)) return [];
    const state = documents.ensureParsed(params.textDocument.uri);
    if (!state) return [];
    return getDocumentSymbols(state.parsed, state.document.getText());
  });

  connection.onWorkspaceSymbol(async (params, token) => {
    if (token.isCancellationRequested) return [];
    await workspaceReady;
    if (token.isCancellationRequested) return [];
    await ensureMetadataFresh();
    if (token.isCancellationRequested) return [];
    if (!workspace) return [];
    return getWorkspaceSymbols(
      workspace,
      params.query ?? '',
      () => token.isCancellationRequested,
    );
  });

  connection.languages.semanticTokens.on(async (params) => {
    const state = documents.ensureParsed(params.textDocument.uri);
    if (!state) return { data: [] };
    if (isIgnoredDocument(params.textDocument.uri)) return { data: [] };
    const text = state.document.getText();
    const localFile = localFileFor(params.textDocument.uri, text, state.parsed);
    const fresh = freshOpenDocument(params.textDocument.uri, text);
    if (fresh) {
      return {
        data: computeSemanticTokens(fresh.file, fresh.project, fresh.project.getSnapshot()),
      };
    }
    return { data: computeLocalSemanticTokens(localFile) };
  });

  connection.onExecuteCommand(() => {
    // Команды расширения выполняются в клиенте; на сервере выполнять нечего.
    return null;
  });

  connection.onRequest(
    'parser3-apus/refactor',
    async (
      params: unknown,
      token,
    ): Promise<{ applied: boolean; error?: string; notice?: string }> => {
      await workspaceReady;
      await ensureMetadataFresh();
      if (token.isCancellationRequested) {
        return { applied: false, error: 'Операция отменена' };
      }
      if (!workspace || !params || typeof params !== 'object') {
        return { applied: false, error: 'Workspace не загружен' };
      }
      const payload = params as {
        uri?: unknown;
        range?: { start?: unknown; end?: unknown };
        newName?: unknown;
        kind?: unknown;
      };
      if (
        typeof payload.uri !== 'string' ||
        typeof payload.newName !== 'string' ||
        !payload.range ||
        !isRefactorPosition(payload.range.start) ||
        !isRefactorPosition(payload.range.end)
      ) {
        return { applied: false, error: 'Некорректные параметры рефакторинга' };
      }
      const range = {
        start: payload.range.start,
        end: payload.range.end,
      };
      const cancel = () => token.isCancellationRequested;
      const state = documents.ensureParsed(payload.uri);
      if (state) {
        workspace.updateOpenDocument(
          payload.uri,
          state.document.getText(),
          state.parsed,
        );
      }
      let result: RefactorResult;
      if (payload.kind === 'extractMethod') {
        result = getExtractMethodEdits(
          workspace,
          payload.uri,
          range,
          payload.newName,
          cancel,
        );
      } else if (payload.kind === 'introduceVariable') {
        result = getIntroduceVariableEdits(
          workspace,
          payload.uri,
          range,
          payload.newName,
          cancel,
        );
      } else {
        result = { error: 'Неизвестный вид рефакторинга' };
      }
      if ('error' in result) return { applied: false, error: result.error };
      if (token.isCancellationRequested) {
        return { applied: false, error: 'Операция отменена' };
      }
      const applied = await connection.workspace.applyEdit(result.edit);
      if (!applied.applied) {
        return { applied: false, error: 'Не удалось применить правки' };
      }
      return {
        applied: true,
        ...(result.notice ? { notice: result.notice } : {}),
      };
    },
  );

  const clearLintDiagnostics = (): number => {
    const clearedUris = new Set<string>(workspaceScan.keys());
    for (const uri of documents.uris()) clearedUris.add(uri);
    for (const uri of clearedUris) sendDiagnostics(uri, []);
    workspaceScan.clear();
    return clearedUris.size;
  };

  const restoreLintSnapshot = (
    diagnosticsSnapshot: Map<string, PublishedDiagnosticsSnapshot>,
    scanSnapshot: Map<string, Diagnostic[]>,
  ): void => {
    for (const uri of [...publishedDiagnostics.keys()]) {
      if (!diagnosticsSnapshot.has(uri)) sendDiagnostics(uri, []);
    }
    for (const [uri, published] of diagnosticsSnapshot) {
      sendDiagnostics(uri, published.diagnostics, {
        ...(published.text !== undefined ? { text: published.text } : {}),
      });
    }
    workspaceScan = scanSnapshot;
  };

  connection.onRequest('parser3-apus/clearLintDiagnostics', (): { cleared: number } => ({
    cleared: clearLintDiagnostics(),
  }));

  connection.onRequest(
    'parser3-apus/lintFile',
    async (params: unknown): Promise<WorkspaceLintFileResult | null> => {
      await workspaceReady;
      await ensureMetadataFresh();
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
      sendDiagnostics(uri, diagnostics);
      workspaceScan = new Map([[uri, diagnostics]]);
      return { uri, relativePath, diagnostics };
    },
  );

  connection.onRequest(
    'parser3-apus/lintWorkspace',
    async (_params: unknown, token): Promise<WorkspaceLintResult> => {
      await workspaceReady;
      await ensureMetadataFresh();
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
      const snapshotDiagnostics = new Map(publishedDiagnostics);
      const snapshotScan = new Map(workspaceScan);
      const result = await lintWorkspace(
        workspace,
        diagnosticRules,
        () => token.isCancellationRequested,
        {
          onFileChecked: (file) => {
            sendDiagnostics(file.uri, file.diagnostics);
          },
          onProgress: (progress) => {
            void connection.sendNotification(WORKSPACE_LINT_PROGRESS_NOTIFICATION, progress);
          },
        },
      );
      if (result.cancelled) {
        restoreLintSnapshot(snapshotDiagnostics, snapshotScan);
        return result;
      }
      const next = new Map<string, Diagnostic[]>();
      for (const folder of result.folders) {
        for (const file of folder.files) {
          next.set(file.uri, file.diagnostics);
        }
      }
      for (const uri of workspaceScan.keys()) {
        if (!next.has(uri)) sendDiagnostics(uri, []);
      }
      workspaceScan = next;
      return result;
    },
  );


  const llmRequest = async <T>(
    params: Record<string, unknown>,
    token: { isCancellationRequested?: boolean },
    mode: 'workspaceRequired' | 'inline',
    run: (req: LlmRequestBase) => LlmEnvelope<T>,
  ): Promise<LlmEnvelope<T>> => {
    if (token.isCancellationRequested) {
      throw new ResponseError(-32800, 'Request cancelled');
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (token.isCancellationRequested) {
      throw new ResponseError(-32800, 'Request cancelled');
    }
    const snapshotResult = getLlmSnapshot(params.uri, params.version);
    if (!snapshotResult.ok) return snapshotResult.envelope as LlmEnvelope<T>;
    const requestResult = buildLlmRequest(snapshotResult.snapshot, mode);
    if (!requestResult.ok) return requestResult.envelope as LlmEnvelope<T>;
    const req = {
      ...requestResult.req,
      isCancelled: () => token.isCancellationRequested === true,
    };
    return run(req);
  };

  connection.onRequest(LLM_METHODS.docsTrigger, async (params: unknown, token) => {
    const payload = requireLlmParams(params);
    if (!validLlmPosition(payload.position)) {
      return errorEnvelope('invalidParams', typeof payload.uri === 'string' ? payload.uri : undefined);
    }
    return llmRequest(payload, token, 'workspaceRequired', (req) =>
      handleDocsTrigger(req, payload.position as InlineContextParams['position']),
    );
  });

  connection.onRequest(LLM_METHODS.docsContext, async (params: unknown, token) => {
    const payload = requireLlmParams(params);
    if (!validLlmPosition(payload.position)) {
      return errorEnvelope('invalidParams', typeof payload.uri === 'string' ? payload.uri : undefined);
    }
    if (
      payload.maxChars !== undefined &&
      typeof payload.maxChars !== 'number'
    ) {
      return errorEnvelope('invalidParams', typeof payload.uri === 'string' ? payload.uri : undefined);
    }
    return llmRequest(payload, token, 'workspaceRequired', (req) =>
      handleDocsContext(
        req,
        payload.position as InlineContextParams['position'],
        payload.maxChars as number | undefined,
      ),
    );
  });

  connection.onRequest(LLM_METHODS.inlineContext, async (params: unknown, token) => {
    const payload = requireLlmParams(params);
    if (!validLlmPosition(payload.position)) {
      return errorEnvelope('invalidParams', typeof payload.uri === 'string' ? payload.uri : undefined);
    }
    if (payload.selection !== undefined && !validLlmRange(payload.selection)) {
      return errorEnvelope('invalidParams', typeof payload.uri === 'string' ? payload.uri : undefined);
    }
    return llmRequest(payload, token, 'inline', (req) =>
      handleInlineContext(req, {
        position: payload.position as InlineContextParams['position'],
        ...(payload.selection !== undefined
          ? { selection: payload.selection as InlineContextParams['selection'] }
          : {}),
        maxPrefixChars: payload.maxPrefixChars,
        maxSuffixChars: payload.maxSuffixChars,
        maxContextChars: payload.maxContextChars,
      }),
    );
  });

  connection.onRequest(LLM_METHODS.fixContext, async (params: unknown, token) => {
    const payload = requireLlmParams(params);
    if (
      !payload.diagnostic ||
      typeof payload.diagnostic !== 'object' ||
      typeof (payload.diagnostic as { code?: unknown }).code !== 'string' ||
      !validLlmRange((payload.diagnostic as { range?: unknown }).range)
    ) {
      return errorEnvelope('invalidParams', typeof payload.uri === 'string' ? payload.uri : undefined);
    }
    if (payload.maxChars !== undefined && typeof payload.maxChars !== 'number') {
      return errorEnvelope('invalidParams', typeof payload.uri === 'string' ? payload.uri : undefined);
    }
    return llmRequest(payload, token, 'workspaceRequired', (req) =>
      handleFixContext(
        req,
        payload.diagnostic as FixDiagnosticRef,
        payload.maxChars as number | undefined,
      ),
    );
  });

  connection.onRequest(LLM_METHODS.validateDocs, async (params: unknown, token) => {
    const payload = requireLlmParams(params);
    if (!payload.target || typeof payload.target !== 'object' || typeof payload.candidate !== 'string') {
      return errorEnvelope('invalidParams', typeof payload.uri === 'string' ? payload.uri : undefined);
    }
    return llmRequest(payload, token, 'workspaceRequired', (req) =>
      handleValidateDocs(req, payload.target, payload.candidate),
    );
  });

  connection.onRequest(LLM_METHODS.validateDocsEdit, async (params: unknown, token) => {
    const payload = requireLlmParams(params);
    if (
      !payload.target ||
      typeof payload.target !== 'object' ||
      !payload.edit ||
      typeof payload.edit !== 'object' ||
      !validLlmRange((payload.edit as { range?: unknown }).range)
    ) {
      return errorEnvelope('invalidParams', typeof payload.uri === 'string' ? payload.uri : undefined);
    }
    return llmRequest(payload, token, 'workspaceRequired', (req) =>
      handleValidateDocsEdit(req, payload.target as DocsTarget, payload.edit as TextEdit),
    );
  });

  connection.onRequest(LLM_METHODS.validateCandidateEdit, async (params: unknown, token) => {
    const payload = requireLlmParams(params);
    if (
      !payload.diagnostic ||
      typeof payload.diagnostic !== 'object' ||
      typeof (payload.diagnostic as { code?: unknown }).code !== 'string' ||
      !validLlmRange((payload.diagnostic as { range?: unknown }).range) ||
      !payload.edit ||
      typeof payload.edit !== 'object' ||
      !validLlmRange((payload.edit as { range?: unknown }).range)
    ) {
      return errorEnvelope('invalidParams', typeof payload.uri === 'string' ? payload.uri : undefined);
    }
    return llmRequest(payload, token, 'workspaceRequired', (req) =>
      handleValidateCandidateEdit(
        req,
        payload.diagnostic as FixDiagnosticRef,
        payload.edit as TextEdit,
      ),
    );
  });

  await connection.listen();
}
