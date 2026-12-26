import {
  MethodDeclaration,
  ParseResult,
  Range as ParserRange,
  Token,
} from '@parser3-apus/parser';
import type {
  ContextItem,
  InlineContextResult,
  InlineReason,
  LlmEnvelope,
  Position,
  Range,
} from '@parser3-apus/llm-contract';
import {
  INLINE_DEFAULT_CONTEXT_CHARS,
  INLINE_DEFAULT_PREFIX_CHARS,
  INLINE_DEFAULT_SUFFIX_CHARS,
  INLINE_MAX_CONTEXT_PARAM_CHARS,
  INLINE_MAX_PREFIX_PARAM_CHARS,
  INLINE_MAX_SUFFIX_PARAM_CHARS,
  MAX_INLINE_DOCUMENT_CHARS,
  MAX_ITEM_CHARS,
} from '@parser3-apus/llm-contract';
import { splitTextLines } from '../doc-comments';
import {
  collectCalleeItems,
  collectCatalogItems,
  collectOptionModels,
} from './context-builders';
import {
  LlmRequestBase,
  contextItem,
  currentIndexedFile,
  classHeaderEndOffset,
  currentSourceUri,
  errorEnvelope,
  filePathItem,
  inRequestScope,
  isCancelled,
  lspRange,
  methodSignatureEndOffset,
  methodSignatureText,
  okEnvelope,
  positionOffsetStrict,
  rangeOffsets,
  truncateText,
} from './shared';

const ALLOWED_TOKEN_KINDS = new Set([
  'text',
  'whitespace',
  'newline',
  'variable',
  'property',
  'call-receiver',
  'call-method',
  'call-separator',
  'punctuation',
  'operator',
  'keyword',
  'number',
  'escape',
]);

function tokenContains(token: Token, offset: number): boolean {
  return offset >= token.start && offset < token.end;
}

function tokenContainsInclusive(token: Token, offset: number): boolean {
  return offset >= token.start && offset <= token.end;
}

function templateMarkupToken(
  parsed: ParseResult,
  tokens: Token[],
  token: Token,
): boolean {
  if (!parsed.isTemplate) return false;
  if (token.kind !== 'text') return false;
  const explicit = parsed.symbols.methods.find(
    (method) =>
      !method.implicitMain &&
      token.start >= method.range.start &&
      token.end <= method.range.end,
  );
  if (explicit) return false;
  const stack: string[] = [];
  for (const candidate of tokens) {
    if (candidate.start >= token.start) break;
    if (candidate.kind !== 'punctuation') continue;
    const text = candidate.text;
    if (text === '[' || text === '(' || text === '{') {
      stack.push(text);
    } else if (text === ']' || text === ')' || text === '}') {
      const open = text === ']' ? '[' : text === ')' ? '(' : '{';
      if (stack[stack.length - 1] === open) stack.pop();
    }
  }
  const top = stack[stack.length - 1];
  return top !== '[' && top !== '(';
}

function methodSignatureSpan(
  method: MethodDeclaration,
  lines: ReturnType<typeof splitTextLines>,
): { start: number; end: number } | undefined {
  const line = lines.find(
    (candidate) => method.range.start >= candidate.start && method.range.start < candidate.end,
  );
  if (!line) return undefined;
  return { start: line.start, end: line.start + line.content.length };
}

function findEligibilityReason(
  req: LlmRequestBase,
  offset: number,
): InlineReason | undefined {
  const parsed = req.file.parsed;
  const tokens = parsed.tokens;
  const lines = splitTextLines(req.file.text);
  const position = { line: 0, character: 0 };
  // Позиция внутри ошибки парсера или error-токена.
  for (const error of parsed.errors) {
    if (offset >= error.start && offset <= error.end) return 'parseError';
  }
  for (const token of tokens) {
    if (
      token.kind === 'error' &&
      ((offset >= token.start && offset <= token.end) ||
        (token.start === token.end && offset === token.start))
    ) {
      return 'parseError';
    }
  }
  // ^rem (включая вложенные аргументы/тело/комментарии/строки).
  for (const call of parsed.symbols.calls) {
    if (call.isRem && offset >= call.range.start && offset <= call.range.end) {
      return 'rem';
    }
  }
  // Директивы @/ #@ (включая многострочные значения).
  for (const token of tokens) {
    if (
      (token.kind === 'directive' || token.kind === 'directive-value') &&
      offset >= token.start &&
      offset < token.end
    ) {
      return 'directive';
    }
  }
  const line = lines.find((candidate) => offset >= candidate.start && offset <= candidate.end);
  if (line && /^\s*#@/.test(line.content) && offset <= line.start + line.content.length) {
    return 'directive';
  }
  // Комментарии.
  for (const token of tokens) {
    if (token.kind !== 'comment') continue;
    if (token.text.endsWith('\n')) {
      if (offset >= token.start && offset < token.end) return 'comment';
    } else if (offset >= token.start && offset <= token.end) {
      return 'comment';
    }
  }
  // Объявления методов/классов и их заголовки.
  for (const method of parsed.symbols.methods) {
    if (method.implicitMain) continue;
    const span = methodSignatureSpan(method, lines);
    if (span && offset >= span.start && offset <= span.end) return 'declaration';
  }
  for (const token of tokens) {
    if (
      (token.kind === 'method-decl-prefix' ||
        token.kind === 'method-decl-name' ||
        token.kind === 'parameter' ||
        token.kind === 'local') &&
      offset >= token.start &&
      offset <= token.end
    ) {
      return 'declaration';
    }
  }
  // Строки.
  for (const token of tokens) {
    if (token.kind === 'string' && offset >= token.start && offset < token.end) {
      return 'string';
    }
  }
  // Разметка шаблона и HTML.
  for (const token of tokens) {
    if (!tokenContainsInclusive(token, offset)) continue;
    if (
      token.kind === 'html-tag' ||
      token.kind === 'html-attr' ||
      token.kind === 'html-comment' ||
      token.kind === 'html-script' ||
      token.kind === 'html-style'
    ) {
      return 'markup';
    }
    if (templateMarkupToken(parsed, tokens, token)) return 'markup';
  }
  // Позиция в конце документа или на границе токенов.
  if (offset === req.file.text.length) {
    if (req.file.text.length === 0) return 'unsupported';
    if (parsed.isTemplate) {
      const lastToken = tokens[tokens.length - 1];
      if (!lastToken) return 'markup';
      if (
        lastToken.kind === 'html-tag' ||
        lastToken.kind === 'html-attr' ||
        lastToken.kind === 'html-comment' ||
        lastToken.kind === 'html-script' ||
        lastToken.kind === 'html-style' ||
        templateMarkupToken(parsed, tokens, lastToken)
      ) {
        return 'markup';
      }
    }
  }
  const token = tokens.find((candidate) => tokenContains(candidate, offset));
  if (token) {
    if (!ALLOWED_TOKEN_KINDS.has(token.kind)) return 'unsupported';
    if (templateMarkupToken(parsed, tokens, token)) return 'markup';
    return undefined;
  }
  // Позиция на границе токена: проверяем, что не внутри запрещённой конструкции.
  const touching = tokens.find((candidate) => offset >= candidate.start && offset <= candidate.end);
  if (!touching) {
    return offset === 0 || offset === req.file.text.length ? undefined : 'unsupported';
  }
  if (touching.kind === 'string') return 'string';
  if (touching.kind === 'comment') return 'comment';
  if (touching.kind === 'directive' || touching.kind === 'directive-value') return 'directive';
  if (
    touching.kind === 'html-tag' ||
    touching.kind === 'html-attr' ||
    touching.kind === 'html-comment' ||
    touching.kind === 'html-script' ||
    touching.kind === 'html-style'
  ) {
    return 'markup';
  }
  if (templateMarkupToken(parsed, tokens, touching)) return 'markup';
  if (!ALLOWED_TOKEN_KINDS.has(touching.kind)) return 'unsupported';
  return undefined;
}

function neutralPrefixStart(
  req: LlmRequestBase,
  desired: number,
  pos: number,
): number {
  if (desired <= 0) return 0;
  let start = desired;
  const parsed = req.file.parsed;
  for (const token of parsed.tokens) {
    if (token.start >= start) break;
    if (
      (token.kind === 'string' ||
        token.kind === 'comment' ||
        token.kind === 'directive' ||
        token.kind === 'directive-value' ||
        token.kind === 'html-tag' ||
        token.kind === 'html-attr' ||
        token.kind === 'html-comment' ||
        token.kind === 'html-script' ||
        token.kind === 'html-style') &&
      token.start < start &&
      start < token.end
    ) {
      start = token.end;
    }
  }
  for (const call of parsed.symbols.calls) {
    if (call.isRem && call.range.start < start && start < call.range.end) {
      start = call.range.end;
    }
  }
  if (start > pos) return pos;
  if (start > 0 && start < pos) {
    const code = req.file.text.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) start++;
  }
  return Math.min(pos, start);
}

function inlineScopeItem(req: LlmRequestBase, offset: number, prefixText: string): ContextItem {
  const current = currentSourceUri(req);
  const parsed = req.file.parsed;
  const enclosing = parsed.enclosingMethod(offset);
  let scopeText = '';
  if (enclosing && !enclosing.implicitMain) {
    scopeText = methodSignatureText(currentIndexedFile(req), enclosing);
  } else if (!enclosing || enclosing.implicitMain) {
    const lines = splitTextLines(req.file.text);
    for (const decl of parsed.symbols.classes) {
      const nameLine = lines.find(
        (line) => decl.nameRange.start >= line.start && decl.nameRange.start < line.end,
      );
      const classLine = lines.find(
        (line) => decl.range.start >= line.start && decl.range.start < line.end,
      );
      if (!nameLine || !classLine) continue;
      const end = classHeaderEndOffset(currentIndexedFile(req), decl);
      if (offset >= classLine.start && offset <= end) {
        let trimmedEnd = end;
        while (
          trimmedEnd > classLine.start &&
          (req.file.text[trimmedEnd - 1] === '\n' || req.file.text[trimmedEnd - 1] === '\r')
        ) {
          trimmedEnd--;
        }
        scopeText = req.file.text.slice(classLine.start, Math.max(classLine.start, trimmedEnd));
        break;
      }
    }
  }
  if (scopeText && prefixText.includes(scopeText)) scopeText = '';
  return contextItem({
    id: 'inline_scope',
    label: 'inline_scope',
    source: current.source,
    uri: current.uri,
    text: scopeText,
    category: 'current_code',
  });
}

function parsePositiveLimit(
  value: unknown,
  fallback: number,
  cap: number,
): number | undefined {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > cap
  ) {
    return undefined;
  }
  return value;
}

export interface InlineParamsInput {
  position: Position;
  selection?: Range;
  maxPrefixChars?: unknown;
  maxSuffixChars?: unknown;
  maxContextChars?: unknown;
}

function handleInlineContextInner(
  req: LlmRequestBase,
  input: InlineParamsInput,
): LlmEnvelope<InlineContextResult> {
  const text = req.file.text;
  if (text.length > MAX_INLINE_DOCUMENT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  const offset = positionOffsetStrict(text, input.position);
  if (offset === undefined) {
    return errorEnvelope('invalidPosition', req.file.uri, req.file.version);
  }
  if (input.selection !== undefined) {
    const selection = rangeOffsets(text, input.selection);
    if (!selection) {
      return errorEnvelope('invalidParams', req.file.uri, req.file.version);
    }
  }
  const maxPrefix = parsePositiveLimit(
    input.maxPrefixChars,
    INLINE_DEFAULT_PREFIX_CHARS,
    INLINE_MAX_PREFIX_PARAM_CHARS,
  );
  const maxSuffix = parsePositiveLimit(
    input.maxSuffixChars,
    INLINE_DEFAULT_SUFFIX_CHARS,
    INLINE_MAX_SUFFIX_PARAM_CHARS,
  );
  const maxContext = parsePositiveLimit(
    input.maxContextChars,
    INLINE_DEFAULT_CONTEXT_CHARS,
    INLINE_MAX_CONTEXT_PARAM_CHARS,
  );
  if (maxPrefix === undefined || maxSuffix === undefined || maxContext === undefined) {
    return errorEnvelope('invalidParams', req.file.uri, req.file.version);
  }
  if (isCancelled(req)) return errorEnvelope('cancelled', req.file.uri, req.file.version);
  if (input.selection !== undefined) {
    const selection = rangeOffsets(text, input.selection)!;
    if (selection.start !== selection.end) {
      return okEnvelope(req.file.uri, req.file.version, {
        eligible: false,
        reason: 'selection',
      });
    }
  }
  if (req.file.source === 'workspace' && req.local && req.project === undefined) {
    // Inline работает в локальном fallback-режиме без индекса; это допустимо.
  }
  const reason = findEligibilityReason(req, offset);
  if (reason) {
    return okEnvelope(req.file.uri, req.file.version, {
      eligible: false,
      reason,
    });
  }
  // Префикс с нейтральной границей начала.
  const rawPrefixStart = Math.max(0, offset - maxPrefix);
  const prefixStart = rawPrefixStart > 0
    ? neutralPrefixStart(req, rawPrefixStart, offset)
    : rawPrefixStart;
  let prefixText = text.slice(prefixStart, offset);
  let prefixTruncated = offset > maxPrefix || prefixStart > rawPrefixStart;
  if (prefixText && prefixStart > 0) {
    const code = text.charCodeAt(prefixStart);
    if (code >= 0xdc00 && code <= 0xdfff) {
      prefixText = prefixText.slice(1);
      prefixTruncated = true;
    }
  }
  if (prefixText.length > MAX_ITEM_CHARS) {
    prefixText = truncateText(prefixText, MAX_ITEM_CHARS).text;
    prefixTruncated = true;
  }
  // Суффикс режется с конца.
  let suffixEnd = Math.min(text.length, offset + maxSuffix);
  let suffixTruncated = suffixEnd < text.length;
  if (
    suffixEnd > offset &&
    suffixEnd < text.length &&
    text.charCodeAt(suffixEnd - 1) >= 0xd800 &&
    text.charCodeAt(suffixEnd - 1) <= 0xdbff &&
    text.charCodeAt(suffixEnd) >= 0xdc00 &&
    text.charCodeAt(suffixEnd) <= 0xdfff
  ) {
    suffixEnd--;
    suffixTruncated = true;
  }
  const suffixText = text.slice(offset, suffixEnd);
  const current = currentSourceUri(req);
  const prefix = contextItem({
    id: 'inline_prefix',
    label: 'inline_prefix',
    source: current.source,
    uri: current.uri,
    range: lspRange(text, prefixStart, offset),
    text: prefixText,
    category: 'current_code',
    ...(prefixTruncated ? { truncated: true } : {}),
  });
  const suffix = contextItem({
    id: 'inline_suffix',
    label: 'inline_suffix',
    source: current.source,
    uri: current.uri,
    range: lspRange(text, offset, suffixEnd),
    text: suffixText,
    category: 'current_code',
    ...(suffixTruncated ? { truncated: true } : {}),
  });
  const scope = inlineScopeItem(req, offset, prefixText);
  if (scope.text.length > MAX_ITEM_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  const items: ContextItem[] = [scope];
  const enclosing = req.file.parsed.enclosingMethod(offset);
  const file = currentIndexedFile(req);
  let used = scope.text.length;
  const optional: ContextItem[] = [];
  if (enclosing && !enclosing.implicitMain && req.project) {
    const declaration = { file, method: enclosing };
    optional.push(...collectCalleeItems(req, file, enclosing, { inline: true }));
    const optionModels = collectOptionModels(req, [declaration], {
      required: false,
      inline: true,
    });
    if (optionModels.ok) optional.push(...optionModels.items);
    optional.push(...collectCatalogItems(req, file, enclosing, { inline: true }));
  }
  optional.push(filePathItem(req));
  for (const item of optional) {
    if (items.length >= 64) break;
    const remaining = maxContext - used;
    if (remaining <= 0) break;
    const maxForItem = Math.min(MAX_ITEM_CHARS, remaining);
    if (maxForItem <= 0) continue;
    if (item.text.length > maxForItem) {
      const truncated = truncateText(item.text, maxForItem);
      if (!truncated.text) continue;
      items.push({ ...item, text: truncated.text, truncated: true });
      used += truncated.text.length;
    } else {
      items.push(item);
      used += item.text.length;
    }
  }
  const totalChars =
    prefix.text.length + suffix.text.length + items.reduce((sum, item) => sum + item.text.length, 0);
  return okEnvelope(req.file.uri, req.file.version, {
    eligible: true,
    template: req.file.isTemplate,
    prefix,
    suffix,
    items,
    totalChars,
  });
}


export function handleInlineContext(
  req: LlmRequestBase,
  input: InlineParamsInput,
): LlmEnvelope<InlineContextResult> {
  return inRequestScope(req, () => handleInlineContextInner(req, input));
}
