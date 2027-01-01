import {
  CallSite,
  CstChild,
  CstNode,
  ParseResult,
  Range,
  StaticFieldOccurrence,
  VariableOccurrence,
} from '@parser3-apus/parser';
import type { IndexedFile } from './project';

export interface DeadCodeItem {
  range: Range;
  message: string;
}

const EXIT_METHODS = new Set(['return', 'throw', 'break', 'continue']);
const IGNORED_NODE_TYPES = new Set([
  'Directive',
  'TemplateDirective',
  'ClassDeclaration',
  'MethodDeclaration',
  'ParameterList',
]);
const IGNORED_TOKEN_KINDS = new Set([
  'whitespace',
  'newline',
  'comment',
  'directive',
  'directive-value',
  'html-comment',
]);
const EXEMPT_LOCAL_NAMES = new Set([
  'self',
  'this',
  'aThis',
  'result',
  'date',
  'status',
  'form',
  'cookie',
  'request',
  'response',
  'env',
  'session',
  'caller',
  '_',
  'match',
  'exception',
  'void',
  'CLASS_NAME',
  'CLASS_PATH',
  'MAIN',
  'GLOBALS',
  'core',
  'CSQL',
]);

function childStart(child: CstChild): number {
  return child.token ? child.token.start : child.node!.start;
}

function childEnd(child: CstChild): number {
  return child.token ? child.token.end : child.node!.end;
}

function firstRangeStartingAtOrAfter<T extends { range: Range }>(
  items: readonly T[],
  offset: number,
): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (items[middle]!.range.start < offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

function tokensWithin(
  tokens: readonly { start: number; end: number }[],
  range: Range,
): number {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (tokens[middle]!.end <= range.start) low = middle + 1;
    else high = middle;
  }
  return low;
}

function remRanges(parsed: ParseResult): Range[] {
  const sorted = parsed.symbols.calls
    .filter((call) => call.isRem)
    .map((call) => ({ start: call.range.start, end: call.range.end }))
    .sort((left, right) => left.start - right.start);
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push(range);
    }
  }
  return merged;
}

function insideRem(range: Range, rems: readonly Range[]): boolean {
  let low = 0;
  let high = rems.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rems[middle]!.start <= range.start) low = middle + 1;
    else high = middle;
  }
  const candidate = rems[low - 1];
  return !!candidate && range.end <= candidate.end;
}

function methodContaining<T extends { range: Range }>(
  methods: readonly T[],
  offset: number,
): T | undefined {
  let low = 0;
  let high = methods.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (methods[middle]!.range.start <= offset) low = middle + 1;
    else high = middle;
  }
  const candidate = methods[low - 1];
  return candidate && offset < candidate.range.end ? candidate : undefined;
}

function hasDynamicSegment(slice: string): boolean {
  let quote: string | undefined;
  for (let index = 0; index < slice.length; index++) {
    const ch = slice[index]!;
    if (quote) {
      if (ch === '^' || ch === '\\') {
        index++;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (
      ch === '.' &&
      (slice[index + 1] === '[' || slice[index + 1] === '(' || slice[index + 1] === '$')
    ) {
      return true;
    }
  }
  return false;
}

function isIgnoredChild(child: CstChild, text: string): boolean {
  if (child.token) {
    if (IGNORED_TOKEN_KINDS.has(child.token.kind)) return true;
    if (child.token.kind === 'text' && /^[\s;]*$/.test(child.token.text)) return true;
    if (child.token.kind === 'punctuation' && child.token.text === ';') return true;
    return false;
  }
  const node = child.node;
  if (!node) return true;
  if (IGNORED_NODE_TYPES.has(node.type)) return true;
  const slice = text.slice(node.start, node.end);
  return slice.trim() === '';
}

function directItems(
  children: readonly CstChild[],
  start: number,
  end: number,
): CstChild[] {
  return children.filter(
    (child) => childStart(child) >= start && childEnd(child) <= end,
  );
}

function unconditionalExit(
  file: IndexedFile,
  call: CallSite | undefined,
): string | undefined {
  if (!call) return undefined;
  if (call.callSyntax !== 'main' || call.receiverKind !== 'main') return undefined;
  if (!EXIT_METHODS.has(call.methodName)) return undefined;
  if (call.methodName === 'break' || call.methodName === 'continue') {
    const hasCondition = call.parameters.some(
      (parameter) =>
        file.text.slice(parameter.range.start, parameter.range.end).trim() !== '',
    );
    if (hasCondition) return undefined;
  }
  return call.methodName;
}

interface UnreachableBlock {
  children: CstChild[];
  start: number;
  end: number;
}

function methodHeaderEnd(method: {
  nameRange: Range;
  parametersRange?: Range;
  localsRange?: Range;
  headerCommentRange?: Range;
}): number {
  return Math.max(
    method.nameRange.end,
    method.parametersRange?.end ?? 0,
    method.localsRange?.end ?? 0,
    method.headerCommentRange?.end ?? 0,
  );
}

function collectUnreachableBlocks(
  file: IndexedFile,
  parsed: ParseResult,
): UnreachableBlock[] {
  const blocks: UnreachableBlock[] = [];
  const seen = new Set<string>();
  const addBlock = (children: readonly CstChild[], start: number, end: number): void => {
    const key = `${start}:${end}`;
    if (seen.has(key)) return;
    seen.add(key);
    blocks.push({ children: directItems(children, start, end), start, end });
  };
  const methodsByStart = new Map<number, (typeof parsed.symbols.methods)[number]>();
  for (const method of parsed.symbols.methods) methodsByStart.set(method.range.start, method);
  const implicitMain = parsed.symbols.methods.find((method) => method.implicitMain);
  const cstMethodStarts = new Set<number>();

  const rems = remRanges(parsed);
  const visit = (node: CstNode): void => {
    if (insideRem(node, rems)) return;
    if (node.type === 'MethodDeclaration') {
      const method = methodsByStart.get(node.start);
      if (method) {
        cstMethodStarts.add(method.range.start);
        addBlock(node.children, methodHeaderEnd(method), node.end);
      }
    } else if (
      (node.type === 'ArgumentGroup' && node.detail?.syntax === 'curly') ||
      node.type === 'CurlyConstructor' ||
      node.type === 'CodeBlock'
    ) {
      if (
        file.text[node.start] === '{' &&
        file.text[node.end - 1] === '}'
      ) {
        addBlock(node.children, node.start + 1, node.end - 1);
      }
    }
    for (const child of node.children) {
      if (child.node) visit(child.node);
    }
  };
  visit(parsed.root);
  if (implicitMain && !cstMethodStarts.has(implicitMain.range.start)) {
    addBlock(
      parsed.root.children,
      implicitMain.range.start,
      implicitMain.range.end,
    );
  } else if (parsed.isTemplate && !implicitMain) {
    addBlock(parsed.root.children, 0, file.text.length);
  }
  return blocks;
}

export function unreachableCodeDiagnostics(file: IndexedFile): DeadCodeItem[] {
  const parsed = file.parse;
  const callsByNode = new Map<CstNode, CallSite>();
  const callsByRange = new Map<string, CallSite>();
  for (const call of parsed.symbols.calls) {
    callsByNode.set(call.node, call);
    callsByRange.set(`${call.range.start}:${call.range.end}`, call);
  }
  const items: DeadCodeItem[] = [];
  for (const block of collectUnreachableBlocks(file, parsed)) {
    const ordered = [...block.children].sort(
      (left, right) => childStart(left) - childStart(right),
    );
    let exitIndex = -1;
    let exitMethod: string | undefined;
    let exitEnd = 0;
    for (let index = 0; index < ordered.length; index++) {
      const child = ordered[index]!;
      if (!child.node || child.node.type !== 'CallExpression') continue;
      const call =
        callsByNode.get(child.node) ??
        callsByRange.get(`${child.node.start}:${child.node.end}`);
      const exit = unconditionalExit(file, call);
      if (exit) {
        exitIndex = index;
        exitMethod = exit;
        exitEnd = child.node.end;
        break;
      }
    }
    if (exitIndex < 0 || !exitMethod) continue;
    const isRemChild = (child: CstChild): boolean => {
      if (!child.node || child.node.type !== 'CallExpression') return false;
      const call =
        callsByNode.get(child.node) ??
        callsByRange.get(`${child.node.start}:${child.node.end}`);
      return call?.isRem === true;
    };
    const codeAfter = ordered
      .slice(exitIndex + 1)
      .filter(
        (child) =>
          childStart(child) >= exitEnd &&
          !isRemChild(child) &&
          !isIgnoredChild(child, file.text),
      );
    if (codeAfter.length === 0) continue;
    const firstChild = codeAfter[0]!;
    const firstEnd = childEnd(firstChild);
    let start = childStart(firstChild);
    while (start < firstEnd && /\s/.test(file.text[start]!)) start++;
    let end = childEnd(codeAfter[codeAfter.length - 1]!);
    while (end > start && /\s/.test(file.text[end - 1]!)) end--;
    if (end <= start) continue;
    items.push({
      range: { start, end },
      message: `Код после ^${exitMethod} не\u00a0выполнится: удалите его или измените ранний выход`,
    });
  }
  return items.sort((left, right) => left.range.start - right.range.start);
}

function writeRhsRange(
  text: string,
  occurrence: VariableOccurrence,
): Range | undefined {
  const raw = text.slice(occurrence.nameRange.end, occurrence.range.end).trim();
  if (!raw) return undefined;
  const leading = text.slice(occurrence.nameRange.end, occurrence.range.end);
  const startOffset =
    occurrence.nameRange.end + (leading.length - leading.trimStart().length);
  const pairs: Record<string, string> = { '[': ']', '(': ')', '{': '}' };
  const close = pairs[raw[0]!];
  if (close && raw.endsWith(close)) {
    return { start: startOffset + 1, end: startOffset + raw.length - 1 };
  }
  return { start: startOffset, end: startOffset + raw.length };
}

function hasUnquotedCodeMarker(slice: string): boolean {
  let quote: string | undefined;
  for (let index = 0; index < slice.length; index++) {
    const ch = slice[index]!;
    if (quote) {
      if (ch === '^' || ch === '\\') {
        index++;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{' || ch === '}') return true;
    if ((ch === '+' || ch === '-') && slice[index + 1] === ch) return true;
  }
  return false;
}

function isPureWrite(
  file: IndexedFile,
  occurrence: VariableOccurrence,
  variables: readonly VariableOccurrence[],
  calls: readonly CallSite[],
  staticFields: readonly StaticFieldOccurrence[],
): boolean {
  const rhsRange = writeRhsRange(file.text, occurrence);
  if (!rhsRange) return false;
  if (
    hasUnquotedCodeMarker(
      file.text.slice(occurrence.nameRange.end, occurrence.range.end),
    )
  ) {
    return false;
  }
  for (
    let index = firstRangeStartingAtOrAfter(calls, rhsRange.start);
    index < calls.length;
    index++
  ) {
    const call = calls[index]!;
    if (call.range.start >= rhsRange.end) break;
    if (call.range.end <= rhsRange.end) return false;
  }
  for (
    let index = firstRangeStartingAtOrAfter(variables, rhsRange.start);
    index < variables.length;
    index++
  ) {
    const nested = variables[index]!;
    if (nested.range.start >= rhsRange.end) break;
    if (nested === occurrence || nested.kind !== 'write') continue;
    if (nested.range.end <= rhsRange.end) return false;
  }
  for (
    let index = firstRangeStartingAtOrAfter(staticFields, rhsRange.start);
    index < staticFields.length;
    index++
  ) {
    const field = staticFields[index]!;
    if (field.range.start >= rhsRange.end) break;
    if (field.kind === 'write' && field.range.end <= rhsRange.end) return false;
  }
  return true;
}

function dynamicAccessSilences(
  parsed: ParseResult,
  variables: readonly VariableOccurrence[],
  calls: readonly CallSite[],
  tokenStart: number,
  tokenEnd: number,
  tokenInScope: (token: { start: number; end: number }) => boolean,
  rems: readonly Range[],
): boolean {
  const dynamicSegment = (segment: string | undefined): boolean =>
    !!segment && (segment.startsWith('$') || segment.startsWith('[') || segment.startsWith('('));
  for (const call of calls) {
    if (
      call.callSyntax === 'main' &&
      call.receiverKind === 'main' &&
      (call.methodName === 'process' || call.methodName === 'eval')
    ) {
      return true;
    }
    if (call.className === 'reflection' || call.receiverName === 'reflection') {
      return true;
    }
    if (
      call.receiverName === 'caller' &&
      (call.methodName.startsWith('[') || call.methodName.includes('$'))
    ) {
      return true;
    }
    if (
      dynamicSegment(call.methodName) ||
      dynamicSegment(call.receiverName) ||
      call.receiverSegments?.some(dynamicSegment)
    ) {
      return true;
    }
  }
  for (let index = tokenStart; index < parsed.tokens.length; index++) {
    const token = parsed.tokens[index]!;
    if (token.start >= tokenEnd) break;
    if (!tokenInScope(token) || insideRem(token, rems)) continue;
    if (token.kind !== 'punctuation' || token.text !== '$') continue;
    const next = parsed.tokens[index + 1];
    if (!next || next.start !== token.end) continue;
    if (!tokenInScope(next) || insideRem(next, rems)) continue;
    if (next.text === '[' || next.text === '(' || next.text === '$') return true;
  }
  for (const occurrence of variables) {
    if (occurrence.dynamicSegment) return true;
    if (occurrence.propertyChain.some((key) => key.startsWith('$'))) return true;
    const afterName = parsed.text.slice(occurrence.nameRange.end, occurrence.range.end);
    if (hasDynamicSegment(afterName)) return true;
  }
  return false;
}

function collectUnusedLocalScope(
  file: IndexedFile,
  variables: readonly VariableOccurrence[],
  calls: readonly CallSite[],
  staticFields: readonly StaticFieldOccurrence[],
  allVarsLocal: boolean,
  declared: ReadonlyMap<string, Range>,
  parameters: ReadonlySet<string>,
  tokenStart: number,
  tokenEnd: number,
  tokenInScope: (token: { start: number; end: number }) => boolean,
  rems: readonly Range[],
): DeadCodeItem[] {
  const parsed = file.parse;
  if (
    dynamicAccessSilences(
      parsed,
      variables,
      calls,
      tokenStart,
      tokenEnd,
      tokenInScope,
      rems,
    )
  ) {
    return [];
  }
  const readNames = new Set<string>();
  const pureWrites = new Map<string, Range>();
  const propertyUsage = new Set<string>();
  for (const variable of variables) {
    if (variable.kind === 'read') {
      readNames.add(variable.rawName);
    } else if (variable.kind === 'write' && variable.propertyChain.length > 0) {
      propertyUsage.add(variable.rawName);
    }
  }
  for (const call of calls) {
    const firstReceiver = call.receiverSegments?.[0] ?? call.receiverName;
    if (firstReceiver && !firstReceiver.startsWith('$')) {
      readNames.add(firstReceiver);
    }
  }
  for (const variable of variables) {
    if (variable.kind !== 'write' || variable.propertyChain.length > 0) continue;
    const name = variable.rawName;
    if (!name) continue;
    if (!declared.has(name) && !allVarsLocal) continue;
    if (!isPureWrite(file, variable, variables, calls, staticFields)) continue;
    if (!pureWrites.has(name)) pureWrites.set(name, variable.nameRange);
  }
  const names = new Set<string>(declared.keys());
  if (allVarsLocal) {
    for (const name of pureWrites.keys()) names.add(name);
  }
  const items: DeadCodeItem[] = [];
  for (const name of [...names].sort()) {
    if (!name || EXEMPT_LOCAL_NAMES.has(name)) continue;
    if (parameters.has(name)) continue;
    if (readNames.has(name) || propertyUsage.has(name)) continue;
    const range = declared.get(name) ?? pureWrites.get(name);
    if (!range) continue;
    items.push({
      range,
      message: `Локальная переменная «$${name}» не используется: удалите её или используйте значение`,
    });
  }
  return items;
}

export function unusedLocalDiagnostics(file: IndexedFile): DeadCodeItem[] {
  const parsed = file.parse;
  const items: DeadCodeItem[] = [];
  const rems = remRanges(parsed);
  const methods = parsed.symbols.methods;
  const variablesByMethod = new Map<(typeof methods)[number], VariableOccurrence[]>();
  const callsByMethod = new Map<(typeof methods)[number], CallSite[]>();
  const staticByMethod = new Map<(typeof methods)[number], StaticFieldOccurrence[]>();
  const topVariables: VariableOccurrence[] = [];
  const topCalls: CallSite[] = [];
  const topStatic: StaticFieldOccurrence[] = [];
  const group = <T extends { range: Range }>(
    list: readonly T[],
    byMethod: Map<(typeof methods)[number], T[]>,
    top: T[],
  ): void => {
    for (const item of list) {
      if (insideRem(item.range, rems)) continue;
      const method = methodContaining(methods, item.range.start);
      if (!method) {
        top.push(item);
        continue;
      }
      let bucket = byMethod.get(method);
      if (!bucket) {
        bucket = [];
        byMethod.set(method, bucket);
      }
      bucket.push(item);
    }
  };
  group(parsed.symbols.variables, variablesByMethod, topVariables);
  group(parsed.symbols.calls, callsByMethod, topCalls);
  for (const field of parsed.symbols.staticFields) {
    if (insideRem(field.range, rems)) continue;
    const method = methodContaining(methods, field.range.start);
    if (!method) {
      topStatic.push(field);
      continue;
    }
    let bucket = staticByMethod.get(method);
    if (!bucket) {
      bucket = [];
      staticByMethod.set(method, bucket);
    }
    bucket.push(field);
  }
  const byStart = <T extends { range: Range }>(list: readonly T[]): T[] =>
    [...list].sort((left, right) => left.range.start - right.range.start);
  for (const method of methods) {
    if (method.implicitMain && !method.allVarsLocal) continue;
    if (!method.allVarsLocal && method.locals.length === 0) continue;
    const variables = byStart(variablesByMethod.get(method) ?? []).filter(
      (variable) =>
        variable.range.start >= method.range.start &&
        variable.range.end <= method.range.end,
    );
    const calls = byStart(callsByMethod.get(method) ?? []).filter(
      (call) =>
        call.range.start >= method.range.start && call.range.end <= method.range.end,
    );
    const staticFields = byStart(staticByMethod.get(method) ?? []).filter(
      (field) =>
        field.range.start >= method.range.start && field.range.end <= method.range.end,
    );
    const parameters = new Set(method.parameters.map((parameter) => parameter.name));
    const declared = new Map<string, Range>();
    for (const local of method.locals) {
      if (!declared.has(local.name)) declared.set(local.name, local.nameRange);
    }
    items.push(
      ...collectUnusedLocalScope(
        file,
        variables,
        calls,
        staticFields,
        method.allVarsLocal,
        declared,
        parameters,
        tokensWithin(parsed.tokens, method.range),
        method.range.end,
        (token) =>
          token.start >= method.range.start && token.end <= method.range.end,
        rems,
      ),
    );
  }
  if (
    parsed.isTemplate &&
    !methods.some((method) => method.implicitMain)
  ) {
    const inAnyMethod = (range: Range): boolean => {
      const method = methodContaining(methods, range.start);
      return !!method && range.end <= method.range.end;
    };
    const variables = byStart(
      topVariables.filter((variable) => !inAnyMethod(variable.range)),
    );
    const calls = byStart(topCalls.filter((call) => !inAnyMethod(call.range)));
    const staticFields = byStart(
      topStatic.filter((field) => !inAnyMethod(field.range)),
    );
    items.push(
      ...collectUnusedLocalScope(
        file,
        variables,
        calls,
        staticFields,
        true,
        new Map(),
        new Set(),
        0,
        file.text.length,
        (token) => !inAnyMethod(token),
        rems,
      ),
    );
  }
  return items.sort((left, right) => left.range.start - right.range.start);
}
