import {
  CallSite,
  MethodDeclaration,
  ParseResult,
  positionToOffset,
  Range,
  VariableOccurrence,
} from '@parser3-apus/parser';
import type { MethodDefinition } from '@parser3-apus/catalog';
import { CompletionItem, CompletionItemKind, Position } from 'vscode-languageserver/node';
import { methodDocsAfterSignature } from './doc-comments';
import { renderDocMarkdown } from './doc-render';
import { collectForeachScopes, ForeachScope } from './foreach';
import {
  bodyOptionItems,
  callArgumentRanges,
  callSiteOptionItems,
  findCallSiteOptionHit,
  isRenderCall,
  nestedHashDepthAt,
} from './options';
import {
  CompletionClassInfo,
  IndexedFile,
  ProjectIndex,
  ProjectMethodDeclaration,
  StaticValue,
  WorkspaceManager,
  staticValueClasses,
} from './project';
import {
  MethodVariableInfo,
  buildMethodInfos,
  classNameAt,
  methodKey,
} from './variables';
import { findActiveCallArgument } from './signature-help';
import { CancellationCheck } from './util';

const SKIPPED_TOKENS = new Set([
  'comment',
  'html-comment',
  'string',
  'html-script',
  'html-style',
  'escape',
]);

const DIRECTIVES = ['CLASS', 'USE', 'BASE', 'OPTIONS'];
const TEMPLATE_DIRECTIVES = ['base', 'import'];

const IDENT = 'A-Za-zА-Яа-яЁё_';
const TEMPLATE_DIRECTIVE_LINE_RE = new RegExp(`^#@[${IDENT}0-9_-]*$`);
const DIRECTIVE_LINE_RE = new RegExp(`^@[${IDENT}0-9_-]*$`);
const DOLLAR_CHAIN_RE = new RegExp(
  `(\\$[${IDENT}][${IDENT}0-9_-]*(?:\\.[${IDENT}0-9_-]*)*|\\$\\.[${IDENT}0-9_-]*|\\$)$`,
);
const CALL_TAIL_RE = new RegExp(`^[${IDENT}0-9_./:-]*$`);
const CONSTRUCTOR_CALL_RE = new RegExp(`^([${IDENT}][${IDENT}0-9_/-]*)::([${IDENT}0-9_-]*)$`);
const STATIC_CALL_RE = new RegExp(`^([${IDENT}][${IDENT}0-9_/-]*):([${IDENT}0-9_-]*)$`);
const STATIC_FIELD_RECEIVER_RE = new RegExp(
  `^([${IDENT}][${IDENT}0-9_/-]*):([${IDENT}][${IDENT}0-9_-]*)((?:\\.[${IDENT}0-9_-]+)*)$`,
);
const OPTION_RECEIVER_RE = new RegExp(
  `^\\$([${IDENT}][${IDENT}0-9_-]*)\\.[${IDENT}0-9_-]*$`,
);
const OPTION_TAIL_RE = new RegExp(
  `^([${IDENT}][${IDENT}0-9_-]*)\\.[${IDENT}0-9_-]*$`,
);
const DOC_PREFIX_RE = /^##\s?/;
const HEADER_COMMENT_PREFIX_RE = /^#+\s?/;

const methodInfosByParse = new WeakMap<ParseResult, Map<string, MethodVariableInfo>>();
const foreachScopesByParse = new WeakMap<ParseResult, ForeachScope[]>();

function methodInfosFor(file: IndexedFile): Map<string, MethodVariableInfo> {
  const cached = methodInfosByParse.get(file.parse);
  if (cached) return cached;
  const infos = buildMethodInfos(file.parse, file.text);
  methodInfosByParse.set(file.parse, infos);
  return infos;
}

function foreachScopesFor(file: IndexedFile): ForeachScope[] {
  const cached = foreachScopesByParse.get(file.parse);
  if (cached) return cached;
  const scopes = collectForeachScopes(file.parse, file.text);
  foreachScopesByParse.set(file.parse, scopes);
  return scopes;
}

interface CompletionOptions {
  isCancelled?: CancellationCheck | undefined;
}

function docsAbove(file: IndexedFile, offset: number): string | undefined {
  const collected: string[] = [];
  let lineEnd = file.text.lastIndexOf('\n', Math.max(0, offset - 1));
  while (lineEnd >= 0) {
    const lineStart = file.text.lastIndexOf('\n', lineEnd - 1) + 1;
    const trimmed = file.text.slice(lineStart, lineEnd).trim();
    if (!trimmed.startsWith('##')) break;
    collected.unshift(trimmed.replace(DOC_PREFIX_RE, ''));
    if (lineStart === 0) break;
    lineEnd = lineStart - 1;
  }
  return collected.length > 0 ? collected.join('\n') : undefined;
}

function trailingComment(file: IndexedFile, method: MethodDeclaration): string | undefined {
  if (!method.headerCommentRange) return undefined;
  const raw = file.text
    .slice(method.headerCommentRange.start, method.headerCommentRange.end)
    .trim()
    .replace(HEADER_COMMENT_PREFIX_RE, '')
    .trim();
  return raw || undefined;
}

function methodDocs(file: IndexedFile, method: MethodDeclaration): string | undefined {
  const parts = [
    docsAbove(file, method.range.start),
    methodDocsAfterSignature(file, method),
    trailingComment(file, method),
  ].filter((part): part is string => !!part);
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function methodSignature(method: MethodDeclaration): string {
  const parameters = method.parameters
    .map((parameter) => (parameter.raw || parameter.name).trim())
    .join(';');
  const prefix = method.isStatic ? 'static:' : '';
  let signature = `@${prefix}${method.rawName || method.name}[${parameters}]`;
  if (method.locals.length > 0) {
    const locals = method.locals.map((local) => (local.raw || local.name).trim()).join(';');
    signature += `[${locals}]`;
  }
  return signature;
}

const ALPHA_SERVICE_RE = /^_+/;
const MEMBER_SORT_GROUP = '0';
const VARIABLE_FIELD_SORT_GROUP = '1';
const MAX_ORDER_RANK = 9999;
const SORT_RANK_WIDTH = 4;
type CompletionMode = 'instance' | 'static' | 'constructor';

function alphaKey(name: string): string {
  const lower = name.toLowerCase();
  const underscoreGroup = lower.startsWith('_') ? '1' : '0';
  return `${underscoreGroup}:${lower.replace(ALPHA_SERVICE_RE, '')}`;
}

function memberSortText(
  group: string,
  typeIndex: number,
  rank: number,
  name: string,
): string {
  const typePart = String(typeIndex).padStart(SORT_RANK_WIDTH, '0');
  const rankPart = String(rank).padStart(SORT_RANK_WIDTH, '0');
  return `${group}:${typePart}:${rankPart}:${alphaKey(name)}:${name}`;
}

function ownerDocumentation(
  docs: string | undefined,
  owner: string,
  overridden?: string,
): string {
  const meta = [`Класс: ${owner}`];
  if (overridden) meta.push(`Переопределяет: ${overridden}`);
  const suffix = meta.join('\n');
  return docs ? `${renderDocMarkdown(docs)}\n\n${suffix}` : suffix;
}

function compareCompletionItems(left: CompletionItem, right: CompletionItem): number {
  const a = left.sortText ?? left.label;
  const b = right.sortText ?? right.label;
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortCompletionItems(items: CompletionItem[]): CompletionItem[] {
  items.sort(compareCompletionItems);
  return items;
}

interface ResolvedMethod {
  info: CompletionClassInfo;
  declaration?: ProjectMethodDeclaration;
  catalogMethod?: MethodDefinition;
  overridden?: CompletionClassInfo;
}

function declarationMatchesMode(
  declaration: ProjectMethodDeclaration,
  mode: CompletionMode,
): boolean {
  if (mode === 'constructor') return true;
  if (mode === 'static') return declaration.method.isStatic;
  return !declaration.method.isStatic;
}

function catalogMethodMatchesMode(
  method: MethodDefinition,
  mode: CompletionMode,
): boolean {
  if (mode === 'constructor') return true;
  if (mode === 'static') return method.callSyntax !== 'dynamic';
  return method.callSyntax !== 'static';
}

function resolveMethod(
  project: ProjectIndex,
  order: CompletionClassInfo[],
  methodName: string,
  mode: CompletionMode,
): ResolvedMethod | undefined {
  const matches: ResolvedMethod[] = [];
  for (const info of order) {
    const declarations = project
      .getDirectMethodDeclarations(info.className, methodName)
      .filter((declaration) => declarationMatchesMode(declaration, mode));
    if (declarations.length > 0) {
      matches.push({ info, declaration: declarations[0]! });
      if (matches.length === 2) break;
      continue;
    }
    const catalogClass = project.getSnapshot().classByName.get(info.className);
    const catalogMethod = catalogClass?.methods.find(
      (method) => method.name === methodName && catalogMethodMatchesMode(method, mode),
    );
    if (catalogMethod) {
      matches.push({ info, catalogMethod });
      if (matches.length === 2) break;
    }
  }
  const first = matches[0];
  if (!first) return undefined;
  return { ...first, overridden: matches[1]?.info };
}

function completionMethodNames(
  project: ProjectIndex,
  order: CompletionClassInfo[],
): Set<string> {
  const names = new Set<string>();
  for (const info of order) {
    for (const name of project.getDirectMethodNames(info.className)) names.add(name);
    for (const method of project.getSnapshot().classByName.get(info.className)?.methods ?? []) {
      names.add(method.name);
    }
  }
  return names;
}

function catalogMethodDetail(method: MethodDefinition): string | undefined {
  if (method.signature) return method.signature;
  if (!method.arity) return undefined;
  const arity =
    method.arity.min === method.arity.max
      ? `${method.arity.min}`
      : `${method.arity.min}–${method.arity.max}`;
  return `аргументы: ${arity}`;
}

function classOrderContext(
  project: ProjectIndex,
  className: string,
  orders: CompletionClassInfo[][] | undefined,
  typeIndex: number,
  firstTypeIndex: number,
): { order: CompletionClassInfo[]; sortTypeIndex: number } {
  return {
    order: orders?.[typeIndex] ?? project.getCompletionClassOrder(className),
    sortTypeIndex: firstTypeIndex + typeIndex,
  };
}

function addMethodsForClasses(
  project: ProjectIndex,
  classNames: string[],
  mode: CompletionMode,
  items: CompletionItem[],
  seen: Set<string>,
  sortGroup = MEMBER_SORT_GROUP,
  orders?: CompletionClassInfo[][],
  firstTypeIndex = 0,
): void {
  classNames.forEach((className, typeIndex) => {
    const { order, sortTypeIndex } = classOrderContext(
      project,
      className,
      orders,
      typeIndex,
      firstTypeIndex,
    );
    for (const name of completionMethodNames(project, order)) {
      if (!name || name.startsWith('GET_') || name.startsWith('SET_')) continue;
      if (seen.has(name)) continue;
      if (mode === 'constructor' && name !== 'create') continue;
      const resolved = resolveMethod(project, order, name, mode);
      if (!resolved) continue;
      seen.add(name);
      let detail: string | undefined;
      let docs: string | undefined;
      if (resolved.declaration) {
        detail = methodSignature(resolved.declaration.method);
        docs = methodDocs(resolved.declaration.file, resolved.declaration.method);
      } else if (resolved.catalogMethod) {
        detail = catalogMethodDetail(resolved.catalogMethod);
        docs = resolved.catalogMethod.description;
      }
      const owner = resolved.info.displayName;
      const overridden =
        resolved.overridden && resolved.info.className === className
          ? resolved.overridden.displayName
          : undefined;
      items.push({
        label: name,
        kind: CompletionItemKind.Method,
        detail: detail ?? name,
        documentation: ownerDocumentation(docs, owner, overridden),
        labelDetails: {
          description: overridden ? `${owner} ← ${overridden}` : owner,
        },
        sortText: memberSortText(sortGroup, sortTypeIndex, resolved.info.rank, name),
      });
    }
  });
}

function addFieldMembers(
  project: ProjectIndex,
  classNames: string[],
  items: CompletionItem[],
  seen: Set<string>,
  sortGroup = MEMBER_SORT_GROUP,
  orders?: CompletionClassInfo[][],
  firstTypeIndex = 0,
): void {
  classNames.forEach((className, typeIndex) => {
    const { order, sortTypeIndex } = classOrderContext(
      project,
      className,
      orders,
      typeIndex,
      firstTypeIndex,
    );
    const directFieldsByClass = new Map(
      order.map((info) => [info.className, project.getDirectFieldNames(info.className)]),
    );
    for (const name of [...project.getKnownFieldNames(className)].sort()) {
      if (seen.has(name)) continue;
      seen.add(name);
      const module = project.findModuleBinding(className, name);
      const property = module ? undefined : project.findExplicitProperty(className, name);
      const ownerInfo = order.find((info) =>
        directFieldsByClass.get(info.className)?.has(name),
      );
      const owner = ownerInfo?.displayName;
      items.push({
        label: name,
        kind: module
          ? CompletionItemKind.Module
          : property
            ? CompletionItemKind.Property
            : CompletionItemKind.Field,
        detail: module ? `модуль: ${module.className}` : property ? 'свойство' : 'поле',
        ...(owner
          ? {
              documentation: ownerDocumentation(undefined, owner),
              labelDetails: { description: owner },
            }
          : {}),
        sortText: memberSortText(
          sortGroup,
          sortTypeIndex,
          ownerInfo?.rank ?? MAX_ORDER_RANK,
          name,
        ),
      });
    }
  });
}

function classesFromTypes(types: StaticValue[]): string[] {
  return staticValueClasses(types).map((value) => value.className);
}

function completionTypeNames(types: StaticValue[]): string[] {
  const names = new Set<string>();
  for (const type of types) {
    if (type.kind === 'class') names.add(type.className);
    else if (type.kind === 'primitive') names.add(type.name);
    else names.add('hash');
  }
  return [...names];
}

function currentClassAt(file: IndexedFile, offset: number): string {
  return classNameAt(file.parse, offset);
}

function insideSkippedToken(file: IndexedFile, offset: number): boolean {
  const tokens = file.parse.tokens;
  let low = 0;
  let high = tokens.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const token = tokens[middle]!;
    if (offset < token.start) high = middle - 1;
    else if (offset > token.end) low = middle + 1;
    else {
      return offset > token.start && SKIPPED_TOKENS.has(token.kind);
    }
  }
  return false;
}

function insideCommentOrString(linePrefix: string): boolean {
  let quote: string | undefined;
  for (let i = 0; i < linePrefix.length; i++) {
    const ch = linePrefix[i]!;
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
    if (ch === '^') {
      i++;
      continue;
    }
    if (ch === '#') return true;
  }
  return quote !== undefined;
}

function validTemplateDirectivePlacement(
  file: IndexedFile,
  lineStart: number,
  linePrefix: string,
): boolean {
  if (!TEMPLATE_DIRECTIVE_LINE_RE.test(linePrefix)) return false;
  const before = file.text.slice(0, lineStart);
  if (before.lastIndexOf('<!--') > before.lastIndexOf('-->')) return false;
  const lower = before.toLowerCase();
  if (lower.lastIndexOf('<script') > lower.lastIndexOf('</script>')) return false;
  if (lower.lastIndexOf('<style') > lower.lastIndexOf('</style>')) return false;
  let depth = 0;
  for (const token of file.parse.tokens) {
    if (token.end > lineStart) break;
    if (token.kind !== 'punctuation') continue;
    if (token.text === '[') depth++;
    else if (token.text === ']') depth = Math.max(0, depth - 1);
  }
  return depth === 0;
}

function insideRenderHash(file: IndexedFile, offset: number): boolean {
  for (const call of file.parse.symbols.calls) {
    if (offset < call.range.start || offset > call.range.end) continue;
    if (!isRenderCall(call)) continue;
    const ranges = callArgumentRanges(file, call);
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index]!;
      if (offset < range.start || offset > range.end) continue;
      if (call.methodName === 'assign') return index >= 1;
      return index === 1;
    }
  }
  return false;
}

function directiveItems(names: string[], detailPrefix: string): CompletionItem[] {
  return names.map((name) => ({
    label: name,
    kind: CompletionItemKind.Keyword,
    detail: `${detailPrefix}${name}`,
  }));
}

interface VariableItemsOptions {
  includeTemplateContext?: boolean;
  isCancelled?: CancellationCheck | undefined;
  insertDollar?: boolean;
}

function variableItems(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  className: string,
  options: VariableItemsOptions = {},
): CompletionItem[] {
  const {
    includeTemplateContext = true,
    isCancelled,
    insertDollar = false,
  } = options;
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  let order = 0;
  const add = (
    name: string,
    kind: CompletionItemKind,
    detail: string,
  ): void => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    items.push({
      label: name,
      kind,
      detail,
      sortText: `0:${String(order++).padStart(6, '0')}`,
    });
  };
  const method = file.parse.enclosingMethod(offset);
  if (method) {
    const infos = methodInfosFor(file);
    const info = infos.get(methodKey(method));
    if (info) {
      for (const parameter of method.parameters) {
        add(parameter.name, CompletionItemKind.Variable, 'параметр');
      }
      for (const local of method.locals) {
        add(local.name, CompletionItemKind.Variable, 'локальная переменная');
      }
      for (const name of [...info.localNames].sort()) {
        add(name, CompletionItemKind.Variable, 'локальная переменная');
      }
    }
  }
  for (const scope of foreachScopesFor(file)) {
    if (isCancelled?.()) return [];
    if (offset < scope.bodyRange.start || offset > scope.bodyRange.end) continue;
    if (scope.key) add(scope.key.name, CompletionItemKind.Variable, 'переменная foreach');
    if (scope.value) add(scope.value.name, CompletionItemKind.Variable, 'переменная foreach');
  }
  if (className) {
    add('self', CompletionItemKind.Variable, 'self');
    addFieldMembers(project, [className], items, seen, VARIABLE_FIELD_SORT_GROUP);
  }
  if (includeTemplateContext && file.path.toLowerCase().endsWith('.pt')) {
    for (const name of project.getTemplateContextNames(file).sort()) {
      add(name, CompletionItemKind.Variable, 'контекстная переменная шаблона');
    }
  }
  const sorted = sortCompletionItems(items);
  if (!insertDollar) return sorted;
  return sorted.map((item) => ({
    ...item,
    insertText: `$${item.label}`,
  }));
}

function staticValueDetail(types: StaticValue[]): string {
  const parts: string[] = [];
  for (const type of types) {
    if (type.kind === 'class') {
      if (!parts.includes(type.className)) parts.push(type.className);
    } else if (type.kind === 'primitive') {
      if (!parts.includes(type.name)) parts.push(type.name);
    } else if (!parts.includes('hash')) {
      parts.push('hash');
    }
  }
  return parts.length > 0 ? parts.join(' | ') : 'поле';
}

function staticFieldItems(project: ProjectIndex, classNames: string[]): CompletionItem[] {
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  let order = 0;
  for (const className of classNames) {
    for (const name of project.getStaticFieldNames(className)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const target = project.resolveStaticFieldByName(className, name);
      let documentation: string | undefined;
      if (target?.origin === 'catalog') {
        documentation = target.catalogField?.description;
      } else if (target?.explicit) {
        const declaration = target.getters[0] ?? target.setters[0];
        if (declaration) documentation = methodDocs(declaration.file, declaration.method);
      } else if (target && target.assignments[0]) {
        documentation = docsAbove(target.assignments[0].file, target.assignments[0].range.start);
      }
      const detail = staticValueDetail(target?.types ?? []);
      items.push({
        label: name,
        kind:
          target?.explicit
            ? CompletionItemKind.Property
            : CompletionItemKind.Field,
        detail,
        ...(documentation ? { documentation: renderDocMarkdown(documentation) } : {}),
        sortText: `0:${String(order++).padStart(6, '0')}`,
      });
    }
  }
  return items;
}

interface StaticFieldCompletionParse {
  kind: 'head' | 'path';
  className: string;
  fieldName?: string;
  path?: string[];
}

function parseStaticFieldCompletion(linePrefix: string): StaticFieldCompletionParse | undefined {
  const dollar = linePrefix.lastIndexOf('$');
  if (dollar < 0) return undefined;
  const tail = linePrefix.slice(dollar);
  const bracedHead =
    /^\$\{([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_/-]*):([A-Za-zА-Яа-яЁё_0-9-]*)$/.exec(tail);
  if (bracedHead) {
    return { kind: 'head', className: bracedHead[1]! };
  }
  const plainHead =
    /^\$([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_-]*):([A-Za-zА-Яа-яЁё_0-9-]*)$/.exec(tail);
  if (plainHead) {
    return { kind: 'head', className: plainHead[1]! };
  }
  const bracedPath =
    /^\$\{([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_/-]*):([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_-]*)\}((?:\.[A-Za-zА-Яа-яЁё0-9_-]*)*)$/.exec(
      tail,
    );
  const plainPath =
    /^\$([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_-]*):([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_-]*)((?:\.[A-Za-zА-Яа-яЁё0-9_-]*)*)$/.exec(
      tail,
    );
  const match = bracedPath ?? plainPath;
  if (!match) return undefined;
  const rest = match[3] ?? '';
  if (!rest.includes('.')) return undefined;
  const parts = rest.slice(1).split('.');
  const completeParts = rest.endsWith('.') ? parts : parts.slice(0, -1);
  return {
    kind: 'path',
    className: match[1]!,
    fieldName: match[2]!,
    path: completeParts.filter((part) => part.length > 0),
  };
}

function staticFieldPathCompletionItems(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  parsed: StaticFieldCompletionParse,
): CompletionItem[] {
  const contextClass = currentClassAt(file, offset);
  const classNames =
    parsed.className === 'BASE'
      ? project.getStaticFieldClassNames(file, 'BASE', offset)
      : [parsed.className];
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  let order = 0;
  for (const className of classNames) {
    const types = project.getStaticFieldPathTypes(
      contextClass,
      className,
      parsed.fieldName ?? '',
      parsed.path ?? [],
    );
    const classNamesForTypes = classesFromTypes(types);
    for (const type of types) {
      if (type.kind !== 'hash') continue;
      for (const entry of type.entries ?? []) {
        if (seen.has(entry.name)) continue;
        seen.add(entry.name);
        items.push({
          label: entry.name,
          kind: CompletionItemKind.Property,
          detail: staticValueDetail(entry.valueTypes ?? []),
          sortText: `0:${String(order++).padStart(6, '0')}`,
        });
      }
    }
    if (classNamesForTypes.length > 0) {
      const memberItems: CompletionItem[] = [];
      classNamesForTypes.forEach((classNameForType, typeIndex) => {
        const classOrder = project.getCompletionClassOrder(classNameForType);
        addFieldMembers(
          project,
          [classNameForType],
          memberItems,
          seen,
          MEMBER_SORT_GROUP,
          [classOrder],
          typeIndex,
        );
        addMethodsForClasses(
          project,
          [classNameForType],
          'instance',
          memberItems,
          seen,
          MEMBER_SORT_GROUP,
          [classOrder],
          typeIndex,
        );
      });
      items.push(...memberItems);
    }
  }
  return sortCompletionItems(items);
}

function hasDynamicCallReceiver(call: CallSite): boolean {
  if (!CALL_TAIL_RE.test(call.methodName)) return true;
  return (call.receiverSegments ?? []).some((segment) => !CALL_TAIL_RE.test(segment));
}

function callArgumentItems(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  isCancelled?: CancellationCheck,
): CompletionItem[] {
  const hit = findActiveCallArgument(file, offset);
  if (!hit) return [];
  if (hit.argument.syntax === 'curly' || insideRenderHash(file, offset)) return [];
  if (hasDynamicCallReceiver(hit.call)) return [];
  if (file.text.slice(hit.partStart, offset).trim() !== '') return [];
  if (isCancelled?.()) return [];
  return variableItems(project, file, offset, currentClassAt(file, offset), {
    isCancelled,
    insertDollar: true,
  });
}

function parseVariableReceiver(
  raw: string,
  startOffset: number,
): { occurrence: VariableOccurrence; propertyChain: string[] } | undefined {
  if (!raw.startsWith('$')) return undefined;
  const normalized = raw === '$' || raw === '$.' ? '$self' : raw;
  const segments = normalized.slice(1).split('.');
  const rawName = segments[0] ?? '';
  if (!rawName) return undefined;
  const propertyChain = segments.slice(1);
  const range: Range = {
    start: startOffset,
    end: startOffset + raw.length,
  };
  return {
    occurrence: {
      rawName,
      name: rawName,
      range,
      nameRange: range,
      kind: rawName === 'self' ? 'field' : 'read',
      propertyChain,
      propertyNameRanges: [],
      node: {
        type: 'CompletionVariable',
        start: range.start,
        end: range.end,
        children: [],
        detail: { propertyChain },
      },
    } as unknown as VariableOccurrence,
    propertyChain,
  };
}

function knownPropertyOnTypes(
  project: ProjectIndex,
  types: StaticValue[],
  property: string,
): boolean {
  return classesFromTypes(types).some(
    (className) =>
      project.getKnownFieldNames(className).has(property) ||
      project.hasDynamicProperties(className),
  );
}

function receiverTypes(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  raw: string,
  startOffset = offset - raw.length,
): StaticValue[] {
  const parsed = parseVariableReceiver(raw, startOffset);
  if (!parsed) return [];
  const { occurrence, propertyChain } = parsed;
  let types = project.getOccurrenceStaticTypes(file, occurrence);
  if (propertyChain.length === 0) return types;
  const contextClass = currentClassAt(file, offset);
  for (let index = 0; index < propertyChain.length; index++) {
    const property = propertyChain[index]!;
    const coreChain = property === 'core' && project.isModelChainClass(contextClass);
    if (!coreChain && !knownPropertyOnTypes(project, types, property)) return [];
    const stepOccurrence = { ...occurrence, propertyChain: propertyChain.slice(0, index + 1) };
    types = project.resolveVariablePropertySegment(file, stepOccurrence, index).types;
    if (types.length === 0) return [];
  }
  return types;
}

function parseStaticFieldReceiver(
  receiver: string,
): { className: string; fieldName: string; path: string[] } | undefined {
  const match = STATIC_FIELD_RECEIVER_RE.exec(receiver);
  if (!match) return undefined;
  return {
    className: match[1]!,
    fieldName: match[2]!,
    path: match[3] ? match[3].slice(1).split('.') : [],
  };
}

function staticFieldReceiverTypes(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  receiver: { className: string; fieldName: string; path: string[] },
): StaticValue[] {
  const classNames =
    receiver.className === 'BASE'
      ? project.getStaticFieldClassNames(file, 'BASE', offset)
      : [receiver.className];
  const contextClass = currentClassAt(file, offset);
  const types: StaticValue[] = [];
  for (const className of classNames) {
    types.push(
      ...project.getStaticFieldPathTypes(
        contextClass,
        className,
        receiver.fieldName,
        receiver.path,
      ),
    );
  }
  return types;
}

function callReceiverTypes(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  tail: string,
  receiver: string,
): StaticValue[] {
  if (receiver === 'self' || receiver === 'this') {
    const className = currentClassAt(file, offset);
    return className ? [{ kind: 'class', className }] : [];
  }
  const segments = receiver.split('.');
  const start = offset - tail.length;
  const call = {
    methodName: '',
    receiverSegments: segments,
    receiverRange: { start: start + 1, end: offset - (tail.endsWith('.') ? 1 : 0) },
    receiverName: segments[0],
    receiverKind: segments[0] === 'self' ? 'object' : 'variable',
    callSyntax: 'method',
    range: { start, end: offset },
    arguments: [],
    isRem: false,
    node: {
      type: 'CompletionCall',
      start,
      end: offset,
      children: [],
    },
    enclosingMethod: file.parse.enclosingMethod(offset),
  } as unknown as CallSite;
  let types = project.resolveCallChainSegment(file, call, 0).types;
  if (segments.length <= 1) return types;
  const contextClass = currentClassAt(file, offset);
  for (let index = 1; index < segments.length; index++) {
    const property = segments[index]!;
    const coreChain = property === 'core' && project.isModelChainClass(contextClass);
    if (!coreChain && !knownPropertyOnTypes(project, types, property)) return [];
    const stepCall = {
      ...call,
      receiverSegments: segments.slice(0, index + 1),
    } as unknown as CallSite;
    types = project.resolveCallChainSegment(file, stepCall, index).types;
    if (types.length === 0) return [];
  }
  return types;
}

function completionContext(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  isCancelled?: CancellationCheck,
): CompletionItem[] {
  if (isCancelled?.()) return [];
  const text = file.text;
  const lineStart = text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  const linePrefix = text.slice(lineStart, offset);

  if (
    file.path.toLowerCase().endsWith('.pt') &&
    validTemplateDirectivePlacement(file, lineStart, linePrefix)
  ) {
    return directiveItems(TEMPLATE_DIRECTIVES, '#@');
  }
  if (insideSkippedToken(file, offset) || insideCommentOrString(linePrefix)) return [];

  const directive = DIRECTIVE_LINE_RE.exec(linePrefix);
  if (directive) return directiveItems(DIRECTIVES, '@');

  const staticFieldCompletion = parseStaticFieldCompletion(linePrefix);
  if (staticFieldCompletion) {
    if (staticFieldCompletion.kind === 'head') {
      const classNames =
        staticFieldCompletion.className === 'BASE'
          ? project.getStaticFieldClassNames(file, 'BASE', offset)
          : [staticFieldCompletion.className];
      return sortCompletionItems(staticFieldItems(project, classNames));
    }
    return staticFieldPathCompletionItems(project, file, offset, staticFieldCompletion);
  }

  const dollarMatch = DOLLAR_CHAIN_RE.exec(linePrefix);
  if (dollarMatch) {
    const raw = dollarMatch[0];
    const renderHash = insideRenderHash(file, offset);
    if (raw.startsWith('$.') && renderHash) return [];
    if (raw.startsWith('$.') && !raw.slice(2).includes('.')) {
      const hit = findCallSiteOptionHit(file, offset);
      if (hit) {
        if (nestedHashDepthAt(file, hit, offset) > 0) return [];
        return callSiteOptionItems(project, file, hit);
      }
    }
    const optionReceiver = OPTION_RECEIVER_RE.exec(raw);
    if (optionReceiver) {
      const optionItems = bodyOptionItems(project, file, offset, optionReceiver[1]!);
      if (optionItems) return optionItems;
    }
    const lastDot = raw.lastIndexOf('.');
    if (lastDot < 0) {
      return variableItems(project, file, offset, currentClassAt(file, offset), {
        includeTemplateContext: !renderHash,
        isCancelled,
      });
    }
    const rawReceiver = raw.slice(0, lastDot);
    const types = receiverTypes(project, file, offset, rawReceiver, offset - raw.length);
    if (types.length === 0) return [];
    const classNames = classesFromTypes(types);
    const items: CompletionItem[] = [];
    const seen = new Set<string>();
    classNames.forEach((className, typeIndex) => {
      const order = project.getCompletionClassOrder(className);
      addFieldMembers(
        project,
        [className],
        items,
        seen,
        MEMBER_SORT_GROUP,
        [order],
        typeIndex,
      );
      addMethodsForClasses(
        project,
        [className],
        'instance',
        items,
        seen,
        MEMBER_SORT_GROUP,
        [order],
        typeIndex,
      );
    });
    return sortCompletionItems(items);
  }

  let caret = -1;
  for (let i = linePrefix.length - 1; i >= 0; i--) {
    if (linePrefix[i] === '^' && linePrefix[i - 1] !== '^') {
      caret = i;
      break;
    }
  }
  if (caret >= 0) {
    const tail = linePrefix.slice(caret + 1);
    if (!CALL_TAIL_RE.test(tail)) {
      return callArgumentItems(project, file, offset, isCancelled);
    }
    const currentClass = currentClassAt(file, offset);
    const items: CompletionItem[] = [];
    const seen = new Set<string>();
    const constructorMatch = CONSTRUCTOR_CALL_RE.exec(tail);
    if (constructorMatch) {
      addMethodsForClasses(project, [constructorMatch[1]!], 'constructor', items, seen);
      return sortCompletionItems(items);
    }
    const staticMatch = STATIC_CALL_RE.exec(tail);
    if (staticMatch) {
      addMethodsForClasses(project, [staticMatch[1]!], 'static', items, seen);
      return sortCompletionItems(items);
    }
    const optionTail = OPTION_TAIL_RE.exec(tail);
    if (optionTail) {
      const optionItems = bodyOptionItems(project, file, offset, optionTail[1]!);
      if (optionItems) return optionItems;
    }
    const lastDot = tail.lastIndexOf('.');
    if (lastDot >= 0) {
      const receiver = tail.slice(0, lastDot);
      if (!receiver) return [];
      const staticFieldReceiver = parseStaticFieldReceiver(receiver);
      const types = staticFieldReceiver
        ? staticFieldReceiverTypes(project, file, offset, staticFieldReceiver)
        : callReceiverTypes(project, file, offset, tail, receiver);
      if (types.length === 0) return [];
      const methodClassNames = staticFieldReceiver
        ? completionTypeNames(types)
        : classesFromTypes(types);
      addMethodsForClasses(project, methodClassNames, 'instance', items, seen);
      return sortCompletionItems(items);
    }
    if (currentClass) {
      addMethodsForClasses(project, [currentClass], 'instance', items, seen);
    }
    return sortCompletionItems(items);
  }
  return callArgumentItems(project, file, offset, isCancelled);
}

export function getCompletionsForFile(
  project: ProjectIndex,
  file: IndexedFile,
  position: Position,
  options: CompletionOptions = {},
): CompletionItem[] {
  if (options.isCancelled?.()) return [];
  const offset = positionToOffset(file.text, position);
  if (project.isDynamicOffset(file, offset)) return [];
  const items = completionContext(project, file, offset, options.isCancelled);
  return options.isCancelled?.() ? [] : items;
}

export function getCompletions(
  workspace: WorkspaceManager,
  uri: string,
  position: Position,
  isCancelled?: CancellationCheck,
): CompletionItem[] {
  const { file, project } = workspace.locate(uri);
  if (!file || !project) return [];
  return getCompletionsForFile(project, file, position, { isCancelled });
}
