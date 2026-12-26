import {
  INLINE_RAW_MAX_CHARS,
  INLINE_RAW_MAX_LINES,
  MAX_INLINE_CHARS,
  MAX_INLINE_LINES,
} from '@parser3-apus/llm-contract';
import { checkInlineBalance, inlineMultilineAllowed } from './balance';
import type { InlinePostprocessInput, InlinePostprocessResult } from './types';

const FENCE_LINE = /^```/;
const OUTER_FENCE = /^```[A-Za-z0-9_+.-]*\n([\s\S]*?)\n```$/;
const ANY_FENCE_LINE = /(^|\n)```/;

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n|\r/g, '\n');
}

function lineCount(text: string): number {
  return text.split(/\r\n|\r|\n/).length;
}

function stripTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

function stripOuterFence(text: string): string | undefined {
  if (!ANY_FENCE_LINE.test(text)) return text;
  const match = OUTER_FENCE.exec(text);
  if (!match) return undefined;
  const inner = match[1] ?? '';
  if (inner.split('\n').some((line) => FENCE_LINE.test(line))) return undefined;
  return inner;
}

function stripEchoPrefix(text: string, prefix: string): string {
  if (
    prefix.length >= 4 &&
    prefix.trim().length > 0 &&
    text.startsWith(prefix) &&
    (text.length === prefix.length ||
      prefix.endsWith('\n') ||
      text[prefix.length] === '\n')
  ) {
    return text.slice(prefix.length);
  }
  const line = prefix.replace(/\n$/, '').split('\n').pop() ?? '';
  if (
    line.trim() !== '' &&
    line.length >= 4 &&
    text.startsWith(line) &&
    (text.length === line.length || text[line.length] === '\n')
  ) {
    return text.slice(line.length);
  }
  return text;
}

function nonWhitespaceCount(text: string): number {
  return text.replace(/\s/g, '').length;
}

function firstNonBlankLineStartsWithClosingBracket(lines: readonly string[]): boolean {
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed === '') continue;
    return trimmed.startsWith('}') || trimmed.startsWith(')') || trimmed.startsWith(']');
  }
  return false;
}

function stripSuffixOverlap(text: string, suffix: string): string {
  let bestLength = 0;
  for (let length = 1; length <= suffix.length; length++) {
    const slice = suffix.slice(0, length);
    if (!slice.endsWith('\n')) continue;
    if (slice.trim() === '') continue;
    if (nonWhitespaceCount(slice) < 4) continue;
    if (!text.endsWith(slice)) continue;
    const start = text.length - length;
    if (start !== 0 && text[start - 1] !== '\n') continue;
    if (firstNonBlankLineStartsWithClosingBracket(slice.split('\n'))) continue;
    bestLength = length;
  }
  if (bestLength === 0) return text;
  return text.slice(0, text.length - bestLength);
}

function isRepeatedCycle(text: string): boolean {
  if (text.length === 0) return false;
  for (let blockLength = 4; blockLength * 3 <= text.length; blockLength++) {
    if (text.length % blockLength !== 0) continue;
    const block = text.slice(0, blockLength);
    if (block.trim() === '') continue;
    if (block.repeat(text.length / blockLength) === text) return true;
  }
  return false;
}

function isRepeat(
  text: string,
  prefix: string,
  suffix: string,
): boolean {
  if (
    text === prefix ||
    text === suffix ||
    text === prefix.trim() ||
    text === suffix.trim()
  ) {
    return true;
  }
  return isRepeatedCycle(text);
}

export function postprocessInline(input: InlinePostprocessInput): InlinePostprocessResult {
  const { raw, prefixTruncated, suffixTruncated, template } = input;
  if (raw.length > INLINE_RAW_MAX_CHARS || lineCount(raw) > INLINE_RAW_MAX_LINES) {
    return { ok: false, reason: 'raw_limit' };
  }
  let text = stripTrailingNewline(normalizeNewlines(raw));
  const prefix = normalizeNewlines(input.prefix);
  const suffix = normalizeNewlines(input.suffix);

  const unfenced = stripOuterFence(text);
  if (unfenced === undefined) return { ok: false, reason: 'fence' };
  text = unfenced;
  if (text.trim() === '') return { ok: false, reason: 'empty' };

  const afterEcho = stripEchoPrefix(text, prefix);
  if (afterEcho !== text) {
    text = afterEcho;
    if (text.trim() === '') return { ok: false, reason: 'empty' };
  }

  const afterSuffix = stripSuffixOverlap(text, suffix);
  if (afterSuffix !== text) {
    text = afterSuffix;
    if (text.trim() === '') return { ok: false, reason: 'empty' };
  }

  if (isRepeat(text, prefix, suffix)) return { ok: false, reason: 'repeat' };

  if (text.length > MAX_INLINE_CHARS || text.split('\n').length > MAX_INLINE_LINES) {
    return { ok: false, reason: 'limit' };
  }

  const lines = text.split('\n');
  const multiline = lines.length > 1;
  if (multiline && !inlineMultilineAllowed(prefix, template)) {
    return { ok: false, reason: 'multiline' };
  }

  const balance = checkInlineBalance({
    prefixTail: prefix,
    suffixHead: suffix,
    prefixTruncated,
    suffixTruncated,
    candidate: text,
    template,
  });
  if (!balance.ok) return { ok: false, reason: 'unbalanced' };

  return { ok: true, text, lines: lines.length, multiline };
}
