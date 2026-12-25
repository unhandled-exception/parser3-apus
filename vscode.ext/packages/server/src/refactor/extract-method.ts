import {
  CallSite,
  VariableOccurrence,
  positionToOffset,
} from '@parser3-apus/parser';
import { BUILTIN_NAMES } from '../diagnostics';
import { collectForeachScopes } from '../foreach';
import {
  IndexedFile,
  TextRangeLocation,
  WorkspaceManager,
} from '../project';
import {
  hasClassNameMemberConflict,
  isValidIdentifier,
} from '../rename';
import { CancellationCheck } from '../util';
import {
  MethodBody,
  RawEdit,
  RefactorResult,
  Statement,
  collectGroups,
  findInnermostBlock,
  classHasLocalsOption,
  findMethodBodyForSelection,
  lineIndentAt,
  overlappingStatements,
} from './syntax';
import { toWorkspaceEdit } from '../text-edits';

const TEMPLATE_CONTEXT_NAMES = new Set([
  'form',
  'cookie',
  'status',
  'console',
  'mail',
  'session',
  'headers',
  'files',
]);

function isLocalOccurrence(occurrence: VariableOccurrence): boolean {
  return occurrence.name !== 'self';
}

function indentExtractedBody(
  raw: string,
  baseIndent: string,
  bodyIndent: string,
  lineEnding: string,
): string {
  const lines = raw.split(/\r?\n/);
  return lines
    .map((line, index) => {
      if (index === 0) return `${bodyIndent}${line}`;
      if (line.trim() === '') return '';
      if (baseIndent && line.startsWith(baseIndent)) {
        return `${bodyIndent}${line.slice(baseIndent.length)}`;
      }
      return `${bodyIndent}${line}`;
    })
    .join(lineEnding);
}

interface ReceiverRead {
  name: string;
  start: number;
  call: CallSite;
}

function readSelectedVariables(
  file: IndexedFile,
  body: MethodBody,
  selection: { start: number; end: number },
): {
  occurrences: VariableOccurrence[];
  writes: VariableOccurrence[];
  reads: VariableOccurrence[];
  receiverReads: ReceiverRead[];
} {
  const occurrences = file.parse.symbols.variables
    .filter(
      (occurrence) =>
        occurrence.range.start >= body.method.range.start &&
        occurrence.range.end <= body.method.range.end,
    )
    .sort((a, b) => a.range.start - b.range.start);
  const inside = occurrences.filter(
    (occurrence) =>
      occurrence.range.start >= selection.start &&
      occurrence.range.end <= selection.end,
  );
  const writes = inside.filter(
    (occurrence) => occurrence.kind === 'write' && isLocalOccurrence(occurrence),
  );
  const reads = inside.filter(
    (occurrence) => occurrence.kind === 'read' && isLocalOccurrence(occurrence),
  );
  const receiverReads: ReceiverRead[] = [];
  for (const call of file.parse.symbols.calls) {
    if (call.callSyntax !== 'method') continue;
    if (call.range.start < selection.start || call.range.end > selection.end) continue;
    const first = call.receiverSegments?.[0];
    if (!first || first === 'self' || first === 'this' || first === 'template') continue;
    if (!call.receiverRange || call.receiverRange.start < selection.start) continue;
    receiverReads.push({
      name: first,
      start: call.receiverRange.start,
      call,
    });
  }
  return { occurrences, writes, reads, receiverReads };
}

function outerLocalNames(
  file: IndexedFile,
  body: MethodBody,
  occurrences: VariableOccurrence[],
  selection: { start: number; end: number },
): Set<string> {
  const names = new Set<string>(['result']);
  for (const parameter of body.method.parameters) names.add(parameter.name);
  for (const local of body.method.locals) names.add(local.name);
  for (const scope of collectForeachScopes(file.parse, file.text)) {
    if (scope.bodyRange.start <= selection.start && selection.end <= scope.bodyRange.end) {
      if (scope.key) names.add(scope.key.name);
      if (scope.value) names.add(scope.value.name);
    }
  }
  if (body.method.allVarsLocal) {
    for (const occurrence of occurrences) {
      if (occurrence.range.end > selection.start && occurrence.range.start < selection.end) {
        continue;
      }
      if (isLocalOccurrence(occurrence)) names.add(occurrence.name);
    }
  }
  return names;
}

function uniqueInOrder(names: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  return result;
}

function returnExpression(
  file: IndexedFile,
  body: MethodBody,
  write: VariableOccurrence,
): { lhs: string; expression: string } | undefined {
  const text = file.text;
  const groups = collectGroups(
    file,
    write.range.start,
    write.range.end,
    body.opaque,
  ).filter(
    (group) =>
      group.open === '[' &&
      group.start >= write.nameRange.end &&
      group.end <= write.range.end,
  );
  const group = groups[groups.length - 1];
  if (!group) return undefined;
  return {
    lhs: text.slice(write.range.start, group.start),
    expression: text.slice(group.contentStart, group.contentEnd),
  };
}

function isWholeAssignmentStatement(
  statement: Statement,
  write: VariableOccurrence,
): boolean {
  return write.range.start === statement.start && write.range.end >= statement.end;
}

export function getExtractMethodEdits(
  workspace: WorkspaceManager,
  uri: string,
  range: TextRangeLocation['range'],
  newName: string,
  isCancelled?: CancellationCheck,
): RefactorResult {
  if (isCancelled?.()) return { error: 'Операция отменена' };
  const { file, project } = workspace.locate(uri);
  if (!file || !project) return { error: 'Файл не найден в проекте' };
  const selection = {
    start: positionToOffset(file.text, range.start),
    end: positionToOffset(file.text, range.end),
  };
  const bodyResult = findMethodBodyForSelection(file, selection);
  if ('error' in bodyResult) return { error: bodyResult.error };
  const body = bodyResult;
  const block = findInnermostBlock(body, selection);
  const statements = overlappingStatements(file, body, block, selection);
  if (statements.length === 0) {
    return { error: 'В выделении нет операторов' };
  }
  const expanded = {
    start: statements[0]!.start,
    end: statements[statements.length - 1]!.end,
  };
  const expandedNotice =
    expanded.start !== selection.start || expanded.end !== selection.end
      ? 'Выделение расширено до границ операторов'
      : undefined;

  if (!isValidIdentifier(newName)) {
    return { error: 'Недопустимое имя идентификатора Parser3' };
  }
  if (hasClassNameMemberConflict(project, body.method.className, newName, isCancelled)) {
    return { error: 'Имя уже занято в области видимости' };
  }

  const calls = file.parse.symbols.calls.filter(
    (call) =>
      call.range.start >= expanded.start && call.range.end <= expanded.end,
  );
  if (
    calls.some(
      (call) =>
        call.receiverKind === 'main' &&
        (call.methodName === 'return' || call.methodName === 'throw'),
    )
  ) {
    return { error: 'Нельзя извлечь метод с ^return или ^throw' };
  }

  const { occurrences, writes, reads, receiverReads } = readSelectedVariables(
    file,
    body,
    expanded,
  );
  const outerNames = outerLocalNames(file, body, occurrences, expanded);
  const internalScopeNames = new Set<string>();
  for (const scope of collectForeachScopes(file.parse, file.text)) {
    if (
      scope.call.range.start >= expanded.start &&
      scope.call.range.end <= expanded.end
    ) {
      if (scope.key) internalScopeNames.add(scope.key.name);
      if (scope.value) internalScopeNames.add(scope.value.name);
    }
  }
  const internalLocals = body.method.allVarsLocal
    ? uniqueInOrder(
        writes
          .filter(
            (write) =>
              !outerNames.has(write.name) && !internalScopeNames.has(write.name),
          )
          .map((write) => write.name),
      )
    : [];
  const internalSet = new Set(internalLocals);
  const outgoingWrites = writes.filter((write) => outerNames.has(write.name));

  let returnValue: { lhs: string; expression: string } | undefined;
  if (outgoingWrites.length > 0) {
    const write = outgoingWrites[0]!;
    if (
      outgoingWrites.length === 1 &&
      statements.length === 1 &&
      write.propertyChain.length === 0 &&
      isWholeAssignmentStatement(statements[0]!, write)
    ) {
      const parsed = returnExpression(file, body, write);
      if (!parsed) {
        return { error: 'Не удалось разобрать присваивание для возврата значения' };
      }
      returnValue = { lhs: parsed.lhs, expression: parsed.expression };
    } else if (outgoingWrites.length > 1) {
      return { error: 'Нельзя извлечь метод с несколькими выходящими значениями' };
    } else {
      return { error: 'Нельзя извлечь метод: выделение записывает во внешние локальные переменные' };
    }
  }

  const className = body.method.className;
  const allVarsLocal = body.method.allVarsLocal;
  const localBoundNames = new Set<string>(outerNames);
  for (const name of internalLocals) localBoundNames.add(name);
  for (const name of internalScopeNames) localBoundNames.add(name);
  const knownClassMembers = project.getKnownFieldNames(className);
  const isMemberOrContext = (name: string): boolean =>
    TEMPLATE_CONTEXT_NAMES.has(name) ||
    BUILTIN_NAMES.has(name) ||
    knownClassMembers.has(name) ||
    project.isKnownGlobalField(name) ||
    project.findExplicitProperty(className, name) !== undefined ||
    project.findModuleBinding(className, name) !== undefined ||
    project.findOrmFieldDeclarations(className, name).length > 0 ||
    (!allVarsLocal && !localBoundNames.has(name));
  const receiverIsClassMember = (call: CallSite): boolean => {
    const resolution = project.resolveBareReceiverProperty(file, call);
    if (!resolution) return false;
    return (
      resolution.explicit ||
      resolution.modules.length > 0 ||
      resolution.exportedFields.length > 0 ||
      resolution.fields.length > 0 ||
      resolution.types.length > 0
    );
  };
  const readEntries = [
    ...reads.map((read) => ({
      name: read.name,
      start: read.range.start,
      member: isMemberOrContext(read.name),
    })),
    ...receiverReads.map((read) => ({
      name: read.name,
      start: read.start,
      member: isMemberOrContext(read.name) || receiverIsClassMember(read.call),
    })),
  ].sort((a, b) => a.start - b.start);
  const parameters = uniqueInOrder(
    readEntries
      .filter(
        (read) =>
          !internalSet.has(read.name) &&
          !internalScopeNames.has(read.name) &&
          read.name !== 'self' &&
          (localBoundNames.has(read.name) || !read.member),
      )
      .map((read) => read.name),
  );

  const text = file.text;
  const lineEnding = body.lineEnding;
  const methodIndent = lineIndentAt(text, body.method.range.start);
  const bodyIndent = `${methodIndent}  `;
  const headerPrefix = text.slice(body.method.range.start, body.method.nameRange.start);
  const classAllVarsLocal = classHasLocalsOption(project, className);
  const localsPart =
    !classAllVarsLocal && internalLocals.length > 0
      ? `[${internalLocals.join(';')}]`
      : '';
  const newHeader = `${methodIndent}${headerPrefix}${newName}[${parameters.join(';')}]${localsPart}`;
  const rawBody = returnValue
    ? `$result[${returnValue.expression}]`
    : text.slice(expanded.start, expanded.end);
  const baseIndent = statements[0]!.indent;
  const newBody = indentExtractedBody(rawBody, baseIndent, bodyIndent, lineEnding);
  const newMethodText = `${newHeader}${lineEnding}${newBody}`;

  const args = parameters.map((name) => `$${name}`).join(';');
  const call =
    body.method.isStatic
      ? `^${body.method.className}:${newName}[${args}]`
      : `^self.${newName}[${args}]`;
  const replacement = returnValue ? `${returnValue.lhs}[${call}]` : call;

  const edits: RawEdit[] = [
    {
      file,
      range: expanded,
      newText: replacement,
    },
  ];

  let insertAt = body.method.range.end;
  while (insertAt > body.bodyStart && /\s/.test(text[insertAt - 1]!)) {
    insertAt--;
  }
  const hasFollowingContent = body.method.range.end < text.length;
  edits.push({
    file,
    range: { start: insertAt, end: body.method.range.end },
    newText: `${lineEnding}${lineEnding}${newMethodText}${
      hasFollowingContent ? `${lineEnding}${lineEnding}` : lineEnding
    }`,
  });

  return {
    edit: toWorkspaceEdit(edits),
    ...(expandedNotice ? { notice: expandedNotice } : {}),
  };
}
