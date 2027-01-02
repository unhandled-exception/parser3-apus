import * as path from 'path';
import {
  ClassDeclaration,
  MethodDeclaration,
  Range,
  offsetToPosition,
  positionToOffset,
} from '@parser3-apus/parser';
import {
  CodeAction,
  CodeActionKind,
  Diagnostic,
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
import { DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES } from './class-prefixes';
import {
  DiagnosticRuleId,
  DiagnosticRuleSettings,
  SUPPRESSIBLE_RULES,
  collectDiagnostics,
  damerauLevenshtein,
  diagnosticRuleSettingsFor,
} from './diagnostics';
import {
  isMethodDocMarkerStrictClass,
  lineIndexContaining,
  methodDocMarkerLines,
  splitTextLines,
} from './doc-comments';
import { getNolintQuickFixInsertions } from './nolint';
import { commentedCodeMarkerInsertion } from './commented-code';
import type { NolintZoneKind } from './nolint';
import { CancellationCheck } from './util';

const BASE_DIRECTIVE_PATTERN = /^@BASE(?:\s|$)/;
const OPTIONS_DIRECTIVE_PATTERN = /^@OPTIONS(?:\s|$)/;

export interface PublishedDiagnosticsSnapshot {
  diagnostics: Diagnostic[];
  text?: string;
}

function diagnosticDedupeKey(diagnostic: Diagnostic): string {
  const code = typeof diagnostic.code === 'string' ? diagnostic.code : '';
  return `${code}|${diagnostic.range.start.line}:${diagnostic.range.start.character}:${diagnostic.range.end.line}:${diagnostic.range.end.character}|${diagnostic.message}`;
}

function diagnosticRange(file: IndexedFile, diagnostic: Diagnostic): Range {
  return {
    start: positionToOffset(file.text, diagnostic.range.start),
    end: positionToOffset(file.text, diagnostic.range.end),
  };
}

export function resolveCodeActionDiagnostics(
  file: IndexedFile,
  contextDiagnostics: readonly Diagnostic[],
  published: PublishedDiagnosticsSnapshot | undefined,
  rules: DiagnosticRuleSettings,
  isCancelled?: CancellationCheck,
  methodDocMarkerClassPrefixes?: readonly string[],
): Diagnostic[] {
  const diagnostics = new Map<string, Diagnostic>();
  const addDiagnostic = (diagnostic: Diagnostic): void => {
    if (diagnostic.source !== 'parser3-apus') return;
    diagnostics.set(diagnosticDedupeKey(diagnostic), diagnostic);
  };
  for (const diagnostic of contextDiagnostics) addDiagnostic(diagnostic);
  const publishedForText = published?.text === file.text;
  if (publishedForText) {
    for (const diagnostic of published.diagnostics) addDiagnostic(diagnostic);
  }
  if (!publishedForText && diagnostics.size === 0) {
    const fallbackRules = diagnosticRuleSettingsFor(
      SUPPRESSIBLE_RULES,
      rules,
    );
    for (const diagnostic of collectDiagnostics({
      file,
      rules: fallbackRules,
      ...(methodDocMarkerClassPrefixes ? { methodDocMarkerClassPrefixes } : {}),
      ...(isCancelled ? { isCancelled } : {}),
    })) {
      addDiagnostic(diagnostic);
    }
  }
  return [...diagnostics.values()];
}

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
  if (callHit?.part === 'receiver' && !callHit.call.staticField) {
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
    declarations.find((entry) => entry.file.path === currentFile.path) ?? declarations[0]!;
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

function hasAssignModuleCall(file: IndexedFile): boolean {
  return file.parse.symbols.calls.some((call) => call.methodName === 'assignModule');
}

function localClassReferenceAt(file: IndexedFile, offset: number): string | undefined {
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
    if (
      offset >= ref.nameRange.start &&
      offset <= ref.nameRange.end &&
      ref.name &&
      ref.name !== 'BASE'
    ) {
      return ref.name;
    }
  }
  return undefined;
}

function moduleClassReferenceAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  isCancelled?: CancellationCheck,
): string | undefined {
  if (!hasAssignModuleCall(file)) return undefined;
  for (const binding of project.getModuleBindings(isCancelled)) {
    if (binding.file.path !== file.path || !binding.classDef) continue;
    const classDef = binding.classDef;
    const range = classDef.classNameRange ?? classDef.range;
    if (offset >= range.start && offset <= range.end) {
      return binding.className;
    }
  }
  return undefined;
}

function classReferenceAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  isCancelled?: CancellationCheck,
): string | undefined {
  return (
    localClassReferenceAt(file, offset) ??
    moduleClassReferenceAt(project, file, offset, isCancelled)
  );
}

function fileReaches(
  project: ProjectIndex,
  fromPath: string,
  targetPath: string,
  isCancelled?: CancellationCheck,
): boolean {
  if (fromPath === targetPath) return true;
  const adjacency = new Map<string, string[]>();
  for (const edge of project.getEdges()) {
    if (isCancelled?.()) return false;
    const list = adjacency.get(edge.fromPath) ?? [];
    list.push(edge.targetPath);
    adjacency.set(edge.fromPath, list);
  }
  const visited = new Set<string>();
  const queue = [fromPath];
  while (queue.length > 0) {
    if (isCancelled?.()) return false;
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
  isCancelled?: CancellationCheck,
): CodeAction | undefined {
  const declarations = project.findClassDeclarations(className);
  if (declarations.length !== 1) return undefined;
  const targetPath = declarations[0]!.file.path;
  if (targetPath === file.path) return undefined;
  if (fileReaches(project, file.path, targetPath, isCancelled)) return undefined;
  if (isCancelled?.()) return undefined;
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

function localCandidatesAt(
  file: IndexedFile,
  offset: number,
): string[] {
  const method = file.parse.enclosingMethod(offset);
  if (!method) return [];
  const names = new Set<string>();
  for (const parameter of method.parameters) names.add(parameter.name);
  for (const local of method.locals) names.add(local.name);
  if (!method.allVarsLocal) return [...names];
  for (const occurrence of file.parse.symbols.variables) {
    if (occurrence.kind !== 'write' || occurrence.propertyChain.length !== 0) continue;
    if (occurrence.range.start < method.range.start || occurrence.range.end > method.range.end) {
      continue;
    }
    if (occurrence.rawName && occurrence.rawName !== 'self') names.add(occurrence.rawName);
  }
  return [...names];
}

function suggestionFromDiagnostic(diagnostic: Diagnostic): string | undefined {
  const data = diagnostic.data as { suggestion?: unknown } | undefined;
  return typeof data?.suggestion === 'string' ? data.suggestion : undefined;
}

interface SourceLine {
  start: number;
  end: number;
  content: string;
}

function classSourceLines(
  text: string,
  classStart: number,
  classEnd: number,
): SourceLine[] {
  const lines: SourceLine[] = [];
  const lineStart = Math.max(0, text.lastIndexOf('\n', classStart - 1) + 1);
  let cursor = lineStart;
  while (cursor < classEnd) {
    const newline = text.indexOf('\n', cursor);
    const rawEnd = newline < 0 || newline >= classEnd ? classEnd : newline + 1;
    const contentEnd = newline < 0 || newline >= classEnd ? classEnd : newline;
    lines.push({
      start: cursor,
      end: rawEnd,
      content: text.slice(cursor, contentEnd).replace(/\r$/, ''),
    });
    cursor = rawEnd;
  }
  return lines;
}

function missingLocalsQuickFix(
  file: IndexedFile,
  decl: ClassDeclaration,
): { offset: number; newText: string } {
  const text = file.text;
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const nextClassStart =
    file.parse.symbols.classes
      .filter((candidate) => candidate.range.start > decl.range.start)
      .sort((a, b) => a.range.start - b.range.start)[0]?.range.start ?? text.length;
  const lines = classSourceLines(text, decl.range.start, nextClassStart);
  const nameLine = lines.findIndex(
    (line) => decl.nameRange.start >= line.start && decl.nameRange.start < line.end,
  );
  if (nameLine < 0) {
    const lineEnd = text.indexOf('\n', decl.nameRange.end);
    const offset = lineEnd < 0 ? text.length : lineEnd + 1;
    return {
      offset,
      newText: `@OPTIONS${newline}locals${newline}`,
    };
  }
  const basePattern = BASE_DIRECTIVE_PATTERN;
  const optionsPattern = OPTIONS_DIRECTIVE_PATTERN;
  const nextDirectiveAfter = (index: number): number => {
    for (let i = index + 1; i < lines.length; i++) {
      if (lines[i].content.startsWith('@')) return i;
    }
    return lines.length;
  };
  const lastMeaningfulLine = (startIndex: number, keyword: string): number => {
    const endIndex = nextDirectiveAfter(startIndex);
    let last = startIndex;
    for (let i = startIndex; i < endIndex; i++) {
      const line = lines[i].content;
      if (i === startIndex) {
        if (line.slice(`@${keyword}`.length).trim().length > 0) last = i;
        continue;
      }
      if (line.trim().length > 0 && !line.startsWith('#')) last = i;
    }
    return last;
  };
  const baseIndex = lines.findIndex(
    (line, index) => index > nameLine && basePattern.test(line.content),
  );
  const optionsIndex = lines.findIndex(
    (line, index) => index > nameLine && optionsPattern.test(line.content),
  );
  if (optionsIndex >= 0) {
    const lastLine = lines[lastMeaningfulLine(optionsIndex, 'OPTIONS')];
    const endsWithNewline = lastLine.end > 0 && text[lastLine.end - 1] === '\n';
    return {
      offset: lastLine.end,
      newText: `${endsWithNewline ? '' : newline}locals${newline}`,
    };
  }
  let anchorIndex = nameLine;
  const docsEnd = baseIndex >= 0 ? baseIndex : nextDirectiveAfter(nameLine);
  for (let i = nameLine + 1; i < docsEnd; i++) {
    if (lines[i].content.startsWith('##')) anchorIndex = i;
  }
  if (baseIndex >= 0) anchorIndex = lastMeaningfulLine(baseIndex, 'BASE');
  const anchor = lines[anchorIndex];
  const hasNextLine = anchorIndex + 1 < lines.length;
  const nextIsBlank =
    hasNextLine && lines[anchorIndex + 1].content.trim().length === 0;
  const anchorEndsWithNewline = anchor.end > 0 && text[anchor.end - 1] === '\n';
  const prefix = anchorEndsWithNewline ? newline : `${newline}${newline}`;
  const suffix = !hasNextLine || nextIsBlank ? '' : newline;
  return {
    offset: anchor.end,
    newText: `${prefix}@OPTIONS${newline}locals${newline}${suffix}`,
  };
}

function implicitSelfBulkQuickFix(
  file: IndexedFile,
  diagnostic: Diagnostic,
  diagnostics: Diagnostic[],
  method: MethodDeclaration,
  name: string,
): CodeAction | undefined {
  const methodStart = offsetToPosition(file.text, method.range.start);
  const methodEnd = offsetToPosition(file.text, method.range.end);
  const comparePosition = (
    left: { line: number; character: number },
    right: { line: number; character: number },
  ): number =>
    left.line === right.line
      ? left.character - right.character
      : left.line - right.line;
  const seen = new Set<string>();
  const ranges: Range[] = [];
  for (const candidate of diagnostics) {
    if (
      candidate.source !== 'parser3-apus' ||
      candidate.code !== 'implicit-self-field' ||
      comparePosition(candidate.range.end, methodStart) < 0 ||
      comparePosition(candidate.range.start, methodEnd) > 0
    ) {
      continue;
    }
    const candidateRange = diagnosticRange(file, candidate);
    if (
      candidateRange.start < method.range.start ||
      candidateRange.end > method.range.end ||
      file.text.slice(candidateRange.start, candidateRange.end) !== name
    ) {
      continue;
    }
    const key = `${candidateRange.start}:${candidateRange.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ranges.push(candidateRange);
  }
  ranges.sort((a, b) => a.start - b.start);
  if (ranges.length < 2) return undefined;
  return {
    title: `Заменить все «$${name}» на «$self.${name}» в\u00a0методе`,
    kind: CodeActionKind.QuickFix,
    diagnostics: [diagnostic],
    edit: {
      changes: {
        [file.uri]: ranges.map((target) =>
          TextEdit.replace(rangeToLsp(file, target), `self.${name}`),
        ),
      },
    },
  };
}

function implicitSelfDiagnosticRanges(
  file: IndexedFile,
  diagnostics: Diagnostic[],
  name: string,
  accept: (range: Range) => boolean,
): Range[] {
  const lineStarts = [0];
  for (let index = 0; index < file.text.length; index++) {
    if (file.text[index] === '\n') lineStarts.push(index + 1);
  }
  const offsetAt = (line: number, character: number): number => {
    const lineStart = lineStarts[line];
    if (lineStart === undefined) return file.text.length;
    return Math.min(file.text.length, lineStart + Math.max(0, character));
  };
  const seen = new Set<string>();
  const ranges: Range[] = [];
  for (const candidate of diagnostics) {
    if (
      candidate.source !== 'parser3-apus' ||
      candidate.code !== 'implicit-self-field'
    ) {
      continue;
    }
    const candidateRange: Range = {
      start: offsetAt(candidate.range.start.line, candidate.range.start.character),
      end: offsetAt(candidate.range.end.line, candidate.range.end.character),
    };
    if (!accept(candidateRange)) continue;
    if (file.text.slice(candidateRange.start, candidateRange.end) !== name) continue;
    const key = `${candidateRange.start}:${candidateRange.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ranges.push(candidateRange);
  }
  ranges.sort((a, b) => a.start - b.start);
  return ranges;
}

function implicitSelfClassQuickFix(
  file: IndexedFile,
  diagnostic: Diagnostic,
  diagnostics: Diagnostic[],
  name: string,
  currentMethod: MethodDeclaration,
): CodeAction | undefined {
  const className = currentMethod.className;
  if (!className) return undefined;
  const ranges = implicitSelfDiagnosticRanges(
    file,
    diagnostics,
    name,
    (candidateRange) =>
      file.parse.enclosingMethod(candidateRange.start)?.className === className,
  );
  if (ranges.length < 2) return undefined;
  const hasOutsideCurrentMethod = ranges.some(
    (candidateRange) =>
      candidateRange.end <= currentMethod.range.start ||
      candidateRange.start >= currentMethod.range.end,
  );
  if (!hasOutsideCurrentMethod) return undefined;
  const isPartial = file.parse.symbols.classes.some(
    (declaration) =>
      declaration.name === className &&
      (declaration.isPartial || declaration.options.includes('partial')),
  );
  const location = isPartial
    ? `partial-классе ${className} (${path.basename(file.path)})`
    : `классе ${className}`;
  return {
    title: `Заменить все «$${name}» на «$self.${name}» в\u00a0${location}`,
    kind: CodeActionKind.QuickFix,
    diagnostics: [diagnostic],
    edit: {
      changes: {
        [file.uri]: ranges.map((target) =>
          TextEdit.replace(rangeToLsp(file, target), `self.${name}`),
        ),
      },
    },
  };
}

function deleteCommentLineQuickFix(
  file: IndexedFile,
  diagnostic: Diagnostic,
  range: Range,
): CodeAction | undefined {
  const lines = splitTextLines(file.text);
  const lineIndex = lineIndexContaining(lines, range.start);
  if (lineIndex < 0) return undefined;
  const line = lines[lineIndex]!;
  const hasNewline = line.end > line.start + line.content.length;
  const previous = !hasNewline && lineIndex > 0 ? lines[lineIndex - 1]! : undefined;
  const start = previous ? previous.start + previous.content.length : line.start;
  return {
    title: 'Удалить строку комментария',
    kind: CodeActionKind.QuickFix,
    diagnostics: [diagnostic],
    edit: {
      changes: {
        [file.uri]: [
          TextEdit.replace(rangeToLsp(file, { start, end: line.end }), ''),
        ],
      },
    },
  };
}

function specificDiagnosticQuickFixes(
  file: IndexedFile,
  diagnostic: Diagnostic,
  diagnostics: Diagnostic[],
  code: DiagnosticRuleId,
  range: Range,
  methodDocMarkerClassPrefixes?: readonly string[],
): CodeAction[] {
  const actions: CodeAction[] = [];
  if (code === 'undefined-local') {
    const name = file.text.slice(range.start, range.end);
    let best: { name: string; distance: number } | undefined;
    for (const candidate of localCandidatesAt(file, range.start)) {
      if (candidate === name) continue;
      const d = damerauLevenshtein(name, candidate);
      if (d <= Math.max(2, Math.floor(name.length / 3)) && (!best || d < best.distance)) {
        best = { name: candidate, distance: d };
      }
    }
    if (best) {
      actions.push({
        title: `Заменить на $${best.name}`,
        kind: CodeActionKind.QuickFix,
        diagnostics: [diagnostic],
        edit: {
          changes: {
            [file.uri]: [TextEdit.replace(rangeToLsp(file, range), best.name)],
          },
        },
      });
    }
  } else if (code === 'implicit-self-field') {
    const name = file.text.slice(range.start, range.end);
    actions.push({
      title: `Заменить на $self.${name}`,
      kind: CodeActionKind.QuickFix,
      diagnostics: [diagnostic],
      edit: {
        changes: {
          [file.uri]: [TextEdit.replace(rangeToLsp(file, range), `self.${name}`)],
        },
      },
    });
    const method = file.parse.enclosingMethod(range.start);
    if (method) {
      const bulk = implicitSelfBulkQuickFix(file, diagnostic, diagnostics, method, name);
      if (bulk) actions.push(bulk);
      const classBulk = implicitSelfClassQuickFix(
        file,
        diagnostic,
        diagnostics,
        name,
        method,
      );
      if (classBulk) actions.push(classBulk);
    }
  } else if (code === 'missing-locals') {
    const decl = file.parse.symbols.classes.find(
      (candidate) =>
        candidate.nameRange.start === range.start && candidate.nameRange.end === range.end,
    );
    if (decl) {
      const fix = missingLocalsQuickFix(file, decl);
      actions.push({
        title: 'Добавить @OPTIONS locals',
        kind: CodeActionKind.QuickFix,
        diagnostics: [diagnostic],
        edit: {
          changes: {
            [file.uri]: [
              TextEdit.replace(
                rangeToLsp(file, { start: fix.offset, end: fix.offset }),
                fix.newText,
              ),
            ],
          },
        },
      });
    }
  } else if (code === 'option-key' || code === 'method-doc-args') {
    const suggestion = suggestionFromDiagnostic(diagnostic);
    if (suggestion) {
      actions.push({
        title: `Заменить на «${suggestion}»`,
        kind: CodeActionKind.QuickFix,
        diagnostics: [diagnostic],
        edit: {
          changes: {
            [file.uri]: [TextEdit.replace(rangeToLsp(file, range), suggestion)],
          },
        },
      });
    }
    if (code === 'method-doc-args') {
      const deletion = deleteCommentLineQuickFix(file, diagnostic, range);
      if (deletion) actions.push(deletion);
    }
  } else if (code === 'untainted-html') {
    const call = file.parse.symbols.calls.find(
      (candidate) =>
        candidate.range.start === range.start &&
        candidate.methodRange.end === range.end,
    );
    if (call) {
      const original = file.text.slice(call.range.start, call.range.end);
      actions.push({
        title: 'Обернуть в ^taint[…]',
        kind: CodeActionKind.QuickFix,
        diagnostics: [diagnostic],
        edit: {
          changes: {
            [file.uri]: [
              TextEdit.replace(
                rangeToLsp(file, call.range),
                `^taint[${original}]`,
              ),
            ],
          },
        },
      });
    }
  } else if (code === 'commented-code') {
    const insertion = commentedCodeMarkerInsertion(file, range);
    if (insertion) {
      actions.push({
        title: 'Пометить как намеренный комментарий',
        kind: CodeActionKind.QuickFix,
        diagnostics: [diagnostic],
        edit: {
          changes: {
            [file.uri]: [
              TextEdit.replace(
                rangeToLsp(file, { start: insertion.offset, end: insertion.offset }),
                insertion.newText,
              ),
            ],
          },
        },
      });
    }
  } else if (code === 'method-doc-marker') {
    const action = methodDocMarkerQuickFix(
      file,
      diagnostic,
      range,
      methodDocMarkerClassPrefixes,
    );
    if (action) actions.push(action);
  }
  return actions;
}

function methodDocMarkerQuickFix(
  file: IndexedFile,
  diagnostic: Diagnostic,
  range: Range,
  methodDocMarkerClassPrefixes: readonly string[] = DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES,
): CodeAction | undefined {
  if (file.text.slice(range.start, range.end) !== '#') return undefined;
  const method = file.parse.enclosingMethod(range.start);
  if (!method || method.implicitMain) return undefined;
  const markerLines = methodDocMarkerLines(
    file,
    method,
    isMethodDocMarkerStrictClass(file, method, methodDocMarkerClassPrefixes),
  );
  if (!markerLines.some((line) => line.start === range.start)) return undefined;
  return {
    title:
      markerLines.length > 1
        ? 'Заменить все «#» на «##» в методе'
        : 'Заменить «#» на «##»',
    kind: CodeActionKind.QuickFix,
    diagnostics: [diagnostic],
    edit: {
      changes: {
        [file.uri]: markerLines.map((line) =>
          TextEdit.replace(
            rangeToLsp(file, { start: line.start, end: line.start + 1 }),
            '##',
          ),
        ),
      },
    },
  };
}

const NOLINT_ZONE_TITLES: Record<NolintZoneKind, string> = {
  method: 'методе',
  class: 'классе',
  file: 'файле',
};

function nolintDiagnosticQuickFixes(
  file: IndexedFile,
  diagnostic: Diagnostic,
  rule: DiagnosticRuleId,
  range: Range,
  isCancelled?: CancellationCheck,
): CodeAction[] {
  const insertions = getNolintQuickFixInsertions(
    file,
    rule,
    range.start,
    SUPPRESSIBLE_RULES,
  );
  const actions: CodeAction[] = [];
  for (const insertion of insertions) {
    if (isCancelled?.()) return [];
    actions.push({
      title: `Подавить правило «${rule}» в ${NOLINT_ZONE_TITLES[insertion.zone]}`,
      kind: CodeActionKind.QuickFix,
      diagnostics: [diagnostic],
      edit: {
        changes: {
          [file.uri]: [
            TextEdit.replace(rangeToLsp(file, insertion.range), insertion.newText),
          ],
        },
      },
    });
  }
  return actions;
}

function diagnosticQuickFixes(
  file: IndexedFile,
  diagnostics: Diagnostic[],
  offset: number,
  isCancelled?: CancellationCheck,
  methodDocMarkerClassPrefixes?: readonly string[],
): CodeAction[] {
  const actions: CodeAction[] = [];
  const seen = new Set<string>();
  const lineStarts = [0];
  for (let index = 0; index < file.text.length; index++) {
    if (file.text[index] === '\n') lineStarts.push(index + 1);
  }
  const offsetAt = (line: number, character: number): number => {
    const lineStart = lineStarts[line];
    if (lineStart === undefined) return file.text.length;
    return Math.min(file.text.length, lineStart + Math.max(0, character));
  };
  for (const diagnostic of diagnostics) {
    if (isCancelled?.()) return [];
    if (diagnostic.source !== 'parser3-apus' || typeof diagnostic.code !== 'string') continue;
    const range: Range = {
      start: offsetAt(diagnostic.range.start.line, diagnostic.range.start.character),
      end: offsetAt(diagnostic.range.end.line, diagnostic.range.end.character),
    };
    if (offset < range.start || offset > range.end) continue;
    const key = `${diagnostic.code}:${range.start}:${range.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const code = diagnostic.code;
    if (!SUPPRESSIBLE_RULES.has(code as DiagnosticRuleId)) continue;
    const rule = code as DiagnosticRuleId;
    actions.push(
      ...specificDiagnosticQuickFixes(
        file,
        diagnostic,
        diagnostics,
        rule,
        range,
        methodDocMarkerClassPrefixes,
      ),
    );
    if (isCancelled?.()) return [];
    if (rule !== 'commented-code') {
      actions.push(...nolintDiagnosticQuickFixes(file, diagnostic, rule, range, isCancelled));
      if (isCancelled?.()) return [];
    }
  }
  return actions;
}

function hasPropertyAccessCandidate(file: IndexedFile, offset: number): boolean {
  for (const occurrence of file.parse.symbols.variables) {
    if (occurrence.propertyChain.length > 0) {
      for (const range of occurrence.propertyNameRanges) {
        if (offset >= range.start && offset <= range.end) return true;
      }
    } else {
      const range = occurrence.nameRange;
      if (offset >= range.start && offset <= range.end) return true;
    }
  }
  for (const call of file.parse.symbols.calls) {
    if (
      call.callSyntax === 'method' &&
      call.receiverRange &&
      offset >= call.receiverRange.start &&
      offset <= call.receiverRange.end
    ) {
      return true;
    }
  }
  return false;
}

function semanticCodeActionsAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  isCancelled?: CancellationCheck,
): CodeAction[] {
  if (isCancelled?.()) return [];
  if (project.isDynamicOffset(file, offset)) return [];
  const actions: CodeAction[] = [];
  if (hasPropertyAccessCandidate(file, offset)) {
    const index = buildVariableIndex(project, isCancelled);
    if (!index) return [];
    const access = propertyAccessAt(project, file, offset, index);
    if (access) actions.push(...propertyActions(project, file, access));
    if (isCancelled?.()) return [];
  }
  const className = classReferenceAt(project, file, offset, isCancelled);
  if (className) {
    const action = useAction(project, file, className, isCancelled);
    if (action) actions.push(action);
  }
  if (isCancelled?.()) return [];
  return actions;
}

export function getCodeActionsForFile(
  project: ProjectIndex | undefined,
  file: IndexedFile,
  position: { line: number; character: number },
  diagnostics: Diagnostic[] = [],
  isCancelled?: CancellationCheck,
  methodDocMarkerClassPrefixes?: readonly string[],
): CodeAction[] {
  if (isCancelled?.()) return [];
  const offset = positionToOffset(file.text, position);
  if (project?.isDynamicOffset(file, offset)) return [];
  const quickFixes = diagnosticQuickFixes(
    file,
    diagnostics,
    offset,
    isCancelled,
    methodDocMarkerClassPrefixes,
  );
  if (isCancelled?.()) return [];
  if (quickFixes.length > 0) return quickFixes;
  const semantic = project
    ? semanticCodeActionsAt(project, file, offset, isCancelled)
    : [];
  return isCancelled?.() ? [] : semantic;
}

export function getCodeActions(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
  diagnostics: Diagnostic[] = [],
  isCancelled?: CancellationCheck,
  methodDocMarkerClassPrefixes?: readonly string[],
): CodeAction[] {
  if (isCancelled?.()) return [];
  const { file, project } = workspace.locate(uri);
  if (!file || !project) return [];
  return getCodeActionsForFile(
    project,
    file,
    position,
    diagnostics,
    isCancelled,
    methodDocMarkerClassPrefixes,
  );
}
