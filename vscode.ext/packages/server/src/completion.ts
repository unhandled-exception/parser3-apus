import {
  CallSite,
  MethodDeclaration,
  ParseResult,
  positionToOffset,
  Range,
  VariableOccurrence,
} from '@parser3-apus/parser';
import { findClass } from '@parser3-apus/catalog';
import { CompletionItem, CompletionItemKind, Position } from 'vscode-languageserver/node';
import { methodDocsAfterSignature } from './doc-comments';
import { collectForeachScopes, ForeachScope } from './foreach';
import {
  bodyOptionItems,
  callArgumentRanges,
  callSiteOptionItems,
  findCallSiteOptionHit,
  nestedHashDepthAt,
} from './options';
import {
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
  isCancelled?: CancellationCheck;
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

function methodItem(
  name: string,
  signature: string | undefined,
  docs: string | undefined,
): CompletionItem {
  return {
    label: name,
    kind: CompletionItemKind.Method,
    detail: signature ?? name,
    ...(docs ? { documentation: docs } : {}),
  };
}

function addProjectMethod(
  items: CompletionItem[],
  seen: Set<string>,
  name: string,
  declaration: ProjectMethodDeclaration,
): void {
  if (seen.has(name)) return;
  seen.add(name);
  items.push(
    methodItem(
      name,
      methodSignature(declaration.method),
      methodDocs(declaration.file, declaration.method),
    ),
  );
}

function addCatalogMethods(
  project: ProjectIndex,
  className: string,
  mode: 'instance' | 'static' | 'constructor',
  items: CompletionItem[],
  seen: Set<string>,
): void {
  const snapshot = project.getSnapshot();
  let cls = findClass(snapshot, className);
  const visited = new Set<string>();
  while (cls && !visited.has(cls.name)) {
    visited.add(cls.name);
    for (const method of cls.methods) {
      if (seen.has(method.name)) continue;
      if (mode === 'constructor' && method.name !== 'create') continue;
      if (mode === 'static' && method.callSyntax === 'dynamic') continue;
      if (mode === 'instance' && method.callSyntax === 'static') continue;
      seen.add(method.name);
      let detail = method.signature;
      if (!detail && method.arity) {
        const arity =
          method.arity.min === method.arity.max
            ? `${method.arity.min}`
            : `${method.arity.min}–${method.arity.max}`;
        detail = `аргументы: ${arity}`;
      }
      items.push(
        methodItem(method.name, detail, method.description),
      );
    }
    cls = cls.base ? findClass(snapshot, cls.base) : undefined;
  }
}

function addProjectMethods(
  project: ProjectIndex,
  className: string,
  mode: 'instance' | 'static' | 'constructor',
  items: CompletionItem[],
  seen: Set<string>,
): void {
  for (const name of project.getCompletionMethodNames(className).sort()) {
    if (!name || name.startsWith('GET_') || name.startsWith('SET_')) continue;
    if (seen.has(name)) continue;
    if (mode === 'constructor' && name !== 'create') continue;
    let declarations = project.findMethodDeclarationsIncludingBases(className, name);
    if (declarations.length === 0) {
      for (const mixin of project.getClassMixins(className)) {
        const fromMixin = project.findMethodDeclarationsIncludingBases(mixin, name);
        if (fromMixin.length > 0) {
          declarations = fromMixin;
          break;
        }
      }
    }
    const matching = declarations.filter((declaration) => {
      if (mode === 'constructor') return name === 'create';
      if (mode === 'static') return declaration.method.isStatic;
      return !declaration.method.isStatic;
    });
    if (matching.length === 0) continue;
    addProjectMethod(items, seen, name, matching[0]!);
  }
}

function addMethodsForClasses(
  project: ProjectIndex,
  classNames: string[],
  mode: 'instance' | 'static' | 'constructor',
  items: CompletionItem[],
  seen: Set<string>,
): void {
  for (const className of classNames) {
    addProjectMethods(project, className, mode, items, seen);
    addCatalogMethods(project, className, mode, items, seen);
  }
}

function addFieldMembers(
  project: ProjectIndex,
  classNames: string[],
  items: CompletionItem[],
  seen: Set<string>,
): void {
  for (const className of classNames) {
    for (const name of [...project.getKnownFieldNames(className)].sort()) {
      if (seen.has(name)) continue;
      seen.add(name);
      const module = project.findModuleBinding(className, name);
      const property = module ? undefined : project.findExplicitProperty(className, name);
      items.push({
        label: name,
        kind: module
          ? CompletionItemKind.Module
          : property
            ? CompletionItemKind.Property
            : CompletionItemKind.Field,
        detail: module ? `модуль: ${module.className}` : property ? 'свойство' : 'поле',
      });
    }
  }
}

function classesFromTypes(types: StaticValue[]): string[] {
  return staticValueClasses(types).map((value) => value.className);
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

function isRenderCall(call: CallSite): boolean {
  if (call.methodName === 'assign') return call.receiverSegments?.at(-1) === 'router';
  if (call.methodName !== 'render' && call.methodName !== 'include') return false;
  if (call.receiverKind === 'main' || !call.receiverSegments || call.receiverSegments.length === 0) {
    return true;
  }
  const first = call.receiverSegments[0]?.replace(/^\$/, '');
  return first === 'self' || first === 'this' || first === 'template';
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

function variableItems(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  className: string,
  includeTemplateContext = true,
  isCancelled?: CancellationCheck,
): CompletionItem[] {
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const add = (
    name: string,
    kind: CompletionItemKind,
    detail: string,
  ): void => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    items.push({ label: name, kind, detail });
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
    addFieldMembers(project, [className], items, seen);
  }
  if (includeTemplateContext && file.path.toLowerCase().endsWith('.pt')) {
    for (const name of project.getTemplateContextNames(file).sort()) {
      add(name, CompletionItemKind.Variable, 'контекстная переменная шаблона');
    }
  }
  return items;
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
      return variableItems(
        project,
        file,
        offset,
        currentClassAt(file, offset),
        !renderHash,
        isCancelled,
      );
    }
    const rawReceiver = raw.slice(0, lastDot);
    const types = receiverTypes(project, file, offset, rawReceiver, offset - raw.length);
    if (types.length === 0) return [];
    const items: CompletionItem[] = [];
    addFieldMembers(project, classesFromTypes(types), items, new Set());
    return items;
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
    if (!CALL_TAIL_RE.test(tail)) return [];
    const currentClass = currentClassAt(file, offset);
    const items: CompletionItem[] = [];
    const seen = new Set<string>();
    const constructorMatch = CONSTRUCTOR_CALL_RE.exec(tail);
    if (constructorMatch) {
      addMethodsForClasses(project, [constructorMatch[1]!], 'constructor', items, seen);
      return items;
    }
    const staticMatch = STATIC_CALL_RE.exec(tail);
    if (staticMatch) {
      addMethodsForClasses(project, [staticMatch[1]!], 'static', items, seen);
      return items;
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
      const types = callReceiverTypes(project, file, offset, tail, receiver);
      if (types.length === 0) return [];
      addMethodsForClasses(project, classesFromTypes(types), 'instance', items, seen);
      return items;
    }
    if (currentClass) {
      addMethodsForClasses(project, [currentClass], 'instance', items, seen);
    }
    return items;
  }
  return [];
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
