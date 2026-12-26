import {
  ClassDeclaration,
  MethodDeclaration,
  Range as ParserRange,
} from '@parser3-apus/parser';
import type {
  DocAnchor,
  DocsTarget,
  Range,
} from '@parser3-apus/llm-contract';
import { splitTextLines, TextLine, lineIndexContaining } from '../doc-comments';
import { isNolintDirectiveLine } from '../nolint-line';
import { IndexedFile } from '../project';
import {
  LlmRequestBase,
  classHeaderEndOffset,
  classSymbolRange,
  detectLineEnding,
  lspRange,
  methodSignatureEndOffset,
  methodSymbolRange,
  textOf,
} from './shared';

export interface ResolvedDocsTarget {
  target: DocsTarget;
  method?: MethodDeclaration;
  classDecl?: ClassDeclaration;
  docsLines?: TextLine[];
  docsText?: string;
  docsIsPlaceholder?: boolean;
  docsAboveStart?: number;
  signatureStartOffset: number;
  signatureEndOffset: number;
  triggerRanges: Range[];
  triggerOffsets: ParserRange[];
}

export type DocsTargetResolution =
  | { ok: true; resolved: ResolvedDocsTarget }
  | { ok: false; reason: 'noTarget' | 'unsupportedSymbol' };

function isPlaceholderLine(line: TextLine): boolean {
  return /^##[ \t]*$/.test(line.content);
}

function lineHasEol(text: string, line: TextLine): boolean {
  return line.end > line.start + line.content.length && text[line.end - 1] === '\n';
}

function lineEndingFor(text: string, line: TextLine): '\n' | '\r\n' {
  if (lineHasEol(text, line) && line.end >= 2 && text[line.end - 2] === '\r') {
    return '\r\n';
  }
  if (lineHasEol(text, line)) return '\n';
  return detectLineEnding(text, line.start);
}

function clusterFullRange(
  text: string,
  lines: TextLine[],
  firstIndex: number,
  lastIndex: number,
  lineEnding: '\n' | '\r\n',
): { editRange: ParserRange; prefix: string; suffix: string } {
  const first = lines[firstIndex]!;
  const last = lines[lastIndex]!;
  const end = last.end;
  const suffix = lineHasEol(text, last) ? lineEnding : '';
  return {
    editRange: { start: first.start, end },
    prefix: '',
    suffix,
  };
}

function anchor(
  text: string,
  mode: DocAnchor['mode'],
  editRange: ParserRange,
  lineEnding: '\n' | '\r\n',
  prefix: string,
  suffix: string,
): DocAnchor {
  return {
    mode,
    editRange: lspRange(text, editRange.start, editRange.end),
    lineEnding,
    prefix,
    suffix,
  };
}

interface DocsSearch {
  nonEmptyAbove?: { first: number; last: number };
  nonEmptyAfter?: { first: number; last: number };
  placeholder?: number;
  separatedDocs: boolean;
  multiplePlaceholders: boolean;
  bothZones: boolean;
}

function analyzeMethodDocZones(
  text: string,
  lines: TextLine[],
  signatureLine: number,
): DocsSearch {
  let nonEmptyAbove: { first: number; last: number } | undefined;
  let nonEmptyAfter: { first: number; last: number } | undefined;
  let placeholder: number | undefined;
  let separatedDocs = false;
  let multiplePlaceholders = false;

  const inspectRun = (start: number, end: number, zone: 'above' | 'after'): void => {
    let currentCluster: { first: number; last: number; placeholder: boolean } | undefined;
    let clusters = 0;
    let sawNonDocComment = false;
    let seenAnyDoc = false;
    for (let index = start; index <= end; index++) {
      const line = lines[index]!;
      const content = line.content;
      const isDoc = content.startsWith('##');
      const isComment = content.startsWith('#');
      if (isDoc) {
        seenAnyDoc = true;
        const placeholderLine = isPlaceholderLine(line);
        if (!currentCluster) {
          if (clusters > 0 || sawNonDocComment) separatedDocs = true;
          currentCluster = { first: index, last: index, placeholder: placeholderLine };
          clusters++;
        } else {
          if (currentCluster.placeholder !== placeholderLine) separatedDocs = true;
          currentCluster.last = index;
        }
        if (placeholderLine) {
          if (placeholder !== undefined) multiplePlaceholders = true;
          placeholder = index;
        }
      } else {
        if (currentCluster) currentCluster = undefined;
        if (isComment) {
          const leadingAllowedNolint =
            zone === 'after' && !seenAnyDoc && isNolintDirectiveLine(content);
          if (!leadingAllowedNolint) sawNonDocComment = true;
        }
      }
      if (!isComment) {
        if (currentCluster) currentCluster = undefined;
      }
    }
    // Собираем непустой кластер этого run.
    let index = start;
    while (index <= end) {
      if (!lines[index]!.content.startsWith('##')) {
        index++;
        continue;
      }
      const first = index;
      while (index <= end && lines[index]!.content.startsWith('##')) index++;
      const last = index - 1;
      const allPlaceholder = lines
        .slice(first, last + 1)
        .every((line) => isPlaceholderLine(line));
      if (!allPlaceholder) {
        if (zone === 'above') {
          if (nonEmptyAbove) separatedDocs = true;
          nonEmptyAbove = { first, last };
        } else {
          if (nonEmptyAfter) separatedDocs = true;
          nonEmptyAfter = { first, last };
        }
      }
    }
  };

  // Комментарии над сигнатурой — только примыкающий непрерывный блок #-строк.
  let aboveStart = signatureLine;
  let aboveEnd = signatureLine - 1;
  let index = signatureLine - 1;
  while (index >= 0 && lines[index]!.content.startsWith('#')) {
    index--;
  }
  aboveStart = index + 1;
  if (aboveStart <= aboveEnd) {
    inspectRun(aboveStart, aboveEnd, 'above');
  }

  // Комментарии после сигнатуры — непрерывный блок #-строк.
  let afterStart = signatureLine + 1;
  let afterEnd = afterStart - 1;
  index = signatureLine + 1;
  while (index < lines.length && lines[index]!.content.startsWith('#')) {
    afterEnd = index;
    index++;
  }
  if (afterStart <= afterEnd) {
    inspectRun(afterStart, afterEnd, 'after');
  }

  return {
    nonEmptyAbove,
    nonEmptyAfter,
    placeholder,
    separatedDocs,
    multiplePlaceholders,
    bothZones: !!nonEmptyAbove && !!nonEmptyAfter,
  };
}

function inspectClassHeaderDocs(
  lines: TextLine[],
  nameLine: number,
  headerEndLineExclusive: number,
): {
  cluster?: { first: number; last: number };
  placeholder?: number;
  separated: boolean;
  multiplePlaceholders: boolean;
} {
  let cluster: { first: number; last: number } | undefined;
  let placeholder: number | undefined;
  let separated = false;
  let multiplePlaceholders = false;
  let runStart: number | undefined;
  let runEnd: number | undefined;
  const flush = (): void => {
    if (runStart === undefined || runEnd === undefined) return;
    if (cluster) separated = true;
    cluster = { first: runStart, last: runEnd };
    runStart = undefined;
    runEnd = undefined;
  };
  for (let index = nameLine + 1; index < headerEndLineExclusive; index++) {
    const line = lines[index]!;
    if (line.content.startsWith('##')) {
      if (runStart === undefined) runStart = index;
      runEnd = index;
      if (isPlaceholderLine(line)) {
        if (placeholder !== undefined) multiplePlaceholders = true;
        placeholder = index;
      }
    } else if (line.content.trim() === '') {
      flush();
    } else {
      flush();
      separated = separated || cluster !== undefined;
    }
  }
  flush();
  return { cluster, placeholder, separated, multiplePlaceholders };
}

function classHeaderBoundaryLine(
  lines: TextLine[],
  decl: ClassDeclaration,
  nameLine: number,
): number {
  // Первая строка @BASE/@OPTIONS/@USE/метода/следующего класса после имени.
  const nextClass = lines.findIndex(
    (line, index) =>
      index > nameLine &&
      line.start >= decl.range.start &&
      line.content.startsWith('@') &&
      /^@\s*CLASS\b/i.test(line.content),
  );
  const directives = lines.findIndex(
    (line, index) =>
      index > nameLine &&
      /^\s*@(?:BASE|OPTIONS|USE)\b/i.test(line.content),
  );
  const methodLine = lines.findIndex(
    (line, index) =>
      index > nameLine &&
      /^\s*(?:static:)?[A-Za-z_@]/.test(line.content) &&
      /^\s*(?:static:)?@/.test(line.content),
  );
  const candidates = [directives, methodLine, nextClass].filter(
    (candidate): candidate is number => candidate >= 0,
  );
  return candidates.length > 0 ? Math.min(...candidates) : lines.length;
}

function resolvedMethodTarget(
  req: LlmRequestBase,
  lines: TextLine[],
  method: MethodDeclaration,
): DocsTargetResolution {
  const text = req.file.text;
  const signatureLine = lineIndexContaining(lines, method.range.start);
  if (signatureLine < 0) return { ok: false, reason: 'noTarget' };
  const signatureStartOffset = lines[signatureLine]!.start;
  const signatureEndOffset = lines[signatureLine]!.start + lines[signatureLine]!.content.length;
  const zones = analyzeMethodDocZones(text, lines, signatureLine);
  if (
    zones.separatedDocs ||
    zones.multiplePlaceholders ||
    zones.bothZones ||
    (zones.placeholder !== undefined && (zones.nonEmptyAbove || zones.nonEmptyAfter))
  ) {
    return { ok: false, reason: 'unsupportedSymbol' };
  }
  const signatureLineObj = lines[signatureLine]!;
  const lineEnding = lineEndingFor(text, signatureLineObj);
  const docsCluster = zones.nonEmptyAfter ?? zones.nonEmptyAbove;
  let docsLines: TextLine[] | undefined;
  let docsIsPlaceholder = false;
  let anchorInfo: DocAnchor;
  let docsAboveStart: number | undefined;
  if (docsCluster) {
    docsLines = lines.slice(docsCluster.first, docsCluster.last + 1);
    const full = clusterFullRange(
      text,
      lines,
      docsCluster.first,
      docsCluster.last,
      lineEnding,
    );
    anchorInfo = anchor(
      text,
      'replaceExistingDocs',
      full.editRange,
      lineEnding,
      full.prefix,
      full.suffix,
    );
    if (zones.nonEmptyAbove) {
      docsAboveStart = lines[zones.nonEmptyAbove.first]!.start;
    }
  } else if (zones.placeholder !== undefined) {
    docsLines = [lines[zones.placeholder]!];
    docsIsPlaceholder = true;
    const full = clusterFullRange(text, lines, zones.placeholder, zones.placeholder, lineEnding);
    anchorInfo = anchor(
      text,
      'replacePlaceholder',
      full.editRange,
      lineEnding,
      full.prefix,
      full.suffix,
    );
    if (zones.placeholder < signatureLine) {
      docsAboveStart = lines[zones.placeholder]!.start;
    }
  } else {
    const eolAfterSignature = lineHasEol(text, signatureLineObj);
    if (eolAfterSignature) {
      const editStart = signatureLineObj.end;
      anchorInfo = anchor(
        text,
        'insertAfterSignature',
        { start: editStart, end: editStart },
        lineEnding,
        '',
        lineEnding,
      );
    } else {
      anchorInfo = anchor(
        text,
        'insertAfterSignature',
        { start: text.length, end: text.length },
        lineEnding,
        lineEnding,
        '',
      );
    }
  }
  const symbolRange = methodSymbolRange(currentFile(req), method, docsAboveStart);
  const target: DocsTarget = docsIsPlaceholder
    ? {
        kind: 'emptyDocPlaceholder',
        symbolKind: 'method',
        symbolName: method.name,
        className: method.className,
        symbolRange: lspRange(text, symbolRange.start, symbolRange.end),
        anchor: anchorInfo,
      }
    : {
        kind: 'method',
        symbolName: method.name,
        className: method.className,
        symbolRange: lspRange(text, symbolRange.start, symbolRange.end),
        anchor: anchorInfo,
      };
  const triggerOffsets: ParserRange[] = [
    { start: signatureStartOffset, end: Math.min(signatureLineObj.start + signatureLineObj.content.length, signatureEndOffset) },
  ];
  if (docsLines && docsLines.length > 0) {
    triggerOffsets.push({
      start: docsLines[0]!.start,
      end: docsLines[docsLines.length - 1]!.start + docsLines[docsLines.length - 1]!.content.length,
    });
  } else if (zones.placeholder !== undefined) {
    const line = lines[zones.placeholder]!;
    triggerOffsets.push({ start: line.start, end: line.start + line.content.length });
  }
  return {
    ok: true,
    resolved: {
      target,
      method,
      docsLines,
      docsText: docsLines ? textOf(docsLines, 0, docsLines.length - 1) : undefined,
      docsIsPlaceholder,
      docsAboveStart,
      signatureStartOffset,
      signatureEndOffset,
      triggerRanges: triggerOffsets.map((range) =>
        lspRange(text, range.start, range.end),
      ),
      triggerOffsets,
    },
  };
}

function currentFile(req: LlmRequestBase): IndexedFile {
  return {
    path: req.file.fsPath ?? req.file.uri,
    uri: req.file.uri,
    text: req.file.text,
    parse: req.file.parsed,
    external: false,
  };
}

function resolvedClassTarget(
  req: LlmRequestBase,
  lines: TextLine[],
  decl: ClassDeclaration,
): DocsTargetResolution {
  const text = req.file.text;
  const nameLine = lineIndexContaining(lines, decl.nameRange.start);
  const classLine = lineIndexContaining(lines, decl.range.start);
  if (nameLine < 0 || classLine < 0) return { ok: false, reason: 'noTarget' };
  const headerBoundary = classHeaderBoundaryLine(lines, decl, nameLine);
  const headerDocs = inspectClassHeaderDocs(lines, nameLine, headerBoundary);
  if (headerDocs.separated || headerDocs.multiplePlaceholders) {
    return { ok: false, reason: 'unsupportedSymbol' };
  }
  // Доки после @BASE/@OPTIONS/@USE или метода — unsupported.
  const headerEndOffset = classHeaderEndOffset(currentFile(req), decl);
  const headerEndLine =
    lines.findIndex((line) => line.start >= headerEndOffset) < 0
      ? lines.length
      : lines.findIndex((line) => line.start >= headerEndOffset);
  for (let index = headerBoundary; index < headerEndLine; index++) {
    if (lines[index]!.content.startsWith('##') && lines[index]!.content.trim()) {
      return { ok: false, reason: 'unsupportedSymbol' };
    }
  }
  // Доки над @CLASS.
  let aboveStart = classLine;
  let index = classLine - 1;
  while (index >= 0 && lines[index]!.content.startsWith('#')) {
    index--;
  }
  aboveStart = index + 1;
  const aboveLines: TextLine[] = [];
  for (let i = aboveStart; i < classLine; i++) aboveLines.push(lines[i]!);
  let aboveNonEmpty: { first: number; last: number } | undefined;
  let abovePlaceholder: number | undefined;
  let aboveSeparated = false;
  let aboveMultiplePlaceholders = false;
  {
    let current: { first: number; last: number } | undefined;
    for (let i = aboveStart; i < classLine; i++) {
      const line = lines[i]!;
      if (line.content.startsWith('##')) {
        if (!current) {
          if (aboveNonEmpty || abovePlaceholder !== undefined) aboveSeparated = true;
          current = { first: i, last: i };
        } else {
          current.last = i;
        }
        if (isPlaceholderLine(line)) {
          if (abovePlaceholder !== undefined) aboveMultiplePlaceholders = true;
          abovePlaceholder = i;
        }
      } else {
        if (current) {
          const allPlaceholder = lines
            .slice(current.first, current.last + 1)
            .every((line) => isPlaceholderLine(line));
          if (!allPlaceholder) {
            if (aboveNonEmpty) aboveSeparated = true;
            aboveNonEmpty = { ...current };
          }
          current = undefined;
        }
      }
    }
    if (current) {
      const allPlaceholder = lines
        .slice(current.first, current.last + 1)
        .every((line) => isPlaceholderLine(line));
      if (!allPlaceholder) {
        if (aboveNonEmpty) aboveSeparated = true;
        aboveNonEmpty = { ...current };
      }
    }
  }
  if (aboveSeparated || aboveMultiplePlaceholders) {
    return { ok: false, reason: 'unsupportedSymbol' };
  }
  const hasHeaderNonEmpty = !!headerDocs.cluster &&
    !lines
      .slice(headerDocs.cluster.first, headerDocs.cluster.last + 1)
      .every((line) => isPlaceholderLine(line));
  const bothZones = !!aboveNonEmpty && hasHeaderNonEmpty;
  if (bothZones) return { ok: false, reason: 'unsupportedSymbol' };
  // Проверяем разделённые доки в заголовке (cluster и placeholder одновременно).
  if (
    headerDocs.cluster &&
    headerDocs.placeholder !== undefined &&
    !lines
      .slice(headerDocs.cluster.first, headerDocs.cluster.last + 1)
      .every((line) => isPlaceholderLine(line))
  ) {
    return { ok: false, reason: 'unsupportedSymbol' };
  }
  if (
    abovePlaceholder !== undefined &&
    (headerDocs.cluster !== undefined || headerDocs.placeholder !== undefined)
  ) {
    return { ok: false, reason: 'unsupportedSymbol' };
  }
  if (
    aboveNonEmpty &&
    (headerDocs.cluster !== undefined || headerDocs.placeholder !== undefined)
  ) {
    return { ok: false, reason: 'unsupportedSymbol' };
  }

  const nameLineObj = lines[nameLine]!;
  const lineEnding = lineEndingFor(text, nameLineObj);
  let docsCluster: { first: number; last: number } | undefined = aboveNonEmpty;
  if (!docsCluster && headerDocs.cluster && hasHeaderNonEmpty) docsCluster = headerDocs.cluster;
  let docsLines: TextLine[] | undefined;
  let docsIsPlaceholder = false;
  let anchorInfo: DocAnchor;
  const placeholderLine = abovePlaceholder ?? headerDocs.placeholder;
  if (docsCluster) {
    docsLines = lines.slice(docsCluster.first, docsCluster.last + 1);
    const full = clusterFullRange(text, lines, docsCluster.first, docsCluster.last, lineEnding);
    anchorInfo = anchor(
      text,
      'replaceExistingDocs',
      full.editRange,
      lineEnding,
      full.prefix,
      full.suffix,
    );
  } else if (placeholderLine !== undefined) {
    docsLines = [lines[placeholderLine]!];
    docsIsPlaceholder = true;
    const full = clusterFullRange(text, lines, placeholderLine, placeholderLine, lineEnding);
    anchorInfo = anchor(
      text,
      'replacePlaceholder',
      full.editRange,
      lineEnding,
      full.prefix,
      full.suffix,
    );
  } else {
    const afterNameStart = nameLine + 1 < lines.length ? lines[nameLine + 1]!.start : text.length;
    let nextNonEmptyIndex = nameLine + 1;
    while (
      nextNonEmptyIndex < lines.length &&
      lines[nextNonEmptyIndex]!.content.trim() === ''
    ) {
      nextNonEmptyIndex++;
    }
    const nextNonEmptyStart =
      nextNonEmptyIndex < lines.length ? lines[nextNonEmptyIndex]!.start : text.length;
    anchorInfo = anchor(
      text,
      'insertAfterClassName',
      { start: afterNameStart, end: nextNonEmptyStart },
      lineEnding,
      lineEnding,
      lineEnding + lineEnding,
    );
  }
  const docsAboveStart = aboveNonEmpty
    ? lines[aboveNonEmpty.first]!.start
    : abovePlaceholder !== undefined
      ? lines[abovePlaceholder]!.start
      : undefined;
  const symbolRange = classSymbolRange(currentFile(req), decl, docsAboveStart);
  const target: DocsTarget = docsIsPlaceholder
    ? {
        kind: 'emptyDocPlaceholder',
        symbolKind: 'class',
        symbolName: decl.name,
        symbolRange: lspRange(text, symbolRange.start, symbolRange.end),
        anchor: anchorInfo,
      }
    : {
        kind: 'class',
        symbolName: decl.name,
        symbolRange: lspRange(text, symbolRange.start, symbolRange.end),
        anchor: anchorInfo,
      };
  const classStartLine = lines[Math.min(classLine, nameLine)]!;
  const nameStartOffset = classStartLine.start;
  const nameEndOffset = Math.min(
    lines[nameLine]!.start + lines[nameLine]!.content.length,
    Math.max(decl.nameRange.end, lines[nameLine]!.start + lines[nameLine]!.content.length),
  );
  const triggerOffsets: ParserRange[] = [{ start: nameStartOffset, end: Math.max(nameEndOffset, nameStartOffset) }];
  if (docsLines && docsLines.length > 0) {
    triggerOffsets.push({
      start: docsLines[0]!.start,
      end: docsLines[docsLines.length - 1]!.start + docsLines[docsLines.length - 1]!.content.length,
    });
  } else if (placeholderLine !== undefined) {
    const line = lines[placeholderLine]!;
    triggerOffsets.push({ start: line.start, end: line.start + line.content.length });
  }
  return {
    ok: true,
    resolved: {
      target,
      classDecl: decl,
      docsLines,
      docsText: docsLines ? textOf(docsLines, 0, docsLines.length - 1) : undefined,
      docsIsPlaceholder,
      docsAboveStart,
      signatureStartOffset: nameStartOffset,
      signatureEndOffset: nameEndOffset,
      triggerRanges: triggerOffsets.map((range) => lspRange(text, range.start, range.end)),
      triggerOffsets,
    },
  };
}

export function resolveDocsTargetAt(req: LlmRequestBase, offset: number): DocsTargetResolution {
  const lines = splitTextLines(req.file.text);
  const candidates: ResolvedDocsTarget[] = [];
  let unsupported = false;
  for (const method of req.file.parsed.symbols.methods) {
    if (method.implicitMain) continue;
    const result = resolvedMethodTarget(req, lines, method);
    if (result.ok) {
      candidates.push(result.resolved);
    } else if (result.reason === 'unsupportedSymbol') {
      // unsupported относится к позиции только если позиция в зоне символа.
      const startLine = lineIndexContaining(lines, method.range.start);
      const start = startLine >= 0 ? lines[Math.max(0, startLine - 20)]!.start : method.range.start;
      if (offset >= start && offset <= method.range.end) unsupported = true;
    }
  }
  for (const decl of req.file.parsed.symbols.classes) {
    const result = resolvedClassTarget(req, lines, decl);
    if (result.ok) {
      candidates.push(result.resolved);
    } else if (result.reason === 'unsupportedSymbol') {
      const line = lineIndexContaining(lines, decl.nameRange.start);
      const start = line >= 0 ? lines[Math.max(0, line - 5)]!.start : decl.range.start;
      const end = classHeaderEndOffset(currentFile(req), decl);
      if (offset >= start && offset <= end) unsupported = true;
    }
  }
  // Позиция должна попадать в триггерные диапазоны (сигнатура/имя/доки/плейсхолдер).
  const matched = candidates
    .filter((candidate) =>
      candidate.triggerOffsets.some((range) => offset >= range.start && offset <= range.end),
    )
    .sort((a, b) => {
      const aLen = a.triggerOffsets[0]!.end - a.triggerOffsets[0]!.start;
      const bLen = b.triggerOffsets[0]!.end - b.triggerOffsets[0]!.start;
      return aLen - bLen;
    });
  if (matched.length > 0) {
    // Если у позиции неоднозначные кандидаты одного диапазона — unsupported.
    const first = matched[0]!;
    const sameSpan = matched.filter(
      (candidate) =>
        candidate.triggerOffsets[0]!.start === first.triggerOffsets[0]!.start &&
        candidate.triggerOffsets[0]!.end === first.triggerOffsets[0]!.end,
    );
    if (sameSpan.length > 1) return { ok: false, reason: 'unsupportedSymbol' };
    return { ok: true, resolved: first };
  }
  if (unsupported) return { ok: false, reason: 'unsupportedSymbol' };
  const implicit = req.file.parsed.symbols.methods.find((method) => method.implicitMain);
  if (req.file.isTemplate) return { ok: false, reason: 'unsupportedSymbol' };
  if (implicit && req.file.parsed.symbols.methods.every((method) => method.implicitMain)) {
    return { ok: false, reason: 'unsupportedSymbol' };
  }
  return { ok: false, reason: 'noTarget' };
}

function targetsEqual(a: DocsTarget, b: DocsTarget): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function resolveDocsTargetByRequest(
  req: LlmRequestBase,
  target: unknown,
): DocsTargetResolution {
  if (!target || typeof target !== 'object') {
    return { ok: false, reason: 'noTarget' };
  }
  const candidate = target as DocsTarget;
  if (
    candidate.kind !== 'method' &&
    candidate.kind !== 'class' &&
    candidate.kind !== 'emptyDocPlaceholder'
  ) {
    return { ok: false, reason: 'noTarget' };
  }
  const lines = splitTextLines(req.file.text);
  if (candidate.kind === 'class' || (candidate.kind === 'emptyDocPlaceholder' && candidate.symbolKind === 'class')) {
    for (const decl of req.file.parsed.symbols.classes) {
      if (decl.name !== candidate.symbolName) continue;
      const result = resolvedClassTarget(req, lines, decl);
      if (result.ok && targetsEqual(result.resolved.target, candidate)) {
        return result;
      }
    }
    return { ok: false, reason: 'noTarget' };
  }
  for (const method of req.file.parsed.symbols.methods) {
    if (method.implicitMain) continue;
    if (method.name !== candidate.symbolName) continue;
    if (candidate.kind === 'method' && candidate.className !== method.className) continue;
    if (
      candidate.kind === 'emptyDocPlaceholder' &&
      candidate.className !== undefined &&
      candidate.className !== method.className
    ) {
      continue;
    }
    const result = resolvedMethodTarget(req, lines, method);
    if (result.ok && targetsEqual(result.resolved.target, candidate)) {
      return result;
    }
  }
  return { ok: false, reason: 'noTarget' };
}

export function targetPositionForValidation(target: DocsTarget): { line: number; character: number } {
  if ('anchor' in target) return target.anchor.editRange.start;
  return (target as { symbolRange: Range }).symbolRange.start;
}
