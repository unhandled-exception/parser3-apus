import { groupContentParts, positionToOffset } from '@parser3-apus/parser';
import {
  IndexedFile,
  TextRangeLocation,
  WorkspaceManager,
} from '../project';
import {
  hasMethodLocalNameConflict,
  isValidIdentifier,
} from '../rename';
import { CancellationCheck } from '../util';
import {
  BracketGroup,
  MethodBody,
  RawEdit,
  RefactorResult,
  Statement,
  TextSpan,
  collectGroups,
  findInnermostBlock,
  classHasLocalsOption,
  findMethodBodyForSelection,
  forEachCodeChar,
  lineIndentAt,
  methodLocalHeaderEdit,
  overlappingStatements,
  trimSpan,
} from './syntax';
import { toWorkspaceEdit } from '../text-edits';

const BINARY_END_RE = /(?:[+\-*/%&|<>=!]|(?:\b(?:eq|ne|lt|gt|le|ge)\b))$/;
const BINARY_START_RE = /^(?:[+*/%&|<>=!]|(?:\b(?:eq|ne|lt|gt|le|ge)\b))/;

function hasBalancedGroups(
  file: IndexedFile,
  body: MethodBody,
  span: TextSpan,
): boolean {
  const stack: string[] = [];
  let balanced = true;
  forEachCodeChar(file.text, span.start, span.end, body.opaque, (_offset, ch) => {
    if (ch === '[' || ch === '(' || ch === '{') {
      stack.push(ch);
      return;
    }
    if (ch !== ']' && ch !== ')' && ch !== '}') return;
    const expected = ch === ']' ? '[' : ch === ')' ? '(' : '{';
    if (stack.pop() !== expected) balanced = false;
  });
  return balanced && stack.length === 0;
}

function expandTokenBoundaries(
  file: IndexedFile,
  statement: Statement,
  initial: TextSpan,
): TextSpan {
  let start = initial.start;
  let end = initial.end;
  for (const token of file.parse.tokens) {
    if (token.end <= statement.start || token.start >= statement.end) continue;
    if (token.kind === 'whitespace' || token.kind === 'newline') continue;
    if (token.start < start && start < token.end) start = token.start;
    if (token.start < end && end < token.end) end = token.end;
  }
  for (const occurrence of file.parse.symbols.variables) {
    if (occurrence.kind === 'write') continue;
    if (occurrence.range.end <= statement.start || occurrence.range.start >= statement.end) {
      continue;
    }
    if (occurrence.range.start <= start && start < occurrence.range.end) {
      start = occurrence.range.start;
    }
    if (occurrence.range.start < end && end <= occurrence.range.end) {
      end = occurrence.range.end;
    }
  }
  for (const call of file.parse.symbols.calls) {
    if (call.range.end <= statement.start || call.range.start >= statement.end) continue;
    const insideArgument = call.arguments.some(
      (argument) =>
        argument.range.start <= start && end <= argument.range.end,
    );
    if (!insideArgument && call.range.start <= start && end <= call.range.end) {
      // Выделение внутри заголовка/тела вызова, но вне его аргументов:
      // расширяем до полного вызова.
      start = Math.min(start, call.range.start);
      end = Math.max(end, call.range.end);
    }
  }
  return { start, end };
}

function statementParts(file: IndexedFile, fallback: TextSpan): TextSpan[] {
  const text = file.text;
  const start = fallback.start;
  const end = fallback.end;
  const skipped = [
    ...file.parse.symbols.calls.map((call) => call.range),
    ...file.parse.symbols.variables.map((occurrence) => occurrence.range),
  ]
    .filter((range) => range.start > start && range.end <= end)
    .sort((a, b) => a.start - b.start);
  const parts: TextSpan[] = [];
  let partStart = start;
  let quote: string | undefined;
  let skipIndex = 0;
  let offset = start;
  while (offset < end) {
    while (skipIndex < skipped.length && skipped[skipIndex]!.end <= offset) skipIndex++;
    const skip = skipped[skipIndex];
    if (skip && skip.start <= offset && offset < skip.end) {
      offset = skip.end;
      continue;
    }
    const ch = text[offset]!;
    if (ch === '^' && offset + 1 < end) {
      offset += 2;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      offset++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      offset++;
      continue;
    }
    if (ch === ';') {
      parts.push({ start: partStart, end: offset });
      partStart = offset + 1;
    }
    offset++;
  }
  parts.push({ start: partStart, end });
  return parts;
}

function containerParts(
  file: IndexedFile,
  group: BracketGroup | undefined,
  fallback: TextSpan,
): TextSpan[] {
  if (!group) return statementParts(file, fallback);
  const parts = groupContentParts(file.parse, { start: group.start, end: group.end });
  return parts ?? [{ start: group.contentStart, end: group.contentEnd }];
}

function findExpressionPart(
  file: IndexedFile,
  body: MethodBody,
  statement: Statement,
  selection: TextSpan,
): { part: TextSpan } | { error: string } {
  const groups: BracketGroup[] = collectGroups(
    file,
    statement.start,
    statement.end,
    body.opaque,
  );
  let container: TextSpan = { start: statement.start, end: statement.end };
  let containerGroup: BracketGroup | undefined;
  for (const group of groups) {
    if (
      group.contentStart <= selection.start &&
      selection.end <= group.contentEnd &&
      (!containerGroup ||
        group.contentEnd - group.contentStart <
          containerGroup.contentEnd - containerGroup.contentStart)
    ) {
      containerGroup = group;
    }
  }
  if (containerGroup) {
    container = {
      start: containerGroup.contentStart,
      end: containerGroup.contentEnd,
    };
  }
  let matched: { start: number; end: number } | undefined;
  for (const part of containerParts(file, containerGroup, container)) {
    if (part.start <= selection.start && selection.end <= part.end) {
      matched = part;
      break;
    }
  }
  if (!matched) {
    return { error: 'Выделите одно выражение' };
  }
  const trimmed = trimSpan(file.text, matched.start, matched.end);
  if (!trimmed) return { error: 'Выделите одно выражение' };
  if (selection.start < trimmed.start || selection.end > trimmed.end) {
    return { error: 'Выделите одно выражение' };
  }
  return { part: trimmed };
}

function expandExpression(
  file: IndexedFile,
  body: MethodBody,
  statement: Statement,
  initial: TextSpan,
): { span: TextSpan; changed: boolean } | { error: string } {
  const trimmed = trimSpan(file.text, initial.start, initial.end);
  if (!trimmed) return { error: 'Выделите выражение' };
  let span = expandTokenBoundaries(file, statement, trimmed);
  const located = findExpressionPart(file, body, statement, span);
  if ('error' in located) return located;
  const selectedText = file.text.slice(span.start, span.end);
  const incomplete =
    !hasBalancedGroups(file, body, span) ||
    BINARY_START_RE.test(selectedText) ||
    BINARY_END_RE.test(selectedText);
  if (incomplete) {
    span = located.part;
  }
  const final = trimSpan(file.text, span.start, span.end);
  if (!final) return { error: 'Выделите выражение' };
  if (
    final.start < located.part.start ||
    final.end > located.part.end
  ) {
    return { error: 'Выделите одно выражение' };
  }
  return {
    span: final,
    changed: final.start !== initial.start || final.end !== initial.end,
  };
}

export function getIntroduceVariableEdits(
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
  const trimmedSelection = trimSpan(file.text, selection.start, selection.end);
  if (!trimmedSelection) return { error: 'Выделите выражение' };
  const bodyResult = findMethodBodyForSelection(file, trimmedSelection);
  if ('error' in bodyResult) return { error: bodyResult.error };
  const body = bodyResult;
  const block = findInnermostBlock(body, trimmedSelection);
  const statements = overlappingStatements(file, body, block, trimmedSelection);
  if (statements.length !== 1) {
    return { error: 'Выделите одно выражение' };
  }
  const statement = statements[0]!;
  if (
    trimmedSelection.start < statement.start ||
    trimmedSelection.end > statement.end
  ) {
    return { error: 'Выделите одно выражение' };
  }

  if (!isValidIdentifier(newName)) {
    return { error: 'Недопустимое имя идентификатора Parser3' };
  }
  if (
    hasMethodLocalNameConflict(project, file, body.method, newName, isCancelled)
  ) {
    return { error: 'Имя уже занято в области видимости' };
  }

  const writeAssignment = file.parse.symbols.variables.find(
    (occurrence) =>
      occurrence.kind === 'write' &&
      occurrence.range.start === statement.start &&
      occurrence.range.end >= statement.end &&
      occurrence.range.start >= body.method.range.start &&
      occurrence.range.end <= body.method.range.end,
  );
  if (writeAssignment) {
    const groups = collectGroups(
      file,
      writeAssignment.range.start,
      writeAssignment.range.end,
      body.opaque,
    )
      .filter(
        (group) =>
          group.open === '[' && group.start >= writeAssignment.nameRange.end,
      )
      .sort((a, b) => a.start - b.start);
    const rhs = groups[0];
    if (
      !rhs ||
      trimmedSelection.start < rhs.contentStart ||
      trimmedSelection.end > rhs.contentEnd
    ) {
      return {
        error: 'Выделен оператор присваивания — выделите правую часть выражения',
      };
    }
  }

  const expanded = expandExpression(file, body, statement, trimmedSelection);
  if ('error' in expanded) return { error: expanded.error };
  const expression = file.text.slice(expanded.span.start, expanded.span.end);
  if (!expression.trim()) return { error: 'Выделите выражение' };

  const edits: RawEdit[] = [
    {
      file,
      range: expanded.span,
      newText: `$${newName}`,
    },
  ];

  const lineEnding = body.lineEnding;
  const lineIndent = lineIndentAt(file.text, statement.start);
  const beforeOnLine = file.text.slice(statement.lineStart, statement.start);
  if (beforeOnLine.trim() === '') {
    edits.push({
      file,
      range: { start: statement.lineStart, end: statement.lineStart },
      newText: `${beforeOnLine}$${newName}[${expression}]${lineEnding}`,
    });
  } else {
    const indent = `${lineIndent}  `;
    edits.push({
      file,
      range: { start: statement.start, end: statement.start },
      newText: `${lineEnding}${indent}$${newName}[${expression}]${lineEnding}${indent}`,
    });
  }

  const classAllVarsLocal = classHasLocalsOption(project, body.method.className);
  const headerEdit = methodLocalHeaderEdit(
    file,
    body.method,
    newName,
    classAllVarsLocal,
  );
  if (headerEdit) edits.push(headerEdit);
  else if (!classAllVarsLocal) {
    return { error: 'Не удалось добавить локальную переменную в заголовок метода' };
  }

  return {
    edit: toWorkspaceEdit(edits),
    ...(expanded.changed
      ? { notice: 'Выделение расширено до полного выражения' }
      : {}),
  };
}
