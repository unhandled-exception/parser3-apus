import {
  CallSite,
  CstNode,
  MethodDeclaration,
  ParseResult,
  Range,
  offsetToPosition,
  positionToOffset,
} from '@parser3-apus/parser';
import {
  DocumentHighlight,
  DocumentHighlightKind,
  Range as LspRange,
} from 'vscode-languageserver/node';
import type { CallResolution } from './project';

export type CallResolver = (call: CallSite) => CallResolution;

interface ContainerRange {
  start: number;
  end: number;
}

interface HighlightEntry {
  category: 'variable' | 'method-decl' | 'method-call-resolved' | 'method-call-unresolved';
  scopeKey?: string;
  methodPairs?: string[];
  unresolvedKey?: string;
  range: Range;
  hitRanges: Range[];
  kind: DocumentHighlightKind;
}

interface DeclarationEntry {
  name: string;
  range: Range;
}

interface MethodInfo {
  method: MethodDeclaration;
  key: string;
  className: string;
  localNames: Set<string>;
  declarations: DeclarationEntry[];
}

function methodKey(method: MethodDeclaration): string {
  return `${method.range.start}:${method.range.end}:${method.className}:${method.name}`;
}

function methodPair(className: string, methodName: string): string {
  return `${className}:${methodName}`;
}

function collectContainers(node: CstNode, out: ContainerRange[]): void {
  if (
    node.type === 'ArgumentGroup' ||
    node.type === 'SquareConstructor' ||
    node.type === 'CurlyConstructor'
  ) {
    out.push({ start: node.start, end: node.end });
  }
  for (const child of node.children) {
    if (child.node) collectContainers(child.node, out);
  }
}

function findContainer(containers: ContainerRange[], range: Range): ContainerRange | undefined {
  let best: ContainerRange | undefined;
  for (const container of containers) {
    if (container.start <= range.start && range.end <= container.end) {
      if (
        !best ||
        container.start > best.start ||
        (container.start === best.start && container.end < best.end)
      ) {
        best = container;
      }
    }
  }
  return best;
}

function isHashKeyOccurrence(
  occurrence: ParseResult['symbols']['variables'][number],
  text: string,
): boolean {
  return (
    occurrence.rawName === 'self' &&
    occurrence.propertyChain.length > 0 &&
    text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.'
  );
}

function classNameAt(parsed: ParseResult, offset: number): string {
  const method = parsed.enclosingMethod(offset);
  if (method) return method.className;
  let className = 'MAIN';
  for (const decl of parsed.symbols.classes) {
    if (decl.range.start <= offset) className = decl.name;
  }
  return className;
}

function buildMethodInfos(parsed: ParseResult, text: string): Map<string, MethodInfo> {
  const writesByMethod = new Map<string, Set<string>>();
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.kind !== 'write') continue;
    if (occurrence.propertyChain.length > 0 || occurrence.name === 'self') continue;
    if (isHashKeyOccurrence(occurrence, text)) continue;
    const method = parsed.enclosingMethod(occurrence.range.start);
    if (!method) continue;
    const key = methodKey(method);
    let names = writesByMethod.get(key);
    if (!names) {
      names = new Set<string>();
      writesByMethod.set(key, names);
    }
    names.add(occurrence.name);
  }

  const infos = new Map<string, MethodInfo>();
  for (const method of parsed.symbols.methods) {
    const info: MethodInfo = {
      method,
      key: methodKey(method),
      className: method.className,
      localNames: new Set<string>(['result']),
      declarations: [],
    };
    for (const parameter of method.parameters) {
      info.localNames.add(parameter.name);
      info.declarations.push({ name: parameter.name, range: parameter.nameRange });
    }
    for (const local of method.locals) {
      info.localNames.add(local.name);
      info.declarations.push({ name: local.name, range: local.nameRange });
    }
    if (method.explicitResult && method.explicitResultRange) {
      info.declarations.push({ name: 'result', range: method.explicitResultRange });
    }
    if (method.allVarsLocal) {
      for (const name of writesByMethod.get(info.key) ?? []) info.localNames.add(name);
    }
    infos.set(info.key, info);
  }
  return infos;
}

function localInfoAt(
  parsed: ParseResult,
  methodInfos: Map<string, MethodInfo>,
  offset: number,
): MethodInfo | undefined {
  const method = parsed.enclosingMethod(offset);
  return method ? methodInfos.get(methodKey(method)) : undefined;
}

function variableScopeKey(
  parsed: ParseResult,
  methodInfos: Map<string, MethodInfo>,
  name: string,
  offset: number,
  text: string,
): string {
  const info = localInfoAt(parsed, methodInfos, offset);
  if (info?.localNames.has(name)) return `local:${info.key}:${name}`;
  const className = info?.className ?? classNameAt(parsed, offset);
  return `field:${className}:${name}`;
}

function addVariableEntries(
  parsed: ParseResult,
  text: string,
  containers: ContainerRange[],
  methodInfos: Map<string, MethodInfo>,
  entries: HighlightEntry[],
): void {
  for (const info of methodInfos.values()) {
    for (const declaration of info.declarations) {
      entries.push({
        category: 'variable',
        scopeKey: `local:${info.key}:${declaration.name}`,
        range: declaration.range,
        hitRanges: [declaration.range],
        kind: DocumentHighlightKind.Write,
      });
    }
  }

  for (const occurrence of parsed.symbols.variables) {
    const kind =
      occurrence.kind === 'write' ? DocumentHighlightKind.Write : DocumentHighlightKind.Read;

    if (isHashKeyOccurrence(occurrence, text)) {
      const fieldName = occurrence.propertyChain[0]!;
      const keyRange = occurrence.propertyNameRanges[0] ?? occurrence.nameRange;
      const container = findContainer(containers, keyRange);
      const containerKey = container
        ? `${container.start}:${container.end}`
        : `single:${occurrence.range.start}`;
      entries.push({
        category: 'variable',
        scopeKey: `hash:${containerKey}:${fieldName}`,
        range: keyRange,
        hitRanges: [{ start: occurrence.range.start, end: keyRange.end }],
        kind,
      });
      continue;
    }

    if (occurrence.rawName === 'self') {
      if (occurrence.propertyChain.length === 0) continue;
      const fieldName = occurrence.propertyChain[0]!;
      const fieldRange = occurrence.propertyNameRanges[0];
      if (!fieldRange) continue;
      const className = classNameAt(parsed, occurrence.range.start);
      entries.push({
        category: 'variable',
        scopeKey: `field:${className}:${fieldName}`,
        range: fieldRange,
        hitRanges: [{ start: occurrence.range.start, end: fieldRange.end }],
        kind,
      });
      continue;
    }

    if (occurrence.propertyChain.length > 0) {
      const fieldName = occurrence.propertyChain[0]!;
      const fieldRange = occurrence.propertyNameRanges[0];
      if (!fieldRange) continue;
      const baseScope = variableScopeKey(
        parsed,
        methodInfos,
        occurrence.rawName,
        occurrence.range.start,
        text,
      );
      entries.push({
        category: 'variable',
        scopeKey: `member:${baseScope}:${occurrence.rawName}:${occurrence.propertyChain.join('.')}`,
        range: fieldRange,
        hitRanges: [fieldRange],
        kind,
      });
      continue;
    }

    const name = occurrence.rawName;
    const nameRange = occurrence.nameRange;
    const scopeKey = variableScopeKey(parsed, methodInfos, name, occurrence.range.start, text);
    entries.push({
      category: 'variable',
      scopeKey,
      range: nameRange,
      hitRanges: [{ start: occurrence.range.start, end: nameRange.end }],
      kind,
    });
  }
}

function unresolvedCallKey(
  parsed: ParseResult,
  methodInfos: Map<string, MethodInfo>,
  call: CallSite,
): string {
  const method = call.enclosingMethod ?? parsed.enclosingMethod(call.range.start);
  const info = method ? methodInfos.get(methodKey(method)) : undefined;
  const className = info?.className ?? method?.className ?? classNameAt(parsed, call.range.start);
  const segments = call.receiverSegments ?? [];
  const normalizedSegments = segments.map((segment) => segment.replace(/^\$/, ''));
  const anchor =
    normalizedSegments.length > 0
      ? normalizedSegments.join('.')
      : (call.receiverName ?? call.className ?? 'MAIN').replace(/^\$/, '');
  const root = normalizedSegments[0] ?? (call.callSyntax === 'main' ? '' : anchor);
  let receiverScope: string;
  if (call.callSyntax === 'static' || call.callSyntax === 'constructor') {
    receiverScope = `class:${call.className ?? anchor}`;
  } else if (call.callSyntax === 'main') {
    receiverScope = `class:${className}`;
  } else if (info && root && root !== 'self' && info.localNames.has(root)) {
    receiverScope = `local:${info.key}`;
  } else {
    receiverScope = `class:${className}`;
  }
  return `unresolved:${receiverScope}:${anchor}:${call.methodName}`;
}

function addMethodEntries(
  parsed: ParseResult,
  resolveCall: CallResolver | undefined,
  methodInfos: Map<string, MethodInfo>,
  entries: HighlightEntry[],
): void {
  for (const method of parsed.symbols.methods) {
    if (method.implicitMain || method.nameRange.start === method.nameRange.end) continue;
    entries.push({
      category: 'method-decl',
      methodPairs: [methodPair(method.className, method.name)],
      range: method.nameRange,
      hitRanges: [method.nameRange],
      kind: DocumentHighlightKind.Write,
    });
  }

  for (const call of parsed.symbols.calls) {
    if (!call.methodName || call.methodRange.start === call.methodRange.end) continue;
    const resolution = resolveCall?.(call);
    const pairs = resolution
      ? [...new Set(resolution.projectDeclarations.map((decl) =>
          methodPair(decl.method.className, decl.method.name),
        ))]
      : [];
    if (pairs.length > 0) {
      entries.push({
        category: 'method-call-resolved',
        methodPairs: pairs,
        range: call.methodRange,
        hitRanges: [call.methodRange],
        kind: DocumentHighlightKind.Read,
      });
      continue;
    }
    entries.push({
      category: 'method-call-unresolved',
      unresolvedKey: unresolvedCallKey(parsed, methodInfos, call),
      range: call.methodRange,
      hitRanges: [call.methodRange],
      kind: DocumentHighlightKind.Read,
    });
  }
}

function toHighlights(text: string, entries: HighlightEntry[]): DocumentHighlight[] {
  const byRange = new Map<string, { start: number; highlight: DocumentHighlight }>();
  for (const entry of entries) {
    const key = `${entry.range.start}:${entry.range.end}`;
    const existing = byRange.get(key);
    if (existing && existing.highlight.kind === DocumentHighlightKind.Write) continue;
    byRange.set(key, {
      start: entry.range.start,
      highlight: {
        range: LspRange.create(
          offsetToPosition(text, entry.range.start),
          offsetToPosition(text, entry.range.end),
        ),
        kind: entry.kind,
      },
    });
  }
  return [...byRange.values()]
    .sort((a, b) => a.start - b.start)
    .map((entry) => entry.highlight);
}

export function getDocumentHighlights(
  parsed: ParseResult,
  text: string,
  position: { line: number; character: number },
  resolveCall?: CallResolver,
): DocumentHighlight[] | null {
  const offset = positionToOffset(text, position);
  const methodInfos = buildMethodInfos(parsed, text);
  const containers: ContainerRange[] = [];
  collectContainers(parsed.root, containers);
  const entries: HighlightEntry[] = [];
  addVariableEntries(parsed, text, containers, methodInfos, entries);
  addMethodEntries(parsed, resolveCall, methodInfos, entries);

  const hit = entries.find((entry) =>
    entry.hitRanges.some((range) => offset >= range.start && offset <= range.end),
  );
  if (!hit) return null;

  if (hit.category === 'variable') {
    return toHighlights(
      text,
      entries.filter((entry) => entry.category === 'variable' && entry.scopeKey === hit.scopeKey),
    );
  }
  if (hit.category === 'method-call-unresolved') {
    return toHighlights(
      text,
      entries.filter(
        (entry) =>
          entry.category === 'method-call-unresolved' &&
          entry.unresolvedKey === hit.unresolvedKey,
      ),
    );
  }
  const targetPairs = new Set(hit.methodPairs ?? []);
  return toHighlights(
    text,
    entries.filter(
      (entry) =>
        (entry.category === 'method-decl' || entry.category === 'method-call-resolved') &&
        entry.methodPairs?.some((pair) => targetPairs.has(pair)),
    ),
  );
}
