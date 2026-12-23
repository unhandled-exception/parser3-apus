import { MethodDeclaration, Range } from '@parser3-apus/parser';
import {
  lineIndexContaining,
  splitTextLines,
  TextLine,
} from './doc-comments';
import { isNolintDirectiveLine } from './nolint-line';
import { IndexedFile, ProjectIndex, ProjectMethodDeclaration } from './project';
import { isOptionParameter, resolveOptionUsage } from './options';

export interface MethodDocArgsItem {
  range: Range;
  message: string;
}

interface ParsedDocLine {
  paramName: string;
  paramRange: Range;
  kind: 'param' | 'option';
  optionKey?: string;
  optionKeyRange?: Range;
}

function isLatinIdentifierStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isLatinIdentifierPart(code: number): boolean {
  return isLatinIdentifierStart(code) || (code >= 48 && code <= 57);
}

function isOptionKeyPart(code: number): boolean {
  return isLatinIdentifierPart(code) || code === 45;
}

function isSpaceTab(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t';
}

function collectBracketIdentifiers(text: string): string[] {
  const names: string[] = [];
  let depth = 0;
  let identifier = '';
  const flush = (): void => {
    if (identifier) {
      names.push(identifier);
      identifier = '';
    }
  };
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (text[index] === '[') {
      flush();
      depth++;
      continue;
    }
    if (text[index] === ']') {
      flush();
      if (depth > 0) depth--;
      continue;
    }
    if (depth === 0) continue;
    if (isLatinIdentifierPart(code)) {
      if (!identifier && !isLatinIdentifierStart(code)) {
        continue;
      }
      identifier += text[index];
      continue;
    }
    flush();
  }
  flush();
  return names;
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

function parseDocLine(line: TextLine): ParsedDocLine | undefined {
  const content = line.content;
  let index = 2;
  while (index < content.length && isSpaceTab(content[index])) index++;
  const identStart = index;
  if (index >= content.length || !isLatinIdentifierStart(content.charCodeAt(index))) {
    return undefined;
  }
  index++;
  while (index < content.length && isLatinIdentifierPart(content.charCodeAt(index))) index++;
  const identEnd = index;
  const paramName = content.slice(identStart, identEnd);
  const paramRange: Range = {
    start: line.start + identStart,
    end: line.start + identEnd,
  };
  const immediate = content[index];
  if (immediate === '.') {
    const keyStart = index + 1;
    let keyEnd = keyStart;
    if (keyEnd >= content.length || !isLatinIdentifierPart(content.charCodeAt(keyEnd))) {
      return undefined;
    }
    while (keyEnd < content.length && isOptionKeyPart(content.charCodeAt(keyEnd))) keyEnd++;
    return {
      paramName,
      paramRange,
      kind: 'option',
      optionKey: content.slice(keyStart, keyEnd),
      optionKeyRange: {
        start: line.start + keyStart,
        end: line.start + keyEnd,
      },
    };
  }
  if (immediate === '[' || immediate === '(') {
    return { paramName, paramRange, kind: 'param' };
  }
  let separator = index;
  while (separator < content.length && isSpaceTab(content[separator])) separator++;
  const ch = content[separator];
  if (ch === '—' || ch === '-' || ch === ':') {
    return { paramName, paramRange, kind: 'param' };
  }
  return undefined;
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
    if (variadic) {
      allowedNames.add('aOptions');
      allowedNames.add('aSQLOptions');
    }
    const declaration: ProjectMethodDeclaration = { file, method };
    const optionSets = new Map<number, ReturnType<typeof resolveOptionUsage>>();
    for (const line of docLines) {
      const parsed = parseDocLine(line);
      if (!parsed) continue;
      if (!allowedNames.has(parsed.paramName)) {
        items.push({
          range: parsed.paramRange,
          message: `Документация аргумента «${parsed.paramName}» ссылается на несуществующий параметр метода @${method.name}`,
        });
      }
      if (
        parsed.kind !== 'option' ||
        !parsed.optionKey ||
        !parsed.optionKeyRange ||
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
      items.push({
        range: parsed.optionKeyRange,
        message: `Описанная опция «${parsed.paramName}.${parsed.optionKey}» не читается и не пробрасывается методом @${method.name}`,
      });
    }
  }
  return items;
}
