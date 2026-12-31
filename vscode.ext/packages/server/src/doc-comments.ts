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

const DOC_PREFIX_RE = /^##\s?/;
const HEADER_COMMENT_PREFIX_RE = /^#+\s?/;

function stripDocMarker(line: string): string {
  return line.trim().replace(DOC_PREFIX_RE, '');
}

export function docsAbove(file: IndexedFile, offset: number): string | undefined {
  const collected: string[] = [];
  let lineEnd = file.text.lastIndexOf('\n', Math.max(0, offset - 1));
  while (lineEnd >= 0) {
    const lineStart = file.text.lastIndexOf('\n', lineEnd - 1) + 1;
    const trimmed = file.text.slice(lineStart, lineEnd).trim();
    if (!trimmed.startsWith('##')) break;
    collected.unshift(trimmed.replace(DOC_PREFIX_RE, ''));
    if (lineStart === 0) break;
    lineEnd = lineStart - 1;
  }
  return collected.length > 0 ? collected.join('\n') : undefined;
}

function trailingMethodComment(file: IndexedFile, method: MethodDeclaration): string | undefined {
  if (!method.headerCommentRange) return undefined;
  const raw = file.text
    .slice(method.headerCommentRange.start, method.headerCommentRange.end)
    .trim()
    .replace(HEADER_COMMENT_PREFIX_RE, '')
    .trim();
  return raw || undefined;
}

export function methodDocs(file: IndexedFile, method: MethodDeclaration): string | undefined {
  const above = docsAbove(file, method.range.start);
  const after = methodDocsAfterSignature(file, method);
  const trailing = trailingMethodComment(file, method);
  return [above, after, trailing].filter((part): part is string => !!part).join('\n') || undefined;
}

export function methodSignature(method: MethodDeclaration, includeLocals = true): string {
  const parameters = method.parameters
    .map((parameter) => (parameter.raw || parameter.name).trim())
    .join(';');
  const prefix = method.isStatic ? 'static:' : '';
  let signature = `@${prefix}${method.rawName || method.name}[${parameters}]`;
  if (includeLocals && method.locals.length > 0) {
    const locals = method.locals
      .map((local) => (local.raw || local.name).trim())
      .join(';');
    signature += `[${locals}]`;
  }
  return signature;
}

const UPPERCASE_UNICODE_LETTER_START_RE = /^\p{Lu}/u;

function singleHashMarkerLines(lines: TextLine[]): TextLine[] {
  return lines.filter(
    (line) => !line.content.startsWith('##') && !line.content.startsWith('#@'),
  );
}

export function isMethodDocMarkerStrictClass(
  file: IndexedFile,
  method: MethodDeclaration,
  classPrefixes: readonly string[],
): boolean {
  if (classPrefixes.length === 0) return false;
  if (!file.parse.symbols.classes.some((decl) => decl.name === method.className)) {
    return false;
  }
  return classPrefixes.some((prefix) => {
    if (!prefix || !method.className.startsWith(prefix)) return false;
    return UPPERCASE_UNICODE_LETTER_START_RE.test(method.className.slice(prefix.length));
  });
}

export function methodDocMarkerLines(
  file: IndexedFile,
  method: MethodDeclaration,
  strict = false,
): TextLine[] {
  const leading = leadingMethodCommentLines(file, method);
  if (!strict && !leading.some((line) => line.content.startsWith('##'))) return [];
  return singleHashMarkerLines(leading);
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
