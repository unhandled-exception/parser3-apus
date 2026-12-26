import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import {
  ParseResult,
  Range as ParserRange,
  MethodDeclaration,
  ClassDeclaration,
  offsetToPosition,
  positionToOffset,
} from '@parser3-apus/parser';
import { NormalizedClass, NormalizedSnapshot, defaultBuiltinPath } from '@parser3-apus/catalog';
import type {
  ContextItem,
  ContextLabel,
  DataCategory,
  ErrorEnvelope,
  OkEnvelope,
  Position,
  ProvenanceSource,
  Range,
  T3Reason,
  ValidationIssue,
} from '@parser3-apus/llm-contract';
import { LLM_CONTRACT_VERSION } from '@parser3-apus/llm-contract';
import { IndexedFile, ProjectIndex } from '../project';
import { TextLine, splitTextLines, lineIndexContaining } from '../doc-comments';
import { withRequestReadOnly } from '../request-scope';

export type LlmSource = 'workspace' | 'untitled';

export interface RequestFile {
  uri: string;
  version: number;
  text: string;
  parsed: ParseResult;
  source: LlmSource;
  /** Абсолютный путь для workspace-файла. */
  fsPath?: string;
  /** Относительный путь внутри workspace для file_path; для untitled — 'untitled'. */
  displayPath: string;
  isTemplate: boolean;
}

export interface LlmRequestBase {
  file: RequestFile;
  project?: ProjectIndex;
  catalog: NormalizedSnapshot;
  isCancelled?: () => boolean;
  /** true, если проект недоступен или ещё не готов (локальный режим). */
  local: boolean;
}

export function inRequestScope<T>(req: Pick<LlmRequestBase, 'project'>, fn: () => T): T {
  return req.project
    ? req.project.runReadOnly(fn)
    : withRequestReadOnly(fn);
}

export function isCancelled(req: { isCancelled?: () => boolean }): boolean {
  return req.isCancelled?.() === true;
}

export function okEnvelope<T>(
  uri: string,
  version: number,
  result: T,
): OkEnvelope<T> {
  return { contractVersion: LLM_CONTRACT_VERSION, ok: true, uri, version, result };
}

export function errorEnvelope(
  reason: T3Reason,
  uri?: string,
  version?: number,
  errors?: ValidationIssue[],
): ErrorEnvelope {
  return {
    contractVersion: LLM_CONTRACT_VERSION,
    ok: false,
    reason,
    ...(uri !== undefined ? { uri } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(errors !== undefined ? { errors } : {}),
  };
}

export function textOf(lines: TextLine[], startLine: number, endLine: number): string {
  const parts: string[] = [];
  for (let index = startLine; index <= endLine; index++) {
    parts.push(lines[index]?.content ?? '');
  }
  return parts.join('\n');
}

export function detectLineEnding(text: string, offset = 0): '\n' | '\r\n' {
  let index = text.indexOf('\n', offset);
  if (index < 0) index = text.indexOf('\n');
  if (index >= 0) return index > 0 && text[index - 1] === '\r' ? '\r\n' : '\n';
  return '\n';
}

export function clampOffset(text: string, offset: number): number {
  return Math.max(0, Math.min(text.length, offset));
}

export function lspRange(text: string, start: number, end: number): Range {
  const safeStart = clampOffset(text, Math.min(start, end));
  const safeEnd = clampOffset(text, Math.max(start, end));
  return {
    start: offsetToPosition(text, safeStart),
    end: offsetToPosition(text, safeEnd),
  };
}

export function isPositionShape(value: unknown): value is Position {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { line?: unknown; character?: unknown };
  return (
    typeof candidate.line === 'number' &&
    typeof candidate.character === 'number' &&
    Number.isInteger(candidate.line) &&
    Number.isInteger(candidate.character) &&
    candidate.line >= 0 &&
    candidate.character >= 0
  );
}

export function isRangeShape(value: unknown): value is Range {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { start?: unknown; end?: unknown };
  return isPositionShape(candidate.start) && isPositionShape(candidate.end);
}

function offsetForPosition(text: string, position: Position): number | undefined {
  let line = 0;
  let lineStart = 0;
  while (line < position.line) {
    const newline = text.indexOf('\n', lineStart);
    if (newline < 0) return undefined;
    line++;
    lineStart = newline + 1;
  }
  let lineEnd = text.indexOf('\n', lineStart);
  if (lineEnd < 0) lineEnd = text.length;
  if (lineEnd > lineStart && text[lineEnd - 1] === '\r') lineEnd--;
  if (position.character > lineEnd - lineStart) return undefined;
  return lineStart + position.character;
}

export function isValidPosition(text: string, position: unknown): position is Position {
  return isPositionShape(position) && offsetForPosition(text, position) !== undefined;
}

export function positionOffsetStrict(text: string, position: Position): number | undefined {
  if (!isPositionShape(position)) return undefined;
  return offsetForPosition(text, position);
}

export function rangeEndpointsLoose(
  text: string,
  range: unknown,
): { start: number; end: number } | undefined {
  if (!isRangeShape(range)) return undefined;
  const start = offsetForPosition(text, range.start);
  const end = offsetForPosition(text, range.end);
  if (start === undefined || end === undefined) return undefined;
  return { start, end };
}

export function rangeOffsets(
  text: string,
  range: Range,
): { start: number; end: number } | undefined {
  const offsets = rangeEndpointsLoose(text, range);
  if (!offsets || offsets.start > offsets.end) return undefined;
  return offsets;
}

export function rangesOverlap(
  a: { start: number; end: number },
  b: { start: number; end: number },
): boolean {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  if (a.start === a.end) return a.start > b.start && a.start < b.end;
  if (b.start === b.end) return b.start > a.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

export function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  let end = Math.max(0, maxChars);
  if (end > 0 && end < text.length) {
    if (text[end - 1] === '\r' && text[end] === '\n') end -= 1;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return { text: text.slice(0, end), truncated: true };
}

export function truncateContextItem(
  item: ContextItem,
  maxChars: number,
): ContextItem | undefined {
  const truncated = truncateText(item.text, maxChars);
  if (!truncated.text) return undefined;
  if (!item.range) {
    return { ...item, text: truncated.text, truncated: true };
  }
  const start = item.range.start;
  let line = start.line;
  let character = start.character;
  for (let index = 0; index < truncated.text.length; index++) {
    const ch = truncated.text[index]!;
    if (ch === '\n') {
      line++;
      character = 0;
    } else if (ch === '\r') {
      if (truncated.text[index + 1] === '\n') continue;
      line++;
      character = 0;
    } else {
      character++;
    }
  }
  return {
    ...item,
    text: truncated.text,
    range: { start, end: { line, character } },
    truncated: true,
  };
}

export function contextItem(input: {
  id: string;
  label: ContextLabel;
  source: ProvenanceSource;
  uri: string;
  assetHash?: string;
  range?: Range;
  text: string;
  category: DataCategory;
  truncated?: boolean;
}): ContextItem {
  return {
    id: input.id,
    label: input.label,
    source: input.source,
    uri: input.uri,
    ...(input.assetHash !== undefined ? { assetHash: input.assetHash } : {}),
    ...(input.range !== undefined ? { range: input.range } : {}),
    text: input.text,
    category: input.category,
    ...(input.truncated ? { truncated: true } : {}),
  };
}

export function currentSourceUri(req: LlmRequestBase): {
  source: ProvenanceSource;
  uri: string;
} {
  return {
    source: req.file.source === 'untitled' ? 'untitled' : 'workspace',
    uri: req.file.uri,
  };
}

export function filePathItem(req: LlmRequestBase): ContextItem {
  const current = currentSourceUri(req);
  return contextItem({
    id: 'file_path',
    label: 'file_path',
    source: current.source,
    uri: current.uri,
    text: req.file.displayPath,
    category: 'file_paths',
  });
}

let builtinHashCache: string | undefined;
let builtinHashComputed = false;

export function builtinCatalogAssetHash(): string | undefined {
  if (builtinHashComputed) return builtinHashCache;
  builtinHashComputed = true;
  try {
    const data = fs.readFileSync(defaultBuiltinPath());
    builtinHashCache = crypto.createHash('sha256').update(data).digest('hex');
  } catch {
    builtinHashCache = undefined;
  }
  return builtinHashCache;
}

export function currentIndexedFile(req: LlmRequestBase): IndexedFile {
  if (req.file.source === 'workspace' && req.file.fsPath) {
    const indexed = req.project?.getFile(req.file.fsPath);
    if (indexed && indexed.text === req.file.text) return indexed;
    return {
      path: req.file.fsPath,
      uri: req.file.uri,
      text: req.file.text,
      parse: req.file.parsed,
      external: false,
    };
  }
  return {
    path: req.file.uri,
    uri: req.file.uri,
    text: req.file.text,
    parse: req.file.parsed,
    external: false,
  };
}

export function methodSignatureEndOffset(method: MethodDeclaration): number {
  if (method.headerCommentRange) return method.headerCommentRange.end;
  if (method.localsRange) return method.localsRange.end + 1;
  if (method.parametersRange) return method.parametersRange.end + 1;
  return method.nameRange.end;
}

export function methodSignatureLineRange(
  text: string,
  method: MethodDeclaration,
): { start: number; end: number } {
  const lines = splitTextLines(text);
  const line = lines.find(
    (candidate) =>
      method.range.start >= candidate.start && method.range.start < candidate.end,
  ) ?? lines.find(
    (candidate) =>
      method.range.start >= candidate.start && method.range.start <= candidate.end,
  );
  if (!line) {
    return { start: method.range.start, end: methodSignatureEndOffset(method) };
  }
  return { start: line.start, end: line.start + line.content.length };
}

export function methodSignatureText(file: IndexedFile, method: MethodDeclaration): string {
  const range = methodSignatureLineRange(file.text, method);
  return file.text.slice(range.start, range.end).replace(/\r$/, '');
}

export function methodBodyText(
  file: IndexedFile,
  method: MethodDeclaration,
): { text: string; start: number; end: number } {
  const lines = splitTextLines(file.text);
  const line = lines.find(
    (candidate) =>
      method.range.start >= candidate.start && method.range.start < candidate.end,
  );
  const bodyStart = line ? line.end : method.range.start;
  const bodyEnd = Math.max(bodyStart, Math.min(file.text.length, method.range.end));
  let start = bodyStart;
  let end = bodyEnd;
  while (start < end && /\s/.test(file.text[start]!)) start++;
  while (end > start && /\s/.test(file.text[end - 1]!)) end--;
  return { text: file.text.slice(start, end), start, end };
}

export function methodBodySlice(file: IndexedFile, method: MethodDeclaration): string {
  return methodBodyText(file, method).text;
}

export function classHeaderText(file: IndexedFile, decl: ClassDeclaration): string {
  const lines = splitTextLines(file.text);
  const startLine = lineIndexContaining(lines, decl.nameRange.start);
  if (startLine < 0) return '';
  const nextBoundary = classHeaderEndOffset(file, decl);
  let end = nextBoundary;
  while (end > 0 && /\s/.test(file.text[end - 1]!)) {
    if (file.text[end - 1] === '\n') break;
    end--;
  }
  const firstLine = lines[startLine]!;
  const classLine = lines.find((line) => line.start <= decl.range.start && decl.range.start < line.end);
  const start = classLine?.start ?? firstLine.start;
  return file.text.slice(start, Math.max(start, end)).replace(/\r/g, '').trimEnd();
}

export function classHeaderEndOffset(file: IndexedFile, decl: ClassDeclaration): number {
  const lines = splitTextLines(file.text);
  const classStart =
    lines.find((line) => line.start <= decl.nameRange.start && decl.nameRange.start < line.end)
      ?.start ?? decl.nameRange.start;
  const nextClassStart =
    file.parse.symbols.classes
      .filter((candidate) => candidate.nameRange.start > decl.nameRange.start)
      .map((candidate) => {
        const line = lines.find(
          (item) => item.start <= candidate.range.start && candidate.range.start < item.end,
        );
        return line?.start ?? candidate.range.start;
      })
      .sort((a, b) => a - b)[0] ?? file.text.length;
  const firstMethodStart =
    file.parse.symbols.methods
      .filter(
        (method) =>
          !method.implicitMain &&
          method.className === decl.name &&
          method.range.start > decl.range.start,
      )
      .map((method) => {
        const line = lines.find(
          (item) => item.start <= method.range.start && method.range.start < item.end,
        );
        return line?.start ?? method.range.start;
      })
      .sort((a, b) => a - b)[0] ?? nextClassStart;
  return Math.max(classStart, Math.min(nextClassStart, firstMethodStart));
}

export function classSymbolRange(
  file: IndexedFile,
  decl: ClassDeclaration,
  docsAboveStart?: number,
): ParserRange {
  const lines = splitTextLines(file.text);
  const start =
    docsAboveStart ??
    lines.find((line) => line.start <= decl.range.start && decl.range.start < line.end)?.start ??
    decl.range.start;
  let end = classHeaderEndOffset(file, decl);
  for (const method of file.parse.symbols.methods) {
    if (method.implicitMain || method.className !== decl.name) continue;
    if (method.range.start >= decl.range.start && method.range.end <= file.text.length) {
      end = Math.max(end, method.range.end);
    }
  }
  // Включаем строки заголовка до первой пустой строки перед методом/концом класса.
  const headerLines = lines.filter(
    (line) => line.start >= start && line.start < classHeaderEndOffset(file, decl),
  );
  for (const line of headerLines) {
    if (line.content.trim()) end = Math.max(end, line.start + line.content.length);
  }
  return { start, end: Math.min(file.text.length, Math.max(start, end)) };
}

export function methodSymbolRange(
  file: IndexedFile,
  method: MethodDeclaration,
  docsAboveStart?: number,
): ParserRange {
  const lines = splitTextLines(file.text);
  const signatureLine = lineIndexContaining(lines, method.range.start);
  const signatureStart = signatureLine >= 0 ? lines[signatureLine]!.start : method.range.start;
  return {
    start: Math.min(file.text.length, docsAboveStart ?? signatureStart),
    end: Math.min(file.text.length, Math.max(method.range.end, signatureStart)),
  };
}

export interface CatalogFact {
  key: string;
  text: string;
  source: 'catalogBuiltin' | 'catalogProject';
  uri: string;
  assetHash?: string;
}

function catalogProvenance(
  req: LlmRequestBase,
  owner: NormalizedClass,
): Pick<CatalogFact, 'source' | 'uri' | 'assetHash'> | undefined {
  if (owner.origin === 'user') return undefined;
  const source =
    owner.origin === 'builtin' || owner.origin === 'apus'
      ? 'catalogBuiltin'
      : 'catalogProject';
  const uri =
    source === 'catalogBuiltin'
      ? 'parser3-apus-catalog://builtin'
      : owner.sourceFile
        ? pathToFileURL(owner.sourceFile).href
        : req.project
          ? pathToFileURL(path.join(req.project.root, '.parser3-apus', 'catalog.json')).href
          : undefined;
  if (!uri) return undefined;
  const assetHash = source === 'catalogBuiltin' ? builtinCatalogAssetHash() : undefined;
  if (source === 'catalogBuiltin' && !assetHash) return undefined;
  return { source, uri, ...(assetHash ? { assetHash } : {}) };
}

export function catalogFactForMethod(
  req: LlmRequestBase,
  className: string,
  methodName: string,
): CatalogFact | undefined {
  const cls = req.catalog.classByName.get(className);
  if (!cls || cls.origin === 'user') return undefined;
  const method = (() => {
    let current: NormalizedClass | undefined = cls;
    const visited = new Set<string>();
    while (current && !visited.has(current.name)) {
      visited.add(current.name);
      if (current.origin === 'user') return undefined;
      const found = current.methods.find((candidate) => candidate.name === methodName);
      if (found) return { cls: current, method: found };
      current = current.base ? req.catalog.classByName.get(current.base) : undefined;
    }
    return undefined;
  })();
  if (!method) return undefined;
  const provenance = catalogProvenance(req, method.cls);
  if (!provenance) return undefined;
  const signature =
    method.method.signature ??
    `${method.cls.name}.${method.method.name}`;
  const description = method.method.description ? ` — ${method.method.description}` : '';
  return {
    key: `${provenance.source}:${method.cls.id}:${method.method.name}`,
    text: `${signature}${description}`,
    ...provenance,
  };
}

export function catalogFactForClass(req: LlmRequestBase, className: string): CatalogFact | undefined {
  const cls = req.catalog.classByName.get(className);
  if (!cls || cls.origin === 'user') return undefined;
  const provenance = catalogProvenance(req, cls);
  if (!provenance) return undefined;
  return {
    key: `${provenance.source}:${cls.id}:class`,
    text: `${cls.name}${cls.base ? ` @BASE ${cls.base}` : ''}${cls.origin ? ` (${cls.origin})` : ''}`,
    ...provenance,
  };
}

export function docsForMethodFromLines(
  lines: TextLine[],
  method: MethodDeclaration,
  fileText: string,
): { text: string; start: number; end: number; lines: TextLine[] } | undefined {
  const signatureLine = lineIndexContaining(lines, method.range.start);
  if (signatureLine < 0) return undefined;
  const signatureEndLine = signatureLine;
  const collected: TextLine[] = [];
  // Документация после сигнатуры: первая серия ##-строк после строки сигнатуры.
  let index = signatureEndLine + 1;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.content.startsWith('##')) {
      collected.push(line);
      index++;
      continue;
    }
    if (collected.length > 0) break;
    if (line.content.startsWith('#')) {
      index++;
      continue;
    }
    break;
  }
  if (collected.length === 0) {
    // Legacy-документация над сигнатурой.
    index = signatureLine - 1;
    while (index >= 0) {
      const line = lines[index]!;
      if (!line.content.startsWith('##')) break;
      collected.unshift(line);
      index--;
    }
  }
  if (collected.length === 0) return undefined;
  const first = collected[0]!;
  const last = collected[collected.length - 1]!;
  const end = last.start + last.content.length;
  return {
    lines: collected,
    start: first.start,
    end,
    text: fileText.slice(first.start, end),
  };
}

export function safeIdentifier(value: string | undefined): string | undefined {
  if (!value || value.length < 1 || value.length > 64) return undefined;
  return /^[A-Za-z0-9_$.@-]+$/.test(value) ? value : undefined;
}

export function currentRequestFile(req: LlmRequestBase): IndexedFile {
  return {
    path: req.file.fsPath ?? req.file.uri,
    uri: req.file.uri,
    text: req.file.text,
    parse: req.file.parsed,
    external: false,
  };
}
