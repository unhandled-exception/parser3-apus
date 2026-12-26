/**
 * Общее чистое ядро разбора строк `##`-документации аргументов для
 * диагностики method-doc-args и read-only валидатора LLM-контракта.
 */
export interface DocLineReference {
  kind: 'param' | 'option';
  paramName: string;
  /** Смещения относительно полной строки (включая маркер `##`). */
  paramNameStart: number;
  paramNameEnd: number;
  optionKey?: string;
  optionKeyStart?: number;
  optionKeyEnd?: number;
  /** Первый Latin-идентификатор начинается с заглавной буквы. */
  uppercaseStart: boolean;
}

function isLatinIdentifierStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

export function isLatinIdentifierPart(code: number): boolean {
  return isLatinIdentifierStart(code) || (code >= 48 && code <= 57);
}

function isOptionKeyPart(code: number): boolean {
  return isLatinIdentifierPart(code) || code === 45;
}

function isSpaceTab(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t';
}

/** Собирает Latin-идентификаторы внутри квадратных скобок строки документации. */
export function collectBracketIdentifiers(line: string): string[] {
  const names: string[] = [];
  let depth = 0;
  let identifier = '';
  const flush = (): void => {
    if (identifier) {
      names.push(identifier);
      identifier = '';
    }
  };
  for (let index = 0; index < line.length; index++) {
    const code = line.charCodeAt(index);
    if (line[index] === '[') {
      flush();
      depth++;
      continue;
    }
    if (line[index] === ']') {
      flush();
      if (depth > 0) depth--;
      continue;
    }
    if (depth === 0) continue;
    if (isLatinIdentifierPart(code)) {
      if (!identifier && !isLatinIdentifierStart(code)) continue;
      identifier += line[index];
      continue;
    }
    flush();
  }
  flush();
  return names;
}

/**
 * Разбирает строку `##`-документации как ссылку на параметр или опцию.
 * Возвращает undefined для обычной прозы и строк, не начинающихся с `##`
 * (с допустимыми пробелами после маркера).
 */
export function parseDocReference(content: string): DocLineReference | undefined {
  let index = 0;
  while (index < content.length && isSpaceTab(content[index])) index++;
  if (content[index] !== '#' || content[index + 1] !== '#') return undefined;
  index += 2;
  while (index < content.length && isSpaceTab(content[index])) index++;
  const identStart = index;
  if (index >= content.length || !isLatinIdentifierStart(content.charCodeAt(index))) {
    return undefined;
  }
  const uppercaseStart =
    content.charCodeAt(index) >= 65 && content.charCodeAt(index) <= 90;
  index++;
  while (index < content.length && isLatinIdentifierPart(content.charCodeAt(index))) index++;
  const identEnd = index;
  const paramName = content.slice(identStart, identEnd);
  const immediate = content[index];
  if (immediate === '.') {
    const keyStart = index + 1;
    let keyEnd = keyStart;
    if (keyEnd >= content.length || !isLatinIdentifierPart(content.charCodeAt(keyEnd))) {
      return undefined;
    }
    while (keyEnd < content.length && isOptionKeyPart(content.charCodeAt(keyEnd))) keyEnd++;
    return {
      kind: 'option',
      paramName,
      paramNameStart: identStart,
      paramNameEnd: identEnd,
      optionKey: content.slice(keyStart, keyEnd),
      optionKeyStart: keyStart,
      optionKeyEnd: keyEnd,
      uppercaseStart,
    };
  }
  if (immediate === '[' || immediate === '(') {
    return {
      kind: 'param',
      paramName,
      paramNameStart: identStart,
      paramNameEnd: identEnd,
      uppercaseStart,
    };
  }
  let separator = index;
  while (separator < content.length && isSpaceTab(content[separator])) separator++;
  const ch = content[separator];
  if (ch === '—' || ch === '-' || ch === ':') {
    return {
      kind: 'param',
      paramName,
      paramNameStart: identStart,
      paramNameEnd: identEnd,
      uppercaseStart,
    };
  }
  return undefined;
}

/**
 * Строка-ссылка считается прозой, если первый идентификатор начинается с
 * заглавной буквы и не совпадает с известным параметром/алиасом.
 */
export function isReferenceProse(
  reference: DocLineReference,
  knownNames: ReadonlySet<string>,
): boolean {
  return reference.uppercaseStart && !knownNames.has(reference.paramName);
}
