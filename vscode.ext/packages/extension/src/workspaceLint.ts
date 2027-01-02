export interface WorkspaceLintDiagnostic {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
}

export interface WorkspaceLintFileResult {
  uri: string;
  relativePath: string;
  diagnostics: WorkspaceLintDiagnostic[];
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
  final: boolean;
}

export interface WorkspaceLintStream {
  printedFiles: Set<string>;
  printedFolders: Set<string>;
  printedLines: number;
}

export const WORKSPACE_LINT_PROGRESS_NOTIFICATION = 'parser3-apus/lintWorkspaceProgress';

export function pluralRu(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

export function formatWorkspaceLintSummary(summary: WorkspaceLintSummary): string {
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

export function formatWorkspaceLintDiagnosticLines(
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

export function formatWorkspaceLintProgress(progress: WorkspaceLintProgress): string {
  return `Проверено ${progress.summary.checkedFiles} из ${progress.totalFiles}, проблем ${progress.summary.problems}`;
}

export function formatWorkspaceLintCancelled(
  progress: WorkspaceLintProgress | undefined,
): string {
  if (!progress) {
    return 'Проверка отменена: обработано 0 из 0. Возможно, уже выполняется другая проверка. Дождитесь её завершения или повторите позже.';
  }
  return `Проверка отменена: обработано ${progress.summary.checkedFiles} из ${progress.totalFiles}`;
}

export function createWorkspaceLintStream(): WorkspaceLintStream {
  return {
    printedFiles: new Set(),
    printedFolders: new Set(),
    printedLines: 0,
  };
}

export function appendWorkspaceLintProgressLines(
  stream: WorkspaceLintStream,
  progress: Pick<WorkspaceLintProgress, 'folders'>,
): string[] {
  const lines: string[] = [];
  for (const folder of progress.folders) {
    for (const file of folder.files) {
      if (stream.printedFiles.has(file.uri)) continue;
      stream.printedFiles.add(file.uri);
      if (file.diagnostics.length === 0) continue;
      if (!stream.printedFolders.has(folder.root)) {
        lines.push(`> ${folder.root}`);
        stream.printedFolders.add(folder.root);
      }
      lines.push(...formatWorkspaceLintDiagnosticLines(file.relativePath, file.diagnostics));
    }
  }
  stream.printedLines += lines.length;
  return lines;
}
