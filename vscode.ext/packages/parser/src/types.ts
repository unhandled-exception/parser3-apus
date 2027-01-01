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
  /** Дополнительная семантическая информация от парсера. */
  role?: string;
}

export interface CstNode extends Range {
  type: string;
  children: CstChild[];
  /** Сырое имя для объявлений/вызовов/включений. */
  rawName?: string;
  /** Дополнительные детали узла (разделитель, группы аргументов и т.п.). */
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

export type ClassEvent =
  | { kind: 'option'; name: string; range: Range }
  | { kind: 'barrier' };

export interface ClassDeclaration {
  name: string;
  range: Range;
  nameRange: Range;
  options: string[];
  optionRanges: Range[];
  /** События блока класса в порядке исходника: опции и барьеры (`@BASE`, `@USE`, методы). */
  events: ClassEvent[];
  allVarsLocal: boolean;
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
  allVarsLocal: boolean;
  explicitResult: boolean;
  explicitResultRange?: Range;
  parametersRange?: Range;
  localsRange?: Range;
  headerCommentRange?: Range;
  /** Истина для неявного top-level main-метода файла без @methods. */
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
  /** Диапазон внутреннего содержимого (без разделителей). */
  contentRange: Range;
  node: CstNode;
  /** Для квадратных/фигурных аргументов: разобранное содержимое выражения/переменной/строки/литерала. */
  literalText?: string;
  isLiteral?: boolean;
  /** Записи хеша/опций, найденные внутри квадратных групп опций. */
  optionEntries?: OptionEntry[];
  /** Строковый литерал первого аргумента (без интерполяции) для ^use. */
  stringValue?: string;
}

export interface CallParameter {
  /** Индекс параметра в общем списке параметров вызова. */
  index: number;
  /** Индекс группы-аргумента, из которой происходит параметр. */
  argumentIndex: number;
  argument: CallArgument;
  /** Вид скобочной группы параметра. */
  syntax: CallArgument['syntax'];
  /** Диапазон значения параметра без крайних пробелов. */
  range: Range;
  /** Диапазон части группы до `;`-разделителя, включая крайние пробелы. */
  contentRange: Range;
  /** Литеральный текст параметра без интерполяции. */
  literalText?: string;
  /** Записи опций группы, ключи которых лежат внутри этого параметра. */
  optionEntries?: OptionEntry[];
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
  className?: string | undefined;
  classRange?: Range | undefined;
  receiverName?: string | undefined;
  receiverRange?: Range | undefined;
  receiverSegments?: string[] | undefined;
  receiverKind: 'class' | 'variable' | 'object' | 'main';
  separator?: ':' | '::' | '.' | undefined;
  callSyntax: 'static' | 'constructor' | 'method' | 'main';
  range: Range;
  /** Группы-аргументы (`[...]`, `(...)`, `{...}`) в порядке записи. */
  arguments: CallArgument[];
  /** Параметры вызова — части групп, разделённые `;` верхнего уровня. */
  parameters: CallParameter[];
  isRem: boolean;
  node: CstNode;
  /** Объявление метода, лексически содержащее этот вызов (для origin в ^use). */
  enclosingMethod?: MethodDeclaration | undefined;
  /** Получатель-статическое поле для вызова `^Class:field[.path].method[...]`. */
  staticField?: StaticFieldOccurrence | undefined;
}

export interface IncludeDirective {
  path: string;
  rawPath: string;
  pathRange: Range;
  range: Range;
  node: CstNode;
}

export interface TemplateDirective {
  kind: 'base' | 'import';
  path: string;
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
  propertyNameRanges: Range[];
  node: CstNode;
  /** Вложенный динамический сегмент `$hash.$key` или `$Class:$field`. */
  dynamicSegment?: boolean;
}

/** Обращение к статическому полю `$Class:field` или `${Class:field}`. */
export interface StaticFieldOccurrence {
  className: string;
  classRange: Range;
  /** Динамическое имя поля `$Class:$field`: поле не разрешается как литеральное. */
  dynamic: boolean;
  fieldName?: string;
  fieldRange?: Range;
  braced: boolean;
  range: Range;
  kind: 'read' | 'write';
  /** Путь после поля (например, `gostAvailable` для `${apus/crypto:versions.gostAvailable}`). */
  propertyChain: string[];
  propertyNameRanges: Range[];
  node: CstNode;
}

export interface Symbols {
  classes: ClassDeclaration[];
  classReferences: ClassReference[];
  methods: MethodDeclaration[];
  calls: CallSite[];
  useDirectives: IncludeDirective[];
  templateDirectives: TemplateDirective[];
  useCalls: UseCall[];
  includeCalls: IncludeCall[];
  variables: VariableOccurrence[];
  staticFields: StaticFieldOccurrence[];
}

export interface ParseResult {
  text: string;
  root: CstRoot;
  tokens: Token[];
  errors: ParserError[];
  symbols: Symbols;
  /** Есть ли в документе явное объявление @method. */
  hasExplicitMethods: boolean;
  /** Истина для шаблонов PF2 (.pt): свой класс, @OPTIONS locals и #@-директивы. */
  isTemplate: boolean;
  /** Тело метода, содержащее смещение, если оно есть. */
  enclosingMethod(offset: number): MethodDeclaration | undefined;
}

export interface ParseOptions {
  /** Имя файла/URI: по расширению .pt включается модель шаблона PF2. */
  file?: string;
}
