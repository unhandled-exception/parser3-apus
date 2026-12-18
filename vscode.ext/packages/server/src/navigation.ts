import { CallSite, MethodDeclaration, Range, positionToOffset } from '@parser3-apus/parser';
import {
  IndexedFile,
  ProjectIndex,
  TextRangeLocation,
  WorkspaceManager,
  locationAt,
} from './project';
import { compareLocations } from './util';
import {
  VariableIndex,
  VariableTarget,
  buildVariableIndex,
  findVariableTargetAt,
  mayHaveVariableAt,
  variableDefinitionLocations,
  variableReferenceLocations,
} from './variables';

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
  | { kind: 'base-class'; names: string[] }
  | { kind: 'method-call'; call: CallSite }
  | { kind: 'method-decl'; method: MethodDeclaration }
  | { kind: 'chain-property'; call: CallSite; segment: number }
  | { kind: 'use-path'; range: Range; rawPath?: string; edgeTarget?: string }
  | { kind: 'none' };

function classifyOffset(project: ProjectIndex, file: IndexedFile, offset: number): SymbolAt {
  const symbols = file.parse.symbols;
  // Пути @USE
  for (const directive of symbols.useDirectives) {
    if (offset >= directive.pathRange.start && offset <= directive.pathRange.end) {
      return { kind: 'use-path', range: directive.pathRange, rawPath: directive.path };
    }
  }
  for (const useCall of symbols.useCalls) {
    if (
      useCall.pathRange &&
      offset >= useCall.pathRange.start &&
      offset <= useCall.pathRange.end
    ) {
      return { kind: 'use-path', range: useCall.pathRange, rawPath: useCall.path };
    }
  }
  // Объявления классов
  for (const decl of symbols.classes) {
    if (offset >= decl.nameRange.start && offset <= decl.nameRange.end) {
      return { kind: 'class', name: decl.name, decl: true };
    }
  }
  // Ссылки @BASE
  for (const ref of symbols.classReferences) {
    if (ref.kind === 'base' && offset >= ref.nameRange.start && offset <= ref.nameRange.end) {
      return { kind: 'class', name: ref.name };
    }
  }
  // Объявления методов
  for (const method of symbols.methods) {
    if (offset >= method.nameRange.start && offset <= method.nameRange.end) {
      return { kind: 'method-decl', method };
    }
  }
  // Вызовы
  const callHit = project.findCallAt(file, offset);
  if (callHit) {
    if (callHit.part === 'class' && callHit.call.className) {
      if (callHit.call.className === 'BASE') {
        const owner = callHit.call.enclosingMethod?.className;
        const names = owner ? project.getClassBases(owner) : [];
        return names.length > 0 ? { kind: 'base-class', names } : { kind: 'none' };
      }
      return { kind: 'class', name: callHit.call.className };
    }
    if (callHit.part === 'method') {
      return { kind: 'method-call', call: callHit.call };
    }
    if (callHit.part === 'receiver') {
      const segment = project.findChainSegmentAt(file, callHit.call, offset);
      if (
        segment !== undefined &&
        callHit.call.receiverSegments &&
        callHit.call.receiverSegments.length >= 2
      ) {
        return { kind: 'chain-property', call: callHit.call, segment };
      }
    }
  }
  return { kind: 'none' };
}

function variableTargetAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
): { index: VariableIndex; target: VariableTarget } | undefined {
  if (!mayHaveVariableAt(file, offset)) return undefined;
  const index = buildVariableIndex(project);
  const target = findVariableTargetAt(index, file, offset);
  return target ? { index, target } : undefined;
}

function classReferences(
  project: ProjectIndex,
  names: string[],
  includeDeclaration: boolean,
): TextRangeLocation[] {
  const locations: TextRangeLocation[] = [];
  for (const name of names) {
    const projectDecls = project.findClassDeclarations(name);
    const catalogClass = project.getSnapshot().classByName.get(name);
    if (projectDecls.length === 0 && !catalogClass) continue;
    if (includeDeclaration) {
      for (const d of projectDecls) {
        locations.push(locationAt(d.file, d.decl.nameRange));
      }
    }
    for (const { file: refFile, ref } of project.getAllClassReferences(name)) {
      if (project.isDynamicOffset(refFile, ref.nameRange.start)) continue;
      locations.push(locationAt(refFile, ref.nameRange));
    }
  }
  return dedupeLocations(locations);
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
  const variable = variableTargetAt(project, file, offset);
  if (variable) {
    return dedupeLocations(variableDefinitionLocations(variable.index, variable.target));
  }
  const symbol = classifyOffset(project, file, offset);
  if (symbol.kind === 'none') return [];
  if (symbol.kind === 'use-path') {
    const edge = project.findEdgeBySource(uri, symbol.range);
    if (edge) {
      const target = project.getEdgeTargetLocation(edge);
      return target ? [target] : [];
    }
    if (!symbol.rawPath) return [];
    const targets = project
      .resolvePathCandidates(file.path, symbol.rawPath)
      .map((targetPath) => project.getFile(targetPath))
      .filter((target): target is IndexedFile => !!target);
    return dedupeLocations(targets.map((target) => locationAt(target, { start: 0, end: 0 })));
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
  if (symbol.kind === 'base-class') {
    const locations: TextRangeLocation[] = [];
    for (const name of symbol.names) {
      for (const d of project.findClassDeclarations(name)) {
        locations.push(locationAt(d.file, d.decl.nameRange));
      }
    }
    return dedupeLocations(locations);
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
    // У каталожных/глобальных символов пустой definition.
    return [];
  }
  if (symbol.kind === 'chain-property') {
    const targets = project.resolveChainPropertyTargets(file, symbol.call, symbol.segment);
    const locations: TextRangeLocation[] = [];
    for (const target of targets) {
      locations.push(locationAt(target.binding.file, target.binding.range));
      for (const decl of project.findClassDeclarations(target.className)) {
        locations.push(locationAt(decl.file, decl.decl.nameRange));
      }
    }
    if (locations.length === 0) {
      for (const getter of project.resolveChainPropertyGetters(
        file,
        symbol.call,
        symbol.segment,
      )) {
        locations.push(locationAt(getter.file, getter.method.nameRange));
      }
    }
    if (locations.length === 0) {
      for (const field of project.resolveChainExportedField(
        file,
        symbol.call,
        symbol.segment,
      )) {
        locations.push(locationAt(field.file, field.range));
      }
    }
    return dedupeLocations(locations);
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
  const variable = variableTargetAt(project, file, offset);
  if (variable) {
    return dedupeLocations(
      variableReferenceLocations(variable.index, variable.target, includeDeclaration),
    );
  }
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
    return classReferences(project, [symbol.name], includeDeclaration);
  }
  if (symbol.kind === 'base-class') {
    return classReferences(project, symbol.names, includeDeclaration);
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
    // Если позиция на части класса, classifyOffset вернул бы class.
    return [];
  }
  if (symbol.kind === 'chain-property') {
    const targets = project.resolveChainPropertyTargets(file, symbol.call, symbol.segment);
    if (targets.length === 0) return [];
    const targetClasses = new Set(targets.map((target) => target.className));
    const locations: TextRangeLocation[] = [];
    if (includeDeclaration) {
      for (const target of targets) {
        locations.push(locationAt(target.binding.file, target.binding.range));
      }
    }
    for (const { file: candidateFile, call } of project.getAllCalls()) {
      if (!call.receiverSegments || call.receiverSegments.length < 2) continue;
      for (let i = 1; i < call.receiverSegments.length; i++) {
        const resolved = project.resolveChainPropertyTargets(candidateFile, call, i);
        if (!resolved.some((target) => targetClasses.has(target.className))) continue;
        const segment = call.receiverSegments[i];
        let cursor = call.receiverRange?.start ?? 0;
        for (let j = 0; j <= i; j++) {
          const start = candidateFile.text.indexOf(call.receiverSegments[j], cursor);
          if (start < 0) break;
          const end = start + call.receiverSegments[j].length;
          if (j === i) {
            locations.push(locationAt(candidateFile, { start, end }));
          }
          cursor = end;
        }
      }
    }
    return dedupeLocations(locations);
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
