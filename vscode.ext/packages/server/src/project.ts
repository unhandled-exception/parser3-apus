import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import {
  CallParameter,
  CallSite,
  CstNode,
  ClassDeclaration,
  ClassReference,
  MethodDeclaration,
  OptionEntry,
  ParseResult,
  Range,
  StaticFieldOccurrence,
  VariableOccurrence,
  isTemplateFilePath,
  literalCallParameterValue,
  offsetToPosition,
  parse,
  templateClassNameForFile,
} from '@parser3-apus/parser';
import {
  NormalizedClass,
  NormalizedSnapshot,
  StaticFieldDefinition,
  StaticFieldType,
  findMethod as findCatalogMethod,
} from '@parser3-apus/catalog';
import {
  ForeachScope,
  ForeachVariableBinding,
  collectForeachScopes,
  findForeachDeclarationAt,
  findForeachVariableAt,
} from './foreach';
import {
  compareLocations,
  matchesAnyGlob,
  relativePathInside as relativePathInsideBase,
  CancellationCheck,
} from './util';
import { GitignoreMatcher } from './gitignore';
import { nonEmptyCallParameterRanges } from './call-parameters';

// Опции конструктора могут ссылаться на поля, выведенные на предыдущем
// проходе, поэтому пересчитываем их несколько раз до стабилизации.
const MAX_CONSTRUCTOR_OPTION_PASSES = 5;
const MAX_LOAD_PASSES = 20;
const INDEX_YIELD_EVERY = 10;
const METADATA_LITERAL_CALLS = new Set([
  'assignModule',
  'assignCommand',
  'addField',
  'addFields',
  'mixin',
  'render',
  'include',
  'import',
  'use',
  'assignVar',
  'assignVars',
  'defProperty',
  'defReadProperty',
  'defReadWriteProperty',
]);

function runStepsSync<T>(steps: Generator<void, T, void>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

async function runStepsAsync(
  steps: Generator<void, void, void>,
  isCancelled?: CancellationCheck,
): Promise<boolean> {
  for (;;) {
    if (isCancelled?.()) return false;
    const next = steps.next();
    if (next.done) return true;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
const PRIMITIVE_CONSTRUCTOR_CLASSES = new Set([
  'table',
  'array',
  'string',
  'int',
  'double',
  'bool',
  'file',
  'void',
]);
const CONTROL_FLOW_CALLS = new Set([
  'if',
  'ifdef',
  'ifndef',
  'foreach',
  'for',
  'while',
  'switch',
  'try',
]);
const MODEL_CHAIN_HIERARCHY_BASES = new Set([
  'pfModelModule',
  'pfModelTable',
  'pfModelChainMixin',
]);
const CLASS_DEF_LITERAL_RE =
  /^([^\s@:;=$^"'`{}()\[\]<>|?*,+&!%~]+\.p)@([^\s@:;=$^"'`{}()\[\]<>|?*,+&!%~]+)(?:::[^\s@:;=$^"'`{}()\[\]<>|?*,+&!%~]+)?$/iu;

export interface TextRangeLocation {
  uri: string;
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

export interface IndexedFile {
  path: string;
  uri: string;
  text: string;
  parse: ParseResult;
  external: boolean;
}

export type IncludeEdgeKind =
  | 'use-directive'
  | 'use-call'
  | 'template-base'
  | 'template-import'
  | 'template-import-call'
  | 'template-render'
  | 'template-include'
  | 'template-template';

export interface IncludeEdge {
  fromPath: string;
  fromUri: string;
  kind: IncludeEdgeKind;
  targetPath: string;
  targetUri: string;
  sourceRange: Range;
  rawPath: string;
}

export type TemplatePathKind =
  | 'base'
  | 'import'
  | 'render'
  | 'include'
  | 'import-call'
  | 'template';

export interface TemplatePathRef {
  file: IndexedFile;
  kind: TemplatePathKind;
  rawPath: string;
  path: string;
  pathRange: Range;
  functionName?: string;
  targetPath?: string;
}

export interface TemplateContextKey {
  file: IndexedFile;
  name: string;
  range: Range;
  hitRange: Range;
  targetPath?: string | undefined;
}

export interface TemplateRenderSite {
  file: IndexedFile;
  targetPath?: string;
  controllerClass?: string;
  keys: TemplateContextKey[];
}

export interface TemplateContextUsage {
  file: IndexedFile;
  name: string;
  range: Range;
  hitRange: Range;
  occurrence: VariableOccurrence;
}

/** Символ шаблона под курсором: путь, использование или ключ контекста. */
export type TemplateSymbolHit =
  | { kind: 'path-ref'; ref: TemplatePathRef }
  | { kind: 'context-usage'; usage: TemplateContextUsage }
  | { kind: 'context-key'; key: TemplateContextKey };

export interface ProjectMethodDeclaration {
  file: IndexedFile;
  method: MethodDeclaration;
}

export interface CompletionClassInfo {
  className: string;
  displayName: string;
  rank: number;
}

export interface ProjectClassDeclaration {
  file: IndexedFile;
  decl: ClassDeclaration;
}

export interface CallResolution {
  projectDeclarations: ProjectMethodDeclaration[];
  catalogClass?: string;
  catalogMethod?: string;
  catalogDefaultLibrary?: boolean;
  assumedInt?: boolean;
}

export interface ModuleClassDef {
  raw: string;
  range: Range;
  path?: string;
  pathRange?: Range;
  className: string;
  classNameRange?: Range;
  constructor?: string;
  targetPath?: string;
}

export interface ClassDefLiteral {
  file: IndexedFile;
  classDef: ModuleClassDef;
  targetFile: IndexedFile;
  declarations: ProjectClassDeclaration[];
}

export interface ChainModuleBinding {
  name: string;
  className: string;
  file: IndexedFile;
  range: Range;
  classDef?: ModuleClassDef;
}

export interface ChainPropertyTarget {
  className: string;
  binding: ChainModuleBinding;
}

interface LiteralOptionInjection {
  className: string;
  optionRanges: Range[];
}

export interface HashEntryInfo {
  name: string;
  file?: IndexedFile;
  range?: Range;
  valueTypes?: StaticValue[];
}

export type StaticValue =
  | { kind: 'class'; className: string }
  | { kind: 'hash'; entries?: HashEntryInfo[] }
  | { kind: 'primitive'; name: string };

/** Отбирает из статических значений только значения-классы. */
export function staticValueClasses(
  values: StaticValue[],
): Array<{ kind: 'class'; className: string }> {
  return values.filter(
    (value): value is { kind: 'class'; className: string } => value.kind === 'class',
  );
}

export interface ForeachBindingInfo {
  scope: ForeachScope;
  valueTypes: StaticValue[];
}

export interface ChainFieldTarget {
  className: string;
  fieldName: string;
}

export interface CatalogMethodRef {
  className: string;
  methodName: string;
}

export interface ExportedFieldBinding {
  file: IndexedFile;
  range: Range;
  className: string;
  fieldName: string;
  variableName?: string;
}

export function exportedFieldBindingKey(
  binding: Pick<ExportedFieldBinding, 'file' | 'range'>,
): string {
  return `${binding.file.path}|${binding.range.start}|${binding.range.end}`;
}

export function exportedFieldNameRange(binding: ExportedFieldBinding): Range {
  return {
    start: binding.range.end - binding.fieldName.length,
    end: binding.range.end,
  };
}

export interface ChainSegmentResolution {
  core: boolean;
  modules: ChainPropertyTarget[];
  getters: ProjectMethodDeclaration[];
  setters: ProjectMethodDeclaration[];
  exportedFields: ExportedFieldBinding[];
  fields: ChainFieldTarget[];
  unresolvedFields: ChainFieldTarget[];
  hashKeys: HashEntryInfo[];
  methods: ProjectMethodDeclaration[];
  catalogMethod?: CatalogMethodRef;
  explicit: boolean;
  explicitName?: string;
  types: StaticValue[];
}

export interface StaticFieldAssignment {
  file: IndexedFile;
  range: Range;
}

export interface StaticFieldTarget {
  /** Класс, в котором поле определено (или объявлено в каталоге). */
  className: string;
  fieldName: string;
  origin: 'project' | 'catalog';
  explicit: boolean;
  getters: ProjectMethodDeclaration[];
  setters: ProjectMethodDeclaration[];
  assignments: StaticFieldAssignment[];
  exportedFields: ExportedFieldBinding[];
  catalogField?: StaticFieldDefinition;
  catalogClass?: NormalizedClass;
  types: StaticValue[];
}

export interface StaticFieldOccurrenceHit {
  occurrence: StaticFieldOccurrence;
  part: 'class' | 'field' | 'property';
  segmentIndex?: number;
}

export function exportedFieldResolution(
  fields: ExportedFieldBinding[],
): ChainSegmentResolution {
  return {
    ...emptySegmentResolution(),
    exportedFields: fields,
  };
}

export function exportedFieldWinner(
  target: StaticFieldTarget | undefined,
): ExportedFieldBinding | undefined {
  if (target?.origin !== 'project' || target.explicit) return undefined;
  return target.exportedFields[0];
}

export function staticFieldPropertyResolution(
  target: StaticFieldTarget,
): ChainSegmentResolution {
  return {
    core: false,
    modules: [],
    getters: target.getters,
    setters: target.setters,
    exportedFields: [],
    fields: [],
    unresolvedFields: [],
    hashKeys: [],
    methods: [],
    explicit: true,
    explicitName: target.fieldName,
    types: target.types,
  };
}

export interface OrmFieldDeclaration {
  file: IndexedFile;
  className: string;
  name: string;
  range: Range;
}

interface CreateFieldOptionBinding {
  fieldName: string;
  paramIndex: number;
  optionKey: string;
}

type OptionTypeMap = Map<string, StaticValue[] | null>;
type ConstructorArgOptions = Map<number, OptionTypeMap | null>;
type PendingFieldTypeMap = Map<string, Map<string, StaticValue[] | null>>;

export function emptySegmentResolution(): ChainSegmentResolution {
  return {
    core: false,
    modules: [],
    getters: [],
    setters: [],
    exportedFields: [],
    fields: [],
    unresolvedFields: [],
    hashKeys: [],
    methods: [],
    explicit: false,
    types: [],
  };
}

function toUri(filePath: string): string {
  return pathToFileURL(filePath).href;
}

export function canonicalPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    // Отсутствующий файл наследует canonical-идентичность глубочайшего
    // существующего предка, чтобы новый файл под symlink-корнем сохранял
    // идентичность до и после сохранения.
  }
  let current = resolved;
  const tail: string[] = [];
  for (;;) {
    const parent = path.dirname(current);
    if (parent === current) return resolved;
    tail.unshift(path.basename(current));
    current = parent;
    try {
      return path.join(fs.realpathSync.native(current), ...tail);
    } catch {
      // Поднимаемся выше, пока не найдём существующего предка.
    }
  }
}

export function rangeToLsp(file: IndexedFile, range: Range): TextRangeLocation['range'] {
  return {
    start: offsetToPosition(file.text, range.start),
    end: offsetToPosition(file.text, range.end),
  };
}

export function locationAt(file: IndexedFile, range: Range): TextRangeLocation {
  return { uri: file.uri, range: rangeToLsp(file, range) };
}



interface ClassPathMutationInfo {
  entries: string[];
  hasDynamic: boolean;
}

const CLASS_PATH_TABLE_LINE_SPLIT_RE = /\r?\n/;

function isClassPathWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function firstClassPathCell(line: string): string {
  let end = 0;
  while (end < line.length && line[end] !== ' ' && line[end] !== '\t' && line[end] !== '\r') {
    end++;
  }
  return line.slice(0, end);
}

function classPathInfoFromTableBody(body: string): ClassPathMutationInfo {
  const entries: string[] = [];
  let hasDynamic = false;
  const lines = body.split(CLASS_PATH_TABLE_LINE_SPLIT_RE);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    const trimmedLine = line.trim();
    if (li === 0) {
      const firstCell = firstClassPathCell(trimmedLine);
      if (firstCell === 'path' || firstCell === 'class_path' || firstCell === 'column') continue;
    }
    if (!trimmedLine || trimmedLine.startsWith('#')) continue;
    const cell = firstClassPathCell(trimmedLine);
    if (!cell) continue;
    if (cell.includes('$') || cell.includes('^')) {
      hasDynamic = true;
      continue;
    }
    entries.push(cell);
  }
  return { entries, hasDynamic };
}

function classPathInfoFromLiteralContent(content: string): ClassPathMutationInfo {
  const trimmed = content.trim();
  if (!trimmed) return { entries: [], hasDynamic: false };
  if (trimmed.startsWith('^table::create')) {
    let i = '^table::create'.length;
    while (i < trimmed.length && isClassPathWhitespace(trimmed[i])) i++;
    if (trimmed[i] === '[') {
      let depth = 0;
      for (; i < trimmed.length; i++) {
        if (trimmed[i] === '[') depth++;
        else if (trimmed[i] === ']') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
      }
    }
    while (i < trimmed.length && isClassPathWhitespace(trimmed[i])) i++;
    if (trimmed[i] !== '{') return { entries: [], hasDynamic: true };
    const braceOpen = i;
    let depth = 0;
    let j = i;
    for (; j < trimmed.length; j++) {
      if (trimmed[j] === '^') {
        j++;
        continue;
      }
      if (trimmed[j] === '{') depth++;
      else if (trimmed[j] === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (j >= trimmed.length) return { entries: [], hasDynamic: true };
    return classPathInfoFromTableBody(trimmed.slice(braceOpen + 1, j));
  }
  if (
    trimmed.includes('$') ||
    trimmed.includes('^') ||
    trimmed.includes('{') ||
    trimmed.includes('}')
  ) {
    return { entries: [], hasDynamic: true };
  }
  return { entries: [trimmed], hasDynamic: false };
}

function extractClassPathMutationInfo(
  text: string,
  parsed: ParseResult,
): ClassPathMutationInfo {
  const events: Array<{ start: number; info: ClassPathMutationInfo }> = [];
  for (const call of parsed.symbols.calls) {
    if (call.methodName !== 'append' || call.callSyntax !== 'method') continue;
    const segments = call.receiverSegments;
    if (!segments || segments.length !== 1) continue;
    if (segments[0]!.replace(/^\$/, '') !== 'CLASS_PATH') continue;
    const entries: string[] = [];
    let hasDynamic = call.parameters.length === 0;
    for (const parameter of call.parameters) {
      const info = classPathInfoFromLiteralContent(
        text.slice(parameter.contentRange.start, parameter.contentRange.end),
      );
      entries.push(...info.entries);
      if (info.hasDynamic) hasDynamic = true;
    }
    events.push({ start: call.range.start, info: { entries, hasDynamic } });
  }
  for (const occurrence of parsed.symbols.variables) {
    if (
      occurrence.kind !== 'write' ||
      occurrence.rawName !== 'CLASS_PATH' ||
      occurrence.propertyChain.length !== 0
    ) {
      continue;
    }
    const construct = occurrence.node.children
      .map((child) => child.node)
      .find((node): node is CstNode => !!node && /Constructor$/.test(node.type));
    const info = construct
      ? classPathInfoFromLiteralContent(
          text.slice(construct.start + 1, Math.max(construct.start + 1, construct.end - 1)),
        )
      : { entries: [], hasDynamic: true };
    events.push({ start: occurrence.range.start, info });
  }
  events.sort((a, b) => a.start - b.start);
  const entries: string[] = [];
  let hasDynamic = false;
  for (const event of events) {
    entries.push(...event.info.entries);
    if (event.info.hasDynamic) hasDynamic = true;
  }
  return { entries, hasDynamic };
}

export function isRouterAssignCall(call: CallSite): boolean {
  return (
    call.callSyntax === 'method' &&
    call.methodName === 'assign' &&
    call.receiverSegments?.at(-1) === 'router'
  );
}

const DYNAMIC_LITERAL_TOKEN_KINDS = new Set([
  'variable',
  'property',
  'call-method',
  'call-receiver',
  'call-separator',
  'escape',
  'comment',
]);

export function isDynamicLiteralTokenKind(kind: string): boolean {
  return DYNAMIC_LITERAL_TOKEN_KINDS.has(kind);
}

interface LiteralTextSegment {
  start: number;
  end: number;
  text: string;
}

function literalTemplateSegment(
  file: IndexedFile,
  start: number,
  end: number,
): LiteralTextSegment | undefined {
  const text = file.text;
  let trimmedStart = start;
  let trimmedEnd = end;
  while (trimmedStart < trimmedEnd && /\s/.test(text[trimmedStart]!)) trimmedStart++;
  while (trimmedEnd > trimmedStart && /\s/.test(text[trimmedEnd - 1]!)) trimmedEnd--;
  if (trimmedEnd <= trimmedStart) return undefined;
  for (const token of file.parse.tokens) {
    if (token.start < trimmedStart || token.end > trimmedEnd) continue;
    if (isDynamicLiteralTokenKind(token.kind)) return undefined;
  }
  return {
    start: trimmedStart,
    end: trimmedEnd,
    text: text.slice(trimmedStart, trimmedEnd),
  };
}

interface TemplatePathSegment {
  path: string;
  rawPath: string;
  pathRange: Range;
  functionName?: string;
}

function parseTemplatePathSegment(
  file: IndexedFile,
  start: number,
  end: number,
  requirePt: boolean,
  parameter?: CallParameter,
): TemplatePathSegment | undefined {
  let literal: LiteralTextSegment | undefined;
  if (parameter) {
    const round = literalCallParameterValue(parameter);
    literal = round
      ? { start: round.range.start, end: round.range.end, text: round.text }
      : literalTemplateSegment(file, parameter.range.start, parameter.range.end);
  } else {
    literal = literalTemplateSegment(file, start, end);
  }
  if (!literal) return undefined;
  let path = literal.text;
  let functionName: string | undefined;
  const at = path.indexOf('@');
  if (at >= 0) {
    const fn = path.slice(at + 1).trim();
    if (fn) functionName = fn;
    path = path.slice(0, at);
    while (path.length > 0 && /\s/.test(path[path.length - 1]!)) path = path.slice(0, -1);
  }
  if (!path) return undefined;
  if (requirePt && !isTemplateFilePath(path)) return undefined;
  return {
    path,
    rawPath: literal.text,
    pathRange: { start: literal.start, end: literal.end },
    ...(functionName ? { functionName } : {}),
  };
}

/** Разбирает литеральный путь шаблона из первого параметра render/include. */
function parseCallTemplatePathArgument(
  file: IndexedFile,
  call: CallSite,
): { parsed: TemplatePathSegment; contextEntries: OptionEntry[] } | undefined {
  const first = call.parameters[0];
  if (!first) return undefined;
  const parsed = parseTemplatePathSegment(
    file,
    first.range.start,
    first.range.end,
    true,
    first,
  );
  if (!parsed) return undefined;
  const contextEntries = call.parameters
    .slice(1)
    .flatMap((parameter) => parameter.optionEntries ?? []);
  return { parsed, contextEntries };
}

function templateEdgeKind(kind: TemplatePathKind): IncludeEdgeKind {
  switch (kind) {
    case 'base':
      return 'template-base';
    case 'import':
      return 'template-import';
    case 'import-call':
      return 'template-import-call';
    case 'render':
      return 'template-render';
    case 'include':
      return 'template-include';
    case 'template':
      return 'template-template';
  }
}

function canonicalUriPath(uri: string): string | undefined {
  try {
    return canonicalPath(fileURLToPath(uri));
  } catch {
    return undefined;
  }
}

export class ProjectIndex {
  readonly root: string;
  private snapshot: NormalizedSnapshot;
  private files = new Map<string, IndexedFile>();
  private suffixIndex = new Map<string, Set<string>>();
  private parseCache = new Map<string, { text: string; parse: ParseResult }>();
  private overlays = new Map<string, { uri: string; text: string; parse: ParseResult }>();
  private indexConfigKey = '';
  private classPathSourcePaths = new Set<string>();
  private hasDynamicClassPathMutation = false;
  private stats = {
    filesParsed: 0,
    metadataRebuilds: 0,
    fullInitializations: 0,
    fileSymbolUpdates: 0,
  };
  private edges: IncludeEdge[] = [];
  private templateClassByFile = new Map<string, string>();
  private templateDisplayNameByClass = new Map<string, string>();
  private templateFileByClass = new Map<string, string>();
  private templatePathRefsByFile = new Map<string, TemplatePathRef[]>();
  private templateBaseByFile = new Map<string, string>();
  private templateImportsByFile = new Map<string, string[]>();
  private templateRuntimeImportsByFile = new Map<string, string[]>();
  private templateRenderSites: TemplateRenderSite[] = [];
  private templateContextUsagesByFile = new Map<string, TemplateContextUsage[]>();
  private templateControllerClassesByFile = new Map<string, string[]>();
  private templateDefaultsCache = new Map<
    string,
    { keys: TemplateContextKey[]; callMethods: Map<string, string> }
  >();
  private assignVarKeysByClass = new Map<string, TemplateContextKey[]>();
  private templateEffectiveMethodCache = new Map<string, ProjectMethodDeclaration[]>();
  private completionMethodNamesCache = new Map<string, string[]>();
  private templateContextNamesCache = new Map<string, string[]>();
  private classDeclsByName = new Map<string, ProjectClassDeclaration[]>();
  private methodsByClass = new Map<string, Map<string, ProjectMethodDeclaration[]>>();
  private baseByClass = new Map<string, string[]>();
  private chainClasses = new Set<string>();
  private modelChainClasses = new Set<string>();
  private coreDefinitions: Array<{ file: IndexedFile; range: Range }> = [];
  private moduleParentsByClass = new Map<string, Set<string>>();
  private mixinsByClass = new Map<string, Set<string>>();
  private modulesByClass = new Map<string, Map<string, ChainModuleBinding>>();
  private classDefLiterals: ClassDefLiteral[] = [];
  private classDefLiteralsByFile = new Map<string, ClassDefLiteral[]>();
  private exportedFieldsByClass = new Map<
    string,
    Map<string, { file: IndexedFile; range: Range; variableName?: string }>
  >();
  private exportedFieldDeclarationIndex = new Map<string, ExportedFieldBinding[]>();
  private exportedFieldDeclarationIndexReady = false;
  private fieldTypesByClass = new Map<string, Map<string, StaticValue[]>>();
  private staticAssignmentsByClass = new Map<string, Map<string, StaticFieldAssignment[]>>();
  private staticFieldTypesByClass = new Map<string, Map<string, StaticValue[]>>();
  private assignedFieldsByClass = new Map<string, Set<string>>();
  private declaredPropertyNamesByClass = new Map<string, Set<string>>();
  private dynamicPropertyClasses = new Set<string>();
  private knownMemberNamesCache = new Map<string, Set<string>>();
  private knownFieldNamesCache = new Map<string, Set<string>>();
  private knownStorageFieldNamesCache = new Map<string, Set<string>>();
  private globalFieldNames = new Set<string>();
  private foreachBindingsByFile = new Map<string, ForeachBindingInfo[]>();
  private assignedPropertyTypes = new Map<string, StaticValue[]>();
  private optionLiteralTrueKeys = new WeakMap<OptionTypeMap, Set<string>>();
  private aliasInferenceStack = new Set<string>();
  private createFieldBindingsByMethod = new Map<string, CreateFieldOptionBinding[]>();
  private constructorOptionFieldTypes = new Map<string, Map<string, StaticValue[]>>();
  private constructorOptionUnknownFields = new Map<string, Set<string>>();
  private constructorManagedFieldsByClass = new Map<string, Set<string>>();
  private methodReturnTypesCache = new Map<string, StaticValue[]>();
  private methodReturnInferenceStack = new Set<string>();
  private localStaticTypesCache = new Map<string, StaticValue[]>();
  private ormFields: OrmFieldDeclaration[] = [];
  private ormFieldNamesByClass = new Map<string, Set<string>>();
  private hashKeyDeclarationsByFile = new Map<string, HashEntryInfo[]>();
  private variableClassTypes = new Map<string, Set<string>>();
  private documentRoot: string;
  private classPath: string[];
  private hasCustomUse = false;
  private initialized = false;
  private metadataGeneration = 0;
  private gitignore: GitignoreMatcher;
  private visibleFilesCache: IndexedFile[] | undefined;
  private ormFieldDeclarationsCache: OrmFieldDeclaration[] | undefined;

  private invalidateDerivedCaches(): void {
    this.visibleFilesCache = undefined;
    this.ormFieldDeclarationsCache = undefined;
    this.completionMethodNamesCache.clear();
    this.templateContextNamesCache.clear();
  }

  constructor(root: string, snapshot: NormalizedSnapshot) {
    this.root = canonicalPath(root);
    this.snapshot = snapshot;
    this.documentRoot = path.resolve(this.root, snapshot.project.documentRoot ?? '.');
    this.classPath = [];
    this.gitignore = this.createGitignore(snapshot);
  }

  private createGitignore(snapshot: NormalizedSnapshot = this.snapshot): GitignoreMatcher {
    return new GitignoreMatcher(this.root, snapshot.project.useGitignore !== false);
  }

  private isSkippedName(name: string): boolean {
    return name === '.git' || name === 'node_modules' || name === '.parser3-apus';
  }

  private *walkProjectSteps(
    dir: string,
    includeIgnored: boolean,
    onEntry: (fullPath: string, entry: fs.Dirent) => void,
    state: { visited: number } = { visited: 0 },
  ): Generator<void, void, void> {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      if (++state.visited % INDEX_YIELD_EVERY === 0) yield;
      if (this.isSkippedName(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!includeIgnored && this.isIgnoredPath(full, true)) continue;
        onEntry(full, entry);
        yield* this.walkProjectSteps(full, includeIgnored, onEntry, state);
      } else {
        if (!includeIgnored && this.isIgnoredPath(full, false)) continue;
        onEntry(full, entry);
      }
    }
  }

  private indexSuffixPath(filePath: string): void {
    const parts = filePath.split(path.sep).join('/').split('/');
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      const suffix = parts.slice(i).join('/');
      let paths = this.suffixIndex.get(suffix);
      if (!paths) {
        paths = new Set();
        this.suffixIndex.set(suffix, paths);
      }
      paths.add(filePath);
    }
  }

  private removeSuffixPath(filePath: string): void {
    const parts = filePath.split(path.sep).join('/').split('/');
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      const suffix = parts.slice(i).join('/');
      const paths = this.suffixIndex.get(suffix);
      if (!paths) continue;
      paths.delete(filePath);
      if (paths.size === 0) this.suffixIndex.delete(suffix);
    }
  }

  private rebuildBaseByClass(): void {
    this.metadataGeneration++;
    this.completionMethodNamesCache.clear();
    this.templateContextNamesCache.clear();
    this.baseByClass.clear();
    for (const list of this.classDeclsByName.values()) {
      for (const declaration of list) {
        if (!declaration.decl.baseName) continue;
        const bases = this.baseByClass.get(declaration.decl.name) ?? [];
        if (!bases.includes(declaration.decl.baseName)) {
          bases.push(declaration.decl.baseName);
        }
        this.baseByClass.set(declaration.decl.name, bases);
      }
    }
  }

  private removeCoreSymbolsForFile(filePath: string, parsed: ParseResult): void {
    for (const decl of parsed.symbols.classes) {
      const list = this.classDeclsByName.get(decl.name);
      if (!list) continue;
      const filtered = list.filter((entry) => entry.file.path !== filePath);
      if (filtered.length === 0) this.classDeclsByName.delete(decl.name);
      else this.classDeclsByName.set(decl.name, filtered);
    }
    for (const method of parsed.symbols.methods) {
      const byMethod = this.methodsByClass.get(method.className);
      if (!byMethod) continue;
      const list = byMethod.get(method.name);
      if (!list) continue;
      const filtered = list.filter((entry) => entry.file.path !== filePath);
      if (filtered.length === 0) byMethod.delete(method.name);
      else byMethod.set(method.name, filtered);
      if (byMethod.size === 0) this.methodsByClass.delete(method.className);
    }
  }

  private addCoreSymbolsForFile(file: IndexedFile): void {
    for (const decl of file.parse.symbols.classes) {
      const list = this.classDeclsByName.get(decl.name) ?? [];
      list.push({ file, decl });
      this.classDeclsByName.set(decl.name, list);
    }
    for (const method of file.parse.symbols.methods) {
      let byMethod = this.methodsByClass.get(method.className);
      if (!byMethod) {
        byMethod = new Map();
        this.methodsByClass.set(method.className, byMethod);
      }
      const list = byMethod.get(method.name) ?? [];
      list.push({ file, method });
      byMethod.set(method.name, list);
    }
  }

  private updateCoreSymbolsForFile(
    filePath: string,
    previousParse: ParseResult | undefined,
    nextFile: IndexedFile | undefined,
  ): void {
    if (previousParse) this.removeCoreSymbolsForFile(filePath, previousParse);
    if (nextFile) this.addCoreSymbolsForFile(nextFile);
    for (const list of this.classDeclsByName.values()) {
      list.sort((a, b) =>
        compareLocations(
          locationAt(a.file, a.decl.nameRange),
          locationAt(b.file, b.decl.nameRange),
        ),
      );
    }
    for (const byMethod of this.methodsByClass.values()) {
      for (const list of byMethod.values()) {
        list.sort((a, b) =>
          compareLocations(
            locationAt(a.file, a.method.nameRange),
            locationAt(b.file, b.method.nameRange),
          ),
        );
      }
    }
    this.rebuildBaseByClass();
    this.templateEffectiveMethodCache.clear();
    this.stats.fileSymbolUpdates++;
  }

  private removeIndexedFile(filePath: string): boolean {
    const existing = this.files.get(filePath);
    if (existing) {
      this.updateCoreSymbolsForFile(filePath, existing.parse, undefined);
    }
    const removed = this.files.delete(filePath);
    this.invalidateDerivedCaches();
    this.removeSuffixPath(filePath);
    this.parseCache.delete(filePath);
    this.edges = this.edges.filter(
      (edge) => edge.fromPath !== filePath && edge.targetPath !== filePath,
    );
    return removed;
  }

  private getOrLoadIgnoredFile(filePath: string): IndexedFile | undefined {
    const existing = this.files.get(filePath);
    if (existing) return existing;
    if (!this.isIgnoredPath(filePath)) return undefined;
    return this.loadFile(filePath, true);
  }

  getSnapshot(): NormalizedSnapshot {
    return this.snapshot;
  }

  getMetadataGeneration(): number {
    return this.metadataGeneration;
  }

  getStats(): {
    filesParsed: number;
    metadataRebuilds: number;
    fullInitializations: number;
    fileSymbolUpdates: number;
  } {
    return { ...this.stats };
  }

  needsFullReloadForPath(filePath: string): boolean {
    const canonical = canonicalPath(filePath);
    return (
      path.basename(canonical).toLowerCase() === 'auto.p' ||
      this.classPathSourcePaths.has(canonical)
    );
  }

  private fileHasClassPathMutation(file: { text: string; parse: ParseResult }): boolean {
    if (!file.text.includes('CLASS_PATH')) return false;
    const mutation = extractClassPathMutationInfo(file.text, file.parse);
    return mutation.entries.length > 0 || mutation.hasDynamic;
  }

  private allowsSuffixClassPathFallback(): boolean {
    return !this.hasDynamicClassPathMutation;
  }

  private projectConfigKey(snapshot: NormalizedSnapshot, docRoot: string): string {
    return JSON.stringify([
      docRoot,
      snapshot.project.classPathRoots ?? [],
      snapshot.project.include ?? [],
      snapshot.project.exclude ?? [],
      snapshot.project.useGitignore !== false,
    ]);
  }

  updateSnapshot(snapshot: NormalizedSnapshot): void {
    this.snapshot = snapshot;
    // Изменения каталога не переразбирают CST: initialize() переиспользует
    // результаты разбора из кеша для неизменённого текста файлов, включая
    // смену document root или CLASS_PATH в project-настройках. Перезагрузка
    // только SQL/классов каталога вообще не читает диск и не парсит auto.p/config.
    const newDocRoot = path.resolve(this.root, snapshot.project.documentRoot ?? '.');
    const newConfigKey = this.projectConfigKey(snapshot, newDocRoot);
    if (!this.initialized || newConfigKey !== this.indexConfigKey) {
      this.initialize();
    }
  }

  async updateSnapshotAsync(
    snapshot: NormalizedSnapshot,
    isCancelled?: CancellationCheck,
  ): Promise<void> {
    this.snapshot = snapshot;
    const newDocRoot = path.resolve(this.root, snapshot.project.documentRoot ?? '.');
    const newConfigKey = this.projectConfigKey(snapshot, newDocRoot);
    if (!this.initialized || newConfigKey !== this.indexConfigKey) {
      await this.initializeAsync(isCancelled);
    }
  }

  initialize(): void {
    runStepsSync(this.initializeSteps());
  }

  async initializeAsync(isCancelled?: CancellationCheck): Promise<void> {
    if (!(await runStepsAsync(this.initializeSteps(), isCancelled))) {
      this.initialized = false;
    }
  }

  private *initializeSteps(): Generator<void, void, void> {
    this.stats.fullInitializations++;
    this.initialized = false;
    this.files.clear();
    this.suffixIndex.clear();
    this.edges = [];
    this.templateClassByFile.clear();
    this.templateDisplayNameByClass.clear();
    this.templateFileByClass.clear();
    this.templatePathRefsByFile.clear();
    this.templateBaseByFile.clear();
    this.templateImportsByFile.clear();
    this.templateRuntimeImportsByFile.clear();
    this.templateRenderSites = [];
    this.templateContextUsagesByFile.clear();
    this.templateControllerClassesByFile.clear();
    this.templateDefaultsCache.clear();
    this.assignVarKeysByClass.clear();
    this.templateEffectiveMethodCache.clear();
    this.gitignore = this.createGitignore();
    this.invalidateDerivedCaches();
    this.classDefLiterals = [];
    this.classDefLiteralsByFile.clear();
    this.classDeclsByName.clear();
    this.methodsByClass.clear();
    this.baseByClass.clear();
    this.documentRoot = path.resolve(this.root, this.snapshot.project.documentRoot ?? '.');
    this.classPath = [];
    this.classPathSourcePaths = new Set();
    this.hasDynamicClassPathMutation = false;
    this.indexConfigKey = this.projectConfigKey(this.snapshot, this.documentRoot);
    this.hasCustomUse = false;
    const settings = this.snapshot.project;
    const include = settings.include ?? [];
    const exclude = settings.exclude ?? [];
    const candidates: string[] = [];
    yield* this.walkProjectSteps(this.root, true, (full, entry) => {
      if (entry.isDirectory()) return;
      if (!entry.isFile() && !entry.isSymbolicLink()) return;
      if (!/\.(p|pt)$/i.test(entry.name)) return;
      if (this.isIgnoredPath(full, false)) {
        this.indexSuffixPath(canonicalPath(full));
        return;
      }
      if (include.length > 0 && !matchesAnyGlob(full, include, this.root)) return;
      if (exclude.length > 0 && matchesAnyGlob(full, exclude, this.root)) return;
      candidates.push(full);
    });
    for (let i = 0; i < candidates.length; i++) {
      if (i > 0 && i % INDEX_YIELD_EVERY === 0) yield;
      const file = candidates[i]!;
      if (this.overlays.has(canonicalPath(file))) continue;
      this.loadFile(file, false);
    }
    // Повторно применяем unsaved-оверлеи открытых документов, не трогая копию на диске.
    let overlayIndex = 0;
    for (const [filePath, overlay] of this.overlays) {
      if (++overlayIndex % INDEX_YIELD_EVERY === 0) yield;
      const existing = this.files.get(filePath);
      if (!existing && this.isIgnoredPath(filePath)) continue;
      const file: IndexedFile = existing ?? {
        path: filePath,
        uri: overlay.uri,
        text: overlay.text,
        parse: overlay.parse,
        external: false,
      };
      file.uri = overlay.uri;
      file.text = overlay.text;
      file.parse = overlay.parse;
      this.files.set(filePath, file);
      this.invalidateDerivedCaches();
      this.indexSuffixPath(filePath);
      this.parseCache.set(filePath, { text: overlay.text, parse: overlay.parse });
    }
    this.classPath = yield* this.computeClassPathSteps(this.documentRoot);
    // Определяем пользовательские перехваты MAIN:use/@autouse до разрешения включений.
    this.hasCustomUse = yield* this.computeCustomUseSteps();
    // Разрешаем включения итеративно, пока не появятся новые достижимые файлы.
    yield* this.resolveAllLinksSteps();
    // Дедуплицируем рёбра по sourceRange+kind+target.
    const seenEdges = new Set<string>();
    const dedupedEdges: IncludeEdge[] = [];
    for (let i = 0; i < this.edges.length; i++) {
      if (i > 0 && i % INDEX_YIELD_EVERY === 0) yield;
      const edge = this.edges[i]!;
      const key = `${edge.fromPath}|${edge.kind}|${edge.sourceRange.start}|${edge.sourceRange.end}|${edge.targetPath}`;
      if (seenEdges.has(key)) continue;
      seenEdges.add(key);
      dedupedEdges.push(edge);
    }
    this.edges = dedupedEdges;
    yield* this.rebuildSymbolsSteps();
    this.initialized = true;
  }

  private *resolveAllLinksSteps(): Generator<void, void, void> {
    let iterations = 0;
    while (iterations++ < MAX_LOAD_PASSES) {
      const filesBefore = this.files.size;
      const indexedFiles = [...this.files.values()];
      for (let i = 0; i < indexedFiles.length; i++) {
        if (i > 0 && i % INDEX_YIELD_EVERY === 0) yield;
        const file = indexedFiles[i]!;
        this.resolveIncludesForFile(file);
        this.resolveTemplateEdgesForFile(file);
      }
      if (this.files.size === filesBefore) break;
    }
  }

  private *computeClassPathSteps(
    documentRoot: string = this.documentRoot,
  ): Generator<void, string[], void> {
    this.hasDynamicClassPathMutation = false;
    if (this.snapshot.project.classPathRoots && this.snapshot.project.classPathRoots.length > 0) {
      this.classPathSourcePaths = new Set();
      return this.snapshot.project.classPathRoots.map((entry) => {
        const normalized = entry.replace(/\\/g, '/');
        if (normalized.startsWith('/')) {
          return path.join(documentRoot, normalized);
        }
        return path.resolve(documentRoot, normalized);
      });
    }
    const collected = yield* this.collectClassPathEntriesSteps(documentRoot);
    this.classPathSourcePaths = collected.sourcePaths;
    this.hasDynamicClassPathMutation = collected.hasDynamic;
    return collected.entries.map(({ entry, base }) => {
      const normalized = entry.replace(/\\/g, '/');
      if (normalized.startsWith('/')) {
        return path.join(documentRoot, normalized);
      }
      return path.resolve(base, normalized);
    });
  }

  private *collectClassPathEntriesSteps(
    documentRoot: string,
  ): Generator<
    void,
    {
      entries: Array<{ entry: string; base: string }>;
      hasDynamic: boolean;
      sourcePaths: Set<string>;
    },
    void
  > {
    // Собираем файлы цепочки auto.p (сначала корень, затем более глубокие auto.p)
    // и идём по литеральным включениям @USE/^use из auto.p к config-файлам,
    // которые могут содержать литералы $CLASS_PATH в @conf/@auto.
    const autoFiles = new Set<string>();
    const collectAuto = (full: string, entry: fs.Dirent): void => {
      if (entry.isFile() && entry.name === 'auto.p') autoFiles.add(canonicalPath(full));
    };
    yield* this.walkProjectSteps(documentRoot, false, collectAuto);
    if (this.root !== documentRoot) {
      yield* this.walkProjectSteps(this.root, false, collectAuto);
    }
    const sortedAutoFiles = [...autoFiles].sort((a, b) => {
      const depth = (p: string) => p.split(path.sep).length;
      if (depth(a) !== depth(b)) return depth(a) - depth(b);
      return a < b ? -1 : 1;
    });
    const seen = new Set<string>();
    const legacyPaths = new Set<string>();
    const entries: Array<{ entry: string; base: string }> = [];
    const sourcePaths = new Set<string>();
    let hasDynamic = false;
    let guard = 0;
    const visit = (source: string): void => {
      if (seen.has(source) || guard++ > 100) return;
      seen.add(source);
      const canonical = canonicalPath(source);
      const overlay = this.overlays.get(canonical);
      let text: string;
      let parsed: ParseResult;
      if (overlay) {
        text = overlay.text;
        parsed = overlay.parse;
      } else {
        try {
          text = fs.readFileSync(canonical, 'utf8');
        } catch {
          return;
        }
        parsed = this.parseCached(canonical, text);
      }
      sourcePaths.add(canonical);
      legacyPaths.add(canonical);
      const mutation = extractClassPathMutationInfo(text, parsed);
      if (mutation.hasDynamic) hasDynamic = true;
      for (const entry of mutation.entries) entries.push({ entry, base: documentRoot });
      // Идём по статическим включениям из auto.p/config-файлов к config-файлам.
      const follow = (rawPath: string): void => {
        const normalized = rawPath.replace(/\\/g, '/');
        let candidate: string | undefined;
        if (normalized.startsWith('/')) {
          const target = path.join(documentRoot, normalized);
          if (fs.existsSync(target)) candidate = canonicalPath(target);
        } else {
          const target = path.resolve(path.dirname(source), normalized);
          if (fs.existsSync(target)) candidate = canonicalPath(target);
        }
        if (candidate) visit(candidate);
      };
      for (const directive of parsed.symbols.useDirectives) follow(directive.path);
      for (const useCall of parsed.symbols.useCalls) {
        if (useCall.literal && useCall.path && useCall.originLiteral) follow(useCall.path);
      }
    };
    for (const autoFile of sortedAutoFiles) {
      visit(autoFile);
      yield;
    }
    const projectFiles = [...this.files.values()].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
    for (let index = 0; index < projectFiles.length; index++) {
      if (index > 0 && index % INDEX_YIELD_EVERY === 0) yield;
      const file = projectFiles[index]!;
      if (file.external || legacyPaths.has(file.path)) continue;
      if (!file.text.includes('CLASS_PATH')) continue;
      const mutation = extractClassPathMutationInfo(file.text, file.parse);
      if (mutation.entries.length === 0 && !mutation.hasDynamic) continue;
      sourcePaths.add(file.path);
      if (mutation.hasDynamic) hasDynamic = true;
      const base = path.dirname(file.path);
      for (const entry of mutation.entries) entries.push({ entry, base });
    }
    return { entries, hasDynamic, sourcePaths };
  }

  private parseCached(filePath: string, text: string): ParseResult {
    const cached = this.parseCache.get(filePath);
    if (cached && cached.text === text) return cached.parse;
    const parsed = parse(text, { file: filePath });
    this.stats.filesParsed++;
    this.parseCache.set(filePath, { text, parse: parsed });
    return parsed;
  }

  private loadFile(filePath: string, external: boolean): IndexedFile | undefined {
    const canonical = canonicalPath(filePath);
    const existing = this.files.get(canonical);
    if (existing) {
      if (!external) existing.external = false;
      return existing;
    }
    const overlay = this.isIgnoredPath(canonical) ? this.overlays.get(canonical) : undefined;
    let text: string;
    let parsed: ParseResult;
    if (overlay) {
      text = overlay.text;
      parsed = overlay.parse;
      this.parseCache.set(canonical, { text, parse: parsed });
    } else {
      try {
        text = fs.readFileSync(canonical, 'utf8');
      } catch {
        return undefined;
      }
      parsed = this.parseCached(canonical, text);
    }
    const file: IndexedFile = {
      path: canonical,
      uri: overlay?.uri ?? toUri(canonical),
      text,
      parse: parsed,
      external,
    };
    this.files.set(canonical, file);
    this.invalidateDerivedCaches();
    this.indexSuffixPath(canonical);
    return file;
  }

  private resolveIncludePathDirect(
    originFile: string,
    rawPath: string,
  ): string | undefined {
    if (!rawPath) return undefined;
    let p = rawPath.replace(/\\/g, '/');
    // URI-схемы
    const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(p);
    if (scheme) {
      const name = scheme[1].toLowerCase();
      if (name !== 'file') return undefined;
      try {
        const fsPath = fileURLToPath(p);
        if (fs.existsSync(fsPath)) return canonicalPath(fsPath);
      } catch {
        return undefined;
      }
      return undefined;
    }
    if (p.startsWith('/')) {
      const candidate = path.join(this.documentRoot, p);
      if (fs.existsSync(candidate)) return canonicalPath(candidate);
      return undefined;
    }
    if (/^[A-Za-z]:\//.test(p)) {
      if (fs.existsSync(p)) return canonicalPath(p);
      return undefined;
    }
    const originDir = path.dirname(originFile);
    const relative = path.resolve(originDir, p);
    if (fs.existsSync(relative)) return canonicalPath(relative);
    for (let i = this.classPath.length - 1; i >= 0; i--) {
      const base = this.classPath[i];
      const candidate = path.resolve(base, p);
      if (fs.existsSync(candidate)) return canonicalPath(candidate);
    }
    return undefined;
  }

  private findFilesBySuffix(rawPath: string): string[] {
    let p = rawPath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
    p = path.posix.normalize(p);
    if (!p || p === '.' || p.startsWith('..')) return [];
    return [...(this.suffixIndex.get(p) ?? [])].sort();
  }

  resolvePathCandidates(originFile: string, rawPath: string): string[] {
    if (this.hasCustomUse) return [];
    const direct = this.resolveIncludePathDirect(originFile, rawPath);
    if (direct) return [direct];
    if (!this.allowsSuffixClassPathFallback()) return [];
    return this.findFilesBySuffix(rawPath);
  }

  private resolveIncludePath(originFile: string, rawPath: string): string | undefined {
    const direct = this.resolveIncludePathDirect(originFile, rawPath);
    if (direct) return direct;
    if (!this.allowsSuffixClassPathFallback()) return undefined;
    const candidates = this.findFilesBySuffix(rawPath);
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  private resolveIncludesForFile(file: IndexedFile): void {
    const addEdge = (
      kind: 'use-directive' | 'use-call',
      sourceRange: Range,
      rawPath: string,
      targetPath: string,
    ): void => {
      const targetFile = this.loadFile(targetPath, true);
      if (!targetFile) return;
      const exists = this.edges.some(
        (e) =>
          e.fromPath === file.path &&
          e.kind === kind &&
          e.sourceRange.start === sourceRange.start &&
          e.sourceRange.end === sourceRange.end,
      );
      if (!exists) {
        this.edges.push({
          fromPath: file.path,
          fromUri: file.uri,
          kind,
          targetPath: targetFile.path,
          targetUri: targetFile.uri,
          sourceRange,
          rawPath,
        });
      }
    };
    if (!this.hasCustomUse) {
      for (const directive of file.parse.symbols.useDirectives) {
        const target = this.resolveIncludePath(file.path, directive.path);
        if (target) addEdge('use-directive', directive.pathRange, directive.path, target);
      }
      for (const useCall of file.parse.symbols.useCalls) {
        if (this.isDynamicOffset(file, useCall.callSite.range.start)) continue;
        if (!useCall.literal || useCall.path === undefined || !useCall.pathRange) continue;
        if (!useCall.originLiteral) continue;
        let originFile = file.path;
        if (useCall.originPath !== undefined) {
          const resolvedOrigin = this.resolveIncludePath(file.path, useCall.originPath);
          // $.origin может указывать на ещё не существующий файл; по возможности
          // разрешаем лексически.
          if (resolvedOrigin) originFile = resolvedOrigin;
          else {
            let op = useCall.originPath.replace(/\\/g, '/');
            if (op.startsWith('/')) originFile = path.join(this.documentRoot, op);
            else originFile = path.resolve(path.dirname(file.path), op);
          }
        }
        const target = this.resolveIncludePath(originFile, useCall.path);
        if (target) addEdge('use-call', useCall.pathRange, useCall.path, target);
      }
    }
  }

  private isTemplateFile(file: IndexedFile): boolean {
    return file.parse.isTemplate || isTemplateFilePath(file.path);
  }

  private templateAncestorRoots(originFile: string): string[] {
    const roots: string[] = [];
    let dir = path.dirname(originFile);
    const root = this.root;
    while (true) {
      const relative = path.relative(root, dir);
      if (relative.startsWith('..') || path.isAbsolute(relative)) break;
      roots.push(dir);
      if (dir === root) break;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return roots;
  }

  resolveTemplatePath(originFile: string, rawPath: string): string | undefined {
    if (!rawPath) return undefined;
    let p = rawPath.trim().replace(/\\/g, '/');
    if (!p) return undefined;
    let relativeOnly = false;
    let rootOnly = false;
    if (p.startsWith('./')) {
      relativeOnly = true;
      p = p.slice(2);
    } else if (p.startsWith('/')) {
      rootOnly = true;
      p = p.replace(/^\/+/, '');
    }
    if (!p) return undefined;

    const existingFile = (candidate: string): string | undefined => {
      try {
        if (fs.statSync(candidate).isFile()) return canonicalPath(candidate);
      } catch {
        // файла нет
      }
      return undefined;
    };
    const collectMatches = (bases: string[]): Set<string> => {
      const matches = new Set<string>();
      for (const base of bases) {
        const candidate = existingFile(path.resolve(base, p));
        if (candidate) matches.add(candidate);
      }
      return matches;
    };
    const originDir = path.dirname(originFile);
    if (!rootOnly) {
      const relative = existingFile(path.resolve(originDir, p));
      if (relative) return relative;
      if (relativeOnly) return undefined;
    }
    const bases = [...new Set([this.root, this.documentRoot, ...this.classPath])];
    const rootMatches = collectMatches(bases);
    if (rootMatches.size > 1) return undefined;
    if (rootMatches.size === 1) return [...rootMatches][0];
    if (rootOnly) {
      const ancestorMatches = collectMatches(this.templateAncestorRoots(originFile));
      return ancestorMatches.size === 1 ? [...ancestorMatches][0] : undefined;
    }
    const ancestorMatches = collectMatches(this.templateAncestorRoots(originFile));
    if (ancestorMatches.size > 1) return undefined;
    if (ancestorMatches.size === 1) return [...ancestorMatches][0];
    if (!this.allowsSuffixClassPathFallback()) return undefined;
    const suffixMatches = this.findFilesBySuffix(p);
    return suffixMatches.length === 1 ? suffixMatches[0] : undefined;
  }

  private collectTemplatePathRefs(file: IndexedFile): TemplatePathRef[] {
    const refs: TemplatePathRef[] = [];
    for (const directive of file.parse.symbols.templateDirectives) {
      if (!directive.path) continue;
      const pathValue = directive.path;
      refs.push({
        file,
        kind: directive.kind,
        rawPath: pathValue,
        path: pathValue,
        pathRange: directive.pathRange,
      });
    }
    const walkEntries = (entries: OptionEntry[] | undefined): void => {
      if (!entries) return;
      for (const entry of entries) {
        if (entry.key === 'template') {
          const parsed = parseTemplatePathSegment(
            file,
            entry.valueContentRange.start,
            entry.valueContentRange.end,
            true,
          );
          if (parsed) {
            refs.push({
              file,
              kind: 'template',
              rawPath: parsed.rawPath,
              path: parsed.path,
              pathRange: parsed.pathRange,
              ...(parsed.functionName ? { functionName: parsed.functionName } : {}),
            });
          }
        }
        if (entry.entries) walkEntries(entry.entries);
      }
    };
    for (const call of file.parse.symbols.calls) {
      if (
        call.methodName === 'render' ||
        call.methodName === 'include' ||
        (call.methodName === 'import' && this.isTemplateFile(file))
      ) {
        if (this.isDynamicOffset(file, call.range.start)) continue;
        const templateArgument = parseCallTemplatePathArgument(file, call);
        if (templateArgument) {
          const { parsed } = templateArgument;
          refs.push({
            file,
            kind:
              call.methodName === 'render'
                ? 'render'
                : call.methodName === 'include'
                  ? 'include'
                  : 'import-call',
            rawPath: parsed.rawPath,
            path: parsed.path,
            pathRange: parsed.pathRange,
            ...(parsed.functionName ? { functionName: parsed.functionName } : {}),
          });
        }
      }
      for (const arg of call.arguments) walkEntries(arg.optionEntries);
    }
    const seen = new Set(
      refs.map((ref) => `${ref.kind}:${ref.pathRange.start}:${ref.pathRange.end}`),
    );
    for (const occurrence of file.parse.symbols.variables) {
      if (occurrence.kind !== 'write') continue;
      if (occurrence.rawName !== 'self') continue;
      if (occurrence.propertyChain[0] !== 'template') continue;
      const construct = occurrence.node.children
        .map((child) => child.node)
        .find((child): child is CstNode => child?.type === 'SquareConstructor');
      if (!construct) continue;
      const parsed = parseTemplatePathSegment(
        file,
        construct.start + 1,
        Math.max(construct.start + 1, construct.end - 1),
        true,
      );
      if (!parsed) continue;
      const key = `template:${parsed.pathRange.start}:${parsed.pathRange.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({
        file,
        kind: 'template',
        rawPath: parsed.rawPath,
        path: parsed.path,
        pathRange: parsed.pathRange,
        ...(parsed.functionName ? { functionName: parsed.functionName } : {}),
      });
    }
    return refs;
  }

  private resolveTemplateEdgesForFile(file: IndexedFile): void {
    for (const ref of this.collectTemplatePathRefs(file)) {
      if (this.isDynamicOffset(file, ref.pathRange.start)) continue;
      const targetPath = this.resolveTemplatePath(file.path, ref.path);
      if (!targetPath) continue;
      const targetFile = this.loadFile(targetPath, true);
      if (!targetFile) continue;
      const kind = templateEdgeKind(ref.kind);
      const exists = this.edges.some(
        (e) =>
          e.fromPath === file.path &&
          e.kind === kind &&
          e.sourceRange.start === ref.pathRange.start &&
          e.sourceRange.end === ref.pathRange.end &&
          e.targetPath === targetFile.path,
      );
      if (!exists) {
        this.edges.push({
          fromPath: file.path,
          fromUri: file.uri,
          kind,
          targetPath: targetFile.path,
          targetUri: targetFile.uri,
          sourceRange: ref.pathRange,
          rawPath: ref.path,
        });
      }
    }
  }

  private *rebuildTemplateMetadata(sortedFiles: IndexedFile[]): Generator<void, void, void> {
    this.templateClassByFile.clear();
    this.templateDisplayNameByClass.clear();
    this.templateFileByClass.clear();
    this.templatePathRefsByFile.clear();
    this.templateBaseByFile.clear();
    this.templateImportsByFile.clear();
    this.templateRuntimeImportsByFile.clear();
    this.templateRenderSites = [];
    this.templateContextUsagesByFile.clear();
    this.templateControllerClassesByFile.clear();
    this.templateDefaultsCache.clear();
    this.assignVarKeysByClass.clear();
    this.templateEffectiveMethodCache.clear();
    this.completionMethodNamesCache.clear();
    this.templateContextNamesCache.clear();

    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const file = sortedFiles[fileIndex]!;
      if (!this.isTemplateFile(file)) continue;
      const className = templateClassNameForFile(file.path);
      this.registerTemplateClass(file.path, className);
    }

    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      this.updateTemplatePathRefsForFile(sortedFiles[fileIndex]!);
    }

    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const file = sortedFiles[fileIndex]!;
      if (!this.isTemplateFile(file)) continue;
      this.templateContextUsagesByFile.set(
        file.path,
        this.collectTemplateContextUsages(file),
      );
    }

    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const file = sortedFiles[fileIndex]!;
      if (this.isTemplateFile(file)) continue;
      this.collectAssignVarKeys(file);
    }

    this.templateRenderSites = [];
    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const file = sortedFiles[fileIndex]!;
      this.templateRenderSites.push(...this.collectTemplateRenderSites(file));
    }
    this.rebuildTemplateControllerClasses();
  }

  private collectAssignVarKeys(file: IndexedFile): void {
    for (const call of file.parse.symbols.calls) {
      if (call.methodName !== 'assignVar' && call.methodName !== 'assignVars') continue;
      if (this.isDynamicOffset(file, call.range.start)) continue;
      const receiver = call.receiverSegments;
      const receiverOk =
        call.callSyntax === 'main' ||
        (receiver?.length === 1 &&
          ['self', '$self', 'this', '$this'].includes(receiver[0]!));
      if (!receiverOk) continue;
      const first = call.parameters[0];
      if (!first) continue;
      const method = call.enclosingMethod ?? file.parse.enclosingMethod(call.range.start);
      const className = method?.className ?? this.classNameAtParse(file, call.range.start);
      if (!className) continue;
      let list = this.assignVarKeysByClass.get(className);
      if (!list) {
        list = [];
        this.assignVarKeysByClass.set(className, list);
      }
      if (call.methodName === 'assignVars') {
        for (const entry of call.parameters.flatMap((parameter) => parameter.optionEntries ?? [])) {
          list.push(this.templateContextKey(file, entry));
        }
      } else {
        const literal = literalTemplateSegment(file, first.range.start, first.range.end);
        if (!literal) continue;
        const name = literal.text.trim();
        if (!/^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*$/.test(name)) continue;
        const range = { start: literal.start, end: literal.end };
        list.push({
          file,
          name,
          range,
          hitRange: { start: range.start, end: range.end },
        });
      }
    }
  }

  private removeAssignVarKeysForFile(filePath: string): void {
    for (const [className, list] of this.assignVarKeysByClass) {
      const filtered = list.filter((key) => key.file.path !== filePath);
      if (filtered.length === 0) this.assignVarKeysByClass.delete(className);
      else this.assignVarKeysByClass.set(className, filtered);
    }
  }

  private collectControllerAssignVarKeys(
    className: string | undefined,
  ): TemplateContextKey[] {
    if (!className) return [];
    const keys: TemplateContextKey[] = [];
    const seen = new Set<string>();
    const classes = [className, ...this.getClassAncestors(className)];
    for (const cls of classes) {
      for (const key of this.assignVarKeysByClass.get(cls) ?? []) {
        const id = `${key.file.path}|${key.range.start}|${key.range.end}|${key.name}`;
        if (seen.has(id)) continue;
        seen.add(id);
        keys.push({
          ...key,
          range: { ...key.range },
          hitRange: { ...key.hitRange },
        });
      }
    }
    return keys;
  }

  private collectTemplateDefaultsForController(
    controllerClass: string,
  ): { keys: TemplateContextKey[]; callMethods: Map<string, string> } {
    const cached = this.templateDefaultsCache.get(controllerClass);
    if (cached) return cached;
    const keys: TemplateContextKey[] = [];
    const callMethods = new Map<string, string>();
    const declarations = this.findMethodDeclarations(controllerClass, 'templateDefaults');
    for (const declaration of declarations) {
      const file = declaration.file;
      const method = declaration.method;
      for (const occurrence of file.parse.symbols.variables) {
        if (
          occurrence.range.start < method.range.start ||
          occurrence.range.end > method.range.end
        ) {
          continue;
        }
        if (occurrence.rawName !== 'self' || occurrence.propertyChain.length !== 1) continue;
        if (file.text.slice(occurrence.range.start, occurrence.range.start + 2) !== '$.') {
          continue;
        }
        const name = occurrence.propertyChain[0];
        const range = occurrence.propertyNameRanges[0];
        if (!name || !range) continue;
        if (
          keys.some(
            (key) =>
              key.file === file &&
              key.range.start === range.start &&
              key.range.end === range.end,
          )
        ) {
          continue;
        }
        keys.push({
          file,
          name,
          range,
          hitRange: this.templateKeyHitRange(file, range),
        });
        const construct = occurrence.node.children
          .map((child) => child.node)
          .find((child): child is CstNode => child?.type === 'SquareConstructor');
        if (construct) {
          const valueText = file.text
            .slice(construct.start + 1, Math.max(construct.start + 1, construct.end - 1))
            .trim();
          const match =
            /^\$self\.([A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*)$/.exec(valueText);
          if (match) callMethods.set(name, match[1]!);
        }
      }
    }
    const result = { keys, callMethods };
    this.templateDefaultsCache.set(controllerClass, result);
    return result;
  }

  private collectControllerContextKeys(
    controllerClass: string | undefined,
  ): TemplateContextKey[] {
    const keys = this.collectControllerAssignVarKeys(controllerClass);
    if (!controllerClass) return keys;
    for (const key of this.collectTemplateDefaultsForController(controllerClass).keys) {
      keys.push({
        ...key,
        range: { ...key.range },
        hitRange: { ...key.hitRange },
      });
    }
    return keys;
  }

  private getTemplateControllerClasses(file: IndexedFile): string[] {
    return this.templateControllerClassesByFile.get(file.path) ?? [];
  }

  private getTemplateRootControllerClasses(file: IndexedFile): string[] {
    const roots: string[] = [];
    for (const className of this.getTemplateControllerClasses(file)) {
      const special = this.resolveCoreSpecialTypes(
        [{ kind: 'class', className }],
        className,
      );
      const candidateRoots =
        special !== undefined
          ? this.coreRootsFromClassNames(
              staticValueClasses(special).map((value) => value.className),
            )
          : this.getCoreRootClasses(className);
      for (const root of candidateRoots) {
        if (!roots.includes(root)) roots.push(root);
      }
    }
    return roots;
  }

  private getTemplateParentControllerClasses(file: IndexedFile): string[] {
    const parents: string[] = [];
    for (const className of this.getTemplateControllerClasses(file)) {
      for (const parent of this.moduleParentsByClass.get(className) ?? []) {
        if (!parents.includes(parent)) parents.push(parent);
      }
    }
    return parents;
  }

  private templateDefaultReceiverClasses(
    file: IndexedFile,
    receiverName: string,
  ): string[] {
    if (!this.isTemplateFile(file)) return [];
    if (receiverName === 'CONTROLLER') return this.getTemplateControllerClasses(file);
    if (receiverName === 'ROOT') return this.getTemplateRootControllerClasses(file);
    if (receiverName === 'PARENT') return this.getTemplateParentControllerClasses(file);
    return [];
  }

  private resolveTemplateDefaultCallDeclarations(
    file: IndexedFile,
    methodName: string,
  ): ProjectMethodDeclaration[] {
    if (!this.isTemplateFile(file)) return [];
    const declarations: ProjectMethodDeclaration[] = [];
    const seen = new Set<string>();
    for (const controllerClass of this.getTemplateControllerClasses(file)) {
      const defaults = this.collectTemplateDefaultsForController(controllerClass);
      const targetMethod = defaults.callMethods.get(methodName);
      if (!targetMethod) continue;
      for (const declaration of this.findMethodDeclarations(controllerClass, targetMethod)) {
        const key = this.methodDeclarationKey(declaration);
        if (seen.has(key)) continue;
        seen.add(key);
        declarations.push(declaration);
      }
    }
    return declarations;
  }

  /**
   * Link-хелпер шаблона (^linkTo и т.п.) исполняется на контроллере:
   * прямой вызов — на рендерере, вызов с ресивером (^CONTROLLER.linkFor,
   * ^ROOT.account.crm.linkFor) — на классе из цепи ресивера. Возвращает
   * классы для перехода к @CLASS. Собственный метод шаблона (включая
   * #@base/#@import) имеет приоритет.
   */
  findTemplateDefaultCallReceiverClasses(file: IndexedFile, call: CallSite): string[] {
    if (!this.isTemplateFile(file)) return [];
    const enclosingClass = this.enclosingClassOf(file, call);
    if (!enclosingClass || !this.isTemplateClass(enclosingClass)) return [];
    if (this.findMethodDeclarations(enclosingClass, call.methodName).length > 0) return [];
    if (call.callSyntax === 'main') {
      // Прямой вызов исполняется на контроллере-рендерере.
      return this.templateDefaultCallRendererClasses(file, call.methodName);
    }
    if (
      call.callSyntax !== 'method' ||
      !call.receiverSegments ||
      call.receiverSegments.length === 0
    ) {
      return [];
    }
    const first = call.receiverSegments[0]!;
    const normalized = first.startsWith('$') ? first.slice(1) : first;
    // ^self.X — вызов на самом шаблоне, переход к классу не применяется.
    if (normalized === 'self' || normalized === 'this') return [];
    // Переход по @CLASS — только для link-хелперов из templateDefaults.
    if (this.templateDefaultCallRendererClasses(file, call.methodName).length === 0) {
      return [];
    }
    return this.resolveChainClasses(file, call, call.receiverSegments.slice(1));
  }

  private templateDefaultCallRendererClasses(file: IndexedFile, methodName: string): string[] {
    const classes: string[] = [];
    for (const controllerClass of this.getTemplateControllerClasses(file)) {
      const defaults = this.collectTemplateDefaultsForController(controllerClass);
      if (!defaults.callMethods.has(methodName)) continue;
      if (!classes.includes(controllerClass)) classes.push(controllerClass);
    }
    return classes;
  }

  private collectTemplateContextUsages(file: IndexedFile): TemplateContextUsage[] {
    const usages: TemplateContextUsage[] = [];
    const methods = file.parse.symbols.methods;
    const methodByOffset = (offset: number): MethodDeclaration | undefined => {
      for (let i = methods.length - 1; i >= 0; i--) {
        const method = methods[i]!;
        if (method.range.start <= offset && offset <= method.range.end) return method;
      }
      return undefined;
    };
    const methodKeyOf = (method: MethodDeclaration): string =>
      `${method.range.start}:${method.range.end}`;
    const scopeKeyOf = (method: MethodDeclaration | undefined): string =>
      method ? methodKeyOf(method) : 'top';
    const writesByMethod = new Map<string, Set<string>>();
    for (const occurrence of file.parse.symbols.variables) {
      if (occurrence.kind !== 'write') continue;
      const method = methodByOffset(occurrence.range.start);
      let name: string | undefined;
      if (occurrence.rawName === 'self') {
        const head = occurrence.propertyChain[0];
        if (
          (head === '__LOCAL__' || head === '__GLOBAL__') &&
          occurrence.propertyChain.length >= 2
        ) {
          name = occurrence.propertyChain[1];
        }
      } else if (occurrence.propertyChain.length === 0) {
        name = occurrence.rawName || occurrence.name;
      }
      if (!name) continue;
      const key = scopeKeyOf(method);
      const names = writesByMethod.get(key) ?? new Set<string>();
      names.add(name);
      writesByMethod.set(key, names);
    }
    const foreachScopes = collectForeachScopes(file.parse, file.text);
    for (const occurrence of file.parse.symbols.variables) {
      if (occurrence.kind !== 'read') continue;
      if (this.isDynamicOffset(file, occurrence.range.start)) continue;
      const method = methodByOffset(occurrence.range.start);
      const isLocalName = (name: string): boolean => {
        if (method?.parameters.some((parameter) => parameter.name === name)) return true;
        if (method?.locals.some((local) => local.name === name)) return true;
        if (findForeachVariableAt(foreachScopes, occurrence.range.start, name)) return true;
        if (writesByMethod.get(scopeKeyOf(method))?.has(name)) return true;
        return false;
      };
      if (occurrence.rawName === 'self') {
        const head = occurrence.propertyChain[0];
        if (head !== '__LOCAL__' && head !== '__GLOBAL__') continue;
        if (occurrence.propertyChain.length < 2) continue;
        const name = occurrence.propertyChain[1]!;
        const range = occurrence.propertyNameRanges[1];
        if (!name || !range) continue;
        if (isLocalName(name)) continue;
        usages.push({
          file,
          name,
          range,
          hitRange: { start: occurrence.range.start, end: range.end },
          occurrence,
        });
        continue;
      }
      const baseName = occurrence.rawName || occurrence.name;
      if (!baseName || baseName === 'result' || baseName === 'self') continue;
      if (file.text[occurrence.nameRange.end] === ':') continue;
      if (occurrence.nameRange.start === occurrence.nameRange.end) continue;
      if (isLocalName(baseName)) continue;
      usages.push({
        file,
        name: baseName,
        range: occurrence.nameRange,
        hitRange: { start: occurrence.range.start, end: occurrence.nameRange.end },
        occurrence,
      });
    }
    return usages;
  }

  private templateKeyHitRange(file: IndexedFile, range: Range): Range {
    let start = range.start;
    if (file.text.slice(start - 2, start) === '$.') start -= 2;
    else if (file.text.slice(start - 6, start) === '$self.') start -= 6;
    return { start, end: range.end };
  }

  private templateContextKey(
    file: IndexedFile,
    entry: OptionEntry,
  ): TemplateContextKey {
    return {
      file,
      name: entry.key,
      range: entry.keyRange,
      hitRange: this.templateKeyHitRange(file, entry.keyRange),
    };
  }

  private collectContextKeysFromEntries(
    file: IndexedFile,
    entries: OptionEntry[] | undefined,
  ): TemplateContextKey[] {
    const keys: TemplateContextKey[] = [];
    const seen = new Set<string>();
    const add = (entry: OptionEntry): void => {
      const key = `${entry.key}:${entry.keyRange.start}:${entry.keyRange.end}`;
      if (seen.has(key)) return;
      seen.add(key);
      keys.push(this.templateContextKey(file, entry));
    };
    for (const entry of entries ?? []) {
      if (entry.key === 'context') {
        for (const child of entry.entries ?? []) add(child);
      } else {
        add(entry);
      }
    }
    return keys;
  }

  private collectTemplateRenderSites(file: IndexedFile): TemplateRenderSite[] {
    const sites: TemplateRenderSite[] = [];
    for (const call of file.parse.symbols.calls) {
      if (this.isDynamicOffset(file, call.range.start)) continue;
      const controllerClass =
        call.enclosingMethod?.className ?? this.classNameAtParse(file, call.range.start);
      if (call.methodName === 'render' || call.methodName === 'include') {
        const templateArgument = parseCallTemplatePathArgument(file, call);
        if (!templateArgument) continue;
        const { parsed, contextEntries } = templateArgument;
        const targetPath = this.resolveTemplatePath(file.path, parsed.path);
        const keys: TemplateContextKey[] = this.collectContextKeysFromEntries(
          file,
          contextEntries,
        );
        keys.push(...this.collectControllerContextKeys(controllerClass));
        for (const key of keys) key.targetPath = targetPath;
        sites.push({
          file,
          ...(targetPath ? { targetPath } : {}),
          ...(controllerClass ? { controllerClass } : {}),
          keys,
        });
        continue;
      }
      if (!isRouterAssignCall(call)) continue;
      const controllerKeys = this.collectControllerContextKeys(controllerClass);
      const addRouterRenderEntries = (entries: OptionEntry[] | undefined): void => {
        for (const entry of entries ?? []) {
          if (entry.key === 'render' && entry.entries) {
            const templateEntry = entry.entries.find((child) => child.key === 'template');
            if (templateEntry) {
              const parsed = parseTemplatePathSegment(
                file,
                templateEntry.valueContentRange.start,
                templateEntry.valueContentRange.end,
                true,
              );
              if (parsed) {
                const targetPath = this.resolveTemplatePath(file.path, parsed.path);
                const contextEntry = entry.entries.find((child) => child.key === 'context');
                const keys: TemplateContextKey[] = [];
                for (const child of contextEntry?.entries ?? []) {
                  const key = this.templateContextKey(file, child);
                  keys.push(key);
                }
                for (const key of controllerKeys) {
                  keys.push({
                    ...key,
                    range: { ...key.range },
                    hitRange: { ...key.hitRange },
                  });
                }
                for (const key of keys) key.targetPath = targetPath;
                sites.push({
                  file,
                  ...(targetPath ? { targetPath } : {}),
                  ...(controllerClass ? { controllerClass } : {}),
                  keys,
                });
              }
            }
          }
          if (entry.entries) addRouterRenderEntries(entry.entries);
        }
      };
      for (const arg of call.arguments) addRouterRenderEntries(arg.optionEntries);
    }
    return sites;
  }

  private templateDependencies(filePath: string): string[] {
    const deps: string[] = [];
    const add = (target: string | undefined): void => {
      if (target && !deps.includes(target)) deps.push(target);
    };
    add(this.templateBaseByFile.get(filePath));
    for (const target of this.templateImportsByFile.get(filePath) ?? []) add(target);
    for (const target of this.templateRuntimeImportsByFile.get(filePath) ?? []) add(target);
    return deps;
  }

  private templateForwardClosure(startPath: string): Set<string> {
    const result = new Set<string>();
    const queue = [startPath];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (result.has(current)) continue;
      result.add(current);
      for (const dependency of this.templateDependencies(current)) {
        if (!result.has(dependency)) queue.push(dependency);
      }
    }
    return result;
  }

  private *computeCustomUseSteps(): Generator<void, boolean, void> {
    const files = this.getFiles();
    for (let i = 0; i < files.length; i++) {
      if (i > 0 && i % INDEX_YIELD_EVERY === 0) yield;
      const file = files[i]!;
      for (const method of file.parse.symbols.methods) {
        if (method.className === 'MAIN' && (method.name === 'use' || method.name === 'autouse')) {
          return true;
        }
      }
    }
    return false;
  }

  private *rebuildSymbolsSteps(): Generator<void, void, void> {
    this.stats.metadataRebuilds++;
    for (let pass = 0; pass < MAX_LOAD_PASSES; pass++) {
      const filesBefore = this.files.size;
      yield* this.rebuildSymbolsPassSteps();
      if (this.files.size === filesBefore) break;
    }
  }

  private *rebuildSymbolsPassSteps(): Generator<void, void, void> {
    this.metadataGeneration++;
    this.classDeclsByName.clear();
    this.methodsByClass.clear();
    this.baseByClass.clear();
    this.templateEffectiveMethodCache.clear();
    this.completionMethodNamesCache.clear();
    this.templateContextNamesCache.clear();
    const sortedFiles = [...this.files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const file = sortedFiles[fileIndex]!;
      for (const decl of file.parse.symbols.classes) {
        const list = this.classDeclsByName.get(decl.name) ?? [];
        list.push({ file, decl });
        this.classDeclsByName.set(decl.name, list);
        if (decl.baseName) {
          const bases = this.baseByClass.get(decl.name) ?? [];
          if (!bases.includes(decl.baseName)) bases.push(decl.baseName);
          this.baseByClass.set(decl.name, bases);
        }
      }
      for (const method of file.parse.symbols.methods) {
        let byMethod = this.methodsByClass.get(method.className);
        if (!byMethod) {
          byMethod = new Map();
          this.methodsByClass.set(method.className, byMethod);
        }
        const list = byMethod.get(method.name) ?? [];
        list.push({ file, method });
        byMethod.set(method.name, list);
      }
    }
    for (const list of this.classDeclsByName.values()) {
      list.sort((a, b) => {
        const cmp = compareLocations(
          locationAt(a.file, a.decl.nameRange),
          locationAt(b.file, b.decl.nameRange),
        );
        return cmp;
      });
    }
    for (const byMethod of this.methodsByClass.values()) {
      for (const list of byMethod.values()) {
        list.sort((a, b) =>
          compareLocations(
            locationAt(a.file, a.method.nameRange),
            locationAt(b.file, b.method.nameRange),
          ),
        );
      }
    }
    yield* this.rebuildTemplateMetadata(sortedFiles);
    yield* this.rebuildChainMetadata(sortedFiles);
    yield* this.rebuildClassDefLiterals(sortedFiles);
  }

  private trimmedRange(baseOffset: number, rawText: string): Range | undefined {
    const trimmed = rawText.trim();
    if (!trimmed) return undefined;
    const leading = rawText.length - rawText.trimStart().length;
    return {
      start: baseOffset + leading,
      end: baseOffset + leading + trimmed.length,
    };
  }

  private resolveClassDefPathCandidates(originFile: string, rawPath: string): string[] {
    const direct = this.resolveIncludePathDirect(originFile, rawPath);
    if (direct) return [direct];
    if (!this.allowsSuffixClassPathFallback()) return [];
    return this.findFilesBySuffix(rawPath);
  }

  private parseClassDef(
    rawText: string,
    baseOffset: number,
    sourceFile: IndexedFile,
    mode: 'assignModule' | 'literal' = 'assignModule',
  ): ModuleClassDef | undefined {
    const trimmed = rawText.trim();
    if (!trimmed) return undefined;
    const range = this.trimmedRange(baseOffset, rawText);
    if (!range) return undefined;
    const match = /^([^@:]*)(?:@([^:]+))?(?::+(.+))?$/.exec(trimmed);
    if (!match) return undefined;
    const pathPart = match[1] ?? '';
    const explicitClass = match[2];
    const constructor = match[3];
    const base = range.start;
    let className = '';
    let classNameRange: Range | undefined;
    let modulePath: string | undefined;
    let pathRange: Range | undefined;
    if (explicitClass) {
      className = explicitClass.trim();
      const at = trimmed.indexOf('@');
      if (at >= 0) {
        classNameRange = {
          start: base + at + 1,
          end: base + at + 1 + explicitClass.length,
        };
      }
      if (pathPart) {
        modulePath = pathPart;
        pathRange = { start: base, end: base + pathPart.length };
      }
    } else if (
      pathPart.includes('/') ||
      pathPart.includes('\\') ||
      /\.p$/i.test(pathPart)
    ) {
      modulePath = pathPart;
      pathRange = { start: base, end: base + pathPart.length };
      className = path.posix.basename(pathPart.replace(/\\/g, '/')).replace(/\.p$/i, '');
    } else {
      className = pathPart;
      classNameRange = { start: base, end: base + pathPart.length };
    }
    if (!className) return undefined;
    let targetPath: string | undefined;
    if (mode === 'literal') {
      if (!explicitClass || !modulePath || !/\.p$/i.test(modulePath)) return undefined;
      const candidates = this.resolveClassDefPathCandidates(sourceFile.path, modulePath);
      if (candidates.length !== 1) return undefined;
      const targetFile = this.getOrLoadIgnoredFile(candidates[0]!);
      if (!targetFile) return undefined;
      if (this.getTargetClassDeclarations(targetFile, className).length === 0) {
        return undefined;
      }
      targetPath = targetFile.path;
    } else if (modulePath) {
      const candidates = this.resolveClassDefPathCandidates(sourceFile.path, modulePath);
      const files = candidates
        .map((candidate) => this.getOrLoadIgnoredFile(candidate))
        .filter((candidate): candidate is IndexedFile => !!candidate);
      let targetFile: IndexedFile | undefined;
      if (explicitClass) {
        targetFile = files.find((candidate) =>
          candidate.parse.symbols.classes.some((decl) => decl.name === className),
        );
        if (!targetFile && files.length === 1) targetFile = files[0];
      } else {
        targetFile =
          files.find((candidate) =>
            candidate.parse.symbols.classes.some((decl) => decl.name === className),
          ) ?? files[0];
        if (targetFile) {
          const decls = targetFile.parse.symbols.classes;
          const matched = decls.find((decl) => decl.name === className) ?? decls[0];
          if (matched) className = matched.name;
        }
      }
      if (targetFile) targetPath = targetFile.path;
    } else {
      const decls = this.classDeclsByName.get(className) ?? [];
      const paths = new Set(decls.map((decl) => decl.file.path));
      if (paths.size === 1) targetPath = [...paths][0];
    }
    return {
      raw: trimmed,
      range,
      ...(modulePath ? { path: modulePath } : {}),
      ...(pathRange ? { pathRange } : {}),
      className,
      ...(classNameRange ? { classNameRange } : {}),
      ...(constructor ? { constructor } : {}),
      ...(targetPath ? { targetPath } : {}),
    };
  }

  private parseAssignModuleCall(
    file: IndexedFile,
    call: CallSite,
  ): ChainModuleBinding | undefined {
    const nameParameter = call.parameters[0];
    const classDefParameter = call.parameters[1];
    if (!nameParameter || !classDefParameter) return undefined;
    const name = file.text.slice(nameParameter.range.start, nameParameter.range.end);
    if (!name) return undefined;
    const classDefStart = classDefParameter.contentRange.start;
    const classDefRaw = file.text.slice(
      classDefParameter.contentRange.start,
      classDefParameter.contentRange.end,
    );
    if (!classDefRaw.trim()) return undefined;
    if (name.includes('$') || name.includes('^')) return undefined;
    if (classDefRaw.includes('$') || classDefRaw.includes('^')) return undefined;
    const classDef = this.parseClassDef(classDefRaw, classDefStart, file);
    if (!classDef) return undefined;
    return {
      name,
      className: classDef.className,
      file,
      range: nameParameter.range,
      classDef,
    };
  }

  private extractExportedFields(
    file: IndexedFile,
    call: CallSite,
  ): Array<{ name: string; range: Range; variableName?: string }> {
    const fields = new Map<string, { range: Range; variableName?: string }>();
    for (const parameter of call.parameters) {
      const text = file.text.slice(
        parameter.contentRange.start,
        parameter.contentRange.end,
      );
      const exportIndex = text.indexOf('exportFields');
      if (exportIndex < 0) continue;
      const regex = /\$\.([A-Za-z_][A-Za-z0-9_-]*)\s*\[/g;
      let match: RegExpExecArray | null;
      const slice = text.slice(exportIndex);
      while ((match = regex.exec(slice)) !== null) {
        if (match[1] === 'exportFields') continue;
        const start =
          parameter.contentRange.start + exportIndex + match.index;
        const valueStart = match.index + match[0].length;
        const valueEnd = slice.indexOf(']', valueStart);
        const rawValue = valueEnd >= 0 ? slice.slice(valueStart, valueEnd).trim() : '';
        const variableName = /^\$?([A-Za-z_][A-Za-z0-9_-]*)$/.exec(rawValue)?.[1];
        fields.set(match[1], {
          range: { start, end: start + 2 + match[1].length },
          ...(variableName ? { variableName } : {}),
        });
      }
    }
    return [...fields.entries()].map(([name, field]) => ({ name, ...field }));
  }

  private *rebuildChainMetadata(sortedFiles: IndexedFile[]): Generator<void, void, void> {
    this.chainClasses.clear();
    this.modelChainClasses.clear();
    this.coreDefinitions = [];
    this.moduleParentsByClass.clear();
    this.mixinsByClass.clear();
    this.modulesByClass.clear();
    this.exportedFieldsByClass.clear();
    this.exportedFieldDeclarationIndex.clear();
    this.exportedFieldDeclarationIndexReady = false;
    this.fieldTypesByClass.clear();
    this.staticAssignmentsByClass.clear();
    this.staticFieldTypesByClass.clear();
    this.assignedFieldsByClass.clear();
    this.declaredPropertyNamesByClass.clear();
    this.dynamicPropertyClasses.clear();
    this.knownMemberNamesCache.clear();
    this.knownFieldNamesCache.clear();
    this.knownStorageFieldNamesCache.clear();
    this.globalFieldNames.clear();
    this.foreachBindingsByFile.clear();
    this.assignedPropertyTypes.clear();
    this.aliasInferenceStack.clear();
    this.createFieldBindingsByMethod.clear();
    this.constructorOptionFieldTypes.clear();
    this.constructorOptionUnknownFields.clear();
    this.constructorManagedFieldsByClass.clear();
    this.resetInferenceCaches();
    this.ormFields = [];
    this.ormFieldNamesByClass.clear();
    this.ormFieldDeclarationsCache = undefined;
    this.hashKeyDeclarationsByFile.clear();
    this.variableClassTypes.clear();
    for (const [className, methods] of this.methodsByClass) {
      for (const declaration of methods.get('create') ?? []) {
        for (const occurrence of declaration.file.parse.symbols.variables) {
          if (
            occurrence.range.start < declaration.method.range.start ||
            occurrence.range.end > declaration.method.range.end
          ) {
            continue;
          }
          const write = this.parseConstructorOptionFieldWrite(declaration.file, occurrence);
          if (!write) continue;
          let fields = this.constructorManagedFieldsByClass.get(className);
          if (!fields) {
            fields = new Set();
            this.constructorManagedFieldsByClass.set(className, fields);
          }
          fields.add(write.fieldName);
        }
      }
    }
    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const file = sortedFiles[fileIndex]!;
      for (const occurrence of file.parse.symbols.variables) {
        if (occurrence.kind !== 'write') continue;
        const className = this.classNameAtParse(file, occurrence.range.start);
        if (!className) continue;
        const fieldName = this.fieldWriteName(file, occurrence);
        if (!fieldName) continue;
        if (className === 'MAIN') {
          this.globalFieldNames.add(fieldName);
          continue;
        }
        let fields = this.assignedFieldsByClass.get(className);
        if (!fields) {
          fields = new Set();
          this.assignedFieldsByClass.set(className, fields);
        }
        fields.add(fieldName);
      }
    }
    for (const file of sortedFiles) {
      for (const write of this.staticFieldWriteEntries(file)) {
        this.addStaticAssignment(write.className, write.fieldName, write.file, write.range);
      }
    }
    const primitiveTypes = new Set([
      'hash',
      'table',
      'array',
      'string',
      'int',
      'double',
      'bool',
      'void',
      'file',
    ]);
    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const file = sortedFiles[fileIndex]!;
      for (const occurrence of file.parse.symbols.variables) {
        if (occurrence.kind !== 'write') continue;
        const owner = file.parse.enclosingMethod(occurrence.range.start);
        if (owner && owner.className !== 'MAIN') continue;
        const inferred = this.inferPutType(file, occurrence.node);
        if (!inferred || primitiveTypes.has(inferred)) continue;
        let types = this.variableClassTypes.get(occurrence.name);
        if (!types) {
          types = new Set<string>();
          this.variableClassTypes.set(occurrence.name, types);
        }
        types.add(inferred);
      }
      for (const call of file.parse.symbols.calls) {
        const owner = call.enclosingMethod?.className;
        if (!owner) continue;
        if (
          call.callSyntax === 'static' &&
          (call.className === 'pfChainMixin' || call.className === 'pfModelChainMixin') &&
          call.methodName === 'mixin'
        ) {
          this.chainClasses.add(owner);
          if (call.className === 'pfModelChainMixin') this.modelChainClasses.add(owner);
          let mixins = this.mixinsByClass.get(owner);
          if (!mixins) {
            mixins = new Set<string>();
            this.mixinsByClass.set(owner, mixins);
          }
          mixins.add(call.className!);
          const exported = this.extractExportedFields(file, call);
          if (exported.length > 0) {
            let fields = this.exportedFieldsByClass.get(owner);
            if (!fields) {
              fields = new Map();
              this.exportedFieldsByClass.set(owner, fields);
            }
            for (const field of exported) {
              if (!fields.has(field.name)) {
                fields.set(field.name, {
                  file,
                  range: field.range,
                  ...(field.variableName ? { variableName: field.variableName } : {}),
                });
              }
            }
          }
        }
        if (call.methodName === 'assignModule') {
          this.chainClasses.add(owner);
          const binding = this.parseAssignModuleCall(file, call);
          if (binding) {
            let modules = this.modulesByClass.get(owner);
            if (!modules) {
              modules = new Map();
              this.modulesByClass.set(owner, modules);
            }
            if (!modules.has(binding.name)) modules.set(binding.name, binding);
          }
        }
        if (
          (call.methodName === 'defProperty' ||
            call.methodName === 'defReadProperty' ||
            call.methodName === 'defReadWriteProperty') &&
          call.enclosingMethod?.className
        ) {
          const ownerClass = call.enclosingMethod.className;
          const receiver = call.receiverSegments?.[0] ?? '';
          const normalizedReceiver = receiver.startsWith('$') ? receiver.slice(1) : receiver;
          const selfCall = ['self', 'this', 'aThis'].includes(normalizedReceiver);
          const helperMethod =
            selfCall &&
            ['defProperty', 'defReadProperty', 'defReadWriteProperty'].includes(
              call.enclosingMethod.name,
            );
          const parameter = call.parameters[0];
          const literal = parameter?.literalText?.trim();
          if (
            parameter &&
            (parameter.syntax === 'square' || parameter.syntax === 'curly') &&
            literal &&
            /^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*$/.test(literal)
          ) {
            let names = this.declaredPropertyNamesByClass.get(ownerClass);
            if (!names) {
              names = new Set();
              this.declaredPropertyNamesByClass.set(ownerClass, names);
            }
            names.add(literal);
          } else if (!helperMethod) {
            this.dynamicPropertyClasses.add(ownerClass);
          }
        }
      }
      for (const declaration of this.collectOrmFieldDeclarationsForFile(file)) {
        this.addOrmFieldDeclaration(declaration);
      }
    }
    const knownBases = new Set([
      'pfModelModule',
      'pfModelTable',
      'pfSQLTable',
      'pfChainMixin',
      'pfModelChainMixin',
    ]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [className, bases] of this.baseByClass) {
        if (
          !this.chainClasses.has(className) &&
          bases.some((base) => knownBases.has(base) || this.chainClasses.has(base))
        ) {
          this.chainClasses.add(className);
          changed = true;
        }
        if (
          !this.modelChainClasses.has(className) &&
          bases.some(
            (base) =>
              MODEL_CHAIN_HIERARCHY_BASES.has(base) ||
              this.modelChainClasses.has(base),
          )
        ) {
          this.modelChainClasses.add(className);
          changed = true;
        }
      }
    }
    for (const [owner, modules] of this.modulesByClass) {
      for (const binding of modules.values()) {
        let parents = this.moduleParentsByClass.get(binding.className);
        if (!parents) {
          parents = new Set<string>();
          this.moduleParentsByClass.set(binding.className, parents);
        }
        parents.add(owner);
      }
    }
    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const definitions = this.collectCoreDefinitionsForFile(sortedFiles[fileIndex]!);
      for (const entry of definitions) {
        if (
          this.coreDefinitions.some(
            (existing) =>
              existing.file === entry.file &&
              existing.range.start === entry.range.start &&
              existing.range.end === entry.range.end,
          )
        ) {
          continue;
        }
        this.coreDefinitions.push(entry);
      }
    }
    this.coreDefinitions.sort((a, b) =>
      compareLocations(locationAt(a.file, a.range), locationAt(b.file, b.range)),
    );
    for (let pass = 0; pass < 3; pass++) {
      this.resetInferenceCaches();
      let changed = false;
      for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
        if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
        const file = sortedFiles[fileIndex]!;
        for (const occurrence of file.parse.symbols.variables) {
          if (occurrence.kind !== 'write' || occurrence.propertyChain.length === 0) {
            continue;
          }
          if (occurrence.rawName === 'self') continue;
          const propName = occurrence.propertyChain[occurrence.propertyChain.length - 1];
          if (!propName) continue;
          const types = this.inferStaticTypesOfPut(file, occurrence.node);
          if (types.length === 0) continue;
          const existing = this.assignedPropertyTypes.get(propName) ?? [];
          const merged = this.dedupeStaticValues([...existing, ...types]);
          if (merged.length !== existing.length) changed = true;
          this.assignedPropertyTypes.set(propName, merged);
        }
      }
      if (!changed) break;
    }
    this.resetInferenceCaches();
    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const file = sortedFiles[fileIndex]!;
      for (const occurrence of file.parse.symbols.variables) {
        if (occurrence.kind !== 'write') continue;
        const className = this.classNameAtParse(file, occurrence.range.start);
        if (!className || className === 'MAIN') continue;
        if (this.parseConstructorOptionFieldWrite(file, occurrence)) continue;
        const fieldName = this.fieldWriteName(file, occurrence);
        if (!fieldName) continue;
        const types = this.normalizeKnownClassPrimitives(
          this.inferStaticTypesOfPut(file, occurrence.node),
        );
        if (types.length === 0) continue;
        let byField = this.fieldTypesByClass.get(className);
        if (!byField) {
          byField = new Map();
          this.fieldTypesByClass.set(className, byField);
        }
        const existing = byField.get(fieldName) ?? [];
        byField.set(
          fieldName,
          this.dedupeStaticValues([...existing, ...types]),
        );
      }
      for (const write of this.staticFieldWriteEntries(file)) {
        const types = this.normalizeKnownClassPrimitives(
          this.inferStaticTypesOfPut(file, write.node),
        );
        if (types.length === 0) continue;
        let byField = this.staticFieldTypesByClass.get(write.className);
        if (!byField) {
          byField = new Map();
          this.staticFieldTypesByClass.set(write.className, byField);
        }
        const existing = byField.get(write.fieldName) ?? [];
        byField.set(
          write.fieldName,
          this.dedupeStaticValues([...existing, ...types]),
        );
      }
    }
    for (let pass = 0; pass < MAX_CONSTRUCTOR_OPTION_PASSES; pass++) {
      this.resetInferenceCaches();
      const pending: PendingFieldTypeMap = new Map();
      for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
        if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
        const file = sortedFiles[fileIndex]!;
        for (const call of file.parse.symbols.calls) {
          if (
            call.callSyntax === 'constructor' &&
            call.methodName === 'create' &&
            call.className &&
            call.className !== 'BASE'
          ) {
            if (this.findClassDeclarations(call.className).length === 0) continue;
            this.collectConstructorOptionFieldTypes(file, call, pending);
            continue;
          }
          const literalCall = this.literalOptionInjectionCall(file, call);
          if (literalCall) {
            this.collectLiteralOptionCallFieldTypes(file, call, literalCall, pending);
          }
        }
      }
      const finalized = this.finalizeConstructorOptionFieldTypes(pending);
      const changed =
        !this.sameFieldTypeMaps(this.constructorOptionFieldTypes, finalized.types) ||
        !this.sameFieldNameSets(this.constructorOptionUnknownFields, finalized.unknown);
      this.constructorOptionFieldTypes = finalized.types;
      this.constructorOptionUnknownFields = finalized.unknown;
      if (!changed) break;
    }
    for (const [className, fields] of this.constructorOptionFieldTypes) {
      let byField = this.fieldTypesByClass.get(className);
      if (!byField) {
        byField = new Map();
        this.fieldTypesByClass.set(className, byField);
      }
      for (const [fieldName, types] of fields) {
        if (!byField.has(fieldName)) byField.set(fieldName, types);
      }
    }
    this.constructorOptionFieldTypes.clear();
    this.resetInferenceCaches();
    this.aliasInferenceStack.clear();
    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      this.addHashKeyDeclarationsForFile(sortedFiles[fileIndex]!);
    }
    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const file = sortedFiles[fileIndex]!;
      const bindings = this.collectForeachBindingsForFile(file);
      if (bindings.length > 0) this.foreachBindingsByFile.set(file.path, bindings);
    }
  }

  isModelChainClass(className: string): boolean {
    return this.modelChainClasses.has(className);
  }

  getCoreDefinitionLocations(): Array<{ file: IndexedFile; range: Range }> {
    return this.coreDefinitions;
  }

  getCoreRootClasses(className: string): string[] {
    const roots = new Set<string>();
    const visited = new Set<string>();
    const visit = (cls: string): void => {
      if (visited.has(cls)) return;
      visited.add(cls);
      const parents = this.moduleParentsByClass.get(cls);
      if (!parents || parents.size === 0) {
        roots.add(cls);
        return;
      }
      for (const parent of parents) visit(parent);
    };
    visit(className);
    return roots.size > 0 ? [...roots].sort() : [className];
  }

  private classHierarchy(className: string): string[] {
    const result: string[] = [];
    const visited = new Set<string>();
    const visit = (cls: string): void => {
      if (visited.has(cls)) return;
      visited.add(cls);
      result.push(cls);
      for (const base of this.baseByClass.get(cls) ?? []) visit(base);
    };
    visit(className);
    return result;
  }

  private isModelHierarchyClass(className: string): boolean {
    return this.classHierarchy(className).some((cls) =>
      MODEL_CHAIN_HIERARCHY_BASES.has(cls),
    );
  }

  private findHierarchyFieldStaticTypes(
    className: string,
    fieldName: string,
  ): StaticValue[] {
    if (this.isConstructorOptionFieldUnknown(className, fieldName)) return [];
    for (const cls of this.classHierarchy(className)) {
      const direct = this.fieldTypesByClass.get(cls)?.get(fieldName);
      if (direct && direct.length > 0) return direct;
      const fromOptions = this.constructorOptionFieldTypes.get(cls)?.get(fieldName);
      if (fromOptions && fromOptions.length > 0) return fromOptions;
    }
    return [];
  }

  private coreSpecialTypesForClass(className: string): StaticValue[] {
    const fieldTypes = this.findHierarchyFieldStaticTypes(className, 'core');
    if (fieldTypes.length > 0) return fieldTypes;
    const parents = this.moduleParentsByClass.get(className);
    if (parents && parents.size > 0) {
      return this.getCoreRootClasses(className).map((root) => ({
        kind: 'class' as const,
        className: root,
      }));
    }
    if (this.isModelHierarchyClass(className)) {
      return [{ kind: 'class', className }];
    }
    return [];
  }

  private resolveCoreSpecialTypes(
    types: StaticValue[],
    contextClassName: string,
  ): StaticValue[] | undefined {
    const classes = staticValueClasses(types).map((value) => value.className);
    const targets =
      classes.length > 0 ? classes : contextClassName ? [contextClassName] : [];
    if (targets.length === 0) return undefined;
    const chainTargets = targets.filter((cls) => this.modelChainClasses.has(cls));
    if (chainTargets.length === 0) return undefined;
    if (chainTargets.some((cls) => !!this.findExplicitProperty(cls, 'core'))) {
      return undefined;
    }
    const values: StaticValue[] = [];
    for (const cls of chainTargets) {
      values.push(...this.coreSpecialTypesForClass(cls));
    }
    return this.dedupeStaticValues(values);
  }

  private coreRootsFromClassNames(classNames: string[]): string[] {
    const roots = new Set<string>();
    for (const className of classNames) {
      for (const root of this.getCoreRootClasses(className)) roots.add(root);
    }
    return [...roots].sort();
  }

  private coreGlobalTypes(): StaticValue[] {
    const globals = this.variableClassTypes.get('core');
    if (!globals) return [];
    return [...globals].map((className) => ({
      kind: 'class' as const,
      className,
    }));
  }

  getCoreTypesForOccurrence(
    file: IndexedFile,
    occurrence: VariableOccurrence,
  ): StaticValue[] {
    const className = this.classNameAtParse(file, occurrence.range.start);
    const rawName = occurrence.rawName || occurrence.name;
    if (rawName === 'core') {
      if (className) {
        const special = this.resolveCoreSpecialTypes(
          [{ kind: 'class', className }],
          className,
        );
        if (special !== undefined) return special;
      }
      return this.resolveOccurrenceBaseTypes(file, occurrence, className);
    }
    if (occurrence.propertyChain[0] === 'core') {
      const resolution = this.resolveVariablePropertySegment(file, occurrence, 0);
      if (resolution.core || resolution.types.length > 0) return resolution.types;
      return this.coreGlobalTypes();
    }
    return [];
  }

  getCoreTypesForCallSegment(
    file: IndexedFile,
    call: CallSite,
    segmentIndex: number,
  ): StaticValue[] {
    const segment = call.receiverSegments?.[segmentIndex];
    if (!segment) return [];
    const normalized = segment.startsWith('$') ? segment.slice(1) : segment;
    if (normalized !== 'core') return [];
    const resolution = this.resolveCallChainSegment(file, call, segmentIndex);
    if (resolution.core || resolution.types.length > 0) return resolution.types;
    return this.coreGlobalTypes();
  }

  getCoreTargetClassesForOccurrence(
    file: IndexedFile,
    occurrence: VariableOccurrence,
  ): string[] {
    return this.coreRootsFromClassNames(
      staticValueClasses(this.getCoreTypesForOccurrence(file, occurrence)).map(
        (value) => value.className,
      ),
    );
  }

  getCoreTargetClassesForCallSegment(
    file: IndexedFile,
    call: CallSite,
    segmentIndex: number,
  ): string[] {
    return this.coreRootsFromClassNames(
      staticValueClasses(this.getCoreTypesForCallSegment(file, call, segmentIndex)).map(
        (value) => value.className,
      ),
    );
  }

  private exportedFieldBinding(
    className: string,
    fieldName: string,
    binding: { file: IndexedFile; range: Range; variableName?: string },
  ): ExportedFieldBinding {
    return {
      file: binding.file,
      range: binding.range,
      className,
      fieldName,
      ...(binding.variableName ? { variableName: binding.variableName } : {}),
    };
  }

  getExportedFieldBindings(
    className: string,
  ): Map<string, ExportedFieldBinding> {
    const fields = new Map<string, ExportedFieldBinding>();
    const visited = new Set<string>();
    const visit = (cls: string): void => {
      if (visited.has(cls)) return;
      visited.add(cls);
      for (const [name, binding] of this.exportedFieldsByClass.get(cls) ?? []) {
        if (!fields.has(name)) {
          fields.set(name, this.exportedFieldBinding(cls, name, binding));
        }
      }
      for (const base of this.baseByClass.get(cls) ?? []) visit(base);
      for (const mixin of this.getClassMixins(cls)) visit(mixin);
    };
    visit(className);
    return fields;
  }

  getExportedFieldDeclaration(
    className: string,
    fieldName: string,
  ): ExportedFieldBinding | undefined {
    const binding = this.exportedFieldsByClass.get(className)?.get(fieldName);
    return binding ? this.exportedFieldBinding(className, fieldName, binding) : undefined;
  }

  private ensureExportedFieldDeclarationIndex(): void {
    if (this.exportedFieldDeclarationIndexReady) return;
    this.exportedFieldDeclarationIndex.clear();
    for (const [className, fields] of this.exportedFieldsByClass) {
      for (const [fieldName, binding] of fields) {
        const entry = this.exportedFieldBinding(className, fieldName, binding);
        const list = this.exportedFieldDeclarationIndex.get(binding.file.path) ?? [];
        list.push(entry);
        this.exportedFieldDeclarationIndex.set(binding.file.path, list);
      }
    }
    this.exportedFieldDeclarationIndexReady = true;
  }

  findExportedFieldDeclarationAt(
    file: IndexedFile,
    offset: number,
  ): ExportedFieldBinding | undefined {
    this.ensureExportedFieldDeclarationIndex();
    for (const binding of this.exportedFieldDeclarationIndex.get(file.path) ?? []) {
      if (offset >= binding.range.start && offset <= binding.range.end) return binding;
    }
    return undefined;
  }

  getExportedFieldDeclarations(
    className: string,
    fieldName: string,
  ): ExportedFieldBinding[] {
    const declarations: ExportedFieldBinding[] = [];
    const visited = new Set<string>();
    const visit = (cls: string): void => {
      if (visited.has(cls)) return;
      visited.add(cls);
      const binding = this.getExportedFieldDeclaration(cls, fieldName);
      if (binding) declarations.push(binding);
      for (const base of this.baseByClass.get(cls) ?? []) visit(base);
      for (const mixin of this.getClassMixins(cls)) visit(mixin);
    };
    visit(className);
    return declarations;
  }

  getExportedFields(className: string): string[] {
    return [...this.getExportedFieldBindings(className).keys()].sort();
  }

  getModuleBindings(isCancelled?: CancellationCheck): ChainModuleBinding[] {
    const out: ChainModuleBinding[] = [];
    for (const modules of this.modulesByClass.values()) {
      if (isCancelled?.()) return [];
      for (const binding of modules.values()) {
        if (isCancelled?.()) return [];
        if (this.isIgnoredPath(binding.file.path)) continue;
        out.push(binding);
      }
    }
    return out;
  }

  getClassDefLiterals(isCancelled?: CancellationCheck): ClassDefLiteral[] {
    const out: ClassDefLiteral[] = [];
    for (const literal of this.classDefLiterals) {
      if (isCancelled?.()) return [];
      if (!this.isIgnoredPath(literal.file.path)) out.push(literal);
    }
    return out;
  }

  findClassDefLiteralAt(
    file: IndexedFile,
    offset: number,
  ): { literal: ClassDefLiteral; part: 'path' | 'class' | 'constructor' } | undefined {
    if (this.isIgnoredPath(file.path)) return undefined;
    const literals = this.classDefLiteralsByFile.get(file.path);
    if (!literals) return undefined;
    for (const literal of literals) {
      const classDef = literal.classDef;
      if (offset < classDef.range.start || offset > classDef.range.end) continue;
      if (
        classDef.pathRange &&
        offset >= classDef.pathRange.start &&
        offset <= classDef.pathRange.end
      ) {
        return { literal, part: 'path' };
      }
      if (
        classDef.classNameRange &&
        offset >= classDef.classNameRange.start &&
        offset < classDef.classNameRange.end
      ) {
        return { literal, part: 'class' };
      }
      return { literal, part: 'constructor' };
    }
    return undefined;
  }

  private *rebuildClassDefLiterals(sortedFiles: IndexedFile[]): Generator<void, void, void> {
    this.classDefLiterals = [];
    this.classDefLiteralsByFile.clear();
    for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
      if (fileIndex > 0 && fileIndex % INDEX_YIELD_EVERY === 0) yield;
      const file = sortedFiles[fileIndex]!;
      const literals = this.collectClassDefLiterals(file);
      if (literals.length === 0) continue;
      this.classDefLiteralsByFile.set(file.path, literals);
      this.classDefLiterals.push(...literals);
    }
  }

  private getTargetClassDeclarations(
    file: IndexedFile,
    className: string,
  ): ProjectClassDeclaration[] {
    return file.parse.symbols.classes
      .filter((decl) => decl.name === className)
      .map((decl) => ({ file, decl }));
  }

  private collectClassDefLiterals(file: IndexedFile): ClassDefLiteral[] {
    const calls = file.parse.symbols.calls;
    const excludedRanges = calls
      .filter(
        (call) =>
          call.isRem ||
          call.methodName === 'assignModule' ||
          (call.receiverKind === 'main' &&
            (call.methodName === 'process' || call.methodName === 'eval')),
      )
      .map((call) => call.range);
    const results: ClassDefLiteral[] = [];
    const visit = (node: CstNode): void => {
      const isRound =
        node.type === 'RoundConstructor' ||
        node.type === 'ExpressionGroup' ||
        (node.type === 'ArgumentGroup' && node.detail?.syntax === 'round');
      const isSquareLiteral =
        node.type === 'SquareConstructor' ||
        (node.type === 'ArgumentGroup' && node.detail?.syntax === 'square');
      if (isRound) {
        this.scanExpressionClassDefLiterals(file, node, results, excludedRanges);
      } else if (isSquareLiteral) {
        this.scanClassDefLiteralContainer(file, node, results, excludedRanges);
      }
      for (const child of node.children) {
        if (child.node) visit(child.node);
      }
    };
    visit(file.parse.root);
    return results;
  }

  private acceptClassDefLiteral(
    file: IndexedFile,
    start: number,
    end: number,
    results: ClassDefLiteral[],
    excludedRanges: Range[],
  ): void {
    while (start < end && /\s/.test(file.text[start]!)) start++;
    while (end > start && /\s/.test(file.text[end - 1]!)) end--;
    if (end <= start) return;
    const raw = file.text.slice(start, end);
    if (!CLASS_DEF_LITERAL_RE.test(raw)) return;
    const range = { start, end };
    if (
      excludedRanges.some(
        (outer) => range.start >= outer.start && range.end <= outer.end,
      )
    ) {
      return;
    }
    const classDef = this.parseClassDef(raw, start, file, 'literal');
    const targetFile = classDef?.targetPath
      ? this.files.get(classDef.targetPath)
      : undefined;
    if (!classDef || !targetFile) return;
    const declarations = this.getTargetClassDeclarations(targetFile, classDef.className);
    if (declarations.length === 0) return;
    results.push({ file, classDef, targetFile, declarations });
  }

  private scanClassDefLiteralContainer(
    file: IndexedFile,
    node: CstNode,
    results: ClassDefLiteral[],
    excludedRanges: Range[],
  ): void {
    let componentStart: number | undefined;
    let componentEnd: number | undefined;
    let hasDynamicContent = false;
    const extend = (start: number, end: number): void => {
      if (componentStart === undefined || start < componentStart) componentStart = start;
      if (componentEnd === undefined || end > componentEnd) componentEnd = end;
    };
    const finalize = (): void => {
      if (
        !hasDynamicContent &&
        componentStart !== undefined &&
        componentEnd !== undefined
      ) {
        this.acceptClassDefLiteral(
          file,
          componentStart,
          componentEnd,
          results,
          excludedRanges,
        );
      }
      componentStart = undefined;
      componentEnd = undefined;
      hasDynamicContent = false;
    };
    for (const child of node.children) {
      if (child.token) {
        const token = child.token;
        if (token.kind === 'text') {
          let partStart = 0;
          for (let i = 0; i <= token.text.length; i++) {
            if (i === token.text.length || token.text[i] === ';') {
              if (i > partStart) {
                extend(token.start + partStart, token.start + i);
              }
              if (i < token.text.length) finalize();
              partStart = i + 1;
            }
          }
          continue;
        }
        if (token.kind === 'punctuation') {
          if (token.text === ';') finalize();
          continue;
        }
        if (token.kind === 'whitespace' || token.kind === 'newline') {
          extend(token.start, token.end);
          continue;
        }
        if (token.kind === 'comment') {
          finalize();
          continue;
        }
        hasDynamicContent = true;
        extend(token.start, token.end);
        continue;
      }
      if (child.node) {
        hasDynamicContent = true;
        extend(child.node.start, child.node.end);
      }
    }
    finalize();
  }

  private scanExpressionClassDefLiterals(
    file: IndexedFile,
    node: CstNode,
    results: ClassDefLiteral[],
    excludedRanges: Range[],
  ): void {
    let runStart: number | undefined;
    let runEnd: number | undefined;
    let rejectLeft = false;
    let previousNodeEnd: number | undefined;
    const finalizeRun = (rightAdjacent: boolean): void => {
      if (
        runStart !== undefined &&
        runEnd !== undefined &&
        !rejectLeft &&
        !rightAdjacent
      ) {
        this.acceptClassDefLiteral(file, runStart, runEnd, results, excludedRanges);
      }
      runStart = undefined;
      runEnd = undefined;
      rejectLeft = false;
    };
    for (const child of node.children) {
      if (child.node) {
        finalizeRun(runEnd !== undefined && runEnd === child.node.start);
        previousNodeEnd = child.node.end;
        continue;
      }
      const token = child.token;
      if (!token) continue;
      if (
        token.kind === 'whitespace' ||
        token.kind === 'newline' ||
        token.kind === 'comment'
      ) {
        finalizeRun(false);
        previousNodeEnd = undefined;
        continue;
      }
      if (token.kind === 'escape') {
        finalizeRun(runEnd !== undefined && runEnd === token.start);
        previousNodeEnd = token.end;
        continue;
      }
      if (token.kind === 'punctuation' && token.text !== ':') {
        finalizeRun(false);
        previousNodeEnd = undefined;
        continue;
      }
      if (
        token.kind === 'operator' &&
        token.text !== '/' &&
        token.text !== '\\' &&
        token.text !== '-'
      ) {
        finalizeRun(false);
        previousNodeEnd = undefined;
        continue;
      }
      if (runStart === undefined) {
        runStart = token.start;
        runEnd = token.end;
        rejectLeft = previousNodeEnd !== undefined && previousNodeEnd === token.start;
        previousNodeEnd = undefined;
      } else {
        runEnd = Math.max(runEnd!, token.end);
      }
    }
    finalizeRun(false);
  }

  private addOrmFieldDeclaration(declaration: OrmFieldDeclaration): void {
    this.ormFieldDeclarationsCache = undefined;
    const exists = this.ormFields.some(
      (entry) =>
        entry.file === declaration.file &&
        entry.className === declaration.className &&
        entry.name === declaration.name &&
        entry.range.start === declaration.range.start &&
        entry.range.end === declaration.range.end,
    );
    if (!exists) {
      this.ormFields.push(declaration);
      this.addOrmFieldName(declaration.className, declaration.name);
    }
  }

  private addOrmFieldName(className: string, name: string): void {
    let names = this.ormFieldNamesByClass.get(className);
    if (!names) {
      names = new Set<string>();
      this.ormFieldNamesByClass.set(className, names);
    }
    names.add(name);
  }

  private rebuildOrmFieldNamesByClass(): void {
    this.ormFieldNamesByClass.clear();
    for (const declaration of this.ormFields) {
      this.addOrmFieldName(declaration.className, declaration.name);
    }
  }

  private addHashKeyDeclarations(entries: HashEntryInfo[]): void {
    for (const entry of entries) {
      if (!entry.file || !entry.range) continue;
      let list = this.hashKeyDeclarationsByFile.get(entry.file.path);
      if (!list) {
        list = [];
        this.hashKeyDeclarationsByFile.set(entry.file.path, list);
      }
      const exists = list.some(
        (existing) =>
          existing.name === entry.name &&
          existing.range?.start === entry.range?.start &&
          existing.range?.end === entry.range?.end,
      );
      if (!exists) list.push(entry);
    }
  }

  getOrmFieldDeclarations(isCancelled?: CancellationCheck): OrmFieldDeclaration[] {
    if (isCancelled?.()) return [];
    if (this.ormFieldDeclarationsCache) return this.ormFieldDeclarationsCache.slice();
    const out: OrmFieldDeclaration[] = [];
    for (const declaration of this.ormFields) {
      if (isCancelled?.()) return [];
      if (!this.isIgnoredPath(declaration.file.path)) out.push(declaration);
    }
    this.ormFieldDeclarationsCache = out;
    return out;
  }

  findOrmFieldDeclarationAt(
    file: IndexedFile,
    offset: number,
  ): OrmFieldDeclaration | undefined {
    return this.ormFields.find(
      (declaration) =>
        declaration.file.path === file.path &&
        offset >= declaration.range.start &&
        offset <= declaration.range.end,
    );
  }

  findHashKeyDeclarationAt(file: IndexedFile, offset: number): HashEntryInfo | undefined {
    const entries = this.hashKeyDeclarationsByFile.get(file.path);
    if (!entries) return undefined;
    return entries.find(
      (entry) =>
        entry.range !== undefined && offset >= entry.range.start && offset <= entry.range.end,
    );
  }

  private classLineage(className: string): string[] {
    const result = [className];
    const seen = new Set(result);
    for (const cls of [
      ...this.getClassAncestors(className),
      ...this.getClassMixins(className),
    ]) {
      if (seen.has(cls)) continue;
      seen.add(cls);
      result.push(cls);
    }
    return result;
  }

  private classFieldNames(className: string): Set<string> {
    const names = new Set<string>();
    const classChain = this.classLineage(className);
    for (const cls of classChain) {
      for (const name of this.assignedFieldsByClass.get(cls) ?? []) names.add(name);
      for (const name of this.fieldTypesByClass.get(cls)?.keys() ?? []) names.add(name);
      for (const name of this.constructorManagedFieldsByClass.get(cls) ?? []) names.add(name);
      for (const name of this.constructorOptionFieldTypes.get(cls)?.keys() ?? []) {
        names.add(name);
      }
      for (const name of this.exportedFieldsByClass.get(cls)?.keys() ?? []) names.add(name);
      for (const name of this.modulesByClass.get(cls)?.keys() ?? []) names.add(name);
      for (const name of this.declaredPropertyNamesByClass.get(cls) ?? []) names.add(name);
    }
    for (const cls of classChain) {
      for (const name of this.ormFieldNamesByClass.get(cls) ?? []) names.add(name);
    }
    return names;
  }

  /** Имена полей и модулей класса без явных свойств GET_ и SET_. */
  getKnownStorageFieldNames(className: string): Set<string> {
    const cached = this.knownStorageFieldNamesCache.get(className);
    if (cached) return cached;
    const names = this.classFieldNames(className);
    this.knownStorageFieldNamesCache.set(className, names);
    return names;
  }

  /** Имена полей, свойств и модулей класса с учётом предков и миксинов. */
  getKnownFieldNames(className: string): Set<string> {
    const cached = this.knownFieldNamesCache.get(className);
    if (cached) return cached;
    const names = this.classFieldNames(className);
    for (const cls of this.classLineage(className)) {
      for (const methodName of this.methodsByClass.get(cls)?.keys() ?? []) {
        if (methodName.startsWith('GET_') || methodName.startsWith('SET_')) {
          names.add(methodName.slice(4));
        }
      }
    }
    this.knownFieldNamesCache.set(className, names);
    return names;
  }

  getAssignedModuleClasses(className: string): string[] {
    const result: string[] = [];
    for (const cls of this.classLineage(className)) {
      for (const binding of this.modulesByClass.get(cls)?.values() ?? []) {
        if (!result.includes(binding.className)) result.push(binding.className);
      }
    }
    return result;
  }

  /** Имена полей, свойств, модулей и методов класса с учётом предков и миксинов. */
  getKnownMemberNames(className: string): Set<string> {
    const cached = this.knownMemberNamesCache.get(className);
    if (cached) return cached;
    const names = new Set(this.getKnownFieldNames(className));
    for (const cls of this.classLineage(className)) {
      for (const methodName of this.methodsByClass.get(cls)?.keys() ?? []) {
        names.add(methodName);
      }
    }
    this.knownMemberNamesCache.set(className, names);
    return names;
  }

  isKnownGlobalField(name: string): boolean {
    return this.globalFieldNames.has(name);
  }

  hasDynamicProperties(className: string): boolean {
    return this.classLineage(className).some((cls) => this.dynamicPropertyClasses.has(cls));
  }

  private addStaticAssignment(
    className: string,
    fieldName: string,
    file: IndexedFile,
    range: Range,
  ): void {
    let byField = this.staticAssignmentsByClass.get(className);
    if (!byField) {
      byField = new Map();
      this.staticAssignmentsByClass.set(className, byField);
    }
    const list = byField.get(fieldName) ?? [];
    if (
      !list.some(
        (entry) =>
          entry.file === file &&
          entry.range.start === range.start &&
          entry.range.end === range.end,
      )
    ) {
      list.push({ file, range });
    }
    byField.set(fieldName, list);
  }

  private *staticFieldWriteEntries(file: IndexedFile): Generator<{
    className: string;
    fieldName: string;
    range: Range;
    file: IndexedFile;
    node: CstNode;
  }> {
    for (const field of file.parse.symbols.staticFields) {
      if (field.dynamic || field.kind !== 'write' || !field.fieldName || !field.fieldRange) continue;
      const classNames =
        field.className === 'BASE'
          ? this.getStaticFieldClassNames(file, 'BASE', field.range.start)
          : field.className
            ? [field.className]
            : [];
      for (const className of classNames) {
        yield {
          className,
          fieldName: field.fieldName,
          range: field.fieldRange,
          file,
          node: field.node,
        };
      }
    }
    for (const occurrence of file.parse.symbols.variables) {
      if (
        occurrence.kind !== 'write' ||
        occurrence.rawName !== 'CLASS' ||
        occurrence.propertyChain.length !== 1
      ) {
        continue;
      }
      const fieldName = occurrence.propertyChain[0];
      const range = occurrence.propertyNameRanges[0];
      if (!fieldName || !range) continue;
      const className = this.classNameAtParse(file, occurrence.range.start);
      if (!className || className === 'MAIN') continue;
      yield { className, fieldName, range, file, node: occurrence.node };
    }
  }

  getStaticFieldClassNames(file: IndexedFile, rawClassName: string, offset: number): string[] {
    if (rawClassName !== 'BASE') return rawClassName ? [rawClassName] : [];
    const owner = this.classNameAtParse(file, offset);
    if (!owner) return [];
    const bases = this.getClassBases(owner);
    if (bases.length > 0) return bases;
    const catalogBase = this.snapshot.classByName.get(owner)?.base;
    return catalogBase ? [catalogBase] : [];
  }

  private staticAssignmentData(
    className: string,
    fieldName: string,
  ): {
    ownerClassName?: string;
    assignments: StaticFieldAssignment[];
    exportedFields: ExportedFieldBinding[];
    types: StaticValue[];
  } {
    const assignments: StaticFieldAssignment[] = [];
    const exportedFields: ExportedFieldBinding[] = [];
    const types: StaticValue[] = [];
    let ownerClassName: string | undefined;
    const seenAssignments = new Set<string>();
    for (const cls of this.classLineage(className)) {
      const list = this.staticAssignmentsByClass.get(cls)?.get(fieldName);
      if (list && list.length > 0) {
        ownerClassName ??= cls;
        for (const assignment of list) {
          const key = `${assignment.file.path}|${assignment.range.start}|${assignment.range.end}`;
          if (seenAssignments.has(key)) continue;
          seenAssignments.add(key);
          assignments.push(assignment);
        }
      }
      const fieldTypes = this.staticFieldTypesByClass.get(cls)?.get(fieldName);
      if (fieldTypes && fieldTypes.length > 0) types.push(...fieldTypes);
      const exported = this.exportedFieldsByClass.get(cls)?.get(fieldName);
      if (exported) {
        ownerClassName ??= cls;
        exportedFields.push(this.exportedFieldBinding(cls, fieldName, exported));
      }
    }
    return {
      ...(ownerClassName ? { ownerClassName } : {}),
      assignments,
      exportedFields,
      types: this.dedupeStaticValues(types),
    };
  }

  private staticPrimitiveValue(type: StaticFieldType): StaticValue {
    return { kind: 'primitive', name: type };
  }

  private catalogFieldStaticValues(field: StaticFieldDefinition): StaticValue[] {
    if (!field.type) return [];
    if (field.type === 'hash') {
      const entries: HashEntryInfo[] = (field.keys ?? []).map((key) => ({
        name: key.name,
        ...(key.type ? { valueTypes: [this.staticPrimitiveValue(key.type)] } : {}),
      }));
      return [{ kind: 'hash', ...(entries.length > 0 ? { entries } : {}) }];
    }
    return [this.staticPrimitiveValue(field.type)];
  }

  private findCatalogStaticField(
    className: string,
    fieldName: string,
  ): { cls: NormalizedClass; field: StaticFieldDefinition } | undefined {
    let cls = this.snapshot.classByName.get(className);
    const visited = new Set<string>();
    while (cls && !visited.has(cls.name)) {
      visited.add(cls.name);
      const field = cls.fields?.find((entry) => entry.name === fieldName);
      if (field) return { cls, field };
      cls = cls.base ? this.snapshot.classByName.get(cls.base) : undefined;
    }
    return undefined;
  }

  private resolveStaticFieldInClasses(
    candidateClasses: string[],
    fieldName: string,
  ): StaticFieldTarget | undefined {
    for (const candidate of candidateClasses) {
      const explicit = this.findExplicitProperty(candidate, fieldName);
      if (explicit) {
        const declaration = explicit.getters[0] ?? explicit.setters[0];
        const ownerClassName = declaration?.method.className ?? candidate;
        const data = this.staticAssignmentData(candidate, fieldName);
        const types = this.dedupeStaticValues([
          ...data.types,
          ...explicit.getters.flatMap((getter) => this.inferMethodReturnTypes(getter)),
        ]);
        return {
          className: ownerClassName,
          fieldName,
          origin: 'project',
          explicit: true,
          getters: explicit.getters,
          setters: explicit.setters,
          assignments: data.assignments,
          exportedFields: data.exportedFields,
          types,
        };
      }
      const data = this.staticAssignmentData(candidate, fieldName);
      if (data.assignments.length > 0 || data.exportedFields.length > 0) {
        const ownerClassName = data.ownerClassName ?? candidate;
        const ownerTypes = this.fieldTypesByClass.get(ownerClassName)?.get(fieldName) ?? [];
        return {
          className: ownerClassName,
          fieldName,
          origin: 'project',
          explicit: false,
          getters: [],
          setters: [],
          assignments: data.assignments,
          exportedFields: data.exportedFields,
          types: this.dedupeStaticValues([...data.types, ...ownerTypes]),
        };
      }
      const catalog = this.findCatalogStaticField(candidate, fieldName);
      if (catalog) {
        return {
          className: catalog.cls.name,
          fieldName,
          origin: 'catalog',
          explicit: false,
          getters: [],
          setters: [],
          assignments: [],
          exportedFields: [],
          catalogField: catalog.field,
          catalogClass: catalog.cls,
          types: this.catalogFieldStaticValues(catalog.field),
        };
      }
    }
    return undefined;
  }

  resolveStaticFieldByName(className: string, fieldName: string): StaticFieldTarget | undefined {
    return this.resolveStaticFieldInClasses([className], fieldName);
  }

  resolveStaticField(
    file: IndexedFile,
    occurrence: Pick<StaticFieldOccurrence, 'className' | 'range'> & {
      fieldName?: string;
      dynamic?: boolean;
    },
  ): StaticFieldTarget | undefined {
    if (occurrence.dynamic || !occurrence.fieldName) return undefined;
    const candidates = this.getStaticFieldClassNames(file, occurrence.className, occurrence.range.start);
    if (candidates.length === 0) return undefined;
    return this.resolveStaticFieldInClasses(candidates, occurrence.fieldName);
  }

  staticFieldFromClassVariable(
    file: IndexedFile,
    occurrence: VariableOccurrence,
  ): StaticFieldOccurrence | undefined {
    if (occurrence.rawName !== 'CLASS' || occurrence.propertyChain.length === 0) return undefined;
    const className = this.classNameAtParse(file, occurrence.range.start);
    if (!className) return undefined;
    const fieldName = occurrence.propertyChain[0];
    const fieldRange = occurrence.propertyNameRanges[0];
    if (!fieldName || !fieldRange) return undefined;
    return {
      className,
      classRange: occurrence.nameRange,
      dynamic: false,
      fieldName,
      fieldRange,
      braced: false,
      range: occurrence.range,
      kind: occurrence.kind === 'write' ? 'write' : 'read',
      propertyChain: occurrence.propertyChain.slice(1),
      propertyNameRanges: occurrence.propertyNameRanges.slice(1),
      node: occurrence.node,
    };
  }

  findStaticFieldHitAt(file: IndexedFile, offset: number): StaticFieldOccurrenceHit | undefined {
    let best: { hit: StaticFieldOccurrenceHit; length: number } | undefined;
    const consider = (hit: StaticFieldOccurrenceHit, range: Range): void => {
      const length = range.end - range.start;
      if (!best || length < best.length) best = { hit, length };
    };
    for (const occurrence of file.parse.symbols.staticFields) {
      if (offset >= occurrence.classRange.start && offset <= occurrence.classRange.end) {
        consider({ occurrence, part: 'class' }, occurrence.classRange);
      }
      if (occurrence.dynamic) continue;
      if (
        occurrence.fieldRange &&
        offset >= occurrence.fieldRange.start &&
        offset <= occurrence.fieldRange.end
      ) {
        consider({ occurrence, part: 'field' }, occurrence.fieldRange);
      }
      for (let i = 0; i < occurrence.propertyNameRanges.length; i++) {
        const range = occurrence.propertyNameRanges[i]!;
        if (offset >= range.start && offset <= range.end) {
          consider({ occurrence, part: 'property', segmentIndex: i }, range);
        }
      }
    }
    for (const occurrence of file.parse.symbols.variables) {
      const synthetic = this.staticFieldFromClassVariable(file, occurrence);
      if (!synthetic) continue;
      const fieldRange = synthetic.fieldRange;
      if (fieldRange && offset >= fieldRange.start && offset <= fieldRange.end) {
        consider({ occurrence: synthetic, part: 'field' }, fieldRange);
      }
      for (let i = 0; i < synthetic.propertyNameRanges.length; i++) {
        const range = synthetic.propertyNameRanges[i]!;
        if (offset >= range.start && offset <= range.end) {
          consider({ occurrence: synthetic, part: 'property', segmentIndex: i }, range);
        }
      }
    }
    return best?.hit;
  }

  getStaticFieldNames(className: string): string[] {
    const names = new Set<string>();
    for (const cls of this.classLineage(className)) {
      for (const methodName of this.methodsByClass.get(cls)?.keys() ?? []) {
        if (methodName.startsWith('GET_') || methodName.startsWith('SET_')) {
          names.add(methodName.slice(4));
        }
      }
      for (const name of this.staticAssignmentsByClass.get(cls)?.keys() ?? []) names.add(name);
      for (const name of this.staticFieldTypesByClass.get(cls)?.keys() ?? []) names.add(name);
      for (const name of this.exportedFieldsByClass.get(cls)?.keys() ?? []) names.add(name);
    }
    let catalogClass = this.snapshot.classByName.get(className);
    const visited = new Set<string>();
    while (catalogClass && !visited.has(catalogClass.name)) {
      visited.add(catalogClass.name);
      for (const field of catalogClass.fields ?? []) names.add(field.name);
      catalogClass = catalogClass.base
        ? this.snapshot.classByName.get(catalogClass.base)
        : undefined;
    }
    return [...names].sort();
  }

  resolveStaticFieldPathSegment(
    file: IndexedFile,
    occurrence: StaticFieldOccurrence,
    segmentIndex: number,
  ): ChainSegmentResolution {
    if (occurrence.dynamic || segmentIndex < 0 || segmentIndex >= occurrence.propertyChain.length) {
      return emptySegmentResolution();
    }
    const target = this.resolveStaticField(file, occurrence);
    if (!target) return emptySegmentResolution();
    const contextClass = this.classNameAtParse(file, occurrence.range.start);
    let types = target.types;
    for (let i = 0; i <= segmentIndex; i++) {
      const propName = occurrence.propertyChain[i]!;
      const resolution = this.resolvePropertyOnTypes(
        types,
        propName,
        contextClass,
        i === occurrence.propertyChain.length - 1 && occurrence.kind !== 'write',
      );
      if (i === segmentIndex) return resolution;
      types = resolution.types;
      if (types.length === 0) return emptySegmentResolution();
    }
    return emptySegmentResolution();
  }

  getStaticFieldPathTypes(
    contextClassName: string,
    className: string,
    fieldName: string,
    path: string[],
  ): StaticValue[] {
    const target = this.resolveStaticFieldByName(className, fieldName);
    if (!target) return [];
    let types = target.types;
    for (const propName of path) {
      if (types.length === 0) break;
      const resolution = this.resolvePropertyOnTypes(types, propName, contextClassName, false);
      types = resolution.types;
    }
    return types;
  }

  findStaticFieldOccurrences(
    target: StaticFieldTarget,
    isCancelled?: CancellationCheck,
  ): Array<{ file: IndexedFile; range: Range; kind: 'read' | 'write' }> {
    const result: Array<{ file: IndexedFile; range: Range; kind: 'read' | 'write' }> = [];
    const resolveCache = new Map<string, StaticFieldTarget | undefined>();
    const matches = (file: IndexedFile, occurrence: StaticFieldOccurrence): boolean => {
      if (occurrence.dynamic || occurrence.fieldName !== target.fieldName) return false;
      const owner = this.classNameAtParse(file, occurrence.range.start);
      const key = `${occurrence.className}\0${occurrence.fieldName}\0${owner}`;
      let resolved = resolveCache.get(key);
      if (!resolveCache.has(key)) {
        resolved = this.resolveStaticField(file, occurrence);
        resolveCache.set(key, resolved);
      }
      if (!resolved || resolved.origin !== target.origin) return false;
      if (target.origin === 'project') return resolved.className === target.className;
      return (
        resolved.catalogClass?.name === target.catalogClass?.name &&
        resolved.catalogField?.name === target.catalogField?.name
      );
    };
    for (const file of this.getFiles()) {
      if (isCancelled?.()) return [];
      for (const occurrence of file.parse.symbols.staticFields) {
        if (this.isDynamicOffset(file, occurrence.range.start)) continue;
        if (!matches(file, occurrence)) continue;
        if (!occurrence.fieldRange) continue;
        result.push({ file, range: occurrence.fieldRange, kind: occurrence.kind });
      }
      for (const occurrence of file.parse.symbols.variables) {
        const synthetic = this.staticFieldFromClassVariable(file, occurrence);
        if (!synthetic?.fieldRange) continue;
        if (this.isDynamicOffset(file, synthetic.range.start)) continue;
        if (!matches(file, synthetic)) continue;
        result.push({ file, range: synthetic.fieldRange, kind: synthetic.kind });
      }
    }
    return result;
  }

  resolveClassProperty(className: string, propName: string): ChainSegmentResolution {
    return this.resolvePropertyOnTypes(
      [{ kind: 'class', className }],
      propName,
      className,
    );
  }

  findModuleBinding(
    className: string,
    moduleName: string,
  ): ChainModuleBinding | undefined {
    return this.findChainModuleBinding(className, moduleName);
  }

  getModuleClassDeclarations(binding: ChainModuleBinding): ProjectClassDeclaration[] {
    const classDef = binding.classDef;
    if (classDef?.path) {
      const targetFile = classDef.targetPath
        ? this.files.get(classDef.targetPath)
        : undefined;
      if (!targetFile) return [];
      return targetFile.parse.symbols.classes
        .filter((decl) => decl.name === binding.className)
        .map((decl) => ({ file: targetFile, decl }));
    }
    const targetPath = classDef?.targetPath;
    if (targetPath) {
      const targetFile = this.files.get(targetPath);
      if (targetFile) {
        const inFile = targetFile.parse.symbols.classes
          .filter((decl) => decl.name === binding.className)
          .map((decl) => ({ file: targetFile, decl }));
        if (inFile.length > 0) return inFile;
      }
    }
    return this.findClassDeclarations(binding.className);
  }

  findModuleClassDefAt(
    file: IndexedFile,
    offset: number,
  ): { binding: ChainModuleBinding; part: 'path' | 'class' | 'name' } | undefined {
    for (const binding of this.getModuleBindings()) {
      if (binding.file.path !== file.path) continue;
      const classDef = binding.classDef;
      if (classDef) {
        if (
          classDef.pathRange &&
          offset >= classDef.pathRange.start &&
          offset <= classDef.pathRange.end
        ) {
          return { binding, part: 'path' };
        }
        if (
          classDef.classNameRange &&
          offset >= classDef.classNameRange.start &&
          offset <= classDef.classNameRange.end
        ) {
          return { binding, part: 'class' };
        }
      }
      if (offset >= binding.range.start && offset <= binding.range.end) {
        return { binding, part: 'name' };
      }
    }
    return undefined;
  }

  private findChainModuleBinding(
    className: string,
    moduleName: string,
  ): ChainModuleBinding | undefined {
    const visited = new Set<string>();
    const visit = (cls: string): ChainModuleBinding | undefined => {
      if (visited.has(cls)) return undefined;
      visited.add(cls);
      if (!this.chainClasses.has(cls)) return undefined;
      const found = this.modulesByClass.get(cls)?.get(moduleName);
      if (found) return found;
      for (const base of this.baseByClass.get(cls) ?? []) {
        const inherited = visit(base);
        if (inherited) return inherited;
      }
      return undefined;
    };
    return visit(className);
  }

  private resolveChainRootClasses(file: IndexedFile, call: CallSite): string[] {
    const segments = call.receiverSegments;
    if (!segments || segments.length === 0) return [];
    const first = segments[0];
    if (!first) return [];
    const method = call.enclosingMethod;
    const normalized = first.startsWith('$') ? first.slice(1) : first;
    if (normalized === 'self' || normalized === 'this') {
      return method ? [method.className] : [];
    }
    if (normalized === 'core') {
      const owner = method?.className;
      if (owner && this.modelChainClasses.has(owner)) {
        const resolution = this.resolvePropertyOnTypes(
          [{ kind: 'class', className: owner }],
          'core',
          owner,
        );
        if (resolution.core || resolution.explicit || resolution.fields.length > 0) {
          return this.coreRootsFromClassNames(
            staticValueClasses(resolution.types).map((value) => value.className),
          );
        }
      }
    }
    const defaultClasses = this.templateDefaultReceiverClasses(file, normalized);
    if (defaultClasses.length > 0) return defaultClasses;
    const varName = normalized;
    const local = this.inferVariableType(file, varName, call.range.start, method);
    if (local) return [local];
    return [...(this.variableClassTypes.get(varName) ?? [])];
  }

  private resolveChainClasses(
    file: IndexedFile,
    call: CallSite,
    moduleNames: string[],
  ): string[] {
    let classes = new Set(this.resolveChainRootClasses(file, call));
    for (const moduleName of moduleNames) {
      const next = new Set<string>();
      for (const className of classes) {
        const binding = this.findChainModuleBinding(className, moduleName);
        if (binding) next.add(binding.className);
      }
      classes = next;
      if (classes.size === 0) break;
    }
    return [...classes];
  }

  findChainSegmentAt(file: IndexedFile, call: CallSite, offset: number): number | undefined {
    if (!call.receiverRange || !call.receiverSegments || call.receiverSegments.length === 0) {
      return undefined;
    }
    let cursor = call.receiverRange.start;
    for (let i = 0; i < call.receiverSegments.length; i++) {
      const segment = call.receiverSegments[i];
      const start = file.text.indexOf(segment, cursor);
      if (start < 0 || start >= call.receiverRange.end) return undefined;
      const end = start + segment.length;
      if (offset >= start && offset <= end) return i;
      cursor = end;
    }
    return undefined;
  }

  resolveChainPropertyTargets(
    file: IndexedFile,
    call: CallSite,
    segmentIndex: number,
  ): ChainPropertyTarget[] {
    if (
      !call.receiverSegments ||
      segmentIndex < 1 ||
      segmentIndex >= call.receiverSegments.length
    ) {
      return [];
    }
    const parentClasses = this.resolveChainClasses(
      file,
      call,
      call.receiverSegments.slice(1, segmentIndex),
    );
    const moduleName = call.receiverSegments[segmentIndex];
    const targets: ChainPropertyTarget[] = [];
    const seen = new Set<string>();
    for (const parent of parentClasses) {
      const binding = this.findChainModuleBinding(parent, moduleName);
      if (!binding || seen.has(binding.className)) continue;
      seen.add(binding.className);
      targets.push({ className: binding.className, binding });
    }
    return targets;
  }

  updateOpenDocument(uri: string, text: string, parsed: ParseResult): void {
    runStepsSync(this.updateOpenDocumentSteps(uri, text, parsed));
  }

  updateOpenDocumentSync(
    uri: string,
    text: string,
    parsed: ParseResult,
    rebuildMetadata = false,
  ): void {
    runStepsSync(this.updateOpenDocumentSteps(uri, text, parsed, rebuildMetadata));
  }

  removeOpenDocumentOverrideSync(uri: string): void {
    runStepsSync(this.removeOpenDocumentOverrideSteps(uri));
  }

  async updateOpenDocumentAsync(
    uri: string,
    text: string,
    parsed: ParseResult,
    isCancelled?: CancellationCheck,
    rebuildMetadata = true,
  ): Promise<void> {
    if (
      !(await runStepsAsync(
        this.updateOpenDocumentSteps(uri, text, parsed, rebuildMetadata),
        isCancelled,
      ))
    ) {
      this.initialized = false;
    }
  }

  private *updateOpenDocumentSteps(
    uri: string,
    text: string,
    parsed: ParseResult,
    rebuildMetadata = true,
  ): Generator<void, void, void> {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return;
    let effectiveParsed = parsed;
    if (isTemplateFilePath(filePath)) {
      const expectedClass = templateClassNameForFile(filePath);
      if (
        !parsed.isTemplate ||
        parsed.symbols.methods.some((method) => method.className !== expectedClass)
      ) {
        effectiveParsed = parse(text, { file: filePath });
        this.stats.filesParsed++;
      }
    }
    const existing = this.files.get(filePath);
    const previousFile = existing ? { ...existing } : undefined;
    const previousParse = existing?.parse;
    const file: IndexedFile = existing ?? {
      path: filePath,
      uri: toUri(filePath),
      text,
      parse: effectiveParsed,
      external: false,
    };
    file.text = text;
    file.parse = effectiveParsed;
    this.parseCache.set(filePath, { text, parse: effectiveParsed });
    this.overlays.set(filePath, { uri: file.uri, text, parse: effectiveParsed });
    if (!existing && this.isIgnoredPath(filePath)) return;
    this.files.set(filePath, file);
    this.invalidateDerivedCaches();
    this.indexSuffixPath(filePath);
    // Если открытый файл меняет литеральные мутации CLASS_PATH, обновляем индекс
    // (parse cache и оверлеи делают это дешёвым и сохраняют unsaved-текст).
    if (
      this.classPathSourcePaths.has(filePath) ||
      path.basename(filePath).toLowerCase() === 'auto.p' ||
      this.fileHasClassPathMutation(file)
    ) {
      const previousClassPath = this.classPath.join('\0');
      const previousDynamic = this.hasDynamicClassPathMutation;
      const newClassPath = yield* this.computeClassPathSteps(this.documentRoot);
      if (
        newClassPath.join('\0') !== previousClassPath ||
        this.hasDynamicClassPathMutation !== previousDynamic
      ) {
        yield* this.initializeSteps();
        return;
      }
    }
    // Обновляем символы и рёбра изменённого файла без полного пересканирования и
    // пересчитываем подавление пользовательских @use/@autouse при правке документа.
    const previousCustomUse = this.hasCustomUse;
    this.hasCustomUse = yield* this.computeCustomUseSteps();
    if (this.hasCustomUse) {
      this.edges = [];
    } else if (previousCustomUse) {
      this.edges = [];
      let iterations = 0;
      while (iterations++ < MAX_LOAD_PASSES) {
        const filesBefore = this.files.size;
        const currentFiles = [...this.files.values()];
        for (let i = 0; i < currentFiles.length; i++) {
          if (i > 0 && i % INDEX_YIELD_EVERY === 0) yield;
          this.resolveIncludesForFile(currentFiles[i]!);
        }
        if (this.files.size === filesBefore) break;
      }
    } else {
      this.edges = this.edges.filter((e) => e.fromPath !== filePath);
      this.resolveIncludesForFile(file);
    }
    this.resolveTemplateEdgesForFile(file);
    if (rebuildMetadata) {
      yield* this.rebuildSymbolsSteps();
      return;
    }
    this.updateCoreSymbolsForFile(filePath, previousParse, file);
    if (
      this.initialized &&
      (!previousFile || !this.updateMetadataIncrementally(previousFile, file))
    ) {
      yield* this.rebuildSymbolsSteps();
    }
  }

  async removeOpenDocumentOverrideAsync(
    uri: string,
    isCancelled?: CancellationCheck,
  ): Promise<void> {
    if (!(await runStepsAsync(this.removeOpenDocumentOverrideSteps(uri), isCancelled))) {
      this.initialized = false;
    }
  }

  private *removeOpenDocumentOverrideSteps(uri: string): Generator<void, void, void> {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return;
    this.overlays.delete(filePath);
    const existing = this.files.get(filePath);
    if (!existing) return;
    if (this.isIgnoredPath(filePath)) {
      this.removeIndexedFile(filePath);
      if (this.initialized) yield* this.rebuildSymbolsSteps();
      return;
    }
    let text: string;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch {
      this.removeIndexedFile(filePath);
      if (this.initialized) yield* this.rebuildSymbolsSteps();
      return;
    }
    const parsed = this.parseCached(filePath, text);
    const previousFile = { ...existing };
    const previousParse = existing.parse;
    existing.text = text;
    existing.parse = parsed;
    this.invalidateDerivedCaches();
    this.updateCoreSymbolsForFile(filePath, previousParse, existing);
    this.edges = this.edges.filter((e) => e.fromPath !== filePath);
    this.resolveIncludesForFile(existing);
    this.resolveTemplateEdgesForFile(existing);
    yield* this.resolveAllLinksSteps();
    if (
      this.initialized &&
      !this.updateMetadataIncrementally(previousFile, existing)
    ) {
      yield* this.rebuildSymbolsSteps();
    }
    yield;
  }

  private metadataOptionSignature(file: IndexedFile, entry: OptionEntry): string {
    const text = file.text.slice(
      entry.valueContentRange.start,
      entry.valueContentRange.end,
    );
    const valueType = this.inferLiteralValueType(text, entry.valueSyntax) ?? '';
    const nested = (entry.entries ?? [])
      .map((child) => this.metadataOptionSignature(file, child))
      .join(',');
    return `${entry.key}|${entry.valueSyntax}|${valueType}|${nested}`;
  }

  private metadataSignature(file: IndexedFile): string {
    const parsed = file.parse;
    const parts: string[] = [parsed.isTemplate ? 'T' : 'P'];
    const ormCallRanges = parsed.symbols.calls
      .filter(
        (call) => call.methodName === 'addFields' || call.methodName === 'addField',
      )
      .map((call) => call.range);
    const insideOrmCall = (range: Range): boolean =>
      ormCallRanges.some(
        (ormRange) => range.start >= ormRange.start && range.end <= ormRange.end,
      );
    for (const decl of parsed.symbols.classes) {
      parts.push(
        `C:${decl.name}|${decl.baseName ?? ''}|${decl.options.join(',')}|${decl.isPartial ? 1 : 0}|${decl.allVarsLocal ? 1 : 0}`,
      );
    }
    for (const method of parsed.symbols.methods) {
      parts.push(
        `M:${method.className}|${method.name}|${method.isStatic ? 1 : 0}|${method.implicitMain ? 1 : 0}|${method.allVarsLocal ? 1 : 0}|${method.explicitResult ? 1 : 0}|${method.parameters.map((parameter) => `${parameter.name}:${parameter.kind}`).join(',')}|${method.locals.map((local) => local.name).join(',')}`,
      );
    }
    for (const directive of parsed.symbols.useDirectives) {
      parts.push(`U:${directive.path}`);
    }
    for (const directive of parsed.symbols.templateDirectives) {
      parts.push(`TD:${directive.kind}:${directive.path}`);
    }
    for (const call of parsed.symbols.calls) {
      if (insideOrmCall(call.range)) continue;
      const includeLiteral =
        METADATA_LITERAL_CALLS.has(call.methodName) ||
        (call.callSyntax === 'static' &&
          (call.className === 'pfChainMixin' || call.className === 'pfModelChainMixin') &&
          call.methodName === 'mixin');
      const argumentsSignature = call.parameters
        .map((parameter) => {
          const options = (parameter.optionEntries ?? [])
            .map((entry) => this.metadataOptionSignature(file, entry))
            .join(',');
          const text = file.text.slice(parameter.range.start, parameter.range.end);
          const valueType = this.inferLiteralValueType(text, parameter.syntax) ?? '';
          const rawLiteral = includeLiteral
            ? (parameter.literalText ?? text.trim())
            : '';
          return `${parameter.syntax}|${options}|${valueType}|${rawLiteral}`;
        })
        .join(';');
      parts.push(
        `K:${call.callSyntax}|${call.className ?? ''}|${call.methodName}|${call.receiverKind}|${call.receiverName ?? ''}|${(call.receiverSegments ?? []).join('.')}|${call.separator ?? ''}|${call.isRem ? 1 : 0}|${argumentsSignature}`,
      );
    }
    for (const field of parsed.symbols.staticFields) {
      const putType =
        field.kind === 'write' ? (this.inferPutType(file, field.node) ?? '') : '';
      parts.push(
        `SF:${field.className}|${field.dynamic ? 1 : 0}|${field.fieldName ?? ''}|${field.kind}|${field.propertyChain.join('.')}|${putType}`,
      );
    }
    for (const occurrence of parsed.symbols.variables) {
      if (insideOrmCall(occurrence.range)) continue;
      const method = parsed.enclosingMethod(occurrence.range.start);
      const methodPart = method ? `${method.className}:${method.name}` : '';
      const putType =
        occurrence.kind === 'write' ? (this.inferPutType(file, occurrence.node) ?? '') : '';
      const dollarDot =
        file.text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.'
          ? 1
          : 0;
      parts.push(
        `V:${occurrence.kind}|${occurrence.rawName}|${occurrence.name}|${occurrence.propertyChain.join('.')}|${methodPart}|${putType}|${dollarDot}`,
      );
    }
    return parts.join('\n');
  }

  private updateMetadataIncrementally(
    previousFile: IndexedFile,
    file: IndexedFile,
  ): boolean {
    if (!this.initialized) return false;
    if (this.metadataSignature(previousFile) !== this.metadataSignature(file)) {
      return false;
    }
    this.templateDefaultsCache.clear();
    this.updateTemplateMetadataForFile(file);
    this.updateClassDefLiteralsForFile(file);
    this.updateFileModulesAndExportedFields(file);
    const ormChangedClasses = this.updateFileOrmFields(file);
    this.remapHashRangesForFile(previousFile, file);
    this.updateFileCoreDefinitions(file);
    this.updateFileHashKeys(file);
    this.updateFileForeachBindings(file);
    this.invalidateKnownCachesForClasses(ormChangedClasses);
    this.invalidateInferenceCachesForFile(file.path);
    return true;
  }

  private invalidateKnownCachesForClasses(classes: Set<string>): void {
    if (classes.size === 0) return;
    const affected = new Set(classes);
    for (const name of this.classDeclsByName.keys()) {
      if (affected.has(name)) continue;
      if (this.classLineage(name).some((cls) => affected.has(cls))) affected.add(name);
    }
    for (const cache of [
      this.knownMemberNamesCache,
      this.knownFieldNamesCache,
      this.knownStorageFieldNamesCache,
    ]) {
      for (const key of [...cache.keys()]) {
        if (affected.has(key)) cache.delete(key);
      }
    }
  }

  private invalidateInferenceCachesForFile(filePath: string): void {
    for (const key of [...this.methodReturnTypesCache.keys()]) {
      if (key.startsWith(`${filePath}|`)) this.methodReturnTypesCache.delete(key);
    }
    for (const key of [...this.localStaticTypesCache.keys()]) {
      if (key.startsWith(`strict|${filePath}|`) || key.startsWith(`local|${filePath}|`)) {
        this.localStaticTypesCache.delete(key);
      }
    }
  }

  private remapHashValueRanges(
    values: StaticValue[] | undefined,
    filePath: string,
    mapRange: (range: Range) => Range,
    seenEntries: WeakSet<object>,
  ): void {
    if (!values) return;
    for (const value of values) {
      if (value.kind !== 'hash' || !value.entries) continue;
      for (const entry of value.entries) {
        if (entry.file?.path === filePath && entry.range && !seenEntries.has(entry)) {
          seenEntries.add(entry);
          entry.range = mapRange(entry.range);
        }
        this.remapHashValueRanges(entry.valueTypes, filePath, mapRange, seenEntries);
      }
    }
  }

  private remapHashRangesForFile(previousFile: IndexedFile, file: IndexedFile): void {
    const oldText = previousFile.text;
    const newText = file.text;
    const oldLength = oldText.length;
    const newLength = newText.length;
    let prefix = 0;
    const maxPrefix = Math.min(oldLength, newLength);
    while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < oldLength - prefix &&
      suffix < newLength - prefix &&
      oldText[oldLength - 1 - suffix] === newText[newLength - 1 - suffix]
    ) {
      suffix++;
    }
    const delta = newLength - oldLength;
    const mapOffset = (offset: number): number => {
      if (offset <= prefix) return offset;
      if (offset >= oldLength - suffix) return offset + delta;
      return Math.max(0, Math.min(newLength, prefix + (offset - prefix)));
    };
    const mapRange = (range: Range): Range => ({
      start: mapOffset(range.start),
      end: mapOffset(range.end),
    });
    const seenEntries = new WeakSet<object>();
    for (const byField of this.fieldTypesByClass.values()) {
      for (const values of byField.values()) {
        this.remapHashValueRanges(values, file.path, mapRange, seenEntries);
      }
    }
    for (const byField of this.staticFieldTypesByClass.values()) {
      for (const values of byField.values()) {
        this.remapHashValueRanges(values, file.path, mapRange, seenEntries);
      }
    }
    for (const byField of this.staticAssignmentsByClass.values()) {
      for (const assignments of byField.values()) {
        for (const assignment of assignments) {
          if (assignment.file.path === file.path) {
            assignment.range = mapRange(assignment.range);
          }
        }
      }
    }
    for (const entries of this.hashKeyDeclarationsByFile.values()) {
      for (const entry of entries) {
        if (entry.file?.path === file.path && entry.range && !seenEntries.has(entry)) {
          seenEntries.add(entry);
          entry.range = mapRange(entry.range);
        }
      }
    }
    for (const values of this.assignedPropertyTypes.values()) {
      this.remapHashValueRanges(values, file.path, mapRange, seenEntries);
    }
    for (const bindings of this.foreachBindingsByFile.values()) {
      for (const binding of bindings) {
        this.remapHashValueRanges(binding.valueTypes, file.path, mapRange, seenEntries);
      }
    }
    for (const values of this.methodReturnTypesCache.values()) {
      this.remapHashValueRanges(values, file.path, mapRange, seenEntries);
    }
    for (const values of this.localStaticTypesCache.values()) {
      this.remapHashValueRanges(values, file.path, mapRange, seenEntries);
    }
  }

  private registerTemplateClass(filePath: string, className: string): void {
    this.templateClassByFile.set(filePath, className);
    this.templateDisplayNameByClass.set(className, path.basename(filePath));
    this.templateFileByClass.set(className, filePath);
  }

  private controllerClassesContributedByFile(file: IndexedFile): Set<string> {
    const classes = new Set<string>();
    for (const [className, keys] of this.assignVarKeysByClass) {
      if (keys.some((key) => key.file.path === file.path)) classes.add(className);
    }
    for (const method of file.parse.symbols.methods) {
      if (method.name === 'templateDefaults') classes.add(method.className);
    }
    return classes;
  }

  private expandControllerDescendants(seeds: Set<string>): Set<string> {
    const result = new Set(seeds);
    if (seeds.size === 0) return result;
    for (const className of this.classDeclsByName.keys()) {
      if (result.has(className)) continue;
      if (this.getClassAncestors(className).some((cls) => seeds.has(cls))) {
        result.add(className);
      }
    }
    return result;
  }

  private updateTemplateMetadataForFile(file: IndexedFile): void {
    this.completionMethodNamesCache.clear();
    this.templateContextNamesCache.clear();
    this.templateDefaultsCache.clear();
    const filePath = file.path;
    const previousControllers = this.controllerClassesContributedByFile(file);
    if (this.isTemplateFile(file)) {
      const className = templateClassNameForFile(filePath);
      this.registerTemplateClass(filePath, className);
      this.templateContextUsagesByFile.set(
        filePath,
        this.collectTemplateContextUsages(file),
      );
    } else {
      this.templateClassByFile.delete(filePath);
      const className = templateClassNameForFile(filePath);
      if (this.templateFileByClass.get(className) === filePath) {
        this.templateDisplayNameByClass.delete(className);
        this.templateFileByClass.delete(className);
      }
      this.templateContextUsagesByFile.delete(filePath);
    }
    this.updateTemplatePathRefsForFile(file);
    this.removeAssignVarKeysForFile(filePath);
    if (!this.isTemplateFile(file)) this.collectAssignVarKeys(file);
    const affectedControllers = this.expandControllerDescendants(
      new Set([
        ...previousControllers,
        ...this.controllerClassesContributedByFile(file),
      ]),
    );
    const siteFiles = new Set<string>([filePath]);
    for (const site of this.templateRenderSites) {
      if (site.controllerClass && affectedControllers.has(site.controllerClass)) {
        siteFiles.add(site.file.path);
      }
    }
    this.templateRenderSites = this.templateRenderSites.filter(
      (site) => !siteFiles.has(site.file.path),
    );
    for (const siteFilePath of siteFiles) {
      const siteFile = this.files.get(siteFilePath);
      if (siteFile) this.templateRenderSites.push(...this.collectTemplateRenderSites(siteFile));
    }
    this.rebuildTemplateControllerClasses();
  }

  private updateTemplatePathRefsForFile(file: IndexedFile): void {
    const filePath = file.path;
    const refs = this.collectTemplatePathRefs(file).map((ref) => {
      const targetPath = this.resolveTemplatePath(file.path, ref.path);
      return targetPath ? { ...ref, targetPath } : { ...ref };
    });
    this.templatePathRefsByFile.set(filePath, refs);
    this.templateBaseByFile.delete(filePath);
    this.templateImportsByFile.delete(filePath);
    this.templateRuntimeImportsByFile.delete(filePath);
    if (!this.isTemplateFile(file)) return;
    const baseRefs = refs.filter((ref) => ref.kind === 'base');
    if (baseRefs.length === 1 && baseRefs[0]!.targetPath) {
      this.templateBaseByFile.set(filePath, baseRefs[0]!.targetPath);
    }
    for (const ref of refs) {
      if (!ref.targetPath || ref.kind === 'base') continue;
      if (ref.kind === 'import') {
        const list = this.templateImportsByFile.get(filePath) ?? [];
        list.push(ref.targetPath);
        this.templateImportsByFile.set(filePath, list);
      } else if (ref.kind === 'import-call') {
        const list = this.templateRuntimeImportsByFile.get(filePath) ?? [];
        list.push(ref.targetPath);
        this.templateRuntimeImportsByFile.set(filePath, list);
      }
    }
  }

  private rebuildTemplateControllerClasses(): void {
    this.templateControllerClassesByFile.clear();
    for (const site of this.templateRenderSites) {
      if (!site.controllerClass || !site.targetPath) continue;
      for (const templatePath of this.templateForwardClosure(site.targetPath)) {
        const controllers = this.templateControllerClassesByFile.get(templatePath) ?? [];
        if (!controllers.includes(site.controllerClass)) {
          controllers.push(site.controllerClass);
        }
        this.templateControllerClassesByFile.set(templatePath, controllers);
      }
    }
  }

  private updateClassDefLiteralsForFile(file: IndexedFile): void {
    const literals = this.collectClassDefLiterals(file);
    if (literals.length === 0) this.classDefLiteralsByFile.delete(file.path);
    else this.classDefLiteralsByFile.set(file.path, literals);
    this.classDefLiterals = [...this.classDefLiteralsByFile.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .flatMap(([, entries]) => entries);
  }

  private updateFileModulesAndExportedFields(file: IndexedFile): void {
    this.exportedFieldDeclarationIndexReady = false;
    const filePath = file.path;
    for (const [className, modules] of this.modulesByClass) {
      for (const [name, binding] of modules) {
        if (binding.file.path === filePath) modules.delete(name);
      }
      if (modules.size === 0) this.modulesByClass.delete(className);
    }
    for (const [className, fields] of this.exportedFieldsByClass) {
      for (const [name, binding] of fields) {
        if (binding.file.path === filePath) fields.delete(name);
      }
      if (fields.size === 0) this.exportedFieldsByClass.delete(className);
    }
    for (const call of file.parse.symbols.calls) {
      const owner = call.enclosingMethod?.className;
      if (!owner) continue;
      if (
        call.callSyntax === 'static' &&
        (call.className === 'pfChainMixin' || call.className === 'pfModelChainMixin') &&
        call.methodName === 'mixin'
      ) {
        this.chainClasses.add(owner);
        if (call.className === 'pfModelChainMixin') this.modelChainClasses.add(owner);
        const exported = this.extractExportedFields(file, call);
        if (exported.length > 0) {
          let fields = this.exportedFieldsByClass.get(owner);
          if (!fields) {
            fields = new Map();
            this.exportedFieldsByClass.set(owner, fields);
          }
          for (const field of exported) {
            if (!fields.has(field.name)) {
              fields.set(field.name, {
                file,
                range: field.range,
                ...(field.variableName ? { variableName: field.variableName } : {}),
              });
            }
          }
        }
      }
      if (call.methodName === 'assignModule') {
        this.chainClasses.add(owner);
        const binding = this.parseAssignModuleCall(file, call);
        if (binding) {
          let modules = this.modulesByClass.get(owner);
          if (!modules) {
            modules = new Map();
            this.modulesByClass.set(owner, modules);
          }
          if (!modules.has(binding.name)) modules.set(binding.name, binding);
        }
      }
    }
  }

  private collectOrmFieldDeclarationsForFile(file: IndexedFile): OrmFieldDeclaration[] {
    const declarations: OrmFieldDeclaration[] = [];
    const seen = new Set<string>();
    const add = (className: string, name: string, range: Range): void => {
      const key = `${className}|${name}|${range.start}:${range.end}`;
      if (seen.has(key)) return;
      seen.add(key);
      declarations.push({ file, className, name, range });
    };
    for (const call of file.parse.symbols.calls) {
      const ownerClass = call.enclosingMethod?.className;
      if (!ownerClass || ownerClass === 'MAIN') continue;
      if (call.methodName === 'addFields') {
        for (const arg of call.arguments) {
          for (const entry of arg.optionEntries ?? []) {
            if (!entry.key || entry.keyRange.start === entry.keyRange.end) continue;
            add(ownerClass, entry.key, entry.keyRange);
          }
        }
      } else if (call.methodName === 'addField') {
        const parameter = call.parameters[0];
        if (!parameter) continue;
        const literal = parameter.literalText;
        if (literal === undefined) continue;
        const raw = file.text.slice(
          parameter.contentRange.start,
          parameter.contentRange.end,
        );
        const offset = raw.indexOf(literal);
        if (offset < 0) continue;
        const start = parameter.contentRange.start + offset;
        const range = { start, end: start + literal.length };
        const name = file.text.slice(range.start, range.end);
        if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) continue;
        add(ownerClass, name, range);
      }
    }
    return declarations;
  }

  private updateFileOrmFields(file: IndexedFile): Set<string> {
    const filePath = file.path;
    const previous = this.ormFields.filter(
      (declaration) => declaration.file.path === filePath,
    );
    const retained = this.ormFields.filter(
      (declaration) => declaration.file.path !== filePath,
    );
    const declarations = this.collectOrmFieldDeclarationsForFile(file);
    let insertAt = retained.length;
    for (let i = 0; i < retained.length; i++) {
      if (retained[i]!.file.path > filePath) {
        insertAt = i;
        break;
      }
    }
    retained.splice(insertAt, 0, ...declarations);
    const changed =
      previous.length !== declarations.length ||
      previous.some(
        (declaration, index) =>
          declaration.className !== declarations[index]?.className ||
          declaration.name !== declarations[index]?.name ||
          declaration.range.start !== declarations[index]?.range.start ||
          declaration.range.end !== declarations[index]?.range.end,
      );
    if (changed) {
      this.ormFields = retained;
      this.rebuildOrmFieldNamesByClass();
      this.ormFieldDeclarationsCache = undefined;
    }
    const changedClasses = new Set<string>();
    if (changed) {
      for (const declaration of [...previous, ...declarations]) {
        changedClasses.add(declaration.className);
      }
    }
    return changedClasses;
  }

  private collectCoreDefinitionsForFile(
    file: IndexedFile,
  ): Array<{ file: IndexedFile; range: Range }> {
    const definitions: Array<{ file: IndexedFile; range: Range }> = [];
    const seen = new Set<string>();
    for (const occurrence of file.parse.symbols.variables) {
      if (occurrence.kind !== 'write') continue;
      if (occurrence.propertyChain[0] !== 'core') continue;
      if (!['self', 'aThis', 'this'].includes(occurrence.rawName)) continue;
      const method = file.parse.enclosingMethod(occurrence.range.start);
      if (method?.className !== 'pfModelChainMixin') continue;
      const range = occurrence.propertyNameRanges[0];
      if (!range) continue;
      const key = `${range.start}:${range.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      definitions.push({ file, range });
    }
    return definitions;
  }

  private updateFileCoreDefinitions(file: IndexedFile): void {
    const filePath = file.path;
    const retained = this.coreDefinitions.filter((entry) => entry.file.path !== filePath);
    const added = this.collectCoreDefinitionsForFile(file);
    this.coreDefinitions = retained
      .concat(added)
      .sort((left, right) =>
        compareLocations(locationAt(left.file, left.range), locationAt(right.file, right.range)),
      );
  }

  private addHashKeyDeclarationsForFile(file: IndexedFile): void {
    for (const occurrence of file.parse.symbols.variables) {
      if (!occurrence.node) continue;
      const entries = this.extractHashEntriesFromPutNode(file, occurrence.node);
      this.addHashKeyDeclarations(entries);
    }
    for (const field of file.parse.symbols.staticFields) {
      this.addHashKeyDeclarations(this.extractHashEntriesFromPutNode(file, field.node));
    }
    for (const call of file.parse.symbols.calls) {
      if (
        call.callSyntax === 'constructor' &&
        call.className === 'hash' &&
        call.methodName === 'create'
      ) {
        this.addHashKeyDeclarations(this.hashEntriesFromCall(file, call));
      }
    }
  }

  private updateFileHashKeys(file: IndexedFile): void {
    this.hashKeyDeclarationsByFile.delete(file.path);
    this.addHashKeyDeclarationsForFile(file);
  }

  private updateFileForeachBindings(file: IndexedFile): void {
    this.foreachBindingsByFile.delete(file.path);
    const bindings = this.collectForeachBindingsForFile(file);
    if (bindings.length > 0) this.foreachBindingsByFile.set(file.path, bindings);
  }

  private collectForeachBindingsForFile(file: IndexedFile): ForeachBindingInfo[] {
    const scopes = collectForeachScopes(file.parse, file.text);
    if (scopes.length === 0) return [];
    const bindings: ForeachBindingInfo[] = [];
    for (const scope of scopes) {
      const receiverTypes = this.resolveForeachReceiverTypes(file, scope.call);
      if (!receiverTypes.some((type) => type.kind === 'hash')) continue;
      bindings.push({
        scope,
        valueTypes: this.collectForeachValueTypes(receiverTypes),
      });
    }
    return bindings;
  }

  syncFileFromDisk(filePath: string): boolean {
    const canonical = canonicalPath(filePath);
    const relative = relativePathInsideBase(this.root, canonical);
    if (
      relative !== undefined &&
      relative.split('/').some((part) => this.isSkippedName(part))
    ) {
      return false;
    }
    const existing = this.files.get(canonical);
    if (!existing && relativePathInsideBase(this.root, canonical) === undefined) {
      return false;
    }
    if (this.overlays.has(canonical)) return false;
    if (this.isIgnoredPath(canonical)) {
      const removed = existing ? this.removeIndexedFile(canonical) : false;
      if (removed && this.initialized) runStepsSync(this.rebuildSymbolsSteps());
      return removed;
    }
    let text: string;
    try {
      text = fs.readFileSync(canonical, 'utf8');
    } catch {
      const removed = existing ? this.removeIndexedFile(canonical) : false;
      if (removed && this.initialized) runStepsSync(this.rebuildSymbolsSteps());
      return removed;
    }
    const isParserFile = /\.(p|pt)$/i.test(canonical);
    if (!existing) {
      if (!isParserFile) return false;
      const settings = this.snapshot.project;
      const include = settings.include ?? [];
      const exclude = settings.exclude ?? [];
      if (include.length > 0 && !matchesAnyGlob(canonical, include, this.root)) return false;
      if (exclude.length > 0 && matchesAnyGlob(canonical, exclude, this.root)) return false;
    }
    const parsed = this.parseCached(canonical, text);
    const previousFile = existing ? { ...existing } : undefined;
    const previousParse = existing?.parse;
    const file: IndexedFile = existing ?? {
      path: canonical,
      uri: toUri(canonical),
      text,
      parse: parsed,
      external: false,
    };
    file.text = text;
    file.parse = parsed;
    this.files.set(canonical, file);
    this.invalidateDerivedCaches();
    this.indexSuffixPath(canonical);
    if (
      this.classPathSourcePaths.has(canonical) ||
      path.basename(canonical).toLowerCase() === 'auto.p' ||
      this.fileHasClassPathMutation(file)
    ) {
      const previousClassPath = this.classPath.join('\0');
      const previousDynamic = this.hasDynamicClassPathMutation;
      const newClassPath = runStepsSync(this.computeClassPathSteps(this.documentRoot));
      this.classPath = newClassPath;
      if (
        newClassPath.join('\0') !== previousClassPath ||
        this.hasDynamicClassPathMutation !== previousDynamic
      ) {
        if (this.initialized) runStepsSync(this.initializeSteps());
        return true;
      }
    }
    this.updateCoreSymbolsForFile(canonical, previousParse, file);
    this.edges = this.edges.filter((e) => e.fromPath !== canonical);
    this.resolveIncludesForFile(file);
    this.resolveTemplateEdgesForFile(file);
    if (this.initialized) {
      if (
        !previousFile ||
        !this.updateMetadataIncrementally(previousFile, file)
      ) {
        runStepsSync(this.rebuildSymbolsSteps());
      }
    }
    return true;
  }

  async refreshMetadataAsync(isCancelled?: CancellationCheck): Promise<void> {
    if (!this.initialized) {
      await this.initializeAsync(isCancelled);
      return;
    }
    if (!(await runStepsAsync(this.rebuildSymbolsSteps(), isCancelled))) {
      this.initialized = false;
    }
  }

  async resolveAllLinksAsync(isCancelled?: CancellationCheck): Promise<void> {
    await runStepsAsync(this.resolveAllLinksSteps(), isCancelled);
  }

  getFiles(): IndexedFile[] {
    // Игнорируемые файлы, загруженные по явной ссылке, не участвуют в общих обходах.
    if (!this.visibleFilesCache) {
      this.visibleFilesCache = [...this.files.values()].filter(
        (file) => !this.isIgnoredPath(file.path),
      );
    }
    return this.visibleFilesCache.slice();
  }

  getFile(uriOrPath: string): IndexedFile | undefined {
    if (uriOrPath.startsWith('file://')) {
      const pathFromUri = canonicalUriPath(uriOrPath);
      return pathFromUri ? this.files.get(pathFromUri) : undefined;
    }
    return this.files.get(canonicalPath(uriOrPath));
  }

  hasOpenDocumentOverride(uriOrPath: string): boolean {
    const filePath = uriOrPath.startsWith('file://')
      ? canonicalUriPath(uriOrPath)
      : canonicalPath(uriOrPath);
    return Boolean(filePath && this.overlays.has(filePath));
  }

  isIgnoredPath(filePath: string, isDirectory = false): boolean {
    return this.gitignore.isIgnored(filePath, isDirectory);
  }

  relativePathInside(filePath: string): string | undefined {
    return relativePathInsideBase(this.root, filePath);
  }

  isTemplateClass(className: string): boolean {
    return this.templateFileByClass.has(className);
  }

  hasTemplateParserWrapper(): boolean {
    return this.findClassDeclarations('pfTemplateParserWrapper').length > 0;
  }

  getTemplatePathRefs(file: IndexedFile): TemplatePathRef[] {
    return this.templatePathRefsByFile.get(file.path) ?? [];
  }

  private findTemplatePathRefAt(file: IndexedFile, offset: number): TemplatePathRef | undefined {
    for (const ref of this.getTemplatePathRefs(file)) {
      if (offset >= ref.pathRange.start && offset <= ref.pathRange.end) return ref;
    }
    return undefined;
  }

  private findTemplateContextUsageAt(
    file: IndexedFile,
    offset: number,
  ): TemplateContextUsage | undefined {
    const usages = this.templateContextUsagesByFile.get(file.path) ?? [];
    let best: TemplateContextUsage | undefined;
    for (const usage of usages) {
      if (offset < usage.hitRange.start || offset > usage.hitRange.end) continue;
      if (
        !best ||
        usage.range.end - usage.range.start < best.range.end - best.range.start
      ) {
        best = usage;
      }
    }
    return best;
  }

  getTemplateContextUsages(file: IndexedFile): TemplateContextUsage[] {
    return this.templateContextUsagesByFile.get(file.path) ?? [];
  }

  getTemplateContextNames(file: IndexedFile): string[] {
    const cached = this.templateContextNamesCache.get(file.path);
    if (cached) return [...cached];
    const names = new Set<string>();
    for (const usage of this.templateContextUsagesByFile.get(file.path) ?? []) {
      names.add(usage.name);
    }
    const result = [...names].sort();
    this.templateContextNamesCache.set(file.path, result);
    return [...result];
  }

  private findTemplateContextKeyAt(
    file: IndexedFile,
    offset: number,
  ): TemplateContextKey | undefined {
    for (const site of this.templateRenderSites) {
      for (const key of site.keys) {
        if (key.file.path !== file.path) continue;
        if (offset >= key.hitRange.start && offset <= key.hitRange.end) return key;
      }
    }
    return undefined;
  }

  findTemplateContextKeyByRange(
    file: IndexedFile,
    range: Range,
  ): TemplateContextKey | undefined {
    for (const site of this.templateRenderSites) {
      for (const key of site.keys) {
        if (key.file.path !== file.path) continue;
        if (key.range.start === range.start && key.range.end === range.end) return key;
      }
    }
    return undefined;
  }

  findTemplateSymbolAt(file: IndexedFile, offset: number): TemplateSymbolHit | undefined {
    const ref = this.findTemplatePathRefAt(file, offset);
    if (ref) return { kind: 'path-ref', ref };
    const usage = this.findTemplateContextUsageAt(file, offset);
    if (usage) return { kind: 'context-usage', usage };
    const key = this.findTemplateContextKeyAt(file, offset);
    if (key) return { kind: 'context-key', key };
    return undefined;
  }

  getTemplateContextDefinitionLocations(
    file: IndexedFile,
    usage: TemplateContextUsage,
  ): TextRangeLocation[] {
    const locations: TextRangeLocation[] = [];
    for (const site of this.templateRenderSites) {
      if (this.isIgnoredPath(site.file.path)) continue;
      if (!site.targetPath) continue;
      if (!this.templateForwardClosure(site.targetPath).has(file.path)) continue;
      for (const key of site.keys) {
        if (this.isIgnoredPath(key.file.path)) continue;
        if (key.name !== usage.name) continue;
        locations.push(locationAt(key.file, key.range));
      }
    }
    return locations;
  }

  getTemplateContextReferenceLocations(
    key: TemplateContextKey,
    includeDeclaration: boolean,
  ): TextRangeLocation[] {
    const locations: TextRangeLocation[] = [];
    if (includeDeclaration && !this.isIgnoredPath(key.file.path)) {
      locations.push(locationAt(key.file, key.range));
    }
    const keyId = `${key.file.path}|${key.range.start}|${key.range.end}|${key.name}`;
    const targetPaths = new Set<string>();
    if (key.targetPath) targetPaths.add(key.targetPath);
    for (const site of this.templateRenderSites) {
      if (this.isIgnoredPath(site.file.path)) continue;
      if (!site.targetPath) continue;
      for (const candidate of site.keys) {
        if (this.isIgnoredPath(candidate.file.path)) continue;
        const candidateId = `${candidate.file.path}|${candidate.range.start}|${candidate.range.end}|${candidate.name}`;
        if (candidateId === keyId) targetPaths.add(site.targetPath);
      }
    }
    const closure = new Set<string>();
    for (const targetPath of targetPaths) {
      for (const templatePath of this.templateForwardClosure(targetPath)) {
        closure.add(templatePath);
      }
    }
    for (const templatePath of closure) {
      if (!this.files.has(templatePath)) continue;
      if (this.isIgnoredPath(templatePath)) continue;
      for (const usage of this.templateContextUsagesByFile.get(templatePath) ?? []) {
        if (this.isIgnoredPath(usage.file.path)) continue;
        if (usage.name !== key.name) continue;
        locations.push(locationAt(usage.file, usage.range));
      }
    }
    return locations;
  }

  private templateRelatedTemplates(filePath: string): Set<string> {
    const reverse = new Map<string, string[]>();
    for (const templatePath of this.templateClassByFile.keys()) {
      for (const dependency of this.templateDependencies(templatePath)) {
        const list = reverse.get(dependency) ?? [];
        list.push(templatePath);
        reverse.set(dependency, list);
      }
    }
    const result = new Set<string>();
    const queue = [filePath];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (result.has(current)) continue;
      result.add(current);
      for (const dependency of this.templateDependencies(current)) {
        if (!result.has(dependency)) queue.push(dependency);
      }
      for (const dependent of reverse.get(current) ?? []) {
        if (!result.has(dependent)) queue.push(dependent);
      }
    }
    return result;
  }

  getTemplateRelatedClassNames(className: string): string[] {
    const filePath = this.templateFileByClass.get(className);
    if (!filePath) return [];
    const classes: string[] = [];
    for (const related of this.templateRelatedTemplates(filePath)) {
      const relatedClass = this.templateClassByFile.get(related);
      if (relatedClass) classes.push(relatedClass);
    }
    return classes;
  }

  collectTemplateMethodDeclarations(
    className: string,
    methodName: string,
  ): ProjectMethodDeclaration[] {
    const declarations: ProjectMethodDeclaration[] = [];
    const seen = new Set<string>();
    for (const relatedClass of this.getTemplateRelatedClassNames(className)) {
      const list = this.methodsByClass.get(relatedClass)?.get(methodName) ?? [];
      for (const declaration of list) {
        const key = this.methodDeclarationKey(declaration);
        if (seen.has(key)) continue;
        seen.add(key);
        declarations.push(declaration);
      }
    }
    if (this.hasTemplateParserWrapper()) {
      for (const declaration of this.findMethodDeclarations(
        'pfTemplateParserWrapper',
        methodName,
      )) {
        const key = this.methodDeclarationKey(declaration);
        if (seen.has(key)) continue;
        seen.add(key);
        declarations.push(declaration);
      }
    }
    return declarations;
  }

  getEdges(): IncludeEdge[] {
    return this.edges.filter((edge) => !this.isIgnoredPath(edge.fromPath));
  }

  findClassDeclarations(name: string): ProjectClassDeclaration[] {
    return this.classDeclsByName.get(name) ?? [];
  }

  findVisibleClassDeclarations(name: string): ProjectClassDeclaration[] {
    return this.findClassDeclarations(name).filter(
      (declaration) => !this.isIgnoredPath(declaration.file.path),
    );
  }

  getClassBases(className: string): string[] {
    const declared = this.baseByClass.get(className);
    if (declared && declared.length > 0) return declared;
    const templateFile = this.templateFileByClass.get(className);
    if (!templateFile) return [];
    const bases: string[] = [];
    const basePath = this.templateBaseByFile.get(templateFile);
    if (basePath) {
      const baseClass = this.templateClassByFile.get(basePath);
      if (baseClass) bases.push(baseClass);
    }
    if (
      this.hasTemplateParserWrapper() &&
      !bases.includes('pfTemplateParserWrapper')
    ) {
      bases.push('pfTemplateParserWrapper');
    }
    return bases;
  }

  getClassMixins(className: string): string[] {
    const result: string[] = [];
    for (const cls of [className, ...this.getClassAncestors(className)]) {
      for (const mixin of this.mixinsByClass.get(cls) ?? []) {
        if (!result.includes(mixin)) result.push(mixin);
      }
    }
    return result;
  }

  /** Классы в порядке близости: сам класс, его миксины, затем предки. */
  getCompletionClassOrder(className: string): CompletionClassInfo[] {
    const templateFile = this.templateFileByClass.get(className);
    if (templateFile) {
      const result: CompletionClassInfo[] = [];
      const seen = new Set<string>();
      const appendTemplate = (filePath: string): void => {
        const templateClass = this.templateClassByFile.get(filePath);
        if (!templateClass || seen.has(templateClass)) return;
        seen.add(templateClass);
        result.push({
          className: templateClass,
          displayName: this.templateDisplayNameByClass.get(templateClass) ?? templateClass,
          rank: result.length,
        });
        const imports = [
          ...(this.templateRuntimeImportsByFile.get(filePath) ?? []).slice().reverse(),
          ...(this.templateImportsByFile.get(filePath) ?? []).slice().reverse(),
        ];
        for (const imported of imports) appendTemplate(imported);
        const basePath = this.templateBaseByFile.get(filePath);
        if (basePath) appendTemplate(basePath);
      };
      appendTemplate(templateFile);
      if (this.hasTemplateParserWrapper() && !seen.has('pfTemplateParserWrapper')) {
        result.push({
          className: 'pfTemplateParserWrapper',
          displayName: 'обёртка шаблона',
          rank: result.length,
        });
      }
      return result;
    }
    const result: CompletionClassInfo[] = [];
    const seen = new Set<string>();
    const append = (cls: string): void => {
      if (seen.has(cls)) return;
      seen.add(cls);
      result.push({ className: cls, displayName: cls, rank: result.length });
      for (const mixin of this.mixinsByClass.get(cls) ?? []) append(mixin);
      const bases = this.baseByClass.get(cls) ?? [];
      if (bases.length > 0) {
        for (const base of bases) append(base);
        return;
      }
      const catalogBase = this.snapshot.classByName.get(cls)?.base;
      if (catalogBase) append(catalogBase);
    };
    append(className);
    return result;
  }

  getDirectMethodNames(className: string): string[] {
    return [...(this.methodsByClass.get(className)?.keys() ?? [])];
  }

  getDirectMethodDeclarations(
    className: string,
    methodName: string,
  ): ProjectMethodDeclaration[] {
    return this.methodsByClass.get(className)?.get(methodName) ?? [];
  }

  getDirectFieldNames(className: string): Set<string> {
    const names = new Set<string>();
    const add = (entries: Iterable<string> | undefined): void => {
      for (const name of entries ?? []) names.add(name);
    };
    add(this.assignedFieldsByClass.get(className));
    add(this.fieldTypesByClass.get(className)?.keys());
    add(this.constructorManagedFieldsByClass.get(className));
    add(this.constructorOptionFieldTypes.get(className)?.keys());
    add(this.exportedFieldsByClass.get(className)?.keys());
    add(this.modulesByClass.get(className)?.keys());
    add(this.declaredPropertyNamesByClass.get(className));
    for (const methodName of this.methodsByClass.get(className)?.keys() ?? []) {
      if (methodName.startsWith('GET_') || methodName.startsWith('SET_')) {
        names.add(methodName.slice(4));
      }
    }
    add(this.ormFieldNamesByClass.get(className));
    return names;
  }

  getClassAncestors(className: string): string[] {
    const result: string[] = [];
    const visited = new Set<string>([className]);
    let frontier = [className];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const cls of frontier) {
        for (const base of this.baseByClass.get(cls) ?? []) {
          if (visited.has(base)) continue;
          visited.add(base);
          result.push(base);
          next.push(base);
        }
      }
      frontier = next;
    }
    return result;
  }

  getClassMethodNames(className: string): string[] {
    const names = new Set<string>();
    for (const cls of [className, ...this.getClassAncestors(className)]) {
      const byMethod = this.methodsByClass.get(cls);
      if (!byMethod) continue;
      for (const name of byMethod.keys()) names.add(name);
    }
    return [...names];
  }

  getCompletionMethodNames(className: string): string[] {
    const cached = this.completionMethodNamesCache.get(className);
    if (cached) return [...cached];
    const templateFile = this.templateFileByClass.get(className);
    let names: Set<string>;
    if (templateFile) {
      names = new Set<string>();
      for (const templatePath of this.templateForwardClosure(templateFile)) {
        const templateClass = this.templateClassByFile.get(templatePath);
        if (!templateClass) continue;
        for (const name of this.methodsByClass.get(templateClass)?.keys() ?? []) {
          names.add(name);
        }
      }
      for (const name of this.methodsByClass.get('pfTemplateParserWrapper')?.keys() ?? []) {
        names.add(name);
      }
    } else {
      names = new Set(this.getClassMethodNames(className));
      for (const mixin of this.getClassMixins(className)) {
        for (const name of this.getClassMethodNames(mixin)) names.add(name);
      }
    }
    const result = [...names].sort();
    this.completionMethodNamesCache.set(className, result);
    return [...result];
  }

  private methodDeclarationKey(declaration: ProjectMethodDeclaration): string {
    return `${declaration.file.path}|${declaration.method.nameRange.start}|${declaration.method.nameRange.end}`;
  }

  private effectiveTemplateMethodsForFile(
    filePath: string,
    methodName: string,
    stack: Set<string>,
  ): ProjectMethodDeclaration[] {
    if (stack.has(filePath)) return [];
    stack.add(filePath);
    try {
      const className = this.templateClassByFile.get(filePath);
      const own = (className ? this.methodsByClass.get(className) : undefined)?.get(methodName) ?? [];
      if (own.length > 0) return own;
      let chosen: ProjectMethodDeclaration[] = [];
      for (const imported of this.templateImportsByFile.get(filePath) ?? []) {
        const found = this.effectiveTemplateMethodsForFile(imported, methodName, stack);
        if (found.length > 0) chosen = found;
      }
      for (const imported of this.templateRuntimeImportsByFile.get(filePath) ?? []) {
        const found = this.effectiveTemplateMethodsForFile(imported, methodName, stack);
        if (found.length > 0) chosen = found;
      }
      if (chosen.length > 0) return chosen;
      const base = this.templateBaseByFile.get(filePath);
      if (base) {
        const found = this.effectiveTemplateMethodsForFile(base, methodName, stack);
        if (found.length > 0) return found;
      }
      if (this.hasTemplateParserWrapper()) {
        const found = this.findDeclaredClassMethodDeclarations(
          'pfTemplateParserWrapper',
          methodName,
        );
        if (found.length > 0) return found;
      }
      return [];
    } finally {
      stack.delete(filePath);
    }
  }

  private effectiveTemplateMethodDeclarations(
    filePath: string,
    methodName: string,
  ): ProjectMethodDeclaration[] {
    const cacheKey = `${filePath}|${methodName}`;
    const cached = this.templateEffectiveMethodCache.get(cacheKey);
    if (cached) return cached;
    const found = this.effectiveTemplateMethodsForFile(filePath, methodName, new Set());
    this.templateEffectiveMethodCache.set(cacheKey, found);
    return found;
  }

  /**
   * Ищет метод по базовым классам вширь: возвращает объявления с первого
   * уровня иерархии, где метод найден.
   */
  private findMethodDeclarationsThroughBases(
    className: string,
    methodName: string,
  ): ProjectMethodDeclaration[] {
    const visited = new Set<string>([className]);
    let frontier = [className];
    while (frontier.length > 0) {
      const next: string[] = [];
      const found: ProjectMethodDeclaration[] = [];
      const seen = new Set<string>();
      for (const cls of frontier) {
        for (const base of this.baseByClass.get(cls) ?? []) {
          if (visited.has(base)) continue;
          visited.add(base);
          const declarations = this.methodsByClass.get(base)?.get(methodName) ?? [];
          if (declarations.length > 0) {
            for (const declaration of declarations) {
              const key = this.methodDeclarationKey(declaration);
              if (!seen.has(key)) {
                seen.add(key);
                found.push(declaration);
              }
            }
          } else {
            next.push(base);
          }
        }
      }
      if (found.length > 0) return found;
      frontier = next;
    }
    return [];
  }

  private findDeclaredClassMethodDeclarations(
    className: string,
    methodName: string,
  ): ProjectMethodDeclaration[] {
    const direct = this.methodsByClass.get(className)?.get(methodName) ?? [];
    if (direct.length > 0) return direct;
    return this.findMethodDeclarationsThroughBases(className, methodName);
  }

  findMethodDeclarations(className: string, methodName: string): ProjectMethodDeclaration[] {
    const templateFile = this.templateFileByClass.get(className);
    if (templateFile) {
      return this.effectiveTemplateMethodDeclarations(templateFile, methodName);
    }
    const direct = this.methodsByClass.get(className)?.get(methodName) ?? [];
    if (direct.length > 0) return direct;
    return this.findMethodDeclarationsThroughBases(className, methodName);
  }

  findMethodDeclarationsIncludingBases(className: string, methodName: string): ProjectMethodDeclaration[] {
    const templateFile = this.templateFileByClass.get(className);
    if (templateFile) {
      const result: ProjectMethodDeclaration[] = [];
      const seen = new Set<string>();
      for (const templatePath of this.templateForwardClosure(templateFile)) {
        const templateClass = this.templateClassByFile.get(templatePath);
        if (!templateClass) continue;
        for (const declaration of this.methodsByClass.get(templateClass)?.get(methodName) ?? []) {
          const key = this.methodDeclarationKey(declaration);
          if (seen.has(key)) continue;
          seen.add(key);
          result.push(declaration);
        }
      }
      for (const declaration of this.findDeclaredMethodDeclarationsIncludingBases(
        'pfTemplateParserWrapper',
        methodName,
      )) {
        const key = this.methodDeclarationKey(declaration);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(declaration);
      }
      return result;
    }
    return this.findDeclaredMethodDeclarationsIncludingBases(className, methodName);
  }

  private findDeclaredMethodDeclarationsIncludingBases(className: string, methodName: string): ProjectMethodDeclaration[] {
    const result: ProjectMethodDeclaration[] = [];
    const seenPaths = new Set<string>();
    const visited = new Set<string>();
    const visit = (cls: string): void => {
      if (visited.has(cls)) return;
      visited.add(cls);
      const found = this.methodsByClass.get(cls)?.get(methodName) ?? [];
      for (const p of found) {
        const key = `${p.file.path}|${p.method.range.start}|${p.method.range.end}`;
        if (!seenPaths.has(key)) {
          seenPaths.add(key);
          result.push(p);
        }
      }
      for (const base of this.baseByClass.get(cls) ?? []) visit(base);
    };
    visit(className);
    return result;
  }

  findIncludeDeclarations(): ProjectMethodDeclaration[] {
    const result: ProjectMethodDeclaration[] = [];
    for (const byMethod of this.methodsByClass.values()) {
      const list = byMethod.get('include');
      if (list) for (const m of list) result.push(m);
    }
    result.sort((a, b) =>
      compareLocations(locationAt(a.file, a.method.nameRange), locationAt(b.file, b.method.nameRange)),
    );
    return result;
  }

  findEdgeBySource(uri: string, range: Range): IncludeEdge | undefined {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return undefined;
    return this.edges.find(
      (e) =>
        e.fromPath === filePath &&
        e.sourceRange.start <= range.start &&
        e.sourceRange.end >= range.end,
    );
  }

  inferVariableType(
    file: IndexedFile,
    varName: string,
    beforeOffset: number,
    method: MethodDeclaration | undefined,
  ): string | undefined {
    const types = new Set<string>();
    for (const occ of file.parse.symbols.variables) {
      if (occ.name !== varName || occ.kind !== 'write') continue;
      if (occ.range.start >= beforeOffset) continue;
      if (method && (occ.range.start < method.range.start || occ.range.end > method.range.end)) continue;
      const inferred = this.inferPutType(file, occ.node);
      if (inferred) types.add(inferred);
      else {
        // Неизвестное присваивание конфликтует с известным типом? Помечаем
        // unknown отдельным маркером, чтобы смешанные присваивания стали неоднозначными.
        types.add('<unknown>');
      }
    }
    if (types.size === 1) {
      const only = [...types][0];
      return only === '<unknown>' ? undefined : only;
    }
    return undefined;
  }

  private inferPutType(file: IndexedFile, putNode: CstNode): string | undefined {
    const construct = putNode.children
      .map((c) => c.node)
      .find(
        (n): n is CstNode =>
          !!n &&
          (n.type === 'RoundConstructor' ||
            n.type === 'SquareConstructor' ||
            n.type === 'CurlyConstructor'),
      );
    if (!construct) return undefined;
    // Вызов конструктора внутри конструкции: ^hash::create[...] / ^Class::create[...]
    const calls = file.parse.symbols.calls.filter(
      (c) =>
        c.callSyntax === 'constructor' &&
        c.methodName === 'create' &&
        c.range.start >= construct.start &&
        c.range.end <= construct.end,
    );
    if (calls.length > 0) {
      const outer = calls.sort((a, b) => a.range.start - b.range.start)[0];
      const cls = outer.className;
      if (cls === 'hash' || cls === 'table' || cls === 'array') return cls;
      if (cls) return cls;
    }
    const content = file.text.slice(construct.start + 1, Math.max(construct.start + 1, construct.end - 1));
    const trimmed = content.trim();
    if (!trimmed) return undefined;
    // Внутри есть интерполяция/вызов: не литерал.
    if (/(^|[^\\])\$/.test(trimmed) || trimmed.includes('^')) {
      // Простой строковый литерал в кавычках может содержать интерполяцию; пропускаем.
      return undefined;
    }
    if (/^-?(?:\d+|0[xX][0-9A-Fa-f]+)$/.test(trimmed)) return 'int';
    if (/^-?\d+\.\d+(?:[eE][+-]?\d+)?$/.test(trimmed)) return 'double';
    if (trimmed === 'true' || trimmed === 'false') return 'bool';
    if (construct.type === 'RoundConstructor') {
      if (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'"))
      ) {
        return 'string';
      }
      return undefined;
    }
    // Литеральный текст в квадратных/фигурных скобках — строка.
    return 'string';
  }

  private classNameAtParse(file: IndexedFile, offset: number): string {
    const method = file.parse.enclosingMethod(offset);
    if (method) return method.className;
    let className = 'MAIN';
    for (const decl of file.parse.symbols.classes) {
      if (decl.range.start <= offset) className = decl.name;
    }
    return className;
  }

  private isDeclaredLocalName(
    method: MethodDeclaration | undefined,
    name: string,
  ): boolean {
    if (!method) return false;
    return (
      method.parameters.some((parameter) => parameter.name === name) ||
      method.locals.some((local) => local.name === name)
    );
  }

  private isLocalNameInMethod(
    method: MethodDeclaration | undefined,
    name: string,
  ): boolean {
    if (!method) return false;
    if (this.isDeclaredLocalName(method, name)) return true;
    return method.allVarsLocal;
  }

  private fieldWriteName(
    file: IndexedFile,
    occurrence: VariableOccurrence,
  ): string | undefined {
    if (['self', 'aThis', 'this'].includes(occurrence.rawName)) {
      if (occurrence.propertyChain.length !== 1) return undefined;
      if (file.text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.') {
        return undefined;
      }
      return occurrence.propertyChain[0];
    }
    if (occurrence.propertyChain.length !== 0) return undefined;
    const method = file.parse.enclosingMethod(occurrence.range.start);
    if (this.isLocalNameInMethod(method, occurrence.rawName || occurrence.name)) {
      return undefined;
    }
    return occurrence.rawName || occurrence.name;
  }

  private staticValueKey(value: StaticValue): string {
    if (value.kind === 'class') return `class:${value.className}`;
    if (value.kind === 'primitive') return `primitive:${value.name}`;
    return `hash:${value.entries ? value.entries.map((e) => `${e.file?.path ?? ''}:${e.range?.start ?? ''}:${e.range?.end ?? ''}`).join(',') : '?'}`;
  }

  private dedupeStaticValues(values: StaticValue[]): StaticValue[] {
    const seen = new Set<string>();
    const out: StaticValue[] = [];
    for (const value of values) {
      const key = this.staticValueKey(value);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(value);
    }
    return out;
  }

  private hashEntriesFromOptionEntries(
    file: IndexedFile,
    optionEntries: OptionEntry[],
  ): HashEntryInfo[] {
    const entries: HashEntryInfo[] = [];
    const seen = new Set<string>();
    for (const entry of optionEntries) {
      const key = `${entry.keyRange.start}:${entry.keyRange.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const valueTypes = this.optionEntryValueTypes(file, entry);
      entries.push({
        name: entry.key,
        file,
        range: entry.keyRange,
        ...(valueTypes.length > 0 ? { valueTypes } : {}),
      });
    }
    return entries;
  }

  private inferLiteralValueType(
    text: string,
    syntax: 'round' | 'square' | 'curly',
  ): string | undefined {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    if (trimmed === 'true' || trimmed === 'false') return 'bool';
    if (/^-?(?:\d+|0[xX][0-9A-Fa-f]+)$/.test(trimmed)) return 'int';
    if (/^-?\d+\.\d+(?:[eE][+-]?\d+)?$/.test(trimmed)) return 'double';
    if (syntax === 'round') {
      if (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'"))
      ) {
        return 'string';
      }
      return undefined;
    }
    return 'string';
  }

  private optionEntryValueTypes(file: IndexedFile, entry: OptionEntry): StaticValue[] {
    if (entry.entries && entry.entries.length > 0) {
      return [
        {
          kind: 'hash',
          entries: this.hashEntriesFromOptionEntries(file, entry.entries),
        },
      ];
    }
    if (entry.stringValue !== undefined) {
      const literalType = this.inferLiteralValueType(entry.stringValue, entry.valueSyntax);
      return literalType ? [{ kind: 'primitive', name: literalType }] : [];
    }
    const valueNode = entry.valueNode;
    const valueRange = this.innerRange(file, valueNode);
    const valueText = valueRange ? file.text.slice(valueRange.start, valueRange.end) : '';
    if (valueText) {
      const constructorCall = file.parse.symbols.calls.find(
        (call) =>
          call.callSyntax === 'constructor' &&
          call.methodName === 'create' &&
          call.range.start >= valueNode.start &&
          call.range.end <= valueNode.end &&
          file.text.slice(call.range.start, call.range.end).trim() === valueText,
      );
      if (constructorCall) return this.constructorValueTypes(file, constructorCall);
    }
    const methodCall = this.findMethodCallExpression(file, valueNode);
    if (methodCall) {
      const types = this.inferCallReturnTypes(file, methodCall);
      if (types.length > 0) return types;
    }
    const nodeChildren = valueNode.children
      .map((child) => child.node)
      .filter((child): child is CstNode => !!child);
    if (nodeChildren.length === 1 && nodeChildren[0]!.type === 'VariableExpression') {
      const occurrence = file.parse.symbols.variables.find(
        (candidate) =>
          candidate.range.start === nodeChildren[0]!.start &&
          candidate.range.end === nodeChildren[0]!.end,
      );
      if (occurrence) return this.inferOptionValueStaticTypes(file, occurrence);
    }
    return [];
  }

  private hashEntriesFromCall(file: IndexedFile, call: CallSite): HashEntryInfo[] {
    const entries: HashEntryInfo[] = [];
    const seen = new Set<string>();
    for (const arg of call.arguments) {
      for (const entry of this.hashEntriesFromOptionEntries(
        file,
        arg.optionEntries ?? [],
      )) {
        if (!entry.range) continue;
        const key = `${entry.range.start}:${entry.range.end}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push(entry);
      }
    }
    return entries;
  }

  private extractHashEntriesFromPutNode(
    file: IndexedFile,
    node: CstNode,
    includeValues = true,
  ): HashEntryInfo[] {
    const construct = node.children
      .map((child) => child.node)
      .find(
        (child): child is CstNode =>
          !!child &&
          (child.type === 'SquareConstructor' || child.type === 'CurlyConstructor'),
      );
    if (!construct) return [];
    const entries: HashEntryInfo[] = [];
    const seen = new Set<string>();
    for (const child of construct.children) {
      const entryNode = child.node;
      if (!entryNode || entryNode.type !== 'PutExpression' || !entryNode.detail) continue;
      const chain = entryNode.detail.propertyChain as string[] | undefined;
      if (!chain || chain.length === 0) continue;
      const occurrence = file.parse.symbols.variables.find(
        (occ) =>
          occ.range.start === entryNode.start &&
          occ.rawName === 'self' &&
          occ.propertyChain.length > 0,
      );
      if (!occurrence) continue;
      if (file.text.slice(occurrence.range.start, occurrence.range.start + 2) !== '$.') {
        continue;
      }
      const range = occurrence.propertyNameRanges[0];
      const name = occurrence.propertyChain[0];
      if (!range || !name) continue;
      const key = `${name}:${range.start}:${range.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const valueTypes = includeValues
        ? this.inferStaticTypesOfPut(file, entryNode)
        : [];
      entries.push({
        name,
        file,
        range,
        ...(valueTypes.length > 0 ? { valueTypes } : {}),
      });
    }
    return entries;
  }

  private aliasExpressionNode(putNode: CstNode): CstNode | undefined {
    const construct = putNode.children
      .map((child) => child.node)
      .find(
        (child): child is CstNode =>
          !!child &&
          (child.type === 'RoundConstructor' ||
            child.type === 'SquareConstructor' ||
            child.type === 'CurlyConstructor'),
      );
    if (!construct) return undefined;
    const nodeChildren = construct.children
      .map((child) => child.node)
      .filter((child): child is CstNode => !!child);
    if (nodeChildren.length !== 1) return undefined;
    const expression = nodeChildren[0]!;
    if (
      expression.type !== 'VariableExpression' &&
      expression.type !== 'StaticFieldExpression'
    ) {
      return undefined;
    }
    // Алиас — только `$var` в круглых, квадратных или фигурных скобках,
    // без операторов и другого содержимого. Иначе `$x($x+2)` считается
    // алиасом на предыдущий `$x`, и вывод типов уходит
    // в экспоненциальный рекурсивный обход присваиваний.
    const onlyDelimiters = construct.children.every((child) => {
      if (child.node) return child.node === expression;
      const token = child.token;
      if (!token) return true;
      if (token.kind === 'whitespace' || token.kind === 'newline') return true;
      return (
        token.kind === 'punctuation' &&
        (token.text === '(' ||
          token.text === ')' ||
          token.text === '[' ||
          token.text === ']' ||
          token.text === '{' ||
          token.text === '}')
      );
    });
    return onlyDelimiters ? expression : undefined;
  }

  private variableOccurrenceForNode(
    file: IndexedFile,
    node: CstNode,
  ): VariableOccurrence | undefined {
    return file.parse.symbols.variables.find(
      (occurrence) =>
        occurrence.range.start === node.start && occurrence.range.end === node.end,
    );
  }

  private inferStaticFieldExpressionTypes(file: IndexedFile, node: CstNode): StaticValue[] {
    const detail = node.detail as
      | {
          staticField?: boolean;
          dynamic?: boolean;
          className?: string;
          fieldName?: string;
          classRange?: Range;
          fieldRange?: Range;
          braced?: boolean;
          propertyChain?: string[];
        }
      | undefined;
    if (!detail?.staticField || detail.dynamic || !detail.className || !detail.fieldName) return [];
    const occurrence: StaticFieldOccurrence = {
      className: detail.className,
      classRange: detail.classRange ?? { start: node.start, end: node.start },
      dynamic: false,
      fieldName: detail.fieldName,
      fieldRange: detail.fieldRange ?? { start: node.start, end: node.end },
      braced: detail.braced === true,
      range: { start: node.start, end: node.end },
      kind: 'read',
      propertyChain: detail.propertyChain ?? [],
      propertyNameRanges: [],
      node,
    };
    if (occurrence.propertyChain.length === 0) {
      return this.resolveStaticField(file, occurrence)?.types ?? [];
    }
    return this.resolveStaticFieldPathSegment(
      file,
      occurrence,
      occurrence.propertyChain.length - 1,
    ).types;
  }

  private inferTypesOfVariableExpression(
    file: IndexedFile,
    occurrence: VariableOccurrence,
    strictLocals = false,
  ): StaticValue[] {
    const className = this.classNameAtParse(file, occurrence.range.start);
    if (occurrence.propertyChain.length > 0) {
      return this.resolveVariablePropertySegment(
        file,
        occurrence,
        occurrence.propertyChain.length - 1,
        strictLocals,
      ).types;
    }
    return this.resolveOccurrenceBaseTypes(file, occurrence, className, strictLocals);
  }

  private inferOptionValueStaticTypes(
    file: IndexedFile,
    occurrence: VariableOccurrence,
  ): StaticValue[] {
    const className = this.classNameAtParse(file, occurrence.range.start);
    if (occurrence.propertyChain.length > 0) {
      const flowTypes = this.inferSelfFieldStaticTypesAt(file, occurrence, className);
      if (flowTypes !== undefined) return flowTypes;
    }
    return this.inferVariableExpressionStaticTypes(file, occurrence);
  }

  private inferSelfFieldStaticTypesAt(
    file: IndexedFile,
    occurrence: VariableOccurrence,
    className: string,
  ): StaticValue[] | undefined {
    if (!['self', 'this'].includes(occurrence.rawName)) return undefined;
    const fieldName = occurrence.propertyChain[0];
    if (!fieldName) return undefined;
    const method = file.parse.enclosingMethod(occurrence.range.start);
    if (!method) return undefined;
    const writes = file.parse.symbols.variables.filter(
      (candidate) =>
        candidate !== occurrence &&
        candidate.kind === 'write' &&
        candidate.rawName === occurrence.rawName &&
        candidate.propertyChain.length === 1 &&
        candidate.propertyChain[0] === fieldName &&
        candidate.range.start >= method.range.start &&
        candidate.range.end <= method.range.end &&
        candidate.range.start < occurrence.range.start &&
        file.text.slice(candidate.range.start, candidate.range.start + 2) !== '$.',
    );
    const unconditionalWrites = writes.filter(
      (write) => !this.isInsideControlFlow(file, write.range.start, method),
    );
    if (unconditionalWrites.length === 0) return undefined;
    const write = unconditionalWrites[unconditionalWrites.length - 1]!;
    const key = `${file.path}|${write.range.start}|${occurrence.range.start}`;
    if (this.aliasInferenceStack.has(key)) return undefined;
    this.aliasInferenceStack.add(key);
    let writtenTypes: StaticValue[] = [];
    try {
      writtenTypes = this.inferStaticTypesOfPut(file, write.node);
    } finally {
      this.aliasInferenceStack.delete(key);
    }
    const unique = this.dedupeStaticValues(writtenTypes);
    if (unique.length !== 1) return undefined;
    let types = unique;
    for (let index = 1; index < occurrence.propertyChain.length; index++) {
      const propName = occurrence.propertyChain[index]!;
      const resolution = this.resolvePropertyOnTypes(
        types,
        propName,
        className,
        index === occurrence.propertyChain.length - 1 && occurrence.kind !== 'write',
      );
      types = resolution.types;
      if (types.length === 0) break;
    }
    return types;
  }

  private inferStaticTypesOfPut(file: IndexedFile, putNode: CstNode): StaticValue[] {
    const construct = putNode.children
      .map((child) => child.node)
      .find(
        (child): child is CstNode =>
          !!child &&
          (child.type === 'RoundConstructor' ||
            child.type === 'SquareConstructor' ||
            child.type === 'CurlyConstructor'),
      );
    if (!construct) return [];
    if (construct.type === 'SquareConstructor' || construct.type === 'CurlyConstructor') {
      const entries = this.extractHashEntriesFromPutNode(file, putNode);
      if (entries.length > 0) return [{ kind: 'hash', entries }];
    }
    const constructRange = this.innerRange(file, construct);
    const constructText = constructRange
      ? file.text.slice(constructRange.start, constructRange.end)
      : '';
    if (constructText) {
      const constructorCall = file.parse.symbols.calls.find(
        (call) =>
          call.callSyntax === 'constructor' &&
          call.methodName === 'create' &&
          call.range.start >= construct.start &&
          call.range.end <= construct.end &&
          file.text.slice(call.range.start, call.range.end).trim() === constructText,
      );
      if (constructorCall) return this.constructorValueTypes(file, constructorCall);
    }
    const aliasNode = this.aliasExpressionNode(putNode);
    if (aliasNode) {
      if (aliasNode.type === 'StaticFieldExpression') {
        const staticTypes = this.inferStaticFieldExpressionTypes(file, aliasNode);
        if (staticTypes.length > 0) return staticTypes;
      }
      const expressionOccurrence = this.variableOccurrenceForNode(file, aliasNode);
      if (expressionOccurrence) {
        return this.inferVariableExpressionStaticTypes(file, expressionOccurrence);
      }
    }
    const methodCall = this.findMethodCallExpression(file, construct);
    if (methodCall) {
      const types = this.inferCallReturnTypes(file, methodCall);
      if (types.length > 0) return types;
    }
    const primitive = this.inferPutType(file, putNode);
    if (!primitive) return [];
    return [{ kind: 'primitive', name: primitive }];
  }

  private normalizeKnownClassPrimitives(types: StaticValue[]): StaticValue[] {
    const normalized = types.map((type): StaticValue => {
      if (type.kind !== 'primitive') return type;
      if (PRIMITIVE_CONSTRUCTOR_CLASSES.has(type.name) || type.name === 'hash') {
        return type;
      }
      if (
        this.findClassDeclarations(type.name).length > 0 ||
        findCatalogMethod(this.getSnapshot(), type.name, 'create')
      ) {
        return { kind: 'class', className: type.name };
      }
      return type;
    });
    return this.dedupeStaticValues(normalized);
  }

  private constructorValueTypes(file: IndexedFile, call: CallSite): StaticValue[] {
    const cls = call.className;
    if (!cls) return [];
    if (cls === 'hash') {
      const entries = this.hashEntriesFromCall(file, call);
      return [{ kind: 'hash', ...(entries.length > 0 ? { entries } : {}) }];
    }
    if (PRIMITIVE_CONSTRUCTOR_CLASSES.has(cls)) {
      return [{ kind: 'primitive', name: cls }];
    }
    if (
      this.findClassDeclarations(cls).length === 0 &&
      !findCatalogMethod(this.getSnapshot(), cls, 'create')
    ) {
      return [];
    }
    return [{ kind: 'class', className: cls }];
  }

  private innerRange(file: IndexedFile, node: { start: number; end: number }): Range | undefined {
    return this.trimmedRange(
      node.start + 1,
      file.text.slice(node.start + 1, Math.max(node.start + 1, node.end - 1)),
    );
  }

  private optionEntriesInRange(call: CallSite, range: Range): OptionEntry[] {
    const result: OptionEntry[] = [];
    for (const arg of call.arguments) {
      for (const entry of arg.optionEntries ?? []) {
        if (entry.keyRange.start >= range.start && entry.keyRange.end <= range.end) {
          result.push(entry);
        }
      }
    }
    return result;
  }

  private findMethodCallExpression(
    file: IndexedFile,
    node: CstNode,
  ): CallSite | undefined {
    const range = this.innerRange(file, node);
    if (!range) return undefined;
    const trimmed = file.text.slice(range.start, range.end);
    return file.parse.symbols.calls.find(
      (call) =>
        call.callSyntax !== 'constructor' &&
        call.range.start >= node.start &&
        call.range.end <= node.end &&
        file.text.slice(call.range.start, call.range.end).trim() === trimmed,
    );
  }

  private variableOccurrenceAtRange(
    file: IndexedFile,
    range: Range,
  ): VariableOccurrence | undefined {
    return file.parse.symbols.variables.find(
      (candidate) =>
        candidate.range.start === range.start && candidate.range.end === range.end,
    );
  }

  private resetInferenceCaches(): void {
    this.methodReturnTypesCache.clear();
    this.methodReturnInferenceStack.clear();
    this.localStaticTypesCache.clear();
  }

  private localStaticTypesCacheKey(
    mode: 'local' | 'strict',
    file: IndexedFile,
    method: MethodDeclaration | undefined,
    varName: string,
    beforeOffset: number,
  ): string {
    const methodPart = method ? `${method.nameRange.start}:${method.nameRange.end}` : 'none';
    return `${mode}|${file.path}|${methodPart}|${varName}|${beforeOffset}`;
  }

  private isInsideControlFlow(
    file: IndexedFile,
    offset: number,
    method?: MethodDeclaration,
  ): boolean {
    return file.parse.symbols.calls.some(
      (call) =>
        (!method ||
          (call.range.start >= method.range.start && call.range.end <= method.range.end)) &&
        CONTROL_FLOW_CALLS.has(call.methodName) &&
        call.range.start < offset &&
        offset < call.range.end,
    );
  }

  private inferCallReturnTypes(file: IndexedFile, call: CallSite): StaticValue[] {
    if (call.callSyntax === 'constructor' && call.methodName === 'create') {
      return this.constructorValueTypes(file, call);
    }
    const resolution = this.resolveCall(file, call);
    if (resolution.projectDeclarations.length === 0) return [];
    const values: StaticValue[] = [];
    for (const declaration of resolution.projectDeclarations) {
      values.push(...this.inferMethodReturnTypes(declaration));
    }
    const unique = this.dedupeStaticValues(values);
    return unique.length === 1 ? unique : [];
  }

  private inferMethodReturnTypes(declaration: ProjectMethodDeclaration): StaticValue[] {
    const key = this.methodDeclarationKey(declaration);
    const cached = this.methodReturnTypesCache.get(key);
    if (cached) return cached;
    if (this.methodReturnInferenceStack.has(key)) return [];
    this.methodReturnInferenceStack.add(key);
    try {
      const file = declaration.file;
      const method = declaration.method;
      const values: StaticValue[] = [];
      let unknownReturn = false;
      for (const occurrence of file.parse.symbols.variables) {
        if (
          occurrence.kind !== 'write' ||
          occurrence.rawName !== 'result' ||
          occurrence.propertyChain.length !== 0 ||
          occurrence.range.start < method.range.start ||
          occurrence.range.end > method.range.end
        ) {
          continue;
        }
        if (this.isInsideControlFlow(file, occurrence.range.start, method)) {
          unknownReturn = true;
          continue;
        }
        const construct = occurrence.node.children
          .map((child) => child.node)
          .find(
            (child): child is CstNode =>
              !!child &&
              (child.type === 'RoundConstructor' ||
                child.type === 'SquareConstructor' ||
                child.type === 'CurlyConstructor'),
          );
        if (!construct || !this.innerRange(file, construct)) continue;
        const types = this.inferStaticTypesOfPut(file, occurrence.node);
        if (types.length === 0) {
          unknownReturn = true;
          continue;
        }
        values.push(...types);
      }
      for (const call of file.parse.symbols.calls) {
        if (
          call.callSyntax !== 'main' ||
          call.methodName !== 'return' ||
          call.range.start < method.range.start ||
          call.range.end > method.range.end
        ) {
          continue;
        }
        if (this.isInsideControlFlow(file, call.range.start, method)) {
          unknownReturn = true;
          continue;
        }
        const parameter = call.parameters[0];
        if (!parameter || parameter.range.end <= parameter.range.start) continue;
        const types = this.inferExpressionRangeTypes(file, parameter.range);
        if (types.length === 0) {
          unknownReturn = true;
          continue;
        }
        values.push(...types);
      }
      const unique = this.dedupeStaticValues(values);
      const result = !unknownReturn && unique.length === 1 ? unique : [];
      this.methodReturnTypesCache.set(key, result);
      return result;
    } finally {
      this.methodReturnInferenceStack.delete(key);
    }
  }

  private inferStrictLocalStaticTypes(
    file: IndexedFile,
    varName: string,
    beforeOffset: number,
    method: MethodDeclaration,
  ): StaticValue[] {
    const cacheKey = this.localStaticTypesCacheKey('strict', file, method, varName, beforeOffset);
    const cached = this.localStaticTypesCache.get(cacheKey);
    if (cached) return cached;
    const values: StaticValue[] = [];
    let unknown = false;
    let suppressedCycle = false;
    for (const occurrence of file.parse.symbols.variables) {
      if (
        occurrence.rawName !== varName ||
        occurrence.propertyChain.length !== 0 ||
        occurrence.kind !== 'write' ||
        occurrence.range.start >= beforeOffset ||
        occurrence.range.end > beforeOffset ||
        occurrence.range.start < method.range.start ||
        occurrence.range.end > method.range.end
      ) {
        continue;
      }
      if (this.isInsideControlFlow(file, occurrence.range.start, method)) {
        unknown = true;
        continue;
      }
      const key = `${file.path}|${occurrence.range.start}|${beforeOffset}`;
      if (this.aliasInferenceStack.has(key)) {
        suppressedCycle = true;
        continue;
      }
      this.aliasInferenceStack.add(key);
      let types: StaticValue[] = [];
      try {
        types = this.inferStaticTypesOfPut(file, occurrence.node);
      } finally {
        this.aliasInferenceStack.delete(key);
      }
      if (types.length === 0) {
        unknown = true;
        continue;
      }
      values.push(...types);
    }
    const unique = this.dedupeStaticValues(values);
    const result = !unknown && unique.length === 1 ? unique : [];
    if (!suppressedCycle) this.localStaticTypesCache.set(cacheKey, result);
    return result;
  }

  private hasLocalVariableWrites(
    file: IndexedFile,
    method: MethodDeclaration,
    name: string,
    beforeOffset: number,
  ): boolean {
    return file.parse.symbols.variables.some(
      (candidate) =>
        candidate.kind === 'write' &&
        candidate.rawName === name &&
        candidate.propertyChain.length === 0 &&
        candidate.range.start >= method.range.start &&
        candidate.range.end <= method.range.end &&
        candidate.range.start < beforeOffset,
    );
  }

  private inferVariableExpressionStaticTypes(
    file: IndexedFile,
    occurrence: VariableOccurrence,
  ): StaticValue[] {
    return this.inferTypesOfVariableExpression(file, occurrence, true);
  }

  private inferExpressionRangeTypes(file: IndexedFile, range: Range): StaticValue[] {
    const occurrence = this.variableOccurrenceAtRange(file, range);
    if (occurrence) return this.inferVariableExpressionStaticTypes(file, occurrence);
    const call = file.parse.symbols.calls.find(
      (candidate) =>
        candidate.range.start === range.start && candidate.range.end === range.end,
    );
    if (call) return this.inferCallReturnTypes(file, call);
    return [];
  }

  private parseConstructorOptionFieldWrite(
    file: IndexedFile,
    occurrence: VariableOccurrence,
  ): { fieldName: string; paramName: string; optionKey?: string } | undefined {
    if (
      occurrence.kind !== 'write' ||
      occurrence.propertyChain.length === 0 ||
      !['self', 'aThis', 'this'].includes(occurrence.rawName)
    ) {
      return undefined;
    }
    if (file.text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.') {
      return undefined;
    }
    const method = file.parse.enclosingMethod(occurrence.range.start);
    if (!method || method.name !== 'create') return undefined;
    const fieldName = occurrence.propertyChain[0];
    if (!fieldName) return undefined;
    const aliasNode = this.aliasExpressionNode(occurrence.node);
    if (!aliasNode) return undefined;
    const valueOccurrence = this.variableOccurrenceForNode(file, aliasNode);
    if (!valueOccurrence || valueOccurrence.propertyChain.length === 0) return undefined;
    if (!method.parameters.some((parameter) => parameter.name === valueOccurrence.rawName)) {
      return undefined;
    }
    const optionKey = valueOccurrence.propertyChain[0];
    return {
      fieldName,
      paramName: valueOccurrence.rawName,
      ...(occurrence.propertyChain.length === 1 &&
      valueOccurrence.propertyChain.length === 1 &&
      optionKey
        ? { optionKey }
        : {}),
    };
  }

  private createFieldBindings(
    declaration: ProjectMethodDeclaration,
  ): CreateFieldOptionBinding[] {
    const key = this.methodDeclarationKey(declaration);
    const cached = this.createFieldBindingsByMethod.get(key);
    if (cached) return cached;
    const file = declaration.file;
    const method = declaration.method;
    const bindings: CreateFieldOptionBinding[] = [];
    for (const occurrence of file.parse.symbols.variables) {
      if (
        occurrence.range.start < method.range.start ||
        occurrence.range.end > method.range.end ||
        this.isInsideControlFlow(file, occurrence.range.start, method)
      ) {
        continue;
      }
      const write = this.parseConstructorOptionFieldWrite(file, occurrence);
      if (!write?.optionKey) continue;
      const paramIndex = method.parameters.findIndex(
        (parameter) => parameter.name === write.paramName,
      );
      if (paramIndex < 0) continue;
      bindings.push({
        fieldName: write.fieldName,
        paramIndex,
        optionKey: write.optionKey,
      });
    }
    this.createFieldBindingsByMethod.set(key, bindings);
    return bindings;
  }

  private mergeOptionTypes(
    target: OptionTypeMap,
    key: string,
    types: StaticValue[] | null,
  ): void {
    if (types === null || types.length === 0) {
      target.set(key, null);
      return;
    }
    const existing = target.get(key);
    if (existing === null) return;
    target.set(key, this.dedupeStaticValues([...(existing ?? []), ...types]));
  }

  private markOptionLiteralTrue(map: OptionTypeMap, key: string): void {
    let keys = this.optionLiteralTrueKeys.get(map);
    if (!keys) {
      keys = new Set();
      this.optionLiteralTrueKeys.set(map, keys);
    }
    keys.add(key);
  }

  private optionIsLiteralTrue(map: OptionTypeMap, key: string): boolean {
    return this.optionLiteralTrueKeys.get(map)?.has(key) ?? false;
  }

  private optionEntryValueIsLiteralTrue(file: IndexedFile, entry: OptionEntry): boolean {
    const text = file.text
      .slice(entry.valueContentRange.start, entry.valueContentRange.end)
      .trim();
    return text === 'true';
  }

  private callArgumentOptionTypes(
    file: IndexedFile,
    call: CallSite,
    range: Range,
  ): OptionTypeMap | null {
    const result: OptionTypeMap = new Map();
    const entries = this.optionEntriesInRange(call, range);
    for (const entry of entries) {
      const types = this.optionEntryValueTypes(file, entry);
      this.mergeOptionTypes(result, entry.key, types.length > 0 ? types : null);
      if (this.optionEntryValueIsLiteralTrue(file, entry)) {
        this.markOptionLiteralTrue(result, entry.key);
      }
    }
    if (result.size > 0) return result;
    const occurrence = this.variableOccurrenceAtRange(file, range);
    if (!occurrence) return null;
    const types = this.inferVariableExpressionStaticTypes(file, occurrence);
    let hasHash = false;
    for (const value of types) {
      if (value.kind !== 'hash') continue;
      hasHash = true;
      for (const entry of value.entries ?? []) {
        const entryTypes = entry.valueTypes ?? [];
        this.mergeOptionTypes(result, entry.name, entryTypes.length > 0 ? entryTypes : null);
      }
    }
    return hasHash ? result : null;
  }

  private addPendingFieldTypes(
    target: PendingFieldTypeMap,
    className: string,
    fieldName: string,
    types: StaticValue[] | null,
  ): void {
    let byField = target.get(className);
    if (!byField) {
      byField = new Map();
      target.set(className, byField);
    }
    if (types === null || types.length === 0) {
      byField.set(fieldName, null);
      return;
    }
    const existing = byField.get(fieldName);
    if (existing === null) return;
    byField.set(fieldName, this.dedupeStaticValues([...(existing ?? []), ...types]));
  }

  private finalizeConstructorOptionFieldTypes(pending: PendingFieldTypeMap): {
    types: Map<string, Map<string, StaticValue[]>>;
    unknown: Map<string, Set<string>>;
  } {
    const types = new Map<string, Map<string, StaticValue[]>>();
    const unknown = new Map<string, Set<string>>();
    for (const [className, fields] of pending) {
      const finalized = new Map<string, StaticValue[]>();
      const ambiguous = new Set<string>();
      for (const [fieldName, fieldTypes] of fields) {
        const unique =
          fieldTypes === null
            ? []
            : this.dedupeStaticValues(fieldTypes);
        const existing = this.fieldTypesByClass.get(className)?.get(fieldName);
        const compatibleExisting =
          !existing ||
          existing.length === 0 ||
          (existing.length === 1 &&
            unique.length === 1 &&
            this.staticValueKey(existing[0]!) === this.staticValueKey(unique[0]!));
        if (unique.length === 1 && compatibleExisting) {
          finalized.set(fieldName, unique);
        } else {
          // Неизвестность или конфликт типов из разных вызовов
          // конструктора: тип поля не выводим.
          ambiguous.add(fieldName);
        }
      }
      if (finalized.size > 0) types.set(className, finalized);
      if (ambiguous.size > 0) unknown.set(className, ambiguous);
    }
    for (const [className, managed] of this.constructorManagedFieldsByClass) {
      for (const fieldName of managed) {
        if (types.get(className)?.has(fieldName)) continue;
        let ambiguous = unknown.get(className);
        if (!ambiguous) {
          ambiguous = new Set();
          unknown.set(className, ambiguous);
        }
        ambiguous.add(fieldName);
      }
    }
    return { types, unknown };
  }

  private sameFieldNameSets(
    a: Map<string, Set<string>>,
    b: Map<string, Set<string>>,
  ): boolean {
    if (a.size !== b.size) return false;
    for (const [className, fieldsA] of a) {
      const fieldsB = b.get(className);
      if (!fieldsB || fieldsA.size !== fieldsB.size) return false;
      for (const field of fieldsA) {
        if (!fieldsB.has(field)) return false;
      }
    }
    return true;
  }

  private sameFieldTypeMaps(
    a: Map<string, Map<string, StaticValue[]>>,
    b: Map<string, Map<string, StaticValue[]>>,
  ): boolean {
    if (a.size !== b.size) return false;
    for (const [className, fieldsA] of a) {
      const fieldsB = b.get(className);
      if (!fieldsB || fieldsA.size !== fieldsB.size) return false;
      for (const [fieldName, typesA] of fieldsA) {
        const typesB = fieldsB.get(fieldName);
        if (!typesB || typesA.length !== typesB.length) return false;
        for (let i = 0; i < typesA.length; i++) {
          if (this.staticValueKey(typesA[i]!) !== this.staticValueKey(typesB[i]!)) return false;
        }
      }
    }
    return true;
  }

  private addManagedFieldsUnknown(
    className: string,
    target: PendingFieldTypeMap,
  ): void {
    for (const cls of [className, ...this.getClassAncestors(className)]) {
      const fields = this.constructorManagedFieldsByClass.get(cls);
      if (!fields) continue;
      for (const fieldName of fields) {
        this.addPendingFieldTypes(target, cls, fieldName, null);
      }
    }
  }

  private literalOptionInjectionCall(
    file: IndexedFile,
    call: CallSite,
  ): LiteralOptionInjection | undefined {
    if (
      call.callSyntax !== 'method' ||
      (call.methodName !== 'assignCommand' && call.methodName !== 'assignModule')
    ) {
      return undefined;
    }
    const receiver = call.receiverSegments?.[0];
    if (!receiver) return undefined;
    const normalized = receiver.startsWith('$') ? receiver.slice(1) : receiver;
    if (!['self', 'this', 'aThis'].includes(normalized)) return undefined;
    const parts: Range[] = nonEmptyCallParameterRanges(call);
    for (let index = 0; index < parts.length; index++) {
      const range = parts[index]!;
      const raw = file.text.slice(range.start, range.end);
      if (!CLASS_DEF_LITERAL_RE.test(raw)) continue;
      const classDef = this.parseClassDef(raw, range.start, file, 'literal');
      if (!classDef) continue;
      const targetFile = classDef.targetPath
        ? this.files.get(classDef.targetPath)
        : undefined;
      if (!targetFile) continue;
      if (this.getTargetClassDeclarations(targetFile, classDef.className).length === 0) {
        continue;
      }
      return { className: classDef.className, optionRanges: parts.slice(index + 1) };
    }
    return undefined;
  }

  private createOptionsParameterIndex(method: MethodDeclaration): number {
    // Опции конструктора передаются параметром с суффиксом Options,
    // а однопараметровый create принимает их первым.
    const named = method.parameters.findIndex((parameter) =>
      /options$/i.test(parameter.name),
    );
    if (named >= 0) return named;
    if (method.parameters.length === 1) return 0;
    return -1;
  }

  private collectLiteralOptionCallFieldTypes(
    file: IndexedFile,
    call: CallSite,
    literalCall: LiteralOptionInjection,
    target: PendingFieldTypeMap,
  ): void {
    const explicitOnly = call.methodName === 'assignModule';
    if (explicitOnly && literalCall.optionRanges.length === 0) return;
    let optionMap: OptionTypeMap = new Map();
    let unknown = false;
    for (const range of literalCall.optionRanges) {
      const rangeMap = this.callArgumentOptionTypes(file, call, range);
      if (rangeMap === null) {
        unknown = true;
        break;
      }
      for (const [optionKey, types] of rangeMap) {
        this.mergeOptionTypes(optionMap, optionKey, types);
        if (this.optionIsLiteralTrue(rangeMap, optionKey)) {
          this.markOptionLiteralTrue(optionMap, optionKey);
        }
      }
    }
    if (unknown) optionMap = new Map();
    for (const declaration of this.findMethodDeclarations(literalCall.className, 'create')) {
      const paramIndex = this.createOptionsParameterIndex(declaration.method);
      if (paramIndex < 0) continue;
      const argTypesByParam: ConstructorArgOptions = new Map();
      argTypesByParam.set(paramIndex, unknown ? null : optionMap);
      this.processCreateMethodFieldOptions(
        declaration,
        argTypesByParam,
        paramIndex + 1,
        new Set<string>(),
        target,
        literalCall.className,
        explicitOnly,
      );
    }
  }

  private processModelChainMixinCallOptions(
    file: IndexedFile,
    call: CallSite,
    method: MethodDeclaration,
    argTypesByParam: ConstructorArgOptions,
    target: PendingFieldTypeMap,
    targetClassName: string,
  ): void {
    const ranges = nonEmptyCallParameterRanges(call);
    if (ranges.length < 2) return;
    const optionsRange = ranges[1]!;
    const options = this.forwardedBaseArgumentOptions(
      file,
      call,
      optionsRange,
      method,
      argTypesByParam,
    );
    if (!options) return;
    const ignoreSQLFields = this.optionIsLiteralTrue(options, 'ignoreSQLFields');
    const mappings: Array<{
      optionKey: string;
      fieldNames: string[];
      skipWhenIgnoredSQL?: boolean;
    }> = [
      { optionKey: 'core', fieldNames: ['_core', 'core'] },
      { optionKey: 'sql', fieldNames: ['_csql', 'CSQL'], skipWhenIgnoredSQL: true },
      { optionKey: 'schema', fieldNames: ['_schema', 'SCHEMA'], skipWhenIgnoredSQL: true },
    ];
    for (const mapping of mappings) {
      if (ignoreSQLFields && mapping.skipWhenIgnoredSQL) continue;
      if (!options.has(mapping.optionKey)) continue;
      const types = options.get(mapping.optionKey) ?? null;
      for (const fieldName of mapping.fieldNames) {
        this.addPendingFieldTypes(target, targetClassName, fieldName, types);
      }
    }
  }

  private collectConstructorOptionFieldTypes(
    file: IndexedFile,
    call: CallSite,
    target: PendingFieldTypeMap,
  ): void {
    const className = call.className;
    if (!className) return;
    const enclosingMethod = call.enclosingMethod ?? file.parse.enclosingMethod(call.range.start);
    if (this.isInsideControlFlow(file, call.range.start, enclosingMethod)) {
      this.addManagedFieldsUnknown(className, target);
      return;
    }
    const argTypesByParam: ConstructorArgOptions = new Map();
    const ranges = nonEmptyCallParameterRanges(call);
    ranges.forEach((range, index) => {
      argTypesByParam.set(index, this.callArgumentOptionTypes(file, call, range));
    });
    for (const declaration of this.findMethodDeclarations(className, 'create')) {
      this.processCreateMethodFieldOptions(
        declaration,
        argTypesByParam,
        ranges.length,
        new Set<string>(),
        target,
        className,
      );
    }
  }

  private optionEntryParameterReference(
    file: IndexedFile,
    entry: OptionEntry,
  ): { paramName: string; optionKey?: string } | undefined {
    const range = this.innerRange(file, entry.valueNode);
    if (!range) return undefined;
    const occurrence = this.variableOccurrenceAtRange(file, range);
    if (!occurrence) return undefined;
    if (occurrence.propertyChain.length === 0) return { paramName: occurrence.rawName };
    const optionKey = occurrence.propertyChain[0];
    if (occurrence.propertyChain.length === 1 && optionKey) {
      return { paramName: occurrence.rawName, optionKey };
    }
    return undefined;
  }

  private forwardedBaseArgumentOptions(
    file: IndexedFile,
    baseCall: CallSite,
    range: Range,
    method: MethodDeclaration,
    argTypesByParam: ConstructorArgOptions,
  ): OptionTypeMap | null {
    const result: OptionTypeMap = new Map();
    const paramIndexByName = new Map(
      method.parameters.map((parameter, index) => [parameter.name, index]),
    );
    let recognized = false;
    const forwardParam = (paramIndex: number): void => {
      const current = argTypesByParam.get(paramIndex);
      if (current === undefined) return;
      recognized = true;
      if (current === null) return;
      for (const [optionKey, types] of current) {
        this.mergeOptionTypes(result, optionKey, types);
        if (this.optionIsLiteralTrue(current, optionKey)) {
          this.markOptionLiteralTrue(result, optionKey);
        }
      }
    };
    for (const entry of this.optionEntriesInRange(baseCall, range)) {
      recognized = true;
      const paramRef = this.optionEntryParameterReference(file, entry);
      const paramIndex = paramRef ? paramIndexByName.get(paramRef.paramName) : undefined;
      if (paramRef && paramIndex !== undefined) {
        if (paramRef.optionKey) {
          const current = argTypesByParam.get(paramIndex);
          const types = current ? current.get(paramRef.optionKey) : null;
          this.mergeOptionTypes(result, entry.key, types ?? null);
          if (current && this.optionIsLiteralTrue(current, paramRef.optionKey)) {
            this.markOptionLiteralTrue(result, entry.key);
          }
        } else {
          this.mergeOptionTypes(result, entry.key, null);
        }
        continue;
      }
      const types = this.optionEntryValueTypes(file, entry);
      this.mergeOptionTypes(result, entry.key, types.length > 0 ? types : null);
      if (this.optionEntryValueIsLiteralTrue(file, entry)) {
        this.markOptionLiteralTrue(result, entry.key);
      }
    }
    const wholeVar = this.variableOccurrenceAtRange(file, range);
    if (wholeVar && wholeVar.propertyChain.length === 0) {
      const paramIndex = paramIndexByName.get(wholeVar.rawName);
      if (paramIndex !== undefined) forwardParam(paramIndex);
    }
    const hashCreate = file.parse.symbols.calls.find(
      (candidate) =>
        candidate.callSyntax === 'constructor' &&
        candidate.className === 'hash' &&
        candidate.methodName === 'create' &&
        candidate.range.start >= range.start &&
        candidate.range.end <= range.end,
    );
    if (hashCreate) {
      const innerParameter = hashCreate.parameters[0];
      if (innerParameter && innerParameter.range.end > innerParameter.range.start) {
        const innerVar = this.variableOccurrenceAtRange(file, innerParameter.range);
        if (innerVar && innerVar.propertyChain.length === 0) {
          const paramIndex = paramIndexByName.get(innerVar.rawName);
          if (paramIndex !== undefined) forwardParam(paramIndex);
        }
      }
    }
    return recognized ? result : null;
  }

  private bindingOptionTypes(
    binding: CreateFieldOptionBinding,
    argTypesByParam: ConstructorArgOptions,
    argCount: number,
  ): StaticValue[] | null {
    if (binding.paramIndex >= argCount) return null;
    const options = argTypesByParam.get(binding.paramIndex);
    if (!options) return null;
    if (!options.has(binding.optionKey)) return null;
    return options.get(binding.optionKey) ?? null;
  }

  private processCreateMethodFieldOptions(
    declaration: ProjectMethodDeclaration,
    argTypesByParam: ConstructorArgOptions,
    argCount: number,
    visited: Set<string>,
    target: PendingFieldTypeMap,
    targetClassName: string,
    explicitOnly = false,
  ): void {
    const key = this.methodDeclarationKey(declaration);
    if (visited.has(key)) return;
    visited.add(key);
    const file = declaration.file;
    const method = declaration.method;
    for (const binding of this.createFieldBindings(declaration)) {
      if (explicitOnly) {
        const options =
          binding.paramIndex < argCount
            ? argTypesByParam.get(binding.paramIndex)
            : undefined;
        if (!options || !options.has(binding.optionKey)) continue;
      }
      this.addPendingFieldTypes(
        target,
        method.className,
        binding.fieldName,
        this.bindingOptionTypes(binding, argTypesByParam, argCount),
      );
    }
    for (const call of file.parse.symbols.calls) {
      if (call.range.start < method.range.start || call.range.end > method.range.end) {
        continue;
      }
      if (
        call.callSyntax === 'static' &&
        call.className === 'pfModelChainMixin' &&
        call.methodName === 'mixin'
      ) {
        this.processModelChainMixinCallOptions(
          file,
          call,
          method,
          argTypesByParam,
          target,
          targetClassName,
        );
        continue;
      }
      if (
        call.callSyntax !== 'static' ||
        call.className !== 'BASE' ||
        call.methodName !== 'create'
      ) {
        continue;
      }
      if (this.isInsideControlFlow(file, call.range.start, method)) {
        for (const base of this.getClassBases(method.className)) {
          this.addManagedFieldsUnknown(base, target);
        }
        continue;
      }
      const baseArgTypes: ConstructorArgOptions = new Map();
      const baseRanges = nonEmptyCallParameterRanges(call);
      baseRanges.forEach((range, index) => {
        baseArgTypes.set(
          index,
          this.forwardedBaseArgumentOptions(
            file,
            call,
            range,
            method,
            argTypesByParam,
          ),
        );
      });
      for (const base of this.getClassBases(method.className)) {
        for (const baseDeclaration of this.findMethodDeclarations(base, 'create')) {
          this.processCreateMethodFieldOptions(
            baseDeclaration,
            baseArgTypes,
            baseRanges.length,
            visited,
            target,
            targetClassName,
            explicitOnly,
          );
        }
      }
    }
    visited.delete(key);
  }

  private inferLocalStaticTypes(
    file: IndexedFile,
    varName: string,
    beforeOffset: number,
    method: MethodDeclaration | undefined,
  ): StaticValue[] {
    const cacheKey = this.localStaticTypesCacheKey('local', file, method, varName, beforeOffset);
    const cached = this.localStaticTypesCache.get(cacheKey);
    if (cached) return cached;
    const values: StaticValue[] = [];
    let suppressedCycle = false;
    for (const occurrence of file.parse.symbols.variables) {
      if (occurrence.rawName !== varName || occurrence.propertyChain.length !== 0) continue;
      if (occurrence.kind !== 'write') continue;
      if (occurrence.range.start >= beforeOffset || occurrence.range.end > beforeOffset) continue;
      if (
        method &&
        (occurrence.range.start < method.range.start || occurrence.range.end > method.range.end)
      ) {
        continue;
      }
      const key = `${file.path}|${occurrence.range.start}|${beforeOffset}`;
      if (this.aliasInferenceStack.has(key)) {
        suppressedCycle = true;
        continue;
      }
      this.aliasInferenceStack.add(key);
      try {
        values.push(...this.inferStaticTypesOfPut(file, occurrence.node));
      } finally {
        this.aliasInferenceStack.delete(key);
      }
    }
    const unique = this.dedupeStaticValues(values);
    const result = unique.length === 1 ? unique : [];
    if (!suppressedCycle) this.localStaticTypesCache.set(cacheKey, result);
    return result;
  }

  private isAliasWriteOccurrence(file: IndexedFile, occurrence: VariableOccurrence): boolean {
    if (occurrence.kind !== 'write' || occurrence.propertyChain.length !== 0) return false;
    const aliasNode = this.aliasExpressionNode(occurrence.node);
    return !!aliasNode && !!this.variableOccurrenceForNode(file, aliasNode);
  }

  getAliasTargetClasses(
    file: IndexedFile,
    occurrence: VariableOccurrence,
    isCancelled?: CancellationCheck,
  ): string[] {
    if (isCancelled?.()) return [];
    const className = this.classNameAtParse(file, occurrence.range.start);
    const name = occurrence.rawName || occurrence.name;
    if (this.isAliasWriteOccurrence(file, occurrence)) {
      const aliasNode = this.aliasExpressionNode(occurrence.node);
      const expressionOccurrence = aliasNode
        ? this.variableOccurrenceForNode(file, aliasNode)
        : undefined;
      if (expressionOccurrence) {
        const classes = new Set<string>();
        for (const value of this.inferTypesOfVariableExpression(file, expressionOccurrence)) {
          if (value.kind === 'class') classes.add(value.className);
        }
        return [...classes];
      }
    }
    const method = file.parse.enclosingMethod(occurrence.range.start);
    let hasAliasWrite = false;
    if (method && this.isLocalNameInMethod(method, name)) {
      hasAliasWrite = file.parse.symbols.variables.some(
        (candidate) =>
          candidate.kind === 'write' &&
          candidate.rawName === name &&
          candidate.propertyChain.length === 0 &&
          candidate.range.start < occurrence.range.start &&
          candidate.range.start >= method.range.start &&
          candidate.range.end <= method.range.end &&
          this.isAliasWriteOccurrence(file, candidate),
      );
    } else if (className && className !== 'MAIN') {
      for (const candidateFile of this.getFiles()) {
        if (isCancelled?.()) return [];
        for (const candidate of candidateFile.parse.symbols.variables) {
          if (isCancelled?.()) return [];
          if (candidate.kind !== 'write') continue;
          if (candidate.rawName !== name) continue;
          if (candidate.propertyChain.length !== 0) continue;
          if (this.classNameAtParse(candidateFile, candidate.range.start) !== className) {
            continue;
          }
          if (
            this.isLocalNameInMethod(
              candidateFile.parse.enclosingMethod(candidate.range.start),
              name,
            )
          ) {
            continue;
          }
          if (!this.isAliasWriteOccurrence(candidateFile, candidate)) continue;
          hasAliasWrite = true;
          break;
        }
        if (hasAliasWrite) break;
      }
    }
    if (!hasAliasWrite) return [];
    const types = this.resolveOccurrenceBaseTypes(file, occurrence, className);
    const classes = new Set<string>();
    for (const value of types) {
      if (value.kind === 'class') classes.add(value.className);
    }
    return [...classes];
  }

  private isConstructorOptionFieldUnknown(
    className: string,
    fieldName: string,
  ): boolean {
    const visited = new Set<string>();
    const visit = (cls: string): boolean => {
      if (visited.has(cls)) return false;
      visited.add(cls);
      if (this.constructorOptionUnknownFields.get(cls)?.has(fieldName)) return true;
      for (const base of this.baseByClass.get(cls) ?? []) {
        if (visit(base)) return true;
      }
      return false;
    };
    if (visit(className)) return true;
    for (const mixin of this.getClassMixins(className)) {
      if (visit(mixin)) return true;
    }
    return false;
  }

  private findFieldStaticTypes(className: string, fieldName: string): StaticValue[] {
    if (this.isConstructorOptionFieldUnknown(className, fieldName)) return [];
    const visited = new Set<string>();
    const visit = (cls: string): StaticValue[] => {
      if (visited.has(cls)) return [];
      visited.add(cls);
      const direct = this.fieldTypesByClass.get(cls)?.get(fieldName);
      if (direct && direct.length > 0) return direct;
      const fromOptions = this.constructorOptionFieldTypes.get(cls)?.get(fieldName);
      if (fromOptions && fromOptions.length > 0) return fromOptions;
      for (const base of this.baseByClass.get(cls) ?? []) {
        const inherited = visit(base);
        if (inherited.length > 0) return inherited;
      }
      return [];
    };
    const fromHierarchy = visit(className);
    if (fromHierarchy.length > 0) return fromHierarchy;
    for (const mixin of this.getClassMixins(className)) {
      const fromMixin = visit(mixin);
      if (fromMixin.length > 0) return fromMixin;
    }
    return [];
  }

  private assignedPropertyTypeFallback(propName: string): StaticValue[] {
    const values = this.assignedPropertyTypes.get(propName);
    if (!values || values.length === 0) return [];
    const unique = this.dedupeStaticValues(values);
    return unique.length === 1 ? unique : [];
  }

  getCallReceiverClasses(file: IndexedFile, call: CallSite): string[] {
    const classes = new Set<string>();
    for (const value of this.resolveCallBaseTypes(file, call)) {
      if (value.kind === 'class') classes.add(value.className);
    }
    return [...classes];
  }

  getForeachBindings(file: IndexedFile): ForeachBindingInfo[] {
    return this.foreachBindingsByFile.get(file.path) ?? [];
  }

  getForeachDeclarationAt(
    file: IndexedFile,
    offset: number,
  ): { binding: ForeachBindingInfo; variable: ForeachVariableBinding } | undefined {
    const bindings = this.getForeachBindings(file);
    if (bindings.length === 0) return undefined;
    const hit = findForeachDeclarationAt(
      bindings.map((entry) => entry.scope),
      offset,
    );
    if (!hit) return undefined;
    const binding = bindings.find((entry) => entry.scope === hit.scope);
    return binding ? { binding, variable: hit.binding } : undefined;
  }

  findForeachBindingForName(
    file: IndexedFile,
    offset: number,
    name: string,
  ): { binding: ForeachBindingInfo; variable: ForeachVariableBinding } | undefined {
    const bindings = this.getForeachBindings(file);
    if (bindings.length === 0) return undefined;
    const hit = findForeachVariableAt(
      bindings.map((entry) => entry.scope),
      offset,
      name,
    );
    if (!hit) return undefined;
    const binding = bindings.find((entry) => entry.scope === hit.scope);
    return binding ? { binding, variable: hit.binding } : undefined;
  }

  getOccurrenceStaticTypes(
    file: IndexedFile,
    occurrence: { rawName: string; name: string; range: Range },
  ): StaticValue[] {
    return this.resolveOccurrenceBaseTypes(
      file,
      occurrence,
      this.classNameAtParse(file, occurrence.range.start),
    );
  }

  getFieldStaticTypes(className: string, fieldName: string): StaticValue[] {
    return this.findFieldStaticTypes(className, fieldName);
  }

  findOrmFieldDeclarations(className: string, fieldName: string): OrmFieldDeclaration[] {
    const classes = new Set([className, ...this.getClassAncestors(className)]);
    return this.ormFields.filter(
      (declaration) =>
        declaration.name === fieldName && classes.has(declaration.className),
    );
  }

  private hasDeclaredOrAssignedField(className: string, fieldName: string): boolean {
    const visited = new Set<string>();
    const check = (cls: string): boolean => {
      if (visited.has(cls)) return false;
      visited.add(cls);
      if (this.assignedFieldsByClass.get(cls)?.has(fieldName)) return true;
      if (this.fieldTypesByClass.get(cls)?.has(fieldName)) return true;
      if (this.constructorManagedFieldsByClass.get(cls)?.has(fieldName)) return true;
      if (this.exportedFieldsByClass.get(cls)?.has(fieldName)) return true;
      if (
        this.ormFields.some(
          (declaration) => declaration.className === cls && declaration.name === fieldName,
        )
      ) {
        return true;
      }
      for (const base of this.baseByClass.get(cls) ?? []) {
        if (check(base)) return true;
      }
      return false;
    };
    if (check(className)) return true;
    for (const mixin of this.getClassMixins(className)) {
      if (check(mixin)) return true;
    }
    return false;
  }

  private findPropertyMethodFallback(
    classTypes: Array<{ kind: 'class'; className: string }>,
    methodName: string,
  ): { methods: ProjectMethodDeclaration[]; catalogMethod?: CatalogMethodRef } {
    const methods: ProjectMethodDeclaration[] = [];
    const seen = new Set<string>();
    const add = (declaration: ProjectMethodDeclaration): void => {
      const key = this.methodDeclarationKey(declaration);
      if (seen.has(key)) return;
      seen.add(key);
      methods.push(declaration);
    };
    for (const value of classTypes) {
      for (const declaration of this.findMethodDeclarations(value.className, methodName)) {
        add(declaration);
      }
      for (const mixin of this.getClassMixins(value.className)) {
        for (const declaration of this.findMethodDeclarations(mixin, methodName)) {
          add(declaration);
        }
      }
    }
    if (methods.length > 0) return { methods };
    const visited = new Set<string>();
    for (const value of classTypes) {
      const queue = [value.className];
      while (queue.length > 0) {
        const cls = queue.shift()!;
        if (visited.has(cls)) continue;
        visited.add(cls);
        if (this.findClassDeclarations(cls).length === 0) {
          const found = findCatalogMethod(this.snapshot, cls, methodName);
          if (found) {
            return {
              methods: [],
              catalogMethod: {
                className: found.cls.name,
                methodName: found.method.name,
              },
            };
          }
          continue;
        }
        for (const base of this.baseByClass.get(cls) ?? []) queue.push(base);
      }
    }
    return { methods: [] };
  }

  private resolveForeachReceiverTypes(file: IndexedFile, call: CallSite): StaticValue[] {
    const segments = call.receiverSegments;
    if (!segments || segments.length === 0) return [];
    let types = this.resolveCallBaseTypes(file, call);
    if (segments.length > 1) {
      const owner =
        call.enclosingMethod?.className ?? this.classNameAtParse(file, call.range.start);
      for (let i = 1; i < segments.length; i++) {
        const resolution = this.resolvePropertyOnTypes(types, segments[i]!, owner);
        types = resolution.types;
        if (types.length === 0) break;
      }
    }
    return types;
  }

  private collectForeachValueTypes(receiverTypes: StaticValue[]): StaticValue[] {
    const values: StaticValue[] = [];
    for (const type of receiverTypes) {
      if (type.kind !== 'hash') continue;
      for (const entry of type.entries ?? []) {
        if (entry.valueTypes) values.push(...entry.valueTypes);
      }
    }
    return this.dedupeStaticValues(values);
  }

  findExplicitProperty(
    className: string,
    propName: string,
  ): { getters: ProjectMethodDeclaration[]; setters: ProjectMethodDeclaration[] } | undefined {
    const getterName = `GET_${propName}`;
    const setterName = `SET_${propName}`;
    const classChain = [className, ...this.getClassAncestors(className)];
    const mixins = this.getClassMixins(className);
    const dedupe = (declarations: ProjectMethodDeclaration[]): ProjectMethodDeclaration[] => {
      const seen = new Set<string>();
      const out: ProjectMethodDeclaration[] = [];
      for (const declaration of declarations) {
        const key = this.methodDeclarationKey(declaration);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(declaration);
      }
      return out;
    };
    const find = (methodName: string): ProjectMethodDeclaration[] => {
      for (const cls of classChain) {
        const direct = this.methodsByClass.get(cls)?.get(methodName);
        if (direct && direct.length > 0) return dedupe(direct);
      }
      for (const mixin of mixins) {
        const direct = this.methodsByClass.get(mixin)?.get(methodName);
        if (direct && direct.length > 0) return dedupe(direct);
      }
      return [];
    };
    const getters = find(getterName);
    const setters = find(setterName);
    if (getters.length === 0 && setters.length === 0) return undefined;
    return { getters, setters };
  }

  private resolveOccurrenceBaseTypes(
    file: IndexedFile,
    occurrence: { rawName: string; name: string; range: Range },
    className: string,
    strictLocals = false,
  ): StaticValue[] {
    if (occurrence.rawName === 'self') {
      return className ? [{ kind: 'class', className }] : [];
    }
    const name = occurrence.rawName || occurrence.name;
    const foreachBinding = this.findForeachBindingForName(
      file,
      occurrence.range.start,
      name,
    );
    if (foreachBinding) {
      return foreachBinding.variable.kind === 'key'
        ? [{ kind: 'primitive', name: 'string' }]
        : foreachBinding.binding.valueTypes;
    }
    const method = file.parse.enclosingMethod(occurrence.range.start);
    if (name === 'core' && className) {
      const special = this.resolveCoreSpecialTypes(
        [{ kind: 'class', className }],
        className,
      );
      if (special !== undefined) return special;
    }
    const isLocal =
      !!method &&
      (this.isLocalNameInMethod(method, name) ||
        (strictLocals &&
          this.hasLocalVariableWrites(file, method, name, occurrence.range.start)));
    if (method && isLocal) {
      if (strictLocals) {
        return this.inferStrictLocalStaticTypes(file, name, occurrence.range.start, method);
      }
      const local = this.inferLocalStaticTypes(file, name, occurrence.range.start, method);
      if (local.length > 0) return local;
    }
    if (className && className !== 'MAIN') {
      const fieldTypes = this.findFieldStaticTypes(className, name);
      if (fieldTypes.length > 0) return fieldTypes;
    }
    if (method && !strictLocals) {
      const local = this.inferLocalStaticTypes(file, name, occurrence.range.start, method);
      if (local.length > 0) return local;
    }
    const globals = this.variableClassTypes.get(name);
    if (globals) {
      return [...globals].map((cls) => ({ kind: 'class' as const, className: cls }));
    }
    return [];
  }

  private bareReceiverName(call: CallSite): string | undefined {
    if (
      call.callSyntax !== 'method' ||
      call.staticField ||
      !call.receiverSegments ||
      call.receiverSegments.length !== 1
    ) {
      return undefined;
    }
    const first = call.receiverSegments[0];
    if (!first) return undefined;
    const normalized = first.startsWith('$') ? first.slice(1) : first;
    if (!normalized || normalized === 'self' || normalized === 'this' || normalized === 'core') {
      return undefined;
    }
    return normalized;
  }

  private receiverHasLocalBindingAt(
    file: IndexedFile,
    call: CallSite,
    name: string,
    method: MethodDeclaration | undefined,
  ): boolean {
    if (!method) return false;
    if (name === 'result' || this.isDeclaredLocalName(method, name)) return true;
    if (!method.allVarsLocal) return false;
    return this.hasLocalVariableWrites(file, method, name, call.range.start);
  }

  private bareReceiverHasPropertyTarget(resolution: ChainSegmentResolution): boolean {
    return (
      resolution.explicit ||
      resolution.modules.length > 0 ||
      resolution.exportedFields.length > 0 ||
      resolution.fields.length > 0 ||
      resolution.types.length > 0
    );
  }

  /**
   * Разрешает односегментный bare-получатель `^name.method` как свойство `$self.name`,
   * если имя не перекрыто реальной локальной/foreach-переменной в этой точке вызова.
   */
  resolveBareReceiverProperty(
    file: IndexedFile,
    call: CallSite,
  ): ChainSegmentResolution | undefined {
    const name = this.bareReceiverName(call);
    if (!name) return undefined;
    if (this.findForeachBindingForName(file, call.range.start, name)) return undefined;
    const method = call.enclosingMethod;
    if (this.receiverHasLocalBindingAt(file, call, name, method)) return undefined;
    const owner =
      call.enclosingMethod?.className ?? this.classNameAtParse(file, call.range.start);
    if (!owner || owner === 'MAIN') return undefined;
    const resolution = this.resolvePropertyOnTypes(
      [{ kind: 'class', className: owner }],
      name,
      owner,
    );
    if (
      !this.bareReceiverHasPropertyTarget(resolution) &&
      this.templateDefaultReceiverClasses(file, name).length > 0
    ) {
      return undefined;
    }
    return resolution;
  }

  private resolveCallBaseTypes(file: IndexedFile, call: CallSite): StaticValue[] {
    if (call.staticField) {
      return this.resolveStaticField(file, call.staticField)?.types ?? [];
    }
    const first = call.receiverSegments?.[0];
    if (!first) return [];
    const normalized = first.startsWith('$') ? first.slice(1) : first;
    const owner =
      call.enclosingMethod?.className ?? this.classNameAtParse(file, call.range.start);
    if (normalized === 'self' || normalized === 'this') {
      return owner ? [{ kind: 'class', className: owner }] : [];
    }
    if (normalized === 'core' && owner) {
      const special = this.resolveCoreSpecialTypes(
        [{ kind: 'class', className: owner }],
        owner,
      );
      if (special !== undefined) return special;
    }
    const foreachBinding = this.findForeachBindingForName(
      file,
      call.range.start,
      normalized,
    );
    if (foreachBinding) {
      return foreachBinding.variable.kind === 'key'
        ? [{ kind: 'primitive', name: 'string' }]
        : foreachBinding.binding.valueTypes;
    }
    const method = call.enclosingMethod;
    if (this.receiverHasLocalBindingAt(file, call, normalized, method) && method) {
      return this.inferLocalStaticTypes(file, normalized, call.range.start, method);
    }
    if (owner && owner !== 'MAIN') {
      const property = this.resolveBareReceiverProperty(file, call);
      if (property && this.bareReceiverHasPropertyTarget(property)) {
        return property.types;
      }
    }
    if (method) {
      const local = this.inferLocalStaticTypes(file, normalized, call.range.start, method);
      if (local.length > 0) return local;
    }
    const defaultClasses = this.templateDefaultReceiverClasses(file, normalized);
    if (defaultClasses.length > 0) {
      return defaultClasses.map((className) => ({ kind: 'class' as const, className }));
    }
    const globals = this.variableClassTypes.get(normalized);
    if (globals) {
      return [...globals].map((cls) => ({ kind: 'class' as const, className: cls }));
    }
    return [];
  }

  private resolvePropertyOnTypes(
    types: StaticValue[],
    propName: string,
    contextClassName: string,
    allowMethodFallback = false,
  ): ChainSegmentResolution {
    const resolution = emptySegmentResolution();
    const classTypes = staticValueClasses(types);
    if (propName === 'core') {
      const special = this.resolveCoreSpecialTypes(types, contextClassName);
      if (special !== undefined) {
        resolution.core = true;
        resolution.types = special;
        return resolution;
      }
    }
    let blockedGlobalFallback = false;
    for (const value of types) {
      if (value.kind === 'class') {
        const binding = this.findChainModuleBinding(value.className, propName);
        if (binding) {
          resolution.modules.push({ className: binding.className, binding });
          resolution.types.push({ kind: 'class', className: binding.className });
          continue;
        }
        const explicit = this.findExplicitProperty(value.className, propName);
        if (explicit) {
          resolution.explicit = true;
          resolution.explicitName = propName;
          resolution.getters.push(...explicit.getters);
          resolution.setters.push(...explicit.setters);
          for (const getter of explicit.getters) {
            resolution.types.push(...this.inferMethodReturnTypes(getter));
          }
          continue;
        }
        const exported = this.getExportedFieldBindings(value.className).get(propName);
        if (exported) {
          resolution.exportedFields.push(exported);
          if (exported.variableName) {
            resolution.types.push(
              ...this.findFieldStaticTypes(value.className, exported.variableName),
            );
          }
          continue;
        }
        if (this.hasDeclaredOrAssignedField(value.className, propName)) {
          resolution.fields.push({ className: value.className, fieldName: propName });
        } else {
          resolution.unresolvedFields.push({ className: value.className, fieldName: propName });
        }
        const fieldTypes = this.findFieldStaticTypes(value.className, propName);
        if (fieldTypes.length > 0) resolution.types.push(...fieldTypes);
        else if (this.isConstructorOptionFieldUnknown(value.className, propName)) {
          blockedGlobalFallback = true;
        } else {
          resolution.types.push(...this.assignedPropertyTypeFallback(propName));
        }
      } else if (value.kind === 'hash') {
        for (const entry of value.entries ?? []) {
          if (entry.name !== propName) continue;
          resolution.hashKeys.push(entry);
          if (entry.valueTypes) resolution.types.push(...entry.valueTypes);
        }
      }
    }
    if (
      allowMethodFallback &&
      resolution.modules.length === 0 &&
      !resolution.explicit &&
      resolution.exportedFields.length === 0 &&
      resolution.fields.length === 0 &&
      resolution.hashKeys.length === 0 &&
      classTypes.length > 0
    ) {
      const fallback = this.findPropertyMethodFallback(classTypes, propName);
      resolution.methods.push(...fallback.methods);
      if (fallback.catalogMethod) resolution.catalogMethod = fallback.catalogMethod;
    }
    if (propName === 'core' && resolution.types.length === 0) {
      resolution.types.push(...this.coreGlobalTypes());
    }
    if (resolution.types.length === 0 && !blockedGlobalFallback) {
      resolution.types.push(...this.assignedPropertyTypeFallback(propName));
    }
    resolution.types = this.dedupeStaticValues(resolution.types);
    return resolution;
  }

  resolveVariablePropertySegment(
    file: IndexedFile,
    occurrence: { rawName: string; name: string; range: Range; kind: string; propertyChain: string[] },
    segmentIndex: number,
    strictLocals = false,
  ): ChainSegmentResolution {
    const segments = occurrence.propertyChain;
    if (segmentIndex < 0 || segmentIndex >= segments.length) {
      return emptySegmentResolution();
    }
    const className = this.classNameAtParse(file, occurrence.range.start);
    let types: StaticValue[];
    if (occurrence.rawName === 'self') {
      types = className ? [{ kind: 'class', className }] : [];
    } else {
      types = this.resolveOccurrenceBaseTypes(file, occurrence, className, strictLocals);
    }
    for (let i = 0; i <= segmentIndex; i++) {
      const propName = segments[i]!;
      const resolution = this.resolvePropertyOnTypes(
        types,
        propName,
        className,
        i === segments.length - 1 && occurrence.kind !== 'write',
      );
      if (i === segmentIndex) return resolution;
      types = resolution.types;
      if (types.length === 0) return emptySegmentResolution();
    }
    return emptySegmentResolution();
  }

  resolveCallChainSegment(
    file: IndexedFile,
    call: CallSite,
    segmentIndex: number,
  ): ChainSegmentResolution {
    const segments = call.receiverSegments;
    if (!segments || segmentIndex < 0 || segmentIndex >= segments.length) {
      return emptySegmentResolution();
    }
    const owner =
      call.enclosingMethod?.className ?? this.classNameAtParse(file, call.range.start);
    if (segmentIndex === 0) {
      const first = segments[0]!;
      const normalized = first.startsWith('$') ? first.slice(1) : first;
      if (normalized === 'core' && owner && this.modelChainClasses.has(owner)) {
        const resolution = this.resolvePropertyOnTypes(
          [{ kind: 'class', className: owner }],
          'core',
          owner,
        );
        if (resolution.core || resolution.explicit || resolution.fields.length > 0) {
          return resolution;
        }
      }
      const resolution = emptySegmentResolution();
      resolution.types = this.resolveCallBaseTypes(file, call);
      return resolution;
    }
    let types = this.resolveCallBaseTypes(file, call);
    if (types.length === 0) return emptySegmentResolution();
    for (let i = 1; i <= segmentIndex; i++) {
      const propName = segments[i]!;
      const resolution = this.resolvePropertyOnTypes(types, propName, owner);
      if (i === segmentIndex) return resolution;
      types = resolution.types;
      if (types.length === 0) return emptySegmentResolution();
    }
    return emptySegmentResolution();
  }

  private findMethodReadOccurrences(
    methodName: string,
    matches: (resolution: ChainSegmentResolution) => boolean,
    isCancelled?: CancellationCheck,
  ): Array<{ file: IndexedFile; range: Range }> {
    const occurrences: Array<{ file: IndexedFile; range: Range }> = [];
    for (const file of this.getFiles()) {
      if (isCancelled?.()) return [];
      for (const occurrence of file.parse.symbols.variables) {
        if (isCancelled?.()) return [];
        if (occurrence.kind !== 'read' || occurrence.propertyChain.length === 0) continue;
        if (occurrence.propertyChain[occurrence.propertyChain.length - 1] !== methodName) {
          continue;
        }
        if (this.isDynamicOffset(file, occurrence.range.start)) continue;
        const segment = occurrence.propertyChain.length - 1;
        const range = occurrence.propertyNameRanges[segment];
        if (!range) continue;
        const resolution = this.resolveVariablePropertySegment(file, occurrence, segment);
        if (matches(resolution)) occurrences.push({ file, range });
      }
    }
    return occurrences;
  }

  getMethodReadOccurrences(
    methodName: string,
    declarationKeys: Set<string>,
    isCancelled?: CancellationCheck,
  ): Array<{ file: IndexedFile; range: Range }> {
    return this.findMethodReadOccurrences(
      methodName,
      (resolution) =>
        resolution.methods.some((declaration) =>
          declarationKeys.has(this.methodDeclarationKey(declaration)),
        ),
      isCancelled,
    );
  }

  getCatalogMethodReadOccurrences(
    catalogClass: string,
    catalogMethod: string,
    isCancelled?: CancellationCheck,
  ): Array<{ file: IndexedFile; range: Range }> {
    return this.findMethodReadOccurrences(
      catalogMethod,
      (resolution) =>
        resolution.catalogMethod?.className === catalogClass &&
        resolution.catalogMethod.methodName === catalogMethod,
      isCancelled,
    );
  }

  /** Истина, если смещение внутри динамического кода, переданного в ^process или ^eval. */
  isDynamicOffset(file: IndexedFile, offset: number): boolean {
    for (const call of file.parse.symbols.calls) {
      if (
        call.receiverKind === 'main' &&
        (call.methodName === 'process' || call.methodName === 'eval') &&
        call.range.start < offset &&
        offset < call.range.end
      ) {
        return true;
      }
    }
    return false;
  }

  private enclosingClassOf(file: IndexedFile, call: CallSite): string | undefined {
    if (call.enclosingMethod) return call.enclosingMethod.className;
    const fallbackClass = this.classNameAtParse(file, call.range.start);
    return this.isTemplateClass(fallbackClass) ? fallbackClass : undefined;
  }

  resolveCall(file: IndexedFile, call: CallSite): CallResolution {
    const result: CallResolution = { projectDeclarations: [] };
    if (this.isDynamicOffset(file, call.range.start)) return result;
    const snapshot = this.getSnapshot();
    const catalogLookup = (
      className: string | undefined,
      methodName: string,
    ): { catalogClass?: string; catalogMethod?: string; catalogDefaultLibrary?: boolean } => {
      if (!className) return {};
      const found = findCatalogMethod(snapshot, className, methodName);
      if (!found) return {};
      const defaultLibrary = found.cls.origin === 'builtin' || found.cls.origin === 'apus';
      return {
        catalogClass: found.cls.name,
        catalogMethod: found.method.name,
        catalogDefaultLibrary: defaultLibrary,
      };
    };

    const dedupeDeclarations = (
      declarations: ProjectMethodDeclaration[],
    ): ProjectMethodDeclaration[] => {
      const seen = new Set<string>();
      const out: ProjectMethodDeclaration[] = [];
      for (const declaration of declarations) {
        const key = this.methodDeclarationKey(declaration);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(declaration);
      }
      return out;
    };
    const lookupMixinDeclarations = (
      className: string,
      methodName: string,
    ): ProjectMethodDeclaration[] => {
      const declarations: ProjectMethodDeclaration[] = [];
      for (const mixin of this.getClassMixins(className)) {
        declarations.push(...this.findMethodDeclarations(mixin, methodName));
      }
      return dedupeDeclarations(declarations);
    };
    const catalogFallbackForHierarchy = (
      className: string,
      methodName: string,
    ): CallResolution | undefined => {
      const visited = new Set<string>();
      const queue = [className];
      while (queue.length > 0) {
        const cls = queue.shift()!;
        if (visited.has(cls)) continue;
        visited.add(cls);
        if (this.findClassDeclarations(cls).length === 0) {
          const cat = catalogLookup(cls, methodName);
          if (cat.catalogClass) return { projectDeclarations: [], ...cat };
          continue;
        }
        for (const base of this.baseByClass.get(cls) ?? []) queue.push(base);
      }
      return undefined;
    };

    if (call.callSyntax === 'static' || call.callSyntax === 'constructor') {
      const className = call.className;
      if (!className) return result;
      if (className === 'BASE') {
        const owner = this.enclosingClassOf(file, call);
        if (!owner) return result;
        const bases = this.getClassBases(owner);
        const declarations: ProjectMethodDeclaration[] = [];
        for (const base of bases) {
          declarations.push(...this.findMethodDeclarations(base, call.methodName));
          declarations.push(...lookupMixinDeclarations(base, call.methodName));
        }
        if (declarations.length > 0) {
          result.projectDeclarations = dedupeDeclarations(declarations);
          return result;
        }
        for (const base of bases) {
          const cat = catalogFallbackForHierarchy(base, call.methodName);
          if (cat) return cat;
        }
        return result;
      }
      const projectDecls = dedupeDeclarations([
        ...this.findMethodDeclarations(className, call.methodName),
        ...lookupMixinDeclarations(className, call.methodName),
      ]);
      if (projectDecls.length > 0) {
        result.projectDeclarations = projectDecls;
        return result;
      }
      return catalogFallbackForHierarchy(className, call.methodName) ?? result;
    }

    if (call.callSyntax === 'main') {
      const enclosingClass = this.enclosingClassOf(file, call);
      if (enclosingClass && this.isTemplateClass(enclosingClass)) {
        const templateDecls = this.findMethodDeclarations(enclosingClass, call.methodName);
        if (templateDecls.length > 0) {
          result.projectDeclarations = dedupeDeclarations(templateDecls);
          return result;
        }
        const defaultDecls = this.resolveTemplateDefaultCallDeclarations(
          file,
          call.methodName,
        );
        if (defaultDecls.length > 0) {
          result.projectDeclarations = dedupeDeclarations(defaultDecls);
        }
        return result;
      }
      if (call.methodName === 'include') {
        result.projectDeclarations = this.findIncludeDeclarations();
        return result;
      }
      // Ищем в объемлющем классе и MAIN.
      const candidateClasses = new Set<string>();
      if (enclosingClass) candidateClasses.add(enclosingClass);
      candidateClasses.add('MAIN');
      const decls: ProjectMethodDeclaration[] = [];
      for (const cls of candidateClasses) {
        for (const d of this.findMethodDeclarations(cls, call.methodName)) decls.push(d);
      }
      if (decls.length > 0) {
        result.projectDeclarations = dedupeDeclarations(decls);
        return result;
      }
      return { projectDeclarations: [], ...catalogLookup('MAIN', call.methodName) };
    }

    // Вызов метода на получателе: ^var.method[...] / ^obj.method[...].
    const receiverSegments = call.receiverSegments ?? [];
    if (call.staticField || receiverSegments.length >= 2) {
      const owner =
        call.enclosingMethod?.className ?? this.classNameAtParse(file, call.range.start);
      let receiverTypes = this.resolveCallBaseTypes(file, call);
      for (let i = 1; i < receiverSegments.length; i++) {
        const propName = receiverSegments[i]!;
        const resolution = this.resolvePropertyOnTypes(receiverTypes, propName, owner);
        receiverTypes = resolution.types;
        if (receiverTypes.length === 0) break;
      }
      const chainClasses = new Set<string>();
      for (const value of receiverTypes) {
        if (value.kind === 'class') chainClasses.add(value.className);
        else if (call.staticField && value.kind === 'primitive') chainClasses.add(value.name);
        else if (call.staticField && value.kind === 'hash') chainClasses.add('hash');
      }
      if (chainClasses.size === 0 && !call.staticField) {
        for (const className of this.resolveChainClasses(
          file,
          call,
          receiverSegments.slice(1),
        )) {
          chainClasses.add(className);
        }
      }
      const finalClasses = [...chainClasses];
      if (finalClasses.length > 0) {
        const declarations: ProjectMethodDeclaration[] = [];
        const seen = new Set<string>();
        for (const className of finalClasses) {
          const candidates = [
            ...this.findMethodDeclarations(className, call.methodName),
            ...(call.staticField ? lookupMixinDeclarations(className, call.methodName) : []),
          ];
          for (const declaration of candidates) {
            const key = `${declaration.file.path}|${declaration.method.nameRange.start}|${declaration.method.nameRange.end}`;
            if (seen.has(key)) continue;
            seen.add(key);
            declarations.push(declaration);
          }
        }
        if (declarations.length > 0) {
          result.projectDeclarations = declarations;
          return result;
        }
        for (const className of finalClasses) {
          const cat = catalogLookup(className, call.methodName);
          if (cat.catalogClass) return { projectDeclarations: [], ...cat };
        }
        return result;
      }
      if (call.staticField) return result;
    }
    if (!call.staticField && call.receiverSegments && call.receiverSegments.length === 1) {
      const receiver = call.receiverSegments[0];
      if (receiver === 'self' || receiver === '$self' || receiver === 'this' || receiver === '$this') {
        const owner = this.enclosingClassOf(file, call);
        if (owner) {
          const declarations = dedupeDeclarations([
            ...this.findMethodDeclarations(owner, call.methodName),
            ...lookupMixinDeclarations(owner, call.methodName),
          ]);
          if (declarations.length > 0) {
            result.projectDeclarations = declarations;
            return result;
          }
          const cat = catalogFallbackForHierarchy(owner, call.methodName);
          if (cat) return cat;
        }
        return result;
      }
      const receiverName = receiver.startsWith('$') ? receiver.slice(1) : receiver;
      const method = file.parse.enclosingMethod(call.range.start);
      const localBinding =
        !!this.findForeachBindingForName(file, call.range.start, receiverName) ||
        this.receiverHasLocalBindingAt(file, call, receiverName, method);
      const property = localBinding
        ? undefined
        : this.resolveBareReceiverProperty(file, call);
      const hasPropertyTarget =
        !!property && this.bareReceiverHasPropertyTarget(property);
      const defaultClasses =
        localBinding || hasPropertyTarget
          ? []
          : this.templateDefaultReceiverClasses(file, receiverName);
      if (defaultClasses.length > 0) {
        const declarations = dedupeDeclarations(
          defaultClasses.flatMap((className) => [
            ...this.findMethodDeclarations(className, call.methodName),
            ...lookupMixinDeclarations(className, call.methodName),
          ]),
        );
        if (declarations.length > 0) {
          result.projectDeclarations = declarations;
          return result;
        }
        for (const className of defaultClasses) {
          const cat = catalogLookup(className, call.methodName);
          if (cat.catalogClass) return { projectDeclarations: [], ...cat };
        }
        return result;
      }
      if (!receiver.startsWith('$')) {
        const authoritativeProperty =
          !!property &&
          (property.explicit ||
            property.modules.length > 0 ||
            property.exportedFields.length > 0);
        const inferred =
          localBinding || authoritativeProperty
            ? undefined
            : this.inferVariableType(file, receiver, call.range.start, method);
        const candidates = new Set<string>();
        for (const className of this.getCallReceiverClasses(file, call)) {
          candidates.add(className);
        }
        if (inferred) candidates.add(inferred);
        if (!localBinding && !authoritativeProperty) {
          for (const className of this.variableClassTypes.get(receiver) ?? []) {
            candidates.add(className);
          }
        }
        for (const candidate of candidates) {
          const projectDecls = dedupeDeclarations([
            ...this.findMethodDeclarations(candidate, call.methodName),
            ...lookupMixinDeclarations(candidate, call.methodName),
          ]);
          if (projectDecls.length > 0) {
            result.projectDeclarations = projectDecls;
            return result;
          }
          const cat = catalogLookup(candidate, call.methodName);
          if (cat.catalogClass) return { projectDeclarations: [], ...cat };
        }
        if (inferred || candidates.size > 0) return result;
      }
    }
    // Особый случай встроенных inc/dec на переменных без вывода типа.
    if (
      call.receiverKind === 'variable' &&
      ['inc', 'dec', '++', '--'].includes(call.methodName)
    ) {
      return {
        projectDeclarations: [],
        catalogClass: 'int',
        catalogMethod: call.methodName,
        catalogDefaultLibrary: true,
        assumedInt: true,
      };
    }
    return result;
  }

  /** Разрешить позицию asset/класса/метода для definition/references. */
  findCallAt(file: IndexedFile, offset: number): { call: CallSite; part: 'class' | 'method' | 'receiver' } | undefined {
    for (const call of file.parse.symbols.calls) {
      if (offset < call.range.start || offset > call.range.end) continue;
      if (
        call.classRange &&
        offset >= call.classRange.start &&
        offset <= call.classRange.end
      ) {
        return { call, part: 'class' };
      }
      if (offset >= call.methodRange.start && offset <= call.methodRange.end) {
        return { call, part: 'method' };
      }
      if (call.receiverRange && offset >= call.receiverRange.start && offset <= call.receiverRange.end) {
        return { call, part: 'receiver' };
      }
    }
    return undefined;
  }

  getEdgeTargetLocation(edge: IncludeEdge): TextRangeLocation | undefined {
    const target = this.files.get(edge.targetPath);
    if (!target) return undefined;
    return {
      uri: target.uri,
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    };
  }

  getStaticFieldClassReferenceRanges(
    name: string,
    isCancelled?: CancellationCheck,
  ): Array<{ file: IndexedFile; range: Range }> {
    const out: Array<{ file: IndexedFile; range: Range }> = [];
    for (const file of this.getFiles()) {
      if (isCancelled?.()) return [];
      for (const occurrence of file.parse.symbols.staticFields) {
        if (isCancelled?.()) return [];
        if (this.isDynamicOffset(file, occurrence.range.start)) continue;
        if (occurrence.className === 'BASE' || occurrence.className === 'CLASS') continue;
        const classNames = this.getStaticFieldClassNames(
          file,
          occurrence.className,
          occurrence.range.start,
        );
        if (!classNames.includes(name)) continue;
        out.push({ file, range: occurrence.classRange });
      }
    }
    return out;
  }

  getAllClassReferences(
    name: string,
    isCancelled?: CancellationCheck,
  ): Array<{ file: IndexedFile; ref: ClassReference }> {
    const out: Array<{ file: IndexedFile; ref: ClassReference }> = [];
    for (const file of this.getFiles()) {
      if (isCancelled?.()) return [];
      for (const ref of file.parse.symbols.classReferences) {
        if (isCancelled?.()) return [];
        if (ref.name === name) out.push({ file, ref });
      }
    }
    return out;
  }

  getAllCalls(isCancelled?: CancellationCheck): Array<{ file: IndexedFile; call: CallSite }> {
    const out: Array<{ file: IndexedFile; call: CallSite }> = [];
    for (const file of this.getFiles()) {
      if (isCancelled?.()) return [];
      for (const call of file.parse.symbols.calls) {
        if (isCancelled?.()) return [];
        out.push({ file, call });
      }
    }
    return out;
  }
}

export class WorkspaceManager {
  private projects: ProjectIndex[] = [];
  private allFiles = new Map<string, IndexedFile>();
  private snapshot: NormalizedSnapshot;

  constructor(rootPaths: string[], snapshot: NormalizedSnapshot, initialize = true) {
    this.snapshot = snapshot;
    for (const root of rootPaths) {
      if (!root) continue;
      const project = new ProjectIndex(root, snapshot);
      if (initialize) project.initialize();
      this.projects.push(project);
    }
    this.refreshAllFiles();
  }

  static createDeferred(rootPaths: string[], snapshot: NormalizedSnapshot): WorkspaceManager {
    return new WorkspaceManager(rootPaths, snapshot, false);
  }

  static async create(
    rootPaths: string[],
    snapshot: NormalizedSnapshot,
    isCancelled?: CancellationCheck,
  ): Promise<WorkspaceManager> {
    const manager = new WorkspaceManager(rootPaths, snapshot, false);
    await manager.initializeAsync(isCancelled);
    return manager;
  }

  getStats(): {
    filesParsed: number;
    metadataRebuilds: number;
    fullInitializations: number;
    fileSymbolUpdates: number;
  } {
    const total = {
      filesParsed: 0,
      metadataRebuilds: 0,
      fullInitializations: 0,
      fileSymbolUpdates: 0,
    };
    for (const project of this.projects) {
      const stats = project.getStats();
      total.filesParsed += stats.filesParsed;
      total.metadataRebuilds += stats.metadataRebuilds;
      total.fullInitializations += stats.fullInitializations;
      total.fileSymbolUpdates += stats.fileSymbolUpdates;
    }
    return total;
  }

  requiresFullReloadForPath(filePath: string): boolean {
    const project =
      this.findProjectForPath(filePath) ??
      this.projects.find((candidate) => candidate.getFile(filePath));
    return project?.needsFullReloadForPath(filePath) ?? false;
  }

  async initializeAsync(isCancelled?: CancellationCheck): Promise<void> {
    for (const project of this.projects) await project.initializeAsync(isCancelled);
    this.refreshAllFiles();
  }

  private refreshAllFiles(): void {
    this.allFiles.clear();
    for (const project of this.projects) {
      for (const file of project.getFiles()) this.allFiles.set(file.path, file);
    }
  }

  getProjects(): ProjectIndex[] {
    return this.projects;
  }

  setRoots(roots: string[]): void {
    // Сохраняем существующие экземпляры проектов, если корни совпадают.
    const existing = new Map(this.projects.map((p) => [p.root, p]));
    const next: ProjectIndex[] = [];
    for (const root of roots) {
      if (!root) continue;
      const canonical = canonicalPath(root);
      const found = existing.get(canonical) ?? new ProjectIndex(canonical, this.snapshot);
      if (!existing.has(canonical)) found.initialize();
      next.push(found);
    }
    this.projects = next;
    this.refreshAllFiles();
  }

  async setRootsAsync(
    roots: string[],
    isCancelled?: CancellationCheck,
    getSnapshot?: (root: string) => NormalizedSnapshot,
  ): Promise<void> {
    const existing = new Map(this.projects.map((p) => [p.root, p]));
    const next: ProjectIndex[] = [];
    for (const root of roots) {
      if (!root) continue;
      const canonical = canonicalPath(root);
      const found =
        existing.get(canonical) ??
        new ProjectIndex(canonical, getSnapshot ? getSnapshot(canonical) : this.snapshot);
      if (!existing.has(canonical)) await found.initializeAsync(isCancelled);
      next.push(found);
    }
    this.projects = next;
    this.refreshAllFiles();
  }

  updateSnapshot(snapshot: NormalizedSnapshot): void {
    this.snapshot = snapshot;
    for (const project of this.projects) project.updateSnapshot(snapshot);
    this.refreshAllFiles();
  }

  async updateSnapshotAsync(
    snapshot: NormalizedSnapshot,
    isCancelled?: CancellationCheck,
  ): Promise<void> {
    this.snapshot = snapshot;
    for (const project of this.projects) {
      await project.updateSnapshotAsync(snapshot, isCancelled);
    }
    this.refreshAllFiles();
  }

  async updateSnapshotsAsync(
    getSnapshot: (root: string) => NormalizedSnapshot,
    isCancelled?: CancellationCheck,
  ): Promise<void> {
    for (const project of this.projects) {
      await project.updateSnapshotAsync(getSnapshot(project.root), isCancelled);
    }
    this.refreshAllFiles();
  }

  /** Переиндексировать файлы workspace с диска (события file watcher). */
  reload(): void {
    for (const project of this.projects) project.initialize();
    this.refreshAllFiles();
  }

  async reloadAsync(isCancelled?: CancellationCheck): Promise<void> {
    for (const project of this.projects) await project.initializeAsync(isCancelled);
    this.refreshAllFiles();
  }

  findProjectForPath(filePath: string): ProjectIndex | undefined {
    const canonical = canonicalPath(filePath);
    let best: ProjectIndex | undefined;
    for (const project of this.projects) {
      const rel = path.relative(project.root, canonical);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        if (!best || project.root.length > best.root.length) best = project;
      }
    }
    return best;
  }

  findProjectForFile(file: IndexedFile): ProjectIndex | undefined {
    const direct = this.findProjectForPath(file.path);
    if (direct) return direct;
    for (const project of this.projects) {
      if (project.getFile(file.path)) return project;
    }
    return undefined;
  }

  findFileByUri(uri: string): IndexedFile | undefined {
    const canonical = canonicalUriPath(uri);
    if (!canonical) return undefined;
    const direct = this.allFiles.get(canonical);
    if (direct) return direct;
    for (const project of this.projects) {
      const f = project.getFile(canonical);
      if (f) return f;
    }
    return undefined;
  }

  updateOpenDocument(uri: string, text: string, parsed: ParseResult): void {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return;
    // Обновляем в проекте-владельце или добавляем в наиболее подходящий проект.
    let project = this.findProjectForPath(filePath);
    if (!project) {
      // Внешний открытый документ: относим к первому проекту.
      project = this.projects[0];
    }
    if (!project) return;
    project.updateOpenDocument(uri, text, parsed);
    this.refreshAllFiles();
  }

  updateOpenDocumentSync(
    uri: string,
    text: string,
    parsed: ParseResult,
    rebuildMetadata = false,
  ): void {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return;
    const project = this.findProjectForPath(filePath) ?? this.projects[0];
    if (!project) return;
    project.updateOpenDocumentSync(uri, text, parsed, rebuildMetadata);
    this.refreshAllFiles();
  }

  removeOpenDocumentOverrideSync(uri: string): void {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return;
    const project =
      this.findProjectForPath(filePath) ??
      this.projects.find(
        (candidate) =>
          candidate.getFile(filePath) !== undefined || candidate.hasOpenDocumentOverride(uri),
      );
    if (!project) return;
    for (const candidate of this.projects) {
      if (
        candidate !== project &&
        candidate.getFile(filePath) === undefined &&
        !candidate.hasOpenDocumentOverride(uri)
      ) {
        continue;
      }
      candidate.removeOpenDocumentOverrideSync(uri);
    }
    this.refreshAllFiles();
  }

  async updateOpenDocumentAsync(
    uri: string,
    text: string,
    parsed: ParseResult,
    isCancelled?: CancellationCheck,
    rebuildMetadata = true,
  ): Promise<void> {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return;
    let project = this.findProjectForPath(filePath);
    if (!project) project = this.projects[0];
    if (!project) return;
    await project.updateOpenDocumentAsync(uri, text, parsed, isCancelled, rebuildMetadata);
    this.refreshAllFiles();
  }

  async refreshMetadataAsync(isCancelled?: CancellationCheck): Promise<void> {
    for (const project of this.projects) {
      await project.refreshMetadataAsync(isCancelled);
    }
    this.refreshAllFiles();
  }

  async syncPathsFromDiskAsync(
    paths: string[],
    isCancelled?: CancellationCheck,
  ): Promise<boolean> {
    let changed = false;
    const touched = new Set<ProjectIndex>();
    for (let i = 0; i < paths.length; i++) {
      if (isCancelled?.()) return changed;
      const filePath = paths[i]!;
      const project =
        this.findProjectForPath(filePath) ??
        this.projects.find((candidate) => candidate.getFile(filePath));
      if (!project) continue;
      if (project.syncFileFromDisk(filePath)) {
        changed = true;
        touched.add(project);
      }
      if (i > 0 && i % INDEX_YIELD_EVERY === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    for (const project of touched) {
      await project.resolveAllLinksAsync(isCancelled);
    }
    if (changed) this.refreshAllFiles();
    return changed;
  }

  async closeDocumentAsync(uri: string, isCancelled?: CancellationCheck): Promise<void> {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return;
    const containsDocument = (candidate: ProjectIndex): boolean =>
      candidate.getFile(filePath) !== undefined || candidate.hasOpenDocumentOverride(uri);
    const primary = this.findProjectForPath(filePath) ?? this.projects.find(containsDocument);
    if (!primary) return;
    const targets = this.projects.filter(
      (candidate) => candidate === primary || containsDocument(candidate),
    );
    for (const target of targets) {
      await target.removeOpenDocumentOverrideAsync(uri, isCancelled);
    }
    this.refreshAllFiles();
  }

  getFileForUri(uri: string): IndexedFile | undefined {
    return this.findFileByUri(uri);
  }

  /** Разрешить file URI в его текст и проект. */
  locate(uri: string): { file?: IndexedFile; project?: ProjectIndex | undefined } {
    const file = this.findFileByUri(uri);
    if (!file) {
      const canonical = canonicalUriPath(uri);
      const project = canonical ? this.findProjectForPath(canonical) : undefined;
      return project ? { project } : {};
    }
    const project = this.findProjectForFile(file);
    return { file, project };
  }

  getSnapshot(): NormalizedSnapshot {
    return this.snapshot;
  }
}


