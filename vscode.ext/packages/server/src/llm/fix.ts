import { MethodDeclaration, Range as ParserRange } from '@parser3-apus/parser';
import type {
  ContextItem,
  FixContextResult,
  FixDiagnosticRef,
  FixTarget,
  LlmEnvelope,
  T3Reason,
} from '@parser3-apus/llm-contract';
import {
  DOCS_CONTEXT_DEFAULT_CHARS,
  DOCS_CONTEXT_MAX_CHARS,
  MAX_DOCUMENT_CHARS,
  MAX_TARGET_BODY_CHARS,
} from '@parser3-apus/llm-contract';
import { splitTextLines } from '../doc-comments';
import { IndexedFile, ProjectMethodDeclaration } from '../project';
import {
  applyItemBudget,
  collectCalleeItems,
  collectCatalogItems,
  collectClassMethodItems,
  collectNeighborDocsItems,
  collectOptionModels,
  signatureItem,
  targetBodyItem,
} from './context-builders';
import { resolveDocsTargetAt, ResolvedDocsTarget } from './docs-target';
import {
  BaselineDiagnostic,
  BaselineDiagnostics,
  collectBaselineDiagnostics,
  findBaselineDiagnosticAt,
  isAllowlistedFixCode,
  isParserSyntaxCode,
} from './diagnostics-readonly';
import { headerItemForClass } from './docs';
import {
  LlmRequestBase,
  classHeaderEndOffset,
  classSymbolRange,
  contextItem,
  currentIndexedFile,
  currentSourceUri,
  errorEnvelope,
  filePathItem,
  inRequestScope,
  isCancelled,
  lspRange,
  methodSymbolRange,
  okEnvelope,
  rangeOffsets,
  rangesOverlap,
  truncateText,
} from './shared';

export interface FixTargetResolution {
  ok: true;
  target: FixTarget;
  baseline: BaselineDiagnostic;
  editableRange: ParserRange;
  method?: MethodDeclaration;
  classDecl?: import('@parser3-apus/parser').ClassDeclaration;
  docsResolved?: ResolvedDocsTarget;
}

export type FixTargetResult =
  | FixTargetResolution
  | { ok: false; reason: T3Reason };

function lineContentRangeAt(
  text: string,
  offset: number,
): { start: number; end: number } | undefined {
  const lines = splitTextLines(text);
  const line = lines.find(
    (candidate) => offset >= candidate.start && offset <= candidate.end,
  );
  if (!line) return undefined;
  return { start: line.start, end: line.start + line.content.length };
}

function syntaxAllowedRange(
  text: string,
  diagnosticRange: ParserRange,
): ParserRange | undefined {
  const lines = splitTextLines(text);
  const startLine = lines.findIndex(
    (line) => diagnosticRange.start >= line.start && diagnosticRange.start < line.end,
  );
  if (startLine < 0) return undefined;
  let endLine = lines.findIndex(
    (line) =>
      diagnosticRange.end >= line.start && diagnosticRange.end <= line.end,
  );
  if (endLine < startLine) endLine = startLine;
  if (
    endLine - startLine > 5 ||
    lineContentRangeSpan(lines, startLine, endLine) > 4000
  ) {
    endLine = startLine;
  }
  const first = lines[startLine]!;
  const last = lines[endLine]!;
  return {
    start: first.start,
    end: last.start + last.content.length,
  };
}

function lineContentRangeSpan(
  lines: ReturnType<typeof splitTextLines>,
  startLine: number,
  endLine: number,
): number {
  return (
    lines[endLine]!.start +
    lines[endLine]!.content.length -
    lines[startLine]!.start
  );
}

function findEnclosingMethod(
  file: IndexedFile,
  range: ParserRange,
): MethodDeclaration | undefined {
  return file.parse.symbols.methods.find(
    (method) =>
      !method.implicitMain &&
      method.range.start <= range.start &&
      method.range.end >= range.end,
  );
}

export function computeFixTarget(
  req: LlmRequestBase,
  ref: FixDiagnosticRef,
  diagnostics: BaselineDiagnostics,
  diagnosticOffsets: ParserRange,
): FixTargetResult {
  if (ref.source !== 'parser3-apus') return { ok: false, reason: 'notEligible' };
  if (!isAllowlistedFixCode(ref.code)) return { ok: false, reason: 'notEligible' };
  const baseline = findBaselineDiagnosticAt(diagnostics, ref.code, diagnosticOffsets);
  if (!baseline) return { ok: false, reason: 'targetNotFound' };
  const file = currentIndexedFile(req);
  const text = req.file.text;
  const targetDiagnosticRange = lspRange(text, baseline.range.start, baseline.range.end);
  if (ref.code === 'method-doc-args') {
    const resolution = resolveDocsTargetAt(req, baseline.range.start);
    if (!resolution.ok) {
      return { ok: false, reason: resolution.reason === 'unsupportedSymbol' ? 'unsupportedSymbol' : 'noTarget' };
    }
    const resolved = resolution.resolved;
    if (!resolved.method || !resolved.docsLines || resolved.docsLines.length === 0) {
      return { ok: false, reason: 'noTarget' };
    }
    const anchorRange = rangeOffsets(text, resolved.target.anchor.editRange);
    if (!anchorRange) return { ok: false, reason: 'noTarget' };
    return {
      ok: true,
      target: {
        kind: 'docsBlock',
        symbolRange: resolved.target.symbolRange,
        allowedEditRange: resolved.target.anchor.editRange,
        targetDiagnosticRange,
        editableMode: 'docsOnly',
        docAnchor: resolved.target.anchor,
      },
      baseline,
      editableRange: anchorRange,
      method: resolved.method,
      docsResolved: resolved,
    };
  }
  if (ref.code === 'invalid-partial-option') {
    const lines = splitTextLines(text);
    const classInfos = file.parse.symbols.classes
      .map((decl) => {
        const classLine = lines.find(
          (line) => decl.range.start >= line.start && decl.range.start < line.end,
        );
        const start = classLine?.start ?? decl.range.start;
        const headerEnd = classHeaderEndOffset(file, decl);
        return { decl, start, headerEnd, classLine };
      })
      .sort((a, b) => a.start - b.start);
    const found = classInfos
      .filter(({ start }) => baseline.range.start >= start)
      .filter(({ decl, start }, index) => {
        const next = classInfos[index + 1];
        return !next || baseline.range.start < next.start;
      })
      .pop();
    if (!found) return { ok: false, reason: 'targetNotFound' };
    const diagnosticLine = lines.find(
      (line) => baseline.range.start >= line.start && baseline.range.start <= line.end,
    );
    const insideHeader = baseline.range.start < found.headerEnd;
    let allowedRange: ParserRange;
    if (insideHeader) {
      let allowedEnd = found.headerEnd;
      while (
        allowedEnd > found.start &&
        (text[allowedEnd - 1] === '\n' || text[allowedEnd - 1] === '\r')
      ) {
        allowedEnd--;
      }
      allowedRange = { start: found.start, end: Math.max(found.start, allowedEnd) };
    } else if (diagnosticLine) {
      allowedRange = {
        start: diagnosticLine.start,
        end: diagnosticLine.start + diagnosticLine.content.length,
      };
    } else {
      return { ok: false, reason: 'noTarget' };
    }
    if (allowedRange.end <= allowedRange.start) {
      return { ok: false, reason: 'noTarget' };
    }
    const symbolRange = classSymbolRange(file, found.decl);
    const classTarget = found.classLine
      ? resolveDocsTargetAt(req, found.classLine.start)
      : { ok: false as const, reason: 'noTarget' as const };
    return {
      ok: true,
      target: {
        kind: 'class',
        symbolRange: lspRange(text, symbolRange.start, symbolRange.end),
        allowedEditRange: lspRange(text, allowedRange.start, allowedRange.end),
        targetDiagnosticRange,
        editableMode: 'classHeader',
      },
      baseline,
      editableRange: allowedRange,
      classDecl: found.decl,
      ...(classTarget.ok && classTarget.resolved.docsLines
        ? { docsResolved: classTarget.resolved }
        : {}),
    };
  }
  if (ref.code === 'call-vs-construct') {
    const method = findEnclosingMethod(file, baseline.range);
    if (!method) return { ok: false, reason: 'notEligible' };
    const lineRange = lineContentRangeAt(text, baseline.range.start);
    if (!lineRange) return { ok: false, reason: 'notEligible' };
    const start = Math.max(method.range.start, lineRange.start);
    const end = Math.min(method.range.end, lineRange.end);
    if (end <= start) return { ok: false, reason: 'notEligible' };
    const allowedRange = { start, end };
    const symbolRange = methodSymbolRange(file, method);
    const docsResolution = resolveDocsTargetAt(req, method.range.start);
    return {
      ok: true,
      target: {
        kind: 'method',
        symbolRange: lspRange(text, symbolRange.start, symbolRange.end),
        allowedEditRange: lspRange(text, allowedRange.start, allowedRange.end),
        targetDiagnosticRange,
        editableMode: 'minimalRange',
      },
      baseline,
      editableRange: allowedRange,
      method,
      ...(docsResolution.ok ? { docsResolved: docsResolution.resolved } : {}),
    };
  }
  // Синтаксические коды парсера.
  const allowedRange = isParserSyntaxCode(ref.code)
    ? syntaxAllowedRange(text, baseline.range)
    : undefined;
  if (!allowedRange) return { ok: false, reason: 'noTarget' };
  const enclosing = findEnclosingMethod(file, baseline.range) ??
    file.parse.symbols.methods.find(
      (method) =>
        !method.implicitMain &&
        method.range.start <= baseline.range.start &&
        method.range.end >= baseline.range.start,
    );
  const classDecl = file.parse.symbols.classes.find((decl) => {
    const lines = splitTextLines(text);
    const start = lines.find((line) => decl.range.start >= line.start && decl.range.start < line.end)?.start ?? decl.range.start;
    const end = classHeaderEndOffset(file, decl);
    return baseline.range.start >= start && baseline.range.start <= end;
  });
  const symbolRange = enclosing
    ? methodSymbolRange(file, enclosing)
    : classDecl
      ? classSymbolRange(file, classDecl)
      : undefined;
  return {
    ok: true,
    target: {
      kind: 'syntaxRange',
      ...(symbolRange
        ? { symbolRange: lspRange(text, symbolRange.start, symbolRange.end) }
        : {}),
      allowedEditRange: lspRange(text, allowedRange.start, allowedRange.end),
      targetDiagnosticRange,
      editableMode: 'minimalRange',
    },
    baseline,
    editableRange: allowedRange,
    ...(enclosing ? { method: enclosing } : {}),
    ...(classDecl ? { classDecl } : {}),
  };
}

function docsItemFromResolved(
  req: LlmRequestBase,
  resolved: ResolvedDocsTarget | undefined,
): ContextItem | undefined {
  if (!resolved?.docsLines || resolved.docsLines.length === 0 || resolved.docsIsPlaceholder) {
    return undefined;
  }
  const lines = resolved.docsLines;
  const start = lines[0]!.start;
  const last = lines[lines.length - 1]!;
  const end = last.start + last.content.length;
  const current = currentSourceUri(req);
  return contextItem({
    id: 'target_docs',
    label: 'target_docs',
    source: current.source,
    uri: current.uri,
    range: lspRange(req.file.text, start, end),
    text: resolved.docsText ?? '',
    category: 'current_code',
  });
}

function handleFixContextInner(
  req: LlmRequestBase,
  ref: FixDiagnosticRef,
  maxCharsInput: number | undefined,
): LlmEnvelope<FixContextResult> {
  const text = req.file.text;
  if (text.length > MAX_DOCUMENT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  if (req.local && req.file.source === 'workspace') {
    return errorEnvelope('indexNotReady', req.file.uri, req.file.version);
  }
  const maxChars =
    maxCharsInput === undefined ? DOCS_CONTEXT_DEFAULT_CHARS : maxCharsInput;
  if (
    maxCharsInput !== undefined &&
    (!Number.isInteger(maxCharsInput) ||
      maxCharsInput < 1 ||
      maxCharsInput > DOCS_CONTEXT_MAX_CHARS)
  ) {
    return errorEnvelope('invalidParams', req.file.uri, req.file.version);
  }
  if (!ref || typeof ref !== 'object' || typeof ref.code !== 'string') {
    return errorEnvelope('invalidParams', req.file.uri, req.file.version);
  }
  if (ref.source !== 'parser3-apus') {
    return errorEnvelope('notEligible', req.file.uri, req.file.version);
  }
  if (!isAllowlistedFixCode(ref.code)) {
    return errorEnvelope('notEligible', req.file.uri, req.file.version);
  }
  const diagnosticOffsets = rangeOffsets(text, ref.range);
  if (!diagnosticOffsets) {
    return errorEnvelope('invalidRange', req.file.uri, req.file.version);
  }
  if (isCancelled(req)) return errorEnvelope('cancelled', req.file.uri, req.file.version);
  const file = currentIndexedFile(req);
  const diagnostics = collectBaselineDiagnostics(req, file, req.project, text, req.file.parsed);
  if (isCancelled(req)) return errorEnvelope('cancelled', req.file.uri, req.file.version);
  const resolution = computeFixTarget(req, ref, diagnostics, diagnosticOffsets);
  if (!resolution.ok) {
    return errorEnvelope(resolution.reason, req.file.uri, req.file.version);
  }
  const { target, baseline, editableRange } = resolution;
  const mandatory = new Set<string>();
  const items: ContextItem[] = [];
  const current = currentSourceUri(req);
  const diagnosticItem = contextItem({
    id: 'diagnostic',
    label: 'diagnostic',
    source: current.source,
    uri: current.uri,
    range: target.targetDiagnosticRange,
    text: `${baseline.code}: ${baseline.message}`,
    category: 'diagnostics',
  });
  mandatory.add(diagnosticItem.id);
  items.push(diagnosticItem);
  const method = resolution.method;
  const classDecl = resolution.classDecl;
  let targetBody: ContextItem | undefined;
  if (method) {
    const signature = signatureItem(req, file, method);
    if (target.kind === 'method' || target.kind === 'docsBlock') {
      mandatory.add(signature.id);
    }
    items.push(signature);
    const docs = docsItemFromResolved(req, resolution.docsResolved);
    if (docs) {
      mandatory.add(docs.id);
      items.push(docs);
    }
    const headerDecl = classDecl ?? file.parse.symbols.classes.find((decl) => decl.name === method.className);
    if (headerDecl) {
      const header = headerItemForClass(req, headerDecl, 'class_header');
      if (header) {
        if (target.kind === 'class') mandatory.add(header.id);
        items.push(header);
      }
    }
    const declaration: ProjectMethodDeclaration = { file, method };
    const optionModels = collectOptionModels(req, [declaration], { required: true });
    if (!optionModels.ok) {
      return errorEnvelope('optionModelUnavailable', req.file.uri, req.file.version);
    }
    for (const item of optionModels.items) {
      mandatory.add(item.id);
      items.push(item);
    }
    if (target.kind === 'syntaxRange') {
      const snippet = truncateText(
        text.slice(editableRange.start, editableRange.end),
        MAX_TARGET_BODY_CHARS,
      );
      targetBody = contextItem({
        id: 'target_body',
        label: 'target_body',
        source: current.source,
        uri: current.uri,
        range: lspRange(file.text, editableRange.start, editableRange.start + snippet.text.length),
        text: snippet.text,
        category: 'current_code',
        ...(snippet.truncated ? { truncated: true } : {}),
      });
    } else {
      targetBody = targetBodyItem(req, file, method);
    }
    items.push(targetBody);
    items.push(...collectCalleeItems(req, file, method, { inline: false }));
    items.push(...collectCatalogItems(req, file, method, { inline: false }));
    if (req.project) {
      items.push(
        ...collectNeighborDocsItems(req, file, {
          className: method.className,
          name: method.name,
          start: method.range.start,
        }),
      );
    }
  } else if (classDecl) {
    const header = headerItemForClass(req, classDecl, 'class_header');
    if (header) {
      mandatory.add(header.id);
      items.push(header);
    }
    const docs = docsItemFromResolved(req, resolution.docsResolved);
    if (docs) {
      mandatory.add(docs.id);
      items.push(docs);
    }
    const declarations = req.project
      ? req.project
          .getDirectMethodNames(classDecl.name)
          .sort()
          .flatMap((name) => req.project!.getDirectMethodDeclarations(classDecl.name, name))
      : file.parse.symbols.methods
          .filter((candidate) => !candidate.implicitMain && candidate.className === classDecl.name)
          .map((candidate) => ({ file, method: candidate }));
    const optionModels = collectOptionModels(req, declarations, { required: true });
    if (!optionModels.ok) {
      return errorEnvelope('optionModelUnavailable', req.file.uri, req.file.version);
    }
    for (const item of optionModels.items) {
      mandatory.add(item.id);
      items.push(item);
    }
    items.push(...collectClassMethodItems(req, file, classDecl.name, { inline: false, maxItems: 32 }));
  } else {
    const snippet = truncateText(
      text.slice(editableRange.start, editableRange.end),
      MAX_TARGET_BODY_CHARS,
    );
    targetBody = contextItem({
      id: 'target_body',
      label: 'target_body',
      source: current.source,
      uri: current.uri,
      range: lspRange(file.text, editableRange.start, editableRange.start + snippet.text.length),
      text: snippet.text,
      category: 'current_code',
      ...(snippet.truncated ? { truncated: true } : {}),
    });
    items.push(targetBody);
  }
  items.push(filePathItem(req));
  if (isCancelled(req)) return errorEnvelope('cancelled', req.file.uri, req.file.version);
  const budget = applyItemBudget(items, mandatory, maxChars);
  if (!budget.ok) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  return okEnvelope(req.file.uri, req.file.version, {
    target,
    items: budget.items,
    totalChars: budget.totalChars,
  });
}


export function handleFixContext(
  req: LlmRequestBase,
  ref: FixDiagnosticRef,
  maxCharsInput: number | undefined,
): LlmEnvelope<FixContextResult> {
  return inRequestScope(req, () => handleFixContextInner(req, ref, maxCharsInput));
}
