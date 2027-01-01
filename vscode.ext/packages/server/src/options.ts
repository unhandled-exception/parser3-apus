import {
  CallParameter,
  CallSite,
  MethodDeclaration,
  OptionEntry,
  ParseResult,
  Range,
  VariableOccurrence,
} from '@parser3-apus/parser';
import { findMethod as findCatalogMethod } from '@parser3-apus/catalog';
import { CompletionItem, CompletionItemKind } from 'vscode-languageserver/node';
import { docsAbove, methodDocsAfterSignature } from './doc-comments';
import { renderDocMarkdown } from './doc-render';
import { callParameterRanges } from './call-parameters';
import { cachedRegExp } from './util';
import { isNolintDirectiveLine } from './nolint-line';
import {
  IndexedFile,
  ProjectIndex,
  ProjectMethodDeclaration,
} from './project';

export interface OptionKeyInfo {
  name: string;
  description?: string;
  defaultValue?: string;
}

export interface OptionSet {
  keys: Map<string, OptionKeyInfo>;
  open: boolean;
  literalKeys: Set<string>;
  consumedKeys: Set<string>;
  commentedKeys: Set<string>;
}

interface OptionResolutionContext {
  visiting: Set<string>;
  memo: Map<string, OptionSet>;
}

function emptyOptionSet(): OptionSet {
  return {
    keys: new Map(),
    open: false,
    literalKeys: new Set(),
    consumedKeys: new Set(),
    commentedKeys: new Set(),
  };
}

function mergeOptionInfo(target: Map<string, OptionKeyInfo>, info: OptionKeyInfo): void {
  const existing = target.get(info.name);
  if (!existing) {
    target.set(info.name, { ...info });
    return;
  }
  if (!existing.description && info.description) existing.description = info.description;
  if (!existing.defaultValue && info.defaultValue) existing.defaultValue = info.defaultValue;
}

function mergeOptionSet(target: OptionSet, source: OptionSet): void {
  for (const info of source.keys.values()) mergeOptionInfo(target.keys, info);
  if (source.open) target.open = true;
}

function cloneOptionSet(set: OptionSet): OptionSet {
  const keys = new Map<string, OptionKeyInfo>();
  for (const info of set.keys.values()) keys.set(info.name, { ...info });
  return {
    keys,
    open: set.open,
    literalKeys: new Set(set.literalKeys),
    consumedKeys: new Set(set.consumedKeys),
    commentedKeys: new Set(set.commentedKeys),
  };
}

function optionKeyItems(set: OptionSet): CompletionItem[] {
  const items: CompletionItem[] = [];
  for (const name of [...set.keys.keys()].sort()) {
    const info = set.keys.get(name)!;
    const documentationParts = [info.description];
    if (info.defaultValue) documentationParts.push(`По умолчанию: ${info.defaultValue}`);
    const documentation = documentationParts.filter(Boolean).join('\n\n');
    items.push({
      label: name,
      kind: CompletionItemKind.Property,
      ...(info.description || info.defaultValue
        ? { detail: info.description ?? `по умолчанию: ${info.defaultValue}` }
        : {}),
      ...(documentation ? { documentation: renderDocMarkdown(documentation) } : {}),
    });
  }
  return items;
}

export const OPTION_KEY_CHAR_SOURCE = '\\p{L}\\p{N}\\p{M}_-';
export const OPTION_PARAM_START_SOURCE = '\\p{L}\\p{M}_';
const OPTION_DOC_LINE_RE = new RegExp(
  `^([${OPTION_PARAM_START_SOURCE}][${OPTION_KEY_CHAR_SOURCE}]*)\\.([${OPTION_KEY_CHAR_SOURCE}]+)(.*)$`,
  'u',
);
const OPTION_DEFAULT_RU_RE = /по\s+умолчанию\s*[:=]?\s*([^\s;,.)]+)/iu;
const OPTION_DEFAULT_EN_RE =
  /\bdefaults?\s*(?:={1,2}|:)\s*([^\s;,.)]+)|\bdefaults?\s+to\s+([^\s;,.)]+)/iu;
const OPTION_DEFAULT_EN_SIMPLE_RE = /(?<!\bby\s)\bdefaults?\s+(?![-—])([A-Za-z0-9_.-]+)/iu;
const DOC_MARKER_RE = /^##\s?/;
const DOC_DESCRIPTION_PREFIX_RE = /^[\s—–:|-]+/;
const SIMPLE_VARIABLE_RE =
  /^\$(?:\{([A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\-\u0080-\uFFFF]*)\}|([A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\-\u0080-\uFFFF]*))$/u;
const CATALOG_OPTION_PARAMETER_RE = /^(?:a(?:sql)?)?options(?:\s+hash)?$/i;
const OPTION_KEY_RE = new RegExp(`^[${OPTION_KEY_CHAR_SOURCE}]+$`, 'u');
export const COMMENTED_OPTION_HANDLER_REASON =
  '; код обработки опции в\u00a0методе закомментирован';
const MAX_ANALYSIS_PASSES = 5;

function readBalanced(text: string, openIndex: number): { content: string; end: number } | undefined {
  const open = text[openIndex];
  const close = open === '[' ? ']' : open === '{' ? '}' : open === '(' ? ')' : undefined;
  if (!close) return undefined;
  let depth = 0;
  let quote: string | undefined;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        return { content: text.slice(openIndex + 1, i), end: i + 1 };
      }
    }
  }
  return undefined;
}

function defaultFromText(text: string): string | undefined {
  return (
    OPTION_DEFAULT_RU_RE.exec(text)?.[1] ??
    OPTION_DEFAULT_EN_RE.exec(text)?.[1] ??
    OPTION_DEFAULT_EN_RE.exec(text)?.[2] ??
    OPTION_DEFAULT_EN_SIMPLE_RE.exec(text)?.[1]
  );
}

function parseOptionDocLine(
  rawLine: string,
): { paramName: string; info: OptionKeyInfo } | undefined {
  const line = rawLine.trim().replace(DOC_MARKER_RE, '');
  const match = OPTION_DOC_LINE_RE.exec(line);
  if (!match) return undefined;
  const paramName = match[1]!;
  const key = match[2]!;
  let rest = match[3] ?? '';
  let defaultValue: string | undefined;
  if (rest[0] === '[' || rest[0] === '{' || rest[0] === '(') {
    const balanced = readBalanced(rest, 0);
    if (balanced) {
      if (rest[0] === '(') {
        defaultValue = balanced.content.trim() || undefined;
      }
      rest = rest.slice(balanced.end);
    }
  }
  const description = rest.replace(DOC_DESCRIPTION_PREFIX_RE, '').trim();
  if (!defaultValue) defaultValue = defaultFromText(description);
  return {
    paramName,
    info: {
      name: key,
      ...(description ? { description } : {}),
      ...(defaultValue ? { defaultValue } : {}),
    },
  };
}

type MethodOptionDocs = Map<string, Map<string, OptionKeyInfo>>;

const optionDocsByParse = new WeakMap<ParseResult, Map<number, MethodOptionDocs>>();

function methodOptionDocs(file: IndexedFile, method: MethodDeclaration): MethodOptionDocs {
  const parse = file.parse;
  let byMethod = optionDocsByParse.get(parse);
  if (!byMethod) {
    byMethod = new Map();
    optionDocsByParse.set(parse, byMethod);
  }
  const cached = byMethod.get(method.nameRange.start);
  if (cached) return cached;
  const result: MethodOptionDocs = new Map();
  const above = docsAbove(file, method.range.start);
  const after = methodDocsAfterSignature(file, method);
  const lines = [
    ...(above ? above.split('\n') : []),
    ...(after ? after.split('\n') : []),
  ];
  for (const line of lines) {
    const parsed = parseOptionDocLine(line);
    if (!parsed) continue;
    let options = result.get(parsed.paramName);
    if (!options) {
      options = new Map();
      result.set(parsed.paramName, options);
    }
    mergeOptionInfo(options, parsed.info);
  }
  byMethod.set(method.nameRange.start, result);
  return result;
}

function declarationKey(declaration: ProjectMethodDeclaration): string {
  return `${declaration.file.path}|${declaration.method.nameRange.start}|${declaration.method.nameRange.end}`;
}

function hierarchyDeclarations(
  project: ProjectIndex,
  declaration: ProjectMethodDeclaration,
): ProjectMethodDeclaration[] {
  const className = declaration.method.className;
  const methodName = declaration.method.name;
  const result: ProjectMethodDeclaration[] = [];
  const seen = new Set<string>();
  const add = (candidate: ProjectMethodDeclaration): void => {
    const key = declarationKey(candidate);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(candidate);
  };
  add(declaration);
  for (const candidate of project.findMethodDeclarationsIncludingBases(className, methodName)) {
    add(candidate);
  }
  for (const mixin of project.getClassMixins(className)) {
    for (const candidate of project.findMethodDeclarations(mixin, methodName)) add(candidate);
  }
  return result;
}

function isOptionParameterName(name: string): boolean {
  return name === 'aOptions' || name === 'aSQLOptions' || name.endsWith('Options');
}

export function isOptionParameter(
  project: ProjectIndex,
  declaration: ProjectMethodDeclaration,
  paramIndex: number,
): boolean {
  const parameter = declaration.method.parameters[paramIndex];
  if (!parameter) return false;
  if (isOptionParameterName(parameter.name)) return true;
  for (const candidate of hierarchyDeclarations(project, declaration)) {
    const candidateParam = candidate.method.parameters[paramIndex];
    if (!candidateParam) continue;
    const docs = methodOptionDocs(candidate.file, candidate.method);
    if ((docs.get(candidateParam.name)?.size ?? 0) > 0) return true;
  }
  return false;
}

function catalogOptionArgumentIndexes(method: {
  optionArgumentIndexes?: number[];
  parameters?: Array<{ name: string }>;
}): readonly number[] {
  if (method.optionArgumentIndexes && method.optionArgumentIndexes.length > 0) {
    return method.optionArgumentIndexes;
  }
  const parameters = method.parameters ?? [];
  const named = parameters.findIndex(
    (parameter) =>
      CATALOG_OPTION_PARAMETER_RE.test(parameter.name) ||
      parameter.name.endsWith('Options'),
  );
  if (named >= 0) return [named];
  return [parameters.length];
}

function isCatalogOptionArgument(
  method: {
    optionArgumentIndexes?: number[];
    parameters?: Array<{ name: string }>;
  },
  argIndex: number,
): boolean {
  return catalogOptionArgumentIndexes(method).includes(argIndex);
}

function mergeCatalogOptionSet(
  target: OptionSet,
  method: {
    options?: Array<{ name: string; description?: string; defaultValue?: string }>;
    optionsOpen?: boolean;
  },
): void {
  for (const option of method.options ?? []) {
    mergeOptionInfo(target.keys, {
      name: option.name,
      ...(option.description ? { description: option.description } : {}),
      ...(option.defaultValue ? { defaultValue: option.defaultValue } : {}),
    });
  }
  if (method.optionsOpen === true) target.open = true;
}

export function parseSimpleVariableName(text: string): string | undefined {
  const match = SIMPLE_VARIABLE_RE.exec(text.trim());
  return match?.[1] ?? match?.[2];
}

function normalizeReceiver(segment: string): string {
  return segment.startsWith('$') ? segment.slice(1) : segment;
}

export function isRenderCall(call: CallSite): boolean {
  if (call.methodName === 'assign') return call.receiverSegments?.at(-1) === 'router';
  if (call.methodName !== 'render' && call.methodName !== 'include') return false;
  if (call.receiverKind === 'main' || !call.receiverSegments || call.receiverSegments.length === 0) {
    return true;
  }
  const first = normalizeReceiver(call.receiverSegments[0]!);
  return first === 'self' || first === 'this' || first === 'template';
}

export function isRenderHashArgument(call: CallSite, argIndex: number): boolean {
  if (!isRenderCall(call)) return false;
  return call.methodName === 'assign' ? argIndex >= 1 : argIndex === 1;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWholeVariableReference(text: string, names: Set<string>): string | undefined {
  const name = parseSimpleVariableName(text);
  return name && names.has(name) ? name : undefined;
}

function containsWholeReference(text: string, names: Set<string>): boolean {
  for (const name of names) {
    const escaped = escapeRegExp(name);
    const regex = cachedRegExp(
      `(?:\\$${escaped}(?![A-Za-z0-9_\\-\\u0080-\\uFFFF]|\\.)|\\$\\{${escaped}\\}(?![A-Za-z0-9_\\-\\u0080-\\uFFFF]|\\.))`,
      'u',
    );
    if (regex?.test(text)) return true;
  }
  return false;
}

const UNICODE_OPTION_KEY_CHAR_RE = new RegExp(
  `^[${OPTION_KEY_CHAR_SOURCE}]$`,
  'u',
);

function isOptionKeyCharCode(code: number): boolean {
  if (code < 0x80) {
    return (
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 45 ||
      code === 95
    );
  }
  return UNICODE_OPTION_KEY_CHAR_RE.test(String.fromCodePoint(code));
}

function optionKeyCharWidth(text: string, index: number): number {
  const code = text.codePointAt(index);
  if (code === undefined || !isOptionKeyCharCode(code)) return 0;
  return code > 0xffff ? 2 : 1;
}

export interface LiteralHashKey {
  key: string;
  range: Range;
}

const commentRangesByParse = new WeakMap<ParseResult, Range[]>();

function commentRangesForParse(parsed: ParseResult): Range[] {
  let ranges = commentRangesByParse.get(parsed);
  if (!ranges) {
    ranges = parsed.tokens
      .filter((token) => token.kind === 'comment')
      .map((token) => ({ start: token.start, end: token.end }));
    commentRangesByParse.set(parsed, ranges);
  }
  return ranges;
}

function commentRangesIn(file: IndexedFile, range: Range): Range[] {
  const comments = commentRangesForParse(file.parse);
  let lo = 0;
  let hi = comments.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (comments[mid]!.end <= range.start) lo = mid + 1;
    else hi = mid;
  }
  const result: Range[] = [];
  for (let index = lo; index < comments.length; index++) {
    const comment = comments[index]!;
    if (comment.start >= range.end) break;
    result.push({
      start: Math.max(comment.start, range.start),
      end: Math.min(comment.end, range.end),
    });
  }
  return result;
}

function scanTopLevelHashKeys(
  text: string,
  baseOffset = 0,
  commentRanges: readonly Range[] = [],
): LiteralHashKey[] {
  const keys: LiteralHashKey[] = [];
  let depth = 0;
  let quote: string | undefined;
  let commentIndex = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '#') {
      const absolute = baseOffset + i;
      while (
        commentIndex < commentRanges.length &&
        commentRanges[commentIndex]!.end <= absolute
      ) {
        commentIndex++;
      }
      const comment = commentRanges[commentIndex];
      if (comment && absolute >= comment.start && absolute < comment.end) {
        i = Math.min(text.length, comment.end - baseOffset) - 1;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '^') {
      i++;
      continue;
    }
    if (ch === '[' || ch === '(' || ch === '{') {
      depth++;
      continue;
    }
    if (ch === ']' || ch === ')' || ch === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && ch === '$' && text[i + 1] === '.') {
      let end = i + 2;
      while (end < text.length) {
        const width = optionKeyCharWidth(text, end);
        if (width === 0) break;
        end += width;
      }
      if (end > i + 2) {
        keys.push({
          key: text.slice(i + 2, end),
          range: { start: baseOffset + i + 2, end: baseOffset + end },
        });
        i = end - 1;
      }
    }
  }
  return keys;
}

function literalKeysWithComments(
  file: IndexedFile,
  text: string,
  start: number,
): string[] {
  return scanTopLevelHashKeys(
    text,
    start,
    commentRangesIn(file, { start, end: start + text.length }),
  ).map((entry) => entry.key);
}

function startsWithHashLiteral(
  file: IndexedFile,
  text: string,
  start: number,
): boolean {
  const commentRanges = commentRangesIn(file, { start, end: start + text.length });
  let commentIndex = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) continue;
    const absolute = start + i;
    while (
      commentIndex < commentRanges.length &&
      commentRanges[commentIndex]!.end <= absolute
    ) {
      commentIndex++;
    }
    const comment = commentRanges[commentIndex];
    if (comment && absolute >= comment.start && absolute < comment.end) {
      i = Math.min(text.length, comment.end - start) - 1;
      continue;
    }
    return text[i] === '$' && text[i + 1] === '.';
  }
  return false;
}

function trimmedArgInfo(
  file: IndexedFile,
  range: Range,
): { text: string; start: number } {
  const raw = file.text.slice(range.start, range.end);
  const leading = raw.length - raw.trimStart().length;
  return { text: raw.trim(), start: range.start + leading };
}

export function literalHashOptionKeys(file: IndexedFile, range: Range): LiteralHashKey[] {
  return scanTopLevelHashKeys(
    file.text.slice(range.start, range.end),
    range.start,
    commentRangesIn(file, range),
  );
}

export type ParameterOptionEntry = Pick<OptionEntry, 'key' | 'keyRange' | 'entries'>;

export function parameterOptionEntries(
  file: IndexedFile,
  parameter: CallParameter,
): ParameterOptionEntry[] {
  const range = parameter.range;
  const rawParameter = file.text.slice(range.start, range.end);
  if (!rawParameter.includes('$.')) return [];
  const expected = scanTopLevelHashKeys(
    file.text.slice(range.start, range.end),
    range.start,
    commentRangesIn(file, range),
  );
  const entries = parameter.optionEntries ?? [];
  if (expected.length > 0) {
    const allMatched =
      expected.length === entries.length &&
      expected.every((literal) =>
        entries.some(
          (entry) =>
            entry.key === literal.key &&
            entry.keyRange.start === literal.range.start &&
            entry.keyRange.end === literal.range.end,
        ),
      );
    if (allMatched) return entries;
  }
  if (expected.length === 0 && entries.length === 0) return [];
  return expected.map((entry) => {
    const matched = entries.find(
      (candidate) =>
        candidate.key === entry.key &&
        candidate.keyRange.start === entry.range.start &&
        candidate.keyRange.end === entry.range.end,
    );
    return matched ?? { key: entry.key, keyRange: entry.range };
  });
}

function writeRhsInfo(
  file: IndexedFile,
  occurrence: { nameRange: Range; range: Range },
): { text: string; start: number } {
  const base = trimmedArgInfo(file, {
    start: occurrence.nameRange.end,
    end: occurrence.range.end,
  });
  let { text, start } = base;
  for (const [open, close] of [['[', ']'], ['(', ')'], ['{', '}']] as const) {
    if (text[0] === open && text.endsWith(close)) {
      text = text.slice(1, -1);
      start++;
      break;
    }
  }
  return { text, start };
}

export function isHashOperation(call: CallSite, names: string[]): boolean {
  const receiver =
    call.className ??
    (call.callSyntax === 'method' && call.receiverSegments?.length === 1
      ? normalizeReceiver(call.receiverSegments[0]!)
      : undefined);
  return receiver === 'hash' && names.includes(call.methodName);
}

function outerCallInRange(calls: CallSite[], start: number, end: number): CallSite | undefined {
  let best: CallSite | undefined;
  for (const call of calls) {
    if (!call.methodName || call.range.start < start || call.range.end > end + 1) continue;
    if (
      !best ||
      call.range.start < best.range.start ||
      (call.range.start === best.range.start && call.range.end > best.range.end)
    ) {
      best = call;
    }
  }
  return best;
}

function outermostWriteOccurrences<T extends { range: Range }>(writes: T[]): T[] {
  const sorted = [...writes].sort(
    (a, b) => a.range.start - b.range.start || b.range.end - a.range.end,
  );
  const result: T[] = [];
  let maxEnd = -1;
  for (const write of sorted) {
    if (write.range.end <= maxEnd) continue;
    result.push(write);
    maxEnd = write.range.end;
  }
  return result;
}

function resolveOptionSetInternal(
  project: ProjectIndex,
  declaration: ProjectMethodDeclaration,
  paramIndex: number,
  context: OptionResolutionContext,
  includeDocs = true,
): OptionSet {
  if (!declaration.method.parameters[paramIndex]) return emptyOptionSet();
  const groupKey = `${declaration.method.className}|${declaration.method.name}|${paramIndex}`;
  if (context.visiting.has(groupKey)) return emptyOptionSet();
  const memoKey = `${groupKey}|${includeDocs ? 'docs' : 'usage'}`;
  const memoized = context.memo.get(memoKey);
  if (memoized) return cloneOptionSet(memoized);
  context.visiting.add(groupKey);
  const result = emptyOptionSet();
  try {
    const members = new Map<string, ProjectMethodDeclaration>();
    const addMember = (candidate: ProjectMethodDeclaration): void => {
      members.set(declarationKey(candidate), candidate);
    };
    addMember(declaration);
    for (const candidate of project.findMethodDeclarations(
      declaration.method.className,
      declaration.method.name,
    )) {
      addMember(candidate);
    }
    for (const member of members.values()) {
      const parameter = member.method.parameters[paramIndex];
      if (!parameter) continue;
      if (includeDocs) {
        for (const candidate of hierarchyDeclarations(project, member)) {
          const candidateParam = candidate.method.parameters[paramIndex];
          if (!candidateParam) continue;
          const docs = methodOptionDocs(candidate.file, candidate.method);
          const options = docs.get(candidateParam.name);
          if (!options) continue;
          for (const info of options.values()) mergeOptionInfo(result.keys, info);
        }
      }
      analyzeMethodBody(project, member, parameter.name, result, context, includeDocs);
    }
    context.memo.set(memoKey, cloneOptionSet(result));
    return result;
  } finally {
    context.visiting.delete(groupKey);
  }
}

export function resolveOptionSet(
  project: ProjectIndex,
  declaration: ProjectMethodDeclaration,
  paramIndex: number,
): OptionSet {
  return resolveOptionSetInternal(project, declaration, paramIndex, {
    visiting: new Set(),
    memo: new Map(),
  });
}

export function resolveOptionUsage(
  project: ProjectIndex,
  declaration: ProjectMethodDeclaration,
  paramIndex: number,
): OptionSet {
  return resolveOptionSetInternal(
    project,
    declaration,
    paramIndex,
    { visiting: new Set(), memo: new Map() },
    false,
  );
}

interface MethodAnalysisState {
  aliases: Set<string>;
  result: OptionSet;
}

function optionKeysInComment(content: string, names: string[]): Set<string> {
  const keys = new Set<string>();
  const skipSpace = (from: number): number => {
    let index = from;
    while (content[index] === ' ' || content[index] === '\t') index++;
    return index;
  };
  const readKey = (from: number): { key: string; end: number } | undefined => {
    let index = from;
    while (index < content.length) {
      const width = optionKeyCharWidth(content, index);
      if (width === 0) break;
      index += width;
    }
    if (index === from) return undefined;
    return { key: content.slice(from, index), end: index };
  };
  const containsKey = (pos: number): { key: string; end: number } | undefined => {
    let index = skipSpace(pos + 'contains'.length);
    if (content[index] !== '[' && content[index] !== '(' && content[index] !== '{') {
      return undefined;
    }
    index = skipSpace(index + 1);
    if (content[index] === '"' || content[index] === "'") index++;
    return readKey(index);
  };
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch !== '$' && ch !== '^') continue;
    let pos = i + 1;
    if (content[pos] === '{') {
      const close = content.indexOf('}', pos + 1);
      if (close < 0) continue;
      const inner = content.slice(pos + 1, close);
      const dotIn = inner.indexOf('.');
      const candidate = dotIn >= 0 ? inner.slice(0, dotIn) : inner;
      if (!names.includes(candidate)) continue;
      if (dotIn >= 0) {
        const parsed = readKey(pos + 1 + dotIn + 1);
        if (parsed) keys.add(parsed.key);
      }
      pos = close + 1;
      i = pos - 1;
      continue;
    } else {
      const name = names.find((candidate) => content.startsWith(candidate, pos));
      if (!name) continue;
      pos += name.length;
    }
    if (content[pos] !== '.') continue;
    pos++;
    if (content.startsWith('contains', pos)) {
      const parsedContains = containsKey(pos);
      if (parsedContains) {
        keys.add(parsedContains.key);
        i = parsedContains.end - 1;
        continue;
      }
      const afterContains = skipSpace(pos + 'contains'.length);
      if (content[afterContains] === '[' || content[afterContains] === '(' || content[afterContains] === '{') {
        continue;
      }
    }
    const parsed = readKey(pos);
    if (parsed) {
      keys.add(parsed.key);
      i = parsed.end - 1;
    }
  }
  return keys;
}

function commentedOptionKeys(
  file: IndexedFile,
  method: MethodDeclaration,
  names: Set<string>,
): Set<string> {
  const keys = new Set<string>();
  const orderedNames = [...names]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (orderedNames.length === 0) return keys;
  const tokens = file.parse.tokens;
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (tokens[middle]!.start < method.range.start) low = middle + 1;
    else high = middle;
  }
  for (let index = low; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.start > method.range.end) break;
    if (token.kind !== 'comment') continue;
    if (token.role !== 'line' && token.role !== 'expression') continue;
    if (token.end > method.range.end) continue;
    const content = token.text.replace(/[\r\n]+$/, '');
    if (content.startsWith('##')) continue;
    if (isNolintDirectiveLine(content)) continue;
    for (const key of optionKeysInComment(content, orderedNames)) keys.add(key);
  }
  return keys;
}

function isDirectParamFieldsArgument(text: string, paramName: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed === `$${paramName}.fields` ||
    trimmed === '${' + paramName + '.fields}'
  );
}

function isFieldsGuardCall(
  file: IndexedFile,
  call: CallSite,
  names: ReadonlySet<string>,
): boolean {
  if (call.callSyntax !== 'method' || call.methodName !== 'contains') return false;
  if (!call.receiverSegments || call.receiverSegments.length !== 1) return false;
  if (!names.has(normalizeReceiver(call.receiverSegments[0]!))) return false;
  if (call.parameters.length !== 1) return false;
  const parameter = call.parameters[0]!;
  if (parameter.syntax === 'square') {
    return (
      file.text.slice(parameter.contentRange.start, parameter.contentRange.end) === 'fields'
    );
  }
  if (parameter.syntax === 'round') {
    const value = file.text.slice(parameter.range.start, parameter.range.end).trim();
    return value === 'fields' || value === '"fields"' || value === "'fields'";
  }
  return false;
}

function analyzeMethodBody(
  project: ProjectIndex,
  declaration: ProjectMethodDeclaration,
  paramName: string,
  result: OptionSet,
  resolution: OptionResolutionContext,
  includeDocs: boolean,
): void {
  const file = declaration.file;
  const method = declaration.method;
  const inMethod = (range: Range): boolean =>
    range.start >= method.range.start && range.end <= method.range.end;
  const variables = file.parse.symbols.variables.filter((variable) => inMethod(variable.range));
  const calls = file.parse.symbols.calls.filter((call) => inMethod(call.range));
  const writes = variables.filter((variable) => variable.kind === 'write');
  const outermostWrites = outermostWriteOccurrences(writes);
  const state: MethodAnalysisState = { aliases: new Set(), result };
  let pendingParamFieldsOpen = false;
  const trackedNames = (): Set<string> => new Set([paramName, ...state.aliases]);
  const addKey = (name: string): void => {
    if (!name || name === '$') return;
    if (state.result.keys.has(name)) return;
    state.result.keys.set(name, { name });
  };
  const addLiteralKey = (name: string): void => {
    addKey(name);
    if (name && name !== '$') state.result.literalKeys.add(name);
  };
  const addConsumedKey = (name: string): void => {
    addKey(name);
    if (name && name !== '$') state.result.consumedKeys.add(name);
  };

  const markOpen = (): void => {
    state.result.open = true;
  };

  const maxPasses = Math.max(MAX_ANALYSIS_PASSES, variables.length + 2);
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false;
    const beforeAliases = state.aliases.size;
    const beforeKeys = state.result.keys.size;
    const beforeLiteralKeys = state.result.literalKeys.size;
    const beforeConsumedKeys = state.result.consumedKeys.size;
    const beforeOpen = state.result.open;

    for (const variable of variables) {
      const rawName = variable.rawName;
      const names = trackedNames();
      if (!names.has(rawName)) continue;
      if (variable.propertyChain.length > 0) {
        const key = variable.propertyChain[0]!;
        if (variable.kind === 'write') addLiteralKey(key);
        else addConsumedKey(key);
        continue;
      }
      if (variable.kind !== 'write' && variable.range.end > variable.nameRange.end) {
        markOpen();
      }
    }

    for (const write of outermostWrites) {
      const names = trackedNames();
      const targetName = write.rawName;
      const targetIsTracked =
        names.has(targetName) && write.propertyChain.length === 0;
      const rhsInfo = writeRhsInfo(file, write);
      const rhs = rhsInfo.text;
      const rhsRange = { start: rhsInfo.start, end: rhsInfo.start + rhs.length };
      const rhsClean = textWithoutComments(file, rhsRange);
      if (write.propertyChain.length > 0) {
        if (names.has(targetName)) {
          const key = write.propertyChain[0]!;
          if (write.kind === 'write') addLiteralKey(key);
          else addConsumedKey(key);
        } else if (containsWholeReference(rhsClean, names)) {
          markOpen();
        }
        continue;
      }
      if (targetName === 'self' || targetName === 'this') {
        if (containsWholeReference(rhsClean, names)) markOpen();
        continue;
      }
      const rhsCall = outerCallInRange(calls, write.nameRange.end, write.range.end);
      const rhsTrim = rhsClean.trim();
      const directRef = isWholeVariableReference(rhsTrim, names);
      if (directRef) {
        if (targetName !== paramName && !state.aliases.has(targetName)) {
          state.aliases.add(targetName);
          changed = true;
        }
        continue;
      }
      if (rhsCall && isHashOperation(rhsCall, ['create'])) {
        const argRanges = callParameterRanges(rhsCall);
        const argCleanTexts = argRanges.map((range) =>
          textWithoutComments(file, range).trim(),
        );
        const copyRef = argCleanTexts.length === 1
          ? isWholeVariableReference(argCleanTexts[0]!, names)
          : undefined;
        if (copyRef) {
          if (targetName !== paramName && !state.aliases.has(targetName)) {
            state.aliases.add(targetName);
            changed = true;
          }
          continue;
        }
        const hasParamFields = argCleanTexts.some((text) =>
          isDirectParamFieldsArgument(text, paramName),
        );
        if (hasParamFields) pendingParamFieldsOpen = true;
        if (containsWholeReference(rhsTrim, names) || targetIsTracked) {
          markOpen();
        }
        continue;
      }
      if (rhsCall && isHashOperation(rhsCall, ['union', 'add'])) {
        const argRanges = callParameterRanges(rhsCall);
        const argInfos = argRanges.map((range) => trimmedArgInfo(file, range));
        const argTexts = argInfos.map((info) => info.text);
        let hasTracked = false;
        let hasUnknown = false;
        const literalKeys: string[] = [];
        for (let argIndex = 0; argIndex < argTexts.length; argIndex++) {
          const text = argTexts[argIndex]!;
          const cleanText = textWithoutComments(file, argRanges[argIndex]!).trim();
          if (isDirectParamFieldsArgument(cleanText, paramName)) {
            pendingParamFieldsOpen = true;
            continue;
          }
          if (isWholeVariableReference(cleanText, names)) {
            hasTracked = true;
            continue;
          }
          const argStart = argInfos[argIndex]!.start;
          const keys = literalKeysWithComments(file, text, argStart);
          if (keys.length > 0 && startsWithHashLiteral(file, text, argStart)) {
            literalKeys.push(...keys);
            continue;
          }
          if (containsWholeReference(cleanText, names)) {
            hasUnknown = true;
            continue;
          }
          if (text) hasUnknown = true;
        }
        if (hasTracked || targetIsTracked) {
          if (hasTracked && targetName !== paramName && !state.aliases.has(targetName)) {
            state.aliases.add(targetName);
            changed = true;
          }
          for (const keyName of literalKeys) addLiteralKey(keyName);
          if (hasUnknown) markOpen();
        }
        continue;
      }
      if (startsWithHashLiteral(file, rhs, rhsInfo.start)) {
        if (targetIsTracked) {
          for (const keyName of literalKeysWithComments(file, rhs, rhsInfo.start)) {
            addLiteralKey(keyName);
          }
        }
        continue;
      }
      if (targetName === paramName) {
        markOpen();
        continue;
      }
      if (targetIsTracked) {
        markOpen();
        continue;
      }
      if (containsWholeReference(rhsTrim, names)) markOpen();
    }

    for (const call of calls) {
      const names = trackedNames();
      const trackedReceiver =
        call.callSyntax === 'method' &&
        call.receiverSegments &&
        call.receiverSegments.length >= 1 &&
        names.has(normalizeReceiver(call.receiverSegments[0]!))
          ? call.receiverSegments
          : undefined;
      if (call.methodName === 'foreach') {
        const bodyIndex = call.parameters.findIndex(
          (parameter) => parameter.syntax === 'curly',
        );
        const namesParameters =
          bodyIndex >= 0 ? call.parameters.slice(0, bodyIndex) : call.parameters;
        const overOptions =
          trackedReceiver?.length === 1 ||
          namesParameters.some((parameter) =>
            isWholeVariableReference(
              textWithoutComments(file, parameter.range),
              names,
            ),
          );
        if (overOptions) {
          markOpen();
        } else if (trackedReceiver && trackedReceiver.length > 1) {
          addConsumedKey(normalizeReceiver(trackedReceiver[1]!));
        }
        continue;
      }
      if (trackedReceiver) {
        if (trackedReceiver.length > 1) {
          addConsumedKey(normalizeReceiver(trackedReceiver[1]!));
        } else if (call.methodName === 'contains') {
          if (isFieldsGuardCall(file, call, names)) {
            addConsumedKey('fields');
          } else {
            const argument = callParameterRanges(call)[0];
            const text = argument ? file.text.slice(argument.start, argument.end).trim() : '';
            if (OPTION_KEY_RE.test(text)) {
              addConsumedKey(text);
            } else if (text) {
              markOpen();
            }
          }
        } else if (call.methodName) {
          addConsumedKey(call.methodName);
        }
        continue;
      }
      if (isHashOperation(call, ['create', 'union', 'add'])) {
        const argCleanTexts = callParameterRanges(call).map((range) =>
          textWithoutComments(file, range).trim(),
        );
        if (argCleanTexts.some((text) => isDirectParamFieldsArgument(text, paramName))) {
          pendingParamFieldsOpen = true;
          for (const text of argCleanTexts) {
            if (!isDirectParamFieldsArgument(text, paramName) && containsWholeReference(text, names)) {
              markOpen();
            }
          }
        }
        continue;
      }
      const argumentRanges = callParameterRanges(call);
      for (let index = 0; index < argumentRanges.length; index++) {
        const range = argumentRanges[index]!;
        const text = textWithoutComments(file, range).trim();
        if (isWholeVariableReference(text, names)) {
          transferOptionArgument(
            project,
            file,
            call,
            index,
            state.result,
            resolution,
            includeDocs,
          );
          continue;
        }
        const masked = maskRegularNestedCalls(file, call, range, calls);
        if (containsWholeReference(masked, names)) markOpen();
      }
    }

    if (
      state.aliases.size !== beforeAliases ||
      state.result.keys.size !== beforeKeys ||
      state.result.literalKeys.size !== beforeLiteralKeys ||
      state.result.consumedKeys.size !== beforeConsumedKeys ||
      state.result.open !== beforeOpen
    ) {
      changed = true;
    }
    if (!changed) break;
  }
  if (pendingParamFieldsOpen) {
    const finalNames = trackedNames();
    const guarded = calls.some((call) => isFieldsGuardCall(file, call, finalNames));
    if (!guarded) state.result.open = true;
  }
  for (const key of commentedOptionKeys(file, method, trackedNames())) {
    state.result.commentedKeys.add(key);
  }
}

function resolveCatalogCall(
  project: ProjectIndex,
  call: CallSite,
  resolved: { catalogClass?: string; catalogMethod?: string },
): ReturnType<typeof findCatalogMethod> | undefined {
  if (resolved.catalogClass && resolved.catalogMethod) {
    const found = findCatalogMethod(
      project.getSnapshot(),
      resolved.catalogClass,
      resolved.catalogMethod,
    );
    if (found) return found;
  }
  if (
    call.callSyntax === 'method' &&
    !call.staticField &&
    call.receiverSegments &&
    call.receiverSegments.length === 1
  ) {
    const candidate = normalizeReceiver(call.receiverSegments[0]!);
    if (candidate && candidate !== 'self' && candidate !== 'this') {
      const found = findCatalogMethod(project.getSnapshot(), candidate, call.methodName);
      if (found) return found;
    }
  }
  return undefined;
}

function maskRegularNestedCalls(
  file: IndexedFile,
  call: CallSite,
  range: Range,
  calls: CallSite[],
): string {
  const text = file.text.slice(range.start, range.end);
  const characters = text.split('');
  for (const nested of calls) {
    if (nested === call || isHashOperation(nested, ['create', 'union', 'add'])) continue;
    const start = Math.max(nested.range.start, range.start);
    const end = Math.min(nested.range.end, range.end);
    if (end <= start) continue;
    for (let index = start - range.start; index < end - range.start; index++) {
      characters[index] = ' ';
    }
  }
  return characters.join('');
}

function mergeCallTargetOptions(
  project: ProjectIndex,
  file: IndexedFile,
  call: CallSite,
  argIndex: number,
  resolution: OptionResolutionContext,
  result: OptionSet,
  openOnUnresolved: boolean,
  includeDocs: boolean,
): void {
  const resolved = project.resolveCall(file, call);
  if (resolved.projectDeclarations.length > 0) {
    for (const target of resolved.projectDeclarations) {
      const parameter = target.method.parameters[argIndex];
      if (!parameter || !isOptionParameter(project, target, argIndex)) {
        if (openOnUnresolved) result.open = true;
        continue;
      }
      mergeOptionSet(
        result,
        resolveOptionSetInternal(project, target, argIndex, resolution, includeDocs),
      );
    }
    return;
  }
  const found = resolveCatalogCall(project, call, resolved);
  if (found) {
    if (isCatalogOptionArgument(found.method, argIndex)) {
      mergeCatalogOptionSet(result, found.method);
    } else if (openOnUnresolved) {
      result.open = true;
    }
    return;
  }
  if (openOnUnresolved) result.open = true;
}

function transferOptionArgument(
  project: ProjectIndex,
  file: IndexedFile,
  call: CallSite,
  argIndex: number,
  result: OptionSet,
  resolution: OptionResolutionContext,
  includeDocs: boolean,
): void {
  mergeCallTargetOptions(
    project,
    file,
    call,
    argIndex,
    resolution,
    result,
    true,
    includeDocs,
  );
}

function callSiteTargetOptions(
  project: ProjectIndex,
  file: IndexedFile,
  call: CallSite,
  argIndex: number,
  resolution: OptionResolutionContext,
): OptionSet {
  const result = emptyOptionSet();
  mergeCallTargetOptions(project, file, call, argIndex, resolution, result, false, true);
  return result;
}

export interface CallOptionModel {
  applicable: boolean;
  options: OptionSet;
  explicitContract: boolean;
  /** Префикс ключей опций: имя параметра-хеша с точкой или `$.` для встроенных методов. */
  optionPrefix: string;
}

export function resolveCallOptionModel(
  project: ProjectIndex,
  file: IndexedFile,
  call: CallSite,
  argIndex: number,
): CallOptionModel {
  const options = emptyOptionSet();
  let applicable = false;
  let explicitContract = true;
  let optionPrefix: string | undefined;
  const resolution: OptionResolutionContext = {
    visiting: new Set(),
    memo: new Map(),
  };
  const resolved = project.resolveCall(file, call);
  if (resolved.projectDeclarations.length > 0) {
    for (const target of resolved.projectDeclarations) {
      if (!target.method.parameters[argIndex]) {
        explicitContract = false;
        continue;
      }
      if (!isOptionParameter(project, target, argIndex)) {
        explicitContract = false;
        continue;
      }
      applicable = true;
      // При нескольких декларациях префикс задаёт первая применимая.
      optionPrefix ??= `${target.method.parameters[argIndex]!.name}.`;
      const targetOptions = resolveOptionSetInternal(
        project,
        target,
        argIndex,
        resolution,
        false,
      );
      mergeOptionSet(options, targetOptions);
      for (const key of targetOptions.commentedKeys) options.commentedKeys.add(key);
    }
  } else {
    const found = resolveCatalogCall(project, call, resolved);
    if (found && isCatalogOptionArgument(found.method, argIndex)) {
      applicable = true;
      optionPrefix = '$.';
      mergeCatalogOptionSet(options, found.method);
      explicitContract = found.method.optionsOpen === false;
    } else {
      explicitContract = false;
    }
  }
  return {
    applicable,
    options,
    explicitContract: applicable && explicitContract && !options.open,
    optionPrefix: optionPrefix ?? '$.',
  };
}

interface LocalHashState {
  keys: Set<string>;
  literalKeys: Set<string>;
  consumedKeys: Set<string>;
  open: boolean;
  touched: boolean;
}

const LOCAL_HASH_CONTROL_FLOW = new Set([
  'if',
  'ifdef',
  'ifndef',
  'foreach',
  'for',
  'while',
  'switch',
  'case',
  'try',
]);

function hasDynamicLocalKeyAccess(
  file: IndexedFile,
  variable: { rawName: string; range: Range; propertyChain: string[] },
): boolean {
  if (variable.propertyChain.some((key) => key.startsWith('$'))) return true;
  const slice = file.text.slice(variable.range.start, variable.range.end);
  const simplePrefix = `$${variable.rawName}`;
  const bracedPrefix = `\${${variable.rawName}`;
  let rest: string;
  if (slice.startsWith(simplePrefix)) rest = slice.slice(simplePrefix.length);
  else if (slice.startsWith(bracedPrefix)) rest = slice.slice(bracedPrefix.length);
  else return false;
  return rest.startsWith('.$') || rest.startsWith('.(') || rest.startsWith('.[');
}

function variableReferenceName(text: string): string | undefined {
  return parseSimpleVariableName(text);
}

function textWithoutComments(file: IndexedFile, range: Range): string {
  const comments = commentRangesIn(file, range);
  if (comments.length === 0) return file.text.slice(range.start, range.end);
  let result = '';
  let cursor = range.start;
  for (const comment of comments) {
    result += file.text.slice(cursor, comment.start);
    result += ' ';
    cursor = comment.end;
  }
  result += file.text.slice(cursor, range.end);
  return result;
}

function variableReferenceNameInRange(
  file: IndexedFile,
  range: Range,
): string | undefined {
  return variableReferenceName(textWithoutComments(file, range));
}

export function simpleVariableNameInRange(
  file: IndexedFile,
  range: Range,
): string | undefined {
  return parseSimpleVariableName(textWithoutComments(file, range));
}

export function parameterSimpleVariableName(
  file: IndexedFile,
  parameter: CallParameter,
): string | undefined {
  if (parameter.syntax === 'curly') return undefined;
  return simpleVariableNameInRange(file, parameter.range);
}

interface LocalHashPolicy {
  variables: VariableOccurrence[];
  calls: CallSite[];
  eventOffsets: number[];
  controlFlowCovers: (range: Range) => boolean;
  enclosingControlFlowEnd: (offset: number) => number | undefined;
  callReceivesVariable: (call: CallSite, variableName: string) => boolean;
}

const localHashPolicyByMethod = new WeakMap<MethodDeclaration, LocalHashPolicy>();

function localHashPolicy(file: IndexedFile, method: MethodDeclaration): LocalHashPolicy {
  const cached = localHashPolicyByMethod.get(method);
  if (cached) return cached;
  const inMethod = (start: number, end: number): boolean =>
    start >= method.range.start && end <= method.range.end;
  const variables = file.parse.symbols.variables.filter((variable) =>
    inMethod(variable.range.start, variable.range.end),
  );
  const calls = file.parse.symbols.calls.filter((call) =>
    inMethod(call.range.start, call.range.end),
  );
  const controlFlowCalls = calls.filter((call) =>
    LOCAL_HASH_CONTROL_FLOW.has(call.methodName),
  );
  const coverageCache = new Map<string, boolean>();
  const controlFlowCovers = (range: Range): boolean => {
    const key = `${range.start}:${range.end}`;
    let covered = coverageCache.get(key);
    if (covered === undefined) {
      covered = controlFlowCalls.some(
        (call) => call.range.start <= range.start && call.range.end >= range.end,
      );
      coverageCache.set(key, covered);
    }
    return covered;
  };
  const callParameterNames = new Map<CallSite, string[]>();
  for (const call of calls) {
    const names: string[] = [];
    for (const parameter of call.parameters) {
      if (isRenderHashArgument(call, parameter.index)) continue;
      const name = parameterSimpleVariableName(file, parameter);
      if (name) names.push(name);
    }
    callParameterNames.set(call, names);
  }
  const callReceivesVariable = (call: CallSite, variableName: string): boolean =>
    callParameterNames.get(call)?.includes(variableName) ?? false;
  const localNames = new Set<string>();
  const events = new Set<number>();
  for (const variable of variables) {
    if (
      variable.kind === 'write' &&
      variable.propertyChain.length === 0 &&
      variable.rawName !== 'self' &&
      variable.rawName !== 'this'
    ) {
      localNames.add(variable.rawName);
      events.add(variable.range.end);
    }
  }
  for (const variable of variables) {
    if (!localNames.has(variable.rawName)) continue;
    if (
      variable.propertyChain.length > 0 ||
      hasDynamicLocalKeyAccess(file, variable)
    ) {
      events.add(variable.range.end);
    }
  }
  for (const call of calls) {
    const names = callParameterNames.get(call) ?? [];
    if (
      LOCAL_HASH_CONTROL_FLOW.has(call.methodName) &&
      names.some((name) => localNames.has(name))
    ) {
      events.add(call.range.end);
    }
  }
  const policy: LocalHashPolicy = {
    variables,
    calls,
    eventOffsets: [...events].sort((left, right) => left - right),
    controlFlowCovers,
    enclosingControlFlowEnd: (() => {
      const cache = new Map<number, number | undefined>();
      return (offset: number) => {
        if (cache.has(offset)) return cache.get(offset);
        let end: number | undefined;
        for (const call of controlFlowCalls) {
          if (call.range.start <= offset && call.range.end >= offset) {
            end = end === undefined ? call.range.end : Math.max(end, call.range.end);
          }
        }
        cache.set(offset, end);
        return end;
      };
    })(),
    callReceivesVariable,
  };
  localHashPolicyByMethod.set(method, policy);
  return policy;
}

function computeLocalHashKeys(
  project: ProjectIndex,
  file: IndexedFile,
  method: MethodDeclaration,
  offset?: number,
): Map<string, OptionSet> {
  const policy = localHashPolicy(file, method);
  const variables = policy.variables.filter(
    (variable) => offset === undefined || variable.range.start < offset,
  );
  const allVariables = policy.variables;
  const calls = policy.calls.filter(
    (call) => offset === undefined || call.range.start < offset,
  );
  const writes = variables.filter(
    (variable) =>
      variable.kind === 'write' &&
      variable.propertyChain.length === 0 &&
      variable.rawName !== 'self' &&
      variable.rawName !== 'this',
  );
  const outermostWrites = outermostWriteOccurrences(writes);
  const localNames = new Set(writes.map((write) => write.rawName));
  const states = new Map<string, LocalHashState>();
  const stateFor = (name: string): LocalHashState => {
    let state = states.get(name);
    if (!state) {
      state = {
        keys: new Set(),
        literalKeys: new Set(),
        consumedKeys: new Set(),
        open: false,
        touched: false,
      };
      states.set(name, state);
    }
    return state;
  };
  const resolution: OptionResolutionContext = {
    visiting: new Set(),
    memo: new Map(),
  };
  const declaration: ProjectMethodDeclaration = { file, method };
  const parameterState = (name: string): OptionSet | undefined => {
    const paramIndex = method.parameters.findIndex((parameter) => parameter.name === name);
    if (paramIndex < 0) return undefined;
    if (!isOptionParameter(project, declaration, paramIndex)) return undefined;
    return resolveOptionSetInternal(project, declaration, paramIndex, resolution);
  };
  const addKeysFromLiteral = (
    state: LocalHashState,
    rhs: string,
    start?: number,
  ): void => {
    const commentRanges =
      start === undefined
        ? []
        : commentRangesIn(file, { start, end: start + rhs.length });
    for (const entry of scanTopLevelHashKeys(rhs, start ?? 0, commentRanges)) {
      state.keys.add(entry.key);
      state.literalKeys.add(entry.key);
    }
    state.touched = true;
  };
  for (let pass = 0; pass < MAX_ANALYSIS_PASSES; pass++) {
    let changed = false;
    for (const write of outermostWrites) {
      const target = write.rawName;
      if (!target) continue;
      const state = stateFor(target);
      const beforeKeys = state.keys.size;
      const beforeLiteralKeys = state.literalKeys.size;
      const beforeConsumedKeys = state.consumedKeys.size;
      const beforeOpen = state.open;
      const beforeTouched = state.touched;
      const rhsInfo = writeRhsInfo(file, write);
      const rhsRange = { start: rhsInfo.start, end: rhsInfo.start + rhsInfo.text.length };
      const copyFrom = (sourceName: string): boolean => {
        const sourceLocal = localNames.has(sourceName) ? states.get(sourceName) : undefined;
        if (sourceLocal) {
          if (!sourceLocal.touched) return false;
          for (const key of sourceLocal.keys) state.keys.add(key);
          for (const key of sourceLocal.literalKeys) state.literalKeys.add(key);
          for (const key of sourceLocal.consumedKeys) state.consumedKeys.add(key);
          if (sourceLocal.open) state.open = true;
          state.touched = true;
          return true;
        }
        const parameter = parameterState(sourceName);
        if (!parameter) return false;
        for (const key of parameter.keys.keys()) state.keys.add(key);
        for (const key of parameter.literalKeys) state.literalKeys.add(key);
        for (const key of parameter.consumedKeys) state.consumedKeys.add(key);
        if (parameter.open) state.open = true;
        state.touched = true;
        return true;
      };
      const directVar = variableReferenceNameInRange(file, rhsRange);
      if (directVar) {
        if (!copyFrom(directVar)) {
          if (localNames.has(directVar)) changed = true;
          else {
            state.open = true;
            state.touched = true;
          }
        }
      } else {
        const rhsCall = outerCallInRange(calls, write.nameRange.end, write.range.end);
        if (rhsCall && isHashOperation(rhsCall, ['create'])) {
          const argRanges = callParameterRanges(rhsCall);
          const argInfos = argRanges.map((range) => trimmedArgInfo(file, range));
          const argTexts = argInfos.map((info) => info.text);
          const firstSource =
            argRanges.length === 1
              ? variableReferenceNameInRange(file, argRanges[0]!)
              : undefined;
          if (argTexts.length === 0 || (argTexts.length === 1 && argTexts[0] === '')) {
            state.touched = true;
          } else if (argTexts.length === 1 && firstSource) {
            if (!copyFrom(firstSource)) {
              state.open = true;
              state.touched = true;
            }
          } else if (
            argTexts.length === 1 &&
            startsWithHashLiteral(file, argTexts[0]!, argInfos[0]!.start)
          ) {
            addKeysFromLiteral(state, argTexts[0]!, argInfos[0]!.start);
          } else {
            state.open = true;
            state.touched = true;
          }
        } else if (rhsCall && isHashOperation(rhsCall, ['union', 'add'])) {
          const argRanges = callParameterRanges(rhsCall);
          const argInfos = argRanges.map((range) => trimmedArgInfo(file, range));
          state.touched = true;
          for (let argIndex = 0; argIndex < argInfos.length; argIndex++) {
            const info = argInfos[argIndex]!;
            const sourceName = variableReferenceNameInRange(file, argRanges[argIndex]!);
            if (sourceName) {
              if (!copyFrom(sourceName)) state.open = true;
            } else if (startsWithHashLiteral(file, info.text, info.start)) {
              addKeysFromLiteral(state, info.text, info.start);
            } else if (info.text) {
              state.open = true;
            }
          }
        } else if (startsWithHashLiteral(file, rhsInfo.text, rhsInfo.start)) {
          addKeysFromLiteral(state, rhsInfo.text, rhsInfo.start);
        } else {
          state.open = true;
          state.touched = true;
        }
      }
      if (
        state.keys.size !== beforeKeys ||
        state.literalKeys.size !== beforeLiteralKeys ||
        state.consumedKeys.size !== beforeConsumedKeys ||
        state.open !== beforeOpen ||
        state.touched !== beforeTouched
      ) {
        changed = true;
      }
    }
    for (const variable of allVariables) {
      if (variable.propertyChain.length === 0) continue;
      if (
        offset !== undefined &&
        variable.kind === 'write' &&
        variable.range.start >= offset
      ) {
        continue;
      }
      const state = states.get(variable.rawName);
      if (!state || !state.touched) continue;
      const key = variable.propertyChain[0]!;
      const before = state.keys.size;
      const beforeLiteral = state.literalKeys.size;
      const beforeConsumed = state.consumedKeys.size;
      state.keys.add(key);
      if (variable.kind === 'write') state.literalKeys.add(key);
      else state.consumedKeys.add(key);
      if (
        state.keys.size !== before ||
        state.literalKeys.size !== beforeLiteral ||
        state.consumedKeys.size !== beforeConsumed
      ) {
        changed = true;
      }
    }
    if (!changed) break;
  }
  for (const [name, state] of states) {
    if (!state.touched) continue;
    let open = false;
    for (const write of outermostWrites) {
      if (write.rawName !== name) continue;
      if (
        hasDynamicLocalKeyAccess(file, write) ||
        policy.controlFlowCovers(write.range)
      ) {
        open = true;
      }
    }
    for (const variable of variables) {
      if (variable.rawName !== name) continue;
      if (hasDynamicLocalKeyAccess(file, variable)) open = true;
      if (
        variable.propertyChain.length > 0 &&
        policy.controlFlowCovers(variable.range)
      ) {
        open = true;
      }
    }
    for (const call of calls) {
      if (
        policy.callReceivesVariable(call, name) &&
        LOCAL_HASH_CONTROL_FLOW.has(call.methodName)
      ) {
        open = true;
      }
    }
    if (open) state.open = true;
  }
  const localDocs = methodOptionDocs(file, method);
  const result = new Map<string, OptionSet>();
  for (const [name, state] of states) {
    if (!state.touched) continue;
    const documentedKeys = localDocs.get(name);
    if (documentedKeys) {
      for (const key of documentedKeys.keys()) state.consumedKeys.add(key);
    }
    const keys = new Map<string, OptionKeyInfo>();
    for (const key of state.keys) keys.set(key, { name: key });
    result.set(name, {
      keys,
      open: state.open,
      literalKeys: state.literalKeys,
      consumedKeys: state.consumedKeys,
      commentedKeys: new Set(),
    });
  }
  return result;
}

export function localHashStateOffset(
  file: IndexedFile,
  method: MethodDeclaration,
  offset: number,
): number {
  const policy = localHashPolicy(file, method);
  const events = policy.eventOffsets;
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid]! <= offset) lo = mid + 1;
    else hi = mid;
  }
  const stateOffset = lo === 0 ? method.range.start + 1 : events[lo - 1]!;
  const controlFlowEnd = policy.enclosingControlFlowEnd(offset);
  return controlFlowEnd === undefined
    ? stateOffset
    : Math.max(stateOffset, controlFlowEnd);
}

export function resolveLocalVariableHashKeys(
  project: ProjectIndex,
  file: IndexedFile,
  method: MethodDeclaration,
  offset?: number,
): Map<string, OptionSet> {
  return computeLocalHashKeys(project, file, method, offset);
}

export function resolveVariableHashKeys(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  variableName: string,
): OptionSet | undefined {
  const method = file.parse.enclosingMethod(offset);
  if (!method) return undefined;
  const declaration: ProjectMethodDeclaration = { file, method };
  const paramIndex = method.parameters.findIndex((parameter) => parameter.name === variableName);
  if (paramIndex >= 0) {
    if (!isOptionParameter(project, declaration, paramIndex)) return undefined;
    return resolveOptionSetInternal(project, declaration, paramIndex, {
      visiting: new Set(),
      memo: new Map(),
    });
  }
  return computeLocalHashKeys(project, file, method, offset).get(variableName);
}

export interface CallSiteOptionHit {
  call: CallSite;
  argIndex: number;
  range: Range;
}

export function findCallSiteOptionHit(
  file: IndexedFile,
  offset: number,
): CallSiteOptionHit | undefined {
  let best: CallSiteOptionHit | undefined;
  for (const call of file.parse.symbols.calls) {
    if (!call.methodName || offset < call.range.start || offset > call.range.end) continue;
    const ranges = callParameterRanges(call);
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index]!;
      if (offset < range.start || offset > range.end) continue;
      const span = range.end - range.start;
      if (!best || span < best.range.end - best.range.start) {
        best = { call, argIndex: index, range };
      }
    }
  }
  return best;
}

export function nestedHashDepthAt(file: IndexedFile, hit: CallSiteOptionHit, offset: number): number {
  const text = file.text.slice(hit.range.start, Math.max(hit.range.start, offset));
  let depth = 0;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '^') {
      i++;
      continue;
    }
    if (ch === '[' || ch === '(' || ch === '{') depth++;
    else if (ch === ']' || ch === ')' || ch === '}') depth = Math.max(0, depth - 1);
  }
  return depth;
}

export function callSiteOptionItems(
  project: ProjectIndex,
  file: IndexedFile,
  hit: CallSiteOptionHit,
): CompletionItem[] {
  const resolution: OptionResolutionContext = {
    visiting: new Set(),
    memo: new Map(),
  };
  const options = callSiteTargetOptions(
    project,
    file,
    hit.call,
    hit.argIndex,
    resolution,
  );
  return optionKeyItems(options);
}

export function bodyOptionItems(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  paramName: string,
): CompletionItem[] | undefined {
  const method = file.parse.enclosingMethod(offset);
  if (!method) return undefined;
  const paramIndex = method.parameters.findIndex((parameter) => parameter.name === paramName);
  if (paramIndex < 0) return undefined;
  const declaration: ProjectMethodDeclaration = { file, method };
  if (!isOptionParameter(project, declaration, paramIndex)) return undefined;
  const options = resolveOptionSetInternal(project, declaration, paramIndex, {
    visiting: new Set(),
    memo: new Map(),
  });
  return optionKeyItems(options);
}
