import {
  ClassDeclaration,
  MethodDeclaration,
  ParseResult,
  Range as ParserRange,
  parse,
} from '@parser3-apus/parser';
import type {
  DocAnchor,
  DocsTarget,
  FixDiagnosticRef,
  LlmEnvelope,
  Range,
  TextEdit,
  ValidateCandidateEditResult,
  ValidateDocsEditResult,
  ValidateDocsResult,
  ValidationIssue,
  ValidationIssueCode,
} from '@parser3-apus/llm-contract';
import {
  DOCS_CLASS_MAX_CHARS,
  DOCS_CLASS_MAX_LINES,
  DOCS_MAX_CHARS,
  DOCS_MAX_ERRORS,
  DOCS_MAX_LINES,
  DOCS_METHOD_MAX_CHARS,
  DOCS_METHOD_MAX_LINES,
  DOCS_SUMMARY_MAX_CHARS,
  MAX_DOCUMENT_CHARS,
  MAX_FIX_OUTPUT_CHARS,
} from '@parser3-apus/llm-contract';
import { splitTextLines } from '../doc-comments';
import { isNolintDirectiveLine } from '../nolint-line';
import { IndexedFile, ProjectMethodDeclaration } from '../project';
import { isOptionParameter, resolveOptionUsage } from '../options';
import {
  collectBracketIdentifiers,
  isReferenceProse,
  parseDocReference,
} from '../doc-arg-core';
import {
  BaselineDiagnostic,
  collectBaselineDiagnostics,
  isAllowlistedFixCode,
  isParserSyntaxCode,
} from './diagnostics-readonly';
import {
  ResolvedDocsTarget,
  resolveDocsTargetByRequest,
} from './docs-target';
import { computeFixTarget } from './fix';
import {
  LlmRequestBase,
  currentRequestFile,
  errorEnvelope,
  inRequestScope,
  isCancelled,
  methodBodySlice,
  methodSignatureText,
  okEnvelope,
  rangeEndpointsLoose,
  rangeOffsets,
  rangesOverlap,
  safeIdentifier,
} from './shared';

interface IssueEntry {
  issue: ValidationIssue;
  priority: number;
  order: number;
}

function issue(
  code: ValidationIssueCode,
  message: string,
  options: { relativeLine?: number; identifier?: string } = {},
): ValidationIssue {
  const identifier = safeIdentifier(options.identifier);
  return {
    code,
    message,
    ...(options.relativeLine !== undefined ? { relativeLine: options.relativeLine } : {}),
    ...(identifier ? { identifier } : {}),
  };
}

function pushIssue(
  entries: IssueEntry[],
  code: ValidationIssueCode,
  message: string,
  priority: number,
  order: number,
  options: { relativeLine?: number; identifier?: string } = {},
): void {
  entries.push({ issue: issue(code, message, options), priority, order });
}

function rangesEqual(a: Range, b: Range): boolean {
  return (
    a.start.line === b.start.line &&
    a.start.character === b.start.character &&
    a.end.line === b.end.line &&
    a.end.character === b.end.character
  );
}

function isRangeShape(value: unknown): value is Range {
  if (!value || typeof value !== 'object') return false;
  const range = value as { start?: { line?: unknown; character?: unknown }; end?: { line?: unknown; character?: unknown } };
  const hasPosition = (position: { line?: unknown; character?: unknown } | undefined): boolean =>
    !!position &&
    typeof position.line === 'number' &&
    typeof position.character === 'number';
  return hasPosition(range.start) && hasPosition(range.end);
}

function finalizeIssues(entries: IssueEntry[]): {
  errors: ValidationIssue[];
  errorsTruncated: boolean;
} {
  const sorted = entries
    .slice()
    .sort((a, b) => a.priority - b.priority || a.order - b.order);
  const truncated = sorted.length > DOCS_MAX_ERRORS;
  return {
    errors: sorted.slice(0, DOCS_MAX_ERRORS).map((entry) => entry.issue),
    errorsTruncated: truncated,
  };
}

interface DocsValidationOutcome {
  ok: boolean;
  reason?: 'optionModelUnavailable';
  valid: boolean;
  errors: ValidationIssue[];
  errorsTruncated: boolean;
  entries: IssueEntry[];
  parsedLines: string[];
}

const FORBIDDEN_URL_RE = /https?:\/\//i;
const FORBIDDEN_PROTOCOL_RE = /(?:command|data|javascript):/i;
const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F]/;
const ALLOWED_ANGLE_RE = /^(?:<hash>|<exception>|<[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+>)$/;

function forbiddenConstruct(body: string): boolean {
  if (/```|~~~/ .test(body)) return true;
  if (body.includes('](') || body.includes('![')) return true;
  if (FORBIDDEN_URL_RE.test(body)) return true;
  if (FORBIDDEN_PROTOCOL_RE.test(body)) return true;
  if (INVISIBLE_RE.test(body)) return true;
  for (const match of body.matchAll(/<[^>\n]*>/g)) {
    if (!ALLOWED_ANGLE_RE.test(match[0])) return true;
  }
  if (/<\/?[A-Za-z!]/.test(body.replace(/<\/?[A-Za-z][^>\n]*>/g, ''))) return true;
  return false;
}

interface DocsGrammarTarget {
  kind: 'method' | 'class';
  method?: MethodDeclaration;
  className?: string;
}

function validateDocsLinesCore(
  req: LlmRequestBase,
  file: IndexedFile,
  target: DocsGrammarTarget,
  candidate: string,
  orderStart = 0,
): DocsValidationOutcome {
  const entries: IssueEntry[] = [];
  let order = orderStart;
  const add = (
    code: ValidationIssueCode,
    message: string,
    priority: number,
    relativeLine?: number,
    identifier?: string,
  ): void => {
    pushIssue(entries, code, message, priority, order++, {
      ...(relativeLine !== undefined ? { relativeLine } : {}),
      ...(identifier !== undefined ? { identifier } : {}),
    });
  };
  const finish = (): DocsValidationOutcome => {
    const finalized = finalizeIssues(entries);
    return {
      ok: true,
      valid: finalized.errors.length === 0,
      errors: finalized.errors,
      errorsTruncated: finalized.errorsTruncated,
      entries,
      parsedLines: normalizedLines,
    };
  };
  let normalizedLines: string[] = [];
  if (typeof candidate !== 'string') {
    add('doc.empty', 'Документация не может быть пустой', 0);
    return finish();
  }
  const hasCrLf = candidate.includes('\r\n');
  const withoutCrLf = candidate.replace(/\r\n/g, '');
  if (hasCrLf && withoutCrLf.includes('\n')) {
    add('doc.control_char', 'Смешанные переводы строк в ##-документации', 0);
  }
  const normalized = candidate.replace(/\r\n/g, '\n');
  const hasLoneCr = /\r/.test(normalized);
  normalizedLines = normalized.split('\n');
  const lineLimit =
    target.kind === 'class' ? DOCS_CLASS_MAX_LINES : DOCS_METHOD_MAX_LINES;
  const charLimit =
    target.kind === 'class' ? DOCS_CLASS_MAX_CHARS : DOCS_METHOD_MAX_CHARS;
  if (candidate.length > DOCS_MAX_CHARS) {
    add('doc.char_limit', 'Документация превышает общий лимит символов', 0);
  }
  if (normalizedLines.length > DOCS_MAX_LINES) {
    add('doc.line_limit', 'Документация превышает общий лимит строк', 0);
  }
  if (candidate.length > DOCS_MAX_CHARS || normalizedLines.length > DOCS_MAX_LINES) {
    return {
      ok: true,
      valid: false,
      errors: finalizeIssues(entries).errors,
      errorsTruncated: false,
      entries,
      parsedLines: normalizedLines,
    };
  }
  if (candidate.length === 0) {
    add('doc.empty', 'Документация не может быть пустой', 0);
    return finish();
  }
  if (normalizedLines.length > lineLimit) {
    add('doc.line_limit', 'Документация превышает лимит строк', 0);
  }
  if (candidate.length > charLimit) {
    add('doc.char_limit', 'Документация превышает лимит символов', 0);
  }
  // Предварительный сбор параметров/алиасов для проверки ссылок.
  const method = target.kind === 'method' ? target.method : undefined;
  const parameterNames = new Set(method?.parameters.map((parameter) => parameter.name) ?? []);
  const variadic = method?.parameters.some((parameter) => parameter.kind === 'variadic') ?? false;
  const nestedNames = new Set<string>();
  for (const line of normalizedLines) {
    for (const name of collectBracketIdentifiers(line)) nestedNames.add(name);
  }
  const allowedNames = new Set(parameterNames);
  for (const name of nestedNames) allowedNames.add(name);
  if (variadic) {
    allowedNames.add('aOptions');
    allowedNames.add('aSQLOptions');
  }
  // Проверяем наличие option-строк для fail-closed optionModelUnavailable.
  const hasOptionReference = normalizedLines.some((line) => {
    const ref = parseDocReference(line);
    return ref?.kind === 'option';
  });
  if (hasOptionReference && !req.project) {
    return {
      ok: false,
      reason: 'optionModelUnavailable',
      valid: false,
      errors: [],
      errorsTruncated: false,
      entries: [],
      parsedLines: normalizedLines,
    };
  }
  const declaration: ProjectMethodDeclaration | undefined = method
    ? { file, method }
    : undefined;
  const optionSets = new Map<number, ReturnType<typeof resolveOptionUsage> | undefined>();
  const getOptionSet = (paramIndex: number) => {
    if (!optionSets.has(paramIndex)) {
      let resolved: ReturnType<typeof resolveOptionUsage> | undefined;
      if (
        req.project &&
        declaration &&
        isOptionParameter(req.project, declaration, paramIndex)
      ) {
        resolved = resolveOptionUsage(req.project, declaration, paramIndex);
      }
      optionSets.set(paramIndex, resolved);
    }
    return optionSets.get(paramIndex);
  };
  const seenParams = new Map<string, number>();
  const seenOptions = new Map<string, number>();
  for (let index = 0; index < normalizedLines.length; index++) {
    const line = normalizedLines[index]!;
    if (CONTROL_RE.test(line) || (index === 0 && hasLoneCr && /\r/.test(line))) {
      add('doc.control_char', 'Управляющий символ в ##-документации', 0, index);
      continue;
    }
    if (hasLoneCr && line.includes('\r')) {
      add('doc.control_char', 'Управляющий символ в ##-документации', 0, index);
      continue;
    }
    if (!/^## \S(?:.*\S)?$/.test(line)) {
      if (index === 0 && /^## +$/.test(line)) {
        add('doc.empty_summary', 'Первая строка должна быть непустым описанием', 0, index);
      } else {
        add('doc.not_doc_line', 'Строка не соответствует формату ##-документации', 0, index);
      }
      continue;
    }
    const body = line.slice(3);
    if (forbiddenConstruct(body)) {
      add('doc.forbidden_construct', 'Запрещённая конструкция в ##-документации', 0, index);
    }
    if (index === 0) {
      if (body.trim().length === 0) {
        add('doc.empty_summary', 'Первая строка должна быть непустым описанием', 0, index);
      } else if (body.length > DOCS_SUMMARY_MAX_CHARS) {
        add('doc.char_limit', 'Строка описания длиннее допустимого', 0, index);
      }
    }
    const reference = parseDocReference(line);
    if (target.kind === 'class') {
      if (reference && (!reference.uppercaseStart || reference.kind === 'option')) {
        add('doc.class_line', 'Для класса допустимы только строки назначения', 0, index);
      }
      continue;
    }
    if (!reference) continue;
    if (isReferenceProse(reference, allowedNames)) {
      // Проза с заглавной буквы не является ссылкой.
      continue;
    }
    if (!allowedNames.has(reference.paramName)) {
      add(
        'doc.unknown_param',
        `Документация аргумента «${reference.paramName}» ссылается на несуществующий параметр`,
        1,
        index,
        reference.paramName,
      );
    }
    if (reference.kind === 'param') {
      if (seenParams.has(reference.paramName)) {
        add(
          'doc.duplicate_param',
          `Параметр «${reference.paramName}» описан повторно`,
          1,
          index,
          reference.paramName,
        );
      } else {
        seenParams.set(reference.paramName, index);
      }
      continue;
    }
    const optionKey = reference.optionKey!;
    const optionIdentifier = `${reference.paramName}.${optionKey}`;
    if (seenOptions.has(optionIdentifier)) {
      add(
        'doc.duplicate_option',
        `Опция «${optionIdentifier}» описана повторно`,
        1,
        index,
        optionIdentifier,
      );
    } else {
      seenOptions.set(optionIdentifier, index);
    }
    if (method) {
      const paramIndex = method.parameters.findIndex(
        (parameter) => parameter.name === reference.paramName,
      );
      if (paramIndex < 0) {
        // Вариадический синтетический aOptions/aSQLOptions или неизвестный параметр.
        continue;
      }
      const optionSet = getOptionSet(paramIndex);
      if (!optionSet || optionSet.open) continue;
      if (!optionSet.keys.has(optionKey)) {
        add(
          'doc.unknown_option',
          `Документация ссылается на несуществующую опцию «${optionIdentifier}»`,
          1,
          index,
          optionIdentifier,
        );
      }
    }
  }
  return finish();
}

function resolvedToGrammarTarget(resolved: ResolvedDocsTarget): DocsGrammarTarget | undefined {
  if (resolved.method) {
    return { kind: 'method', method: resolved.method, className: resolved.method.className };
  }
  if (resolved.classDecl) {
    return { kind: 'class', className: resolved.classDecl.name };
  }
  if (resolved.target.kind === 'emptyDocPlaceholder') {
    return { kind: 'class', className: resolved.target.className ?? '' };
  }
  return undefined;
}

function handleValidateDocsInner(
  req: LlmRequestBase,
  target: unknown,
  candidate: unknown,
): LlmEnvelope<ValidateDocsResult> {
  if (req.file.text.length > MAX_DOCUMENT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  if (req.local && req.file.source === 'workspace') {
    return errorEnvelope('indexNotReady', req.file.uri, req.file.version);
  }
  if (typeof candidate !== 'string') {
    return errorEnvelope('invalidParams', req.file.uri, req.file.version);
  }
  if (isCancelled(req)) return errorEnvelope('cancelled', req.file.uri, req.file.version);
  const resolution = resolveDocsTargetByRequest(req, target);
  if (!resolution.ok) {
    return errorEnvelope('noTarget', req.file.uri, req.file.version);
  }
  const grammarTarget = resolvedToGrammarTarget(resolution.resolved);
  if (!grammarTarget) {
    return errorEnvelope('noTarget', req.file.uri, req.file.version);
  }
  const file = currentRequestFile(req);
  const outcome = validateDocsLinesCore(req, file, grammarTarget, candidate);
  if (!outcome.ok) {
    return errorEnvelope(outcome.reason ?? 'optionModelUnavailable', req.file.uri, req.file.version);
  }
  return okEnvelope(req.file.uri, req.file.version, {
    valid: outcome.valid,
    errors: outcome.errors,
    errorsTruncated: outcome.errorsTruncated,
  });
}

function parseCandidateText(req: LlmRequestBase, text: string): ParseResult {
  const file = req.file.isTemplate
    ? req.file.fsPath ?? (req.file.uri.endsWith('.pt') ? req.file.uri : 'candidate.pt')
    : req.file.fsPath ?? req.file.uri;
  return parse(text, { file });
}

function applyCandidateParsed(
  req: LlmRequestBase,
  newText: string,
  parsedHint?: ParseResult,
): { project?: import('../project').ProjectIndex; file: IndexedFile; parsed: ParseResult } {
  if (req.file.source === 'workspace' && req.project) {
    const fork = req.project.forkWithOverlay(
      req.file.uri,
      newText,
      parsedHint ?? parseCandidateText(req, newText),
    );
    const file = req.file.fsPath ? fork.getFile(req.file.fsPath) : undefined;
    if (file) return { project: fork, file, parsed: file.parse };
  }
  const parsed = parsedHint ?? parseCandidateText(req, newText);
  return {
    file: {
      path: req.file.fsPath ?? req.file.uri,
      uri: req.file.uri,
      text: newText,
      parse: parsed,
      external: false,
    },
    parsed,
  };
}

function directiveSequence(text: string): { lines: string[]; ranges: ParserRange[] } {
  const lines = splitTextLines(text);
  const result: string[] = [];
  const ranges: ParserRange[] = [];
  for (const line of lines) {
    const content = line.content;
    const directive = isNolintDirectiveLine(content) || /^#@/.test(content);
    if (!directive) continue;
    result.push(content);
    ranges.push({ start: line.start, end: line.start + line.content.length });
  }
  return { lines: result, ranges };
}

function editTouchesDirective(
  editStart: number,
  editEnd: number,
  ranges: ParserRange[],
): boolean {
  for (const range of ranges) {
    if (editStart === editEnd) {
      if (editStart > range.start && editStart <= range.end) return true;
    } else if (rangesOverlap({ start: editStart, end: editEnd }, range)) {
      return true;
    }
  }
  return false;
}

function docsLineRanges(text: string): ParserRange[] {
  const ranges: ParserRange[] = [];
  for (const line of splitTextLines(text)) {
    if (line.content.startsWith('##')) {
      ranges.push({ start: line.start, end: line.start + line.content.length });
    }
  }
  return ranges;
}

function editTouchesDocs(
  editStart: number,
  editEnd: number,
  ranges: ParserRange[],
): boolean {
  for (const range of ranges) {
    if (editStart === editEnd) {
      if (editStart >= range.start && editStart <= range.end) return true;
    } else if (rangesOverlap({ start: editStart, end: editEnd }, range)) {
      return true;
    }
  }
  return false;
}

function mapRangeThroughEdit(
  range: ParserRange,
  editStart: number,
  editEnd: number,
  newLength: number,
): ParserRange {
  const delta = newLength - (editEnd - editStart);
  if (range.end <= editStart) return range;
  if (range.start >= editEnd && !(editStart === editEnd && range.start === editStart)) {
    return { start: range.start + delta, end: range.end + delta };
  }
  if (editStart === editEnd) {
    if (range.start < editStart && range.end > editStart) {
      return { start: editStart, end: editStart + newLength };
    }
    if (range.start >= editStart) {
      return { start: range.start + delta, end: range.end + delta };
    }
    return range;
  }
  if (range.start >= editEnd) {
    return { start: range.start + delta, end: range.end + delta };
  }
  return { start: editStart, end: editStart + newLength };
}

interface PairResult {
  introduced: BaselineDiagnostic[];
  candidatePaired: Array<boolean>;
  baselinePaired: boolean[];
}

function pairDiagnostics(
  baseline: BaselineDiagnostic[],
  candidate: BaselineDiagnostic[],
  editStart: number,
  editEnd: number,
  newLength: number,
): PairResult {
  const used = new Array(baseline.length).fill(false);
  const candidatePaired = new Array(candidate.length).fill(false);
  const mapped = baseline.map((item) =>
    mapRangeThroughEdit(item.range, editStart, editEnd, newLength),
  );
  const introduced: BaselineDiagnostic[] = [];
  for (let ci = 0; ci < candidate.length; ci++) {
    const cand = candidate[ci]!;
    let matched = -1;
    for (let bi = 0; bi < baseline.length; bi++) {
      if (used[bi]) continue;
      if (baseline[bi]!.code !== cand.code) continue;
      if (rangesOverlap(mapped[bi]!, cand.range)) {
        matched = bi;
        break;
      }
    }
    if (matched >= 0) {
      used[matched] = true;
      candidatePaired[ci] = true;
    } else {
      introduced.push(cand);
    }
  }
  return { introduced, candidatePaired, baselinePaired: used };
}

function declarationSummary(text: string): {
  classes: string[];
  methods: string[];
  fields: number;
} {
  const lines = splitTextLines(text);
  const classes: string[] = [];
  const methods: string[] = [];
  let fields = 0;
  for (let index = 0; index < lines.length; index++) {
    const content = lines[index]!.content;
    if (/^\s*@CLASS\b/.test(content)) {
      let next = index + 1;
      while (next < lines.length && lines[next]!.content.trim() === '') next++;
      if (next < lines.length) classes.push(lines[next]!.content.trim());
    }
    const methodMatch = /^\s*(?:static:)?@([^\s\[]+)/.exec(content);
    if (
      methodMatch &&
      !/^@(?:CLASS|BASE|OPTIONS|USE|autouse)\b/i.test(content.trim())
    ) {
      methods.push(methodMatch[1]!);
    }
    fields += (content.match(/\baddFields?\s*\[/g) ?? []).length;
  }
  return { classes, methods, fields };
}

function sameMultiSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, index) => value === right[index]);
}

function validateDeclarationsAndBody(
  req: LlmRequestBase,
  targetMethod: MethodDeclaration | undefined,
  targetClass: ClassDeclaration | undefined,
  isDocsOnly: boolean,
  isSyntaxRange: boolean,
  baselineFile: IndexedFile,
  candidateFile: IndexedFile,
  candidateText: string,
  entries: IssueEntry[],
  nextOrder: () => number,
): void {
  const add = (
    code: ValidationIssueCode,
    message: string,
    relativeLine?: number,
  ): void => {
    pushIssue(
      entries,
      code,
      message,
      0,
      nextOrder(),
      relativeLine !== undefined ? { relativeLine } : {},
    );
  };
  const baseDecl = declarationSummary(req.file.text);
  const candDecl = declarationSummary(candidateText);
  if (
    !sameMultiSet(baseDecl.classes, candDecl.classes) ||
    !sameMultiSet(baseDecl.methods, candDecl.methods) ||
    baseDecl.fields !== candDecl.fields
  ) {
    add('edit.declaration_change', 'Правка добавляет или меняет объявления методов, классов или полей');
    return;
  }
  const selfFields = (file: IndexedFile): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const occurrence of file.parse.symbols.variables) {
      if (
        occurrence.kind !== 'write' ||
        occurrence.propertyChain.length !== 1 ||
        !['self', 'this', 'aThis', '$'].includes(occurrence.rawName)
      ) {
        continue;
      }
      const prefix = occurrence.rawName === '$' ? '$.' : `$${occurrence.rawName}.`;
      if (!file.text.slice(occurrence.range.start).startsWith(prefix)) continue;
      const name = occurrence.propertyChain[0]!;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  };
  const baseFields = selfFields(baselineFile);
  const candFields = selfFields(candidateFile);
  for (const [name, count] of candFields) {
    if (count > (baseFields.get(name) ?? 0)) {
      add('edit.declaration_change', 'Правка добавляет новое поле');
      return;
    }
  }
  if (isDocsOnly) return;
  if (targetMethod) {
    const candidateTarget = candidateFile.parse.symbols.methods.find(
      (method) =>
        !method.implicitMain &&
        method.className === targetMethod.className &&
        method.name === targetMethod.name,
    );
    if (!candidateTarget) {
      add('edit.declaration_change', 'Правка удаляет или переименовывает целевой метод');
      return;
    }
    if (
      !isSyntaxRange &&
      methodSignatureText(baselineFile, targetMethod) !==
        methodSignatureText(candidateFile, candidateTarget)
    ) {
      add('edit.declaration_change', 'Правка меняет сигнатуру целевого метода');
    }
    const baseBody = methodBodySlice(baselineFile, targetMethod);
    const candBody = methodBodySlice(candidateFile, candidateTarget);
    if (baseBody.length > 0 && candBody.trim().length === 0) {
      add('edit.empty_body', 'Правка опустошает тело целевого метода');
    }
  }
  if (targetClass) {
    const candidateClass = candidateFile.parse.symbols.classes.find(
      (decl) => decl.name === targetClass.name,
    );
    if (!candidateClass) {
      add('edit.declaration_change', 'Правка удаляет или переименовывает целевой класс');
    }
  }
}

function parseAnchorNewText(
  anchor: DocAnchor,
  newText: string,
):
  | { ok: true; candidateDoc: string }
  | { ok: false; code: ValidationIssueCode; message: string } {
  const escape = (code: ValidationIssueCode, message: string) =>
    ({ ok: false as const, code, message });
  if (
    newText.length < anchor.prefix.length + anchor.suffix.length ||
    !newText.startsWith(anchor.prefix) ||
    !newText.endsWith(anchor.suffix)
  ) {
    return escape(
      'edit.scope_escape',
      'Текст правки не соответствует шаблону якоря документации',
    );
  }
  const middle = newText.slice(
    anchor.prefix.length,
    newText.length - anchor.suffix.length,
  );
  if (anchor.lineEnding === '\n') {
    if (middle.includes('\r')) {
      return escape('edit.code_changed', 'Переводы строк правки не соответствуют якорю');
    }
  } else {
    const stripped = middle.replace(/\r\n/g, '');
    if (
      (middle.includes('\r') && /(^|[^\r])\r(?!\n)/.test(middle)) ||
      stripped.includes('\n')
    ) {
      return escape('edit.code_changed', 'Переводы строк правки не соответствуют якорю');
    }
  }
  const lines = middle === '' ? [] : middle.split(anchor.lineEnding);
  const expected = anchor.prefix + lines.join(anchor.lineEnding) + anchor.suffix;
  if (expected !== newText) {
    return escape(
      'edit.code_changed',
      'Текст правки не соответствует шаблону якоря документации',
    );
  }
  return { ok: true, candidateDoc: lines.join('\n') };
}

function handleValidateDocsEditInner(
  req: LlmRequestBase,
  target: DocsTarget,
  edit: TextEdit,
): LlmEnvelope<ValidateDocsEditResult> {
  if (req.file.text.length > MAX_DOCUMENT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  if (req.local && req.file.source === 'workspace') {
    return errorEnvelope('indexNotReady', req.file.uri, req.file.version);
  }
  if (
    !edit ||
    typeof edit !== 'object' ||
    typeof edit.newText !== 'string' ||
    !isRangeShape(edit.range)
  ) {
    return errorEnvelope('invalidParams', req.file.uri, req.file.version);
  }
  if (isCancelled(req)) return errorEnvelope('cancelled', req.file.uri, req.file.version);
  const resolution = resolveDocsTargetByRequest(req, target);
  if (!resolution.ok) {
    return errorEnvelope('noTarget', req.file.uri, req.file.version);
  }
  const targetAnchor = resolution.resolved.target.anchor;
  const entries: IssueEntry[] = [];
  let order = 0;
  const add = (
    code: ValidationIssueCode,
    message: string,
    priority = 0,
    relativeLine?: number,
  ): void => {
    pushIssue(
      entries,
      code,
      message,
      priority,
      order++,
      relativeLine !== undefined ? { relativeLine } : {},
    );
  };
  if (!rangesEqual(edit.range, targetAnchor.editRange)) {
    add('edit.scope_escape', 'Диапазон правки не совпадает с якорем документации');
  }
  const anchorOffsets = rangeOffsets(req.file.text, targetAnchor.editRange);
  if (!anchorOffsets) {
    add('edit.out_of_range', 'Диапазон правки вне документа');
  }
  if (edit.newText.length > MAX_FIX_OUTPUT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  const candidateDocument =
    anchorOffsets
      ? req.file.text.slice(0, anchorOffsets.start) +
        edit.newText +
        req.file.text.slice(anchorOffsets.end)
      : req.file.text;
  if (candidateDocument.length > MAX_DOCUMENT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  let candidateDoc = '';
  const anchorParsed = parseAnchorNewText(targetAnchor, edit.newText);
  if (!anchorParsed.ok) {
    add(anchorParsed.code, anchorParsed.message);
  } else {
    candidateDoc = anchorParsed.candidateDoc;
    const grammarTarget = resolvedToGrammarTarget(resolution.resolved);
    if (grammarTarget) {
      const file = currentRequestFile(req);
      const outcome = validateDocsLinesCore(req, file, grammarTarget, candidateDoc, order);
      if (!outcome.ok) {
        return errorEnvelope(outcome.reason ?? 'optionModelUnavailable', req.file.uri, req.file.version);
      }
      for (const entry of outcome.entries) entries.push(entry);
      order = entries.reduce((max, entry) => Math.max(max, entry.order + 1), order);
    }
  }
  if (anchorOffsets) {
    // Директивы и код вне edit.range не должны меняться.
    const baseDirectives = directiveSequence(req.file.text);
    const candDirectives = directiveSequence(candidateDocument);
    if (
      baseDirectives.lines.join('\n') !== candDirectives.lines.join('\n') ||
      editTouchesDirective(anchorOffsets.start, anchorOffsets.end, baseDirectives.ranges)
    ) {
      add('edit.directive_change', 'Правка меняет директивы # nolint или #@');
    }
    // Baseline/candidate parse и диагностики.
    const candidateParsed = parseCandidateText(req, candidateDocument);
    const candidateBuilt = applyCandidateParsed(req, candidateDocument, candidateParsed);
    const baseFile = currentRequestFile(req);
    const baselineDiags = collectBaselineDiagnostics(
      req,
      baseFile,
      req.project,
      req.file.text,
      req.file.parsed,
    );
    const candidateDiags = collectBaselineDiagnostics(
      req,
      candidateBuilt.file,
      candidateBuilt.project,
      candidateDocument,
      candidateBuilt.parsed,
    );
    const parsePairs = pairDiagnostics(
      baselineDiags.parseErrors,
      candidateDiags.parseErrors,
      anchorOffsets.start,
      anchorOffsets.end,
      edit.newText.length,
    );
    for (let count = parsePairs.introduced.length; count > 0; count--) {
      add(
        'edit.new_parse_error',
        'Правка вносит новую синтаксическую ошибку',
        1,
      );
    }
    const rulePairs = pairDiagnostics(
      baselineDiags.ruleDiagnostics,
      candidateDiags.ruleDiagnostics,
      anchorOffsets.start,
      anchorOffsets.end,
      edit.newText.length,
    );
    for (let count = rulePairs.introduced.length; count > 0; count--) {
      add(
        'edit.new_diagnostic',
        'Правка вносит новую диагностику',
        2,
      );
    }
    const introducedDiagnostics = rulePairs.introduced.length;
    const finalized = finalizeIssues(entries);
    return okEnvelope(req.file.uri, req.file.version, {
      valid: finalized.errors.length === 0,
      errors: finalized.errors,
      errorsTruncated: finalized.errorsTruncated,
      summary: {
        parseErrors: candidateDiags.parseErrors.length,
        introducedDiagnostics,
      },
    });
  }
  const finalized = finalizeIssues(entries);
  return okEnvelope(req.file.uri, req.file.version, {
    valid: false,
    errors: finalized.errors,
    errorsTruncated: finalized.errorsTruncated,
    summary: { parseErrors: req.file.parsed.errors.length, introducedDiagnostics: 0 },
  });
}

function handleValidateCandidateEditInner(
  req: LlmRequestBase,
  ref: FixDiagnosticRef,
  edit: TextEdit,
): LlmEnvelope<ValidateCandidateEditResult> {
  if (req.file.text.length > MAX_DOCUMENT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  if (req.local && req.file.source === 'workspace') {
    return errorEnvelope('indexNotReady', req.file.uri, req.file.version);
  }
  if (!edit || typeof edit !== 'object' || typeof edit.newText !== 'string') {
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
  if (isCancelled(req)) return errorEnvelope('cancelled', req.file.uri, req.file.version);
  const refOffsets = rangeOffsets(req.file.text, ref.range);
  if (!refOffsets) {
    return errorEnvelope('invalidRange', req.file.uri, req.file.version);
  }
  const baseFile = currentRequestFile(req);
  const baselineDiags = collectBaselineDiagnostics(
    req,
    baseFile,
    req.project,
    req.file.text,
    req.file.parsed,
  );
  const targetResolution = computeFixTarget(req, ref, baselineDiags, refOffsets);
  if (!targetResolution.ok) {
    return errorEnvelope(targetResolution.reason, req.file.uri, req.file.version);
  }
  const entries: IssueEntry[] = [];
  let order = 0;
  const add = (
    code: ValidationIssueCode,
    message: string,
    priority = 0,
    relativeLine?: number,
  ): void => {
    pushIssue(
      entries,
      code,
      message,
      priority,
      order++,
      relativeLine !== undefined ? { relativeLine } : {},
    );
  };
  if (!isRangeShape(edit.range)) {
    return errorEnvelope('invalidParams', req.file.uri, req.file.version);
  }
  const editOffsets = rangeEndpointsLoose(req.file.text, edit.range);
  if (!editOffsets) {
    add('edit.out_of_range', 'Диапазон правки вне документа');
    const finalized = finalizeIssues(entries);
    return okEnvelope(req.file.uri, req.file.version, {
      valid: false,
      errors: finalized.errors,
      errorsTruncated: finalized.errorsTruncated,
      summary: {
        parseErrors: req.file.parsed.errors.length,
        introducedDiagnostics: 0,
        targetResolved: false,
      },
    });
  }
  if (editOffsets.start > editOffsets.end) {
    add('edit.invalid_range', 'Диапазон правки задан в обратном порядке');
  }
  if (edit.newText.length > MAX_FIX_OUTPUT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  if (entries.length > 0) {
    const finalized = finalizeIssues(entries);
    return okEnvelope(req.file.uri, req.file.version, {
      valid: false,
      errors: finalized.errors,
      errorsTruncated: finalized.errorsTruncated,
      summary: {
        parseErrors: req.file.parsed.errors.length,
        introducedDiagnostics: 0,
        targetResolved: false,
      },
    });
  }
  const editStart = editOffsets.start;
  const editEnd = editOffsets.end;
  const target = targetResolution.target;
  const targetAllowed = rangeOffsets(req.file.text, target.allowedEditRange);
  if (!targetAllowed || editStart < targetAllowed.start || editEnd > targetAllowed.end) {
    add('edit.scope_escape', 'Правка выходит за разрешённый диапазон цели');
  }
  if (target.kind === 'docsBlock') {
    const anchor = target.docAnchor;
    if (!rangesEqual(edit.range, anchor.editRange)) {
      add('edit.scope_escape', 'Диапазон правки не совпадает с якорем документации');
    }
    const parsedAnchor = parseAnchorNewText(anchor, edit.newText);
    if (!parsedAnchor.ok) {
      add(parsedAnchor.code, parsedAnchor.message);
    } else if (targetResolution.method) {
      const outcome = validateDocsLinesCore(
        req,
        baseFile,
        { kind: 'method', method: targetResolution.method },
        parsedAnchor.candidateDoc,
        order,
      );
      if (!outcome.ok) {
        return errorEnvelope(outcome.reason ?? 'optionModelUnavailable', req.file.uri, req.file.version);
      }
      for (const entry of outcome.entries) entries.push(entry);
      order = entries.reduce((max, entry) => Math.max(max, entry.order + 1), order);
    }
  } else {
    if (editTouchesDocs(editStart, editEnd, docsLineRanges(req.file.text))) {
      add('edit.scope_escape', 'Правка затрагивает строки ##-документации');
    }
  }
  if (editTouchesDirective(editStart, editEnd, directiveSequence(req.file.text).ranges)) {
    add('edit.directive_change', 'Правка затрагивает директиву # nolint или #@');
  }
  const candidateText =
    req.file.text.slice(0, editStart) + edit.newText + req.file.text.slice(editEnd);
  if (candidateText.length > MAX_DOCUMENT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  const candidateParsed = parseCandidateText(req, candidateText);
  const candidateBuilt = applyCandidateParsed(req, candidateText, candidateParsed);
  const baseDirectives = directiveSequence(req.file.text);
  const candDirectives = directiveSequence(candidateText);
  if (baseDirectives.lines.join('\n') !== candDirectives.lines.join('\n')) {
    add('edit.directive_change', 'Правка меняет директивы # nolint или #@');
  }
  validateDeclarationsAndBody(
    req,
    targetResolution.method,
    targetResolution.classDecl,
    target.kind === 'docsBlock',
    target.kind === 'syntaxRange',
    baseFile,
    candidateBuilt.file,
    candidateText,
    entries,
    () => order++,
  );
  const candidateDiags = collectBaselineDiagnostics(
    req,
    candidateBuilt.file,
    candidateBuilt.project,
    candidateText,
    candidateBuilt.parsed,
  );
  const baselinePool = isParserSyntaxCode(ref.code)
    ? baselineDiags.parseErrors
    : baselineDiags.ruleDiagnostics;
  const targetBaselineIndex = baselinePool.findIndex(
    (candidate) =>
      candidate.code === ref.code &&
      rangesOverlap(candidate.range, refOffsets),
  );
  const parsePairs = pairDiagnostics(
    baselineDiags.parseErrors,
    candidateDiags.parseErrors,
    editStart,
    editEnd,
    edit.newText.length,
  );
  const rulePairs = pairDiagnostics(
    baselineDiags.ruleDiagnostics,
    candidateDiags.ruleDiagnostics,
    editStart,
    editEnd,
    edit.newText.length,
  );
  const allowedRange = targetResolution.editableRange;
  let targetResolved = false;
  let introducedDiagnostics = 0;
  if (isParserSyntaxCode(ref.code)) {
    const baseParsedCount = baselineDiags.parseErrors.length;
    const candParsedCount = candidateDiags.parseErrors.length;
    targetResolved =
      targetBaselineIndex >= 0 ? !parsePairs.baselinePaired[targetBaselineIndex] : false;
    for (const introduced of parsePairs.introduced) {
      if (!rangesOverlap(introduced.range, allowedRange)) {
        add('edit.new_parse_error', 'Правка вносит новую синтаксическую ошибку', 1);
      }
    }
    if (candParsedCount >= baseParsedCount) {
      add('edit.new_parse_error', 'Правка не уменьшает число синтаксических ошибок', 1);
    }
    for (let count = rulePairs.introduced.length; count > 0; count--) {
      add('edit.new_diagnostic', 'Правка вносит новую диагностику', 2);
    }
    introducedDiagnostics = rulePairs.introduced.length;
  } else {
    targetResolved =
      targetBaselineIndex >= 0 ? !rulePairs.baselinePaired[targetBaselineIndex] : false;
    for (let count = parsePairs.introduced.length; count > 0; count--) {
      add('edit.new_parse_error', 'Правка вносит новую синтаксическую ошибку', 1);
    }
    for (let count = rulePairs.introduced.length; count > 0; count--) {
      add('edit.new_diagnostic', 'Правка вносит новую диагностику', 2);
    }
    introducedDiagnostics = rulePairs.introduced.length;
  }
  if (!targetResolved) {
    add('edit.target_unresolved', 'Целевая диагностика сохраняется после правки', 1);
  }
  const finalized = finalizeIssues(entries);
  return okEnvelope(req.file.uri, req.file.version, {
    valid: finalized.errors.length === 0 && targetResolved,
    errors: finalized.errors,
    errorsTruncated: finalized.errorsTruncated,
    summary: {
      parseErrors: candidateDiags.parseErrors.length,
      introducedDiagnostics,
      targetResolved,
    },
  });
}

export function handleValidateDocs(
  req: LlmRequestBase,
  target: unknown,
  candidate: unknown,
): LlmEnvelope<ValidateDocsResult> {
  return inRequestScope(req, () => handleValidateDocsInner(req, target, candidate));
}

export function handleValidateDocsEdit(
  req: LlmRequestBase,
  target: DocsTarget,
  edit: TextEdit,
): LlmEnvelope<ValidateDocsEditResult> {
  return inRequestScope(req, () => handleValidateDocsEditInner(req, target, edit));
}

export function handleValidateCandidateEdit(
  req: LlmRequestBase,
  ref: FixDiagnosticRef,
  edit: TextEdit,
): LlmEnvelope<ValidateCandidateEditResult> {
  return inRequestScope(req, () =>
    handleValidateCandidateEditInner(req, ref, edit),
  );
}
