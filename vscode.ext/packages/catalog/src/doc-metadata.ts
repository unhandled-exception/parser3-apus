import { findBalanced } from './balanced';
import {
  MethodDefinition,
  MethodOptionDefinition,
  MethodParameterDefinition,
  STATIC_FIELD_TYPES,
  StaticFieldKeyDefinition,
  StaticFieldType,
} from './types';

export type SignatureSource = 'example' | 'prose' | 'comment' | 'addition';

export type DocumentedMethodMetadata = Pick<
  MethodDefinition,
  'signature' | 'parameters' | 'description' | 'options' | 'optionsOpen'
> & {
  optionsClosed?: boolean;
  descriptionOverride?: boolean;
  optionsOnly?: boolean;
  signatureSource?: SignatureSource;
};

const SIGNATURE_SOURCE_RANK: Record<SignatureSource, number> = {
  example: 0,
  prose: 1,
  comment: 2,
  addition: 3,
};

function signatureSourceRank(source: SignatureSource | undefined): number {
  return source ? SIGNATURE_SOURCE_RANK[source] : -1;
}

export function shouldPreferSignatureSource(
  currentSource: SignatureSource | undefined,
  currentOptionsOnly: boolean,
  candidateSource: SignatureSource,
): boolean {
  if (currentSource === undefined) return true;
  if (candidateSource === 'comment' && currentSource !== 'example' && !currentOptionsOnly) {
    return false;
  }
  return signatureSourceRank(candidateSource) > signatureSourceRank(currentSource);
}

export interface DocsLookup {
  knownClasses: ReadonlySet<string>;
  hasMethod(className: string, methodName: string): boolean;
}

export interface DocumentedStaticFieldMetadata {
  name: string;
  description?: string;
  type?: StaticFieldType;
  keys?: StaticFieldKeyDefinition[];
}

export interface DocumentedStaticFieldsMetadata {
  fields: DocumentedStaticFieldMetadata[];
  fieldsOpen?: boolean;
}

interface SignatureOccurrence {
  signature: string;
  className: string;
  methodName: string;
}

interface OptionOccurrence {
  key: string;
  start: number;
  end: number;
}

interface MethodBuilder {
  signature?: string;
  signatureSource?: SignatureSource;
  parameters?: MethodParameterDefinition[];
  descriptionParts: string[];
  options: Map<string, Omit<MethodOptionDefinition, 'name'>>;
  openMarker: boolean;
  closedMarker: boolean;
  descriptionOverride: boolean;
  optionsOnly: boolean;
}

const DOC_OPEN_MARKER =
  /(?:и\s+т\.?\s*[пд]\.?|и\s+др\.?|\betc\.?|\band\s+so\s+on\b|(?:^|[\s\[])(?:\.\.\.)(?=$|[\s\]\)}]))/iu;
const PURE_OPEN_MARKER = /^(?:etc\.?|и\s+т\.?\s*[пд]\.?|и\s+др\.?|\.\.\.)$/iu;
const PURE_CLOSED_MARKER = /^(?:options\s+closed|closed\s+options)$/iu;
const PURE_DESCRIPTION_OVERRIDE_MARKER = /^description\s+override$/iu;
const PURE_OPTIONS_ONLY_MARKER = /^options\s+only$/iu;
const PLACEHOLDER_CLASSES = new Set(['name', 'node', 'pattern']);
const METHOD_INDENT = 4;
const MAX_SIGNATURE_OPTION_INDENT = 8;

function readSignatureAt(text: string, start: number): string | undefined {
  let depth = 0;
  let quote: string | undefined;
  let i = start + 1;
  for (; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === '(') {
      depth++;
      continue;
    }
    if (ch === ']' || ch === '}' || ch === ')') {
      if (depth === 0) break;
      depth--;
      continue;
    }
    if (depth === 0 && (/\s/.test(ch) || ch === ',')) break;
  }
  if (i <= start + 1) return undefined;
  return text.slice(start, i);
}

function expandMethodVariants(expression: string): string[] {
  let variants = [expression];
  for (;;) {
    const next: string[] = [];
    let changed = false;
    for (const variant of variants) {
      const match = /\{([^{}]*\|[^{}]*)\}/.exec(variant);
      if (!match) {
        next.push(variant);
        continue;
      }
      changed = true;
      const prefix = variant.slice(0, match.index);
      const suffix = variant.slice(match.index + match[0].length);
      for (const alternative of match[1]!.split('|')) {
        next.push(`${prefix}${alternative}${suffix}`);
      }
    }
    variants = next;
    if (!changed) break;
  }
  const result: string[] = [];
  for (const variant of variants) {
    for (const part of variant.split('|')) {
      if (part) result.push(part);
    }
  }
  return [...new Set(result)];
}

function findTokenEnd(body: string): number {
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === '[' || ch === '(') return i;
    if (ch === '{') {
      const prev = i > 0 ? body[i - 1] : '';
      if (prev === '.' || prev === ':') {
        const close = findBalanced(body, i);
        if (close < 0) return body.length;
        i = close;
        continue;
      }
      return i;
    }
  }
  return body.length;
}

function parseSignatureRef(
  signature: string,
  currentClasses: string[],
  lookup: DocsLookup,
): SignatureOccurrence[] {
  if (!signature.startsWith('^')) return [];
  const body = signature.slice(1);
  const tokenEnd = findTokenEnd(body);
  const token = body.slice(0, tokenEnd);
  const argsText = body.slice(tokenEnd);
  if (!token) return [];

  let sepIndex = -1;
  let sepLength = 0;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i]!;
    if (ch === ':' || ch === '.') {
      sepIndex = i;
      sepLength = token[i + 1] === ':' && ch === ':' ? 2 : 1;
      break;
    }
  }
  const classToken = sepIndex > 0 ? token.slice(0, sepIndex) : sepIndex === 0 ? '' : undefined;
  const methodExpression = sepIndex >= 0 ? token.slice(sepIndex + sepLength) : token;
  const methodNames = expandMethodVariants(methodExpression);
  if (methodNames.length === 0) return [];

  let classes: string[];
  if (classToken === undefined || classToken === '') {
    classes = currentClasses;
  } else if (lookup.knownClasses.has(classToken)) {
    classes = [classToken];
  } else if (classToken.includes('/')) {
    classes = classToken.split('/').filter((part) => lookup.knownClasses.has(part));
  } else if (PLACEHOLDER_CLASSES.has(classToken)) {
    classes = currentClasses;
  } else {
    classes = [];
  }

  const occurrences: SignatureOccurrence[] = [];
  for (const className of classes) {
    for (const methodName of methodNames) {
      if (!lookup.hasMethod(className, methodName)) continue;
      let resolvedSignature = signature;
      if (classToken !== undefined && (classToken !== className || methodExpression !== methodName)) {
        const separator = token.slice(sepIndex, sepIndex + sepLength);
        resolvedSignature = `^${className}${separator}${methodName}${argsText}`;
      } else if (methodExpression !== methodName) {
        resolvedSignature = `^${methodName}${argsText}`;
      }
      occurrences.push({ signature: resolvedSignature, className, methodName });
    }
  }
  return occurrences;
}

export function extractSignatures(
  text: string,
  currentClasses: string[],
  lookup: DocsLookup,
): SignatureOccurrence[] {
  const result: SignatureOccurrence[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '^') continue;
    if (i > 0 && text[i - 1] === '^') continue;
    const signature = readSignatureAt(text, i);
    if (!signature) continue;
    result.push(...parseSignatureRef(signature, currentClasses, lookup));
    i += signature.length - 1;
  }
  return result;
}

function parseParameterGroup(
  content: string,
  optional: boolean,
  out: MethodParameterDefinition[],
  seen: Map<string, MethodParameterDefinition>,
): void {
  if (/^\s*;?\s*options hash\s*$/i.test(content)) return;
  let i = 0;
  let nextVariadic = false;
  let canJoinPrevious = false;
  let lastParameter: MethodParameterDefinition | undefined;
  const add = (name: string, isVariadic: boolean): MethodParameterDefinition => {
    const existing = seen.get(name);
    if (existing) {
      if (optional && existing.optional === undefined) existing.optional = true;
      if (isVariadic) existing.variadic = true;
      return existing;
    }
    const parameter: MethodParameterDefinition = {
      name,
      ...(optional ? { optional: true } : {}),
      ...(isVariadic ? { variadic: true } : {}),
    };
    seen.set(name, parameter);
    out.push(parameter);
    return parameter;
  };
  while (i < content.length) {
    const ch = content[i]!;
    if (/\s/.test(ch)) {
      if (lastParameter) canJoinPrevious = true;
      i++;
      continue;
    }
    if (ch === ';' || ch === ',' || ch === '|' || ch === '=') {
      canJoinPrevious = false;
      lastParameter = undefined;
      i++;
      continue;
    }
    if (content.startsWith('...', i)) {
      if (out.length > 0) {
        out[out.length - 1]!.variadic = true;
        const last = seen.get(out[out.length - 1]!.name);
        if (last) last.variadic = true;
      }
      i = content.length;
      continue;
    }
    if (ch === '$') {
      canJoinPrevious = false;
      lastParameter = undefined;
      i++;
      const isOption = content[i] === '.';
      if (isOption) i++;
      if (!isOption) {
        let name = '';
        let segment = '';
        while (i < content.length) {
          if (content[i] === '$') i++;
          const segmentStart = i;
          while (i < content.length && /[A-Za-zА-Яа-яЁё0-9_/-]/.test(content[i]!)) i++;
          while (content[i] === '.' || content[i] === ':') {
            i++;
            while (i < content.length && /[A-Za-zА-Яа-яЁё0-9_/-]/.test(content[i]!)) i++;
          }
          segment = content.slice(segmentStart, i).replace(/^-+|-+$/g, '');
          if (segment && !name) name = segment;
          if (content[i] === '|') {
            i++;
            while (i < content.length) {
              if (content[i] === '$') i++;
              while (i < content.length && /[A-Za-zА-Яа-яЁё0-9_/-]/.test(content[i]!)) i++;
              while (content[i] === '.' || content[i] === ':') {
                i++;
                while (i < content.length && /[A-Za-zА-Яа-яЁё0-9_/-]/.test(content[i]!)) i++;
              }
              if (content[i] === '[' || content[i] === '(' || content[i] === '{') {
                const close = findBalanced(content, i);
                if (close < 0) break;
                i = close + 1;
              }
              if (content[i] !== '|') break;
              i++;
            }
          }
          break;
        }
        while (i < content.length && /\s/.test(content[i]!)) i++;
        if (content[i] === '[' || content[i] === '(' || content[i] === '{') {
          const close = findBalanced(content, i);
          if (close < 0) break;
          i = close + 1;
        }
        if (name && !/^\d+$/.test(name)) add(name, nextVariadic);
        nextVariadic = false;
        continue;
      }
      while (i < content.length && /[A-Za-zА-Яа-яЁё0-9_/-]/.test(content[i]!)) i++;
      while (i < content.length && /\s/.test(content[i]!)) i++;
      if (content[i] === '[' || content[i] === '(' || content[i] === '{') {
        const close = findBalanced(content, i);
        if (close < 0) break;
        i = close + 1;
      }
      nextVariadic = false;
      continue;
    }
    if (ch === '^') {
      canJoinPrevious = false;
      lastParameter = undefined;
      i++;
      while (i < content.length && /[A-Za-zА-Яа-яЁё0-9_/-]/.test(content[i]!)) i++;
      if (content[i] === '[' || content[i] === '(' || content[i] === '{') {
        const close = findBalanced(content, i);
        if (close >= 0) i = close + 1;
      }
      continue;
    }
    if (ch === '[') {
      canJoinPrevious = false;
      lastParameter = undefined;
      const close = findBalanced(content, i);
      if (close < 0) break;
      let inner = content.slice(i + 1, close);
      if (inner.startsWith(';')) inner = inner.slice(1);
      parseParameterGroup(inner, true, out, seen);
      i = close + 1;
      continue;
    }
    if (ch === '{' || ch === '(') {
      canJoinPrevious = false;
      lastParameter = undefined;
      const close = findBalanced(content, i);
      if (close < 0) break;
      i = close + 1;
      continue;
    }
    if (ch === '*') {
      nextVariadic = true;
      i++;
      continue;
    }
    if (/[A-Za-zА-Яа-яЁё_]/.test(ch)) {
      const start = i;
      while (i < content.length && /[A-Za-zА-Яа-яЁё0-9_-]/.test(content[i]!)) i++;
      let dotted = false;
      while (content[i] === '.' && /[A-Za-zА-Яа-яЁё0-9_-]/.test(content[i + 1] ?? '')) {
        dotted = true;
        i++;
        while (i < content.length && /[A-Za-zА-Яа-яЁё0-9_-]/.test(content[i]!)) i++;
      }
      const afterScheme = start >= 3 && content.slice(start - 3, start) === '://';
      if (dotted || (start > 0 && content[start - 1] === '/' && !afterScheme)) {
        while (content[i] === '/') {
          i++;
          while (i < content.length && /[A-Za-zА-Яа-яЁё0-9_.-]/.test(content[i]!)) i++;
        }
        canJoinPrevious = false;
        lastParameter = undefined;
        nextVariadic = false;
        continue;
      }
      let name = content.slice(start, i).replace(/^-+|-+$/g, '');
      let variadic = nextVariadic;
      if (content.startsWith('...', i)) {
        variadic = true;
        i = content.length;
      }
      while (content[i] === '|' || content[i] === '/') {
        i++;
        while (i < content.length && /[A-Za-zА-Яа-яЁё0-9_-]/.test(content[i]!)) i++;
        if (content[i] === '[' || content[i] === '(' || content[i] === '{') {
          const close = findBalanced(content, i);
          if (close < 0) break;
          i = close + 1;
        }
      }
      if (name && !/^\d+$/.test(name)) {
        if (canJoinPrevious && lastParameter) {
          const merged = `${lastParameter.name} ${name}`;
          seen.delete(lastParameter.name);
          lastParameter.name = merged;
          seen.set(merged, lastParameter);
        } else {
          lastParameter = add(name, variadic);
        }
      }
      nextVariadic = false;
      canJoinPrevious = false;
      continue;
    }
    i++;
  }
}

export function extractParameters(signature: string): MethodParameterDefinition[] {
  const body = signature.startsWith('^') ? signature.slice(1) : signature;
  let i = findTokenEnd(body);
  const parameters: MethodParameterDefinition[] = [];
  const seen = new Map<string, MethodParameterDefinition>();
  while (i < body.length) {
    const ch = body[i]!;
    if (ch === '[' || ch === '{' || ch === '(') {
      const close = findBalanced(body, i);
      if (close < 0) break;
      parseParameterGroup(body.slice(i + 1, close), false, parameters, seen);
      i = close + 1;
      continue;
    }
    i++;
  }
  return parameters;
}

function extractOptionOccurrences(text: string): OptionOccurrence[] {
  const result: OptionOccurrence[] = [];
  let i = 0;
  while (i < text.length) {
    const dollar = text.indexOf('$', i);
    if (dollar < 0) break;
    if (text[dollar + 1] !== '.') {
      i = dollar + 1;
      continue;
    }
    let keyEnd = dollar + 2;
    while (keyEnd < text.length && /[A-Za-z0-9_-]/.test(text[keyEnd]!)) keyEnd++;
    if (keyEnd === dollar + 2) {
      i = dollar + 1;
      continue;
    }
    const key = text.slice(dollar + 2, keyEnd);
    let end = keyEnd;
    while (end < text.length && (text[end] === ' ' || text[end] === '\t')) end++;
    if (end < text.length && '[({'.includes(text[end]!)) {
      const close = findBalanced(text, end);
      if (close >= 0) end = close + 1;
    }
    result.push({ key, start: dollar, end });
    i = end;
  }
  return result;
}

function cleanOptionDescription(text: string): string {
  return text.replace(/^[\s—–:|-]+/, '').trim();
}

const DOC_OPTION_DEFAULT_PROSE = new Set([
  'value',
  'proportional',
  'width',
  'default',
  'taken',
  'used',
  'set',
]);

function normalizeDefaultLiteral(raw: string): { value: string; quoted: boolean } | undefined {
  const rawToken = raw.trim();
  if (!rawToken) return undefined;
  if (
    (rawToken.startsWith('"') && rawToken.endsWith('"') && rawToken.length >= 2) ||
    (rawToken.startsWith("'") && rawToken.endsWith("'") && rawToken.length >= 2)
  ) {
    return { value: rawToken.slice(1, -1), quoted: true };
  }
  if (rawToken.endsWith('.')) return undefined;
  if (!/^[A-Za-z0-9_.-]+$/.test(rawToken)) return undefined;
  return { value: rawToken, quoted: false };
}

function hasFollowingValueWord(text: string, end: number): boolean {
  return /^[A-Za-z0-9_]/.test(text.slice(end).trimStart());
}

function defaultValueFromMatch(text: string, match: RegExpExecArray | null): string | undefined {
  if (!match) return undefined;
  if (hasFollowingValueWord(text, match.index + match[0].length)) return undefined;
  const literal = normalizeDefaultLiteral(match[1]);
  if (!literal || (!literal.quoted && DOC_OPTION_DEFAULT_PROSE.has(literal.value.toLowerCase()))) {
    return undefined;
  }
  return literal.value;
}

function defaultFromPhrase(text: string): string | undefined {
  const explicit = /(?<!by\s)\bdefault\s*(?:={1,2}|:)\s*("[^"]*"|'[^']*'|[^\s;,)\]]+)/i.exec(text);
  if (explicit) return defaultValueFromMatch(text, explicit);
  const tab = /(?<!by\s)\bdefault\s+(TAB)\b/.exec(text);
  return defaultValueFromMatch(text, tab);
}

function appendUniqueDescription(parts: string[], next: string): void {
  if (next && parts[parts.length - 1] !== next) parts.push(next);
}


function bracketDelta(text: string): number {
  let delta = 0;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === '(') delta++;
    else if (ch === ']' || ch === '}' || ch === ')') delta--;
  }
  return delta;
}

function isBalancedSignature(text: string): boolean {
  const stack: string[] = [];
  let quote: string | undefined;
  const pairs: Record<string, string> = { '[': ']', '{': '}', '(': ')' };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (pairs[ch]) {
      stack.push(pairs[ch]!);
    } else if (ch === ']' || ch === '}' || ch === ')') {
      if (stack.pop() !== ch) return false;
    }
  }
  return stack.length === 0;
}

function leadingIndent(line: string): number {
  return (/^[ \t]*/.exec(line)?.[0] ?? '').replace(/\t/g, '    ').length;
}

function reconstructSignature(firstLine: string, continuation: string[]): string | undefined {
  if (continuation.length === 0) {
    return isBalancedSignature(firstLine) ? firstLine : undefined;
  }
  const lines = [firstLine];
  for (const rawLine of continuation) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^[\]\)}]+$/.test(trimmed)) {
      lines.push(trimmed);
      continue;
    }
    if (trimmed.startsWith('$.')) {
      const occurrences = extractOptionOccurrences(trimmed);
      if (occurrences.length > 0) {
        lines.push(trimmed.slice(0, occurrences[occurrences.length - 1]!.end));
      }
    }
  }
  const signature = lines.join('\n');
  return isBalancedSignature(signature) ? signature : undefined;
}

function setBuilderSignature(
  builder: MethodBuilder,
  signature: string,
  source: SignatureSource,
): void {
  if (
    builder.signature &&
    !shouldPreferSignatureSource(builder.signatureSource ?? 'prose', false, source)
  ) {
    return;
  }
  builder.signature = signature;
  builder.signatureSource = source;
  builder.parameters = extractParameters(signature);
}

function signatureArgs(signature: string): string | undefined {
  if (!signature.startsWith('^')) return undefined;
  const body = signature.slice(1);
  return body.slice(findTokenEnd(body));
}

function hasForbiddenSignatureArgs(args: string): boolean {
  if (/\s/.test(args) || args.includes('$') || args.includes('://')) return true;
  return /[A-Z]/.test(args);
}

function hasValidSignatureArgs(args: string, allowLeadingDigit: boolean): boolean {
  if (hasForbiddenSignatureArgs(args)) return false;
  if (/\b(?:array|hash|object|system|user)\b/i.test(args)) return false;
  const tokens = args.split(/[()[\]{}|;,]/).filter(Boolean);
  const tokenRe = allowLeadingDigit
    ? /^[A-Za-z0-9_-]+$/
    : /^[A-Za-z][A-Za-z0-9_-]*$/;
  return tokens.every((token) => tokenRe.test(token));
}

function isValidAdditionSignature(signature: string): boolean {
  if (!signature.startsWith('^') || !isBalancedSignature(signature)) return false;
  const args = signatureArgs(signature);
  if (!args || !(args.startsWith('[') || args.startsWith('{') || args.startsWith('('))) return false;
  return hasValidSignatureArgs(args, false);
}

function extractProseExampleSignatures(
  text: string,
  currentClasses: string[],
  lookup: DocsLookup,
): SignatureOccurrence[] {
  const trimmed = text.trim();
  const marker = trimmed.indexOf('[^');
  if (marker < 0 || !/^\$[A-Za-z_][A-Za-z0-9_]*\[\^$/.test(trimmed.slice(0, marker + 2))) {
    return [];
  }
  const caret = marker + 1;
  const signature = readSignatureAt(trimmed, caret);
  if (!signature) return [];
  const end = caret + signature.length;
  if (trimmed[end] !== ']' || trimmed.slice(end + 1).trim() !== '') return [];
  const body = signature.slice(1);
  const token = body.slice(0, findTokenEnd(body));
  if (!token.includes('.') && !token.includes(':')) return [];
  const args = signatureArgs(signature);
  if (!args || !(args.startsWith('[') || args.startsWith('{'))) return [];
  if (!hasValidSignatureArgs(args, true)) return [];
  return parseSignatureRef(signature, currentClasses, lookup);
}

export function parseOperatorDocs(
  text: string,
  lookup: DocsLookup,
  options: { signatureSource?: SignatureSource } = {},
): Map<string, DocumentedMethodMetadata> {
  const entrySource = options.signatureSource ?? 'prose';
  const builders = new Map<string, MethodBuilder>();
  const getBuilder = (className: string, methodName: string): MethodBuilder => {
    const key = `${className}\0${methodName}`;
    let builder = builders.get(key);
    if (!builder) {
      builder = {
        descriptionParts: [],
        options: new Map(),
        openMarker: false,
        closedMarker: false,
        descriptionOverride: false,
        optionsOnly: false,
      };
      builders.set(key, builder);
    }
    return builder;
  };
  const addOption = (
    builder: MethodBuilder,
    key: string,
    description?: string,
    defaultValue?: string,
    appendDescription = false,
  ): void => {
    let option = builder.options.get(key);
    if (!option) {
      option = {};
      builder.options.set(key, option);
    }
    if (description) {
      if (!option.description) option.description = description;
      else if (appendDescription && !option.description.includes(description)) {
        option.description = `${option.description} ${description}`;
      }
    }
    if (defaultValue && !option.defaultValue) option.defaultValue = defaultValue;
  };
  const applyEntry = (
    builder: MethodBuilder,
    signature: string | undefined,
    signatureLines: string[],
    descriptionLines: string[],
    source: SignatureSource,
  ): void => {
    if (signature) setBuilderSignature(builder, signature, source);
    if (signature) {
      if (DOC_OPEN_MARKER.test(signature)) builder.openMarker = true;
      for (const occurrence of extractOptionOccurrences(signature)) {
        addOption(builder, occurrence.key);
      }
    }
    let currentOption: { key: string; indent: number } | undefined;
    const processLines = (rawLines: string[], allowDescription: boolean): void => {
      currentOption = undefined;
      for (const rawLine of rawLines) {
        const line = rawLine.trim();
        if (!line) continue;
        const indent = leadingIndent(rawLine);
        if (PURE_OPEN_MARKER.test(line)) {
          builder.openMarker = true;
          currentOption = undefined;
          continue;
        }
        if (PURE_CLOSED_MARKER.test(line)) {
          builder.closedMarker = true;
          currentOption = undefined;
          continue;
        }
        if (PURE_DESCRIPTION_OVERRIDE_MARKER.test(line)) {
          builder.descriptionOverride = true;
          currentOption = undefined;
          continue;
        }
        if (PURE_OPTIONS_ONLY_MARKER.test(line)) {
          builder.optionsOnly = true;
          currentOption = undefined;
          continue;
        }
        if (/^[\]\)}]+$/.test(line)) {
          currentOption = undefined;
          continue;
        }
        if (line.startsWith('$.') && (allowDescription || indent <= MAX_SIGNATURE_OPTION_INDENT)) {
          const occurrences = extractOptionOccurrences(line);
          if (occurrences.length === 0) continue;
          currentOption = {
            key: occurrences[0]!.key,
            indent,
          };
          for (let index = 0; index < occurrences.length; index++) {
            const occurrence = occurrences[index]!;
            const nextStart = occurrences[index + 1]?.start ?? line.length;
            const rest = cleanOptionDescription(line.slice(occurrence.end, nextStart));
            if (DOC_OPEN_MARKER.test(rest)) builder.openMarker = true;
            addOption(builder, occurrence.key, rest || undefined, defaultFromPhrase(rest));
          }
          continue;
        }
        if (currentOption && indent > currentOption.indent) {
          if (DOC_OPEN_MARKER.test(line)) builder.openMarker = true;
          const defaultValue = defaultFromPhrase(line);
          addOption(builder, currentOption.key, line, defaultValue, true);
          continue;
        }
        currentOption = undefined;
        if (!allowDescription) continue;
        appendUniqueDescription(builder.descriptionParts, line);
      }
    };
    processLines(signatureLines, false);
    processLines(descriptionLines, true);
  };

  const lines = text.split(/\r?\n/);
  let currentClasses: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const rawLine = lines[index]!;
    const trimmed = rawLine.trim();
    if (!trimmed) {
      index++;
      continue;
    }
    const indent = leadingIndent(rawLine);
    if (trimmed.startsWith('$')) {
      for (const occurrence of extractProseExampleSignatures(trimmed, currentClasses, lookup)) {
        setBuilderSignature(
          getBuilder(occurrence.className, occurrence.methodName),
          occurrence.signature,
          'example',
        );
      }
    }
    if (indent === 0) {
      if (trimmed === 'operators' || trimmed === 'операторы') {
        currentClasses = lookup.knownClasses.has('MAIN') ? ['MAIN'] : [];
      } else {
        const names = [...trimmed.matchAll(/[A-Za-z][A-Za-z0-9/_-]*/g)]
          .map((match) => match[0])
          .filter((name) => lookup.knownClasses.has(name));
        if (names.length > 0) {
          currentClasses = [...new Set(names)];
        } else if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(trimmed)) {
          currentClasses = [];
        }
      }
      index++;
      continue;
    }
    if (indent <= METHOD_INDENT) {
      index++;
      if (indent !== METHOD_INDENT || !trimmed.startsWith('^')) continue;
      const occurrences = extractSignatures(trimmed, currentClasses, lookup);
      if (occurrences.length === 0) continue;
      const signatureContinuation: string[] = [];
      let delta = bracketDelta(trimmed);
      while (index < lines.length && delta > 0) {
        const continuation = lines[index]!;
        signatureContinuation.push(continuation);
        delta += bracketDelta(continuation.trim());
        index++;
      }
      const descriptionLines: string[] = [];
      while (index < lines.length) {
        const next = lines[index]!;
        if (!next.trim() || leadingIndent(next) <= METHOD_INDENT) break;
        descriptionLines.push(next);
        index++;
      }
      const reconstructed = reconstructSignature(trimmed, signatureContinuation);
      for (const occurrence of occurrences) {
        const singleLine =
          signatureContinuation.length === 0 && isBalancedSignature(occurrence.signature)
            ? occurrence.signature
            : reconstructed;
        applyEntry(
          getBuilder(occurrence.className, occurrence.methodName),
          singleLine,
          signatureContinuation,
          descriptionLines,
          entrySource,
        );
      }
      continue;
    }
    index++;
  }

  const result = new Map<string, DocumentedMethodMetadata>();
  for (const [key, builder] of builders) {
    const options: MethodOptionDefinition[] = [];
    for (const [name, option] of builder.options) {
      options.push({
        name,
        ...(option.description ? { description: option.description } : {}),
        ...(option.defaultValue ? { defaultValue: option.defaultValue } : {}),
      });
    }
    const keepSignature =
      Boolean(builder.signature) &&
      (!builder.optionsOnly ||
        (builder.signatureSource === 'addition' && isValidAdditionSignature(builder.signature!)));
    const metadata: DocumentedMethodMetadata = {
      ...(keepSignature && builder.signature
        ? {
            signature: builder.signature,
            signatureSource: builder.optionsOnly
              ? builder.signatureSource
              : builder.signatureSource === 'example'
                ? 'example'
                : 'prose',
          }
        : {}),
      ...(keepSignature && builder.parameters ? { parameters: builder.parameters } : {}),
      ...(builder.descriptionParts.length > 0
        ? { description: builder.descriptionParts.join('\n') }
        : {}),
      ...(options.length > 0 ? { options } : {}),
      optionsOpen: builder.closedMarker ? false : builder.openMarker || options.length === 0,
      ...(builder.closedMarker ? { optionsClosed: true } : {}),
      ...(builder.descriptionOverride ? { descriptionOverride: true } : {}),
      ...(builder.optionsOnly ? { optionsOnly: true } : {}),
    };
    result.set(key, metadata);
  }
  return result;
}

export function extractCommentSignatures(
  rawSource: string,
  lookup: DocsLookup,
): Map<string, DocumentedMethodMetadata> {
  const result = new Map<string, DocumentedMethodMetadata>();
  const lines = rawSource.split(/\r?\n/);
  let pending: string[] = [];
  let currentClass: string | undefined;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//')) {
      pending.push(trimmed.replace(/^\/\/\s?/, ''));
      continue;
    }
    const ownerMatch =
      /(\w+)::\1\s*\([^)]*\)\s*:\s*\w+\s*\(\s*"([^"]+)"/.exec(trimmed) ??
      /(?:^|\s)(\w+)\s*\([^)]*\)\s*:\s*Methoded\s*\(\s*"([^"]+)"/.exec(trimmed);
    if (ownerMatch) currentClass = ownerMatch[2];
    if (trimmed.includes('add_native_method')) {
      const methodMatch = /add_native_method\s*\(\s*"([^"]+)"/.exec(trimmed);
      if (methodMatch) {
        const registeredMethod = methodMatch[1]!;
        for (const comment of pending) {
          if (!comment.includes('^')) continue;
          const occurrences = extractSignatures(comment, [], lookup);
          const matched = occurrences.find(
            (occurrence) =>
              occurrence.methodName === registeredMethod &&
              (!currentClass || occurrence.className === currentClass) &&
              isBalancedSignature(occurrence.signature),
          );
          if (!matched) continue;
          const key = `${matched.className}\0${registeredMethod}`;
          if (result.has(key)) break;
          result.set(key, {
            signature: matched.signature,
            signatureSource: 'comment',
            parameters: extractParameters(matched.signature),
          });
          break;
        }
      }
    }
    pending = [];
  }
  return result;
}

function mergeDocumentedMetadata(
  existing: DocumentedMethodMetadata,
  next: DocumentedMethodMetadata,
): DocumentedMethodMetadata {
  const result: DocumentedMethodMetadata = { ...existing };
  if (
    next.signature &&
    shouldPreferSignatureSource(
      result.signature ? (result.signatureSource ?? 'prose') : undefined,
      result.optionsOnly === true,
      next.signatureSource ?? 'prose',
    )
  ) {
    result.signature = next.signature;
    result.signatureSource = next.signatureSource ?? 'prose';
    if (next.parameters) result.parameters = next.parameters;
  }
  if (next.optionsOnly) result.optionsOnly = true;
  if (next.description) {
    result.description =
      next.descriptionOverride || !result.description || result.description.includes(next.description)
        ? next.description
        : `${result.description}\n${next.description}`;
  }
  if (next.descriptionOverride) result.descriptionOverride = true;
  if (next.options) {
    const options = new Map(
      (result.options ?? []).map((option) => [option.name, { ...option }]),
    );
    for (const option of next.options) {
      const current = options.get(option.name);
      if (!current) {
        options.set(option.name, { ...option });
        continue;
      }
      if (option.description && !current.description) current.description = option.description;
      if (option.defaultValue && !current.defaultValue) current.defaultValue = option.defaultValue;
    }
    result.options = [...options.values()];
  }
  if (next.optionsClosed) {
    result.optionsClosed = true;
    result.optionsOpen = false;
  } else if (next.optionsOpen) {
    result.optionsOpen = true;
  } else if (result.optionsOpen === undefined && next.optionsOpen !== undefined) {
    result.optionsOpen = next.optionsOpen;
  }
  return result;
}

export interface OperatorDocInput {
  text: string;
  source: SignatureSource;
}

export function parseOperatorDocsFiles(
  files: readonly OperatorDocInput[],
  lookup: DocsLookup,
): Map<string, DocumentedMethodMetadata> {
  const result = new Map<string, DocumentedMethodMetadata>();
  for (const { text, source } of files) {
    if (!text) continue;
    const parsed = parseOperatorDocs(text, lookup, { signatureSource: source });
    for (const [key, metadata] of parsed) {
      const existing = result.get(key);
      result.set(key, existing ? mergeDocumentedMetadata(existing, metadata) : metadata);
    }
  }
  return result;
}

const STATIC_FIELD_TYPE_SET: ReadonlySet<string> = new Set(STATIC_FIELD_TYPES);
const FIELD_HEAD_RE = /^\$\{?([A-Za-z_][A-Za-z0-9_/-]*):([A-Za-z_][A-Za-z0-9_-]*)\}?/;
const FIELD_CLASS_RE = /^[A-Za-z_][A-Za-z0-9/_-]*$/;
const FIELD_TYPE_MARKER_RE = /^type\s+([A-Za-z]+)$/i;
const FIELD_KEY_MARKER_RE = /^key\s+([A-Za-z0-9_-]+)(?:\s+([A-Za-z]+))?$/i;
const FIELDS_OPEN_MARKER_RE = /^fields\s+open$/i;

interface StaticFieldBuilder {
  name: string;
  descriptionParts: string[];
  type?: StaticFieldType;
  keys: Map<string, StaticFieldKeyDefinition>;
}

interface StaticClassFieldsBuilder {
  fields: Map<string, StaticFieldBuilder>;
  fieldsOpen: boolean;
}

function staticFieldType(value: string | undefined): StaticFieldType | undefined {
  if (!value) return undefined;
  const normalized = value.toLowerCase();
  return STATIC_FIELD_TYPE_SET.has(normalized) ? (normalized as StaticFieldType) : undefined;
}

function cleanFieldRemainder(rest: string): string | undefined {
  // Хвостовой путь после поля (`$form:elements.field`) и группы-примеры
  // (`$response:body[DATA]`) не входят в описание.
  let cursor = 0;
  while (cursor < rest.length) {
    const ch = rest[cursor]!;
    if (ch === '.') {
      cursor++;
      while (cursor < rest.length && /[A-Za-z0-9_-]/.test(rest[cursor]!)) cursor++;
      continue;
    }
    if (ch === '[' || ch === '(' || ch === '{') {
      const close = findBalanced(rest, cursor);
      if (close < 0) break;
      cursor = close + 1;
      continue;
    }
    break;
  }
  const description = rest.slice(cursor).trim();
  return description ? cleanOptionDescription(description) : undefined;
}

export function parseOperatorStaticFields(
  text: string,
  options: { markers?: boolean } = {},
): Map<string, DocumentedStaticFieldsMetadata> {
  const allowMarkers = options.markers !== false;
  const builders = new Map<string, StaticClassFieldsBuilder>();
  const getClass = (className: string): StaticClassFieldsBuilder => {
    let builder = builders.get(className);
    if (!builder) {
      builder = { fields: new Map(), fieldsOpen: false };
      builders.set(className, builder);
    }
    return builder;
  };
  const getField = (
    className: string,
    fieldName: string,
  ): StaticFieldBuilder => {
    const cls = getClass(className);
    let field = cls.fields.get(fieldName);
    if (!field) {
      field = { name: fieldName, descriptionParts: [], keys: new Map() };
      cls.fields.set(fieldName, field);
    }
    return field;
  };
  const lines = text.split(/\r?\n/);
  let currentClass: string | undefined;
  let currentField: StaticFieldBuilder | undefined;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const indent = leadingIndent(rawLine);
    if (indent === 0) {
      currentField = undefined;
      if (
        FIELD_CLASS_RE.test(trimmed) &&
        trimmed !== 'operators' &&
        trimmed !== 'операторы'
      ) {
        currentClass = trimmed;
      } else {
        currentClass = undefined;
      }
      continue;
    }
    if (indent <= METHOD_INDENT) {
      currentField = undefined;
      if (allowMarkers && FIELDS_OPEN_MARKER_RE.test(trimmed)) {
        if (currentClass) getClass(currentClass).fieldsOpen = true;
        continue;
      }
      const match = FIELD_HEAD_RE.exec(trimmed);
      if (!match || !currentClass) continue;
      const className = match[1]!;
      const fieldName = match[2]!;
      const field = getField(className, fieldName);
      const description = cleanFieldRemainder(trimmed.slice(match[0].length));
      if (description) appendUniqueDescription(field.descriptionParts, description);
      currentField = field;
      continue;
    }
    if (!currentField) continue;
    if (allowMarkers) {
      if (FIELDS_OPEN_MARKER_RE.test(trimmed)) {
        if (currentClass) getClass(currentClass).fieldsOpen = true;
        continue;
      }
      const typeMatch = FIELD_TYPE_MARKER_RE.exec(trimmed);
      if (typeMatch) {
        const type = staticFieldType(typeMatch[1]);
        if (type) currentField.type = type;
        continue;
      }
      const keyMatch = FIELD_KEY_MARKER_RE.exec(trimmed);
      if (keyMatch) {
        const key: StaticFieldKeyDefinition = { name: keyMatch[1]! };
        const type = staticFieldType(keyMatch[2]);
        if (type) key.type = type;
        currentField.keys.set(key.name, key);
        continue;
      }
    }
    appendUniqueDescription(currentField.descriptionParts, trimmed);
  }
  const result = new Map<string, DocumentedStaticFieldsMetadata>();
  for (const [className, builder] of builders) {
    const fields: DocumentedStaticFieldMetadata[] = [];
    for (const field of builder.fields.values()) {
      const keys = [...field.keys.values()];
      fields.push({
        name: field.name,
        ...(field.descriptionParts.length > 0
          ? { description: field.descriptionParts.join('\n') }
          : {}),
        ...(field.type ? { type: field.type } : {}),
        ...(keys.length > 0 ? { keys } : {}),
      });
    }
    result.set(className, {
      fields,
      ...(builder.fieldsOpen ? { fieldsOpen: true } : {}),
    });
  }
  return result;
}

export function parseOperatorStaticFieldsFiles(
  files: readonly string[],
): Map<string, DocumentedStaticFieldsMetadata> {
  const merged = new Map<
    string,
    { fields: Map<string, DocumentedStaticFieldMetadata>; fieldsOpen?: boolean }
  >();
  for (let index = 0; index < files.length; index++) {
    const text = files[index]!;
    if (!text) continue;
    for (const [className, metadata] of parseOperatorStaticFields(text, {
      markers: index > 0,
    })) {
      let target = merged.get(className);
      if (!target) {
        target = { fields: new Map() };
        merged.set(className, target);
      }
      if (metadata.fieldsOpen) target.fieldsOpen = true;
      for (const field of metadata.fields) {
        const existing = target.fields.get(field.name);
        if (!existing) {
          target.fields.set(field.name, { ...field, ...(field.keys ? { keys: field.keys.slice() } : {}) });
          continue;
        }
        if (field.description && !existing.description) existing.description = field.description;
        if (field.type) existing.type = field.type;
        if (field.keys) {
          const keys = new Map((existing.keys ?? []).map((key) => [key.name, key]));
          for (const key of field.keys) keys.set(key.name, { ...key });
          existing.keys = [...keys.values()];
        }
      }
    }
  }
  const result = new Map<string, DocumentedStaticFieldsMetadata>();
  for (const [className, entry] of merged) {
    result.set(className, {
      fields: [...entry.fields.values()],
      ...(entry.fieldsOpen ? { fieldsOpen: true } : {}),
    });
  }
  return result;
}
