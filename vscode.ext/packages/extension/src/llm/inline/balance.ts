import type { InlineBalanceInput, InlineBalanceResult } from './types';

type Source = 'prefix' | 'candidate' | 'suffix';
type HtmlPhase = 'text' | 'tag' | 'comment' | 'script' | 'style';
type BracketKind = 'root' | 'paren' | 'square' | 'curly';

interface CodeFrame {
  readonly type: 'code';
  readonly kind: BracketKind;
  readonly source: Source;
  readonly usesTemplate: boolean;
  phase: HtmlPhase;
  enterAfterTag: 'script' | 'style' | null;
  tagQuote: '"' | "'" | null;
  lineComment: boolean;
  directive: 'multiline' | null;
  exprCommentDepth: number;
}

interface StringFrame {
  readonly type: 'string';
  readonly quote: '"' | "'";
}

interface InterpFrame {
  readonly type: 'interp';
  readonly kind: 'call' | 'variable';
  readonly templateContext: boolean;
  afterArgs: boolean;
}

type Frame = CodeFrame | StringFrame | InterpFrame;

const ESCAPABLE = new Set(['^', '$', ';', '@', '(', ')', '[', ']', '{', '}', '"', ':', '#']);
const OPEN_BRACKETS = new Set(['(', '[', '{']);
const CLOSE_FOR: Readonly<Record<Exclude<BracketKind, 'root'>, string>> = {
  paren: ')',
  square: ']',
  curly: '}',
};
const KIND_FOR_OPEN: Readonly<Record<string, Exclude<BracketKind, 'root'>>> = {
  '(': 'paren',
  '[': 'square',
  '{': 'curly',
};
const DIRECTIVE_AT_COLUMN_ONE = /^@(?:CLASS|BASE|USE|OPTIONS)(?=\s|$)/;

function isHexDigit(ch: string | undefined): boolean {
  return ch !== undefined && /^[0-9A-Fa-f]$/.test(ch);
}

function isOpenBracket(ch: string): boolean {
  return OPEN_BRACKETS.has(ch);
}

function isIdentLike(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 45 ||
    code >= 0x80
  );
}

function isCallHeadChar(ch: string): boolean {
  return ch === '.' || ch === ':' || ch === '$' || isIdentLike(ch);
}

function isVariablePathChar(ch: string): boolean {
  return ch === '.' || ch === ':' || ch === '$' || isIdentLike(ch);
}

function isWhitespace(ch: string): boolean {
  return /\s/.test(ch);
}

function isAsciiLetter(ch: string | undefined): boolean {
  return ch !== undefined && /^[A-Za-z]$/.test(ch);
}

class InlineBalanceScanner {
  private readonly text: string;
  private readonly prefixLength: number;
  private readonly candidateEnd: number;
  private readonly stack: Frame[];
  private index = 0;
  private lastTokenOpen = false;
  private failed = false;

  constructor(input: InlineBalanceInput) {
    this.text = input.prefixTail + input.candidate + input.suffixHead;
    this.prefixLength = input.prefixTail.length;
    this.candidateEnd = this.prefixLength + input.candidate.length;
    this.stack = [
      this.createCodeFrame('root', 'prefix', input.template),
    ];
  }

  private createCodeFrame(
    kind: BracketKind,
    source: Source,
    usesTemplate: boolean,
  ): CodeFrame {
    return {
      type: 'code',
      kind,
      source,
      usesTemplate,
      phase: 'text',
      enterAfterTag: null,
      tagQuote: null,
      lineComment: false,
      directive: null,
      exprCommentDepth: 0,
    };
  }

  private top(): Frame {
    return this.stack[this.stack.length - 1]!;
  }

  private sourceAt(index: number): Source {
    if (index < this.prefixLength) return 'prefix';
    if (index < this.candidateEnd) return 'candidate';
    return 'suffix';
  }

  private isColumnOne(index: number): boolean {
    return index === 0 || this.text[index - 1] === '\n';
  }

  private startsWithWithin(text: string, index: number, limit: number): boolean {
    return index + text.length <= limit && this.text.startsWith(text, index);
  }

  private startsWithClosingTag(tag: 'script' | 'style', index: number, limit: number): boolean {
    const needle = `</${tag}`;
    if (index + needle.length > limit) return false;
    return this.text.slice(index, index + needle.length).toLowerCase() === needle;
  }

  scanTo(limit: number): void {
    while (this.index < limit && !this.failed) {
      const top = this.top();
      const index = this.index;
      const ch = this.text[index]!;
      if (top.type === 'string') {
        this.scanStringChar(top, index, ch, limit);
      } else if (top.type === 'interp') {
        this.scanInterpChar(top, index, ch);
      } else {
        this.scanCodeChar(top, index, ch, limit);
      }
    }
    if (!this.failed) {
      while (this.top().type === 'interp') this.stack.pop();
    }
  }

  private topIsNeutral(): boolean {
    const top = this.top();
    if (top.type !== 'code') return false;
    if (top.lineComment || top.exprCommentDepth > 0 || top.directive !== null) return false;
    return !(top.usesTemplate && top.phase !== 'text');
  }

  prefixIsNeutral(): boolean {
    return !this.failed && this.topIsNeutral();
  }

  candidateIsSelfContained(): boolean {
    if (this.failed || !this.topIsNeutral()) return false;
    return !this.stack.some(
      (frame) =>
        frame.type === 'code' &&
        frame.kind !== 'root' &&
        frame.source === 'candidate',
    );
  }

  suffixIsComplete(truncated: boolean): boolean {
    if (this.failed) return false;
    if (truncated) return true;
    if (this.stack.length !== 1) return false;
    const root = this.top();
    if (root.type !== 'code') return false;
    if (root.exprCommentDepth > 0) return false;
    if (root.usesTemplate && root.phase !== 'text') return false;
    return true;
  }

  lastCodeTokenIsOpening(): boolean {
    return !this.failed && this.lastTokenOpen;
  }

  private escapeLength(index: number, limit: number): number {
    if (index + 1 >= limit) return 0;
    const next = this.text[index + 1]!;
    if (!ESCAPABLE.has(next)) return 0;
    if (next === '#') {
      if (
        index + 3 < limit &&
        isHexDigit(this.text[index + 2]) &&
        isHexDigit(this.text[index + 3])
      ) {
        return 4;
      }
      return 2;
    }
    return 2;
  }

  private pushCodeFrame(ch: string, source: Source, templateContext: boolean): void {
    const kind = KIND_FOR_OPEN[ch]!;
    const usesTemplate = templateContext && ch === '{';
    this.stack.push(this.createCodeFrame(kind, source, usesTemplate));
  }

  private closeCodeFrame(ch: string, index: number): void {
    const top = this.top();
    if (top.type !== 'code' || top.kind === 'root') {
      this.failed = true;
      return;
    }
    if (CLOSE_FOR[top.kind] !== ch) {
      this.failed = true;
      return;
    }
    this.stack.pop();
    this.lastTokenOpen = false;
    this.index = index + 1;
  }

  private scanStringChar(frame: StringFrame, index: number, ch: string, limit: number): void {
    if (ch === frame.quote) {
      this.stack.pop();
      this.lastTokenOpen = false;
      this.index = index + 1;
      return;
    }
    if (ch === '^') {
      const escapeLength = this.escapeLength(index, limit);
      this.lastTokenOpen = false;
      if (escapeLength > 0) {
        this.index = index + escapeLength;
        return;
      }
      this.stack.push({
        type: 'interp',
        kind: 'call',
        templateContext: false,
        afterArgs: false,
      });
      this.index = index + 1;
      return;
    }
    if (ch === '$') {
      this.lastTokenOpen = false;
      this.stack.push({
        type: 'interp',
        kind: 'variable',
        templateContext: false,
        afterArgs: false,
      });
      this.index = index + 1;
      return;
    }
    this.index = index + 1;
  }

  private scanInterpChar(frame: InterpFrame, index: number, ch: string): void {
    if (isOpenBracket(ch)) {
      this.pushCodeFrame(ch, this.sourceAt(index), frame.templateContext);
      if (frame.kind === 'call') frame.afterArgs = true;
      this.lastTokenOpen = true;
      this.index = index + 1;
      return;
    }
    const consumes =
      frame.kind === 'call'
        ? !frame.afterArgs && isCallHeadChar(ch)
        : isVariablePathChar(ch);
    if (consumes) {
      this.lastTokenOpen = false;
      this.index = index + 1;
      return;
    }
    this.stack.pop();
  }

  private scanCodeChar(frame: CodeFrame, index: number, ch: string, limit: number): void {
    if (frame.lineComment) {
      if (ch === '\n') frame.lineComment = false;
      this.index = index + 1;
      return;
    }
    if (frame.directive !== null) {
      if (this.isColumnOne(index) && ch === '@') {
        frame.directive = null;
      } else {
        this.index = index + 1;
        return;
      }
    }
    if (frame.exprCommentDepth > 0) {
      if (ch === '\n') {
        frame.exprCommentDepth = 0;
        this.index = index + 1;
        return;
      }
      if (ch === '(') {
        frame.exprCommentDepth += 1;
        this.index = index + 1;
        return;
      }
      if (ch === ')') {
        frame.exprCommentDepth -= 1;
        if (frame.exprCommentDepth === 0) return;
        this.index = index + 1;
        return;
      }
      this.index = index + 1;
      return;
    }
    if (this.isColumnOne(index)) {
      if (ch === '#') {
        this.lastTokenOpen = false;
        frame.lineComment = true;
        this.index = index + 1;
        return;
      }
      if (
        ch === '@' &&
        frame.kind === 'root' &&
        DIRECTIVE_AT_COLUMN_ONE.test(this.text.slice(index))
      ) {
        this.lastTokenOpen = false;
        frame.directive = 'multiline';
        this.index = index + 1;
        return;
      }
    }
    if (frame.usesTemplate) {
      this.scanTemplateChar(frame, index, ch, limit);
      return;
    }
    this.scanParser3Char(frame, index, ch, limit);
  }

  private scanTemplateChar(frame: CodeFrame, index: number, ch: string, limit: number): void {
    if (ch === '$') {
      this.lastTokenOpen = false;
      this.stack.push({
        type: 'interp',
        kind: 'variable',
        templateContext: true,
        afterArgs: false,
      });
      this.index = index + 1;
      return;
    }
    if (ch === '^') {
      this.lastTokenOpen = false;
      const escapeLength = this.escapeLength(index, limit);
      if (escapeLength > 0) {
        this.index = index + escapeLength;
        return;
      }
      this.stack.push({
        type: 'interp',
        kind: 'call',
        templateContext: true,
        afterArgs: false,
      });
      this.index = index + 1;
      return;
    }
    if (frame.phase === 'tag') {
      if (!isWhitespace(ch)) this.lastTokenOpen = false;
      if (frame.tagQuote !== null) {
        if (ch === frame.tagQuote) frame.tagQuote = null;
      } else if (ch === '"' || ch === "'") {
        frame.tagQuote = ch;
      } else if (ch === '>') {
        frame.phase = frame.enterAfterTag ?? 'text';
        frame.enterAfterTag = null;
      }
      this.index = index + 1;
      return;
    }
    if (frame.phase === 'comment') {
      if (!isWhitespace(ch)) this.lastTokenOpen = false;
      if (this.startsWithWithin('-->', index, limit)) {
        frame.phase = 'text';
        this.index = index + 3;
        return;
      }
      this.index = index + 1;
      return;
    }
    if (frame.phase === 'script' || frame.phase === 'style') {
      if (!isWhitespace(ch)) this.lastTokenOpen = false;
      if (this.startsWithClosingTag(frame.phase, index, limit)) {
        frame.phase = 'tag';
        frame.enterAfterTag = null;
        frame.tagQuote = null;
        this.index = index + `</${frame.phase}`.length;
        return;
      }
      this.index = index + 1;
      return;
    }
    if (frame.kind === 'curly' && ch === '}') {
      this.closeCodeFrame(ch, index);
      return;
    }
    if (frame.kind === 'curly' && ch === '{') {
      this.stack.push(this.createCodeFrame('curly', this.sourceAt(index), true));
      this.lastTokenOpen = true;
      this.index = index + 1;
      return;
    }
    if (frame.kind === 'square' && ch === ']') {
      this.closeCodeFrame(ch, index);
      return;
    }
    if (frame.kind === 'square' && (ch === '[' || ch === '{')) {
      this.stack.push(
        this.createCodeFrame(ch === '[' ? 'square' : 'curly', this.sourceAt(index), true),
      );
      this.lastTokenOpen = true;
      this.index = index + 1;
      return;
    }
    if (ch === '<') {
      if (this.startsWithWithin('<!--', index, limit)) {
        frame.phase = 'comment';
        frame.enterAfterTag = null;
        frame.tagQuote = null;
        this.lastTokenOpen = false;
        this.index = index + 4;
        return;
      }
      const tagName = this.templateTagAt(index, limit);
      if (tagName !== undefined) {
        frame.phase = 'tag';
        frame.enterAfterTag = tagName;
        frame.tagQuote = null;
        this.lastTokenOpen = false;
        this.index = index + 1;
        return;
      }
    }
    if (!isWhitespace(ch)) this.lastTokenOpen = false;
    this.index = index + 1;
  }

  private templateTagAt(index: number, limit: number): 'script' | 'style' | null | undefined {
    const slice = this.text.slice(index);
    if (/^<script(?=[\s/>])/i.test(slice) && index + 7 <= limit) return 'script';
    if (/^<style(?=[\s/>])/i.test(slice) && index + 6 <= limit) return 'style';
    if (index + 1 >= limit) return undefined;
    const next = this.text[index + 1]!;
    if (isAsciiLetter(next) || next === '!' || next === '?' || next === '/') return null;
    return undefined;
  }

  private scanParser3Char(frame: CodeFrame, index: number, ch: string, limit: number): void {
    if (ch === '"' || ch === "'") {
      this.lastTokenOpen = false;
      this.stack.push({ type: 'string', quote: ch });
      this.index = index + 1;
      return;
    }
    if (ch === '#') {
      if (frame.kind === 'paren') {
        this.lastTokenOpen = false;
        frame.exprCommentDepth = 1;
        this.index = index + 1;
        return;
      }
      this.lastTokenOpen = false;
      this.index = index + 1;
      return;
    }
    if (ch === '^') {
      this.lastTokenOpen = false;
      const escapeLength = this.escapeLength(index, limit);
      this.index = index + (escapeLength > 0 ? escapeLength : 1);
      return;
    }
    if (ch === '$') {
      this.lastTokenOpen = false;
      this.index = index + 1;
      return;
    }
    if (isOpenBracket(ch)) {
      this.pushCodeFrame(ch, this.sourceAt(index), false);
      this.lastTokenOpen = true;
      this.index = index + 1;
      return;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      this.closeCodeFrame(ch, index);
      return;
    }
    if (!isWhitespace(ch)) this.lastTokenOpen = false;
    this.index = index + 1;
  }
}

export function checkInlineBalance(input: InlineBalanceInput): InlineBalanceResult {
  const scanner = new InlineBalanceScanner(input);
  const prefixEnd = input.prefixTail.length;
  const candidateEnd = prefixEnd + input.candidate.length;
  scanner.scanTo(prefixEnd);
  if (!scanner.prefixIsNeutral()) return { ok: false, reason: 'unbalanced' };
  scanner.scanTo(candidateEnd);
  if (!scanner.candidateIsSelfContained()) return { ok: false, reason: 'unbalanced' };
  scanner.scanTo(input.prefixTail.length + input.candidate.length + input.suffixHead.length);
  if (!scanner.suffixIsComplete(input.suffixTruncated)) {
    return { ok: false, reason: 'unbalanced' };
  }
  return { ok: true };
}

export function inlineMultilineAllowed(prefix: string, template: boolean): boolean {
  const lineStart = prefix.lastIndexOf('\n') + 1;
  if (/^[ \t]*$/.test(prefix.slice(lineStart))) return true;
  const scanner = new InlineBalanceScanner({
    prefixTail: prefix,
    candidate: '',
    suffixHead: '',
    prefixTruncated: false,
    suffixTruncated: true,
    template,
  });
  scanner.scanTo(prefix.length);
  return scanner.lastCodeTokenIsOpening();
}
