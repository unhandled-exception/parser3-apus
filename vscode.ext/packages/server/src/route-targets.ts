import { CallSite, Range } from '@parser3-apus/parser';
import {
  findTopLevelSemicolonInText,
  isDynamicLiteralTokenKind,
  isRouterAssignCall,
  type IndexedFile,
  type ProjectIndex,
  type ProjectMethodDeclaration,
} from './project';
import { classNameAt } from './variables';

export interface RouteTargetHit {
  call: CallSite;
  range: Range;
  path: string;
}

const ROUTE_HTTP_SUFFIX = /^<[^<>]+>$/;
const SIMPLE_ROUTE_PATH = /^[\p{L}\p{N}_\-./]*$/u;

export function findRouterAssignTargetInCall(
  file: IndexedFile,
  call: CallSite,
): RouteTargetHit | undefined {
  if (!isRouterAssignCall(call)) return undefined;
  const routeArgument = call.arguments[0];
  if (!routeArgument || routeArgument.syntax !== 'square') return undefined;
  const text = file.text;
  const firstSemicolon = findTopLevelSemicolonInText(
    text,
    routeArgument.contentRange.start,
    routeArgument.contentRange.end,
    false,
  );
  if (firstSemicolon < 0) return undefined;
  const secondSemicolon = findTopLevelSemicolonInText(
    text,
    firstSemicolon + 1,
    routeArgument.contentRange.end,
    false,
  );
  let start = firstSemicolon + 1;
  let end = secondSemicolon >= 0 ? secondSemicolon : routeArgument.contentRange.end;
  while (start < end && /\s/.test(text[start]!)) start++;
  while (end > start && /\s/.test(text[end - 1]!)) end--;
  for (const token of file.parse.tokens) {
    if (token.end <= start || token.start >= end) continue;
    if (isDynamicLiteralTokenKind(token.kind)) return undefined;
  }
  const rawPath = text.slice(start, end);
  if (/->|[:*$^]/.test(rawPath) || !SIMPLE_ROUTE_PATH.test(rawPath)) return undefined;
  const path = rawPath.replace(/^\/+|\/+$/g, '').toLowerCase();
  return { call, range: { start, end }, path };
}

export function findRouteTargetAt(
  file: IndexedFile,
  offset: number,
): RouteTargetHit | undefined {
  for (const call of file.parse.symbols.calls) {
    if (!isRouterAssignCall(call)) continue;
    const hit = findRouterAssignTargetInCall(file, call);
    if (!hit) continue;
    const { start, end } = hit.range;
    if (start === end ? offset === start : offset >= start && offset < end) return hit;
  }
  return undefined;
}

function matchesRouteMethodName(methodName: string, path: string): boolean {
  if (path === '') {
    if (methodName === '/' || methodName === '/INDEX') return true;
    if (
      methodName.startsWith('/INDEX') &&
      ROUTE_HTTP_SUFFIX.test(methodName.slice('/INDEX'.length))
    ) {
      return true;
    }
    return methodName.startsWith('/') && ROUTE_HTTP_SUFFIX.test(methodName.slice(1));
  }
  const base = `/${path}`;
  if (methodName === base) return true;
  return methodName.startsWith(base) && ROUTE_HTTP_SUFFIX.test(methodName.slice(base.length));
}

export function resolveRouteMethodDeclarations(
  project: ProjectIndex,
  file: IndexedFile,
  hit: RouteTargetHit,
): ProjectMethodDeclaration[] {
  const className =
    hit.call.enclosingMethod?.className ?? classNameAt(file.parse, hit.call.range.start);
  const matchingNames = project
    .getClassMethodNames(className)
    .filter((name) => matchesRouteMethodName(name, hit.path));
  const declarations: ProjectMethodDeclaration[] = matchingNames.flatMap((methodName) =>
    project.findMethodDeclarations(className, methodName),
  );
  if (declarations.length === 0) {
    return project.findMethodDeclarations(className, '/DEFAULT');
  }
  return declarations;
}
