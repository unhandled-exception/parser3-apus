export type TokenKind =
  | 'text'
  | 'html-text'
  | 'html-tag'
  | 'html-attr'
  | 'html-comment'
  | 'html-script'
  | 'html-style'
  | 'whitespace'
  | 'newline'
  | 'comment'
  | 'directive'
  | 'directive-value'
  | 'method-decl-prefix'
  | 'method-decl-name'
  | 'parameter'
  | 'local'
  | 'variable'
  | 'property'
  | 'call-receiver'
  | 'call-method'
  | 'call-separator'
  | 'punctuation'
  | 'string'
  | 'number'
  | 'operator'
  | 'keyword'
  | 'escape'
  | 'error';

export interface Range {
  start: number;
  end: number;
}

export interface Token extends Range {
  kind: TokenKind;
  text: string;
  /** Extra semantic information attached by the parser. */
  role?: string;
}

export interface CstNode extends Range {
  type: string;
  children: CstChild[];
  /** Raw name for declarations/calls/includes. */
  rawName?: string;
  /** Additional node details (separator, argument groups, etc.). */
  detail?: Record<string, unknown>;
}

export interface CstChild {
  node?: CstNode;
  token?: Token;
}

export type CstRoot = CstNode;

export interface ParserError extends Range {
  code: string;
  message: string;
}

export interface ClassDeclaration {
  name: string;
  range: Range;
  nameRange: Range;
  options: string[];
  optionRanges: Range[];
  baseName?: string;
  baseRange?: Range;
  isPartial: boolean;
  node: CstNode;
}

export interface MethodParameterDeclaration {
  name: string;
  raw: string;
  kind: 'normal' | 'variadic' | 'named';
  range: Range;
  nameRange: Range;
  declaration: CstNode;
}

export interface MethodDeclaration {
  name: string;
  rawName: string;
  className: string;
  isStatic: boolean;
  nameRange: Range;
  range: Range;
  parameters: MethodParameterDeclaration[];
  locals: MethodParameterDeclaration[];
  parametersRange?: Range;
  localsRange?: Range;
  headerCommentRange?: Range;
  /** True for the implicit top-level main method of a file without @methods. */
  implicitMain: boolean;
}

export interface ClassReference {
  name: string;
  rawName: string;
  range: Range;
  nameRange: Range;
  kind: 'base' | 'call';
  node: CstNode;
  callSite?: CallSite;
}

export interface CallArgument {
  syntax: 'round' | 'square' | 'curly';
  range: Range;
  /** Inner content range (without delimiters). */
  contentRange: Range;
  node: CstNode;
  /** For square/curly arguments: parsed expression/variable/string/literal contents. */
  literalText?: string;
  isLiteral?: boolean;
  /** Hash/option entries discovered inside square option groups. */
  optionEntries?: OptionEntry[];
  /** First argument literal string (without interpolation) for ^use. */
  stringValue?: string;
}

export interface OptionEntry {
  key: string;
  keyRange: Range;
  valueSyntax: 'round' | 'square' | 'curly';
  valueRange: Range;
  valueContentRange: Range;
  valueNode: CstNode;
  stringValue?: string;
  isLiteral: boolean;
  entries?: OptionEntry[];
}

export interface CallSite {
  methodName: string;
  methodRange: Range;
  className?: string;
  classRange?: Range;
  receiverName?: string;
  receiverRange?: Range;
  receiverSegments?: string[];
  receiverKind: 'class' | 'variable' | 'object' | 'main';
  separator?: ':' | '::' | '.';
  callSyntax: 'static' | 'constructor' | 'method' | 'main';
  range: Range;
  arguments: CallArgument[];
  isRem: boolean;
  node: CstNode;
  /** Method declaration that lexically contains this call (for ^use origin). */
  enclosingMethod?: MethodDeclaration;
}

export interface IncludeDirective {
  path: string;
  rawPath: string;
  pathRange: Range;
  range: Range;
  node: CstNode;
}

export interface UseCall {
  literal: boolean;
  path?: string;
  pathRange?: Range;
  originLiteral: boolean;
  originPath?: string;
  originRange?: Range;
  conditional: boolean;
  callSite: CallSite;
}

export interface IncludeCall {
  literal: boolean;
  path?: string;
  pathRange?: Range;
  callSite: CallSite;
}

export interface VariableOccurrence {
  name: string;
  rawName: string;
  range: Range;
  nameRange: Range;
  kind: 'read' | 'write' | 'field';
  propertyChain: string[];
  node: CstNode;
}

export interface Symbols {
  classes: ClassDeclaration[];
  classReferences: ClassReference[];
  methods: MethodDeclaration[];
  calls: CallSite[];
  useDirectives: IncludeDirective[];
  useCalls: UseCall[];
  includeCalls: IncludeCall[];
  variables: VariableOccurrence[];
}

export interface ParseResult {
  text: string;
  root: CstRoot;
  tokens: Token[];
  errors: ParserError[];
  symbols: Symbols;
  /** Whether the document has an explicit @method declaration. */
  hasExplicitMethods: boolean;
  /** Method body containing an offset, if any. */
  enclosingMethod(offset: number): MethodDeclaration | undefined;
}

export interface ParseOptions {
  /** File name/URI is not used by the parser; kept as an opaque hint for future reuse. */
  file?: string;
}
