import {
  MethodDeclaration,
  ParseResult,
  Range,
  VariableOccurrence,
} from '@parser3-apus/parser';
import {
  ForeachBindingInfo,
  IndexedFile,
  OrmFieldDeclaration,
  ProjectIndex,
  TextRangeLocation,
  locationAt,
} from './project';
import {
  collectForeachScopes,
  findForeachDeclarationAt,
  findForeachVariableAt,
  foreachScopeVariable,
} from './foreach';
import { CancellationCheck } from './util';

export interface VariableDeclaration {
  name: string;
  range: Range;
}

export interface MethodVariableInfo {
  method: MethodDeclaration;
  key: string;
  className: string;
  localNames: Set<string>;
  declarations: VariableDeclaration[];
}

export interface VariableSite {
  file: IndexedFile;
  name: string;
  kind: 'local' | 'field';
  className: string;
  methodKey?: string;
  role: 'declaration' | 'read' | 'write';
  range: Range;
  source: 'declaration' | 'variable' | 'receiver';
}

export interface VariableHit {
  range: Range;
  key: string;
}

export interface VariableIndex {
  locals: Map<string, VariableSite[]>;
  fields: Map<string, VariableSite[]>;
  classAncestors: Map<string, string[]>;
  hitsByFile: Map<string, VariableHit[]>;
}

export interface VariableTarget {
  kind: 'local' | 'field';
  key: string;
}

export interface FieldSymbol {
  ownerClass: string;
  name: string;
  site: VariableSite;
}

export function methodKey(method: MethodDeclaration): string {
  return `${method.range.start}:${method.range.end}:${method.className}:${method.name}`;
}

export function isHashKeyOccurrence(occurrence: VariableOccurrence, text: string): boolean {
  return (
    occurrence.rawName === 'self' &&
    occurrence.propertyChain.length > 0 &&
    text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.'
  );
}

export function classNameAt(parsed: ParseResult, offset: number): string {
  const method = parsed.enclosingMethod(offset);
  if (method) return method.className;
  let className = 'MAIN';
  for (const decl of parsed.symbols.classes) {
    if (decl.range.start <= offset) className = decl.name;
  }
  return className;
}

export function buildMethodInfos(
  parsed: ParseResult,
  text: string,
  isCancelled?: CancellationCheck,
): Map<string, MethodVariableInfo> {
  const writesByMethod = new Map<string, Set<string>>();
  let steps = 0;
  for (const occurrence of parsed.symbols.variables) {
    if (++steps % 64 === 0 && isCancelled?.()) return new Map();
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

  const infos = new Map<string, MethodVariableInfo>();
  for (const method of parsed.symbols.methods) {
    if (++steps % 64 === 0 && isCancelled?.()) return new Map();
    const info: MethodVariableInfo = {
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

function localKey(file: IndexedFile, methodPart: string, name: string): string {
  return `local:${file.path}|${methodPart}|${name}`;
}

function fieldKey(className: string, name: string): string {
  return `field:${className}|${name}`;
}

export function parseFieldKey(key: string): { className: string; name: string } | undefined {
  const prefix = 'field:';
  if (!key.startsWith(prefix)) return undefined;
  const rest = key.slice(prefix.length);
  const separator = rest.indexOf('|');
  if (separator < 0) return undefined;
  return { className: rest.slice(0, separator), name: rest.slice(separator + 1) };
}

function enclosingMethodInfo(
  parsed: ParseResult,
  infos: Map<string, MethodVariableInfo>,
  offset: number,
): MethodVariableInfo | undefined {
  const method = parsed.enclosingMethod(offset);
  return method ? infos.get(methodKey(method)) : undefined;
}

interface VariableFileContribution {
  file: IndexedFile;
  text: string;
  parse: ParseResult;
  bindingsKey: string;
  ormKey: string;
  locals: Map<string, VariableSite[]>;
  fields: Map<string, VariableSite[]>;
  hits: VariableHit[];
}

interface VariableIndexCache {
  index: VariableIndex;
  files: Map<string, VariableFileContribution>;
  metadataGeneration: number;
  classesKey: string;
}

const variableIndexCaches = new WeakMap<ProjectIndex, VariableIndexCache>();

function foreachVariableKey(variable: ForeachBindingInfo['scope']['key']): string {
  return variable ? `${variable.name}:${variable.range.start}:${variable.range.end}` : '';
}

function foreachBindingsKey(bindings: ForeachBindingInfo[]): string {
  if (bindings.length === 0) return '';
  return bindings
    .map((binding) =>
      [
        binding.scope.call.range.start,
        binding.scope.call.range.end,
        foreachVariableKey(binding.scope.key),
        foreachVariableKey(binding.scope.value),
      ].join(':'),
    )
    .join('|');
}

function ormDeclarationsKey(declarations: OrmFieldDeclaration[]): string {
  if (declarations.length === 0) return '';
  return declarations
    .map(
      (declaration) =>
        `${declaration.className}|${declaration.name}|${declaration.range.start}|${declaration.range.end}`,
    )
    .join('|');
}

function buildFileContribution(
  project: ProjectIndex,
  file: IndexedFile,
  bindings: ForeachBindingInfo[],
  ormDeclarations: OrmFieldDeclaration[],
  bindingsKey: string,
  ormKey: string,
  isCancelled?: CancellationCheck,
): VariableFileContribution | undefined {
  if (isCancelled?.()) return undefined;
  const locals = new Map<string, VariableSite[]>();
  const fields = new Map<string, VariableSite[]>();
  const hits: VariableHit[] = [];

  const addLocal = (key: string, site: VariableSite): void => {
    const list = locals.get(key);
    if (list) list.push(site);
    else locals.set(key, [site]);
  };
  const addField = (site: VariableSite): void => {
    const key = fieldKey(site.className, site.name);
    const list = fields.get(key);
    if (list) list.push(site);
    else fields.set(key, [site]);
  };
  const addHit = (range: Range, key: string): void => {
    hits.push({ range, key });
  };

  const parsed = file.parse;
  const text = file.text;
  const infos = buildMethodInfos(parsed, text, isCancelled);
  if (isCancelled?.()) return undefined;
  const foreachScopes = bindings.map((binding) => binding.scope);

  for (const info of infos.values()) {
    for (const declaration of info.declarations) {
      const key = localKey(file, info.key, declaration.name);
      const site: VariableSite = {
        file,
        name: declaration.name,
        kind: 'local',
        className: info.className,
        methodKey: info.key,
        role: 'declaration',
        range: declaration.range,
        source: 'declaration',
      };
      addLocal(key, site);
      addHit(declaration.range, key);
    }
  }

  for (const binding of bindings) {
    const method = parsed.enclosingMethod(binding.scope.call.range.start);
    const className = method?.className ?? classNameAt(parsed, binding.scope.call.range.start);
    for (const variable of [binding.scope.key, binding.scope.value]) {
      if (!variable) continue;
      const key = foreachScopeVariable(binding.scope, variable);
      const site: VariableSite = {
        file,
        name: variable.name,
        kind: 'local',
        className,
        ...(method ? { methodKey: methodKey(method) } : {}),
        role: 'declaration',
        range: variable.range,
        source: 'declaration',
      };
      addLocal(key, site);
      addHit(variable.range, key);
    }
  }

  let steps = 0;
  const checkCancelled = (): boolean => {
    steps++;
    return steps % 256 === 0 && !!isCancelled?.();
  };

  for (const occurrence of parsed.symbols.variables) {
    if (checkCancelled()) return undefined;
    if (project.isDynamicOffset(file, occurrence.range.start)) continue;
    if (isHashKeyOccurrence(occurrence, text)) continue;
    const offset = occurrence.range.start;
    const role = occurrence.kind === 'write' ? 'write' : 'read';
    const info = enclosingMethodInfo(parsed, infos, offset);

    if (occurrence.rawName !== 'self') {
      const foreachName = occurrence.rawName || occurrence.name;
      if (foreachName) {
        const foreachHit = findForeachVariableAt(
          foreachScopes,
          occurrence.range.start,
          foreachName,
        );
        if (foreachHit) {
          const key = foreachScopeVariable(foreachHit.scope, foreachHit.binding);
          const hitRange: Range = {
            start: occurrence.range.start,
            end: occurrence.nameRange.end,
          };
          const className = info?.className ?? classNameAt(parsed, offset);
          const site: VariableSite = {
            file,
            name: foreachName,
            kind: 'local',
            className,
            ...(info ? { methodKey: info.key } : {}),
            role,
            range: hitRange,
            source: 'variable',
          };
          addLocal(key, site);
          addHit(hitRange, key);
          continue;
        }
      }
    }

    if (occurrence.rawName === 'self') {
      if (occurrence.propertyChain.length === 0) continue;
      const fieldName = occurrence.propertyChain[0]!;
      const fieldRange = occurrence.propertyNameRanges[0];
      if (!fieldRange) continue;
      const className = info?.className ?? classNameAt(parsed, offset);
      const site: VariableSite = {
        file,
        name: fieldName,
        kind: 'field',
        className,
        role,
        range: fieldRange,
        source: 'variable',
      };
      addField(site);
      addHit(fieldRange, fieldKey(className, fieldName));
      continue;
    }

    const baseName = occurrence.rawName || occurrence.name;
    if (!baseName) continue;
    const nextChar = text[occurrence.nameRange.end];
    if (nextChar === ':' && !occurrence.dynamicSegment) continue; // $request:uri, $env:PATH и другие namespaces
    if (!occurrence.nameRange || occurrence.nameRange.start === occurrence.nameRange.end) continue;

    const hitRange: Range = {
      start: occurrence.range.start,
      end: occurrence.nameRange.end,
    };
    if (info?.localNames.has(baseName)) {
      const key = localKey(file, info.key, baseName);
      const site: VariableSite = {
        file,
        name: baseName,
        kind: 'local',
        className: info.className,
        methodKey: info.key,
        role,
        range: hitRange,
        source: 'variable',
      };
      addLocal(key, site);
      addHit(hitRange, key);
    } else {
      const className = info?.className ?? classNameAt(parsed, offset);
      const site: VariableSite = {
        file,
        name: baseName,
        kind: 'field',
        className,
        role,
        range: hitRange,
        source: 'variable',
      };
      addField(site);
      addHit(hitRange, fieldKey(className, baseName));
    }
  }

  for (const call of parsed.symbols.calls) {
    if (checkCancelled()) return undefined;
    if (call.callSyntax !== 'method' || !call.receiverRange || call.staticField) continue;
    if (!call.receiverSegments || call.receiverSegments.length !== 1) continue;
    if (project.isDynamicOffset(file, call.range.start)) continue;
    const rawReceiver = call.receiverSegments[0];
    if (!rawReceiver) continue;
    const receiver = rawReceiver.startsWith('$') ? rawReceiver.slice(1) : rawReceiver;
    if (!receiver || receiver === 'self' || receiver === 'this') continue;
    const info = enclosingMethodInfo(parsed, infos, call.range.start);
    const range = call.receiverRange;
    const foreachHit = findForeachVariableAt(
      foreachScopes,
      call.range.start,
      receiver,
    );
    if (foreachHit) {
      const key = foreachScopeVariable(foreachHit.scope, foreachHit.binding);
      const className = info?.className ?? classNameAt(parsed, call.range.start);
      const site: VariableSite = {
        file,
        name: receiver,
        kind: 'local',
        className,
        ...(info ? { methodKey: info.key } : {}),
        role: 'read',
        range,
        source: 'receiver',
      };
      addLocal(key, site);
      addHit(range, key);
    } else if (info?.localNames.has(receiver)) {
      const key = localKey(file, info.key, receiver);
      const site: VariableSite = {
        file,
        name: receiver,
        kind: 'local',
        className: info.className,
        methodKey: info.key,
        role: 'read',
        range,
        source: 'receiver',
      };
      addLocal(key, site);
      addHit(range, key);
    } else {
      const className = info?.className ?? classNameAt(parsed, call.range.start);
      const site: VariableSite = {
        file,
        name: receiver,
        kind: 'field',
        className,
        role: 'read',
        range,
        source: 'receiver',
      };
      addField(site);
      addHit(range, fieldKey(className, receiver));
    }
  }

  for (const declaration of ormDeclarations) {
    if (isCancelled?.()) return undefined;
    const site: VariableSite = {
      file: declaration.file,
      name: declaration.name,
      kind: 'field',
      className: declaration.className,
      role: 'declaration',
      range: declaration.range,
      source: 'declaration',
    };
    addField(site);
    addHit(declaration.range, fieldKey(declaration.className, declaration.name));
  }

  return {
    file,
    text,
    parse: parsed,
    bindingsKey,
    ormKey,
    locals,
    fields,
    hits,
  };
}

function removeFileSites(
  sites: Map<string, VariableSite[]>,
  path: string,
  keys: Iterable<string>,
): void {
  for (const key of keys) {
    const list = sites.get(key);
    if (!list) continue;
    const remaining = list.filter((site) => site.file.path !== path);
    if (remaining.length === 0) sites.delete(key);
    else if (remaining.length !== list.length) sites.set(key, remaining);
  }
}

function addSites(
  target: Map<string, VariableSite[]>,
  additions: Iterable<[string, VariableSite[]]>,
): void {
  for (const [key, sites] of additions) {
    const existing = target.get(key);
    if (existing) existing.push(...sites);
    else target.set(key, [...sites]);
  }
}

function removeFileContribution(
  cache: VariableIndexCache,
  path: string,
  contribution: VariableFileContribution,
): void {
  removeFileSites(cache.index.locals, path, contribution.locals.keys());
  removeFileSites(cache.index.fields, path, contribution.fields.keys());
  cache.index.hitsByFile.delete(path);
}

function addFileContribution(cache: VariableIndexCache, contribution: VariableFileContribution): void {
  addSites(cache.index.locals, contribution.locals);
  addSites(cache.index.fields, contribution.fields);
  cache.index.hitsByFile.set(contribution.file.path, contribution.hits);
}

export function buildVariableIndex(
  project: ProjectIndex,
  isCancelled?: CancellationCheck,
): VariableIndex | undefined {
  if (isCancelled?.()) return undefined;
  let cache = variableIndexCaches.get(project);
  if (!cache) {
    const index: VariableIndex = {
      locals: new Map(),
      fields: new Map(),
      classAncestors: new Map(),
      hitsByFile: new Map(),
    };
    cache = { index, files: new Map(), metadataGeneration: -1, classesKey: '' };
    variableIndexCaches.set(project, cache);
  }

  const currentCache = cache;
  const abortAndInvalidate = (): undefined => {
    currentCache.metadataGeneration = -1;
    return undefined;
  };

  const ormDeclarations = project.getOrmFieldDeclarations(isCancelled);
  if (isCancelled?.()) return abortAndInvalidate();
  const ormByFile = new Map<string, OrmFieldDeclaration[]>();
  for (const declaration of ormDeclarations) {
    if (isCancelled?.()) return abortAndInvalidate();
    const list = ormByFile.get(declaration.file.path) ?? [];
    list.push(declaration);
    ormByFile.set(declaration.file.path, list);
  }

  const currentFiles = project.getFiles();
  const seen = new Set<string>();
  let changed = false;
  for (const file of currentFiles) {
    if (isCancelled?.()) return abortAndInvalidate();
    seen.add(file.path);
    const bindings = project.getForeachBindings(file);
    const bindingsKey = foreachBindingsKey(bindings);
    const orm = ormByFile.get(file.path) ?? [];
    const ormKey = ormDeclarationsKey(orm);
    const existing = currentCache.files.get(file.path);
    if (
      existing &&
      existing.file === file &&
      existing.text === file.text &&
      existing.parse === file.parse &&
      existing.bindingsKey === bindingsKey &&
      existing.ormKey === ormKey
    ) {
      continue;
    }
    const contribution = buildFileContribution(
      project,
      file,
      bindings,
      orm,
      bindingsKey,
      ormKey,
      isCancelled,
    );
    if (!contribution) return abortAndInvalidate();
    if (existing) removeFileContribution(currentCache, file.path, existing);
    addFileContribution(currentCache, contribution);
    currentCache.files.set(file.path, contribution);
    changed = true;
  }

  for (const [path, existing] of [...currentCache.files]) {
    if (seen.has(path)) continue;
    removeFileContribution(currentCache, path, existing);
    currentCache.files.delete(path);
    changed = true;
  }

  const metadataGeneration = project.getMetadataGeneration();
  const metadataChanged = metadataGeneration !== currentCache.metadataGeneration;
  if (changed || metadataChanged) {
    const classes = new Set<string>();
    for (const key of currentCache.index.fields.keys()) {
      const parsed = parseFieldKey(key);
      if (parsed) classes.add(parsed.className);
    }
    const classesKey = [...classes].sort().join('|');
    if (classesKey !== currentCache.classesKey || metadataChanged) {
      currentCache.index.classAncestors.clear();
      for (const className of classes) {
        if (isCancelled?.()) return abortAndInvalidate();
        currentCache.index.classAncestors.set(className, project.getClassAncestors(className));
      }
      currentCache.classesKey = classesKey;
    }
  }
  if (isCancelled?.()) return abortAndInvalidate();
  currentCache.metadataGeneration = metadataGeneration;
  return currentCache.index;
}

export function mayHaveVariableAt(file: IndexedFile, offset: number): boolean {
  const foreachScopes = collectForeachScopes(file.parse, file.text);
  if (findForeachDeclarationAt(foreachScopes, offset)) return true;
  for (const occurrence of file.parse.symbols.variables) {
    if (offset >= occurrence.range.start && offset <= occurrence.range.end) return true;
  }
  for (const method of file.parse.symbols.methods) {
    for (const parameter of method.parameters) {
      if (offset >= parameter.nameRange.start && offset <= parameter.nameRange.end) return true;
    }
    for (const local of method.locals) {
      if (offset >= local.nameRange.start && offset <= local.nameRange.end) return true;
    }
    if (
      method.explicitResultRange &&
      offset >= method.explicitResultRange.start &&
      offset <= method.explicitResultRange.end
    ) {
      return true;
    }
  }
  for (const call of file.parse.symbols.calls) {
    if (
      call.callSyntax === 'method' &&
      !call.staticField &&
      call.receiverRange &&
      call.receiverSegments &&
      call.receiverSegments.length === 1 &&
      offset >= call.receiverRange.start &&
      offset <= call.receiverRange.end
    ) {
      return true;
    }
  }
  return false;
}

export function findVariableTargetAt(
  index: VariableIndex,
  file: IndexedFile,
  offset: number,
): VariableTarget | undefined {
  const hits = index.hitsByFile.get(file.path);
  if (!hits) return undefined;
  let best: VariableHit | undefined;
  for (const hit of hits) {
    if (offset < hit.range.start || offset > hit.range.end) continue;
    if (
      !best ||
      hit.range.end - hit.range.start < best.range.end - best.range.start
    ) {
      best = hit;
    }
  }
  if (!best) return undefined;
  return {
    kind: best.key.startsWith('field:') ? 'field' : 'local',
    key: best.key,
  };
}

function fieldTargetClasses(index: VariableIndex, key: string): string[] {
  const parsed = parseFieldKey(key);
  if (!parsed) return [];
  return [parsed.className, ...(index.classAncestors.get(parsed.className) ?? [])];
}

function fieldTargetSites(index: VariableIndex, key: string): VariableSite[] {
  const parsed = parseFieldKey(key);
  if (!parsed) return [];
  const sites: VariableSite[] = [];
  for (const className of fieldTargetClasses(index, key)) {
    sites.push(...(index.fields.get(fieldKey(className, parsed.name)) ?? []));
  }
  return sites;
}

export function variableDefinitionLocations(
  index: VariableIndex,
  target: VariableTarget,
): TextRangeLocation[] {
  if (target.kind === 'local') {
    const sites = index.locals.get(target.key) ?? [];
    const declarations = sites.filter((site) => site.role === 'declaration');
    const chosen =
      declarations.length > 0
        ? declarations
        : sites.filter((site) => site.role === 'write');
    return chosen.map((site) => locationAt(site.file, site.range));
  }
  const sites = fieldTargetSites(index, target.key);
  const declarations = sites.filter(
    (site) => site.role === 'declaration' && site.source === 'declaration',
  );
  const chosen =
    declarations.length > 0
      ? declarations
      : sites.filter((site) => site.role === 'write');
  return chosen.map((site) => locationAt(site.file, site.range));
}

export function variableReferenceLocations(
  index: VariableIndex,
  target: VariableTarget,
  includeDeclaration: boolean,
): TextRangeLocation[] {
  const sites =
    target.kind === 'local'
      ? (index.locals.get(target.key) ?? [])
      : fieldTargetSites(index, target.key);
  return sites
    .filter((site) => includeDeclaration || site.role !== 'declaration')
    .map((site) => locationAt(site.file, site.range));
}

function isContentFieldSite(site: VariableSite): boolean {
  if (site.source === 'receiver') return false;
  if (site.className === 'MAIN') return false;
  const method = site.file.parse.enclosingMethod(site.range.start);
  if (method?.implicitMain) return false;
  return true;
}

export function listFieldSymbols(index: VariableIndex): FieldSymbol[] {
  const contentFields = new Map<string, VariableSite[]>();
  for (const [key, sites] of index.fields) {
    const content = sites.filter(isContentFieldSite);
    if (content.length > 0) contentFields.set(key, content);
  }

  const byOwner = new Map<string, { ownerClass: string; name: string; sites: VariableSite[] }>();
  for (const [key, sites] of contentFields) {
    const parsed = parseFieldKey(key);
    if (!parsed) continue;
    const ancestors = index.classAncestors.get(parsed.className) ?? [];
    const ownerClass =
      ancestors.find((ancestor) => contentFields.has(fieldKey(ancestor, parsed.name))) ??
      parsed.className;
    const ownerKey = fieldKey(ownerClass, parsed.name);
    let entry = byOwner.get(ownerKey);
    if (!entry) {
      entry = { ownerClass, name: parsed.name, sites: [] };
      byOwner.set(ownerKey, entry);
    }
    entry.sites.push(...sites);
  }

  const out: FieldSymbol[] = [];
  for (const entry of byOwner.values()) {
    const writes = entry.sites.filter((site) => site.role === 'write');
    const target = (writes.length > 0 ? writes : entry.sites)[0];
    out.push({ ownerClass: entry.ownerClass, name: entry.name, site: target });
  }
  return out;
}
