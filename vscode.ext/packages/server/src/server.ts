import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import {
  CodeActionKind,
  Diagnostic,
  DidChangeTextDocumentParams,
  ErrorCodes,
  InitializeParams,
  InitializeResult,
  ProposedFeatures,
  ResponseError,
  createConnection,
} from 'vscode-languageserver/node';
import { CallSite, ParseResult, parse } from '@parser3-apus/parser';
import { CatalogManager } from '@parser3-apus/catalog';
import { DocumentManager } from './documents';
import { DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES } from './class-prefixes';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  collectDiagnostics,
  localDiagnosticRuleSettings,
  parseDiagnosticRuleSettings,
  parseMethodDocMarkerClassPrefixes,
} from './diagnostics';
import { resolveDocumentLinks, resolveLocalDocumentLinks } from './document-links';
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
  cancelledWorkspaceLintResult,
  emptyWorkspaceLintSummary,
  isWorkspaceLintFile,
  lintWorkspace,
  WORKSPACE_LINT_PROGRESS_NOTIFICATION,
  WorkspaceLintFileMeta,
  WorkspaceLintFileResult,
  WorkspaceLintFolderResult,
  WorkspaceLintProgress,
  WorkspaceLintResult,
} from './lint-workspace';
import { ClientUriMapper, fileUrlCodec, pathCodec } from './client-uris';
import {
  IndexedFile,
  ProjectIndex,
  TextRangeLocation,
  WorkspaceManager,
  canonicalPath,
} from './project';
import { computeLocalSemanticTokens, computeSemanticTokens, semanticTokensLegend } from './semantic';
import { packageVersion } from './version';
import { relativePathInside } from './util';

const METADATA_REFRESH_DELAY_MS = 350;
const INCREMENTAL_SYNC_DELAY_MS = 100;

interface SendDiagnosticsOptions {
  text?: string;
  onlyIfChanged?: boolean;
  forget?: boolean;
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

function normalizeRoots(paths: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of paths) {
    if (!raw) continue;
    const canonical = canonicalPath(raw);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    result.push(canonical);
  }
  return result;
}

function sameRoots(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((root, index) => root === right[index]);
}

function clientRootEntriesFromInitialize(
  params: InitializeParams,
): Array<{ uri: string; canonicalPath: string }> {
  const entries: Array<{ uri: string; canonicalPath: string }> = [];
  if (params.workspaceFolders && params.workspaceFolders.length > 0) {
    for (const folder of params.workspaceFolders) {
      const folderPath = uriToWorkspacePath(folder.uri);
      if (folderPath) entries.push({ uri: folder.uri, canonicalPath: canonicalPath(folderPath) });
    }
  } else if (params.rootUri) {
    const rootPath = uriToWorkspacePath(params.rootUri);
    if (rootPath) entries.push({ uri: params.rootUri, canonicalPath: canonicalPath(rootPath) });
  } else if (params.rootPath) {
    entries.push({
      uri: pathToFileURL(params.rootPath).href,
      canonicalPath: canonicalPath(params.rootPath),
    });
  }
  return entries;
}


export async function startServer(options: ServerOptions = {}): Promise<void> {
  const connection = createConnection(ProposedFeatures.all);
  let catalogManager: CatalogManager | undefined;
  let workspace: WorkspaceManager | undefined;
  let roots: string[] = [];
  let diagnosticRules: DiagnosticRuleSettings = { ...DEFAULT_DIAGNOSTIC_RULES };
  let methodDocMarkerClassPrefixes: string[] = [
    ...DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES,
  ];
  interface WorkspaceScanEntry {
    uri: string;
    diagnostics: Diagnostic[];
  }
  let workspaceScan = new Map<string, WorkspaceScanEntry>();
  let lastWorkspaceScan = new Map<string, { diagnostics: Diagnostic[]; epoch: number }>();
  let suspended = new Map<string, WorkspaceScanEntry>();
  let diagnosticsEpoch = 1;
  const publishedDiagnostics = new Map<string, PublishedDiagnosticsSnapshot>();
  const sendDiagnostics = (
    uri: string,
    diagnostics: Diagnostic[],
    options: SendDiagnosticsOptions = {},
  ): void => {
    const { text, onlyIfChanged = false, forget = false } = options;
    if (forget) {
      publishedDiagnostics.delete(uri);
      connection.sendDiagnostics({ uri, diagnostics: [] });
      return;
    }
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
  const platformCodec = pathCodec(process.platform);
  const platformUrl = fileUrlCodec(process.platform);
  const mapper = new ClientUriMapper({
    platform: process.platform,
    path: platformCodec,
    url: platformUrl,
  });
  let clientRootEntries: Array<{ uri: string; canonicalPath: string }> = [];
  let appliedRootsSnapshot = new Map<string, string[]>();
  let pendingRootTransitions = new Map<
    string,
    { from: string[]; to: string[] }
  >();
  const rootsByCanonicalRoot = (
    entries: Array<{ uri: string; canonicalPath: string }>,
  ): Map<string, string[]> => {
    const result = new Map<string, string[]>();
    for (const entry of entries) {
      const list = result.get(entry.canonicalPath) ?? [];
      list.push(entry.uri);
      result.set(entry.canonicalPath, list);
    }
    return result;
  };
  const canonicalPathForUri = (uri: string): string | null => {
    const fsPath = uriToWorkspacePath(uri);
    return fsPath ? canonicalPath(fsPath) : null;
  };
  const requestContext = (uri: string) => ({
    uri,
    canonicalPath: canonicalPathForUri(uri),
  });
  const canonicalPathFromFileUri = (uri: string): string | null => {
    if (!uri.startsWith('file:')) return null;
    try {
      return platformCodec.normalize(platformUrl.fileURLToPath(uri));
    } catch {
      return null;
    }
  };
  const mapOutgoingUri = (
    uri: string,
    context?: { uri: string; canonicalPath: string | null },
    local = false,
  ): string => {
    if (!uri.startsWith('file:')) {
      return mapper.toClientUri({ uri }, context);
    }
    const decoded = canonicalPathFromFileUri(uri);
    if (!decoded) return uri;
    const canonical = local ? canonicalPath(decoded) : decoded;
    return mapper.toClientUri({ canonicalPath: canonical }, context);
  };
  const mapLocation = <T extends { uri: string }>(
    location: T,
    context?: { uri: string; canonicalPath: string | null },
  ): T => ({ ...location, uri: mapOutgoingUri(location.uri, context) });
  const mapLocations = (
    locations: TextRangeLocation[],
    context?: { uri: string; canonicalPath: string | null },
  ): TextRangeLocation[] => locations.map((location) => mapLocation(location, context));
  const mapWorkspaceEdit = (
    edit: import('vscode-languageserver/node').WorkspaceEdit,
    context?: { uri: string; canonicalPath: string | null },
  ): import('vscode-languageserver/node').WorkspaceEdit => {
    if (!edit.changes) return edit;
    const changes: Record<string, import('vscode-languageserver/node').TextEdit[]> = {};
    for (const [uri, edits] of Object.entries(edit.changes)) {
      const mapped = mapOutgoingUri(uri, context);
      const list = changes[mapped] ?? [];
      list.push(...edits);
      changes[mapped] = list;
    }
    return { ...edit, changes };
  };
  const mapCodeAction = (
    action: import('vscode-languageserver/node').CodeAction,
    context?: { uri: string; canonicalPath: string | null },
  ): import('vscode-languageserver/node').CodeAction => {
    const mapped: import('vscode-languageserver/node').CodeAction = { ...action };
    if (action.edit) mapped.edit = mapWorkspaceEdit(action.edit, context);
    if (action.command) {
      const command = { ...action.command };
      if (Array.isArray(command.arguments)) {
        command.arguments = command.arguments.map((arg) => {
          if (arg && typeof arg === 'object' && typeof (arg as { uri?: unknown }).uri === 'string') {
            return { ...(arg as object), uri: mapOutgoingUri((arg as { uri: string }).uri, context) };
          }
          return arg;
        });
      }
      mapped.command = command;
    }
    return mapped;
  };
  const fileWatchers: fs.FSWatcher[] = [];
  let documents: DocumentManager;
  let shuttingDown = false;
  let workspaceSettled = false;
  let workspaceBusy = false;
  let workspaceReady: Promise<void> = Promise.resolve();
  let clientSupportsWorkspaceFolders = false;
  let workspaceFoldersSubscribed = false;
  let suppressCatalogWorkspaceTask = false;
  let stateQueueTail: Promise<void> = Promise.resolve();
  const enqueueStateTask = <T>(task: () => Promise<T> | T): Promise<T> => {
    const run = async (): Promise<T> => {
      return await task();
    };
    const result = stateQueueTail.then(run, run);
    stateQueueTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  // Внешние и таймерные задачи обязаны проходить через FIFO-очередь целиком;
  // внутри уже выполняющейся FIFO-задачи workspace обновляется напрямую.
  const runWorkspaceTask = <T>(task: () => Promise<T>): Promise<T> => {
    const execute = async (): Promise<T> => {
      workspaceBusy = true;
      try {
        return await task();
      } finally {
        workspaceBusy = false;
      }
    };
    const run = enqueueStateTask(execute);
    workspaceReady = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const enqueueAfterCurrent = <T>(task: () => Promise<T> | T): void => {
    void enqueueStateTask(task);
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
      const refresh = connection.languages.semanticTokens.refresh?.();
      void Promise.resolve(refresh).catch(() => {
        // Клиент может не поддерживать refresh или ещё не зарегистрировать обработчик.
      });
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
      await workspace.setRootsAsync(
        roots,
        () => shuttingDown,
        (root) => manager.getSnapshotForRoot(root),
      );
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
    if (located.file && located.project) {
      const canonical = located.file.path;
      const state = documents.ensureParsed(uri, {
        notify: false,
        canonicalPath: canonical,
      });
      const content = text ?? state?.document.getText() ?? located.file.text;
      const parseResult = parsed ?? state?.parsed ?? located.file.parse;
      const file: IndexedFile =
        content === located.file.text && parseResult === located.file.parse
          ? located.file
          : {
              ...located.file,
              text: content,
              parse: parseResult,
            };
      sendDiagnostics(
        uri,
        collectDiagnostics({
          file,
          project: located.project,
          rules: diagnosticRules,
          methodDocMarkerClassPrefixes,
        }),
        { text: content, onlyIfChanged },
      );
      return;
    }
    let parseResult = parsed;
    let content = text;
    if (!parseResult || content === undefined) {
      const state = documents.ensureParsed(uri, {
          notify: false,
          ...(canonicalPathForUri(uri) ? { canonicalPath: canonicalPathForUri(uri)! } : {}),
        });
      parseResult = state?.parsed;
      content = state?.document.getText();
    }
    if (!parseResult || content === undefined) {
      sendDiagnostics(uri, [], { onlyIfChanged });
      return;
    }
    const file = localFileFor(uri, content, parseResult);
    sendDiagnostics(
      uri,
      collectDiagnostics({
        file,
        rules: localDiagnosticRules(),
        methodDocMarkerClassPrefixes,
      }),
      { text: content, onlyIfChanged },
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
      const state = documents.ensureParsed(uri, {
          notify: false,
          ...(canonicalPathForUri(uri) ? { canonicalPath: canonicalPathForUri(uri)! } : {}),
        });
      parseResult = state?.parsed;
      content = state?.document.getText();
    }
    if (!parseResult || content === undefined) return;
    const file = localFileFor(uri, content, parseResult);
    sendDiagnostics(
      uri,
      collectDiagnostics({
        file,
        rules: localDiagnosticRules(),
        methodDocMarkerClassPrefixes,
      }),
      { text: content },
    );
  };

  const republishAllDiagnostics = (): void => {
    for (const uri of documents.uris()) {
      publishDiagnosticsFor(uri, { onlyIfChanged: true });
    }
  };

  const liveOpenUris = (): Set<string> => new Set(documents.uris());

  const refreshWorkspaceScanDiagnostics = (): void => {
    if (!workspace) return;
    for (const [canonical, entry] of [...workspaceScan]) {
      if (
        documents.has(pathToFileURL(canonical).href) ||
        mapper.openUrisFor(canonical).length > 0
      ) {
        continue;
      }
      const project = workspace.findProjectForPath(canonical);
      const file = workspace.findFileByUri(pathToFileURL(canonical).href);
      if (!file || !project || project.isIgnoredPath(canonical)) {
        sendDiagnostics(entry.uri, [], { forget: true });
        workspaceScan.delete(canonical);
        lastWorkspaceScan.delete(canonical);
        suspended.delete(canonical);
        continue;
      }
      const diagnostics = collectDiagnostics({
        file,
        project,
        rules: diagnosticRules,
        methodDocMarkerClassPrefixes,
      });
      const nextUri = mapper.primaryUriFor(canonical);
      if (nextUri !== entry.uri) sendDiagnostics(entry.uri, [], { forget: true });
      workspaceScan.set(canonical, { uri: nextUri, diagnostics });
      const last = lastWorkspaceScan.get(canonical);
      if (last) lastWorkspaceScan.set(canonical, { diagnostics, epoch: diagnosticsEpoch });
      sendDiagnostics(nextUri, diagnostics);
    }
  };

  const pruneWorkspaceScanDiagnostics = (): void => {
    if (!workspace) return;
    const available = new Set<string>();
    for (const project of workspace.getProjects()) {
      for (const file of project.getFiles()) {
        if (isWorkspaceLintFile(project, file)) available.add(file.path);
      }
    }
    const open = liveOpenUris();
    for (const [canonical, entry] of [...workspaceScan]) {
      if (open.has(pathToFileURL(canonical).href) || mapper.openUrisFor(canonical).length > 0) {
        workspaceScan.delete(canonical);
        continue;
      }
      if (!available.has(canonical)) {
        sendDiagnostics(entry.uri, [], { forget: true });
        workspaceScan.delete(canonical);
      }
    }
    for (const canonical of [...lastWorkspaceScan.keys()]) {
      if (!available.has(canonical)) lastWorkspaceScan.delete(canonical);
    }
    for (const canonical of [...suspended.keys()]) {
      if (!available.has(canonical)) suspended.delete(canonical);
    }
    const scanUris = new Set([...workspaceScan.values()].map((entry) => entry.uri));
    for (const uri of [...publishedDiagnostics.keys()]) {
      if (open.has(uri) || scanUris.has(uri)) continue;
      sendDiagnostics(uri, [], { forget: true });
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

  const freshFileFor = (
    uri: string,
    text: string,
    parsed: ParseResult,
  ): { file: IndexedFile; project: ProjectIndex | undefined } => {
    const located = workspace?.locate(uri);
    const canonical = canonicalPathForUri(uri);
    const fsPath = uriToWorkspacePath(uri);
    const filePath = canonical ?? fsPath ?? uri;
    if (
      located?.file &&
      located.file.path === filePath &&
      located.file.text === text
    ) {
      return { file: located.file, project: located.project };
    }
    const file: IndexedFile = {
      path: filePath,
      uri: canonical && fsPath ? pathToFileURL(canonical).href : uri,
      text,
      parse: parsed,
      external: false,
    };
    return { file, project: located?.project };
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

  documents = new DocumentManager({ notify: false });
  const debounceMs = options.debounceMs ?? 40;

  interface PendingBuffer {
    uri: string;
    version: number;
    text: string;
  }
  interface PendingSnapshot {
    seq: number;
    docGen: number;
    kind: 'open' | 'change' | 'close';
    sourceUri: string;
    overlaySourceUri: string | null;
    aliases: string[];
    buffers: PendingBuffer[];
    versionByUri: Record<string, number | 'closed'>;
    closedUris: string[];
    closed: boolean;
    canonicalPath: string | null;
  }
  interface PendingState {
    status: 'idle' | 'scheduled' | 'running';
    pending?: PendingSnapshot | undefined;
    timer?: NodeJS.Timeout | undefined;
    taskQueued: boolean;
    seq: number;
    appliedSeq: number;
  }
  interface PublishedDocumentState {
    aliases: string[];
    versionByUri: Record<string, number | 'closed'>;
    closed: boolean;
    docGen: number;
    sourceUri: string;
    textsByUri: Record<string, string>;
  }
  const pendingStates = new Map<string, PendingState>();
  const currentDocGenByCanonical = new Map<string, number>();
  const publishedDocumentStates = new Map<string, PublishedDocumentState>();
  const publishedGenByCanonical = new Map<string, number>();
  const overlayGenByCanonical = new Map<string, number>();
  let docGenCounter = 0;

  const pendingKey = (uri: string): string => canonicalPathForUri(uri) ?? uri;
  const uriClientPathKey = (uri: string): string => {
    if (!uri.startsWith('file:')) return uri;
    try {
      return platformCodec.normalizeForCompare(platformUrl.fileURLToPath(uri));
    } catch {
      return uri;
    }
  };
  const armPendingTimer = (key: string, state: PendingState): void => {
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = undefined;
      state.taskQueued = true;
      void enqueueStateTask(() => runPendingTask(key));
    }, debounceMs);
    if (typeof state.timer.unref === 'function') state.timer.unref();
  };
  const createPendingSnapshot = (
    uri: string,
    kind: 'open' | 'change' | 'close',
    state: PendingState,
  ): PendingSnapshot => {
    docGenCounter++;
    const canonical = uriToWorkspacePath(uri) ? pendingKey(uri) : null;
    if (canonical) currentDocGenByCanonical.set(canonical, docGenCounter);
    const previous = state.pending;
    let closedUris =
      state.status === 'scheduled' && previous ? [...previous.closedUris] : [];
    if (kind === 'close') closedUris = [...new Set([...closedUris, uri])];
    const aliases = canonical
      ? mapper.openUrisFor(canonical)
      : documents.has(uri)
        ? [uri]
        : [];
    const buffers = aliases.map((alias) => ({
      uri: alias,
      version: documents.getVersion(alias) ?? 0,
      text: documents.getText(alias) ?? '',
    }));
    const versionByUri: Record<string, number | 'closed'> = {};
    for (const buffer of buffers) versionByUri[buffer.uri] = buffer.version;
    for (const closedUri of closedUris) versionByUri[closedUri] = 'closed';
    let overlaySourceUri: string | null;
    if (kind === 'close') {
      const canonicalKey = canonical ? platformCodec.normalizeForCompare(canonical) : null;
      overlaySourceUri =
        aliases.find((alias) => uriClientPathKey(alias) === canonicalKey) ??
        aliases[0] ??
        null;
    } else {
      overlaySourceUri = uri;
    }
    return {
      seq: state.seq + 1,
      docGen: docGenCounter,
      kind,
      sourceUri: uri,
      overlaySourceUri,
      aliases,
      buffers,
      versionByUri,
      closedUris,
      closed: aliases.length === 0,
      canonicalPath: canonical,
    };
  };
  const emitPendingPublish = (
    uri: string,
    kind: 'open' | 'change' | 'close',
  ): void => {
    const key = pendingKey(uri);
    let state = pendingStates.get(key);
    if (!state) {
      state = { status: 'idle', taskQueued: false, seq: 0, appliedSeq: 0 };
      pendingStates.set(key, state);
    }
    const snapshot = createPendingSnapshot(uri, kind, state);
    state.seq = snapshot.seq;
    state.pending = snapshot;
    if (kind === 'close') {
      if (state.timer) clearTimeout(state.timer);
      state.timer = undefined;
      if (
        state.status === 'idle' ||
        (state.status === 'scheduled' && !state.taskQueued)
      ) {
        state.status = 'scheduled';
        state.taskQueued = true;
        void enqueueStateTask(() => runPendingTask(key));
      }
    } else if (state.status === 'idle') {
      state.status = 'scheduled';
      armPendingTimer(key, state);
    }
  };
  const publishBufferDiagnostics = (
    canonical: string,
    buffer: PendingBuffer,
    project: ProjectIndex | undefined,
  ): void => {
    const uri = buffer.uri;
    const parsed = parse(buffer.text, { file: canonical });
    const indexed = workspace?.findFileByUri(pathToFileURL(canonical).href);
    const file: IndexedFile = {
      ...(indexed ?? {
        path: canonical,
        uri: pathToFileURL(canonical).href,
        text: buffer.text,
        parse: parsed,
        external: false,
      }),
      path: canonical,
      uri,
      text: buffer.text,
      parse: parsed,
    };
    sendDiagnostics(
      uri,
      collectDiagnostics({
        file,
        ...(project ? { project } : {}),
        rules: project ? diagnosticRules : localDiagnosticRules(),
        methodDocMarkerClassPrefixes,
      }),
      { text: buffer.text },
    );
  };
  const applyPendingSnapshot = (snapshot: PendingSnapshot): void => {
    const canonical = snapshot.canonicalPath;
    if (canonical && workspace) {
      const project = workspace.findProjectForPath(canonical);
      if (snapshot.overlaySourceUri !== null) {
        const buffer = snapshot.buffers.find(
          (entry) => entry.uri === snapshot.overlaySourceUri,
        );
        if (buffer) {
          const parsed = parse(buffer.text, { file: canonical });
          workspace.updateOpenDocumentSync(
            snapshot.overlaySourceUri,
            buffer.text,
            parsed,
            false,
          );
        }
      } else if (snapshot.closed) {
        workspace.removeOpenDocumentOverrideSync(snapshot.sourceUri);
      }
      overlayGenByCanonical.set(canonical, snapshot.docGen);
      const previous = publishedDocumentStates.get(canonical);
      const previousTexts = previous?.textsByUri ?? {};
      const nextTexts: Record<string, string> = {};
      for (const buffer of snapshot.buffers) {
        nextTexts[buffer.uri] = buffer.text;
        if (previousTexts[buffer.uri] === buffer.text) continue;
        const located = workspace.locate(buffer.uri);
        const bufferProject = located.project ?? project;
        if (bufferProject && bufferProject.isIgnoredPath(canonical)) {
          sendDiagnostics(buffer.uri, [], { text: buffer.text });
        } else {
          publishBufferDiagnostics(canonical, buffer, bufferProject);
        }
      }
      const openKeys = new Set(snapshot.aliases.map(uriClientPathKey));
      let primaryDiskUri: string | undefined;
      if (snapshot.closed) {
        const tracked =
          workspaceScan.has(canonical) ||
          lastWorkspaceScan.has(canonical) ||
          suspended.has(canonical);
        if (tracked) {
          suspended.delete(canonical);
          const primary = mapper.primaryUriFor(canonical);
          primaryDiskUri = primary;
          let diskText: string | undefined;
          try {
            diskText = fs.readFileSync(canonical, 'utf8');
          } catch {
            diskText = undefined;
          }
          if (diskText !== undefined && project) {
            const parsed = parse(diskText, { file: canonical });
            const indexed = workspace.findFileByUri(pathToFileURL(canonical).href);
            const file: IndexedFile = {
              ...(indexed ?? {
                path: canonical,
                uri: pathToFileURL(canonical).href,
                text: diskText,
                parse: parsed,
                external: false,
              }),
              text: diskText,
              parse: parsed,
            };
            const diagnostics = collectDiagnostics({
              file,
              project,
              rules: diagnosticRules,
              methodDocMarkerClassPrefixes,
            });
            sendDiagnostics(primary, diagnostics, { text: diskText });
            workspaceScan.set(canonical, { uri: primary, diagnostics });
            lastWorkspaceScan.set(canonical, {
              diagnostics,
              epoch: diagnosticsEpoch,
            });
          } else {
            sendDiagnostics(primary, [], { forget: true });
            workspaceScan.delete(canonical);
            lastWorkspaceScan.delete(canonical);
          }
        }
      }
      for (const closedUri of snapshot.closedUris) {
        if (openKeys.has(uriClientPathKey(closedUri))) continue;
        if (
          primaryDiskUri &&
          uriClientPathKey(closedUri) === uriClientPathKey(primaryDiskUri)
        ) {
          continue;
        }
        sendDiagnostics(closedUri, [], { forget: true });
        delete nextTexts[closedUri];
      }
      publishedDocumentStates.set(canonical, {
        aliases: [...snapshot.aliases],
        versionByUri: { ...snapshot.versionByUri },
        closed: snapshot.closed,
        docGen: snapshot.docGen,
        sourceUri: snapshot.sourceUri,
        textsByUri: nextTexts,
      });
      publishedGenByCanonical.set(canonical, snapshot.docGen);
      return;
    }
    // Документы вне файловой системы (untitled) используют точный URI как ключ.
    for (const buffer of snapshot.buffers) {
      const state = documents.ensureParsed(buffer.uri, { notify: false });
      if (state) {
        publishLocalDiagnosticsFor(buffer.uri, state.parsed, buffer.text);
      }
    }
    for (const closedUri of snapshot.closedUris) {
      if (snapshot.aliases.includes(closedUri)) continue;
      sendDiagnostics(closedUri, [], { forget: true });
    }
    publishedGenByCanonical.set(snapshot.sourceUri, snapshot.docGen);
    overlayGenByCanonical.set(snapshot.sourceUri, snapshot.docGen);
  };
  const runPendingTask = (key: string): void => {
    const state = pendingStates.get(key);
    if (!state) return;
    if (state.status !== 'scheduled' && state.status !== 'running') return;
    if (!state.pending) {
      if (state.timer) clearTimeout(state.timer);
      state.timer = undefined;
      state.status = 'idle';
      state.taskQueued = false;
      return;
    }
    state.status = 'running';
    state.taskQueued = false;
    const snapshot = state.pending;
    state.pending = undefined;
    const maxGen = Math.max(
      publishedGenByCanonical.get(key) ?? 0,
      overlayGenByCanonical.get(key) ?? 0,
    );
    if (snapshot.docGen > maxGen) {
      applyPendingSnapshot(snapshot);
    }
    state.appliedSeq = snapshot.seq;
    const newer = pendingStates.get(key)?.pending;
    if (newer && newer.seq > state.appliedSeq) {
      state.status = 'scheduled';
      if (newer.kind === 'close') {
        state.taskQueued = true;
        enqueueAfterCurrent(() => runPendingTask(key));
      } else {
        armPendingTimer(key, state);
      }
    } else {
      state.status = 'idle';
      state.taskQueued = false;
    }
  };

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
          refreshWorkspaceScanDiagnostics();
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

  const clientRootPathKey = (uri: string): string | null => {
    const fsPath = uriToWorkspacePath(uri);
    if (!fsPath) return null;
    let normalized = platformCodec.normalize(platformCodec.resolve(fsPath));
    while (
      normalized.length > 1 &&
      normalized.endsWith(platformCodec.sep) &&
      !/^[A-Za-z]:\\$/.test(normalized) &&
      !/^\\\\[^\\]+\\[^\\]+\\$/.test(normalized)
    ) {
      normalized = normalized.slice(0, -1);
    }
    return platformCodec.normalizeForCompare(normalized);
  };
  const applyWorkspaceFoldersChange = (event: {
    added: Array<{ uri: string }>;
    removed: Array<{ uri: string }>;
  }): void => {
    const removedKeys = new Set<string>();
    for (const folder of event.removed) {
      const key = clientRootPathKey(folder.uri);
      if (key) removedKeys.add(key);
    }
    const nextClientRoots = clientRootEntries.filter((entry) => {
      const key = clientRootPathKey(entry.uri);
      return key === null || !removedKeys.has(key);
    });
    for (const folder of event.added) {
      const key = clientRootPathKey(folder.uri);
      if (!key) continue;
      if (nextClientRoots.some((entry) => clientRootPathKey(entry.uri) === key)) continue;
      const fsPath = uriToWorkspacePath(folder.uri);
      if (!fsPath) continue;
      nextClientRoots.push({ uri: folder.uri, canonicalPath: canonicalPath(fsPath) });
    }
    clientRootEntries = nextClientRoots;
    mapper.setClientRoots(clientRootEntries);
    const previousApplied = appliedRootsSnapshot;
    const nextApplied = rootsByCanonicalRoot(clientRootEntries);
    const allCanonicalRoots = new Set([
      ...previousApplied.keys(),
      ...nextApplied.keys(),
    ]);
    pendingRootTransitions = new Map();
    for (const canonicalRoot of allCanonicalRoots) {
      const from = previousApplied.get(canonicalRoot) ?? [];
      const to = nextApplied.get(canonicalRoot) ?? [];
      if (JSON.stringify(from) !== JSON.stringify(to)) {
        pendingRootTransitions.set(canonicalRoot, { from, to });
      }
    }
    const oldRoots = roots;
    const nextRoots = normalizeRoots(
      clientRootEntries
        .map((entry) => uriToWorkspacePath(entry.uri))
        .filter((entry): entry is string => entry !== undefined),
    );
    roots = nextRoots;
    const rootsChanged = !sameRoots(nextRoots, oldRoots);
    if (rootsChanged) markMetadataDirty();
    const version = workspaceMutationVersion;
    const manager = catalogManager;
    let catalogErrors: Array<{ file: string; pointer: string; message: string }> = [];
    if (manager && rootsChanged) {
      suppressCatalogWorkspaceTask = true;
      try {
        manager.setProjectRoots(roots);
        catalogErrors = manager.getErrors();
      } finally {
        suppressCatalogWorkspaceTask = false;
      }
    }
    void enqueueStateTask(async () => {
      try {
        if (rootsChanged) {
          await rebuildWorkspaceNow();
          if (options.watch !== false) installFileWatchers();
          if (catalogErrors.length > 0) {
            for (const err of catalogErrors) output('warn', `${err.file}${err.pointer}: ${err.message}`);
          } else {
            output('info', 'catalog reloaded');
          }
        }
        for (const [canonical, entry] of [...workspaceScan]) {
          const nextUri = mapper.primaryUriFor(canonical);
          if (nextUri === entry.uri) continue;
          sendDiagnostics(entry.uri, [], { forget: true });
          sendDiagnostics(nextUri, entry.diagnostics);
          workspaceScan.set(canonical, { ...entry, uri: nextUri });
        }
        const live = liveOpenUris();
        const scanUris = new Set([...workspaceScan.values()].map((entry) => entry.uri));
        for (const uri of [...publishedDiagnostics.keys()]) {
          if (live.has(uri) || scanUris.has(uri)) continue;
          if (!uri.startsWith('file:')) continue;
          const canonical = canonicalPathFromFileUri(uri);
          if (!canonical) continue;
          const nextUri = mapper.primaryUriFor(canonical);
          if (nextUri === uri) continue;
          if (!publishedDiagnostics.has(nextUri)) {
            sendDiagnostics(uri, [], { forget: true });
          }
        }
        for (const [canonical, entry] of [...suspended]) {
          const nextUri = mapper.primaryUriFor(canonical);
          if (nextUri !== entry.uri) {
            suspended.set(canonical, { ...entry, uri: nextUri });
          }
        }
        appliedRootsSnapshot = nextApplied;
        pendingRootTransitions = new Map();
        if (shuttingDown) return;
        if (workspaceMutationVersion === version) metadataDirty = false;
        workspaceSettled = true;
        refreshSemanticTokens();
        republishAllDiagnostics();
        pruneWorkspaceScanDiagnostics();
      } catch (err) {
        output('warn', `workspace folder update failed: ${(err as Error).message}`);
      }
    });
  };

  connection.onInitialize(async (params: InitializeParams): Promise<InitializeResult> => {
    clientSupportsWorkspaceFolders = Boolean(
      params.capabilities.workspace?.workspaceFolders,
    );
    clientRootEntries = clientRootEntriesFromInitialize(params);
    mapper.setClientRoots(clientRootEntries);
    appliedRootsSnapshot = rootsByCanonicalRoot(clientRootEntries);
    roots = normalizeRoots(clientRootEntries.map((entry) => uriToWorkspacePath(entry.uri)));
    diagnosticRules = parseDiagnosticRuleSettings(params.initializationOptions);
    methodDocMarkerClassPrefixes = parseMethodDocMarkerClassPrefixes(
      params.initializationOptions,
    );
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
      if (suppressCatalogWorkspaceTask) return;
      diagnosticsEpoch++;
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
          refreshWorkspaceScanDiagnostics();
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
      },
      serverInfo: {
        name: 'parser3-apus-lsp',
        version: packageVersion(),
      },
    };
  });

  connection.onInitialized(() => {
    output('info', 'Parser3 APUS language server initialized');
    if (!clientSupportsWorkspaceFolders || workspaceFoldersSubscribed) return;
    try {
      connection.workspace.onDidChangeWorkspaceFolders((event) => {
        applyWorkspaceFoldersChange(event);
      });
      workspaceFoldersSubscribed = true;
    } catch {
      // Клиент не поддерживает уведомления об изменении workspace folders.
    }
  });

  const isIgnoredDocument = (uri: string): boolean => {
    if (!workspace) return false;
    return isIgnoredUri(workspace.locate(uri).project, uri);
  };

  connection.onDidChangeConfiguration((change) => {
    const settings = change.settings as Record<string, unknown> | null | undefined;
    if (!settings || typeof settings !== 'object' || !('diagnostics' in settings)) return;
    const nextRules = parseDiagnosticRuleSettings(settings, diagnosticRules);
    const nextPrefixes = parseMethodDocMarkerClassPrefixes(
      settings,
      methodDocMarkerClassPrefixes,
    );
    diagnosticsEpoch++;
    void enqueueStateTask(() => {
      diagnosticRules = nextRules;
      methodDocMarkerClassPrefixes = nextPrefixes;
      pruneWorkspaceScanDiagnostics();
      refreshWorkspaceScanDiagnostics();
      republishAllDiagnostics();
    });
  });

  connection.onExit(() => {
    shuttingDown = true;
  });

  connection.onShutdown(() => {
    shuttingDown = true;
    if (metadataRefreshTimer) clearTimeout(metadataRefreshTimer);
    if (incrementalSyncTimer) clearTimeout(incrementalSyncTimer);
    if (workspaceWatcherTimer) clearTimeout(workspaceWatcherTimer);
    for (const state of pendingStates.values()) {
      if (state.timer) clearTimeout(state.timer);
      state.timer = undefined;
    }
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

  connection.onDidOpenTextDocument((params) => {
    const doc = params.textDocument;
    const uri = doc.uri;
    const canonical = canonicalPathForUri(uri);
    mapper.noteOpen(uri, canonical);
    if (canonical && lintWorkspaceActive) openedDuringScan.add(canonical);
    documents.open(uri, doc.text, doc.version);
    if (canonical) {
      void enqueueStateTask(() => {
        if (!documents.has(uri) && mapper.openUrisFor(canonical).length === 0) return;
        const scanned = workspaceScan.get(canonical);
        if (!scanned) return;
        workspaceScan.delete(canonical);
        suspended.set(canonical, scanned);
        if (!mapper.openUrisFor(canonical).includes(scanned.uri)) {
          sendDiagnostics(scanned.uri, [], { forget: true });
        }
      });
    }
    emitPendingPublish(uri, 'open');
  });

  connection.onDidChangeTextDocument((params: DidChangeTextDocumentParams) => {
    const uri = params.textDocument.uri;
    mapper.noteChange(uri);
    documents.change(uri, params.contentChanges, params.textDocument.version);
    emitPendingPublish(uri, 'change');
  });

  connection.onDidCloseTextDocument((params) => {
    const uri = params.textDocument.uri;
    mapper.noteClose(uri);
    documents.close(uri);
    emitPendingPublish(uri, 'close');
  });

  connection.onDefinition(async (params, token) => {
    if (token.isCancellationRequested) return [];
    await workspaceReady;
    if (token.isCancellationRequested) return [];
    const uri = params.textDocument.uri;
    if (!workspace || isIgnoredDocument(uri)) return [];
    const canonical = canonicalPathForUri(uri);
    const live = documents.ensureParsed(uri, {
      notify: false,
      ...(canonical ? { canonicalPath: canonical } : {}),
    });
    if (!live && !workspaceBusy) await ensureMetadataFresh();
    if (token.isCancellationRequested) return [];
    const fresh = live
      ? freshFileFor(uri, live.document.getText(), live.parsed)
      : undefined;
    if (fresh && !fresh.project) return [];
    const locations = getDefinition(
      workspace,
      uri,
      params.position,
      () => token.isCancellationRequested,
      fresh?.file,
    );
    return mapLocations(locations, requestContext(uri));
  });

  connection.onReferences(async (params, token) => {
    if (token.isCancellationRequested) return [];
    await workspaceReady;
    if (token.isCancellationRequested) return [];
    const uri = params.textDocument.uri;
    if (!workspace || isIgnoredDocument(uri)) return [];
    const canonical = canonicalPathForUri(uri);
    const live = documents.ensureParsed(uri, {
      notify: false,
      ...(canonical ? { canonicalPath: canonical } : {}),
    });
    if (!live && !workspaceBusy) await ensureMetadataFresh();
    if (token.isCancellationRequested) return [];
    const fresh = live
      ? freshFileFor(uri, live.document.getText(), live.parsed)
      : undefined;
    if (fresh && !fresh.project) return [];
    const locations = getReferences(
      workspace,
      uri,
      params.position,
      params.context.includeDeclaration,
      () => token.isCancellationRequested,
      fresh?.file,
    );
    return mapLocations(locations, requestContext(uri));
  });

  connection.onHover(async (params, token) => {
    if (token.isCancellationRequested || !workspace) return null;
    const uri = params.textDocument.uri;
    const located = workspace.locate(uri);
    if (located.project && isIgnoredUri(located.project, uri)) return null;
    const canonical = canonicalPathForUri(uri);
    const state = documents.ensureParsed(uri, {
      notify: false,
      ...(canonical ? { canonicalPath: canonical } : {}),
    });
    if (state && located.project) {
      const text = state.document.getText();
      const fresh = freshFileFor(uri, text, state.parsed);
      const file = fresh.project ? fresh.file : localFileFor(uri, text, state.parsed);
      return getHoverForFile(fresh.project ?? located.project, file, params.position, {
        isCancelled: () => token.isCancellationRequested,
        useVariableIndex: fresh.project !== undefined,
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
    const canonical = canonicalPathForUri(uri);
    const state = documents.ensureParsed(uri, {
      notify: false,
      ...(canonical ? { canonicalPath: canonical } : {}),
    });
    if (state && located.project) {
      const text = state.document.getText();
      const fresh = freshFileFor(uri, text, state.parsed);
      const file = fresh.project ? fresh.file : localFileFor(uri, text, state.parsed);
      return getCompletionsForFile(fresh.project ?? located.project, file, params.position, {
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
    const canonical = canonicalPathForUri(uri);
    const state = documents.ensureParsed(uri, {
      notify: false,
      ...(canonical ? { canonicalPath: canonical } : {}),
    });
    if (state && located.project) {
      const text = state.document.getText();
      const fresh = freshFileFor(uri, text, state.parsed);
      const file = fresh.project ? fresh.file : localFileFor(uri, text, state.parsed);
      return getSignatureHelpForFile(fresh.project ?? located.project, file, params.position, {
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
    const uri = params.textDocument.uri;
    if (!workspace || isIgnoredDocument(uri)) return null;
    const canonical = canonicalPathForUri(uri);
    const live = documents.ensureParsed(uri, {
      notify: false,
      ...(canonical ? { canonicalPath: canonical } : {}),
    });
    if (!live && !workspaceBusy) await ensureMetadataFresh();
    if (token.isCancellationRequested) return null;
    const fresh = live ? freshFileFor(uri, live.document.getText(), live.parsed) : undefined;
    if (fresh && !fresh.project) return null;
    return getPrepareRename(
      workspace,
      uri,
      params.position,
      () => token.isCancellationRequested,
      fresh?.file,
    );
  });

  connection.onRenameRequest(async (params, token) => {
    if (token.isCancellationRequested) return null;
    await workspaceReady;
    if (token.isCancellationRequested) return null;
    const uri = params.textDocument.uri;
    if (!workspace || isIgnoredDocument(uri)) return null;
    const canonical = canonicalPathForUri(uri);
    const live = documents.ensureParsed(uri, {
      notify: false,
      ...(canonical ? { canonicalPath: canonical } : {}),
    });
    if (!live && !workspaceBusy) await ensureMetadataFresh();
    if (token.isCancellationRequested) return null;
    const fresh = live ? freshFileFor(uri, live.document.getText(), live.parsed) : undefined;
    if (fresh && !fresh.project) return null;
    const result = getRenameEdits(
      workspace,
      uri,
      params.position,
      params.newName,
      () => token.isCancellationRequested,
      fresh?.file,
    );
    if (token.isCancellationRequested) return null;
    if ('error' in result) {
      throw new ResponseError(ErrorCodes.InvalidParams, result.error);
    }
    return mapWorkspaceEdit(result.edit, requestContext(uri));
  });

  connection.onCodeAction(async (params, token) => {
    if (token.isCancellationRequested) return [];
    const uri = params.textDocument.uri;
    const canonical = canonicalPathForUri(uri);
    const state = documents.ensureParsed(uri, {
      notify: false,
      ...(canonical ? { canonicalPath: canonical } : {}),
    });
    if (!state) return [];
    if (isIgnoredDocument(uri)) return [];
    const localFile = localFileFor(uri, state.document.getText(), state.parsed);
    const diagnostics = resolveCodeActionDiagnostics(
      localFile,
      params.context.diagnostics ?? [],
      publishedDiagnostics.get(uri),
      diagnosticRules,
      () => token.isCancellationRequested,
      methodDocMarkerClassPrefixes,
    );
    if (token.isCancellationRequested) return [];
    const fresh = freshFileFor(uri, localFile.text, state.parsed);
    const actions = getCodeActionsForFile(
      fresh.project,
      fresh.project ? fresh.file : localFile,
      params.range.start,
      diagnostics,
      () => token.isCancellationRequested,
      methodDocMarkerClassPrefixes,
    );
    const located = workspace?.locate(uri);
    const refactorProject = fresh.project ?? located?.project;
    const refactorActions = refactorProject
      ? getRefactorCodeActionsForFile(
          refactorProject,
          fresh.project ? fresh.file : localFile,
          params.range,
          () => token.isCancellationRequested,
        )
      : [];
    const context = requestContext(uri);
    return [...actions, ...refactorActions].map((action) => mapCodeAction(action, context));
  });

  connection.onDocumentHighlight(async (params, token) => {
    if (token.isCancellationRequested) return null;
    if (isIgnoredDocument(params.textDocument.uri)) return null;
    const highlightCanonical = canonicalPathForUri(params.textDocument.uri);
    const state = documents.ensureParsed(params.textDocument.uri, {
      notify: false,
      ...(highlightCanonical ? { canonicalPath: highlightCanonical } : {}),
    });
    if (!state) return null;
    if (token.isCancellationRequested) return null;
    let resolveCall: Parameters<typeof getDocumentHighlights>[3];
    let foreachScopes: Parameters<typeof getDocumentHighlights>[4];
    const fresh = freshFileFor(
      params.textDocument.uri,
      state.document.getText(),
      state.parsed,
    );
    if (fresh.project) {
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

  connection.onDocumentLinks(async (params, token) => {
    const uri = params.textDocument.uri;
    const canonical = canonicalPathForUri(uri);
    if (
      !documents.ensureParsed(uri, {
        notify: false,
        ...(canonical ? { canonicalPath: canonical } : {}),
      })
    ) {
      return [];
    }
    if (token.isCancellationRequested) return [];
    await workspaceReady;
    if (token.isCancellationRequested) return [];
    if (!documents.has(uri) && !workspaceBusy) await ensureMetadataFresh();
    if (token.isCancellationRequested) return [];
    if (isIgnoredDocument(uri)) return [];
    const state = documents.ensureParsed(uri, {
      notify: false,
      ...(canonical ? { canonicalPath: canonical } : {}),
    });
    if (!state) return [];
    const text = state.document.getText();
    const fresh = freshFileFor(uri, text, state.parsed);
    const context = requestContext(uri);
    let resolved: ReturnType<typeof resolveDocumentLinks>;
    if (fresh.project) {
      resolved = resolveDocumentLinks(fresh.file, fresh.project);
    } else if (workspace?.locate(uri).project) {
      resolved = [];
    } else {
      resolved = resolveLocalDocumentLinks(localFileFor(uri, text, state.parsed));
    }
    return resolved.map(({ link, canonicalPath: targetCanonical }) => {
      if (!link.target) return link;
      if (targetCanonical !== undefined) {
        return {
          ...link,
          target: mapper.toClientUri({ canonicalPath: targetCanonical }, context),
        };
      }
      return {
        ...link,
        target: mapOutgoingUri(link.target, context),
      };
    });
  });

  connection.onDocumentSymbol(async (params) => {
    if (isIgnoredDocument(params.textDocument.uri)) return [];
    const symbolCanonical = canonicalPathForUri(params.textDocument.uri);
    const state = documents.ensureParsed(params.textDocument.uri, {
      notify: false,
      ...(symbolCanonical ? { canonicalPath: symbolCanonical } : {}),
    });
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
    const symbols = getWorkspaceSymbols(
      workspace,
      params.query ?? '',
      () => token.isCancellationRequested,
    );
    return symbols.map((symbol) => ({
      ...symbol,
      location: mapLocation(symbol.location, undefined),
    }));
  });

  connection.languages.semanticTokens.on(async (params) => {
    const semanticCanonical = canonicalPathForUri(params.textDocument.uri);
    const state = documents.ensureParsed(params.textDocument.uri, {
      notify: false,
      ...(semanticCanonical ? { canonicalPath: semanticCanonical } : {}),
    });
    if (!state) return { data: [] };
    if (isIgnoredDocument(params.textDocument.uri)) return { data: [] };
    const text = state.document.getText();
    const fresh = freshFileFor(params.textDocument.uri, text, state.parsed);
    if (fresh.project) {
      return {
        data: computeSemanticTokens(fresh.file, fresh.project, fresh.project.getSnapshot()),
      };
    }
    return { data: computeLocalSemanticTokens(localFileFor(params.textDocument.uri, text, state.parsed)) };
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
      if (token.isCancellationRequested) {
        return { applied: false, error: 'Операция отменена' };
      }
      if (!params || typeof params !== 'object') {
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
      const uri = payload.uri;
      const range = { start: payload.range.start, end: payload.range.end };
      const newName = payload.newName;
      const kind = payload.kind;
      const result = await enqueueStateTask((): RefactorResult => {
        if (!workspace) return { error: 'Workspace не загружен' };
        const canonical = canonicalPathForUri(uri);
        const state = documents.ensureParsed(uri, {
          notify: false,
          ...(canonical ? { canonicalPath: canonical } : {}),
        });
        if (state) {
          workspace.updateOpenDocumentSync(uri, state.document.getText(), state.parsed, false);
        }
        const cancel = () => token.isCancellationRequested;
        if (kind === 'extractMethod') {
          return getExtractMethodEdits(workspace, uri, range, newName, cancel);
        }
        if (kind === 'introduceVariable') {
          return getIntroduceVariableEdits(workspace, uri, range, newName, cancel);
        }
        return { error: 'Неизвестный вид рефакторинга' };
      });
      if ('error' in result) return { applied: false, error: result.error };
      if (token.isCancellationRequested) {
        return { applied: false, error: 'Операция отменена' };
      }
      const edit = mapWorkspaceEdit(result.edit, requestContext(uri));
      const applied = await connection.workspace.applyEdit(edit);
      if (!applied.applied) {
        return { applied: false, error: 'Не удалось применить правки' };
      }
      return {
        applied: true,
        ...(result.notice ? { notice: result.notice } : {}),
      };
    },
  );

  const clearLintDiagnosticsState = (
    preserveUris: ReadonlySet<string> = new Set(),
  ): number => {
    const S = new Set<string>();
    for (const uri of publishedDiagnostics.keys()) S.add(uri);
    for (const entry of workspaceScan.values()) S.add(entry.uri);
    for (const entry of suspended.values()) S.add(entry.uri);
    for (const uri of documents.uris()) S.add(uri);
    workspaceScan.clear();
    lastWorkspaceScan.clear();
    suspended.clear();
    let cleared = 0;
    for (const uri of S) {
      if (preserveUris.has(uri)) continue;
      sendDiagnostics(uri, [], { forget: true });
      cleared++;
    }
    return cleared;
  };

  interface LintSnapshot {
    diagnostics: Map<string, PublishedDiagnosticsSnapshot>;
    scan: Map<string, WorkspaceScanEntry>;
    last: Map<string, { diagnostics: Diagnostic[]; epoch: number }>;
    suspended: Map<string, WorkspaceScanEntry>;
    documentStates: Map<string, PublishedDocumentState>;
    publishedGen: Map<string, number>;
    overlayGen: Map<string, number>;
  }
  const snapshotLintState = (): LintSnapshot => ({
    diagnostics: new Map(publishedDiagnostics),
    scan: new Map(workspaceScan),
    last: new Map(lastWorkspaceScan),
    suspended: new Map(suspended),
    documentStates: new Map(publishedDocumentStates),
    publishedGen: new Map(publishedGenByCanonical),
    overlayGen: new Map(overlayGenByCanonical),
  });
  const restoreLintSnapshot = (snapshot: LintSnapshot): void => {
    for (const uri of [...publishedDiagnostics.keys()]) {
      if (!snapshot.diagnostics.has(uri)) sendDiagnostics(uri, [], { forget: true });
    }
    for (const [uri, published] of snapshot.diagnostics) {
      sendDiagnostics(uri, published.diagnostics, {
        ...(published.text !== undefined ? { text: published.text } : {}),
      });
    }
    workspaceScan = new Map(snapshot.scan);
    lastWorkspaceScan = new Map(snapshot.last);
    suspended = new Map(snapshot.suspended);
    publishedDocumentStates.clear();
    for (const [key, value] of snapshot.documentStates) publishedDocumentStates.set(key, value);
    publishedGenByCanonical.clear();
    for (const [key, value] of snapshot.publishedGen) publishedGenByCanonical.set(key, value);
    overlayGenByCanonical.clear();
    for (const [key, value] of snapshot.overlayGen) overlayGenByCanonical.set(key, value);
  };

  connection.onRequest('parser3-apus/clearLintDiagnostics', (): Promise<{ cleared: number }> =>
    enqueueStateTask(() => ({ cleared: clearLintDiagnosticsState() })),
  );

  const resetPendingForKey = (key: string): void => {
    const state = pendingStates.get(key);
    if (!state) return;
    if (state.timer) clearTimeout(state.timer);
    state.timer = undefined;
    state.pending = undefined;
    state.seq++;
    state.appliedSeq = state.seq;
    if (state.status === 'scheduled' && !state.taskQueued) {
      state.status = 'idle';
      state.taskQueued = false;
    } else if (state.status === 'idle') {
      state.taskQueued = false;
    }
  };

  const diskFileFor = (
    canonical: string,
    uri: string,
  ): IndexedFile | undefined => {
    let diskText: string | undefined;
    try {
      diskText = fs.readFileSync(canonical, 'utf8');
    } catch {
      diskText = undefined;
    }
    if (diskText === undefined) return undefined;
    const indexed = workspace?.findFileByUri(pathToFileURL(canonical).href);
    const parsed = indexed && indexed.text === diskText ? indexed.parse : parse(diskText, { file: canonical });
    return {
      ...(indexed ?? {
        path: canonical,
        uri: pathToFileURL(canonical).href,
        text: diskText,
        parse: parsed,
        external: false,
      }),
      path: canonical,
      uri,
      text: diskText,
      parse: parsed,
    };
  };

  const collectForFile = (
    file: IndexedFile,
    project: ProjectIndex | undefined,
  ): Diagnostic[] =>
    collectDiagnostics({
      file,
      ...(project ? { project } : {}),
      rules: project ? diagnosticRules : localDiagnosticRules(),
      methodDocMarkerClassPrefixes,
    });

  connection.onRequest(
    'parser3-apus/lintFile',
    async (params: unknown): Promise<WorkspaceLintFileResult | null> => {
      if (!params || typeof params !== 'object') return null;
      const uri = (params as { uri?: unknown }).uri;
      if (typeof uri !== 'string') return null;
      return enqueueStateTask(async () => {
        if (!workspace) return null;
        if (metadataDirty) {
          await workspace.refreshMetadataAsync(() => shuttingDown);
          if (workspaceMutationVersion > 0) metadataDirty = false;
        }
        const fsPath = uriToWorkspacePath(uri);
        if (!fsPath) {
          resetPendingForKey(uri);
          publishedGenByCanonical.set(uri, docGenCounter);
          overlayGenByCanonical.set(uri, docGenCounter);
          const state = documents.ensureParsed(uri, {
            notify: false,
            ...(canonicalPathForUri(uri) ? { canonicalPath: canonicalPathForUri(uri)! } : {}),
          });
          clearLintDiagnosticsState(new Set([uri]));
          if (!state) return null;
          const text = state.document.getText();
          const file = localFileFor(uri, text, state.parsed);
          const diagnostics = collectForFile(file, undefined);
          sendDiagnostics(uri, diagnostics, { text });
          publishedDocumentStates.set(uri, {
            aliases: [uri],
            versionByUri: { [uri]: 0 },
            closed: false,
            docGen: docGenCounter,
            sourceUri: uri,
            textsByUri: { [uri]: text },
          });
          return { uri, relativePath: uri, diagnostics };
        }
        const canonical = pendingKey(uri);
        const project = workspace.findProjectForPath(canonical);
        const requestState = documents.ensureParsed(uri, {
          notify: false,
          canonicalPath: canonical,
        });
        const openAliases = mapper.openUrisFor(canonical);
        const requestOpen = requestState !== undefined;
        for (const alias of openAliases) {
          documents.ensureParsed(alias, { notify: false, canonicalPath: canonical });
        }
        const primaryOpen = mapper.primaryOpenUriFor(canonical);
        if (primaryOpen) {
          const state = documents.ensureParsed(primaryOpen, {
            notify: false,
            canonicalPath: canonical,
          });
          if (state) {
            workspace.updateOpenDocumentSync(
              primaryOpen,
              state.document.getText(),
              state.parsed,
              false,
            );
          }
        } else {
          workspace.removeOpenDocumentOverrideSync(pathToFileURL(canonical).href);
        }
        const currentGen = currentDocGenByCanonical.get(canonical) ?? docGenCounter;
        resetPendingForKey(canonical);
        publishedGenByCanonical.set(canonical, currentGen);
        overlayGenByCanonical.set(canonical, currentGen);
        const preserve = new Set<string>(openAliases);
        if (requestOpen) preserve.add(uri);
        clearLintDiagnosticsState(preserve);
        const relativePath = project?.relativePathInside(canonical) ?? uri;
        const publishOpenAliases = (): void => {
          const nextTexts: Record<string, string> = {};
          for (const alias of openAliases) {
            const state = documents.ensureParsed(alias, {
              notify: false,
              canonicalPath: canonical,
            });
            if (!state) continue;
            const text = state.document.getText();
            nextTexts[alias] = text;
            const indexed = workspace!.findFileByUri(pathToFileURL(canonical).href);
            const file: IndexedFile = {
              ...(indexed ?? {
                path: canonical,
                uri: pathToFileURL(canonical).href,
                text,
                parse: state.parsed,
                external: false,
              }),
              path: canonical,
              uri: alias,
              text,
              parse: state.parsed,
            };
            sendDiagnostics(alias, collectForFile(file, project), { text });
          }
          publishedDocumentStates.set(canonical, {
            aliases: [...openAliases],
            versionByUri: Object.fromEntries(openAliases.map((alias) => [alias, 0])),
            closed: openAliases.length === 0,
            docGen: currentGen,
            sourceUri: uri,
            textsByUri: nextTexts,
          });
        };
        if (requestOpen && requestState) {
          const text = requestState.document.getText();
          const indexed = workspace.findFileByUri(pathToFileURL(canonical).href);
          const file: IndexedFile = {
            ...(indexed ?? {
              path: canonical,
              uri: pathToFileURL(canonical).href,
              text,
              parse: requestState.parsed,
              external: false,
            }),
            path: canonical,
            uri,
            text,
            parse: requestState.parsed,
          };
          const diagnostics = collectForFile(file, project);
          publishOpenAliases();
          return { uri, relativePath, diagnostics };
        }
        if (openAliases.length > 0) {
          const disk = diskFileFor(canonical, mapper.primaryUriFor(canonical));
          publishOpenAliases();
          if (!disk) return null;
          return {
            uri: mapper.primaryUriFor(canonical),
            relativePath,
            diagnostics: collectForFile(disk, project),
          };
        }
        const resultUri = mapper.primaryUriFor(canonical);
        if (!workspace.findFileByUri(pathToFileURL(canonical).href)) return null;
        const disk = diskFileFor(canonical, resultUri);
        if (!disk) return null;
        const diagnostics = collectForFile(disk, project);
        sendDiagnostics(resultUri, diagnostics, { text: disk.text });
        workspaceScan.set(canonical, { uri: resultUri, diagnostics });
        lastWorkspaceScan.set(canonical, { diagnostics, epoch: diagnosticsEpoch });
        publishedDocumentStates.set(canonical, {
          aliases: [],
          versionByUri: {},
          closed: true,
          docGen: currentGen,
          sourceUri: uri,
          textsByUri: {},
        });
        return { uri: resultUri, relativePath, diagnostics };
      });
    },
  );

  let lintWorkspaceActive = false;
  const openedDuringScan = new Set<string>();
  connection.onRequest(
    'parser3-apus/lintWorkspace',
    async (_params: unknown, token): Promise<WorkspaceLintResult> => {
      if (lintWorkspaceActive) return cancelledWorkspaceLintResult();
      lintWorkspaceActive = true;
      openedDuringScan.clear();
      try {
        return await enqueueStateTask(async (): Promise<WorkspaceLintResult> => {
          if (!workspace) {
            return {
              cancelled: false,
              folders: [],
              summary: emptyWorkspaceLintSummary(),
            };
          }
          if (metadataDirty) {
            await workspace.refreshMetadataAsync(() => shuttingDown);
            metadataDirty = false;
          }
          const scanEpoch = diagnosticsEpoch;
          const snapshot = snapshotLintState();
          const openAtStart = new Set<string>();
          for (const uri of documents.uris()) {
            const fsPath = uriToWorkspacePath(uri);
            openAtStart.add(fsPath ? pendingKey(uri) : uri);
          }
          const frozenRootByCanonical = new Map<string, string>();
          const frozenPrimaryByCanonical = new Map<string, string>();
          const metaByCanonical = new Map<
            string,
            WorkspaceLintFileMeta & { targetIndex: number }
          >();
          const reversePrimary = new Map<string, string>();
          let targetIndex = 0;
          for (const project of workspace.getProjects()) {
            frozenRootByCanonical.set(
              project.root,
              mapper.rootFor(project.root)?.clientRootPath ?? project.root,
            );
            for (const file of project.getFiles()) {
              const relativePath = project.relativePathInside(file.path);
              if (!relativePath) continue;
              if (!isWorkspaceLintFile(project, file)) continue;
              const primary = mapper.primaryUriFor(file.path);
              frozenPrimaryByCanonical.set(file.path, primary);
              reversePrimary.set(primary, file.path);
              metaByCanonical.set(file.path, {
                canonicalPath: file.path,
                canonicalRoot: project.root,
                project,
                file,
                folderIndex: workspace.getProjects().indexOf(project),
                relativePath,
                targetIndex: targetIndex++,
              });
            }
          }
          const deferredByCanonical = new Map<
            string,
            WorkspaceLintFileMeta & { targetIndex: number }
          >();
          const provisionalByCanonical = new Map<
            string,
            { uri: string; diagnostics: Diagnostic[] }
          >();
          let lastProgress: WorkspaceLintProgress | undefined;
          const mapLintFileResult = (
            fileResult: WorkspaceLintFileResult,
            meta: WorkspaceLintFileMeta,
          ): WorkspaceLintFileResult => ({
            ...fileResult,
            uri:
              frozenPrimaryByCanonical.get(meta.canonicalPath) ??
              mapper.primaryUriFor(meta.canonicalPath),
          });
          const result = await lintWorkspace(
            workspace,
            diagnosticRules,
            () => token.isCancellationRequested,
            {
              mapFolderRoot: (root) =>
                frozenRootByCanonical.get(root) ?? root,
              mapFileResult: mapLintFileResult,
              deferFile: (meta) => {
                const uri = pathToFileURL(meta.canonicalPath).href;
                return (
                  openAtStart.has(meta.canonicalPath) ||
                  mapper.openUrisFor(meta.canonicalPath).length > 0 ||
                  documents.has(uri) ||
                  meta.project.hasOpenDocumentOverride(uri)
                );
              },
              onFileChecked: (file) => {
                const canonical = reversePrimary.get(file.uri);
                if (canonical) {
                  provisionalByCanonical.set(canonical, {
                    uri: file.uri,
                    diagnostics: file.diagnostics,
                  });
                }
                sendDiagnostics(file.uri, file.diagnostics);
              },
              onProgress: (progress) => {
                lastProgress = progress;
                void connection.sendNotification(
                  WORKSPACE_LINT_PROGRESS_NOTIFICATION,
                  progress,
                );
              },
              methodDocMarkerClassPrefixes,
            },
          );
          if (result.cancelled || scanEpoch !== diagnosticsEpoch) {
            restoreLintSnapshot(snapshot);
            await connection.sendNotification(WORKSPACE_LINT_PROGRESS_NOTIFICATION, {
              folders: lastProgress?.folders ?? [],
              summary: lastProgress?.summary ?? emptyWorkspaceLintSummary(),
              totalFiles: result.totalFiles,
              final: true,
            } satisfies WorkspaceLintProgress);
            return cancelledWorkspaceLintResult();
          }
          for (const deferred of result.deferred) {
            deferredByCanonical.set(deferred.meta.canonicalPath, {
              ...deferred.meta,
              targetIndex: deferred.targetIndex,
            });
          }
          interface FinalEntry {
            targetIndex: number;
            folderIndex: number;
            relativePath: string;
            result: WorkspaceLintFileResult;
          }
          const entries: FinalEntry[] = [];
          const finalScan = new Map<string, WorkspaceScanEntry>();
          const finalClosed = new Map<string, { diagnostics: Diagnostic[]; epoch: number }>();
          const publishAliasesForOpen = (
            canonical: string,
            meta: WorkspaceLintFileMeta,
            existing?: WorkspaceLintFileResult,
          ): WorkspaceLintFileResult => {
            const aliases = mapper.openUrisFor(canonical);
            const primaryOpen = mapper.primaryOpenUriFor(canonical);
            const provisional = provisionalByCanonical.get(canonical);
            if (provisional) {
              sendDiagnostics(provisional.uri, [], { forget: true });
            }
            const previousUris = new Set<string>();
            const previousState = publishedDocumentStates.get(canonical);
            if (previousState) {
              for (const uri of previousState.aliases) previousUris.add(uri);
              for (const uri of Object.keys(previousState.textsByUri)) previousUris.add(uri);
            }
            for (const uri of [...publishedDiagnostics.keys()]) {
              const decoded = uri.startsWith('file:') ? canonicalPathFromFileUri(uri) : null;
              if (
                decoded &&
                platformCodec.normalizeForCompare(decoded) ===
                  platformCodec.normalizeForCompare(canonical)
              ) {
                previousUris.add(uri);
              }
            }
            for (const uri of previousUris) {
              if (!aliases.includes(uri)) sendDiagnostics(uri, [], { forget: true });
            }
            let primaryDiagnostics: Diagnostic[] = existing?.diagnostics ?? [];
            const nextTexts: Record<string, string> = {};
            if (primaryOpen) {
              const primaryState = documents.ensureParsed(primaryOpen, {
                notify: false,
                canonicalPath: canonical,
              });
              if (primaryState) {
                workspace!.updateOpenDocumentSync(
                  primaryOpen,
                  primaryState.document.getText(),
                  primaryState.parsed,
                  false,
                );
              }
            }
            for (const alias of aliases) {
              const state = documents.ensureParsed(alias, {
                notify: false,
                canonicalPath: canonical,
              });
              if (!state) continue;
              const text = state.document.getText();
              nextTexts[alias] = text;
              if (alias === primaryOpen) {
                const indexed = workspace!.findFileByUri(pathToFileURL(canonical).href);
                const file: IndexedFile = {
                  ...(indexed ?? meta.file),
                  path: canonical,
                  uri: alias,
                  text,
                  parse: state.parsed,
                };
                primaryDiagnostics = collectForFile(file, meta.project);
                sendDiagnostics(alias, primaryDiagnostics, { text });
              } else {
                const indexed = workspace!.findFileByUri(pathToFileURL(canonical).href);
                const file: IndexedFile = {
                  ...(indexed ?? meta.file),
                  path: canonical,
                  uri: alias,
                  text,
                  parse: state.parsed,
                };
                sendDiagnostics(alias, collectForFile(file, meta.project), { text });
              }
            }
            workspaceScan.delete(canonical);
            suspended.delete(canonical);
            const gen = currentDocGenByCanonical.get(canonical) ?? docGenCounter;
            publishedGenByCanonical.set(canonical, gen);
            overlayGenByCanonical.set(canonical, gen);
            publishedDocumentStates.set(canonical, {
              aliases: [...aliases],
              versionByUri: Object.fromEntries(aliases.map((alias) => [alias, 0])),
              closed: false,
              docGen: gen,
              sourceUri: primaryOpen ?? canonical,
              textsByUri: nextTexts,
            });
            return mapLintFileResult(
              {
                uri: mapper.primaryUriFor(canonical),
                relativePath: meta.relativePath,
                diagnostics: primaryDiagnostics,
              },
              meta,
            );
          };
          const finalizeClosed = (
            canonical: string,
            meta: WorkspaceLintFileMeta,
            current?: WorkspaceLintFileResult,
            wasOpen = false,
          ): WorkspaceLintFileResult | undefined => {
            const provisional = provisionalByCanonical.get(canonical);
            if (!wasOpen && current && provisional) {
              const primary = frozenPrimaryByCanonical.get(canonical) ?? mapper.primaryUriFor(canonical);
              workspace!.removeOpenDocumentOverrideSync(pathToFileURL(canonical).href);
              suspended.delete(canonical);
              workspaceScan.set(canonical, { uri: primary, diagnostics: current.diagnostics });
              finalScan.set(canonical, { uri: primary, diagnostics: current.diagnostics });
              finalClosed.set(canonical, { diagnostics: current.diagnostics, epoch: scanEpoch });
              const gen = currentDocGenByCanonical.get(canonical) ?? docGenCounter;
              publishedGenByCanonical.set(canonical, gen);
              overlayGenByCanonical.set(canonical, gen);
              publishedDocumentStates.set(canonical, {
                aliases: [],
                versionByUri: {},
                closed: true,
                docGen: gen,
                sourceUri: current.uri,
                textsByUri: {},
              });
              if (current.uri === primary) return current;
              return mapLintFileResult({ ...current, uri: primary }, meta);
            }
            const primary = mapper.primaryUriFor(canonical);
            const previousUris = new Set<string>();
            if (provisional) previousUris.add(provisional.uri);
            const previousState = publishedDocumentStates.get(canonical);
            if (previousState) {
              for (const uri of Object.keys(previousState.textsByUri)) previousUris.add(uri);
            }
            for (const uri of [...publishedDiagnostics.keys()]) {
              const decoded = uri.startsWith('file:') ? canonicalPathFromFileUri(uri) : null;
              if (decoded && platformCodec.normalizeForCompare(decoded) === platformCodec.normalizeForCompare(canonical)) {
                previousUris.add(uri);
              }
            }
            const disk = diskFileFor(canonical, primary);
            if (!disk) {
              workspace!.removeOpenDocumentOverrideSync(pathToFileURL(canonical).href);
              for (const uri of previousUris) {
                if (uri !== primary) sendDiagnostics(uri, [], { forget: true });
              }
              sendDiagnostics(primary, [], { forget: true });
              workspaceScan.delete(canonical);
              return undefined;
            }
            for (const uri of previousUris) {
              if (uri !== primary) sendDiagnostics(uri, [], { forget: true });
            }
            const diagnostics = collectForFile(disk, meta.project);
            workspace!.removeOpenDocumentOverrideSync(pathToFileURL(canonical).href);
            suspended.delete(canonical);
            sendDiagnostics(primary, diagnostics, { text: disk.text });
            workspaceScan.set(canonical, { uri: primary, diagnostics });
            finalScan.set(canonical, { uri: primary, diagnostics });
            finalClosed.set(canonical, { diagnostics, epoch: scanEpoch });
            const gen = currentDocGenByCanonical.get(canonical) ?? docGenCounter;
            publishedGenByCanonical.set(canonical, gen);
            overlayGenByCanonical.set(canonical, gen);
            publishedDocumentStates.set(canonical, {
              aliases: [],
              versionByUri: {},
              closed: true,
              docGen: gen,
              sourceUri: primary,
              textsByUri: {},
            });
            return mapLintFileResult(
              { uri: primary, relativePath: meta.relativePath, diagnostics },
              meta,
            );
          };
          for (let folderIndex = 0; folderIndex < result.folders.length; folderIndex++) {
            const folder = result.folders[folderIndex]!;
            for (const fileResult of folder.files) {
              const canonical =
                reversePrimary.get(fileResult.uri) ??
                canonicalPathFromFileUri(fileResult.uri) ??
                fileResult.uri;
              const meta =
                metaByCanonical.get(canonical) ?? {
                  canonicalPath: canonical,
                  canonicalRoot: canonical,
                  project: workspace.findProjectForPath(canonical)!,
                  file: workspace.findFileByUri(fileResult.uri)!,
                  folderIndex,
                  relativePath: fileResult.relativePath,
                  targetIndex: entries.length,
                };
              const openAliases = mapper.openUrisFor(canonical);
              const wasOpen =
                openAtStart.has(canonical) || openedDuringScan.has(canonical);
              const finalResult =
                openAliases.length > 0
                  ? publishAliasesForOpen(canonical, meta, fileResult)
                  : finalizeClosed(canonical, meta, fileResult, wasOpen);
              if (finalResult) {
                entries.push({
                  targetIndex: meta.targetIndex,
                  folderIndex: meta.folderIndex,
                  relativePath: meta.relativePath,
                  result: finalResult,
                });
              }
            }
          }
          for (const [canonical, meta] of deferredByCanonical) {
            const openAliases = mapper.openUrisFor(canonical);
            const finalResult =
              openAliases.length > 0
                ? publishAliasesForOpen(canonical, meta)
                : finalizeClosed(canonical, meta, undefined, true);
            if (finalResult) {
              entries.push({
                targetIndex: meta.targetIndex,
                folderIndex: meta.folderIndex,
                relativePath: meta.relativePath,
                result: finalResult,
              });
            }
          }
          for (const [canonical, entry] of [...workspaceScan]) {
            if (finalScan.has(canonical)) continue;
            if (mapper.openUrisFor(canonical).length > 0) {
              workspaceScan.delete(canonical);
              continue;
            }
            if (!finalClosed.has(canonical)) {
              sendDiagnostics(entry.uri, [], { forget: true });
              workspaceScan.delete(canonical);
            }
          }
          workspaceScan = finalScan;
          for (const [canonical, last] of finalClosed) {
            lastWorkspaceScan.set(canonical, last);
          }
          entries.sort((left, right) => left.targetIndex - right.targetIndex);
          const finalFolders: WorkspaceLintFolderResult[] = result.folders.map((folder) => ({
            root: folder.root,
            files: [],
          }));
          const summary = emptyWorkspaceLintSummary();
          for (const entry of entries) {
            const folder = finalFolders[entry.folderIndex];
            if (!folder) continue;
            folder.files.push(entry.result);
            summary.checkedFiles++;
            if (entry.result.diagnostics.length > 0) {
              summary.problemFiles++;
              for (const diagnostic of entry.result.diagnostics) {
                summary.problems++;
                if (diagnostic.severity === 1) summary.errors++;
                else if (diagnostic.severity === 3) summary.informations++;
                else summary.warnings++;
              }
            }
          }
          const finalProgress: WorkspaceLintProgress = {
            folders: finalFolders,
            summary,
            totalFiles: result.totalFiles,
            final: true,
          };
          await connection.sendNotification(
            WORKSPACE_LINT_PROGRESS_NOTIFICATION,
            finalProgress,
          );
          return { cancelled: false, folders: finalFolders, summary };
        });
      } finally {
        lintWorkspaceActive = false;
      }
    },
  );

  await connection.listen();
}
