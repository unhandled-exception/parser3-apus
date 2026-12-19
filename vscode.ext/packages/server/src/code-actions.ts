import * as path from 'path';
import { positionToOffset } from '@parser3-apus/parser';
import {
  CodeAction,
  CodeActionKind,
  TextEdit,
  WorkspaceEdit,
} from 'vscode-languageserver/node';
import {
  ChainSegmentResolution,
  IndexedFile,
  ProjectIndex,
  ProjectMethodDeclaration,
  WorkspaceManager,
  rangeToLsp,
} from './project';
import {
  VariableIndex,
  buildVariableIndex,
  findVariableTargetAt,
} from './variables';

interface PropertyAccess {
  className: string;
  propertyName: string;
  role: 'read' | 'write';
  getters: ProjectMethodDeclaration[];
  setters: ProjectMethodDeclaration[];
}

function propertyNameFromKey(key: string): { className: string; name: string } | undefined {
  const prefix = 'field:';
  if (!key.startsWith(prefix)) return undefined;
  const rest = key.slice(prefix.length);
  const separator = rest.indexOf('|');
  if (separator < 0) return undefined;
  return { className: rest.slice(0, separator), name: rest.slice(separator + 1) };
}

function explicitNames(
  project: ProjectIndex,
  className: string,
  propertyName: string,
): { getters: ProjectMethodDeclaration[]; setters: ProjectMethodDeclaration[] } {
  return project.findExplicitProperty(className, propertyName) ?? {
    getters: [],
    setters: [],
  };
}

function propertyAccessFromResolution(
  project: ProjectIndex,
  resolution: ChainSegmentResolution,
  role: 'read' | 'write',
): PropertyAccess | undefined {
  if (resolution.core || resolution.modules.length > 0 || resolution.hashKeys.length > 0) {
    return undefined;
  }
  if (resolution.explicit && resolution.explicitName) {
    const declaration = resolution.getters[0] ?? resolution.setters[0];
    if (!declaration) return undefined;
    const names = explicitNames(
      project,
      declaration.method.className,
      resolution.explicitName,
    );
    return {
      className: declaration.method.className,
      propertyName: resolution.explicitName,
      role,
      getters: names.getters.length > 0 ? names.getters : resolution.getters,
      setters: names.setters.length > 0 ? names.setters : resolution.setters,
    };
  }
  if (
    resolution.fields.length === 0 &&
    (resolution.methods.length > 0 || resolution.catalogMethod)
  ) {
    return undefined;
  }
  const candidates =
    resolution.fields.length > 0 ? resolution.fields : resolution.unresolvedFields;
  if (candidates.length !== 1) return undefined;
  const target = candidates[0]!;
  const names = explicitNames(project, target.className, target.fieldName);
  return {
    className: target.className,
    propertyName: target.fieldName,
    role,
    getters: names.getters,
    setters: names.setters,
  };
}

function propertyAccessAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  index: VariableIndex,
): PropertyAccess | undefined {
  for (const occurrence of file.parse.symbols.variables) {
    for (let i = 0; i < occurrence.propertyNameRanges.length; i++) {
      const range = occurrence.propertyNameRanges[i]!;
      if (offset < range.start || offset > range.end) continue;
      const isDollarDot =
        file.text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.';
      const resolution = project.resolveVariablePropertySegment(file, occurrence, i);
      if (
        isDollarDot &&
        (occurrence.kind === 'write' ||
          (resolution.methods.length === 0 && !resolution.catalogMethod))
      ) {
        return undefined;
      }
      const role: 'read' | 'write' =
        occurrence.kind === 'write' && i === occurrence.propertyChain.length - 1
          ? 'write'
          : 'read';
      return propertyAccessFromResolution(project, resolution, role);
    }
  }
  for (const occurrence of file.parse.symbols.variables) {
    if (occurrence.propertyChain.length !== 0) continue;
    if (offset < occurrence.nameRange.start || offset > occurrence.nameRange.end) continue;
    if (occurrence.rawName === 'self') continue;
    const target = findVariableTargetAt(index, file, occurrence.range.start);
    if (target?.kind !== 'field') return undefined;
    const parsed = propertyNameFromKey(target.key);
    if (!parsed) return undefined;
    const names = explicitNames(project, parsed.className, parsed.name);
    return {
      className: parsed.className,
      propertyName: parsed.name,
      role: occurrence.kind === 'write' ? 'write' : 'read',
      getters: names.getters,
      setters: names.setters,
    };
  }
  const callHit = project.findCallAt(file, offset);
  if (callHit?.part === 'receiver') {
    const call = callHit.call;
    if (call.receiverSegments && call.receiverSegments.length >= 2) {
      const segment = project.findChainSegmentAt(file, call, offset);
      if (segment !== undefined && segment >= 1) {
        const resolution = project.resolveCallChainSegment(file, call, segment);
        return propertyAccessFromResolution(project, resolution, 'read');
      }
    } else if (
      call.receiverSegments &&
      call.receiverSegments.length === 1 &&
      call.receiverRange
    ) {
      const resolution = project.resolveBareReceiverProperty(file, call);
      if (resolution) {
        return propertyAccessFromResolution(project, resolution, 'read');
      }
    }
  }
  return undefined;
}

function insertMethodIntoClass(
  project: ProjectIndex,
  currentFile: IndexedFile,
  className: string,
  methodLines: string[],
): { file: IndexedFile; range: ReturnType<typeof rangeToLsp>; newText: string } | undefined {
  const declarations = project.findClassDeclarations(className);
  if (declarations.length === 0) return undefined;
  const declaration =
    declarations.find((entry) => entry.file === currentFile) ?? declarations[0]!;
  const targetFile = declaration.file;

  const getSetMethods = targetFile.parse.symbols.methods
    .filter(
      (method) =>
        method.className === className &&
        (method.name.startsWith('GET_') || method.name.startsWith('SET_')),
    )
    .sort((a, b) => a.range.start - b.range.start);
  let insertOffset: number;
  if (getSetMethods.length > 0) {
    insertOffset = getSetMethods[getSetMethods.length - 1]!.range.end;
  } else {
    const nextClass = targetFile.parse.symbols.classes
      .filter((decl) => decl.range.start > declaration.decl.range.start)
      .sort((a, b) => a.range.start - b.range.start)[0];
    insertOffset = nextClass ? nextClass.range.start : targetFile.text.length;
  }
  const before = targetFile.text.slice(0, insertOffset);
  const after = targetFile.text.slice(insertOffset);
  const prefix = before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : before ? '\n\n' : '';
  const suffix = after.length === 0 ? '\n' : after.startsWith('\n') ? '\n' : '\n\n';
  const newText = `${prefix}${methodLines.join('\n')}${suffix}`;
  return {
    file: targetFile,
    range: rangeToLsp(targetFile, { start: insertOffset, end: insertOffset }),
    newText,
  };
}

function propertyActions(
  project: ProjectIndex,
  file: IndexedFile,
  access: PropertyAccess,
): CodeAction[] {
  const actions: CodeAction[] = [];
  const canCreateGet =
    access.getters.length === 0 &&
    (access.role === 'read' || access.setters.length > 0);
  const canCreateSet =
    access.setters.length === 0 &&
    (access.role === 'write' || access.getters.length > 0);
  const addEdit = (
    title: string,
    methodLines: string[],
    action: string,
  ): void => {
    const insertion = insertMethodIntoClass(
      project,
      file,
      access.className,
      methodLines,
    );
    if (!insertion) return;
    const edit: WorkspaceEdit = {
      changes: {
        [insertion.file.uri]: [
          TextEdit.replace(insertion.range, insertion.newText),
        ],
      },
    };
    actions.push({
      title,
      kind: CodeActionKind.QuickFix,
      edit,
      ...(action ? { data: action } : {}),
    });
  };
  if (canCreateGet) {
    addEdit(
      `Создать @GET_${access.propertyName}[]`,
      [`@GET_${access.propertyName}[]`, '  $result[]'],
      'create-get',
    );
  }
  if (canCreateSet) {
    addEdit(
      `Создать @SET_${access.propertyName}[aValue]`,
      [
        `@SET_${access.propertyName}[aValue]`,
        `  $self.${access.propertyName}[$aValue]`,
      ],
      'create-set',
    );
  }
  return actions;
}

function classReferenceAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
): string | undefined {
  for (const decl of file.parse.symbols.classes) {
    if (
      decl.baseName &&
      decl.baseRange &&
      offset >= decl.baseRange.start &&
      offset <= decl.baseRange.end
    ) {
      return decl.baseName;
    }
  }
  for (const ref of file.parse.symbols.classReferences) {
    if (offset >= ref.nameRange.start && offset <= ref.nameRange.end) {
      if (ref.name && ref.name !== 'BASE') return ref.name;
    }
  }
  for (const binding of project.getModuleBindings()) {
    if (binding.file !== file || !binding.classDef) continue;
    const classDef = binding.classDef;
    const range = classDef.classNameRange ?? classDef.range;
    if (offset >= range.start && offset <= range.end) {
      return binding.className;
    }
  }
  return undefined;
}

function fileReaches(
  project: ProjectIndex,
  fromPath: string,
  targetPath: string,
): boolean {
  if (fromPath === targetPath) return true;
  const adjacency = new Map<string, string[]>();
  for (const edge of project.getEdges()) {
    const list = adjacency.get(edge.fromPath) ?? [];
    list.push(edge.targetPath);
    adjacency.set(edge.fromPath, list);
  }
  const visited = new Set<string>();
  const queue = [fromPath];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    if (current === targetPath) return true;
    for (const next of adjacency.get(current) ?? []) {
      if (!visited.has(next)) queue.push(next);
    }
  }
  return false;
}

function useAction(
  project: ProjectIndex,
  file: IndexedFile,
  className: string,
): CodeAction | undefined {
  const declarations = project.findClassDeclarations(className);
  if (declarations.length !== 1) return undefined;
  const targetPath = declarations[0]!.file.path;
  if (targetPath === file.path) return undefined;
  if (fileReaches(project, file.path, targetPath)) return undefined;
  const relative = path
    .relative(path.dirname(file.path), targetPath)
    .split(path.sep)
    .join('/');
  const directives = file.parse.symbols.useDirectives;
  let insertOffset = 0;
  let newText = `@USE\n${relative}\n\n`;
  if (directives.length > 0) {
    const last = directives
      .slice()
      .sort((a, b) => a.pathRange.end - b.pathRange.end)
      .at(-1)!;
    const lineEnd = file.text.indexOf('\n', last.pathRange.end);
    if (lineEnd < 0) {
      insertOffset = file.text.length;
      newText = `\n@USE\n${relative}\n`;
    } else {
      insertOffset = lineEnd + 1;
      newText = `@USE\n${relative}\n`;
    }
  }
  const range = rangeToLsp(file, { start: insertOffset, end: insertOffset });
  return {
    title: `Добавить @USE (${relative})`,
    kind: CodeActionKind.QuickFix,
    edit: {
      changes: {
        [file.uri]: [TextEdit.replace(range, newText)],
      },
    },
  };
}

export function getCodeActions(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
): CodeAction[] {
  const { file, project } = workspace.locate(uri);
  if (!file || !project) return [];
  const offset = positionToOffset(file.text, position);
  if (project.isDynamicOffset(file, offset)) return [];
  const index = buildVariableIndex(project);
  const actions: CodeAction[] = [];
  const access = propertyAccessAt(project, file, offset, index);
  if (access) actions.push(...propertyActions(project, file, access));
  const className = classReferenceAt(project, file, offset);
  if (className) {
    const action = useAction(project, file, className);
    if (action) actions.push(action);
  }
  return actions;
}
