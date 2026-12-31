import { CallParameter, CallSite, ParseResult, Range } from '@parser3-apus/parser';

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

export function parameterVariableBinding(
  text: string,
  parameter: CallParameter,
  kind: 'key' | 'value',
): ForeachVariableBinding | undefined {
  const raw = text.slice(parameter.range.start, parameter.range.end);
  const trimmed = raw.trim();
  if (!trimmed || !FOREACH_NAME.test(trimmed)) return undefined;
  const leading = raw.length - raw.trimStart().length;
  const start = parameter.range.start + leading;
  return { name: trimmed, range: { start, end: start + trimmed.length }, kind };
}

export function collectForeachScopes(parsed: ParseResult, text: string): ForeachScope[] {
  const scopes: ForeachScope[] = [];
  for (const call of parsed.symbols.calls) {
    if (call.methodName !== 'foreach' || call.callSyntax !== 'method') continue;
    if (!call.receiverSegments || call.receiverSegments.length === 0) continue;
    const bodyIndex = call.parameters.findIndex(
      (parameter) => parameter.syntax === 'curly',
    );
    if (bodyIndex < 0) continue;
    const body = call.parameters[bodyIndex]!;
    const names = call.parameters
      .slice(0, bodyIndex)
      .filter((parameter) => parameter.syntax === 'square');
    if (names.length === 0) continue;
    const key = names[0] ? parameterVariableBinding(text, names[0], 'key') : undefined;
    const value = names[1]
      ? parameterVariableBinding(text, names[1], 'value')
      : undefined;
    if (!key && !value) continue;
    scopes.push({
      call,
      bodyRange: body.contentRange,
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
    let binding: ForeachVariableBinding | undefined;
    if (scope.key?.name === name) binding = scope.key;
    else if (scope.value?.name === name) binding = scope.value;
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
