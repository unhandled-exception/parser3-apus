import { ClassDeclaration, MethodDeclaration } from '@parser3-apus/parser';
import { isNolintDirectiveLine } from './nolint-line';
import { IndexedFile } from './project';

export interface TextLine {
  start: number;
  end: number;
  content: string;
}

export function splitTextLines(text: string): TextLine[] {
  const lines: TextLine[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline + 1;
    const contentEnd = newline < 0 ? text.length : newline;
    lines.push({
      start,
      end,
      content: text.slice(start, contentEnd).replace(/\r$/, ''),
    });
    if (newline < 0) break;
    start = end;
  }
  return lines;
}

export function lineIndexContaining(lines: TextLine[], offset: number): number {
  let low = 0;
  let high = lines.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const line = lines[middle];
    if (offset < line.start) high = middle - 1;
    else if (offset >= line.end) low = middle + 1;
    else return middle;
  }
  return -1;
}

function methodSignatureEnd(method: MethodDeclaration): number {
  return (
    method.headerCommentRange?.end ??
    method.localsRange?.end ??
    method.parametersRange?.end ??
    method.nameRange.end
  );
}

/** Комментарии в первой колонке сразу после строки сигнатуры метода. */
export function leadingMethodCommentLines(
  file: IndexedFile,
  method: MethodDeclaration,
): TextLine[] {
  const lines = splitTextLines(file.text);
  const signatureLine = lineIndexContaining(lines, methodSignatureEnd(method));
  if (signatureLine < 0) return [];
  const result: TextLine[] = [];
  for (let index = signatureLine + 1; index < lines.length; index++) {
    const line = lines[index];
    if (!line.content.startsWith('#')) break;
    if (isNolintDirectiveLine(line.content)) continue;
    result.push(line);
  }
  return result;
}

function stripDocMarker(line: string): string {
  return line.trim().replace(/^##\s?/, '');
}

export function methodDocMarkerLines(
  file: IndexedFile,
  method: MethodDeclaration,
): TextLine[] {
  return leadingMethodCommentLines(file, method).filter(
    (line) => !line.content.startsWith('##') && !line.content.startsWith('#@'),
  );
}

export function methodDocsAfterSignature(
  file: IndexedFile,
  method: MethodDeclaration,
): string | undefined {
  const docs: string[] = [];
  for (const line of leadingMethodCommentLines(file, method)) {
    if (!line.content.startsWith('##')) break;
    docs.push(stripDocMarker(line.content));
  }
  return docs.length > 0 ? docs.join('\n') : undefined;
}

export function classDocsInHeader(
  file: IndexedFile,
  decl: ClassDeclaration,
): string | undefined {
  const lines = splitTextLines(file.text);
  const nameLine = lineIndexContaining(lines, decl.nameRange.end);
  if (nameLine < 0) return undefined;
  const nextClassStart =
    file.parse.symbols.classes
      .filter((candidate) => candidate.range.start > decl.range.start)
      .sort((a, b) => a.range.start - b.range.start)[0]?.range.start ?? file.text.length;
  const firstMethodStart =
    file.parse.symbols.methods
      .filter(
        (method) =>
          !method.implicitMain &&
          method.className === decl.name &&
          method.range.start > decl.range.start,
      )
      .sort((a, b) => a.range.start - b.range.start)[0]?.range.start ?? nextClassStart;
  const headerEnd = Math.min(nextClassStart, firstMethodStart);
  const docs: string[] = [];
  for (let index = nameLine + 1; index < lines.length; index++) {
    const line = lines[index];
    if (line.start >= headerEnd) break;
    if (line.content.startsWith('##')) docs.push(stripDocMarker(line.content));
  }
  return docs.length > 0 ? docs.join('\n') : undefined;
}
