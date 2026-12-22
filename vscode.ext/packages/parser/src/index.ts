export * from './types';
export {
  isAsciiDigitCode,
  isAsciiHexCode,
  isAsciiLetterCode,
  isUnicodeWhitespaceCode,
  isDigitChar,
  isHexDigitChar,
  isWhitespaceChar,
} from './char-classes';
export {
  CLASS_OPTIONS,
  Parser,
  parse,
  templateClassNameForFile,
  isTemplateFilePath,
} from './parser';

import { ParseResult } from './types';

export interface Position {
  line: number;
  character: number;
}

export function offsetToPosition(text: string, offset: number): Position {
  let line = 0;
  let lineStart = 0;
  const limit = Math.min(offset, text.length);
  for (let i = 0; i < limit; i++) {
    if (text[i] === '\n') {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, character: limit - lineStart };
}

export function positionToOffset(text: string, position: Position): number {
  let line = 0;
  let offset = 0;
  while (line < position.line && offset < text.length) {
    if (text[offset] === '\n') line++;
    offset++;
  }
  return Math.min(text.length, offset + Math.max(0, position.character));
}

export function flattenTokens(result: ParseResult) {
  return result.tokens;
}

export function tokenAt(result: ParseResult, offset: number) {
  // Токены отсортированы по смещению; бинарный поиск.
  let lo = 0;
  let hi = result.tokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = result.tokens[mid];
    if (offset < t.start) hi = mid - 1;
    else if (offset >= t.end) lo = mid + 1;
    else return t;
  }
  return undefined;
}
