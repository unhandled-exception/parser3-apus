import {
  CallArgument,
  CallParameter,
  CallSite,
  ClassDeclaration,
  ClassReference,
  CstNode,
  IncludeCall,
  IncludeDirective,
  MethodDeclaration,
  MethodParameterDeclaration,
  OptionEntry,
  ParseOptions,
  ParseResult,
  ParserError,
  Range,
  StaticFieldOccurrence,
  Symbols,
  TemplateDirective,
  Token,
  TokenKind,
  UseCall,
  VariableOccurrence,
} from './types';
import {
  isAsciiDigitCode,
  isAsciiLetterCode,
  isDigitChar,
  isHexDigitChar,
  isWhitespaceChar,
} from './char-classes';

const ESCAPABLE = new Set(['^', '$', ';', '@', '(', ')', '[', ']', '{', '}', '"', ':', '#']);

const NON_LITERAL_TOKEN_KINDS = new Set<TokenKind>([
  'variable',
  'property',
  'call-method',
  'call-receiver',
  'call-separator',
  'escape',
  'punctuation',
  'comment',
]);

export interface LiteralCallParameterValue {
  text: string;
  range: Range;
}

/**
 * Литеральное значение параметра вызова: для round-строки снимает внешние
 * кавычки и сужает диапазон до содержимого без внешних пробелов. Для square,
 * curly и нелитеральных выражений возвращает `undefined`.
 */
export function literalCallParameterValue(
  parameter: CallParameter,
): LiteralCallParameterValue | undefined {
  if (parameter.syntax !== 'round' || parameter.literalText === undefined) return undefined;
  if (parameter.range.end - parameter.range.start < 2) return undefined;
  return {
    text: parameter.literalText,
    range: { start: parameter.range.start + 1, end: parameter.range.end - 1 },
  };
}

function collectNodeSeparators(node: CstNode, syntax: CallArgument['syntax']): number[] {
  const separators: number[] = [];
  const collectTextSemicolons = (token: Token): void => {
    for (let i = 0; i < token.text.length; i++) {
      if (token.text[i] === ';') separators.push(token.start + i);
    }
  };
  const collectCurly = (current: CstNode): void => {
    for (const child of current.children) {
      if (child.node) {
        if (child.node.type === 'CodeBlock') collectCurly(child.node);
        continue;
      }
      const token = child.token;
      if (!token) continue;
      if (token.kind === 'text') collectTextSemicolons(token);
    }
  };
  if (syntax === 'curly') {
    collectCurly(node);
    return separators;
  }
  for (const child of node.children) {
    const token = child.token;
    if (!token) continue;
    if (syntax === 'round') {
      if (token.kind === 'punctuation' && token.text === ';') separators.push(token.start);
    } else if (token.kind === 'text') {
      collectTextSemicolons(token);
    }
  }
  return separators;
}

function nodeContentParts(
  contentStart: number,
  contentEnd: number,
  separators: number[],
): Range[] {
  const parts: Range[] = [];
  let partStart = contentStart;
  for (const separator of separators) {
    parts.push({ start: partStart, end: separator });
    partStart = separator + 1;
  }
  parts.push({ start: partStart, end: contentEnd });
  return parts;
}

function findGroupNode(
  node: CstNode,
  start: number,
  end: number,
): { node: CstNode; syntax: CallArgument['syntax'] } | undefined {
  if (node.start === start && node.end === end) {
    const detailSyntax = node.detail?.syntax;
    if (node.type === 'ArgumentGroup' && (detailSyntax === 'round' || detailSyntax === 'square' || detailSyntax === 'curly')) {
      return { node, syntax: detailSyntax };
    }
    if (node.type === 'RoundConstructor' || node.type === 'ExpressionGroup') {
      return { node, syntax: 'round' };
    }
    if (node.type === 'SquareConstructor') return { node, syntax: 'square' };
    if (node.type === 'CurlyConstructor' || node.type === 'CodeBlock') {
      return { node, syntax: 'curly' };
    }
  }
  for (const child of node.children) {
    if (!child.node) continue;
    if (child.node.end <= start || child.node.start >= end) continue;
    const found = findGroupNode(child.node, start, end);
    if (found) return found;
  }
  return undefined;
}

/** Разбивает содержимое скобочной группы на части по `;` по грамматике параметров. */
export function groupContentParts(parseResult: ParseResult, range: Range): Range[] | undefined {
  const found = findGroupNode(parseResult.root, range.start, range.end);
  if (!found || found.node.end - found.node.start < 2) return undefined;
  const contentStart = found.node.start + 1;
  const contentEnd = found.node.end - 1;
  return nodeContentParts(
    contentStart,
    contentEnd,
    collectNodeSeparators(found.node, found.syntax),
  );
}

const WORD_OPERATORS = new Set([
  'true',
  'false',
  'def',
  'in',
  'is',
  'lt',
  'gt',
  'le',
  'ge',
  'eq',
  'ne',
]);

const FILE_TEST_OPERATORS = ['-f', '-d', '-l'] as const;

const DIRECTIVES = new Set(['CLASS', 'USE', 'BASE', 'OPTIONS']);

export const CLASS_OPTIONS = new Set(['partial', 'locals', 'static', 'dynamic']);

function stripUriQuery(file: string): string {
  const query = file.search(/[?#]/);
  return query >= 0 ? file.slice(0, query) : file;
}

function normalizeTemplateFile(file: string): string {
  let normalized = stripUriQuery(file);
  if (FILE_URL_RE.test(normalized)) {
    try {
      normalized = decodeURIComponent(normalized.replace(FILE_URL_PREFIX_RE, ''));
    } catch {
      normalized = normalized.replace(FILE_URL_PREFIX_RE, '');
    }
  }
  return normalized.replaceAll('\\', '/');
}

export function templateClassNameForFile(file: string): string {
  return `pfTemplate:${normalizeTemplateFile(file)}`;
}

export function isTemplateFilePath(file: string | undefined): file is string {
  if (!file) return false;
  return PT_EXT_RE.test(stripUriQuery(file));
}

interface TemplateDirectiveMatch {
  kind: 'base' | 'import';
  start: number;
  keywordEnd: number;
  lineEnd: number;
}

interface TemplateState {
  comment: boolean;
  script: boolean;
  style: boolean;
  tag: boolean;
  /** Сейчас читается имя тега (например, `<div`). */
  tagName: boolean;
  /** После закрытия текущего тега переключиться в режим script/style. */
  enterAfterTag: 'script' | 'style' | null;
  /** Читается закрывающий тег для script/style. */
  closing: 'script' | 'style' | null;
}

function emptyTemplateState(): TemplateState {
  return {
    comment: false,
    script: false,
    style: false,
    tag: false,
    tagName: false,
    enterAfterTag: null,
    closing: null,
  };
}

const FILE_URL_RE = /^file:\/\//i;
const FILE_URL_PREFIX_RE = /^file:\/\/(?:localhost)?/i;
const PT_EXT_RE = /\.pt$/i;
const SCRIPT_TAG_RE = /^<script(?=[\s/>])/i;
const STYLE_TAG_RE = /^<style(?=[\s/>])/i;
const TRAILING_SPACE_TAB_RE = /[ \t]+$/;

function isIdentStartChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return isAsciiLetterCode(code) || code === 95 || code >= 0x80;
}

function isIdentLikeChar(ch: string | undefined, allowHyphen: boolean): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    isAsciiLetterCode(code) ||
    isAsciiDigitCode(code) ||
    code === 95 ||
    (allowHyphen && code === 45) ||
    code >= 0x80
  );
}

function isIdentChar(ch: string | undefined): boolean {
  return isIdentLikeChar(ch, true);
}

function isExpressionIdentChar(ch: string | undefined): boolean {
  return isIdentLikeChar(ch, false);
}

type NameMode = 'simple' | 'expression' | 'braced';

interface StaticFieldHead {
  className: string;
  classRange: Range;
  dynamic: boolean;
  fieldName?: string;
  fieldRange?: Range;
  braced: boolean;
}

function nameModeForEnv(env: 'text' | 'code' | 'expression'): NameMode {
  return env === 'expression' ? 'expression' : 'simple';
}

// Внутри `${...}` Parser3 (LS_VAR_NAME_CURLY) читает имя до разделителей
// пути и вложенных конструкций; перевод строки ограничивает восстановление
// незакрытой `${`.
function isBracedNameChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  // LF, CR, $, (, ., :, [, }
  return (
    code !== 10 &&
    code !== 13 &&
    code !== 36 &&
    code !== 40 &&
    code !== 46 &&
    code !== 58 &&
    code !== 91 &&
    code !== 125
  );
}

function isWordBoundary(ch: string | undefined): boolean {
  return !ch || !isIdentChar(ch);
}

/**
 * Рукописный потоковый парсер Parser3 с lossless CST, восстановлением после
 * ошибок и лёгким слоем символов/ссылок. Не зависит от каталога, SQL или fs.
 */
export class Parser {
  readonly text: string;
  private readonly n: number;
  readonly tokens: Token[] = [];
  readonly errors: ParserError[] = [];
  private readonly stack: CstNode[] = [];
  private root!: CstNode;
  private template: TemplateState = emptyTemplateState();
  private readonly symbols: Symbols = {
    classes: [],
    classReferences: [],
    methods: [],
    calls: [],
    useDirectives: [],
    templateDirectives: [],
    useCalls: [],
    includeCalls: [],
    variables: [],
    staticFields: [],
  };
  private readonly isTemplate: boolean;
  private readonly templateClassName: string;
  private currentClass: string;
  private currentClassDecl: ClassDeclaration | undefined;
  private currentMethod: MethodDeclaration | undefined;
  private hasExplicitMethods = false;

  constructor(text: string, options?: ParseOptions) {
    // Ничего не нормализуем: смещения — исходные UTF-16 смещения.
    this.text = text;
    this.n = text.length;
    this.isTemplate = isTemplateFilePath(options?.file);
    this.templateClassName = this.isTemplate
      ? templateClassNameForFile(options!.file!)
      : 'MAIN';
    this.currentClass = this.templateClassName;
  }

  parse(): ParseResult {
    this.root = { type: 'Document', start: 0, end: this.n, children: [] };
    this.stack.length = 0;
    this.stack.push(this.root);
    while (this.pos < this.n) {
      if (this.isColumn1(this.pos) && this.text[this.pos] === '@') {
        this.closeCurrentMethod(this.pos);
        this.parseAtDirectiveOrMethod();
        continue;
      }
      const templateDirective = this.matchTemplateDirectiveAt(this.pos);
      if (templateDirective) {
        this.closeCurrentMethod(this.pos);
        this.parseTemplateDirective(templateDirective);
        continue;
      }
      const before = this.pos;
      this.parseTextRegion(undefined, 'text');
      if (this.pos === before) {
        // Страховка: на неожиданном вводе всегда потребляем символ.
        this.emit('text', this.pos, this.pos + 1);
      }
    }
    this.closeCurrentMethod(this.n);
    this.root.end = this.n;
    if (!this.hasExplicitMethods) {
      this.symbols.methods.push({
        name: 'main',
        rawName: 'main',
        className: this.templateClassName,
        isStatic: false,
        nameRange: { start: 0, end: 0 },
        range: { start: 0, end: this.n },
        parameters: [],
        locals: [],
        allVarsLocal: this.isTemplate,
        explicitResult: false,
        implicitMain: true,
      });
    }
    const methods = this.symbols.methods;
    const enclosingMethod = (offset: number): MethodDeclaration | undefined => {
      for (let i = methods.length - 1; i >= 0; i--) {
        const m = methods[i];
        if (m.range.start <= offset && offset <= m.range.end) return m;
      }
      return undefined;
    };
    return {
      text: this.text,
      root: this.root,
      tokens: this.tokens,
      errors: this.errors,
      symbols: this.symbols,
      hasExplicitMethods: this.hasExplicitMethods,
      isTemplate: this.isTemplate,
      enclosingMethod,
    };
  }

  private pos = 0;

  private isColumn1(offset: number): boolean {
    return offset === 0 || this.text[offset - 1] === '\n';
  }

  private currentContainer(): CstNode {
    return this.stack[this.stack.length - 1];
  }

  private emit(kind: TokenKind, start: number, end: number, role?: string): Token {
    if (end <= start) {
      throw new Error(`Empty token ${kind} at ${start}`);
    }
    const token: Token = {
      kind,
      start,
      end,
      text: this.text.slice(start, end),
      ...(role ? { role } : {}),
    };
    this.tokens.push(token);
    this.currentContainer().children.push({ token });
    return token;
  }

  private openNode(type: string, start: number, rawName?: string): CstNode {
    const node: CstNode = {
      type,
      start,
      end: start,
      children: [],
      ...(rawName !== undefined ? { rawName } : {}),
    };
    this.currentContainer().children.push({ node });
    this.stack.push(node);
    return node;
  }

  private closeNode(node: CstNode, end: number): CstNode {
    node.end = end;
    if (this.stack[this.stack.length - 1] === node) this.stack.pop();
    else {
      // Восстанавливаем стек до ближайшего вхождения этого узла.
      const index = this.stack.lastIndexOf(node);
      if (index >= 0) this.stack.length = index;
    }
    return node;
  }

  private error(code: string, message: string, start: number, end: number): ParserError {
    const err: ParserError = { code, message, start, end: Math.max(start, end) };
    this.errors.push(err);
    return err;
  }

  private flushTemplateSegment(start: number, end: number): void {
    if (end <= start) return;
    let i = start;
    let runStart = start;
    let runKind = this.templateKind();
    const updateRun = (at: number): void => {
      // В позиции `at` (текущий индекс после потребления символа) классификация
      // могла измениться для символов, начинающихся с at+1.
      const nextKind = this.templateKind();
      if (nextKind !== runKind) {
        if (at + 1 > runStart) this.emit(runKind, runStart, at + 1);
        runStart = at + 1;
        runKind = nextKind;
      }
    };

    while (i < end) {
      const ch = this.text[i];
      if (this.template.comment) {
        if (ch === '-' && this.text.startsWith('-->', i) && i + 3 <= end) {
          i += 3;
          this.template.comment = false;
          updateRun(i - 1);
          continue;
        }
        i++;
        continue;
      }
      if (this.template.script || this.template.style) {
        const which = this.template.script ? 'script' : 'style';
        const closeName = `</${which}`;
        const afterName = this.text[i + closeName.length];
        if (
          ch === '<' &&
          this.text.slice(i, i + closeName.length).toLowerCase() === closeName &&
          afterName !== undefined &&
          (isWhitespaceChar(afterName) || afterName === '/' || afterName === '>')
        ) {
          let j = i + closeName.length;
          while (j < end && this.text[j] !== '>') j++;
          if (j >= end) {
            i++;
            continue;
          }
          if (i > runStart) this.emit(runKind, runStart, i);
          j++;
          this.emit('html-tag', i, j);
          this.template.script = false;
          this.template.style = false;
          this.template.tag = false;
          this.template.tagName = false;
          this.template.closing = null;
          i = j;
          runStart = i;
          runKind = this.templateKind();
          continue;
        }
        i++;
        continue;
      }
      if (this.template.tag) {
        if (this.template.tagName) {
          if (ch === '>' || ch === '/' || isWhitespaceChar(ch)) this.template.tagName = false;
        }
        if (ch === '>') {
          this.template.tag = false;
          this.template.tagName = false;
          if (this.template.enterAfterTag) {
            if (this.template.enterAfterTag === 'script') this.template.script = true;
            else this.template.style = true;
            this.template.enterAfterTag = null;
          }
          this.template.closing = null;
          i++;
          updateRun(i - 1);
          continue;
        }
        i++;
        continue;
      }
      if (ch === '<') {
        const rest = this.text.slice(i, end);
        if (rest.startsWith('<!--')) {
          if (i > runStart) this.emit(runKind, runStart, i);
          this.template.comment = true;
          const commentStart = i;
          i += 4;
          runStart = commentStart;
          runKind = 'html-comment';
          continue;
        }
        const scriptMatch = SCRIPT_TAG_RE.test(rest);
        const styleMatch = STYLE_TAG_RE.test(rest);
        if (scriptMatch || styleMatch) {
          this.template.tag = true;
          this.template.tagName = true;
          this.template.enterAfterTag = scriptMatch ? 'script' : 'style';
          i++;
          updateRun(i - 1);
          continue;
        }
        if (i + 1 < end) {
          const tagCode = this.text.charCodeAt(i + 1);
          if (
            isAsciiLetterCode(tagCode) ||
            tagCode === 33 ||
            tagCode === 63 ||
            tagCode === 47
          ) {
            this.template.tag = true;
            this.template.tagName = true;
            i++;
            updateRun(i - 1);
            continue;
          }
        }
      }
      i++;
    }
    if (runStart < end) this.emit(runKind, runStart, end);
  }

  private templateKind(): TokenKind {
    if (this.template.comment) return 'html-comment';
    if (this.template.script) return 'html-script';
    if (this.template.style) return 'html-style';
    if (this.template.tag) return this.template.tagName ? 'html-tag' : 'html-attr';
    return 'text';
  }

  private emitLiteralSegment(start: number, end: number, templateAware: boolean): void {
    if (end <= start) return;
    if (!templateAware) {
      this.emit('text', start, end);
      return;
    }
    this.flushTemplateSegment(start, end);
  }

  private hasSquareClosingBracket(from: number): boolean {
    let depth = 0;
    for (let i = from; i < this.n; i++) {
      const ch = this.text[i]!;
      if (this.isColumn1(i) && (ch === '@' || ch === '^' || ch === '#')) return false;
      if (ch === '^') {
        const next = this.text[i + 1];
        if (next !== undefined && ESCAPABLE.has(next)) {
          if (
            next === '#' &&
            isHexDigitChar(this.text[i + 2]) &&
            isHexDigitChar(this.text[i + 3])
          ) {
            i += 3;
          } else {
            i += 1;
          }
          continue;
        }
      }
      if (ch === '[') {
        depth++;
        continue;
      }
      if (ch === ']') {
        if (depth === 0) return true;
        depth--;
      }
    }
    return false;
  }

  private parseTextRegion(
    stopChar: ']' | '}' | undefined,
    env: 'text' | 'square' | 'curly',
  ): boolean {
    let segmentStart = this.pos;
    let stopped = false;
    let squareBraceDepth = 0;
    let squareBracketDepth = 0;
    let squareClosingBracket: boolean | undefined;
    while (this.pos < this.n) {
      const ch = this.text[this.pos];
      if (env === 'square' && ch === '[') {
        squareBracketDepth++;
        this.pos++;
        continue;
      }
      if (stopChar && ch === stopChar) {
        if (env === 'square' && ch === ']' && squareBracketDepth > 0) {
          squareBracketDepth--;
          this.pos++;
          continue;
        }
        this.emitLiteralSegment(segmentStart, this.pos, env === 'text');
        segmentStart = this.pos;
        stopped = true;
        break;
      }
      if (env === 'square' && ch === '{') {
        squareBraceDepth++;
        this.pos++;
        continue;
      }
      if (env === 'square' && ch === '}') {
        if (squareBraceDepth > 0) {
          squareBraceDepth--;
          this.pos++;
          continue;
        }
        // Непарная `}` — обычный текст в квадратном строковом литерале, если
        // у группы есть закрывающая `]` до границы строки/директивы (например,
        // `^m[hello}world]`). Если `]` не находится, это, вероятно, незакрытая
        // группа внутри внешнего фигурного блока: останавливаемся, чтобы
        // внешний блок восстановился.
        squareClosingBracket ??= this.hasSquareClosingBracket(this.pos + 1);
        if (squareClosingBracket) {
          this.pos++;
          continue;
        }
        this.emitLiteralSegment(segmentStart, this.pos, false);
        segmentStart = this.pos;
        stopped = false;
        break;
      }
      if (this.isColumn1(this.pos) && ch === '@' && env !== 'text') {
        this.emitLiteralSegment(segmentStart, this.pos, false);
        segmentStart = this.pos;
        this.error(
          'bad-method-decl-start',
          '@ in column 1 inside a group is not allowed; recovering at directive/header boundary',
          this.pos,
          this.pos + 1,
        );
        return false;
      }
      if (this.isColumn1(this.pos) && ch === '@') {
        this.emitLiteralSegment(segmentStart, this.pos, true);
        segmentStart = this.pos;
        stopped = true;
        break;
      }
      if (this.isColumn1(this.pos) && ch === '#') {
        if (env === 'text' && this.matchTemplateDirectiveAt(this.pos)) {
          this.emitLiteralSegment(segmentStart, this.pos, true);
          segmentStart = this.pos;
          stopped = false;
          break;
        }
        this.emitLiteralSegment(segmentStart, this.pos, env === 'text');
        this.consumeLineComment();
        segmentStart = this.pos;
        continue;
      }
      if (ch === '$') {
        this.emitLiteralSegment(segmentStart, this.pos, env === 'text');
        this.parseDollar(env === 'curly' || env === 'square' ? 'code' : 'text');
        segmentStart = this.pos;
        continue;
      }
      if (ch === '^') {
        this.emitLiteralSegment(segmentStart, this.pos, env === 'text');
        this.parseCaret();
        segmentStart = this.pos;
        continue;
      }
      if (env === 'curly' && ch === '{') {
        this.emitLiteralSegment(segmentStart, this.pos, false);
        this.parseBracedLiteral();
        segmentStart = this.pos;
        continue;
      }
      this.pos++;
    }
    if (segmentStart < this.pos) {
      this.emitLiteralSegment(segmentStart, this.pos, env === 'text');
    }
    return stopped;
  }

  private parseBracedLiteral(): void {
    const start = this.pos;
    const node = this.openNode('CodeBlock', start);
    this.emit('punctuation', this.pos, this.pos + 1);
    this.pos++;
    this.parseTextRegion('}', 'curly');
    if (this.text[this.pos] === '}') {
      this.emit('punctuation', this.pos, this.pos + 1);
      this.pos++;
    } else {
      this.error('unterminated-block', 'unterminated { block', start, this.pos);
    }
    this.closeNode(node, this.pos);
  }

  private consumeLineComment(): void {
    const start = this.pos;
    while (this.pos < this.n && this.text[this.pos] !== '\n') this.pos++;
    if (this.pos < this.n) this.pos++; // Строчный комментарий Parser3 включает перевод строки.
    this.emit('comment', start, this.pos, 'line');
  }

  private consumeExpressionComment(): void {
    const start = this.pos;
    let depth = 1;
    while (this.pos < this.n) {
      const ch = this.text[this.pos];
      if (ch === '\n') break;
      if (ch === '(') {
        depth++;
        this.pos++;
        continue;
      }
      if (ch === ')') {
        depth--;
        if (depth === 0) break;
        this.pos++;
        continue;
      }
      this.pos++;
    }
    this.emit('comment', start, Math.max(this.pos, start + 1), 'expression');
  }

  private parseExpressionRegion(stopChar: string): boolean {
    const before = this.pos;
    while (this.pos < this.n) {
      const ch = this.text[this.pos];
      if (ch === stopChar) return true;
      if (stopChar === ')' && ch === '}') {
        // Несовпадающая закрывающая скобка: даём внешнему блоку восстановиться.
        return false;
      }
      if (this.isColumn1(this.pos) && ch === '@' && stopChar !== undefined) {
        this.error(
          'bad-method-decl-start',
          '@ in column 1 inside an expression; recovering at directive/header boundary',
          this.pos,
          this.pos + 1,
        );
        return false;
      }
      if (this.isColumn1(this.pos) && ch === '#') {
        this.consumeLineComment();
        continue;
      }
      if (ch === '#') {
        this.consumeExpressionComment();
        continue;
      }
      if (isWhitespaceChar(ch)) {
        const start = this.pos;
        while (this.pos < this.n && isWhitespaceChar(this.text[this.pos])) {
          if (stopChar && this.text[this.pos] === stopChar) break;
          if (this.isColumn1(this.pos) && this.text[this.pos] === '@') break;
          this.pos++;
        }
        if (this.pos > start) this.emitWhitespaceOrNewlines(start, this.pos);
        continue;
      }
      if (ch === '$') {
        this.parseDollar('expression');
        continue;
      }
      if (ch === '^') {
        this.parseCaret();
        continue;
      }
      if (ch === '"' || ch === "'") {
        this.parseQuotedString(ch);
        continue;
      }
      if (ch === '(') {
        const group = this.openNode('ExpressionGroup', this.pos);
        this.emit('punctuation', this.pos, this.pos + 1);
        this.pos++;
        this.parseExpressionRegion(')');
        if (this.text[this.pos] === ')') {
          this.emit('punctuation', this.pos, this.pos + 1);
          this.pos++;
        } else {
          this.error('unterminated-expression', 'unterminated ( expression', group.start, this.pos);
        }
        this.closeNode(group, this.pos);
        continue;
      }
      if (isDigitChar(ch) || (ch === '.' && isDigitChar(this.text[this.pos + 1]))) {
        this.parseNumber();
        continue;
      }
      if (ch === '-') {
        if (this.text.startsWith('--', this.pos)) {
          this.emit('operator', this.pos, this.pos + 2);
          this.pos += 2;
          continue;
        }
        const fileTest = FILE_TEST_OPERATORS.find(
          (operator) =>
            this.text.startsWith(operator, this.pos) &&
            isWordBoundary(this.text[this.pos + operator.length]),
        );
        if (fileTest) {
          this.emit('keyword', this.pos, this.pos + fileTest.length);
          this.pos += fileTest.length;
          continue;
        }
        this.emit('operator', this.pos, this.pos + 1);
        this.pos++;
        continue;
      }
      if (isIdentStartChar(ch)) {
        const start = this.pos;
        let end = this.pos;
        while (end < this.n && isIdentChar(this.text[end])) end++;
        const word = this.text.slice(start, end);
        if (WORD_OPERATORS.has(word)) {
          this.emit('keyword', start, end);
          this.pos = end;
          continue;
        }
        // Голая строка в выражениях: считаем текстом.
        this.emit('text', start, end);
        this.pos = end;
        continue;
      }
      const multi = [
        '!||',
        '!|',
        '&&',
        '||',
        '<=',
        '>=',
        '==',
        '!=',
        '<<',
        '>>',
        '++',
      ].find((op) => this.text.startsWith(op, this.pos));
      if (multi) {
        this.emit('operator', this.pos, this.pos + multi.length);
        this.pos += multi.length;
        continue;
      }
      if ('+-*/\\%<>=!&|~'.includes(ch)) {
        this.emit('operator', this.pos, this.pos + 1);
        this.pos++;
        continue;
      }
      if (',;:[]{}'.includes(ch)) {
        this.emit('punctuation', this.pos, this.pos + 1);
        this.pos++;
        continue;
      }
      // Любой другой голый символ в выражении — литеральный текст.
      this.emit('text', this.pos, this.pos + 1);
      this.pos++;
    }
    if (this.pos === before && this.pos < this.n) this.pos++;
    return false;
  }

  private emitWhitespaceOrNewlines(start: number, end: number): void {
    let i = start;
    while (i < end) {
      if (this.text[i] === '\n') {
        this.emit('newline', i, i + 1);
        i++;
      } else if (this.text[i] === '\r') {
        const next = i + 1 < end && this.text[i + 1] === '\n' ? i + 2 : i + 1;
        this.emit('newline', i, next);
        i = next;
      } else {
        let j = i;
        while (j < end && this.text[j] !== '\n' && this.text[j] !== '\r') j++;
        if (j > i) this.emit('whitespace', i, j);
        i = j;
      }
    }
  }

  private parseNumber(): void {
    const start = this.pos;
    if (this.text.startsWith('0x', start) || this.text.startsWith('0X', start)) {
      this.pos += 2;
      while (this.pos < this.n && isHexDigitChar(this.text[this.pos])) this.pos++;
      this.emit('number', start, this.pos);
      return;
    }
    while (this.pos < this.n && isDigitChar(this.text[this.pos])) this.pos++;
    if (this.text[this.pos] === '.' && isDigitChar(this.text[this.pos + 1])) {
      this.pos++;
      while (this.pos < this.n && isDigitChar(this.text[this.pos])) this.pos++;
    }
    if (
      this.text[this.pos] === 'e' ||
      this.text[this.pos] === 'E'
    ) {
      const save = this.pos;
      this.pos++;
      if (this.text[this.pos] === '+' || this.text[this.pos] === '-') this.pos++;
      if (isDigitChar(this.text[this.pos])) {
        while (this.pos < this.n && isDigitChar(this.text[this.pos])) this.pos++;
      } else {
        this.pos = save;
      }
    }
    this.emit('number', start, this.pos);
  }

  private parseQuotedString(quote: string): void {
    const start = this.pos;
    const node = this.openNode('StringLiteral', start);
    this.emit('string', start, start + 1, 'quote');
    this.pos++;
    while (this.pos < this.n) {
      const ch = this.text[this.pos];
      if (ch === '^') {
        this.parseCaret();
        continue;
      }
      if (ch === '$') {
        // В строке внутри выражения имя переменной читается по правилам
        // простого имени: дефис остаётся частью имени.
        this.parseDollar('expression', 'simple');
        continue;
      }
      if (ch === quote) {
        this.emit('string', this.pos, this.pos + 1, 'quote');
        this.pos++;
        this.closeNode(node, this.pos);
        return;
      }
      // Накапливаем символы строки, разделяя токены интерполяции.
      const segStart = this.pos;
      while (this.pos < this.n) {
        const c = this.text[this.pos];
        if (c === quote || c === '$' || c === '^') break;
        this.pos++;
      }
      if (this.pos > segStart) this.emit('string', segStart, this.pos, 'content');
    }
    this.error('unterminated-string', `unterminated ${quote} string`, start, this.pos);
    this.closeNode(node, this.pos);
  }

  private parseStaticFieldHead(
    env: 'text' | 'code' | 'expression',
    mode: NameMode,
    className: string,
    classRange: Range,
    braced: boolean,
  ): StaticFieldHead | undefined {
    if (this.pos >= this.n || this.text[this.pos] !== ':') return undefined;
    const next = this.text[this.pos + 1];
    if (next !== '$' && !this.isVariableNameChar(mode, next)) return undefined;
    const colonPos = this.pos;
    this.pos++;
    this.emit('punctuation', colonPos, colonPos + 1, ':');
    if (this.text[this.pos] === '$') {
      this.parseDollar(env, mode, true);
      return { className, classRange, dynamic: true, braced };
    }
    const fieldStart = this.pos;
    this.scanVariableName(mode);
    const fieldName = this.text.slice(fieldStart, this.pos);
    const fieldRange: Range = { start: fieldStart, end: this.pos };
    this.emit('property', fieldStart, this.pos, 'static-field');
    return { className, classRange, dynamic: false, fieldName, fieldRange, braced };
  }

  private parseDollar(
    env: 'text' | 'code' | 'expression',
    mode: NameMode = nameModeForEnv(env),
    dynamicSegment = false,
  ): void {
    const start = this.pos;
    const node = this.openNode('VariableExpression', start);
    this.emit('punctuation', this.pos, this.pos + 1, '$');
    this.pos++;
    let rawName = '';
    let nameRange: Range | undefined;
    const propertyChain: string[] = [];
    const propertyNameRanges: Range[] = [];
    let staticField: StaticFieldHead | undefined;
    let bracedSyntax = false;

    if (this.pos < this.n && this.text[this.pos] === '{') {
      bracedSyntax = true;
      // `${...}` задаёт явную границу пути имени, аналогичную `$...`.
      this.emit('punctuation', this.pos, this.pos + 1);
      this.pos++;
      if (this.pos < this.n && this.text[this.pos] === '.') {
        rawName = 'self';
        nameRange = { start: this.pos, end: this.pos };
      } else {
        const nameStart = this.pos;
        this.scanVariableName('braced');
        rawName = this.text.slice(nameStart, this.pos);
        if (this.pos > nameStart) {
          nameRange = { start: nameStart, end: this.pos };
          this.emit('variable', nameStart, this.pos);
        }
      }
      if (rawName && nameRange && !dynamicSegment) {
        staticField = this.parseStaticFieldHead(env, 'braced', rawName, nameRange, true);
      }
      this.parseVariablePath(env, 'braced', propertyChain, propertyNameRanges);
      if (this.text[this.pos] === '}') {
        this.emit('punctuation', this.pos, this.pos + 1);
        this.pos++;
      } else {
        this.error('unterminated-variable', 'unterminated ${...} variable name', start, this.pos);
      }
    } else if (this.pos < this.n && (this.text[this.pos] === '[' || this.text[this.pos] === '(')) {
      // Динамическое имя переменной `$[expr]` / `$(expr)`.
      const open = this.text[this.pos];
      this.parseConstructGroup(open as '(' | '[' | '{');
    } else {
      const nameStart = this.pos;
      if (this.text[this.pos] === '.') {
        // `$.field` — сокращение для `$self.field`; литерального базового имени нет.
        rawName = 'self';
        nameRange = { start: this.pos, end: this.pos };
      } else {
        this.scanVariableName(mode);
        rawName = this.text.slice(nameStart, this.pos);
        if (this.pos > nameStart) {
          nameRange = { start: nameStart, end: this.pos };
          this.emit('variable', nameStart, this.pos);
        }
      }
      if (rawName && nameRange && !dynamicSegment) {
        staticField = this.parseStaticFieldHead(env, mode, rawName, nameRange, false);
      }
    }

    let isPut = false;
    let putKind: 'round' | 'square' | 'curly' | undefined;
    if (!bracedSyntax) {
      if (!dynamicSegment) {
        // Читаем цепочку компонентов пути: .field, .[$key], .($expr), .$var, :scope
        this.parseVariablePath(env, mode, propertyChain, propertyNameRanges);

        // Конструкция сразу после переменной означает put/присваивание.
        const ch = this.text[this.pos];
        if (ch === '(' || ch === '[' || ch === '{') {
          isPut = true;
          node.type = 'PutExpression';
          putKind = ch === '(' ? 'round' : ch === '[' ? 'square' : 'curly';
          this.parseConstructGroup(ch);
        }
      }
    }
    const end = this.pos;
    node.end = end;
    if (staticField) {
      if (!isPut) node.type = 'StaticFieldExpression';
      node.rawName = staticField.className;
      node.detail = {
        rawName: staticField.className,
        className: staticField.className,
        classRange: staticField.classRange,
        dynamic: staticField.dynamic,
        fieldName: staticField.fieldName,
        fieldRange: staticField.fieldRange,
        braced: staticField.braced,
        staticField: true,
        propertyChain,
        isPut,
        putKind,
        env,
      };
      const occurrenceRange: Range = { start, end: node.end };
      const occ: StaticFieldOccurrence = {
        className: staticField.className,
        classRange: staticField.classRange,
        dynamic: staticField.dynamic,
        ...(staticField.fieldName !== undefined ? { fieldName: staticField.fieldName } : {}),
        ...(staticField.fieldRange !== undefined ? { fieldRange: staticField.fieldRange } : {}),
        braced: staticField.braced,
        range: occurrenceRange,
        kind: isPut ? 'write' : 'read',
        propertyChain,
        propertyNameRanges,
        node,
      };
      this.symbols.staticFields.push(occ);
    } else if (rawName || propertyChain.length > 0) {
      const variableName = rawName || 'self';
      node.rawName = variableName;
      node.detail = {
        rawName: variableName,
        propertyChain,
        isPut,
        putKind,
        env,
      };
      const occurrenceRange: Range = { start, end: node.end };
      const occNameRange: Range = nameRange ?? { start, end: start + 1 };
      const occ: VariableOccurrence = {
        name: variableName,
        rawName: variableName,
        range: occurrenceRange,
        nameRange: occNameRange,
        kind: isPut ? 'write' : 'read',
        propertyChain,
        propertyNameRanges,
        node,
        ...(dynamicSegment ? { dynamicSegment: true } : {}),
      };
      this.symbols.variables.push(occ);
    }
    this.closeNode(node, end);
  }

  private isVariableNameChar(mode: NameMode, ch: string | undefined): boolean {
    if (mode === 'expression') return isExpressionIdentChar(ch);
    if (mode === 'braced') return isBracedNameChar(ch);
    return isIdentChar(ch);
  }

  private scanVariableName(mode: NameMode): void {
    while (this.pos < this.n && this.isVariableNameChar(mode, this.text[this.pos])) this.pos++;
  }

  private readPropertySegment(
    mode: NameMode,
    propertyChain: string[],
    propertyNameRanges: Range[],
  ): void {
    const start = this.pos;
    this.scanVariableName(mode);
    propertyChain.push(this.text.slice(start, this.pos));
    propertyNameRanges.push({ start, end: this.pos });
    this.emit('property', start, this.pos);
  }

  private parseVariablePath(
    env: 'text' | 'code' | 'expression',
    mode: NameMode,
    propertyChain: string[],
    propertyNameRanges: Range[],
  ): void {
    const braced = mode === 'braced';
    while (this.pos < this.n) {
      const ch = this.text[this.pos];
      if (braced && ch === '}') break;
      if (ch === '.') {
        const dotPos = this.pos;
        this.pos++;
        if (this.pos >= this.n) {
          this.emit('punctuation', dotPos, this.pos, '.');
          break;
        }
        const next = this.text[this.pos];
        if (next === '[' || next === '(') {
          this.emit('punctuation', dotPos, dotPos + 1, '.');
          this.parseConstructGroup(next as '(' | '[' | '{');
          continue;
        }
        if (next === '$') {
          this.emit('punctuation', dotPos, dotPos + 1, '.');
          this.parseDollar(env, mode, true);
          continue;
        }
        if (this.isVariableNameChar(mode, next)) {
          this.emit('punctuation', dotPos, dotPos + 1, '.');
          this.readPropertySegment(mode, propertyChain, propertyNameRanges);
          continue;
        }
        this.emit('punctuation', dotPos, dotPos + 1, '.');
        continue;
      }
      if (
        ch === ':' &&
        (this.isVariableNameChar(mode, this.text[this.pos + 1]) ||
          this.text[this.pos + 1] === '$')
      ) {
        const colonPos = this.pos;
        this.pos++;
        this.emit('punctuation', colonPos, colonPos + 1, ':');
        if (this.text[this.pos] === '$') {
          this.parseDollar(env, mode, true);
        } else {
          this.readPropertySegment(mode, propertyChain, propertyNameRanges);
        }
        continue;
      }
      break;
    }
  }

  private parseConstructGroup(openChar: '(' | '[' | '{'): CstNode {
    const start = this.pos;
    const type =
      openChar === '('
        ? 'RoundConstructor'
        : openChar === '['
          ? 'SquareConstructor'
          : 'CurlyConstructor';
    const node = this.openNode(type, start);
    this.emit('punctuation', this.pos, this.pos + 1);
    this.pos++;
    if (openChar === '(') {
      this.parseExpressionRegion(')');
    } else if (openChar === '[') {
      this.parseTextRegion(']', 'square');
    } else {
      this.parseTextRegion('}', 'curly');
    }
    const close = openChar === '(' ? ')' : openChar === '[' ? ']' : '}';
    if (this.text[this.pos] === close) {
      this.emit('punctuation', this.pos, this.pos + 1);
      this.pos++;
    } else {
      this.error('unterminated-group', `unterminated ${openChar} group`, start, this.pos);
    }
    this.closeNode(node, this.pos);
    return node;
  }

  private parseCaret(): void {
    const start = this.pos;
    // Сначала экранирования: ^^, ^$, ^;, ^{, ^}, ^#HH, ...
    const next = this.text[this.pos + 1];
    if (next !== undefined && ESCAPABLE.has(next)) {
      let end = this.pos + 2;
      if (next === '#') {
        // ^#HH — hex-экранирование (две hex-цифры) или литеральный ^#.
        if (
          isHexDigitChar(this.text[this.pos + 2]) &&
          isHexDigitChar(this.text[this.pos + 3])
        ) {
          end = this.pos + 4;
        }
      }
      this.emit('escape', start, end, 'escape');
      this.pos = end;
      return;
    }
    if (next === undefined) {
      this.emit('escape', start, start + 1, 'escape');
      this.pos++;
      return;
    }

    const node = this.openNode('CallExpression', start);
    this.emit('punctuation', start, start + 1, '^');
    this.pos++;

    interface Part {
      kind: 'segment' | 'sep';
      text: string;
      start: number;
      end: number;
    }
    const parts: Part[] = [];
    const readSegment = (): Part | undefined => {
      const segStart = this.pos;
      if (this.text[this.pos] === '$') {
        const s = this.pos;
        this.pos++;
        while (this.pos < this.n && isIdentChar(this.text[this.pos])) this.pos++;
        return { kind: 'segment', text: this.text.slice(s, this.pos), start: s, end: this.pos };
      }
      while (this.pos < this.n) {
        const c = this.text[this.pos];
        if ('[{(.:^$]}) \t\r\n;,>"\''.includes(c)) break;
        this.pos++;
      }
      if (this.pos === segStart) return undefined;
      return {
        kind: 'segment',
        text: this.text.slice(segStart, this.pos),
        start: segStart,
        end: this.pos,
      };
    };

    let guard = 0;
    while (this.pos < this.n && guard++ < 100) {
      if (this.text[this.pos] === ':') {
        const s = this.pos;
        if (this.text[this.pos + 1] === ':') this.pos += 2;
        else this.pos += 1;
        parts.push({
          kind: 'sep',
          text: this.text.slice(s, this.pos),
          start: s,
          end: this.pos,
        });
        const seg = readSegment();
        if (seg) parts.push(seg);
        else break;
        continue;
      }
      if (this.text[this.pos] === '.' && parts.length > 0) {
        const s = this.pos;
        this.pos++;
        parts.push({ kind: 'sep', text: '.', start: s, end: s + 1 });
        if (this.text[this.pos] === '[' || this.text[this.pos] === '(') {
          // Динамический компонент пути; потребляем как сырой динамический сегмент.
          const open = this.text[this.pos];
          const segStart = this.pos;
          let depth = 0;
          while (this.pos < this.n) {
            const c = this.text[this.pos];
            if (c === open) depth++;
            else if ((open === '[' && c === ']') || (open === '(' && c === ')')) {
              depth--;
              if (depth === 0) {
                this.pos++;
                break;
              }
            } else if (c === '\n') {
              break;
            }
            this.pos++;
          }
          parts.push({
            kind: 'segment',
            text: this.text.slice(segStart, this.pos),
            start: segStart,
            end: this.pos,
          });
          continue;
        }
        const seg = readSegment();
        if (seg) parts.push(seg);
        else break;
        continue;
      }
      const seg = readSegment();
      if (!seg) break;
      parts.push(seg);
    }

    if (parts.length === 0) {
      // Одиночный caret, который не является экранированием или именованным вызовом.
      this.error('invalid-call', 'expected a method name after ^', start, this.pos);
      this.closeNode(node, this.pos);
      return;
    }

    // Определяем структуру головы вызова.
    const colonIndex = parts.findIndex((p) => p.kind === 'sep' && (p.text === ':' || p.text === '::'));
    let callSyntax: CallSite['callSyntax'];
    let receiverKind: CallSite['receiverKind'];
    let separator: CallSite['separator'];
    let className: string | undefined;
    let classRange: Range | undefined;
    let receiverName: string | undefined;
    let receiverRange: Range | undefined;
    let receiverSegments: string[] | undefined;
    let staticField: StaticFieldOccurrence | undefined;
    let methodPart: Part;
    let receiverParts: Part[] = [];

    if (colonIndex >= 0) {
      const sep = parts[colonIndex];
      separator = sep.text === '::' ? '::' : ':';
      callSyntax = separator === '::' ? 'constructor' : 'static';
      receiverKind = 'class';
      receiverParts = parts.slice(0, colonIndex).filter((p) => p.kind === 'segment');
      const clsStart = receiverParts[0]?.start ?? start + 1;
      const clsEnd = receiverParts[receiverParts.length - 1]?.end ?? clsStart;
      const resolvedClassName = receiverParts.map((p) => p.text).join('.');
      className = resolvedClassName;
      classRange = { start: clsStart, end: clsEnd };
      receiverName = className;
      receiverRange = classRange;
      receiverSegments = receiverParts.map((p) => p.text);
      const afterColon = parts.slice(colonIndex + 1);
      const lastDotIndex = afterColon
        .map((p) => p.kind === 'sep' && p.text === '.')
        .lastIndexOf(true);
      const fieldAndPathParts =
        lastDotIndex > 0
          ? afterColon.slice(0, lastDotIndex).filter((p) => p.kind === 'segment')
          : [];
      const methodAfterDot =
        lastDotIndex > 0
          ? afterColon.slice(lastDotIndex + 1).find((p) => p.kind === 'segment')
          : undefined;
      if (sep.text === ':' && fieldAndPathParts.length > 0 && methodAfterDot) {
        separator = '.';
        callSyntax = 'method';
        receiverKind = 'object';
        const [fieldPart, ...pathParts] = fieldAndPathParts;
        const fieldName = fieldPart!.text;
        const fieldRange = { start: fieldPart!.start, end: fieldPart!.end };
        const propertyChain = pathParts.map((part) => part.text);
        const propertyNameRanges = pathParts.map((part) => ({
          start: part.start,
          end: part.end,
        }));
        const lastReceiverPart = fieldAndPathParts[fieldAndPathParts.length - 1]!;
        receiverRange = { start: clsStart, end: lastReceiverPart.end };
        receiverSegments = [fieldName, ...propertyChain];
        receiverName = `${resolvedClassName}:${receiverSegments.join('.')}`;
        staticField = {
          className: resolvedClassName,
          classRange: { start: clsStart, end: clsEnd },
          dynamic: false,
          fieldName,
          fieldRange,
          braced: false,
          range: receiverRange,
          kind: 'read',
          propertyChain,
          propertyNameRanges,
          node,
        };
        methodPart = methodAfterDot;
      } else {
        methodPart = afterColon.find((p) => p.kind === 'segment') ?? {
          kind: 'segment',
          text: '',
          start: sep.end,
          end: sep.end,
        };
      }
    } else if (parts.some((p) => p.kind === 'sep' && p.text === '.')) {
      const lastSep = parts.map((p) => p.kind === 'sep' && p.text === '.').lastIndexOf(true);
      const before = parts.slice(0, lastSep).filter((p) => p.kind === 'segment');
      const after = parts.slice(lastSep + 1).find((p) => p.kind === 'segment');
      methodPart = after ?? {
        kind: 'segment',
        text: '',
        start: parts[lastSep].end,
        end: parts[lastSep].end,
      };
      separator = '.';
      callSyntax = 'method';
      receiverParts = before;
      receiverSegments = before.map((p) => p.text);
      receiverName = receiverSegments.join('.');
      if (before.length > 0) {
        receiverRange = {
          start: before[0].start,
          end: before[before.length - 1].end,
        };
      }
      receiverKind = receiverSegments.length === 1 ? 'variable' : 'object';
    } else {
      methodPart = parts[0];
      callSyntax = 'main';
      receiverKind = 'main';
      className = 'MAIN';
      receiverName = 'MAIN';
    }

    // Выдаём токены головы в исходном порядке без перекрытий.
    // Если у класса после двоеточия нет сегмента получателя (ошибка), выдаём непрозрачную голову.
    let emittedUntil = start + 1;
    for (const part of parts) {
      if (part.start < emittedUntil) continue;
      // Заполняем разрыв (например, динамические символы) пунктуацией получателя/метода.
      if (part.start > emittedUntil) {
        this.emit('call-receiver', emittedUntil, part.start, 'call-head-gap');
      }
      if (part.kind === 'sep') {
        this.emit('call-separator', part.start, part.end);
      } else {
        const isMethod = part.start === methodPart.start && part.end === methodPart.end;
        const isReceiver =
          !!receiverRange && part.start >= receiverRange.start && part.end <= receiverRange.end;
        if (isMethod) {
          this.emit(
            'call-method',
            part.start,
            part.end,
            callSyntax === 'constructor'
              ? 'constructor'
              : callSyntax === 'static'
                ? 'static'
                : callSyntax === 'method'
                  ? 'method'
                  : 'main',
          );
        } else if (isReceiver) {
          this.emit('call-receiver', part.start, part.end, receiverKind);
        } else {
          this.emit('call-receiver', part.start, part.end, 'call-head');
        }
      }
      emittedUntil = part.end;
    }
    if (emittedUntil < this.pos) {
      // Всё между головой и аргументами.
      this.emit('call-receiver', emittedUntil, this.pos, 'call-head-gap');
    }

    const methodName = methodPart.text;
    const methodRange: Range = { start: methodPart.start, end: methodPart.end };

    // Аргументы.
    const args: CallArgument[] = [];
    while (this.pos < this.n) {
      const c = this.text[this.pos];
      if (c === '(' || c === '[' || c === '{') {
        args.push(this.parseArgumentGroup(c));
        continue;
      }
      break;
    }
    if (args.length === 0) {
      this.error('missing-call-arguments', 'missing call argument group', start, this.pos);
    }
    const end = this.pos;
    node.end = end;
    node.rawName = methodName;
    node.detail = {
      methodName,
      className,
      receiverName,
      receiverSegments,
      receiverKind,
      callSyntax,
      argumentCount: args.length,
    };

    const call: CallSite = {
      methodName,
      methodRange,
      className,
      classRange,
      receiverName,
      receiverRange,
      receiverSegments,
      receiverKind,
      separator,
      callSyntax,
      range: { start, end },
      arguments: args,
      parameters: this.collectCallParameters(args),
      isRem: receiverKind === 'main' && methodName === 'rem',
      node,
      enclosingMethod: this.currentMethod,
      staticField,
    };
    this.symbols.calls.push(call);
    if (staticField) this.symbols.staticFields.push(staticField);

    if (className && classRange) {
      const ref: ClassReference = {
        name: className,
        rawName: className,
        range: classRange,
        nameRange: classRange,
        kind: 'call',
        node,
        callSite: call,
      };
      this.symbols.classReferences.push(ref);
    }

    if (receiverKind === 'main' && methodName === 'use') {
      this.recordUseCall(call);
    }
    if (methodName === 'include') {
      this.recordIncludeCall(call);
    }
    // Запись вызова `^rem{...}`: тело — аргумент с индексом 0. Оно всегда
    // разбирается рекурсивно выше, поэтому ошибки внутри rem сохраняются.
    this.closeNode(node, end);
  }

  private isEmptyRoundPart(range: Range): boolean {
    if (this.text.slice(range.start, range.end).trim().length === 0) return true;
    const tokens = this.tokensOverlapping(range);
    return (
      tokens.length > 0 &&
      tokens.every(
        (token) =>
          token.kind === 'comment' || token.kind === 'whitespace' || token.kind === 'newline',
      )
    );
  }

  private parseArgumentGroup(openChar: string): CallArgument {
    const start = this.pos;
    const syntax: CallArgument['syntax'] =
      openChar === '(' ? 'round' : openChar === '[' ? 'square' : 'curly';
    const node = this.openNode('ArgumentGroup', start);
    node.detail = { syntax };
    this.emit('punctuation', this.pos, this.pos + 1);
    this.pos++;
    const contentStart = this.pos;
    if (syntax === 'round') this.parseExpressionRegion(')');
    else if (syntax === 'square') this.parseTextRegion(']', 'square');
    else this.parseTextRegion('}', 'curly');
    const contentEnd = this.pos;
    if (syntax === 'round') {
      const parts = nodeContentParts(
        contentStart,
        contentEnd,
        collectNodeSeparators(node, 'round'),
      );
      for (const part of parts) {
        if (this.isEmptyRoundPart(part)) {
          this.error('empty-call-argument', 'empty call argument', part.start, part.end);
        }
      }
    }
    const closeChar = syntax === 'round' ? ')' : syntax === 'square' ? ']' : '}';
    if (this.text[this.pos] === closeChar) {
      this.emit('punctuation', this.pos, this.pos + 1);
      this.pos++;
    } else {
      this.error('unterminated-group', `unterminated ${openChar} argument`, start, this.pos);
    }
    this.closeNode(node, this.pos);
    const range: Range = { start, end: this.pos };
    const contentRange: Range = { start: contentStart, end: contentEnd };
    const arg: CallArgument = {
      syntax,
      range,
      contentRange,
      node,
    };
    // Извлечение строкового литерала для квадратных/фигурных аргументов.
    if (syntax === 'square' || syntax === 'curly') {
      const literal = this.extractLiteralContent(contentRange);
      arg.isLiteral = literal !== undefined;
      if (literal !== undefined) arg.literalText = literal;
    }
    if (syntax === 'square') {
      arg.optionEntries = this.collectOptionEntries(node);
    }
    return arg;
  }

  private collectCallParameters(args: CallArgument[]): CallParameter[] {
    if (
      args.length === 1 &&
      args[0]!.syntax === 'square' &&
      args[0]!.contentRange.start === args[0]!.contentRange.end
    ) {
      return [];
    }
    const parameters: CallParameter[] = [];
    for (let argumentIndex = 0; argumentIndex < args.length; argumentIndex++) {
      const argument = args[argumentIndex]!;
      const parts = nodeContentParts(
        argument.contentRange.start,
        argument.contentRange.end,
        collectNodeSeparators(argument.node, argument.syntax),
      );
      for (const contentRange of parts) {
        const raw = this.text.slice(contentRange.start, contentRange.end);
        const trimmed = raw.trim();
        const leading = raw.length - raw.trimStart().length;
        const range: Range = {
          start: contentRange.start + leading,
          end: contentRange.start + leading + trimmed.length,
        };
        const literal = this.extractParameterLiteral(range, argument.syntax);
        const optionEntries = argument.optionEntries?.filter(
          (entry) =>
            entry.keyRange.start >= contentRange.start &&
            entry.keyRange.end <= contentRange.end,
        );
        parameters.push({
          index: parameters.length,
          argumentIndex,
          argument,
          syntax: argument.syntax,
          range,
          contentRange,
          ...(literal !== undefined ? { literalText: literal } : {}),
          ...(optionEntries && optionEntries.length > 0 ? { optionEntries } : {}),
        });
      }
    }
    return parameters;
  }

  private tokensOverlapping(range: Range): Token[] {
    let lo = 0;
    let hi = this.tokens.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.tokens[mid]!.end <= range.start) lo = mid + 1;
      else hi = mid;
    }
    const result: Token[] = [];
    for (let i = lo; i < this.tokens.length; i++) {
      const token = this.tokens[i]!;
      if (token.start >= range.end) break;
      result.push(token);
    }
    return result;
  }

  private extractParameterLiteral(
    range: Range,
    syntax: CallArgument['syntax'],
  ): string | undefined {
    const raw = this.text.slice(range.start, range.end);
    const inside = this.tokensOverlapping(range);
    if (syntax === 'round') {
      if (raw.length < 2) return undefined;
      const quote = raw[0];
      if ((quote !== '"' && quote !== "'") || raw[raw.length - 1] !== quote) {
        return undefined;
      }
      if (inside.length === 0 || inside.some((token) => token.kind !== 'string')) {
        return undefined;
      }
      return raw.slice(1, -1);
    }
    for (const token of inside) {
      if (NON_LITERAL_TOKEN_KINDS.has(token.kind)) return undefined;
    }
    return raw;
  }

  private extractLiteralContent(range: Range): string | undefined {
    const inside = this.tokens.filter((t) => t.start >= range.start && t.end <= range.end);
    if (inside.length === 0) return '';
    for (const token of inside) {
      if (NON_LITERAL_TOKEN_KINDS.has(token.kind)) return undefined;
    }
    return this.text.slice(range.start, range.end);
  }

  private collectOptionEntries(node: CstNode): OptionEntry[] {
    const entries: OptionEntry[] = [];
    const visit = (n: CstNode): void => {
      if (n.type === 'PutExpression' && n.detail) {
        const chain = (n.detail.propertyChain as string[] | undefined) ?? [];
        if (chain.length > 0) {
          const construct = n.children
            .map((c) => c.node)
            .find(
              (c): c is CstNode =>
                !!c &&
                (c.type === 'RoundConstructor' ||
                  c.type === 'SquareConstructor' ||
                  c.type === 'CurlyConstructor'),
            );
          if (construct) {
            const key = chain[0];
            const keyToken = this.tokens.find(
              (t) =>
                t.kind === 'property' &&
                t.text === key &&
                t.start >= n.start &&
                t.end <= n.end,
            );
            const keyRange: Range = keyToken
              ? { start: keyToken.start, end: keyToken.end }
              : { start: n.start, end: n.start };
            const valueSyntax: OptionEntry['valueSyntax'] =
              construct.type === 'RoundConstructor'
                ? 'round'
                : construct.type === 'SquareConstructor'
                  ? 'square'
                  : 'curly';
            const contentRange: Range = { start: construct.start + 1, end: Math.max(construct.start + 1, construct.end - 1) };
            const literal = valueSyntax === 'round' ? undefined : this.extractLiteralContent(contentRange);
            const nestedEntries = valueSyntax === 'square' ? this.collectOptionEntries(construct) : [];
            entries.push({
              key,
              keyRange,
              valueSyntax,
              valueRange: { start: construct.start, end: construct.end },
              valueContentRange: contentRange,
              valueNode: construct,
              ...(literal !== undefined ? { stringValue: literal } : {}),
              isLiteral: literal !== undefined,
              ...(nestedEntries.length > 0 ? { entries: nestedEntries } : {}),
            });
            return;
          }
        }
      }
      for (const child of n.children) {
        if (child.node && child.node !== n) visit(child.node);
      }
    };
    visit(node);
    return entries;
  }

  private literalCallPath(parameter: CallParameter): { path: string; range: Range } | undefined {
    if (parameter.syntax === 'round') {
      const literal = literalCallParameterValue(parameter);
      return literal ? { path: literal.text, range: literal.range } : undefined;
    }
    const segRange = parameter.contentRange;
    const inside = this.tokens.filter((t) => t.start >= segRange.start && t.end <= segRange.end);
    const hasDynamic = inside.some(
      (t) =>
        t.kind === 'variable' ||
        t.kind === 'property' ||
        t.kind === 'call-method' ||
        t.kind === 'call-receiver' ||
        t.kind === 'call-separator' ||
        t.kind === 'escape' ||
        t.kind === 'comment',
    );
    if (hasDynamic) return undefined;
    return { path: this.text.slice(segRange.start, segRange.end), range: segRange };
  }

  private recordUseCall(call: CallSite): void {
    const first = call.parameters[0];
    let literal = false;
    let path: string | undefined;
    let pathRange: Range | undefined;
    let originLiteral = true;
    let originPath: string | undefined;
    let originRange: Range | undefined;
    if (first) {
      const literalPath = this.literalCallPath(first);
      if (literalPath) {
        literal = true;
        path = literalPath.path;
        pathRange = literalPath.range;
      }
      // Ищем запись опции $.origin[...] среди записей опций и других аргументов.
      for (const arg of call.arguments) {
        for (const entry of arg.optionEntries ?? []) {
          if (entry.key === 'origin') {
            if (entry.isLiteral && entry.stringValue !== undefined) {
              originLiteral = true;
              originPath = entry.stringValue;
              originRange = entry.valueContentRange;
            } else {
              originLiteral = false;
              originPath = undefined;
            }
          }
        }
      }
    }
    const conditional = this.isInsideConditional(call.range.start);
    const use: UseCall = {
      literal,
      ...(path !== undefined ? { path } : {}),
      ...(pathRange ? { pathRange } : {}),
      originLiteral,
      ...(originPath !== undefined ? { originPath } : {}),
      ...(originRange ? { originRange } : {}),
      conditional,
      callSite: call,
    };
    this.symbols.useCalls.push(use);
  }

  private recordIncludeCall(call: CallSite): void {
    const first = call.parameters[0];
    let literal = false;
    let path: string | undefined;
    let pathRange: Range | undefined;
    if (first) {
      const literalPath = this.literalCallPath(first);
      if (literalPath) {
        literal = true;
        path = literalPath.path;
        pathRange = literalPath.range;
      }
    }
    const include: IncludeCall = {
      literal,
      ...(path !== undefined ? { path } : {}),
      ...(pathRange ? { pathRange } : {}),
      callSite: call,
    };
    this.symbols.includeCalls.push(include);
  }

  private isInsideConditional(offset: number): boolean {
    for (let i = this.symbols.calls.length - 1; i >= 0; i--) {
      const c = this.symbols.calls[i];
      if (c.range.start > offset || c.range.end < offset) continue;
      if (
        c.receiverKind === 'main' &&
        ['if', 'for', 'foreach', 'while', 'switch', 'case', 'try'].includes(c.methodName)
      ) {
        return true;
      }
    }
    return false;
  }

  private recordClassBarrier(): void {
    this.currentClassDecl?.events.push({ kind: 'barrier' });
  }

  private recordClassOption(option: string, range: Range): void {
    if (!this.currentClassDecl) return;
    this.currentClassDecl.options.push(option);
    this.currentClassDecl.optionRanges.push(range);
    this.currentClassDecl.events.push({ kind: 'option', name: option, range });
  }

  private parseAtDirectiveOrMethod(): void {
    const start = this.pos;
    // Читаем слово после '@', пока не потребляя.
    let wordEnd = start + 1;
    while (wordEnd < this.n && isExpressionIdentChar(this.text[wordEnd])) wordEnd++;
    const word = this.text.slice(start + 1, wordEnd);
    const after = this.text[wordEnd];
    const isDirective =
      DIRECTIVES.has(word) &&
      (after === undefined || after === '\n' || after === '\r' || after === ' ' || after === '\t');
    if (isDirective) {
      this.parseDirective(word);
    } else {
      this.parseMethodDeclaration();
    }
  }

  private parseDirective(keyword: string): void {
    const start = this.pos;
    const node = this.openNode('Directive', start, keyword);
    node.detail = { keyword };
    this.emit('directive', start, start + 1 + keyword.length, keyword);
    this.pos = start + 1 + keyword.length;

    const values: Array<{ text: string; range: Range }> = [];
    // Потребляем остаток строки ключевого слова и все последующие строки до
    // следующей строки с '@' в колонке 0 (или EOF). Это повторяет грамматику
    // control_method: значения по одному на строку, комментарии/пустые строки
    // входят в блок директивы.
    const consumeLineRemainder = (): void => {
      const lineStart = this.pos;
      while (this.pos < this.n && this.text[this.pos] !== '\n') this.pos++;
      let lineEnd = this.pos;
      if (lineEnd > lineStart && this.text[lineEnd - 1] === '\r') lineEnd--;
      let trimmedEnd = lineEnd;
      while (
        trimmedEnd > lineStart &&
        (this.text[trimmedEnd - 1] === ' ' || this.text[trimmedEnd - 1] === '\t')
      ) {
        trimmedEnd--;
      }
      let valueStart = lineStart;
      while (
        valueStart < trimmedEnd &&
        (this.text[valueStart] === ' ' || this.text[valueStart] === '\t')
      ) {
        valueStart++;
      }
      if (valueStart > lineStart) {
        this.emit('whitespace', lineStart, valueStart);
      }
      if (trimmedEnd > valueStart) {
        // Допускаем inline-значения (`@USE path`) как одну строку значения,
        // а также каноническую форму со значениями на следующих строках.
        this.emit('directive-value', valueStart, trimmedEnd, keyword);
        values.push({
          text: this.text.slice(valueStart, trimmedEnd),
          range: { start: valueStart, end: trimmedEnd },
        });
      }
      if (lineEnd > trimmedEnd) this.emit('whitespace', trimmedEnd, lineEnd);
      if (this.pos < this.n && this.text[this.pos] === '\n') {
        this.emit('newline', this.pos, this.pos + 1);
        this.pos++;
      }
    };
    consumeLineRemainder();

    while (this.pos < this.n) {
      if (this.isColumn1(this.pos) && this.text[this.pos] === '@') break;
      const lineStart = this.pos;
      if (this.isColumn1(this.pos) && this.text[this.pos] === '#') {
        this.consumeLineComment();
        continue;
      }
      while (this.pos < this.n && this.text[this.pos] !== '\n') this.pos++;
      let lineEnd = this.pos;
      if (lineEnd > lineStart && this.text[lineEnd - 1] === '\r') lineEnd--;
      // Обрезаем хвостовые пробелы/табы (Parser3 обрезает только конец).
      let trimmedEnd = lineEnd;
      while (trimmedEnd > lineStart && (this.text[trimmedEnd - 1] === ' ' || this.text[trimmedEnd - 1] === '\t')) {
        trimmedEnd--;
      }
      // Выдаём lossless-токены: ведущие пробелы, токен значения, хвостовые пробелы.
      // Parser3 обрезает в значениях директив только хвостовые пробелы; ведущие
      // пробелы сохраняются в тексте значения (выдаём их как whitespace-токен,
      // сохраняя диапазон значения точным для навигации).
      if (trimmedEnd > lineStart) {
        const raw = this.text.slice(lineStart, trimmedEnd);
        if (raw.trim().length > 0) {
          let firstNonWs = lineStart;
          while (
            firstNonWs < trimmedEnd &&
            (this.text[firstNonWs] === ' ' || this.text[firstNonWs] === '\t')
          ) {
            firstNonWs++;
          }
          if (firstNonWs > lineStart) {
            this.emit('whitespace', lineStart, firstNonWs);
          }
          this.emit('directive-value', firstNonWs, trimmedEnd, keyword);
          values.push({
            text: raw,
            range: { start: firstNonWs, end: trimmedEnd },
          });
        } else {
          this.emit('whitespace', lineStart, trimmedEnd);
        }
      }
      if (lineEnd > trimmedEnd) this.emit('whitespace', trimmedEnd, lineEnd);
      if (this.pos < this.n && this.text[this.pos] === '\n') {
        this.emit('newline', this.pos, this.pos + 1);
        this.pos++;
      }
    }
    const end = this.pos;
    node.end = end;
    this.closeNode(node, end);

    if (keyword === 'CLASS') {
      if (values.length === 1) {
        const name = values[0].text.trim();
        const decl: ClassDeclaration = {
          name,
          range: { start, end },
          nameRange: values[0].range,
          options: [],
          optionRanges: [],
          events: [],
          allVarsLocal: false,
          isPartial: false,
          node,
        };
        this.symbols.classes.push(decl);
        this.currentClassDecl = decl;
        this.currentClass = name;
      } else {
        this.error(
          'invalid-class-directive',
          '@CLASS must contain exactly one line with a class name',
          start,
          end,
        );
        if (values.length > 0) {
          const name = values[0].text.trim();
          const decl: ClassDeclaration = {
            name,
            range: { start, end },
            nameRange: values[0].range,
            options: [],
            optionRanges: [],
            events: [],
            allVarsLocal: false,
            isPartial: false,
            node,
          };
          this.symbols.classes.push(decl);
          this.currentClassDecl = decl;
          this.currentClass = name;
        }
      }
    } else if (keyword === 'BASE') {
      this.recordClassBarrier();
      if (values.length === 1) {
        const name = values[0].text.trim();
        if (this.currentClassDecl) {
          this.currentClassDecl.baseName = name;
          this.currentClassDecl.baseRange = values[0].range;
        }
        const ref: ClassReference = {
          name,
          rawName: name,
          range: values[0].range,
          nameRange: values[0].range,
          kind: 'base',
          node,
        };
        this.symbols.classReferences.push(ref);
      } else {
        this.error('invalid-base-directive', '@BASE must contain a sole class name', start, end);
      }
    } else if (keyword === 'OPTIONS') {
      if (this.currentClassDecl) {
        for (const v of values) {
          const option = v.text.trim();
          this.recordClassOption(option, v.range);
          if (option === 'partial') this.currentClassDecl.isPartial = true;
          if (option === 'locals') {
            this.currentClassDecl.allVarsLocal = true;
            for (const method of this.symbols.methods) {
              if (method.className === this.currentClass && !method.implicitMain) {
                method.allVarsLocal = true;
              }
            }
          }
        }
        for (const opt of this.currentClassDecl.options) {
          if (!CLASS_OPTIONS.has(opt)) {
            this.error(
              'invalid-option',
              `'${opt}' invalid option. valid options are 'partial', 'locals', 'static' and 'dynamic'`,
              start,
              end,
            );
          }
        }
      } else {
        this.error('invalid-option', '@OPTIONS without @CLASS', start, end);
      }
    } else if (keyword === 'USE') {
      this.recordClassBarrier();
      for (const v of values) {
        const raw = v.text;
        // В Parser3 пути обрезаются только справа; ведущие пробелы сохраняем.
        const path = raw.replace(TRAILING_SPACE_TAB_RE, '');
        const directive: IncludeDirective = {
          path,
          rawPath: raw,
          pathRange: v.range,
          range: { start, end },
          node,
        };
        this.symbols.useDirectives.push(directive);
      }
    }
  }

  private matchTemplateDirectiveAt(offset: number): TemplateDirectiveMatch | undefined {
    if (!this.isTemplate || !this.isColumn1(offset) || this.text[offset] !== '#') {
      return undefined;
    }
    if (this.text[offset + 1] !== '@') return undefined;
    let i = offset + 2;
    const wordStart = i;
    while (i < this.n && isAsciiLetterCode(this.text.charCodeAt(i))) i++;
    const word = this.text.slice(wordStart, i).toLowerCase();
    if (word !== 'base' && word !== 'import') return undefined;
    const after = this.text[i];
    if (after !== undefined && !isWhitespaceChar(after)) return undefined;
    let lineEnd = i;
    while (lineEnd < this.n && this.text[lineEnd] !== '\n' && this.text[lineEnd] !== '\r') {
      lineEnd++;
    }
    return {
      kind: word,
      start: offset,
      keywordEnd: i,
      lineEnd,
    };
  }

  private parseTemplateDirective(info: TemplateDirectiveMatch): void {
    const start = info.start;
    const node = this.openNode('TemplateDirective', start, info.kind);
    node.detail = { kind: info.kind };
    this.emit('directive', start, info.keywordEnd, info.kind);
    this.pos = info.keywordEnd;

    let lineEnd = info.lineEnd;
    let crPos: number | undefined;
    if (lineEnd < this.n && this.text[lineEnd] === '\r') {
      crPos = lineEnd;
      lineEnd++;
      if (lineEnd < this.n && this.text[lineEnd] === '\n') lineEnd++;
    } else if (lineEnd < this.n && this.text[lineEnd] === '\n') {
      lineEnd++;
    }
    const contentEnd = crPos ?? (this.text[lineEnd - 1] === '\n' ? lineEnd - 1 : lineEnd);

    const wsStart = this.pos;
    while (
      this.pos < contentEnd &&
      (this.text[this.pos] === ' ' || this.text[this.pos] === '\t')
    ) {
      this.pos++;
    }
    if (this.pos > wsStart) this.emit('whitespace', wsStart, this.pos);

    let trimmedEnd = contentEnd;
    while (
      trimmedEnd > this.pos &&
      (this.text[trimmedEnd - 1] === ' ' || this.text[trimmedEnd - 1] === '\t')
    ) {
      trimmedEnd--;
    }
    const pathStart = this.pos;
    let path = '';
    let pathRange: Range | undefined;
    if (trimmedEnd > pathStart) {
      path = this.text.slice(pathStart, trimmedEnd);
      pathRange = { start: pathStart, end: trimmedEnd };
      this.emit('directive-value', pathStart, trimmedEnd, info.kind);
    }
    if (trimmedEnd < contentEnd) {
      this.emit('whitespace', trimmedEnd, contentEnd);
    }
    if (lineEnd > contentEnd) this.emit('newline', contentEnd, lineEnd);
    this.pos = lineEnd;
    const end = contentEnd;
    node.end = end;
    this.closeNode(node, end);

    const directive: TemplateDirective = {
      kind: info.kind,
      path,
      pathRange: pathRange ?? { start: pathStart, end: pathStart },
      range: { start, end },
      node,
    };
    this.symbols.templateDirectives.push(directive);
  }

  private parseMethodDeclaration(): void {
    const start = this.pos;
    const node = this.openNode('MethodDeclaration', start);
    this.emit('punctuation', this.pos, this.pos + 1, '@');
    this.pos++;
    const nameStart = this.pos;
    while (
      this.pos < this.n &&
      this.text[this.pos] !== '[' &&
      this.text[this.pos] !== '\n' &&
      this.text[this.pos] !== '\r'
    ) {
      this.pos++;
    }
    let nameEnd = this.pos;
    while (nameEnd > nameStart && (this.text[nameEnd - 1] === ' ' || this.text[nameEnd - 1] === '\t')) {
      nameEnd--;
    }
    const rawName = this.text.slice(nameStart, this.pos);
    let nameRangeStart = nameStart;
    let isStatic = false;
    if (rawName.startsWith('static:')) {
      isStatic = true;
      // Разделяем токены: method-decl-prefix для 'static:' и method-decl-name.
      const prefixEnd = nameStart + 'static:'.length;
      this.emit('method-decl-prefix', nameStart, prefixEnd, 'static');
      nameRangeStart = prefixEnd;
    }
    if (
      !isStatic &&
      this.currentClassDecl?.options.includes('static') &&
      !this.currentClassDecl.options.includes('dynamic')
    ) {
      isStatic = true;
    }
    const trimmedName = this.text.slice(nameRangeStart, nameEnd);
    if (nameEnd > nameRangeStart) {
      this.emit('method-decl-name', nameRangeStart, nameEnd, isStatic ? 'static' : 'dynamic');
    }
    if (nameEnd < this.pos) {
      this.emit('whitespace', nameEnd, this.pos);
    }
    if (this.text[this.pos] !== '[') {
      this.error(
        'missing-params',
        `method @${trimmedName} must have a [params] list`,
        start,
        this.pos,
      );
    }
    const parameters: MethodParameterDeclaration[] = [];
    const locals: MethodParameterDeclaration[] = [];
    let allVarsLocal = this.isTemplate || (this.currentClassDecl?.allVarsLocal ?? false);
    let explicitResult = false;
    let explicitResultRange: Range | undefined;
    let parametersRange: Range | undefined;
    let localsRange: Range | undefined;
    const parseBracketList = (
      tokenKind: 'parameter' | 'local',
      out: MethodParameterDeclaration[],
    ): Range => {
      const listStart = this.pos;
      const listNode = this.openNode(
        tokenKind === 'parameter' ? 'ParameterList' : 'LocalList',
        listStart,
      );
      this.emit('punctuation', this.pos, this.pos + 1);
      this.pos++;
      const contentStart = this.pos;
      let atSegmentStart = true;
      while (this.pos < this.n) {
        const ch = this.text[this.pos];
        if (ch === ']' || ch === '\n' || ch === '\r') break;
        if (ch === ';') {
          this.emit('punctuation', this.pos, this.pos + 1);
          this.pos++;
          atSegmentStart = true;
          continue;
        }
        if (isWhitespaceChar(ch)) {
          const wsStart = this.pos;
          while (
            this.pos < this.n &&
            isWhitespaceChar(this.text[this.pos]) &&
            this.text[this.pos] !== '\n'
          ) {
            this.pos++;
          }
          this.emit('whitespace', wsStart, this.pos);
          continue;
        }
        if (atSegmentStart) {
          const segStart = this.pos;
          while (
            this.pos < this.n &&
            this.text[this.pos] !== ';' &&
            this.text[this.pos] !== ']' &&
            this.text[this.pos] !== '\n' &&
            !isWhitespaceChar(this.text[this.pos])
          ) {
            this.pos++;
          }
          const segEnd = this.pos;
          const raw = this.text.slice(segStart, segEnd);
          const kind: MethodParameterDeclaration['kind'] = raw.startsWith('*')
            ? 'variadic'
            : raw.startsWith('.')
              ? 'named'
              : 'normal';
          const name = kind === 'normal' ? raw : raw.slice(1);
          this.emit(tokenKind, segStart, segEnd, kind);
          const nameRange = { start: segStart + (kind === 'normal' ? 0 : 1), end: segEnd };
          if (tokenKind === 'local' && name === 'locals') {
            allVarsLocal = true;
          } else if (tokenKind === 'local' && name === 'result') {
            explicitResult = true;
            explicitResultRange = nameRange;
          } else {
            out.push({
              name,
              raw,
              kind,
              range: { start: segStart, end: segEnd },
              nameRange,
              declaration: listNode,
            });
          }
          atSegmentStart = false;
          continue;
        }
        // Лишний символ внутри сегмента (не должен возникать, так как цикл выше
        // потребляет весь сегмент, но сохраняем lossless).
        this.emit(tokenKind, this.pos, this.pos + 1);
        this.pos++;
      }
      const contentEnd = this.pos;
      if (this.text[this.pos] === ']') {
        this.emit('punctuation', this.pos, this.pos + 1);
        this.pos++;
      } else {
        this.error('unterminated-params', 'unterminated method parameter list', listStart, this.pos);
      }
      this.closeNode(listNode, this.pos);
      return { start: contentStart, end: contentEnd };
    };

    if (this.text[this.pos] === '[') {
      parametersRange = parseBracketList('parameter', parameters);
      if (this.text[this.pos] === '[') {
        localsRange = parseBracketList('local', locals);
      }
    }
    // Остаток строки заголовка — комментарий (возможно, с пробелами).
    let headerCommentRange: Range | undefined;
    const commentStart = this.pos;
    while (this.pos < this.n && this.text[this.pos] !== '\n' && this.text[this.pos] !== '\r') {
      this.pos++;
    }
    const commentEnd = this.pos;
    if (commentEnd > commentStart) {
      // Ничего не обрезаем: грамматика считает весь остаток STRING комментарием.
      // Сохраняем ведущие пробелы как часть комментария для точных lossless-диапазонов.
      this.emit('comment', commentStart, commentEnd, 'header');
      headerCommentRange = { start: commentStart, end: commentEnd };
    }
    const end = this.pos;
    node.end = end;
    node.rawName = trimmedName;
    node.detail = { className: this.currentClass, isStatic };
    this.closeNode(node, end);

    const method: MethodDeclaration = {
      name: trimmedName,
      rawName: trimmedName,
      className: this.currentClass,
      isStatic,
      nameRange: { start: nameRangeStart, end: nameEnd },
      range: { start, end: this.n },
      parameters,
      locals,
      allVarsLocal,
      explicitResult,
      ...(explicitResultRange ? { explicitResultRange } : {}),
      ...(parametersRange ? { parametersRange } : {}),
      ...(localsRange ? { localsRange } : {}),
      ...(headerCommentRange ? { headerCommentRange } : {}),
      implicitMain: false,
    };
    this.symbols.methods.push(method);
    this.recordClassBarrier();
    this.hasExplicitMethods = true;
    this.currentMethod = method;
    // Снова открываем CST-узел метода как текущий контейнер для тела.
    // Выше мы закрыли его для заголовка; создаём контейнер, охватывающий
    // тело, повторно открывая тот же узел в стеке.
    this.stack.push(node);
    node.end = this.n;
    // Узел уже есть среди детей текущего контейнера.
    // Токены тела будут добавляться в этот узел до следующей top-level
    // директивы/метода или EOF.
    // Примечание: выше узел закрывался только чтобы выставить конец заголовка;
    // возвращаем его в стек.
    // Узел был извлечён из стека, поэтому стек сейчас указывает на родителя.
    // Повторное открытие работает, потому что closeNode его извлёк.
    // Тип node.type сохраняем.
    // (см. closeCurrentMethod для финального обновления конца)
  }

  private closeCurrentMethod(end: number): void {
    if (!this.currentMethod) return;
    this.currentMethod.range.end = end;
    // Узел метода — верхний контейнер, если мы не раскручиваем группы.
    for (let i = this.stack.length - 1; i > 0; i--) {
      if (this.stack[i].type === 'MethodDeclaration' && this.stack[i].start === this.currentMethod.range.start) {
        this.stack[i].end = end;
        this.stack.length = i;
        break;
      }
    }
    this.currentMethod = undefined;
  }
}

export function parse(text: string, options?: ParseOptions): ParseResult {
  return new Parser(text, options).parse();
}
