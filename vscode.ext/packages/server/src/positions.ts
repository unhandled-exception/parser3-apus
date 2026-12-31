import { CallSite, Range, VariableOccurrence } from '@parser3-apus/parser';
import type { IndexedFile } from './project';

const SKIPPED_TOKEN_KINDS = new Set([
  'comment',
  'html-comment',
  'string',
  'html-script',
  'html-style',
  'escape',
]);

export function insideSkippedToken(file: IndexedFile, offset: number): boolean {
  const tokens = file.parse.tokens;
  let low = 0;
  let high = tokens.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const token = tokens[middle]!;
    if (offset < token.start) high = middle - 1;
    else if (offset > token.end) low = middle + 1;
    else {
      return offset > token.start && SKIPPED_TOKEN_KINDS.has(token.kind);
    }
  }
  return false;
}

export function variablePropertyAt(
  file: IndexedFile,
  offset: number,
): { occurrence: VariableOccurrence; index: number } | undefined {
  for (const occurrence of file.parse.symbols.variables) {
    for (let i = 0; i < occurrence.propertyNameRanges.length; i++) {
      const range = occurrence.propertyNameRanges[i]!;
      if (offset >= range.start && offset <= range.end) {
        return { occurrence, index: i };
      }
    }
  }
  return undefined;
}

export function variableNameOccurrenceAt(
  file: IndexedFile,
  offset: number,
): VariableOccurrence | undefined {
  let best: VariableOccurrence | undefined;
  for (const occurrence of file.parse.symbols.variables) {
    const range = occurrence.nameRange;
    if (range.start === range.end) continue;
    if (offset < range.start || offset > range.end) continue;
    if (
      !best ||
      range.end - range.start < best.nameRange.end - best.nameRange.start
    ) {
      best = occurrence;
    }
  }
  return best;
}

export function callSegmentRangeAt(
  file: IndexedFile,
  call: CallSite,
  index: number,
): Range | undefined {
  if (!call.receiverSegments || !call.receiverRange) return undefined;
  const segment = call.receiverSegments[index];
  if (!segment) return undefined;
  let cursor = call.receiverRange.start;
  for (let i = 0; i <= index; i++) {
    const part = call.receiverSegments[i];
    if (!part) return undefined;
    const start = file.text.indexOf(part, cursor);
    if (start < 0 || start >= call.receiverRange.end) return undefined;
    const end = start + part.length;
    if (i === index) return { start, end };
    cursor = end;
  }
  return undefined;
}
