import {
  CallSite,
  MethodDeclaration,
  Range,
  StaticFieldOccurrence,
  VariableOccurrence,
  positionToOffset,
} from '@parser3-apus/parser';
import {
  ChainModuleBinding,
  ChainSegmentResolution,
  ExportedFieldBinding,
  IndexedFile,
  ProjectIndex,
  StaticFieldTarget,
  TextRangeLocation,
  WorkspaceManager,
  exportedFieldBindingKey,
  locationAt,
  staticFieldPropertyResolution,
  staticValueClasses,
} from './project';
import { CancellationCheck, compareLocations } from './util';
import { findRouteTargetAt, resolveRouteMethodDeclarations } from './route-targets';
import {
  callSegmentRangeAt,
  variableNameOccurrenceAt,
  variablePropertyAt,
} from './positions';
import {
  VariableIndex,
  VariableTarget,
  buildVariableIndex,
  classNameAt,
  findVariableTargetAt,
  mayHaveVariableAt,
  variableDefinitionLocations,
  variableReferenceLocations,
} from './variables';

function dedupeLocationsOrdered(locations: TextRangeLocation[]): TextRangeLocation[] {
  const seen = new Set<string>();
  const out: TextRangeLocation[] = [];
  for (const loc of locations) {
    const key = `${loc.uri}|${loc.range.start.line}:${loc.range.start.character}:${loc.range.end.line}:${loc.range.end.character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(loc);
  }
  return out;
}

function dedupeLocations(locations: TextRangeLocation[]): TextRangeLocation[] {
  const out = dedupeLocationsOrdered(locations);
  out.sort(compareLocations);
  return out;
}

type SymbolAt =
  | { kind: 'class'; name: string; decl?: boolean }
  | { kind: 'base-class'; names: string[] }
  | { kind: 'method-call'; call: CallSite }
  | { kind: 'method-decl'; method: MethodDeclaration }
  | { kind: 'chain-property'; call: CallSite; segment: number }
  | { kind: 'use-path'; range: Range; rawPath?: string | undefined; edgeTarget?: string }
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

function moduleVariablePropertyAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
): { binding: ReturnType<ProjectIndex['findModuleBinding']>; range: Range } | undefined {
  const hit = variablePropertyAt(file, offset);
  if (!hit || hit.occurrence.rawName !== 'self' || hit.index !== 0) return undefined;
  const name = hit.occurrence.propertyChain[0];
  const range = hit.occurrence.propertyNameRanges[0];
  if (!name || !range) return undefined;
  const className = classNameAt(file.parse, hit.occurrence.range.start);
  const binding = project.findModuleBinding(className, name);
  return binding ? { binding, range } : undefined;
}

function modulePropertyLocations(
  project: ProjectIndex,
  binding: NonNullable<ReturnType<ProjectIndex['findModuleBinding']>>,
): TextRangeLocation[] {
  const locations = [locationAt(binding.file, binding.range)];
  for (const decl of project.getModuleClassDeclarations(binding)) {
    locations.push(locationAt(decl.file, decl.decl.nameRange));
  }
  return locations;
}

function classDefPathReferences(
  project: ProjectIndex,
  targetPath: string,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  // Путь ссылается на файл, а не на объявление символа, поэтому includeDeclaration
  // не фильтрует path-локации.
  const locations: TextRangeLocation[] = [];
  const sources = [
    ...project
      .getModuleBindings(isCancelled)
      .map((binding) => ({ file: binding.file, classDef: binding.classDef })),
    ...project
      .getClassDefLiterals(isCancelled)
      .map((literal) => ({ file: literal.file, classDef: literal.classDef })),
  ];
  for (const { file, classDef } of sources) {
    if (isCancelled?.()) return [];
    if (classDef?.targetPath === targetPath && classDef.pathRange) {
      locations.push(locationAt(file, classDef.pathRange));
    }
  }
  return dedupeLocations(locations);
}

function moduleBindingReferences(
  project: ProjectIndex,
  target: ChainModuleBinding,
  includeDeclaration: boolean,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  const locations: TextRangeLocation[] = [];
  if (includeDeclaration) locations.push(locationAt(target.file, target.range));
  for (const candidateFile of project.getFiles()) {
    if (isCancelled?.()) return [];
    for (const occurrence of candidateFile.parse.symbols.variables) {
      if (occurrence.rawName !== 'self' || occurrence.propertyChain.length === 0) continue;
      const range = occurrence.propertyNameRanges[0];
      const name = occurrence.propertyChain[0];
      if (!range || !name) continue;
      if (project.isDynamicOffset(candidateFile, range.start)) continue;
      const className = classNameAt(candidateFile.parse, occurrence.range.start);
      const binding = project.findModuleBinding(className, name);
      if (binding === target) locations.push(locationAt(candidateFile, range));
    }
    for (const call of candidateFile.parse.symbols.calls) {
      if (call.staticField || !call.receiverSegments) continue;
      if (call.receiverSegments.length === 1 && call.receiverRange) {
        const resolution = project.resolveBareReceiverProperty(candidateFile, call);
        if (resolution?.modules.some((entry) => entry.binding === target)) {
          locations.push(locationAt(candidateFile, call.receiverRange));
        }
        continue;
      }
      if (call.receiverSegments.length < 2) continue;
      const resolved = project.resolveChainPropertyTargets(candidateFile, call, 1);
      if (!resolved.some((entry) => entry.binding === target)) continue;
      const range = call.receiverRange;
      const segment = call.receiverSegments[1];
      if (!range || !segment) continue;
      const start = candidateFile.text.indexOf(segment, range.start);
      if (start < 0) continue;
      locations.push(locationAt(candidateFile, { start, end: start + segment.length }));
    }
  }
  return dedupeLocations(locations);
}

function coreDefinitionLocations(project: ProjectIndex): TextRangeLocation[] {
  return project
    .getCoreDefinitionLocations()
    .map((entry) => locationAt(entry.file, entry.range));
}

function coreClassLocations(
  project: ProjectIndex,
  rootClasses: string[],
): TextRangeLocation[] {
  const locations: TextRangeLocation[] = [];
  for (const root of rootClasses) {
    for (const declaration of project.findClassDeclarations(root)) {
      locations.push(locationAt(declaration.file, declaration.decl.nameRange));
    }
  }
  return dedupeLocations(locations);
}

function coreLocationsForClassesOrFallback(
  project: ProjectIndex,
  rootClasses: string[],
): TextRangeLocation[] {
  if (rootClasses.length > 0) {
    const locations = coreClassLocations(project, rootClasses);
    if (locations.length > 0) return locations;
  }
  return dedupeLocations(coreDefinitionLocations(project));
}

function coreOccurrenceAt(file: IndexedFile, offset: number): VariableOccurrence | undefined {
  const nameOccurrence = variableNameOccurrenceAt(file, offset);
  if (nameOccurrence?.rawName === 'core') return nameOccurrence;
  const propertyHit = variablePropertyAt(file, offset);
  if (propertyHit && propertyHit.index === 0) {
    if (propertyHit.occurrence.propertyChain[0] === 'core') return propertyHit.occurrence;
  }
  return undefined;
}

function coreTargetsAt(project: ProjectIndex, file: IndexedFile, offset: number): string[] {
  const occurrence = coreOccurrenceAt(file, offset);
  return occurrence ? project.getCoreTargetClassesForOccurrence(file, occurrence) : [];
}

function fieldTargetParts(target: VariableTarget): { className: string; name: string } | undefined {
  if (target.kind !== 'field') return undefined;
  const prefix = 'field:';
  if (!target.key.startsWith(prefix)) return undefined;
  const rest = target.key.slice(prefix.length);
  const separator = rest.indexOf('|');
  if (separator < 0) return undefined;
  return { className: rest.slice(0, separator), name: rest.slice(separator + 1) };
}

function coreVariablePropertyAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
): boolean {
  const hit = variablePropertyAt(file, offset);
  if (!hit || hit.index !== 0) return false;
  if (hit.occurrence.propertyChain[0] !== 'core') return false;
  if (file.text.slice(hit.occurrence.range.start, hit.occurrence.range.start + 2) === '$.') {
    return false;
  }
  const className = classNameAt(file.parse, hit.occurrence.range.start);
  return project.isModelChainClass(className);
}

function isLocalVariableAt(file: IndexedFile, occurrence: VariableOccurrence): boolean {
  const method = file.parse.enclosingMethod(occurrence.range.start);
  if (!method) return false;
  const name = occurrence.rawName || occurrence.name;
  if (method.parameters.some((p) => p.name === name)) return true;
  if (method.locals.some((local) => local.name === name)) return true;
  if (method.allVarsLocal) {
    if (occurrence.kind === 'write') return true;
    return file.parse.symbols.variables.some(
      (other) =>
        other !== occurrence &&
        other.kind === 'write' &&
        other.rawName === name &&
        other.propertyChain.length === 0 &&
        other.range.start < occurrence.range.start &&
        other.range.start >= method.range.start &&
        other.range.end <= method.range.end,
    );
  }
  return false;
}

function callReceiverAt(file: IndexedFile, offset: number): CallSite | undefined {
  for (const call of file.parse.symbols.calls) {
    if (call.callSyntax !== 'method' || !call.receiverRange || call.staticField) continue;
    if (call.receiverSegments?.length !== 1) continue;
    if (offset >= call.receiverRange.start && offset <= call.receiverRange.end) {
      return call;
    }
  }
  return undefined;
}

interface CoreReferenceSite {
  file: IndexedFile;
  range: Range;
  roots: string[];
  legacy: boolean;
}

function collectCoreSites(
  project: ProjectIndex,
  isCancelled?: CancellationCheck,
): CoreReferenceSite[] {
  if (isCancelled?.()) return [];
  const sites: CoreReferenceSite[] = [];
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return [];
    for (const call of file.parse.symbols.calls) {
      if (
        call.staticField ||
        !call.receiverSegments ||
        call.receiverSegments.length === 0
      ) {
        continue;
      }
      if (project.isDynamicOffset(file, call.range.start)) continue;
      const owner = call.enclosingMethod?.className;
      for (let i = 0; i < call.receiverSegments.length; i++) {
        const segment = call.receiverSegments[i]!;
        const normalized = segment.startsWith('$') ? segment.slice(1) : segment;
        if (normalized !== 'core') continue;
        const range = callSegmentRangeAt(file, call, i);
        if (!range) continue;
        const roots = project.getCoreTargetClassesForCallSegment(file, call, i);
        const legacy = i === 0 && !!owner && project.isModelChainClass(owner);
        if (roots.length > 0 || legacy) sites.push({ file, range, roots, legacy });
      }
    }
    for (const occurrence of file.parse.symbols.variables) {
      if (project.isDynamicOffset(file, occurrence.range.start)) continue;
      const className = classNameAt(file.parse, occurrence.range.start);
      const rawName = occurrence.rawName || occurrence.name;
      if (rawName === 'core' && !isLocalVariableAt(file, occurrence)) {
        const roots = project.getCoreTargetClassesForOccurrence(file, occurrence);
        const legacy =
          project.isModelChainClass(className) && occurrence.propertyChain.length === 0;
        if (roots.length > 0 || legacy) {
          sites.push({ file, range: occurrence.nameRange, roots, legacy });
        }
      }
      if (occurrence.propertyChain[0] === 'core') {
        const range = occurrence.propertyNameRanges[0];
        if (!range) continue;
        const isDollarDot =
          file.text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.';
        const roots = project.getCoreTargetClassesForOccurrence(file, occurrence);
        const legacy = !isDollarDot && project.isModelChainClass(className);
        if (roots.length > 0 || legacy) sites.push({ file, range, roots, legacy });
      }
    }
  }
  return sites;
}

function collectCoreReferences(
  project: ProjectIndex,
  includeDeclaration: boolean,
  rootClasses?: string[],
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  if (isCancelled?.()) return [];
  const sites = collectCoreSites(project, isCancelled);
  if (isCancelled?.()) return [];
  if (!rootClasses || rootClasses.length === 0) {
    const locations: TextRangeLocation[] = [];
    if (includeDeclaration) locations.push(...coreDefinitionLocations(project));
    for (const site of sites) {
      if (isCancelled?.()) return [];
      if (site.legacy) locations.push(locationAt(site.file, site.range));
    }
    return dedupeLocations(locations);
  }
  const targetRoots = new Set(rootClasses);
  const locations: TextRangeLocation[] = [];
  if (includeDeclaration) locations.push(...coreClassLocations(project, rootClasses));
  for (const site of sites) {
    if (isCancelled?.()) return [];
    if (site.roots.some((root) => targetRoots.has(root))) {
      locations.push(locationAt(site.file, site.range));
    }
  }
  return dedupeLocations(locations);
}

function coreCallAt(
  project: ProjectIndex,
  call: CallSite,
  segment: number,
): boolean {
  if (segment !== 0) return false;
  const first = call.receiverSegments?.[0];
  const normalized = first?.startsWith('$') ? first.slice(1) : first;
  if (normalized !== 'core') return false;
  const owner = call.enclosingMethod?.className;
  return !!owner && project.isModelChainClass(owner);
}

function classReferences(
  project: ProjectIndex,
  names: string[],
  includeDeclaration: boolean,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  if (isCancelled?.()) return [];
  const locations: TextRangeLocation[] = [];
  for (const name of names) {
    if (isCancelled?.()) return [];
    const projectDecls = project.findClassDeclarations(name);
    const catalogClass = project.getSnapshot().classByName.get(name);
    if (projectDecls.length === 0 && !catalogClass) continue;
    if (includeDeclaration) {
      for (const d of project.findVisibleClassDeclarations(name)) {
        locations.push(locationAt(d.file, d.decl.nameRange));
      }
    }
    for (const { file: refFile, ref } of project.getAllClassReferences(name, isCancelled)) {
      if (isCancelled?.()) return [];
      if (project.isDynamicOffset(refFile, ref.nameRange.start)) continue;
      locations.push(locationAt(refFile, ref.nameRange));
    }
    for (const { file: refFile, range } of project.getStaticFieldClassReferenceRanges(
      name,
      isCancelled,
    )) {
      if (isCancelled?.()) return [];
      locations.push(locationAt(refFile, range));
    }
    for (const binding of project.getModuleBindings(isCancelled)) {
      if (isCancelled?.()) return [];
      if (binding.className !== name) continue;
      const classNameRange = binding.classDef?.classNameRange;
      if (classNameRange) {
        locations.push(locationAt(binding.file, classNameRange));
      }
    }
    for (const literal of project.getClassDefLiterals(isCancelled)) {
      if (isCancelled?.()) return [];
      if (literal.classDef.className !== name) continue;
      const classNameRange = literal.classDef.classNameRange;
      if (classNameRange) locations.push(locationAt(literal.file, classNameRange));
    }
  }
  return dedupeLocations(locations);
}

function projectMethodsToLocations(methods: Array<{ file: IndexedFile; method: MethodDeclaration }>): TextRangeLocation[] {
  return methods.map((m) => locationAt(m.file, m.method.nameRange));
}

function resolutionHasTargets(
  resolution: ReturnType<ProjectIndex['resolveVariablePropertySegment']>,
): boolean {
  return (
    resolution.core ||
    resolution.explicit ||
    resolution.modules.length > 0 ||
    resolution.getters.length > 0 ||
    resolution.setters.length > 0 ||
    resolution.exportedFields.length > 0 ||
    resolution.fields.length > 0 ||
    resolution.hashKeys.length > 0 ||
    resolution.methods.length > 0 ||
    resolution.catalogMethod !== undefined
  );
}

function hashEntryResolution(
  entry: NonNullable<ReturnType<ProjectIndex['findHashKeyDeclarationAt']>>,
): ReturnType<ProjectIndex['resolveClassProperty']> {
  return {
    core: false,
    modules: [],
    getters: [],
    setters: [],
    exportedFields: [],
    fields: [],
    unresolvedFields: [],
    hashKeys: [entry],
    methods: [],
    explicit: false,
    types: [],
  };
}

function occurrenceRoleAt(file: IndexedFile, offset: number): 'read' | 'write' {
  for (const occurrence of file.parse.symbols.variables) {
    if (occurrence.kind !== 'write') continue;
    if (offset >= occurrence.nameRange.start && offset <= occurrence.nameRange.end) {
      return 'write';
    }
    for (const range of occurrence.propertyNameRanges) {
      if (offset >= range.start && offset <= range.end) return 'write';
    }
  }
  return 'read';
}

function explicitDefinitionLocations(
  resolution: ReturnType<ProjectIndex['resolveClassProperty']>,
  role: 'read' | 'write',
): TextRangeLocation[] {
  const declarations = role === 'write' ? resolution.setters : resolution.getters;
  return dedupeLocations(
    declarations.map((declaration) =>
      locationAt(declaration.file, declaration.method.nameRange),
    ),
  );
}

function moduleBindingId(binding: {
  file: IndexedFile;
  range: Range;
}): string {
  return `${binding.file.path}|${binding.range.start}|${binding.range.end}`;
}

function methodDeclId(declaration: { file: IndexedFile; method: MethodDeclaration }): string {
  return `${declaration.file.path}|${declaration.method.nameRange.start}|${declaration.method.nameRange.end}`;
}

function fieldTargetsMatch(
  project: ProjectIndex,
  a: { className: string; fieldName: string },
  b: { className: string; fieldName: string },
): boolean {
  if (a.fieldName !== b.fieldName) return false;
  if (a.className === b.className) return true;
  if (project.getClassAncestors(a.className).includes(b.className)) return true;
  if (project.getClassAncestors(b.className).includes(a.className)) return true;
  return false;
}

function resolutionDefinitionLocations(
  project: ProjectIndex,
  index: VariableIndex | undefined,
  resolution: ReturnType<ProjectIndex['resolveVariablePropertySegment']>,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  const locations: TextRangeLocation[] = [];
  if (resolution.core) {
    locations.push(
      ...coreLocationsForClassesOrFallback(
        project,
        staticValueClasses(resolution.types).map((value) => value.className),
      ),
    );
  }
  for (const module of resolution.modules) {
    locations.push(locationAt(module.binding.file, module.binding.range));
    for (const decl of project.getModuleClassDeclarations(module.binding)) {
      locations.push(locationAt(decl.file, decl.decl.nameRange));
    }
  }
  for (const getter of resolution.getters) {
    locations.push(locationAt(getter.file, getter.method.nameRange));
  }
  for (const setter of resolution.setters) {
    locations.push(locationAt(setter.file, setter.method.nameRange));
  }
  for (const field of resolution.exportedFields) {
    locations.push(locationAt(field.file, field.range));
  }
  if (resolution.fields.length > 0) {
    const variableIndex = index ?? buildVariableIndex(project, isCancelled);
    if (!variableIndex) return [];
    for (const target of resolution.fields) {
      locations.push(
        ...variableDefinitionLocations(variableIndex, {
          kind: 'field',
          key: `field:${target.className}|${target.fieldName}`,
        }),
      );
    }
  }
  for (const key of resolution.hashKeys) {
    if (key.file && key.range) locations.push(locationAt(key.file, key.range));
  }
  for (const method of resolution.methods) {
    locations.push(locationAt(method.file, method.method.nameRange));
  }
  return resolution.modules.length > 0
    ? dedupeLocationsOrdered(locations)
    : dedupeLocations(locations);
}

function propertyResolutionDefinitionLocations(
  project: ProjectIndex,
  index: VariableIndex | undefined,
  resolution: ReturnType<ProjectIndex['resolveClassProperty']>,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] | undefined {
  if (resolution.explicit) {
    return dedupeLocationsOrdered(
      explicitDefinitionLocations(resolution, 'read'),
    );
  }
  if (!resolutionHasTargets(resolution)) return undefined;
  if (
    resolution.fields.length > 0 &&
    resolution.modules.length === 0 &&
    resolution.getters.length === 0 &&
    resolution.setters.length === 0 &&
    resolution.exportedFields.length === 0 &&
    resolution.hashKeys.length === 0
  ) {
    const classNames = staticValueClasses(resolution.types).map(
      (value) => value.className,
    );
    if (classNames.length > 0) {
      return dedupeLocationsOrdered(
        classNames.flatMap((className) =>
          project
            .findClassDeclarations(className)
            .map((decl) => locationAt(decl.file, decl.decl.nameRange)),
        ),
      );
    }
  }
  return dedupeLocationsOrdered(
    resolutionDefinitionLocations(project, index, resolution, isCancelled),
  );
}

function exportedFieldResolution(
  fields: ExportedFieldBinding[],
): ChainSegmentResolution {
  return {
    core: false,
    modules: [],
    getters: [],
    setters: [],
    exportedFields: fields,
    fields: [],
    unresolvedFields: [],
    hashKeys: [],
    methods: [],
    explicit: false,
    types: [],
  };
}

function resolutionMatches(
  project: ProjectIndex,
  clicked: ReturnType<ProjectIndex['resolveVariablePropertySegment']>,
  candidate: ReturnType<ProjectIndex['resolveVariablePropertySegment']>,
): boolean {
  if (clicked.core && candidate.core) return true;
  if (clicked.modules.length > 0) {
    const ids = new Set(clicked.modules.map((module) => moduleBindingId(module.binding)));
    if (candidate.modules.some((module) => ids.has(moduleBindingId(module.binding)))) return true;
  }
  if (clicked.fields.length > 0) {
    if (
      candidate.fields.some((candidateField) =>
        clicked.fields.some((clickedField) => fieldTargetsMatch(project, clickedField, candidateField)),
      )
    ) {
      return true;
    }
  }
  if (clicked.hashKeys.length > 0) {
    const ids = new Set(
      clicked.hashKeys
        .filter((entry) => entry.file && entry.range)
        .map((entry) => `${entry.file!.path}|${entry.range!.start}|${entry.range!.end}`),
    );
    if (
      candidate.hashKeys.some(
        (entry) =>
          entry.file &&
          entry.range &&
          ids.has(`${entry.file.path}|${entry.range.start}|${entry.range.end}`),
      )
    ) {
      return true;
    }
  }
  if (clicked.getters.length > 0 || clicked.setters.length > 0) {
    const ids = new Set([
      ...clicked.getters.map((declaration) => methodDeclId(declaration)),
      ...clicked.setters.map((declaration) => methodDeclId(declaration)),
    ]);
    if (
      [...candidate.getters, ...candidate.setters].some((declaration) =>
        ids.has(methodDeclId(declaration)),
      )
    ) {
      return true;
    }
  }
  if (clicked.exportedFields.length > 0) {
    const ids = new Set(
      clicked.exportedFields.map(
        (field) => `${field.file.path}|${field.range.start}|${field.range.end}`,
      ),
    );
    if (
      candidate.exportedFields.some((field) =>
        ids.has(`${field.file.path}|${field.range.start}|${field.range.end}`),
      )
    ) {
      return true;
    }
  }
  if (clicked.methods.length > 0) {
    const ids = new Set(clicked.methods.map((declaration) => methodDeclId(declaration)));
    if (candidate.methods.some((declaration) => ids.has(methodDeclId(declaration)))) {
      return true;
    }
  }
  if (
    clicked.catalogMethod &&
    candidate.catalogMethod &&
    clicked.catalogMethod.className === candidate.catalogMethod.className &&
    clicked.catalogMethod.methodName === candidate.catalogMethod.methodName
  ) {
    return true;
  }
  return false;
}

function collectResolutionReferences(
  project: ProjectIndex,
  index: VariableIndex | undefined,
  resolution: ReturnType<ProjectIndex['resolveVariablePropertySegment']>,
  includeDeclaration: boolean,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  if (isCancelled?.()) return [];
  const locations: TextRangeLocation[] = [];
  if (includeDeclaration) {
    if (resolution.core) {
      locations.push(
        ...coreLocationsForClassesOrFallback(
          project,
          staticValueClasses(resolution.types).map((value) => value.className),
        ),
      );
    }
    for (const module of resolution.modules) {
      locations.push(locationAt(module.binding.file, module.binding.range));
    }
    for (const getter of resolution.getters) {
      locations.push(locationAt(getter.file, getter.method.nameRange));
    }
    for (const setter of resolution.setters) {
      locations.push(locationAt(setter.file, setter.method.nameRange));
    }
    for (const field of resolution.exportedFields) {
      locations.push(locationAt(field.file, field.range));
    }
    for (const key of resolution.hashKeys) {
      if (key.file && key.range) locations.push(locationAt(key.file, key.range));
    }
    for (const method of resolution.methods) {
      locations.push(locationAt(method.file, method.method.nameRange));
    }
  }
  if (resolution.fields.length > 0) {
    const variableIndex = index ?? buildVariableIndex(project, isCancelled);
    if (!variableIndex) return [];
    for (const target of resolution.fields) {
      locations.push(
        ...variableReferenceLocations(
          variableIndex,
          { kind: 'field', key: `field:${target.className}|${target.fieldName}` },
          includeDeclaration,
        ),
      );
    }
  }
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return [];
    if (resolution.explicit && resolution.explicitName) {
      const propName = resolution.explicitName;
      for (const occurrence of file.parse.symbols.variables) {
        if (occurrence.propertyChain.length !== 0) continue;
        if (occurrence.rawName !== propName) continue;
        if (project.isDynamicOffset(file, occurrence.range.start)) continue;
        if (isLocalVariableAt(file, occurrence)) continue;
        const candidateClass = classNameAt(file.parse, occurrence.range.start);
        const candidate = project.resolveClassProperty(candidateClass, propName);
        if (!candidate.explicit || !resolutionMatches(project, resolution, candidate)) {
          continue;
        }
        locations.push(
          locationAt(file, {
            start: occurrence.range.start,
            end: occurrence.nameRange.end,
          }),
        );
      }
    }
    for (const occurrence of file.parse.symbols.variables) {
      if (occurrence.propertyChain.length === 0) continue;
      if (project.isDynamicOffset(file, occurrence.range.start)) continue;
      for (let i = 0; i < occurrence.propertyChain.length; i++) {
        const range = occurrence.propertyNameRanges[i];
        if (!range) continue;
        if (
          !includeDeclaration &&
          project.findOrmFieldDeclarationAt(file, range.start)
        ) {
          continue;
        }
        if (
          resolution.exportedFields.some(
            (field) =>
              field.file === file &&
              range.start >= field.range.start &&
              range.end <= field.range.end,
          )
        ) {
          continue;
        }
        const candidate = project.resolveVariablePropertySegment(file, occurrence, i);
        if (!resolutionMatches(project, resolution, candidate)) continue;
        locations.push(locationAt(file, range));
      }
    }
    for (const call of file.parse.symbols.calls) {
      if (!call.receiverSegments || call.receiverSegments.length < 2) continue;
      if (project.isDynamicOffset(file, call.range.start)) continue;
      for (let i = 1; i < call.receiverSegments.length; i++) {
        const candidate = project.resolveCallChainSegment(file, call, i);
        if (!resolutionMatches(project, resolution, candidate)) continue;
        const range = callSegmentRangeAt(file, call, i);
        if (range) locations.push(locationAt(file, range));
      }
    }
    for (const call of file.parse.symbols.calls) {
      if (
        call.staticField ||
        !call.receiverSegments ||
        call.receiverSegments.length !== 1
      ) {
        continue;
      }
      if (!call.receiverRange) continue;
      if (project.isDynamicOffset(file, call.range.start)) continue;
      const candidate = project.resolveBareReceiverProperty(file, call);
      if (!candidate || !resolutionMatches(project, resolution, candidate)) continue;
      locations.push(locationAt(file, call.receiverRange));
    }
    if (resolution.exportedFields.length > 0) {
      const exportedIds = new Set(resolution.exportedFields.map(exportedFieldBindingKey));
      const matchesExported = (target: StaticFieldTarget | undefined): boolean => {
        const winner = target?.origin === 'project' ? target.exportedFields[0] : undefined;
        return winner ? exportedIds.has(exportedFieldBindingKey(winner)) : false;
      };
      const visitStatic = (occurrence: StaticFieldOccurrence, range: Range): void => {
        if (occurrence.dynamic || !occurrence.fieldName) return;
        if (project.isDynamicOffset(file, occurrence.range.start)) return;
        if (!matchesExported(project.resolveStaticField(file, occurrence))) return;
        locations.push(locationAt(file, range));
      };
      for (const occurrence of file.parse.symbols.staticFields) {
        if (!occurrence.fieldRange) continue;
        visitStatic(occurrence, occurrence.fieldRange);
      }
      for (const occurrence of file.parse.symbols.variables) {
        const synthetic = project.staticFieldFromClassVariable(file, occurrence);
        if (synthetic?.fieldRange) visitStatic(synthetic, synthetic.fieldRange);
      }
    }
  }
  return dedupeLocations(locations);
}

function staticFieldTargetDefinitionLocations(
  target: StaticFieldTarget,
): TextRangeLocation[] {
  if (target.origin !== 'project') return [];
  if (target.explicit) {
    return dedupeLocations(
      [...target.getters, ...target.setters].map((declaration) =>
        locationAt(declaration.file, declaration.method.nameRange),
      ),
    );
  }
  return dedupeLocations([
    ...target.assignments.map((assignment) => locationAt(assignment.file, assignment.range)),
    ...target.exportedFields.map((field) => locationAt(field.file, field.range)),
  ]);
}

function staticFieldDefinitionsAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] | undefined {
  const hit = project.findStaticFieldHitAt(file, offset);
  if (!hit) return undefined;
  if (hit.part === 'class') {
    const classNames = project.getStaticFieldClassNames(
      file,
      hit.occurrence.className,
      hit.occurrence.range.start,
    );
    return dedupeLocations(
      classNames.flatMap((className) =>
        project
          .findClassDeclarations(className)
          .map((declaration) => locationAt(declaration.file, declaration.decl.nameRange)),
      ),
    );
  }
  if (hit.part === 'field') {
    const target = project.resolveStaticField(file, hit.occurrence);
    if (!target) return [];
    return staticFieldTargetDefinitionLocations(target);
  }
  const resolution = project.resolveStaticFieldPathSegment(
    file,
    hit.occurrence,
    hit.segmentIndex ?? 0,
  );
  if (resolution.explicit) {
    return dedupeLocations(explicitDefinitionLocations(resolution, 'read'));
  }
  if (!resolutionHasTargets(resolution)) return [];
  const index = resolution.fields.length > 0 ? buildVariableIndex(project, isCancelled) : undefined;
  if (resolution.fields.length > 0 && !index) return [];
  return dedupeLocationsOrdered(
    resolutionDefinitionLocations(project, index, resolution, isCancelled),
  );
}

function collectExportedResolutionReferences(
  project: ProjectIndex,
  fields: ExportedFieldBinding[],
  includeDeclaration: boolean,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  const winner = fields[0];
  if (!winner) return [];
  return collectResolutionReferences(
    project,
    undefined,
    exportedFieldResolution([winner]),
    includeDeclaration,
    isCancelled,
  );
}

function staticFieldReferencesAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  includeDeclaration: boolean,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] | undefined {
  const hit = project.findStaticFieldHitAt(file, offset);
  if (!hit) return undefined;
  if (hit.part === 'class') {
    const classNames = project.getStaticFieldClassNames(
      file,
      hit.occurrence.className,
      hit.occurrence.range.start,
    );
    return classReferences(project, classNames, includeDeclaration, isCancelled);
  }
  if (hit.part === 'property') {
    const resolution = project.resolveStaticFieldPathSegment(
      file,
      hit.occurrence,
      hit.segmentIndex ?? 0,
    );
    if (resolution.explicit) {
      const index = buildVariableIndex(project, isCancelled);
      if (!index) return [];
      return collectResolutionReferences(
        project,
        index,
        resolution,
        includeDeclaration,
        isCancelled,
      );
    }
    if (!resolutionHasTargets(resolution)) return [];
    const index =
      resolution.fields.length > 0 ? buildVariableIndex(project, isCancelled) : undefined;
    if (resolution.fields.length > 0 && !index) return [];
    return collectResolutionReferences(
      project,
      index,
      resolution,
      includeDeclaration,
      isCancelled,
    );
  }
  const target = project.resolveStaticField(file, hit.occurrence);
  if (!target) return [];
  if (
    target.origin === 'project' &&
    target.exportedFields.length > 0 &&
    target.assignments.length === 0
  ) {
    return collectExportedResolutionReferences(
      project,
      target.exportedFields,
      includeDeclaration,
      isCancelled,
    );
  }
  const locations: TextRangeLocation[] = [];
  const sites = project.findStaticFieldOccurrences(target, isCancelled);
  if (isCancelled?.()) return [];
  for (const site of sites) {
    if (
      !includeDeclaration &&
      target.origin === 'project' &&
      !target.explicit &&
      site.kind === 'write'
    ) {
      continue;
    }
    locations.push(locationAt(site.file, site.range));
  }
  if (target.origin === 'project') {
    if (target.explicit) {
      const index = buildVariableIndex(project, isCancelled);
      if (!index) return [];
      locations.push(
        ...collectResolutionReferences(
          project,
          index,
          staticFieldPropertyResolution(target),
          includeDeclaration,
          isCancelled,
        ),
      );
    } else if (target.exportedFields.length > 0) {
      locations.push(
        ...collectExportedResolutionReferences(
          project,
          target.exportedFields,
          includeDeclaration,
          isCancelled,
        ),
      );
    }
  }
  return locations;
}

function collectDefinition(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  if (isCancelled?.()) return [];
  const { file, project } = workspace.locate(uri);
  if (!file || !project) return [];
  const offset = positionToOffset(file.text, position);
  if (project.isDynamicOffset(file, offset)) return [];
  if (isCancelled?.()) return [];
  const routeTarget = findRouteTargetAt(file, offset);
  if (routeTarget) {
    return dedupeLocations(
      projectMethodsToLocations(
        resolveRouteMethodDeclarations(project, file, routeTarget),
      ),
    );
  }
  const templateSymbol = project.findTemplateSymbolAt(file, offset);
  if (templateSymbol) {
    if (templateSymbol.kind === 'path-ref') {
      const targetFile = templateSymbol.ref.targetPath
        ? project.getFile(templateSymbol.ref.targetPath)
        : undefined;
      return targetFile ? [locationAt(targetFile, { start: 0, end: 0 })] : [];
    }
    if (templateSymbol.kind === 'context-usage') {
      return dedupeLocations(
        project.getTemplateContextDefinitionLocations(file, templateSymbol.usage),
      );
    }
    return [locationAt(templateSymbol.key.file, templateSymbol.key.range)];
  }
  const moduleDef = project.findModuleClassDefAt(file, offset);
  if (moduleDef) {
    if (moduleDef.part === 'path') {
      const targetPath = moduleDef.binding.classDef?.targetPath;
      const targetFile = targetPath ? project.getFile(targetPath) : undefined;
      return targetFile ? [locationAt(targetFile, { start: 0, end: 0 })] : [];
    }
    return dedupeLocations(
      project
        .getModuleClassDeclarations(moduleDef.binding)
        .map((d) => locationAt(d.file, d.decl.nameRange)),
    );
  }
  const literalHit = project.findClassDefLiteralAt(file, offset);
  if (literalHit) {
    const { literal, part } = literalHit;
    if (part === 'path') {
      return [locationAt(literal.targetFile, { start: 0, end: 0 })];
    }
    if (part === 'class') {
      return dedupeLocations(
        literal.declarations.map((d) => locationAt(d.file, d.decl.nameRange)),
      );
    }
    return [];
  }
  const staticDefinitions = staticFieldDefinitionsAt(project, file, offset, isCancelled);
  if (staticDefinitions) return dedupeLocations(staticDefinitions);
  const bareReceiverCall = callReceiverAt(file, offset);
  const bareReceiverResolution = bareReceiverCall
    ? project.resolveBareReceiverProperty(file, bareReceiverCall)
    : undefined;
  if (bareReceiverResolution) {
    const propertyLocations = propertyResolutionDefinitionLocations(
      project,
      undefined,
      bareReceiverResolution,
      isCancelled,
    );
    if (propertyLocations) return propertyLocations;
  }
  const hasVariable = mayHaveVariableAt(file, offset);
  const index = hasVariable ? buildVariableIndex(project, isCancelled) : undefined;
  if (hasVariable && !index) return [];
  const variableTarget = index ? findVariableTargetAt(index, file, offset) : undefined;
  const ormDeclaration = project.findOrmFieldDeclarationAt(file, offset);
  if (ormDeclaration) {
    const variableIndex = index ?? buildVariableIndex(project, isCancelled);
    if (!variableIndex) return [];
    const resolution = project.resolveClassProperty(
      ormDeclaration.className,
      ormDeclaration.name,
    );
    return dedupeLocations(
      collectResolutionReferences(project, variableIndex, resolution, false, isCancelled),
    );
  }
  const hashDeclaration = project.findHashKeyDeclarationAt(file, offset);
  if (hashDeclaration) {
    const variableIndex = index ?? buildVariableIndex(project, isCancelled);
    if (!variableIndex) return [];
    return dedupeLocations(
      collectResolutionReferences(
        project,
        variableIndex,
        hashEntryResolution(hashDeclaration),
        false,
        isCancelled,
      ),
    );
  }
  if (variableTarget) {
    const parts = fieldTargetParts(variableTarget);
    if (parts?.name === 'core') {
      const targets = coreTargetsAt(project, file, offset);
      if (targets.length > 0) {
        return coreLocationsForClassesOrFallback(project, targets);
      }
      if (project.isModelChainClass(parts.className)) {
        return dedupeLocations(coreDefinitionLocations(project));
      }
    }
  }
  const coreOccurrence = coreOccurrenceAt(file, offset);
  if (coreOccurrence) {
    const targets = project.getCoreTargetClassesForOccurrence(file, coreOccurrence);
    if (targets.length > 0) {
      return coreLocationsForClassesOrFallback(project, targets);
    }
    const ownerClass = classNameAt(file.parse, coreOccurrence.range.start);
    if (project.isModelChainClass(ownerClass)) {
      return dedupeLocations(coreDefinitionLocations(project));
    }
  }
  if (coreVariablePropertyAt(project, file, offset)) {
    return dedupeLocations(coreDefinitionLocations(project));
  }
  const moduleProperty = moduleVariablePropertyAt(project, file, offset);
  if (moduleProperty?.binding) {
    return dedupeLocationsOrdered(
      modulePropertyLocations(project, moduleProperty.binding),
    );
  }
  const propertyHit = variablePropertyAt(file, offset);
  if (propertyHit) {
    const resolution = project.resolveVariablePropertySegment(
      file,
      propertyHit.occurrence,
      propertyHit.index,
    );
    if (resolution.core) {
      const roots = staticValueClasses(resolution.types).map(
        (value) => value.className,
      );
      return coreLocationsForClassesOrFallback(project, roots);
    }
    if (resolution.explicit) {
      const role =
        propertyHit.occurrence.kind === 'write' &&
        propertyHit.index === propertyHit.occurrence.propertyChain.length - 1
          ? 'write'
          : 'read';
      return dedupeLocations(explicitDefinitionLocations(resolution, role));
    }
    if (resolutionHasTargets(resolution)) {
      return dedupeLocationsOrdered(
        resolutionDefinitionLocations(project, index, resolution, isCancelled),
      );
    }
  }
  const variableName = variableNameOccurrenceAt(file, offset);
  if (variableName && variableName.rawName !== 'self') {
    const aliasClasses = project.getAliasTargetClasses(file, variableName, isCancelled);
    if (aliasClasses.length > 0) {
      return dedupeLocationsOrdered(
        aliasClasses.flatMap((className) =>
          project
            .findClassDeclarations(className)
            .map((decl) => locationAt(decl.file, decl.decl.nameRange)),
        ),
      );
    }
  }
  const receiverCall = callReceiverAt(file, offset);
  if (receiverCall) {
    const receiverClasses = project.getCallReceiverClasses(file, receiverCall);
    if (receiverClasses.length > 0) {
      return dedupeLocationsOrdered(
        receiverClasses.flatMap((className) =>
          project
            .findClassDeclarations(className)
            .map((decl) => locationAt(decl.file, decl.decl.nameRange)),
        ),
      );
    }
  }
  if (variableTarget && index && variableTarget.kind === 'field') {
    const parts = fieldTargetParts(variableTarget);
    if (parts) {
      const resolution = project.resolveClassProperty(parts.className, parts.name);
      if (resolution.explicit) {
        return dedupeLocations(
          explicitDefinitionLocations(resolution, occurrenceRoleAt(file, offset)),
        );
      }
    }
  }
  if (variableTarget && index && !bareReceiverResolution) {
    return dedupeLocations(variableDefinitionLocations(index, variableTarget));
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
    // Link-хелперы шаблона исполняются на контроллере: прямой вызов — на
    // рендерере, вызов с ресивером — на классе из цепи ресивера. definition
    // ведёт к @CLASS этого класса, как и переход по CONTROLLER.
    const rendererClasses = project.findTemplateDefaultCallReceiverClasses(file, call);
    if (rendererClasses.length > 0) {
      const rendererLocations = rendererClasses.flatMap((className) =>
        project
          .findClassDeclarations(className)
          .map((decl) => locationAt(decl.file, decl.decl.nameRange)),
      );
      if (rendererLocations.length > 0) {
        return dedupeLocationsOrdered(rendererLocations);
      }
    }
    const resolved = project.resolveCall(file, call);
    if (resolved.projectDeclarations.length > 0) {
      return dedupeLocations(projectMethodsToLocations(resolved.projectDeclarations));
    }
    // У каталожных/глобальных символов пустой definition.
    return [];
  }
  if (symbol.kind === 'chain-property') {
    const coreTargets = project.getCoreTargetClassesForCallSegment(
      file,
      symbol.call,
      symbol.segment,
    );
    if (coreTargets.length > 0) {
      return coreLocationsForClassesOrFallback(project, coreTargets);
    }
    if (coreCallAt(project, symbol.call, symbol.segment)) {
      return dedupeLocations(coreDefinitionLocations(project));
    }
    const resolution = project.resolveCallChainSegment(
      file,
      symbol.call,
      symbol.segment,
    );
    if (resolution.core) {
      return coreLocationsForClassesOrFallback(
        project,
        staticValueClasses(resolution.types).map((value) => value.className),
      );
    }
    const propertyLocations = propertyResolutionDefinitionLocations(
      project,
      index,
      resolution,
      isCancelled,
    );
    if (propertyLocations) return propertyLocations;
    if (symbol.segment === 0) {
      const classNames = staticValueClasses(resolution.types).map(
        (value) => value.className,
      );
      if (classNames.length > 0) {
        return dedupeLocationsOrdered(
          classNames.flatMap((className) =>
            project
              .findClassDeclarations(className)
              .map((decl) => locationAt(decl.file, decl.decl.nameRange)),
          ),
        );
      }
    }
    return [];
  }
  return [];
}

export function getDefinition(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  if (isCancelled?.()) return [];
  const locations = collectDefinition(workspace, uri, position, isCancelled);
  return isCancelled?.() ? [] : locations;
}

function collectReferences(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
  includeDeclaration = true,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  if (isCancelled?.()) return [];
  const { file, project } = workspace.locate(uri);
  if (!file || !project) return [];
  const offset = positionToOffset(file.text, position);
  if (project.isDynamicOffset(file, offset)) return [];
  if (isCancelled?.()) return [];
  const templateSymbol = project.findTemplateSymbolAt(file, offset);
  if (templateSymbol) {
    if (templateSymbol.kind === 'path-ref') {
      if (!templateSymbol.ref.targetPath) return [];
      const locations: TextRangeLocation[] = [];
      for (const candidateFile of project.getFiles()) {
        if (isCancelled?.()) return [];
        for (const ref of project.getTemplatePathRefs(candidateFile)) {
          if (ref.targetPath !== templateSymbol.ref.targetPath) continue;
          locations.push(locationAt(candidateFile, ref.pathRange));
        }
      }
      return dedupeLocations(locations);
    }
    if (templateSymbol.kind === 'context-usage') {
      const locations: TextRangeLocation[] = [];
      for (const keyLocation of project.getTemplateContextDefinitionLocations(
        file,
        templateSymbol.usage,
      )) {
        const keyFile = project.getFile(keyLocation.uri);
        const key = keyFile
          ? project.findTemplateContextKeyByRange(keyFile, {
              start: positionToOffset(keyFile.text, keyLocation.range.start),
              end: positionToOffset(keyFile.text, keyLocation.range.end),
            })
          : undefined;
        if (key) {
          locations.push(...project.getTemplateContextReferenceLocations(key, true));
        } else {
          locations.push(keyLocation);
        }
      }
      return dedupeLocations(locations);
    }
    return dedupeLocations(
      project.getTemplateContextReferenceLocations(templateSymbol.key, includeDeclaration),
    );
  }
  const pathReferences = (targetPath: string | undefined): TextRangeLocation[] =>
    targetPath ? classDefPathReferences(project, targetPath, isCancelled) : [];
  const moduleDef = project.findModuleClassDefAt(file, offset);
  if (moduleDef) {
    const binding = moduleDef.binding;
    if (moduleDef.part === 'class') {
      return classReferences(project, [binding.className], includeDeclaration, isCancelled);
    }
    if (moduleDef.part === 'path') {
      return pathReferences(binding.classDef?.targetPath);
    }
    return moduleBindingReferences(project, binding, includeDeclaration, isCancelled);
  }
  const literalHit = project.findClassDefLiteralAt(file, offset);
  if (literalHit) {
    if (literalHit.part === 'class') {
      return classReferences(project, [literalHit.literal.classDef.className], includeDeclaration, isCancelled);
    }
    if (literalHit.part === 'path') {
      return pathReferences(literalHit.literal.classDef.targetPath);
    }
    return [];
  }
  const staticReferences = staticFieldReferencesAt(
    project,
    file,
    offset,
    includeDeclaration,
    isCancelled,
  );
  if (staticReferences) return dedupeLocations(staticReferences);
  const bareReceiverCall = callReceiverAt(file, offset);
  const bareReceiverResolution = bareReceiverCall
    ? project.resolveBareReceiverProperty(file, bareReceiverCall)
    : undefined;
  if (bareReceiverResolution && resolutionHasTargets(bareReceiverResolution)) {
    const receiverIndex = buildVariableIndex(project, isCancelled);
    if (!receiverIndex) return [];
    if (bareReceiverResolution.methods.length > 0) {
      return dedupeLocations(
        referencesForProjectMethod(project, bareReceiverResolution.methods, includeDeclaration, isCancelled),
      );
    }
    if (bareReceiverResolution.catalogMethod) {
      return dedupeLocations(
        referencesForCatalogMethod(
          project,
          bareReceiverResolution.catalogMethod.className,
          bareReceiverResolution.catalogMethod.methodName,
          isCancelled,
        ),
      );
    }
    return dedupeLocations(
      collectResolutionReferences(
        project,
        receiverIndex,
        bareReceiverResolution,
        includeDeclaration,
        isCancelled,
      ),
    );
  }
  const hasVariable = mayHaveVariableAt(file, offset);
  const index = hasVariable ? buildVariableIndex(project, isCancelled) : undefined;
  if (hasVariable && !index) return [];
  const variableTarget = index ? findVariableTargetAt(index, file, offset) : undefined;
  const ormDeclaration = project.findOrmFieldDeclarationAt(file, offset);
  if (ormDeclaration) {
    const variableIndex = index ?? buildVariableIndex(project, isCancelled);
    if (!variableIndex) return [];
    const resolution = project.resolveClassProperty(
      ormDeclaration.className,
      ormDeclaration.name,
    );
    return dedupeLocations(
      collectResolutionReferences(
        project,
        variableIndex,
        resolution,
        includeDeclaration,
        isCancelled,
      ),
    );
  }
  const exportedDeclaration = project.findExportedFieldDeclarationAt(file, offset);
  if (exportedDeclaration) {
    return dedupeLocations(
      collectResolutionReferences(
        project,
        index,
        exportedFieldResolution([exportedDeclaration]),
        includeDeclaration,
        isCancelled,
      ),
    );
  }
  const hashDeclaration = project.findHashKeyDeclarationAt(file, offset);
  if (hashDeclaration) {
    const variableIndex = index ?? buildVariableIndex(project, isCancelled);
    if (!variableIndex) return [];
    return dedupeLocations(
      collectResolutionReferences(
        project,
        variableIndex,
        hashEntryResolution(hashDeclaration),
        includeDeclaration,
        isCancelled,
      ),
    );
  }
  if (variableTarget) {
    const parts = fieldTargetParts(variableTarget);
    if (parts?.name === 'core') {
      const targets = coreTargetsAt(project, file, offset);
      if (targets.length > 0) {
        return dedupeLocations(collectCoreReferences(project, includeDeclaration, targets, isCancelled));
      }
      if (project.isModelChainClass(parts.className)) {
        return collectCoreReferences(project, includeDeclaration, undefined, isCancelled);
      }
    }
  }
  const coreOccurrence = coreOccurrenceAt(file, offset);
  if (coreOccurrence) {
    const targets = project.getCoreTargetClassesForOccurrence(file, coreOccurrence);
    if (targets.length > 0) {
      return dedupeLocations(collectCoreReferences(project, includeDeclaration, targets, isCancelled));
    }
  }
  if (coreVariablePropertyAt(project, file, offset)) {
    return collectCoreReferences(project, includeDeclaration, undefined, isCancelled);
  }
  const moduleProperty = moduleVariablePropertyAt(project, file, offset);
  if (moduleProperty?.binding) {
    return moduleBindingReferences(
      project,
      moduleProperty.binding,
      includeDeclaration,
      isCancelled,
    );
  }
  const propertyHit = variablePropertyAt(file, offset);
  if (propertyHit) {
    const resolution = project.resolveVariablePropertySegment(
      file,
      propertyHit.occurrence,
      propertyHit.index,
    );
    if (resolution.core) {
      const roots = staticValueClasses(resolution.types).map(
        (value) => value.className,
      );
      return dedupeLocations(
        collectCoreReferences(project, includeDeclaration, roots.length > 0 ? roots : undefined, isCancelled),
      );
    }
    if (resolution.methods.length > 0) {
      return dedupeLocations(
        referencesForProjectMethod(project, resolution.methods, includeDeclaration, isCancelled),
      );
    }
    if (resolution.catalogMethod) {
      return dedupeLocations(
        referencesForCatalogMethod(
          project,
          resolution.catalogMethod.className,
          resolution.catalogMethod.methodName,
          isCancelled,
        ),
      );
    }
    if (resolutionHasTargets(resolution)) {
      return dedupeLocations(
        collectResolutionReferences(
          project,
          index,
          resolution,
          includeDeclaration,
          isCancelled,
        ),
      );
    }
  }
  if (variableTarget && index && variableTarget.kind === 'field') {
    const parts = fieldTargetParts(variableTarget);
    if (parts) {
      const resolution = project.resolveClassProperty(parts.className, parts.name);
      if (resolution.explicit) {
        return dedupeLocations(
          collectResolutionReferences(
            project,
            index,
            resolution,
            includeDeclaration,
            isCancelled,
          ),
        );
      }
    }
  }
  if (variableTarget && index) {
    return dedupeLocations(
      variableReferenceLocations(index, variableTarget, includeDeclaration),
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
    const locations = classReferences(project, [symbol.name], includeDeclaration, isCancelled);
    const coreLocations = collectCoreReferences(project, false, [symbol.name], isCancelled);
    return dedupeLocations([...locations, ...coreLocations]);
  }
  if (symbol.kind === 'base-class') {
    return classReferences(project, symbol.names, includeDeclaration, isCancelled);
  }

  if (symbol.kind === 'method-decl') {
    const method = symbol.method;
    const decls = project.findMethodDeclarations(method.className, method.name);
    if (project.isTemplateClass(method.className)) {
      const family = project.collectTemplateMethodDeclarations(
        method.className,
        method.name,
      );
      return referencesForProjectMethod(
        project,
        family.length > 0 ? family : decls.length > 0 ? decls : [{ file, method }],
        includeDeclaration,
        isCancelled,
      );
    }
    if (method.name.startsWith('GET_') || method.name.startsWith('SET_')) {
      const propName = method.name.slice(4);
      const resolution = project.resolveClassProperty(method.className, propName);
      if (resolution.explicit) {
        const variableIndex = index ?? buildVariableIndex(project, isCancelled);
        if (!variableIndex) return [];
        return dedupeLocations([
          ...referencesForProjectMethod(
            project,
            decls.length > 0 ? decls : [{ file, method }],
            includeDeclaration,
            isCancelled,
          ),
          ...collectResolutionReferences(
            project,
            variableIndex,
            resolution,
            includeDeclaration,
            isCancelled,
          ),
        ]);
      }
    }
    return referencesForProjectMethod(project, decls.length > 0 ? decls : [{ file, method }], includeDeclaration, isCancelled);
  }

  if (symbol.kind === 'method-call') {
    const call = symbol.call;
    const resolved = project.resolveCall(file, call);
    if (resolved.projectDeclarations.length > 0) {
      const templateDeclarations = new Map<string, { file: IndexedFile; method: MethodDeclaration }>();
      for (const declaration of resolved.projectDeclarations) {
        if (!project.isTemplateClass(declaration.method.className)) continue;
        for (const related of project.collectTemplateMethodDeclarations(
          declaration.method.className,
          declaration.method.name,
        )) {
          const key = `${related.file.path}|${related.method.nameRange.start}|${related.method.nameRange.end}`;
          templateDeclarations.set(key, related);
        }
      }
      if (templateDeclarations.size > 0) {
        return referencesForProjectMethod(
          project,
          [...templateDeclarations.values()],
          includeDeclaration,
          isCancelled,
        );
      }
      return referencesForProjectMethod(project, resolved.projectDeclarations, includeDeclaration, isCancelled);
    }
    if (resolved.catalogClass && resolved.catalogMethod) {
      return referencesForCatalogMethod(
        project,
        resolved.catalogClass,
        resolved.catalogMethod,
        isCancelled,
      );
    }
    // Если позиция на части класса, classifyOffset вернул бы class.
    return [];
  }
  if (symbol.kind === 'chain-property') {
    const coreTargets = project.getCoreTargetClassesForCallSegment(
      file,
      symbol.call,
      symbol.segment,
    );
    if (coreTargets.length > 0) {
      return dedupeLocations(
        collectCoreReferences(project, includeDeclaration, coreTargets, isCancelled),
      );
    }
    if (coreCallAt(project, symbol.call, symbol.segment)) {
      return dedupeLocations(collectCoreReferences(project, includeDeclaration, undefined, isCancelled));
    }
    const resolution = project.resolveCallChainSegment(
      file,
      symbol.call,
      symbol.segment,
    );
    if (resolution.core) {
      const roots = staticValueClasses(resolution.types).map(
        (value) => value.className,
      );
      return dedupeLocations(
        collectCoreReferences(project, includeDeclaration, roots.length > 0 ? roots : undefined, isCancelled),
      );
    }
    if (!resolutionHasTargets(resolution)) return [];
    return dedupeLocations(
      collectResolutionReferences(
        project,
        index,
        resolution,
        includeDeclaration,
        isCancelled,
      ),
    );
  }
  return [];
}

export function getReferences(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
  includeDeclaration = true,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  if (isCancelled?.()) return [];
  const locations = collectReferences(
    workspace,
    uri,
    position,
    includeDeclaration,
    isCancelled,
  );
  return isCancelled?.() ? [] : locations;
}

function referencesForProjectMethod(
  project: ProjectIndex,
  declarations: Array<{ file: IndexedFile; method: MethodDeclaration }>,
  includeDeclaration: boolean,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  if (isCancelled?.()) return [];
  const targetKeys = new Set(
    declarations.map((d) => `${d.file.path}|${d.method.nameRange.start}|${d.method.nameRange.end}`),
  );
  const targetMethodName = declarations[0]?.method.name;
  const locations: TextRangeLocation[] = [];
  if (includeDeclaration) {
    for (const d of declarations) {
      if (project.isIgnoredPath(d.file.path)) continue;
      locations.push(locationAt(d.file, d.method.nameRange));
    }
  }
  if (!targetMethodName) return dedupeLocations(locations);
  for (const { file, call } of project.getAllCalls(isCancelled)) {
    if (isCancelled?.()) return [];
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
  for (const occurrence of project.getMethodReadOccurrences(targetMethodName, targetKeys, isCancelled)) {
    if (isCancelled?.()) return [];
    locations.push(locationAt(occurrence.file, occurrence.range));
  }
  return dedupeLocations(locations);
}

function referencesForCatalogMethod(
  project: ProjectIndex,
  catalogClass: string,
  catalogMethod: string,
  isCancelled?: CancellationCheck,
): TextRangeLocation[] {
  if (isCancelled?.()) return [];
  const locations: TextRangeLocation[] = [];
  for (const { file, call } of project.getAllCalls(isCancelled)) {
    if (isCancelled?.()) return [];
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
  for (const occurrence of project.getCatalogMethodReadOccurrences(
    catalogClass,
    catalogMethod,
    isCancelled,
  )) {
    if (isCancelled?.()) return [];
    locations.push(locationAt(occurrence.file, occurrence.range));
  }
  return dedupeLocations(locations);
}
