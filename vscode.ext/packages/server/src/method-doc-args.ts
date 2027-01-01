import { MethodDeclaration, Range } from '@parser3-apus/parser';
import {
  lineIndexContaining,
  splitTextLines,
  TextLine,
} from './doc-comments';
import { isNolintDirectiveLine } from './nolint-line';
import { IndexedFile, ProjectIndex, ProjectMethodDeclaration } from './project';
import {
  COMMENTED_OPTION_HANDLER_REASON,
  isOptionParameter,
  resolveOptionUsage,
} from './options';
import { suggestIdentifier } from './typo-suggest';
import {
  collectBracketIdentifiers,
  DocLineReference,
  isReferenceProse,
  parseDocReference,
} from './doc-arg-core';

export interface MethodDocArgsItem {
  range: Range;
  message: string;
  data?: { suggestion: string };
}

function suggestionNote(suggestion: string | undefined): string {
  return suggestion ? `; возможно, имелось в\u00a0виду «${suggestion}»` : '';
}

function isSuppressibleLowercaseProse(reference: DocLineReference): boolean {
  return (
    reference.form === 'colon' ||
    reference.form === 'hyphen' ||
    reference.form === 'empty-brackets'
  );
}

function methodDocLines(lines: TextLine[], method: MethodDeclaration): TextLine[] {
  const signatureLine = lineIndexContaining(lines, method.range.start);
  if (signatureLine < 0) return [];
  const result: TextLine[] = [];
  for (let index = signatureLine + 1; index < lines.length; index++) {
    const line = lines[index]!;
    if (!line.content.startsWith('#')) break;
    if (isNolintDirectiveLine(line.content)) continue;
    if (!line.content.startsWith('##')) break;
    result.push(line);
  }
  return result;
}

export function methodDocArgsDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
): MethodDocArgsItem[] {
  const lines = splitTextLines(file.text);
  const items: MethodDocArgsItem[] = [];
  for (const method of file.parse.symbols.methods) {
    if (method.implicitMain) continue;
    const docLines = methodDocLines(lines, method);
    if (docLines.length === 0) continue;
    const nestedNames = new Set<string>();
    for (const line of docLines) {
      for (const name of collectBracketIdentifiers(line.content)) nestedNames.add(name);
    }
    const parameterNames = new Set(method.parameters.map((parameter) => parameter.name));
    const variadic = method.parameters.some((parameter) => parameter.kind === 'variadic');
    const allowedNames = new Set(parameterNames);
    for (const name of nestedNames) allowedNames.add(name);
    const suggestionCandidates = new Set(parameterNames);
    if (variadic) {
      for (const name of ['aOptions', 'aSQLOptions']) {
        allowedNames.add(name);
        suggestionCandidates.add(name);
      }
    }
    const lowerSuggestionNames = new Set(
      [...suggestionCandidates].map((name) => name.toLowerCase()),
    );
    const declaration: ProjectMethodDeclaration = { file, method };
    const optionSets = new Map<number, ReturnType<typeof resolveOptionUsage>>();
    for (const line of docLines) {
      const parsed = parseDocReference(line.content);
      if (!parsed) continue;
      // result — специальная локальная переменная метода, а не параметр.
      if (parsed.paramName === 'result') continue;
      if (
        isReferenceProse(parsed, allowedNames) &&
        !lowerSuggestionNames.has(parsed.paramName.toLowerCase())
      ) {
        continue;
      }
      if (
        !parsed.uppercaseStart &&
        isSuppressibleLowercaseProse(parsed) &&
        !allowedNames.has(parsed.paramName) &&
        suggestIdentifier(parsed.paramName, allowedNames) === undefined
      ) {
        continue;
      }
      const paramRange: Range = {
        start: line.start + parsed.paramNameStart,
        end: line.start + parsed.paramNameEnd,
      };
      if (!allowedNames.has(parsed.paramName)) {
        const suggestion = suggestIdentifier(parsed.paramName, suggestionCandidates);
        items.push({
          range: paramRange,
          message: `Документация аргумента «${parsed.paramName}» указывает на несуществующий параметр метода @${method.name}${suggestionNote(suggestion)}`,
          ...(suggestion ? { data: { suggestion } } : {}),
        });
      }
      if (
        parsed.kind !== 'option' ||
        !parsed.optionKey ||
        parsed.optionKeyStart === undefined ||
        parsed.optionKeyEnd === undefined ||
        !project
      ) {
        continue;
      }
      const paramIndex = method.parameters.findIndex(
        (parameter) => parameter.name === parsed.paramName,
      );
      if (paramIndex < 0) continue;
      if (!isOptionParameter(project, declaration, paramIndex)) continue;
      let optionSet = optionSets.get(paramIndex);
      if (!optionSet) {
        optionSet = resolveOptionUsage(project, declaration, paramIndex);
        optionSets.set(paramIndex, optionSet);
      }
      if (optionSet.open) continue;
      if (optionSet.keys.has(parsed.optionKey)) continue;
      const suggestion = suggestIdentifier(parsed.optionKey, optionSet.keys.keys());
      const commented = optionSet.commentedKeys.has(parsed.optionKey);
      items.push({
        range: {
          start: line.start + parsed.optionKeyStart,
          end: line.start + parsed.optionKeyEnd,
        },
        message: `Метод @${method.name} не читает и\u00a0не пробрасывает опцию из комментария «${parsed.paramName}.${parsed.optionKey}»${commented ? COMMENTED_OPTION_HANDLER_REASON : ''}${suggestionNote(suggestion)}`,
        ...(suggestion ? { data: { suggestion } } : {}),
      });
    }
  }
  return items;
}
