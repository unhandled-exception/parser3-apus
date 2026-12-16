import { CallSite, MethodDeclaration, Range, positionToOffset } from '@parser3-apus/parser';
import {
  IndexedFile,
  ProjectIndex,
  TextRangeLocation,
  WorkspaceManager,
  locationAt,
} from './project';
import { compareLocations } from './util';

function dedupeLocations(locations: TextRangeLocation[]): TextRangeLocation[] {
  const seen = new Set<string>();
  const out: TextRangeLocation[] = [];
  for (const loc of locations) {
    const key = `${loc.uri}|${loc.range.start.line}:${loc.range.start.character}:${loc.range.end.line}:${loc.range.end.character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(loc);
  }
  out.sort(compareLocations);
  return out;
}

type SymbolAt =
  | { kind: 'class'; name: string; decl?: boolean }
  | { kind: 'method-call'; call: CallSite }
  | { kind: 'method-decl'; method: MethodDeclaration }
  | { kind: 'use-path'; range: Range; edgeTarget?: string }
  | { kind: 'none' };

function classifyOffset(project: ProjectIndex, file: IndexedFile, offset: number): SymbolAt {
  const symbols = file.parse.symbols;
  // @USE paths
  for (const directive of symbols.useDirectives) {
    if (offset >= directive.pathRange.start && offset <= directive.pathRange.end) {
      return { kind: 'use-path', range: directive.pathRange };
    }
  }
  for (const useCall of symbols.useCalls) {
    if (
      useCall.pathRange &&
      offset >= useCall.pathRange.start &&
      offset <= useCall.pathRange.end
    ) {
      return { kind: 'use-path', range: useCall.pathRange };
    }
  }
  // Class declarations
  for (const decl of symbols.classes) {
    if (offset >= decl.nameRange.start && offset <= decl.nameRange.end) {
      return { kind: 'class', name: decl.name, decl: true };
    }
  }
  // @BASE references
  for (const ref of symbols.classReferences) {
    if (ref.kind === 'base' && offset >= ref.nameRange.start && offset <= ref.nameRange.end) {
      return { kind: 'class', name: ref.name };
    }
  }
  // Method declarations
  for (const method of symbols.methods) {
    if (offset >= method.nameRange.start && offset <= method.nameRange.end) {
      return { kind: 'method-decl', method };
    }
  }
  // Calls
  const callHit = project.findCallAt(file, offset);
  if (callHit) {
    if (callHit.part === 'class' && callHit.call.className) {
      return { kind: 'class', name: callHit.call.className };
    }
    if (callHit.part === 'method') {
      return { kind: 'method-call', call: callHit.call };
    }
  }
  return { kind: 'none' };
}

function projectMethodsToLocations(methods: Array<{ file: IndexedFile; method: MethodDeclaration }>): TextRangeLocation[] {
  return methods.map((m) => locationAt(m.file, m.method.nameRange));
}

export function getDefinition(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
): TextRangeLocation[] {
  const { file, project } = workspace.locate(uri);
  if (!file || !project) return [];
  const offset = positionToOffset(file.text, position);
  if (project.isDynamicOffset(file, offset)) return [];
  const symbol = classifyOffset(project, file, offset);
  if (symbol.kind === 'none') return [];
  if (symbol.kind === 'use-path') {
    const edge = project.findEdgeBySource(uri, symbol.range);
    if (!edge) return [];
    const target = project.getEdgeTargetLocation(edge);
    return target ? [target] : [];
  }
  if (symbol.kind === 'class') {
    const decls = project.findClassDeclarations(symbol.name);
    if (decls.length > 0) {
      return dedupeLocations(
        decls.map((d) => locationAt(d.file, d.decl.nameRange)),
      );
    }
    return [];
  }
  if (symbol.kind === 'method-decl') {
    const method = symbol.method;
    let decls = project.findMethodDeclarations(method.className, method.name);
    if (decls.length === 0) decls = [{ file, method }];
    return dedupeLocations(projectMethodsToLocations(decls));
  }
  if (symbol.kind === 'method-call') {
    const call = symbol.call;
    const resolved = project.resolveCall(file, call);
    if (resolved.projectDeclarations.length > 0) {
      return dedupeLocations(projectMethodsToLocations(resolved.projectDeclarations));
    }
    // Catalog/global symbols have empty definition.
    return [];
  }
  return [];
}

export function getReferences(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
  includeDeclaration = true,
): TextRangeLocation[] {
  const { file, project } = workspace.locate(uri);
  if (!file || !project) return [];
  const offset = positionToOffset(file.text, position);
  if (project.isDynamicOffset(file, offset)) return [];
  const symbol = classifyOffset(project, file, offset);
  if (symbol.kind === 'none') return [];

  if (symbol.kind === 'use-path') {
    const edge = project.findEdgeBySource(uri, symbol.range);
    if (!edge) return [];
    const locations: TextRangeLocation[] = [];
    for (const e of project.getEdges()) {
      if (e.targetPath !== edge.targetPath) continue;
      const sourceFile = project.getFile(e.fromPath) ?? workspace.getFileForUri(e.fromUri);
      if (!sourceFile) continue;
      locations.push(locationAt(sourceFile, e.sourceRange));
    }
    return dedupeLocations(locations);
  }

  if (symbol.kind === 'class') {
    const name = symbol.name;
    const projectDecls = project.findClassDeclarations(name);
    const catalogClass = project.getSnapshot().classByName.get(name);
    if (projectDecls.length === 0 && !catalogClass) return [];
    const locations: TextRangeLocation[] = [];
    if (includeDeclaration) {
      for (const d of projectDecls) {
        locations.push(locationAt(d.file, d.decl.nameRange));
      }
    }
    for (const { file: refFile, ref } of project.getAllClassReferences(name)) {
      if (project.isDynamicOffset(refFile, ref.nameRange.start)) continue;
      locations.push(locationAt(refFile, ref.nameRange));
    }
    return dedupeLocations(locations);
  }

  if (symbol.kind === 'method-decl') {
    const method = symbol.method;
    const decls = project.findMethodDeclarations(method.className, method.name);
    return referencesForProjectMethod(project, decls.length > 0 ? decls : [{ file, method }], includeDeclaration);
  }

  if (symbol.kind === 'method-call') {
    const call = symbol.call;
    const resolved = project.resolveCall(file, call);
    if (resolved.projectDeclarations.length > 0) {
      return referencesForProjectMethod(project, resolved.projectDeclarations, includeDeclaration);
    }
    if (resolved.catalogClass && resolved.catalogMethod) {
      return referencesForCatalogMethod(
        project,
        resolved.catalogClass,
        resolved.catalogMethod,
      );
    }
    // If position is on class part, classifyOffset would have returned class.
    return [];
  }
  return [];
}

function referencesForProjectMethod(
  project: ProjectIndex,
  declarations: Array<{ file: IndexedFile; method: MethodDeclaration }>,
  includeDeclaration: boolean,
): TextRangeLocation[] {
  const targetKeys = new Set(
    declarations.map((d) => `${d.file.path}|${d.method.nameRange.start}|${d.method.nameRange.end}`),
  );
  const targetMethodName = declarations[0]?.method.name;
  const locations: TextRangeLocation[] = [];
  if (includeDeclaration) {
    for (const d of declarations) locations.push(locationAt(d.file, d.method.nameRange));
  }
  if (!targetMethodName) return dedupeLocations(locations);
  for (const { file, call } of project.getAllCalls()) {
    if (call.methodName !== targetMethodName) continue;
    const resolved = project.resolveCall(file, call);
    if (
      resolved.projectDeclarations.some((d) =>
        targetKeys.has(`${d.file.path}|${d.method.nameRange.start}|${d.method.nameRange.end}`),
      )
    ) {
      locations.push(locationAt(file, call.methodRange));
    }
  }
  return dedupeLocations(locations);
}

function referencesForCatalogMethod(
  project: ProjectIndex,
  catalogClass: string,
  catalogMethod: string,
): TextRangeLocation[] {
  const locations: TextRangeLocation[] = [];
  for (const { file, call } of project.getAllCalls()) {
    const resolved = project.resolveCall(file, call);
    if (
      resolved.catalogClass === catalogClass &&
      resolved.catalogMethod === catalogMethod
    ) {
      locations.push(locationAt(file, call.methodRange));
    } else if (
      resolved.assumedInt &&
      catalogClass === 'int' &&
      resolved.catalogMethod === catalogMethod
    ) {
      locations.push(locationAt(file, call.methodRange));
    }
  }
  return dedupeLocations(locations);
}
