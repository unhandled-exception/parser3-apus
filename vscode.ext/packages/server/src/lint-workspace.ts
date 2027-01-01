import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver/node';
import { collectDiagnostics, DiagnosticRuleSettings } from './diagnostics';
import { IndexedFile, ProjectIndex, WorkspaceManager } from './project';
import { matchesAnyGlob } from './util';

export interface WorkspaceLintFileResult {
  uri: string;
  relativePath: string;
  diagnostics: Diagnostic[];
}

export interface WorkspaceLintFolderResult {
  root: string;
  files: WorkspaceLintFileResult[];
}

export interface WorkspaceLintSummary {
  checkedFiles: number;
  problemFiles: number;
  problems: number;
  errors: number;
  warnings: number;
  informations: number;
}

export interface WorkspaceLintResult {
  cancelled: boolean;
  folders: WorkspaceLintFolderResult[];
  summary: WorkspaceLintSummary;
}

export interface WorkspaceLintProgress {
  folders: WorkspaceLintFolderResult[];
  summary: WorkspaceLintSummary;
  totalFiles: number;
}

export interface WorkspaceLintOptions {
  onFileChecked?: (file: WorkspaceLintFileResult) => void;
  onProgress?: (progress: WorkspaceLintProgress) => void;
  yieldToEventLoop?: () => Promise<void>;
  now?: () => number;
  progressIntervalMs?: number;
  methodDocMarkerClassPrefixes?: readonly string[];
}

export const WORKSPACE_LINT_PROGRESS_NOTIFICATION = 'parser3-apus/lintWorkspaceProgress';

const PROGRESS_INTERVAL_MS = 100;

const EMPTY_SUMMARY: WorkspaceLintSummary = {
  checkedFiles: 0,
  problemFiles: 0,
  problems: 0,
  errors: 0,
  warnings: 0,
  informations: 0,
};

export function emptyWorkspaceLintSummary(): WorkspaceLintSummary {
  return { ...EMPTY_SUMMARY };
}

export function cancelledWorkspaceLintResult(): WorkspaceLintResult {
  return { cancelled: true, folders: [], summary: emptyWorkspaceLintSummary() };
}

export class WorkspaceLintSingleFlight {
  private active = false;

  async runIfIdle(
    run: () => Promise<WorkspaceLintResult>,
  ): Promise<WorkspaceLintResult> {
    if (this.active) return cancelledWorkspaceLintResult();
    this.active = true;
    try {
      return await run();
    } finally {
      this.active = false;
    }
  }
}

function workspaceLintRelativePath(
  project: ProjectIndex,
  file: IndexedFile,
): string | undefined {
  const relativePath = project.relativePathInside(file.path);
  if (relativePath === undefined) return undefined;
  if (!/\.(p|pt)$/i.test(file.path)) return undefined;
  if (project.isIgnoredPath(file.path)) return undefined;
  const settings = project.getSnapshot().project;
  const include = settings.include ?? [];
  const exclude = settings.exclude ?? [];
  if (include.length > 0 && !matchesAnyGlob(file.path, include, project.root)) return undefined;
  if (exclude.length > 0 && matchesAnyGlob(file.path, exclude, project.root)) return undefined;
  return relativePath;
}

export function isWorkspaceLintFile(project: ProjectIndex, file: IndexedFile): boolean {
  return workspaceLintRelativePath(project, file) !== undefined;
}

function countFileDiagnostics(file: WorkspaceLintFileResult, summary: WorkspaceLintSummary): void {
  summary.checkedFiles++;
  if (file.diagnostics.length === 0) return;
  summary.problemFiles++;
  for (const diagnostic of file.diagnostics) {
    summary.problems++;
    if (diagnostic.severity === DiagnosticSeverity.Error) summary.errors++;
    else if (diagnostic.severity === DiagnosticSeverity.Information) {
      summary.informations++;
    } else {
      summary.warnings++;
    }
  }
}

interface WorkspaceLintTarget {
  folderIndex: number;
  project: ProjectIndex;
  file: IndexedFile;
  relativePath: string;
}

export async function lintWorkspace(
  workspace: WorkspaceManager,
  rules: DiagnosticRuleSettings,
  isCancelled: () => boolean,
  options: WorkspaceLintOptions = {},
): Promise<WorkspaceLintResult> {
  const yieldToEventLoop =
    options.yieldToEventLoop ??
    (() => new Promise<void>((resolve) => setImmediate(resolve)));
  const now = options.now ?? (() => Date.now());
  const progressIntervalMs = options.progressIntervalMs ?? PROGRESS_INTERVAL_MS;
  const folders: WorkspaceLintFolderResult[] = [];
  const targets: WorkspaceLintTarget[] = [];
  const seenPaths = new Set<string>();
  for (const project of workspace.getProjects()) {
    const folderIndex = folders.length;
    folders.push({ root: project.root, files: [] });
    for (const file of project.getFiles()) {
      if (seenPaths.has(file.path)) continue;
      const relativePath = workspaceLintRelativePath(project, file);
      if (relativePath === undefined) continue;
      seenPaths.add(file.path);
      targets.push({ folderIndex, project, file, relativePath });
    }
  }
  const summary: WorkspaceLintSummary = { ...EMPTY_SUMMARY };
  const totalFiles = targets.length;
  const progress = (): WorkspaceLintProgress => ({
    folders: folders.map((folder) => ({
      root: folder.root,
      files: [...folder.files],
    })),
    summary: { ...summary },
    totalFiles,
  });
  let lastProgressAt = -Infinity;
  const sendProgress = (force: boolean): void => {
    if (!options.onProgress) return;
    const current = now();
    if (!force && current - lastProgressAt < progressIntervalMs) return;
    lastProgressAt = current;
    options.onProgress(progress());
  };
  const cancelledResult = (): WorkspaceLintResult => {
    sendProgress(true);
    return cancelledWorkspaceLintResult();
  };
  for (const target of targets) {
    if (isCancelled()) return cancelledResult();
    await yieldToEventLoop();
    if (isCancelled()) return cancelledResult();
    const result: WorkspaceLintFileResult = {
      uri: target.file.uri,
      relativePath: target.relativePath,
      diagnostics: collectDiagnostics({
        file: target.file,
        project: target.project,
        rules,
        ...(options.methodDocMarkerClassPrefixes
          ? { methodDocMarkerClassPrefixes: options.methodDocMarkerClassPrefixes }
          : {}),
      }),
    };
    folders[target.folderIndex].files.push(result);
    countFileDiagnostics(result, summary);
    options.onFileChecked?.(result);
    sendProgress(false);
  }
  if (isCancelled()) return cancelledResult();
  sendProgress(true);
  return { cancelled: false, folders, summary };
}
