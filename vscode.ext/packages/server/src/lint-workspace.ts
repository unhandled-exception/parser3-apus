import * as path from 'path';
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

const EMPTY_SUMMARY: WorkspaceLintSummary = {
  checkedFiles: 0,
  problemFiles: 0,
  problems: 0,
  errors: 0,
  warnings: 0,
  informations: 0,
};

function isInsideRoot(root: string, filePath: string): boolean {
  const rel = path.relative(root, filePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function isWorkspaceLintFile(project: ProjectIndex, file: IndexedFile): boolean {
  if (!isInsideRoot(project.root, file.path)) return false;
  if (!/\.(p|pt)$/i.test(file.path)) return false;
  if (project.isIgnoredPath(file.path)) return false;
  const settings = project.getSnapshot().project;
  const include = settings.include ?? [];
  const exclude = settings.exclude ?? [];
  if (include.length > 0 && !matchesAnyGlob(file.path, include, project.root)) return false;
  if (exclude.length > 0 && matchesAnyGlob(file.path, exclude, project.root)) return false;
  return true;
}

function countDiagnostics(files: WorkspaceLintFileResult[], summary: WorkspaceLintSummary): void {
  for (const file of files) {
    summary.checkedFiles++;
    if (file.diagnostics.length === 0) continue;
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
}

export async function lintWorkspace(
  workspace: WorkspaceManager,
  rules: DiagnosticRuleSettings,
  isCancelled: () => boolean,
  yieldToEventLoop: () => Promise<void> = () =>
    new Promise<void>((resolve) => setImmediate(resolve)),
): Promise<WorkspaceLintResult> {
  const folders: WorkspaceLintFolderResult[] = [];
  const summary: WorkspaceLintSummary = { ...EMPTY_SUMMARY };
  const seenPaths = new Set<string>();
  for (const project of workspace.getProjects()) {
    const files: WorkspaceLintFileResult[] = [];
    for (const file of project.getFiles()) {
      if (seenPaths.has(file.path)) continue;
      if (!isWorkspaceLintFile(project, file)) continue;
      if (isCancelled()) {
        return { cancelled: true, folders: [], summary: { ...EMPTY_SUMMARY } };
      }
      await yieldToEventLoop();
      if (isCancelled()) {
        return { cancelled: true, folders: [], summary: { ...EMPTY_SUMMARY } };
      }
      seenPaths.add(file.path);
      const relativePath = path
        .relative(project.root, file.path)
        .split(path.sep)
        .join('/');
      files.push({
        uri: file.uri,
        relativePath,
        diagnostics: collectDiagnostics({ file, project, rules }),
      });
    }
    countDiagnostics(files, summary);
    folders.push({ root: project.root, files });
  }
  return { cancelled: false, folders, summary };
}
