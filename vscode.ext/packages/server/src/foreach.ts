import { CallSite, ParseResult, Range } from '@parser3-apus/parser';

export interface ForeachVariableBinding {
  name: string;
  range: Range;
  kind: 'key' | 'value';
}

export interface ForeachScope {
  call: CallSite;
  bodyRange: Range;
  key?: ForeachVariableBinding;
  value?: ForeachVariableBinding;
}

const FOREACH_NAME = /^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*$/;

export function splitTopLevelSemicolon(text: string): Array<{ text: string; start: number; end: number }> {
  const parts: Array<{ text: string; start: number; end: number }> = [];
  let start = 0;
  let depth = 0;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '^') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      parts.push({ text: text.slice(start, i), start, end: i });
      start = i + 1;
    }
  }
  parts.push({ text: text.slice(start), start, end: text.length });
  return parts;
}

function trimmedBinding(
  baseOffset: number,
  part: { text: string; start: number; end: number },
  kind: 'key' | 'value',
): ForeachVariableBinding | undefined {
  const trimmed = part.text.trim();
  if (!trimmed || !FOREACH_NAME.test(trimmed)) return undefined;
  const leading = part.text.length - part.text.trimStart().length;
  const start = baseOffset + part.start + leading;
  return {
    name: trimmed,
    range: { start, end: start + trimmed.length },
    kind,
  };
}

export function collectForeachScopes(parsed: ParseResult, text: string): ForeachScope[] {
  const scopes: ForeachScope[] = [];
  for (const call of parsed.symbols.calls) {
    if (call.methodName !== 'foreach' || call.callSyntax !== 'method') continue;
    if (!call.receiverSegments || call.receiverSegments.length === 0) continue;
    if (call.arguments.length < 2) continue;
    const namesArg = call.arguments[0]!;
    const bodyArg = call.arguments[1]!;
    if (namesArg.syntax !== 'square' || bodyArg.syntax !== 'curly') continue;
    const namesText = text.slice(namesArg.contentRange.start, namesArg.contentRange.end);
    const parts = splitTopLevelSemicolon(namesText);
    if (parts.length === 0) continue;
    const key = trimmedBinding(namesArg.contentRange.start, parts[0]!, 'key');
    const value = parts[1]
      ? trimmedBinding(namesArg.contentRange.start, parts[1], 'value')
      : undefined;
    if (!key && !value) continue;
    scopes.push({
      call,
      bodyRange: bodyArg.contentRange,
      ...(key ? { key } : {}),
      ...(value ? { value } : {}),
    });
  }
  return scopes;
}

export function foreachScopeVariable(
  scope: ForeachScope,
  binding: ForeachVariableBinding,
): string {
  return `foreach:${scope.call.range.start}:${binding.kind}:${binding.name}`;
}

export function findForeachVariableAt(
  scopes: ForeachScope[],
  offset: number,
  name: string,
): { scope: ForeachScope; binding: ForeachVariableBinding } | undefined {
  let best: { scope: ForeachScope; binding: ForeachVariableBinding } | undefined;
  for (const scope of scopes) {
    if (offset < scope.bodyRange.start || offset > scope.bodyRange.end) continue;
    const binding =
      scope.key?.name === name
        ? scope.key
        : scope.value?.name === name
          ? scope.value
          : undefined;
    if (!binding) continue;
    if (
      !best ||
      scope.bodyRange.end - scope.bodyRange.start <
        best.scope.bodyRange.end - best.scope.bodyRange.start
    ) {
      best = { scope, binding };
    }
  }
  return best;
}

export function findForeachDeclarationAt(
  scopes: ForeachScope[],
  offset: number,
): { scope: ForeachScope; binding: ForeachVariableBinding } | undefined {
  for (const scope of scopes) {
    for (const binding of [scope.key, scope.value]) {
      if (!binding) continue;
      if (offset >= binding.range.start && offset <= binding.range.end) {
        return { scope, binding };
      }
    }
  }
  return undefined;
}
