import {
  MethodDeclaration,
  ParseResult,
  Range,
  VariableOccurrence,
} from '@parser3-apus/parser';
import {
  IndexedFile,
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

export function buildMethodInfos(parsed: ParseResult, text: string): Map<string, MethodVariableInfo> {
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

  const infos = new Map<string, MethodVariableInfo>();
  for (const method of parsed.symbols.methods) {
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

function parseFieldKey(key: string): { className: string; name: string } | undefined {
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

type RawHit =
  | { file: IndexedFile; range: Range; key: string }
  | { file: IndexedFile; range: Range; className: string; fieldName: string };

export function buildVariableIndex(project: ProjectIndex): VariableIndex {
  const locals = new Map<string, VariableSite[]>();
  const fields = new Map<string, VariableSite[]>();
  const hitsByFile = new Map<string, RawHit[]>();
  const seenClasses = new Set<string>();

  const addLocal = (key: string, site: VariableSite): void => {
    const list = locals.get(key);
    if (list) list.push(site);
    else locals.set(key, [site]);
  };
  const addField = (site: VariableSite): void => {
    const key = fieldKey(site.className, site.name);
    seenClasses.add(site.className);
    const list = fields.get(key);
    if (list) list.push(site);
    else fields.set(key, [site]);
  };
  const addHit = (hit: RawHit): void => {
    const list = hitsByFile.get(hit.file.path);
    if (list) list.push(hit);
    else hitsByFile.set(hit.file.path, [hit]);
  };

  for (const file of project.getFiles()) {
    const parsed = file.parse;
    const text = file.text;
    const infos = buildMethodInfos(parsed, text);
    const foreachBindings = project.getForeachBindings(file);
    const foreachScopes = foreachBindings.map((binding) => binding.scope);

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
        addHit({ file, range: declaration.range, key });
      }
    }

    for (const binding of foreachBindings) {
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
        addHit({ file, range: variable.range, key });
      }
    }

    for (const occurrence of parsed.symbols.variables) {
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
            addHit({ file, range: hitRange, key });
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
        addHit({ file, range: fieldRange, className, fieldName });
        continue;
      }

      const baseName = occurrence.rawName || occurrence.name;
      if (!baseName) continue;
      const nextChar = text[occurrence.nameRange.end];
      if (nextChar === ':') continue; // $request:uri, $env:PATH и другие namespaces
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
        addHit({ file, range: hitRange, key });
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
        addHit({ file, range: hitRange, className, fieldName: baseName });
      }
    }

    for (const call of parsed.symbols.calls) {
      if (call.callSyntax !== 'method' || !call.receiverRange) continue;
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
        addHit({ file, range, key });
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
        addHit({ file, range, key });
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
        addHit({ file, range, className, fieldName: receiver });
      }
    }
  }

  for (const declaration of project.getOrmFieldDeclarations()) {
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
    addHit({
      file: declaration.file,
      range: declaration.range,
      className: declaration.className,
      fieldName: declaration.name,
    });
  }

  const classAncestors = new Map<string, string[]>();
  for (const className of seenClasses) {
    classAncestors.set(className, project.getClassAncestors(className));
  }

  const finalizedHits = new Map<string, VariableHit[]>();
  for (const [filePath, rawList] of hitsByFile) {
    finalizedHits.set(
      filePath,
      rawList.map((raw) =>
        'key' in raw
          ? { range: raw.range, key: raw.key }
          : { range: raw.range, key: fieldKey(raw.className, raw.fieldName) },
      ),
    );
  }

  return { locals, fields, classAncestors, hitsByFile: finalizedHits };
}

export function mayHaveVariableAt(file: IndexedFile, offset: number): boolean {
  const foreachScopes = collectForeachScopes(file.parse, file.text);
  if (foreachScopes.length > 0 && findForeachDeclarationAt(foreachScopes, offset)) {
    return true;
  }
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
