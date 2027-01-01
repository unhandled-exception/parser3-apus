import {
  CLASS_OPTIONS,
  CallParameter,
  CallSite,
  ClassDeclaration,
  MethodDeclaration,
  ParseResult,
  Range,
  VariableOccurrence,
  offsetToPosition,
} from '@parser3-apus/parser';
import {
  Diagnostic,
  DiagnosticSeverity,
} from 'vscode-languageserver/node';
import { findMethod as findCatalogMethod } from '@parser3-apus/catalog';
import {
  ForeachScope,
  collectForeachScopes,
  parameterVariableBinding,
} from './foreach';
import {
  IndexedFile,
  OrmFieldDeclaration,
  ProjectIndex,
  StaticValue,
} from './project';
import { callParameterRanges } from './call-parameters';
import { DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES } from './class-prefixes';
import { isMethodDocMarkerStrictClass, methodDocMarkerLines } from './doc-comments';
import { analyzeNolint } from './nolint';
import { isNolintDirectiveLine } from './nolint-line';
import { methodDocArgsDiagnostics } from './method-doc-args';
import { commentedCodeDiagnostics } from './commented-code';
import { unreachableCodeDiagnostics, unusedLocalDiagnostics } from './dead-code';
import {
  isHashOperation,
  isRenderHashArgument,
  literalHashOptionKeys,
  localHashStateOffset,
  OPTION_KEY_CHAR_SOURCE,
  OPTION_PARAM_START_SOURCE,
  parameterSimpleVariableName,
  parameterOptionEntries,
  simpleVariableNameInRange,
  COMMENTED_OPTION_HANDLER_REASON,
  resolveCallOptionModel,
  resolveLocalVariableHashKeys,
  resolveVariableHashKeys,
} from './options';
import type { OptionSet } from './options';
import { CancellationCheck } from './util';
import { suggestOptionKey } from './typo-suggest';
import { methodKey } from './variables';

export type DiagnosticRuleId =
  | 'undefined-local'
  | 'commented-assignment'
  | 'commented-code'
  | 'unreachable-code'
  | 'unused-local'
  | 'implicit-self-field'
  | 'missing-locals'
  | 'invalid-partial-option'
  | 'option-key'
  | 'untainted-html'
  | 'call-vs-construct'
  | 'method-doc-marker'
  | 'method-doc-args'
  | 'nolint-directive';

export type DiagnosticRuleLevel = 'off' | 'warning' | 'information';

export type DiagnosticRuleSettings = Record<DiagnosticRuleId, DiagnosticRuleLevel>;

export const DIAGNOSTIC_RULE_IDS: DiagnosticRuleId[] = [
  'undefined-local',
  'commented-assignment',
  'commented-code',
  'unreachable-code',
  'unused-local',
  'implicit-self-field',
  'missing-locals',
  'invalid-partial-option',
  'option-key',
  'untainted-html',
  'call-vs-construct',
  'method-doc-marker',
  'method-doc-args',
  'nolint-directive',
];

export const DEFAULT_DIAGNOSTIC_RULES: DiagnosticRuleSettings = {
  'undefined-local': 'warning',
  'commented-assignment': 'warning',
  'commented-code': 'information',
  'unreachable-code': 'warning',
  'unused-local': 'information',
  'implicit-self-field': 'warning',
  'missing-locals': 'warning',
  'invalid-partial-option': 'warning',
  'option-key': 'warning',
  'untainted-html': 'warning',
  'call-vs-construct': 'warning',
  'method-doc-marker': 'warning',
  'method-doc-args': 'warning',
  'nolint-directive': 'warning',
};

export const LOCAL_DIAGNOSTIC_RULE_IDS: ReadonlySet<DiagnosticRuleId> = new Set([
  'missing-locals',
  'commented-code',
  'unreachable-code',
  'unused-local',
  'invalid-partial-option',
  'option-key',
  'untainted-html',
  'method-doc-marker',
  'method-doc-args',
  'nolint-directive',
]);

export function diagnosticRuleSettingsFor(
  allowed: ReadonlySet<DiagnosticRuleId>,
  rules: DiagnosticRuleSettings,
): DiagnosticRuleSettings {
  const selected = { ...rules };
  for (const rule of DIAGNOSTIC_RULE_IDS) {
    if (!allowed.has(rule)) selected[rule] = 'off';
  }
  return selected;
}

export function localDiagnosticRuleSettings(
  rules: DiagnosticRuleSettings,
): DiagnosticRuleSettings {
  return diagnosticRuleSettingsFor(LOCAL_DIAGNOSTIC_RULE_IDS, rules);
}

export const SUPPRESSIBLE_RULES: ReadonlySet<DiagnosticRuleId> = new Set(
  DIAGNOSTIC_RULE_IDS.filter((rule) => rule !== 'nolint-directive'),
);

export function normalizeMethodDocMarkerClassPrefixes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const prefixes: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const prefix = item.trim();
    if (prefix && !prefixes.includes(prefix)) prefixes.push(prefix);
  }
  return prefixes;
}

export function parseMethodDocMarkerClassPrefixes(
  raw: unknown,
  base: readonly string[] = DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES,
): string[] {
  if (!raw || typeof raw !== 'object') return [...base];
  const object = raw as Record<string, unknown>;
  const source =
    object.diagnostics && typeof object.diagnostics === 'object'
      ? (object.diagnostics as Record<string, unknown>)
      : object;
  const value = source.methodDocMarkerClassPrefixes;
  if (!Array.isArray(value)) return [...base];
  return normalizeMethodDocMarkerClassPrefixes(value);
}

// Seed из «Короткой шпаргалки встроенных классов» skills/parser3-apus/SKILL.md
// плюс семейства проверок contains/is*/has*. При добавлении метода в шпаргалку
// обнови эту копию в сервере.
const CALL_VS_CONSTRUCT_METHOD_NAMES = new Set([
  // Строки
  'left',
  'right',
  'mid',
  'pos',
  'trim',
  'replace',
  'split',
  'match',
  'upper',
  'lower',
  'format',
  'save',
  'base64',
  'bool',
  'int',
  'double',
  // Массивы и хеши
  'append',
  'add',
  'join',
  'insert',
  'remove',
  'select',
  'sort',
  'foreach',
  'count',
  'contains',
  'sub',
  'union',
  'intersection',
  'delete',
  'array',
  // Таблицы
  'menu',
  'columns',
  // Дата
  'sql-string',
  'iso-string',
  'unix-timestamp',
  'roll',
  // Файлы
  'text',
  'size',
  'md5',
  // Регулярки и математика
  'abs',
  'round',
  'floor',
  'ceiling',
  'uuid',
  'uuid7',
  'uid64',
]);

const CALL_VS_CONSTRUCT_PATTERN = /^(?:is[A-Z]|has[A-Z])/;

const CALL_NAME_LIST =
  /^\s*(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*)?\s*(?:;\s*(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*)?\s*)?$/;
export const BUILTIN_NAMES = new Set([
  'result',
  'self',
  'this',
  'aThis',
  'caller',
  'match',
  'exception',
  'void',
  'CLASS_NAME',
  'CLASS_PATH',
  'request',
  'env',
  'response',
  'MAIN',
  'GLOBALS',
  'core',
  'CSQL',
]);

const CONTROL_FLOW_CALLS = new Set([
  'if',
  'ifdef',
  'ifndef',
  'foreach',
  'for',
  'while',
  'switch',
  'case',
  'try',
]);

const SWITCH_CASE_CALLS = new Set(['switch', 'case']);

function untaintedHtmlMessage(callHead: string): string {
  return `Результат ${callHead} попадает в HTML без экранирования; оберните его в ^taint[…] или ^taint[html][…], если в данных может быть разметка`;
}

export interface DiagnosticsContext {
  file: IndexedFile;
  project?: ProjectIndex | undefined;
  rules: DiagnosticRuleSettings;
  methodDocMarkerClassPrefixes?: readonly string[];
  isCancelled?: CancellationCheck;
}

type RuleItem = { range: Range; message: string; data?: unknown };

function toLspDiagnostic(
  file: IndexedFile,
  range: Range,
  rule: DiagnosticRuleId,
  message: string,
  level: DiagnosticRuleLevel,
  data?: unknown,
): Diagnostic | undefined {
  if (level === 'off') return undefined;
  return {
    range: {
      start: offsetToPosition(file.text, range.start),
      end: offsetToPosition(file.text, range.end),
    },
    severity:
      level === 'information' ? DiagnosticSeverity.Information : DiagnosticSeverity.Warning,
    code: rule,
    source: 'parser3-apus',
    message,
    ...(data !== undefined ? { data } : {}),
  };
}

function ruleDiagnostics(
  file: IndexedFile,
  rule: DiagnosticRuleId,
  level: DiagnosticRuleLevel,
  items: RuleItem[],
): Diagnostic[] {
  if (level === 'off') return [];
  const out: Diagnostic[] = [];
  for (const item of items) {
    const diagnostic = toLspDiagnostic(
      file,
      item.range,
      rule,
      item.message,
      level,
      item.data,
    );
    if (diagnostic) out.push(diagnostic);
  }
  return out;
}



function typeHasKnownMethod(
  project: ProjectIndex,
  type: StaticValue,
  methodName: string,
): boolean {
  const snapshot = project.getSnapshot();
  if (type.kind === 'class') {
    if (project.findMethodDeclarations(type.className, methodName).length > 0) return true;
    return !!findCatalogMethod(snapshot, type.className, methodName);
  }
  const className = type.kind === 'hash' ? 'hash' : type.name;
  return !!findCatalogMethod(snapshot, className, methodName);
}

function receiverMethodSupport(
  file: IndexedFile,
  project: ProjectIndex | undefined,
  occurrence: VariableOccurrence,
  methodIndex: number,
  methodName: string,
): 'known' | 'absent' | 'unknown' {
  if (!project) return 'unknown';
  const method = file.parse.enclosingMethod(occurrence.range.start);
  const className = method?.className;
  if (
    className &&
    methodIndex === 0 &&
    ['self', 'this', 'aThis'].includes(occurrence.rawName) &&
    typeHasKnownMethod(project, { kind: 'class', className }, methodName)
  ) {
    return 'known';
  }
  const types =
    methodIndex > 0
      ? project.resolveVariablePropertySegment(file, occurrence, methodIndex - 1).types
      : project.getOccurrenceStaticTypes(file, {
          rawName: occurrence.rawName,
          name: occurrence.name,
          range: occurrence.range,
        });
  if (types.length === 0) return 'unknown';
  for (const type of types) {
    if (typeHasKnownMethod(project, type, methodName)) return 'known';
  }
  return 'absent';
}

function variableHeadSlice(occurrence: VariableOccurrence, text: string): string {
  let headEnd = occurrence.range.end;
  if (occurrence.node.detail?.isPut) {
    const constructs = occurrence.node.children
      .map((child) => child.node)
      .filter((node): node is NonNullable<typeof node> => !!node && /Constructor$/.test(node.type));
    const lastConstruct = constructs[constructs.length - 1];
    if (lastConstruct) headEnd = lastConstruct.start;
  }
  return text.slice(occurrence.range.start, headEnd);
}

function isDynamicBaseSlice(
  occurrence: VariableOccurrence,
  text: string,
  slice: string,
): boolean {
  if (slice.startsWith('$$')) return true;
  return occurrence.range.start > 0 && text[occurrence.range.start - 1] === '$';
}

function isDynamicPathSlice(slice: string): boolean {
  return /\.\s*[(\[$:]/.test(slice);
}

function isDynamicBaseOccurrence(occurrence: VariableOccurrence, text: string): boolean {
  return isDynamicBaseSlice(occurrence, text, variableHeadSlice(occurrence, text));
}

function isDynamicPathOccurrence(occurrence: VariableOccurrence, text: string): boolean {
  return isDynamicPathSlice(variableHeadSlice(occurrence, text));
}

function isDynamicOccurrence(occurrence: VariableOccurrence, text: string): boolean {
  const slice = variableHeadSlice(occurrence, text);
  return isDynamicBaseSlice(occurrence, text, slice) || isDynamicPathSlice(slice);
}

const DYNAMIC_INDEX_PREFIX = /[.:]\s*(?:[\[(]|\$?$)/;

function isInsideDynamicRange(
  occurrences: VariableOccurrence[],
  text: string,
  range: Range,
): boolean {
  for (const outer of occurrences) {
    if (outer.range.start >= range.start) continue;
    if (outer.range.end < range.end) continue;
    const prefix = text.slice(outer.range.start, range.start);
    if (DYNAMIC_INDEX_PREFIX.test(prefix)) return true;
  }
  return false;
}

function isInsideDynamicIndex(
  occurrence: VariableOccurrence,
  occurrences: VariableOccurrence[],
  text: string,
): boolean {
  return isInsideDynamicRange(occurrences, text, occurrence.range);
}

const SCRIPT_STYLE_TAG_RE = /<\s*(\/?)\s*(script|style)(?=[\s/>])[^>]*>/gi;
const DYNAMIC_NAME_MARKER_RE = /[.:]\s*[\[($]/g;

function mergeRanges(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  return merged;
}

function rangeContainsOffset(ranges: Range[], offset: number): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle]!;
    if (offset < range.start) high = middle - 1;
    else if (offset >= range.end) low = middle + 1;
    else return true;
  }
  return false;
}

function rangesContainRange(ranges: Range[], target: Range): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle]!;
    if (target.start < range.start) high = middle - 1;
    else if (target.start >= range.end) low = middle + 1;
    else return range.start <= target.start && range.end >= target.end;
  }
  return false;
}

function collectScriptStyleRanges(text: string): Range[] {
  const ranges: Range[] = [];
  SCRIPT_STYLE_TAG_RE.lastIndex = 0;
  let open: { tag: string; start: number } | undefined;
  let match: RegExpExecArray | null;
  while ((match = SCRIPT_STYLE_TAG_RE.exec(text))) {
    const tag = match[2]!.toLowerCase();
    if (match[1] === '/') {
      if (open?.tag === tag) {
        ranges.push({ start: open.start, end: match.index });
        open = undefined;
      }
    } else {
      open = { tag, start: SCRIPT_STYLE_TAG_RE.lastIndex };
    }
  }
  if (open) ranges.push({ start: open.start, end: text.length });
  return mergeRanges(ranges);
}

function collectDynamicNameRanges(parsed: ParseResult, text: string): Range[] {
  const ranges: Range[] = [];
  for (const occurrence of parsed.symbols.variables) {
    const slice = text.slice(occurrence.range.start, occurrence.range.end);
    DYNAMIC_NAME_MARKER_RE.lastIndex = 0;
    const match = DYNAMIC_NAME_MARKER_RE.exec(slice);
    if (match) {
      ranges.push({
        start: occurrence.range.start + match.index,
        end: occurrence.range.end,
      });
    }
  }
  return mergeRanges(ranges);
}

interface HtmlOutputContext {
  scriptStyleRanges: Range[];
  dynamicNameRanges: Range[];
}

function isDynamicAt(parsed: ParseResult, project: ProjectIndex | undefined, file: IndexedFile, offset: number): boolean {
  if (project?.isDynamicOffset(file, offset)) return true;
  for (const call of parsed.symbols.calls) {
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

function isDollarDotOccurrence(occurrence: VariableOccurrence, text: string): boolean {
  return (
    occurrence.rawName === 'self' &&
    text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.'
  );
}

function shouldSkipBaseOccurrence(
  parsed: ParseResult,
  project: ProjectIndex | undefined,
  file: IndexedFile,
  occurrence: VariableOccurrence,
  text: string,
): boolean {
  return (
    isDynamicBaseOccurrence(occurrence, text) ||
    isInsideDynamicIndex(occurrence, parsed.symbols.variables, text) ||
    isDynamicAt(parsed, project, file, occurrence.range.start)
  );
}

function shouldSkipOccurrence(
  parsed: ParseResult,
  project: ProjectIndex | undefined,
  file: IndexedFile,
  occurrence: VariableOccurrence,
  text: string,
): boolean {
  return (
    shouldSkipBaseOccurrence(parsed, project, file, occurrence, text) ||
    isDynamicPathOccurrence(occurrence, text)
  );
}

interface MethodLocalInfo {
  method: MethodDeclaration;
  localNames: Set<string>;
  declaredNames: Set<string>;
  writeRanges: Map<string, Range[]>;
}

function collectSelectBindings(parsed: ParseResult, text: string): ForeachScope[] {
  const scopes: ForeachScope[] = [];
  for (const call of parsed.symbols.calls) {
    if (call.methodName !== 'select' || call.callSyntax !== 'method') continue;
    if (!call.receiverSegments || call.receiverSegments.length === 0) continue;
    const body = call.parameters.find((parameter) => parameter.syntax === 'round');
    if (!body) continue;
    const names = call.parameters
      .filter(
        (parameter) => parameter.syntax === 'square' && parameter.index < body.index,
      )
      .slice(0, 2);
    if (names.length === 0) continue;
    const key = names[0] ? parameterVariableBinding(text, names[0], 'key') : undefined;
    const value = names[1]
      ? parameterVariableBinding(text, names[1], 'value')
      : undefined;
    if (!key && !value) continue;
    scopes.push({
      call,
      bodyRange: body.contentRange,
      ...(key ? { key } : {}),
      ...(value ? { value } : {}),
    });
  }
  return scopes;
}

function collectMethodLocalInfos(
  parsed: ParseResult,
  text: string,
  foreachScopes: ForeachScope[],
): Map<string, MethodLocalInfo> {
  const infos = new Map<string, MethodLocalInfo>();
  for (const method of parsed.symbols.methods) {
    const localNames = new Set<string>(['result']);
    const declaredNames = new Set<string>(['result']);
    const writeRanges = new Map<string, Range[]>();
    for (const parameter of method.parameters) {
      localNames.add(parameter.name);
      declaredNames.add(parameter.name);
    }
    for (const local of method.locals) {
      localNames.add(local.name);
      declaredNames.add(local.name);
    }
    for (const occurrence of parsed.symbols.variables) {
      if (
        occurrence.range.start < method.range.start ||
        occurrence.range.end > method.range.end
      ) {
        continue;
      }
      if (occurrence.kind !== 'write' || occurrence.propertyChain.length !== 0) continue;
      if (occurrence.rawName === 'self' || isDynamicOccurrence(occurrence, text)) continue;
      if (occurrence.rawName) {
        const list = writeRanges.get(occurrence.rawName) ?? [];
        list.push(occurrence.range);
        writeRanges.set(occurrence.rawName, list);
        if (method.allVarsLocal) localNames.add(occurrence.rawName);
      }
    }
    for (const call of parsed.symbols.calls) {
      if (
        call.range.start < method.range.start ||
        call.range.end > method.range.end
      ) {
        continue;
      }
      if (
        (call.receiverKind === 'main' && call.methodName === 'for') ||
        (call.callSyntax === 'method' && call.methodName === 'for')
      ) {
        const parameter = call.parameters[0];
        if (parameter && parameter.syntax === 'square') {
          const name = text.slice(parameter.range.start, parameter.range.end).trim();
          if (name && /^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*$/.test(name)) {
            localNames.add(name);
            if (!writeRanges.has(name)) writeRanges.set(name, []);
          }
        }
      }
      if (
        !CONTROL_FLOW_CALLS.has(call.methodName) &&
        !['ifdef', 'ifndef', 'process', 'eval', 'unsafe'].includes(call.methodName)
      ) {
        // Список имён перед code-блоком — ключ и значение, как в foreach;
        // прежний CALL_NAME_LIST принимал не более двух имён. Предел общий
        // для `[a;b]` и `[a][b]`, длинный список аргументов имён не задаёт.
        const names: string[] = [];
        let squareRun = 0;
        for (const parameter of call.parameters) {
          if (parameter.syntax === 'square') {
            const name = text.slice(parameter.range.start, parameter.range.end).trim();
            if (CALL_NAME_LIST.test(name)) {
              squareRun++;
              if (name) names.push(name);
            } else {
              names.length = 0;
              squareRun = 0;
            }
            continue;
          }
          if (parameter.syntax === 'curly' && squareRun > 0 && squareRun <= 2) {
            for (const name of names) {
              localNames.add(name);
              if (!writeRanges.has(name)) writeRanges.set(name, []);
            }
          }
          names.length = 0;
          squareRun = 0;
        }
      }
    }
    infos.set(methodKey(method), {
      method,
      localNames,
      declaredNames,
      writeRanges,
    });
  }
  for (const scope of foreachScopes) {
    const method = parsed.enclosingMethod(scope.call.range.start);
    if (!method) continue;
    const info = infos.get(methodKey(method));
    if (!info) continue;
    for (const binding of [scope.key, scope.value]) {
      if (!binding) continue;
      info.localNames.add(binding.name);
      if (!info.writeRanges.has(binding.name)) info.writeRanges.set(binding.name, []);
    }
  }
  return infos;
}

function localAt(info: MethodLocalInfo | undefined, name: string, offset: number): boolean {
  if (!info || !info.localNames.has(name)) return false;
  if (info.declaredNames.has(name)) return true;
  // В locals-режиме локальное имя существует с момента первого присваивания;
  // переменные циклов считаются существующими во всём методе.
  const writes = info.writeRanges.get(name);
  return !writes || writes.length === 0 || writes.some((range) => range.start < offset);
}

function hasDynamicPropertiesInFile(parsed: ParseResult, className: string): boolean {
  for (const call of parsed.symbols.calls) {
    if (
      call.enclosingMethod?.className !== className ||
      !['defProperty', 'defReadProperty', 'defReadWriteProperty'].includes(call.methodName)
    ) {
      continue;
    }
    const receiver = call.receiverSegments?.[0] ?? '';
    const normalized = receiver.startsWith('$') ? receiver.slice(1) : receiver;
    if (
      ['self', 'this', 'aThis'].includes(normalized) &&
      ['defProperty', 'defReadProperty', 'defReadWriteProperty'].includes(
        call.enclosingMethod.name,
      )
    ) {
      continue;
    }
    const parameter = call.parameters[0];
    const literal = parameter?.literalText?.trim();
    if (
      !parameter ||
      (parameter.syntax !== 'square' && parameter.syntax !== 'curly') ||
      !literal ||
      !/^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*$/.test(literal)
    ) {
      return true;
    }
  }
  return false;
}

interface CallerVariableBinding {
  params: Set<string>;
  literals: Set<string>;
}

interface CallerScope {
  range: Range;
  name: string;
}

function callerVariableBindingForMethod(
  declaration: { file: IndexedFile; method: MethodDeclaration },
): CallerVariableBinding {
  const params = new Set<string>();
  const literals = new Set<string>();
  const paramNames = new Set(declaration.method.parameters.map((parameter) => parameter.name));
  const allOccurrences = declaration.file.parse.symbols.variables;
  for (const occurrence of allOccurrences) {
    if (occurrence.rawName !== 'caller') continue;
    if (occurrence.range.start < declaration.method.range.start) continue;
    if (occurrence.range.end > declaration.method.range.end) continue;
    const text = declaration.file.text;
    const nestedWrite =
      occurrence.kind === 'read' &&
      allOccurrences.some(
        (inner) =>
          inner !== occurrence &&
          inner.kind === 'write' &&
          inner.range.start > occurrence.range.start &&
          inner.range.end <= occurrence.range.end &&
          /^\$caller\s*\.\s*$/.test(
            text.slice(occurrence.range.start, inner.range.start),
          ),
      );
    if (occurrence.kind !== 'write' && !nestedWrite) continue;
    const slice = text.slice(occurrence.range.start, occurrence.range.end);
    const dynamic =
      /^\$caller\s*(?:\.\s*\[\s*\$([A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*)\s*\]|\.\s*\$([A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*))/.exec(
        slice,
      );
    if (dynamic) {
      const name = dynamic[1] ?? dynamic[2];
      if (name && paramNames.has(name)) params.add(name);
      continue;
    }
    const literal =
      /^\$caller\s*\.\s*\[\s*([A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*)\s*\]/.exec(
        slice,
      );
    if (literal?.[1]) literals.add(literal[1]);
  }
  return { params, literals };
}

interface FlattenedCallArgument {
  index: number;
  text: string;
  syntax: 'round' | 'square' | 'curly';
  range: Range;
}

function flattenCallArguments(file: IndexedFile, call: CallSite): FlattenedCallArgument[] {
  return call.parameters.map((parameter) => ({
    index: parameter.index,
    text: file.text.slice(parameter.range.start, parameter.range.end),
    syntax: parameter.syntax,
    range: parameter.range,
  }));
}

function callerScopesForFile(
  file: IndexedFile,
  project: ProjectIndex | undefined,
  parsed: ParseResult,
): CallerScope[] {
  if (!project) return [];
  const scopes: CallerScope[] = [];
  const bindings = new Map<string, CallerVariableBinding>();
  const identifier = /^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*$/;
  for (const call of parsed.symbols.calls) {
    const curlyArgs = call.arguments.filter((argument) => argument.syntax === 'curly');
    if (curlyArgs.length === 0) continue;
    const resolution = project.resolveCall(file, call);
    if (resolution.projectDeclarations.length === 0) continue;
    const args = flattenCallArguments(file, call);
    const names = new Set<string>();
    for (const declaration of resolution.projectDeclarations) {
      const key = `${declaration.file.path}|${declaration.method.range.start}|${declaration.method.range.end}`;
      let binding = bindings.get(key);
      if (!binding) {
        binding = callerVariableBindingForMethod(declaration);
        bindings.set(key, binding);
      }
      for (const literal of binding.literals) names.add(literal);
      declaration.method.parameters.forEach((parameter, index) => {
        if (!binding?.params.has(parameter.name)) return;
        const argument = args[index];
        if (!argument || argument.syntax === 'curly') return;
        if (identifier.test(argument.text)) names.add(argument.text);
      });
    }
    if (names.size === 0) continue;
    for (const argument of curlyArgs) {
      for (const name of names) {
        scopes.push({ range: argument.contentRange, name });
      }
    }
  }
  return scopes;
}

function undefinedLocalDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
  infos: Map<string, MethodLocalInfo>,
  callerScopesProvider?: () => CallerScope[],
): RuleItem[] {
  if (file.parse.isTemplate) return [];
  const items: RuleItem[] = [];
  const parsed = file.parse;
  const text = file.text;
  const callerScopes = callerScopesProvider
    ? callerScopesProvider()
    : callerScopesForFile(file, project, parsed);
  const knownMembers = new Map<string, Set<string>>();
  const membersFor = (className: string): Set<string> => {
    if (!project) return new Set();
    let set = knownMembers.get(className);
    if (!set) {
      set = project.getKnownMemberNames(className);
      knownMembers.set(className, set);
    }
    return set;
  };
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.kind !== 'read') continue;
    if (occurrence.rawName === 'self' || !occurrence.rawName) continue;
    if (shouldSkipBaseOccurrence(parsed, project, file, occurrence, text)) continue;
    const method = parsed.enclosingMethod(occurrence.range.start);
    if (!method || method.implicitMain) continue;
    if (
      method.parameters.length === 0 &&
      method.locals.length === 0 &&
      !method.allVarsLocal
    ) {
      continue;
    }
    if (
      project
        ? project.hasDynamicProperties(method.className)
        : hasDynamicPropertiesInFile(parsed, method.className)
    ) {
      continue;
    }
    const info = infos.get(methodKey(method));
    const name = occurrence.rawName;
    if (BUILTIN_NAMES.has(name)) continue;
    if (occurrence.rawName === 'CLASS' && occurrence.propertyChain.length > 0) continue;
    if (occurrence.nameRange.end < text.length && text[occurrence.nameRange.end] === ':') {
      continue;
    }
    if (info && (info.localNames.has(name) || info.declaredNames.has(name))) continue;
    if (
      callerScopes.some(
        (scope) =>
          scope.name === name &&
          occurrence.range.start >= scope.range.start &&
          occurrence.range.end <= scope.range.end,
      )
    ) {
      continue;
    }
    if (membersFor(method.className).has(name)) continue;
    if (project?.isKnownGlobalField(name)) continue;
    items.push({
      range: occurrence.nameRange,
      message: `В\u00a0методе @${method.name} нет локальной переменной «$${name}»; Parser3 молча подставит void, поле или junction`,
    });
  }
  return items;
}

function isVariableNameStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code >= 0x80
  );
}

function isVariableNameChar(code: number): boolean {
  return (
    isVariableNameStart(code) ||
    (code >= 48 && code <= 57) ||
    code === 45
  );
}

function commentedAssignmentsForMethod(
  file: IndexedFile,
  method: MethodDeclaration,
): Map<string, number> {
  const assignments = new Map<string, number>();
  const tokens = file.parse.tokens;
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (tokens[middle]!.start < method.range.start) low = middle + 1;
    else high = middle;
  }
  for (let index = low; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.start > method.range.end) break;
    if (token.kind !== 'comment') continue;
    if (token.role !== 'line' && token.role !== 'expression') continue;
    if (token.end > method.range.end) continue;
    const content = token.text.replace(/[\r\n]+$/, '');
    if (content.startsWith('##')) continue;
    if (isNolintDirectiveLine(content)) continue;
    for (let i = 0; i < content.length; i++) {
      const ch = content[i];
      if (ch === '"' || ch === "'") {
        const isLetter = (code: number): boolean =>
          (code >= 65 && code <= 90) ||
          (code >= 97 && code <= 122) ||
          code >= 0x80;
        const previous = i > 0 ? content.charCodeAt(i - 1) : undefined;
        const next = i + 1 < content.length ? content.charCodeAt(i + 1) : undefined;
        if (
          previous !== undefined &&
          next !== undefined &&
          isLetter(previous) &&
          isLetter(next)
        ) {
          continue;
        }
        let close = -1;
        for (let j = i + 1; j < content.length; j++) {
          if (content[j] === '^' || content[j] === '\\') {
            j++;
            continue;
          }
          if (content[j] === ch) {
            close = j;
            break;
          }
        }
        if (close >= 0) {
          i = close;
          continue;
        }
      }
      if (ch !== '$') continue;
      if (i > 0 && content[i - 1] === '$') continue;
      let name = '';
      let after = i + 1;
      if (content[after] === '{') {
        const close = content.indexOf('}', after + 1);
        if (close < 0) continue;
        const inner = content.slice(after + 1, close);
        if (!inner || !isVariableNameStart(inner.charCodeAt(0))) continue;
        let valid = true;
        for (let j = 1; j < inner.length; j++) {
          if (!isVariableNameChar(inner.charCodeAt(j))) {
            valid = false;
            break;
          }
        }
        if (!valid) continue;
        name = inner;
        after = close + 1;
      } else if (after < content.length && isVariableNameStart(content.charCodeAt(after))) {
        let end = after + 1;
        while (end < content.length && isVariableNameChar(content.charCodeAt(end))) end++;
        name = content.slice(after, end);
        after = end;
      } else {
        continue;
      }
      if (content[after] !== '[' && content[after] !== '(') continue;
      if (!assignments.has(name)) {
        assignments.set(name, token.start + i);
      }
    }
  }
  return assignments;
}

function commentedAssignmentDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
  infos: Map<string, MethodLocalInfo>,
  callerScopesProvider?: () => CallerScope[],
): RuleItem[] {
  const items: RuleItem[] = [];
  const parsed = file.parse;
  const text = file.text;
  let callerScopes: CallerScope[] | undefined;
  const getCallerScopes = (): CallerScope[] =>
    (callerScopes ??=
      callerScopesProvider ? callerScopesProvider() : callerScopesForFile(file, project, parsed));
  let lineStarts: number[] | undefined;
  const lineNumberAt = (offset: number): number => {
    if (!lineStarts) {
      lineStarts = [0];
      for (let index = 0; index < text.length; index++) {
        if (text[index] === '\n') lineStarts.push(index + 1);
      }
    }
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lineStarts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
  const knownMembers = new Map<string, Set<string>>();
  const membersFor = (className: string): Set<string> => {
    if (!project) return new Set();
    let set = knownMembers.get(className);
    if (!set) {
      set = project.getKnownMemberNames(className);
      knownMembers.set(className, set);
    }
    return set;
  };
  const assignmentsByMethod = new Map<MethodDeclaration, Map<string, number>>();
  const assignmentsFor = (method: MethodDeclaration): Map<string, number> => {
    let assignments = assignmentsByMethod.get(method);
    if (!assignments) {
      assignments = commentedAssignmentsForMethod(file, method);
      assignmentsByMethod.set(method, assignments);
    }
    return assignments;
  };
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.kind !== 'read') continue;
    if (!occurrence.rawName || occurrence.rawName === 'self' || occurrence.rawName === 'this') {
      continue;
    }
    if (shouldSkipBaseOccurrence(parsed, project, file, occurrence, text)) continue;
    const method = parsed.enclosingMethod(occurrence.range.start);
    if (!method) continue;
    if (!method.allVarsLocal && method.locals.length === 0) continue;
    const name = occurrence.rawName;
    if (BUILTIN_NAMES.has(name)) continue;
    if (name === 'CLASS' && occurrence.propertyChain.length > 0) continue;
    if (occurrence.nameRange.end < text.length && text[occurrence.nameRange.end] === ':') {
      continue;
    }
    if (method.parameters.some((parameter) => parameter.name === name)) continue;
    const commentedOffset = assignmentsFor(method).get(name);
    if (commentedOffset === undefined) continue;
    if (
      getCallerScopes().some(
        (scope) =>
          scope.name === name &&
          occurrence.range.start >= scope.range.start &&
          occurrence.range.end <= scope.range.end,
      )
    ) {
      continue;
    }
    const commentedLine = lineNumberAt(commentedOffset);
    const info = infos.get(methodKey(method));
    if (info?.writeRanges.has(name)) continue;
    const declaredLocal = method.locals.some((local) => local.name === name);
    if (!declaredLocal && info?.localNames.has(name)) continue;
    if (!declaredLocal) {
      if (!method.implicitMain && membersFor(method.className).has(name)) continue;
      if (project?.isKnownGlobalField(name)) continue;
    }
    if (
      project
        ? project.hasDynamicProperties(method.className)
        : hasDynamicPropertiesInFile(parsed, method.className)
    ) {
      continue;
    }
    items.push({
      range: occurrence.nameRange,
      message: `Переменная «$${name}» присвоена только в\u00a0закомментированном коде (строка ${commentedLine}); Parser3 подставит void`,
    });
  }
  return items;
}

function implicitSelfDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
  infos: Map<string, MethodLocalInfo>,
): RuleItem[] {
  if (file.parse.isTemplate) return [];
  const items: RuleItem[] = [];
  const parsed = file.parse;
  const text = file.text;
  const membersCache = new Map<string, Set<string>>();
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.kind !== 'read') continue;
    if (occurrence.rawName === 'self' || !occurrence.rawName) continue;
    if (shouldSkipBaseOccurrence(parsed, project, file, occurrence, text)) continue;
    const method = parsed.enclosingMethod(occurrence.range.start);
    if (!method || method.implicitMain || !method.allVarsLocal) continue;
    const info = infos.get(methodKey(method));
    const name = occurrence.rawName;
    if (BUILTIN_NAMES.has(name)) continue;
    if (occurrence.rawName === 'CLASS' && occurrence.propertyChain.length > 0) continue;
    if (occurrence.nameRange.end < text.length && text[occurrence.nameRange.end] === ':') {
      continue;
    }
    if (info && localAt(info, name, occurrence.range.start)) continue;
    let members = membersCache.get(method.className);
    if (!members) {
      members = project ? project.getKnownStorageFieldNames(method.className) : new Set();
      membersCache.set(method.className, members);
    }
    if (!members.has(name)) continue;
    items.push({
      range: occurrence.nameRange,
      message: `Метод читает «$${name}» из $self: в\u00a0классе с\u00a0@OPTIONS locals нет локального присваивания; укажите «$self.${name}» явно`,
    });
  }
  return items;
}

function methodDocMarkerDiagnostics(
  file: IndexedFile,
  classPrefixes: readonly string[],
): RuleItem[] {
  const items: RuleItem[] = [];
  const strictByClass = new Map<string, boolean>();
  const isStrict = (method: MethodDeclaration): boolean => {
    let strict = strictByClass.get(method.className);
    if (strict === undefined) {
      strict = isMethodDocMarkerStrictClass(file, method, classPrefixes);
      strictByClass.set(method.className, strict);
    }
    return strict;
  };
  for (const method of file.parse.symbols.methods) {
    if (method.implicitMain) continue;
    for (const line of methodDocMarkerLines(file, method, isStrict(method))) {
      items.push({
        range: { start: line.start, end: line.start + 1 },
        message: `В\u00a0документации метода @${method.name} используйте «##» вместо одиночного «#»`,
      });
    }
  }
  return items;
}

const PARTIAL_AFTER_CLASS_MESSAGE =
  "'partial' option should be used straight after @CLASS";

type ExistingClassState = { exists: boolean; isPartial: boolean };

const NEW_CLASS_STATE: ExistingClassState = { exists: false, isPartial: false };

interface PartialHeaderScan {
  markedPartial: boolean;
  issue?: RuleItem;
}

function partialAfterClassIssue(range: Range): RuleItem {
  return { range, message: PARTIAL_AFTER_CLASS_MESSAGE };
}

function scanPartialHeader(
  decl: ClassDeclaration,
  existing: ExistingClassState,
): PartialHeaderScan {
  let classHeaderOpen = true;
  let optionBeforePartial = false;
  let markedPartial = false;
  for (const event of decl.events) {
    if (event.kind === 'barrier') {
      classHeaderOpen = false;
      continue;
    }
    if (!CLASS_OPTIONS.has(event.name)) break;
    if (event.name === 'partial') {
      if (!classHeaderOpen) {
        return { markedPartial, issue: partialAfterClassIssue(event.range) };
      }
      if (existing.exists) {
        if (optionBeforePartial) {
          return { markedPartial, issue: partialAfterClassIssue(event.range) };
        }
        if (!existing.isPartial) {
          return {
            markedPartial,
            issue: {
              range: event.range,
              message: `can't append methods to '${decl.name}' - the class wasn't marked as partial`,
            },
          };
        }
        classHeaderOpen = false;
        continue;
      }
      markedPartial = true;
      continue;
    }
    if (classHeaderOpen) optionBeforePartial = true;
  }
  return { markedPartial };
}

function existingClassBeforeDeclaration(
  file: IndexedFile,
  project: ProjectIndex | undefined,
  decl: ClassDeclaration,
): ExistingClassState {
  // Порядок файлов без графа @USE неоднозначен: используется детерминированный порядок путей.
  const declarations = new Map<string, { path: string; decl: ClassDeclaration }>();
  const addDeclaration = (candidatePath: string, candidate: ClassDeclaration): void => {
    if (candidate.name !== decl.name) return;
    declarations.set(`${candidatePath}:${candidate.range.start}`, {
      path: candidatePath,
      decl: candidate,
    });
  };
  for (const other of file.parse.symbols.classes) {
    addDeclaration(file.path, other);
  }
  if (project) {
    for (const entry of project.findClassDeclarations(decl.name)) {
      addDeclaration(entry.file.path, entry.decl);
    }
  }
  const previous = [...declarations.values()]
    .filter(
      (candidate) =>
        candidate.path < file.path ||
        (candidate.path === file.path &&
          candidate.decl.range.start < decl.range.start),
    )
    .sort((a, b) =>
      a.path === b.path
        ? a.decl.range.start - b.decl.range.start
        : a.path < b.path
          ? -1
          : 1,
    );
  if (previous.length === 0) return NEW_CLASS_STATE;
  return {
    exists: true,
    isPartial: scanPartialHeader(previous[0]!.decl, NEW_CLASS_STATE).markedPartial,
  };
}

function invalidPartialOptionDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
): RuleItem[] {
  const items: RuleItem[] = [];
  for (const decl of file.parse.symbols.classes) {
    if (!decl.options.includes('partial')) continue;
    const existing = existingClassBeforeDeclaration(file, project, decl);
    const { issue } = scanPartialHeader(decl, existing);
    if (issue) items.push(issue);
  }
  return items;
}

function missingLocalsDiagnostics(file: IndexedFile): RuleItem[] {
  if (file.parse.isTemplate) return [];
  const items: RuleItem[] = [];
  const parsed = file.parse;
  const text = file.text;
  for (const decl of parsed.symbols.classes) {
    if (decl.options.includes('locals') || decl.allVarsLocal) continue;
    if (decl.isPartial) continue;
    const methods = parsed.symbols.methods.filter(
      (method) => method.className === decl.name && !method.implicitMain,
    );
    let offendingMethod: MethodDeclaration | undefined;
    for (const method of methods) {
      if (method.allVarsLocal) continue;
      for (const call of parsed.symbols.calls) {
        if (
          call.range.start < method.range.start ||
          call.range.end > method.range.end
        ) {
          continue;
        }
        if (
          (call.receiverKind === 'main' || call.callSyntax === 'method') &&
          call.methodName === 'for'
        ) {
          offendingMethod = method;
          break;
        }
      }
      if (offendingMethod) break;
      for (const occurrence of parsed.symbols.variables) {
        if (
          occurrence.range.start < method.range.start ||
          occurrence.range.end > method.range.end
        ) {
          continue;
        }
        if (occurrence.kind !== 'write' || occurrence.propertyChain.length !== 0) {
          continue;
        }
        if (occurrence.rawName === 'self' || occurrence.rawName === 'this') continue;
        if (isDynamicOccurrence(occurrence, text)) continue;
        if (!/^l[A-Z0-9_]/.test(occurrence.rawName)) continue;
        offendingMethod = method;
        break;
      }
      if (offendingMethod) break;
    }
    if (!offendingMethod) continue;
    items.push({
      range: decl.nameRange,
      message: `Класс «${decl.name}» без @OPTIONS locals: присваивания «$l…» и переменные ^for в методах создают поля объекта; добавьте @OPTIONS locals`,
    });
  }
  return items;
}

export function damerauLevenshtein(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0));
  for (let i = 0; i < rows; i++) dp[i][0] = i;
  for (let j = 0; j < cols; j++) dp[0][j] = j;
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        value = Math.min(value, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = value;
    }
  }
  return dp[a.length][b.length];
}

const DOCUMENTED_OPTION_REFERENCE_RE = new RegExp(
  `##\\s*([${OPTION_PARAM_START_SOURCE}][${OPTION_KEY_CHAR_SOURCE}]*)\\.([${OPTION_KEY_CHAR_SOURCE}]+)`,
  'gu',
);

function documentedOptionsForMethod(parsed: ParseResult, text: string, method: MethodDeclaration): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  const headerEnd = text.indexOf('\n', method.range.start);
  const start = headerEnd >= 0 ? headerEnd + 1 : method.range.start;
  for (const token of parsed.tokens) {
    if (token.start < start || token.end > method.range.end) continue;
    if (token.kind === 'whitespace' || token.kind === 'newline') continue;
    if (token.kind !== 'comment') break;
    const textValue = token.text.trimStart();
    if (!textValue.startsWith('##')) continue;
    DOCUMENTED_OPTION_REFERENCE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = DOCUMENTED_OPTION_REFERENCE_RE.exec(token.text))) {
      const param = match[1];
      const key = match[2];
      if (!param || !key) continue;
      let keys = result.get(param);
      if (!keys) {
        keys = new Set();
        result.set(param, keys);
      }
      keys.add(key);
    }
  }
  return result;
}

function classHierarchyAndMixins(project: ProjectIndex, classes: Iterable<string>): Set<string> {
  const result = new Set<string>();
  const queue = [...classes].filter(Boolean);
  while (queue.length > 0) {
    const className = queue.shift()!;
    if (result.has(className)) continue;
    result.add(className);
    queue.push(
      ...project.getClassAncestors(className),
      ...project.getClassMixins(className),
      ...project.getAssignedModuleClasses(className),
    );
  }
  return result;
}

interface OptionKeyModelInfo {
  hasDefaultGetter: boolean;
  hierarchy: Set<string>;
  fields: Set<string>;
  fieldsLoaded: boolean;
}

interface OptionKeyModelCache {
  byClasses: Map<string, OptionKeyModelInfo>;
  ormDeclarations?: OrmFieldDeclaration[];
}

function optionKeyModelInfo(
  project: ProjectIndex,
  classes: Iterable<string>,
  cache: OptionKeyModelCache,
): OptionKeyModelInfo {
  const normalized = [...new Set(classes)].filter(Boolean).sort();
  const cacheKey = normalized.join('\0');
  const cached = cache.byClasses.get(cacheKey);
  if (cached) return cached;
  const hierarchy = classHierarchyAndMixins(project, normalized);
  let hasDefault = false;
  for (const className of hierarchy) {
    if (
      project.findMethodDeclarations(className, 'GET_DEFAULT').length > 0 ||
      project.getKnownMemberNames(className).has('GET_DEFAULT')
    ) {
      hasDefault = true;
      break;
    }
  }
  const info: OptionKeyModelInfo = {
    hasDefaultGetter: hasDefault,
    hierarchy,
    fields: new Set<string>(),
    fieldsLoaded: hasDefault,
  };
  cache.byClasses.set(cacheKey, info);
  return info;
}

type OptionKeyContext =
  | { kind: 'orm-field' }
  | { kind: 'key'; label: string };

function compareOptionKey(
  project: ProjectIndex,
  classes: Iterable<string>,
  key: string,
  range: Range,
  items: RuleItem[],
  context: OptionKeyContext,
  modelCache: OptionKeyModelCache,
): void {
  const model = optionKeyModelInfo(project, classes, modelCache);
  if (model.hasDefaultGetter) return;
  if (!model.fieldsLoaded) {
    const declarations =
      modelCache.ormDeclarations ??= project.getOrmFieldDeclarations();
    for (const declaration of declarations) {
      if (model.hierarchy.has(declaration.className)) model.fields.add(declaration.name);
    }
    model.fieldsLoaded = true;
  }
  const fields = model.fields;
  if (fields.size === 0 || fields.has(key)) return;
  const suggestion = suggestOptionKey(key, fields);
  if (!suggestion) return;
  const message =
    context.kind === 'orm-field'
      ? `Поле ORM «${key}» отсутствует в\u00a0модели; возможно, имелось в\u00a0виду «${suggestion}»`
      : `Ключ ${context.label} «${key}» отсутствует в\u00a0полях модели; возможно, имелось в\u00a0виду «${suggestion}»`;
  items.push({
    range,
    message,
    data: { suggestion },
  });
}

function hasDefaultGetterInFile(parsed: ParseResult, className: string): boolean {
  const localClasses = new Set(parsed.symbols.classes.map((decl) => decl.name));
  const queue = [className];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    if (
      parsed.symbols.methods.some(
        (method) => method.className === current && method.name === 'GET_DEFAULT',
      )
    ) {
      return true;
    }
    for (const decl of parsed.symbols.classes) {
      if (decl.name === current && decl.baseName) queue.push(decl.baseName);
    }
    for (const call of parsed.symbols.calls) {
      if (call.enclosingMethod?.className !== current) continue;
      if (
        call.callSyntax === 'static' &&
        ['pfChainMixin', 'pfModelChainMixin'].includes(call.className ?? '') &&
        call.methodName === 'mixin'
      ) {
        for (const mixin of ['pfChainMixin', 'pfModelChainMixin']) {
          if (localClasses.has(mixin)) queue.push(mixin);
        }
        continue;
      }
      if (call.methodName !== 'assignModule') continue;
      for (const parameter of call.parameters) {
        if (parameter.syntax !== 'square') continue;
        const content = parsed.text.slice(
          parameter.contentRange.start,
          parameter.contentRange.end,
        );
        const at = content.lastIndexOf('@');
        const moduleClass = (at >= 0 ? content.slice(at + 1) : content)
          .split('::')[0]!
          .trim();
        if (localClasses.has(moduleClass)) queue.push(moduleClass);
      }
    }
  }
  return false;
}

function optionKeyDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
): RuleItem[] {
  const items: RuleItem[] = [];
  const parsed = file.parse;
  const text = file.text;
  const modelCache: OptionKeyModelCache = { byClasses: new Map() };

  const documentedByMethod = new Map<string, Map<string, Set<string>>>();
  for (const method of parsed.symbols.methods) {
    const documented = documentedOptionsForMethod(parsed, text, method);
    if (documented.size > 0) documentedByMethod.set(methodKey(method), documented);
  }
  if (documentedByMethod.size > 0) {
    for (const occurrence of parsed.symbols.variables) {
      if (!occurrence.rawName || occurrence.propertyChain.length === 0) continue;
      const method = parsed.enclosingMethod(occurrence.range.start);
      if (!method) continue;
      const documented = documentedByMethod.get(methodKey(method));
      if (!documented) continue;
      if (
        project
          ? optionKeyModelInfo(project, [method.className], modelCache).hasDefaultGetter
          : hasDefaultGetterInFile(parsed, method.className)
      ) {
        continue;
      }
      const keys = documented.get(occurrence.rawName);
      if (!keys) continue;
      if (isDynamicOccurrence(occurrence, text)) continue;
      const key = occurrence.propertyChain[0];
      const range = occurrence.propertyNameRanges[0];
      if (!key || !range) continue;
      if (keys.has(key)) continue;
      const suggestion = suggestOptionKey(key, keys);
      if (!suggestion) continue;
      items.push({
        range,
        message: `Ключ «${occurrence.rawName}.${key}» не совпадает с документированной опцией «${occurrence.rawName}.${suggestion}»`,
        data: { suggestion },
      });
    }
  }

  if (!project) return items;

  const dataArgIndex: Record<string, number> = {
    new: 0,
    modify: 1,
    shift: 2,
    modifyAll: 1,
  };
  const receiverClassesFor = (call: CallSite): string[] => {
    if (call.receiverSegments && call.receiverSegments.length >= 2) {
      const resolution = project.resolveCallChainSegment(
        file,
        call,
        call.receiverSegments.length - 1,
      );
      const classes: string[] = [];
      for (const type of resolution.types) {
        if (type.kind === 'class') classes.push(type.className);
      }
      if (classes.length > 0) return classes;
    }
    return project.getCallReceiverClasses(file, call);
  };
  const parameterEntriesCache = new Map<CallParameter, ReturnType<typeof parameterOptionEntries>>();
  const optionEntriesFor = (parameter: CallParameter) => {
    let entries = parameterEntriesCache.get(parameter);
    if (!entries) {
      entries = parameterOptionEntries(file, parameter);
      parameterEntriesCache.set(parameter, entries);
    }
    return entries;
  };
  for (const call of parsed.symbols.calls) {
    if (call.callSyntax !== 'method' && call.callSyntax !== 'static') continue;
    const receiverClasses = receiverClassesFor(call);
    if (receiverClasses.length === 0) continue;
    const dataIndex = dataArgIndex[call.methodName];
    const isOrderCall = ['all', 'select', 'delete', 'shift', 'modifyAll', 'aggregate'].includes(
      call.methodName,
    );
    if (dataIndex === undefined && !isOrderCall) continue;
    for (const parameter of call.parameters) {
      for (const entry of optionEntriesFor(parameter)) {
        if (dataIndex !== undefined && parameter.index >= dataIndex) {
          compareOptionKey(
            project,
            receiverClasses,
            entry.key,
            entry.keyRange,
            items,
            { kind: 'orm-field' },
            modelCache,
          );
        }
        if (isOrderCall && (entry.key === 'orderBy' || entry.key === 'groupBy')) {
          for (const nested of entry.entries ?? []) {
            compareOptionKey(
              project,
              receiverClasses,
              nested.key,
              nested.keyRange,
              items,
              { kind: 'key', label: entry.key === 'orderBy' ? 'orderBy' : 'groupBy' },
              modelCache,
            );
          }
        }
      }
    }
  }

  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.rawName !== 'self' || occurrence.kind !== 'write') continue;
    if (occurrence.propertyChain.length !== 1) continue;
    const prop = occurrence.propertyChain[0];
    if (prop !== '_defaultOrderBy' && prop !== '_defaultGroupBy') continue;
    if (text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.') continue;
    const method = parsed.enclosingMethod(occurrence.range.start);
    if (!method || method.className === 'MAIN') continue;
    for (const inner of parsed.symbols.variables) {
      if (inner.rawName !== 'self' || inner.propertyChain.length === 0) continue;
      if (inner.range.start <= occurrence.range.start || inner.range.end > occurrence.range.end) {
        continue;
      }
      if (!isDollarDotOccurrence(inner, text)) continue;
      const key = inner.propertyChain[0];
      const range = inner.propertyNameRanges[0];
      if (!key || !range) continue;
      compareOptionKey(
        project,
        [method.className],
        key,
        range,
        items,
        {
          kind: 'key',
          label: prop === '_defaultOrderBy' ? '_defaultOrderBy' : '_defaultGroupBy',
        },
        modelCache,
      );
    }
  }

  const callKeyMessage = (
    key: string,
    methodName: string,
    optionPrefix: string,
    allowedText: string,
    suggestion?: string,
    commented = false,
  ): string =>
    `Метод @${methodName} не принимает опцию «${optionPrefix}${key}»; допустимые опции: ${allowedText}${
      commented ? COMMENTED_OPTION_HANDLER_REASON : ''
    }${
      suggestion ? `; возможно, имелось в\u00a0виду «${optionPrefix}${suggestion}»` : ''
    }`;
  const callModelCache = new Map<string, ReturnType<typeof resolveCallOptionModel>>();
  const callOptionModel = (call: CallSite, argIndex: number) => {
    const cacheKey = `${call.range.start}|${argIndex}`;
    let model = callModelCache.get(cacheKey);
    if (!model) {
      model = resolveCallOptionModel(project, file, call, argIndex);
      callModelCache.set(cacheKey, model);
    }
    return model;
  };
  const isOpenOptionModel = (model: ReturnType<typeof callOptionModel>): boolean =>
    !model.applicable || !model.explicitContract || model.options.open;
  // Кеши ниже живут один вызов optionKeyDiagnostics: при следующем пересчёте диагностик они создаются заново.
  const localKeysByMethod = new Map<
    MethodDeclaration,
    Map<number, Map<string, OptionSet>>
  >();
  const localKeysAt = (
    method: MethodDeclaration,
    offset: number,
  ): Map<string, OptionSet> => {
    let byOffset = localKeysByMethod.get(method);
    if (!byOffset) {
      byOffset = new Map();
      localKeysByMethod.set(method, byOffset);
    }
    const stateOffset = localHashStateOffset(file, method, offset);
    let keys = byOffset.get(stateOffset);
    if (!keys) {
      keys = resolveLocalVariableHashKeys(project, file, method, stateOffset);
      byOffset.set(stateOffset, keys);
    }
    return keys;
  };
  const parameterKeysCache = new Map<string, OptionSet | undefined>();
  let callsByMethod: Map<MethodDeclaration, CallSite[]> | undefined;
  const variableCallsCache = new Map<
    MethodDeclaration,
    Map<string, Array<{ call: CallSite; argIndex: number }>>
  >();
  const methodCalls = (method: MethodDeclaration): CallSite[] => {
    if (!callsByMethod) {
      callsByMethod = new Map();
      for (const call of parsed.symbols.calls) {
        if (!call.methodName) continue;
        const owner = parsed.enclosingMethod(call.range.start);
        if (!owner) continue;
        let entries = callsByMethod.get(owner);
        if (!entries) {
          entries = [];
          callsByMethod.set(owner, entries);
        }
        entries.push(call);
      }
    }
    return callsByMethod.get(method) ?? [];
  };
  const variableCallsFor = (
    method: MethodDeclaration,
  ): Map<string, Array<{ call: CallSite; argIndex: number }>> => {
    const cached = variableCallsCache.get(method);
    if (cached) return cached;
    const byVariable = new Map<string, Array<{ call: CallSite; argIndex: number }>>();
    for (const candidateCall of methodCalls(method)) {
      for (const parameter of candidateCall.parameters) {
        if (parameter.syntax === 'curly') continue;
        const argIndex = parameter.index;
        if (isRenderHashArgument(candidateCall, argIndex)) continue;
        if (isHashOperation(candidateCall, ['create', 'union', 'add'])) continue;
        const name = parameterSimpleVariableName(file, parameter);
        if (!name) continue;
        let entries = byVariable.get(name);
        if (!entries) {
          entries = [];
          byVariable.set(name, entries);
        }
        entries.push({ call: candidateCall, argIndex });
      }
    }
    variableCallsCache.set(method, byVariable);
    return byVariable;
  };
  const variableCallSummaryCache = new Map<
    MethodDeclaration,
    Map<string, { accepted: Set<string>; firstOpen: number }>
  >();
  const variableCallSummary = (
    method: MethodDeclaration,
    variableName: string,
  ): { accepted: Set<string>; firstOpen: number } => {
    let byVariable = variableCallSummaryCache.get(method);
    if (!byVariable) {
      byVariable = new Map();
      variableCallSummaryCache.set(method, byVariable);
    }
    const cached = byVariable.get(variableName);
    if (cached) return cached;
    const summary = { accepted: new Set<string>(), firstOpen: Number.POSITIVE_INFINITY };
    const variableCalls = variableCallsFor(method).get(variableName) ?? [];
    for (const { call: candidateCall, argIndex } of variableCalls) {
      const candidateModel = callOptionModel(candidateCall, argIndex);
      if (isOpenOptionModel(candidateModel)) {
        summary.firstOpen = Math.min(summary.firstOpen, candidateCall.range.start);
        continue;
      }
      for (const key of candidateModel.options.keys.keys()) summary.accepted.add(key);
    }
    byVariable.set(variableName, summary);
    return summary;
  };
  const acceptedVariableKeys = (
    method: MethodDeclaration,
    variableName: string,
  ): Set<string> => variableCallSummary(method, variableName).accepted;
  const hasPriorOpenRecipient = (
    method: MethodDeclaration,
    variableName: string,
    callStart: number,
  ): boolean => variableCallSummary(method, variableName).firstOpen < callStart;
  for (const call of parsed.symbols.calls) {
    if (!call.methodName) continue;
    const argumentRanges = callParameterRanges(call);
    for (let argIndex = 0; argIndex < argumentRanges.length; argIndex++) {
      if (isRenderHashArgument(call, argIndex)) continue;
      const range = argumentRanges[argIndex]!;
      const parameter = call.parameters[argIndex];
      const literalKeys = parameter
        ? optionEntriesFor(parameter).map((entry) => ({
            key: entry.key,
            range: entry.keyRange,
          }))
        : literalHashOptionKeys(file, range);
      let variableName: string | undefined;
      if (literalKeys.length === 0) {
        variableName = simpleVariableNameInRange(file, range);
        if (!variableName) continue;
      }
      const model = callOptionModel(call, argIndex);
      if (!model.applicable || model.options.open || !model.explicitContract) continue;
      const allowed = [...model.options.keys.keys()].sort();
      const allowedSet = new Set(allowed);
      const optionPrefix = model.optionPrefix;
      const allowedText =
        allowed.length > 0
          ? allowed.map((option) => `${optionPrefix}${option}`).join(', ')
          : '—';
      if (literalKeys.length > 0) {
        for (const entry of literalKeys) {
          if (allowedSet.has(entry.key)) continue;
          const suggestion = suggestOptionKey(entry.key, allowed);
          items.push({
            range: entry.range,
            message: callKeyMessage(
              entry.key,
              call.methodName,
              optionPrefix,
              allowedText,
              suggestion,
              model.options.commentedKeys.has(entry.key),
            ),
            ...(suggestion ? { data: { suggestion } } : {}),
          });
        }
        continue;
      }
      if (!variableName) continue;
      const method = parsed.enclosingMethod(range.start);
      if (!method) continue;
      const isParameter = method.parameters.some((parameter) => parameter.name === variableName);
      let source: OptionSet | undefined;
      if (isParameter) {
        const cacheKey = `${method.range.start}|${variableName}`;
        if (parameterKeysCache.has(cacheKey)) {
          source = parameterKeysCache.get(cacheKey);
        } else {
          source = resolveVariableHashKeys(project, file, range.start, variableName);
          parameterKeysCache.set(cacheKey, source);
        }
      } else {
        source = localKeysAt(method, call.range.start).get(variableName);
      }
      if (!source || source.open) continue;
      if (hasPriorOpenRecipient(method, variableName, call.range.start)) continue;
      const candidates = [...source.literalKeys]
        .filter((key) => !source.consumedKeys.has(key) && !allowedSet.has(key))
        .sort();
      if (candidates.length === 0) continue;
      const accepted = acceptedVariableKeys(method, variableName);
      for (const key of candidates) {
        if (accepted.has(key)) continue;
        const suggestion = suggestOptionKey(key, allowed);
        items.push({
          range,
          message: callKeyMessage(
            key,
            call.methodName,
            optionPrefix,
            allowedText,
            suggestion,
            model.options.commentedKeys.has(key),
          ),
        });
      }
    }
  }

  return items;
}

function isJsonStringCall(call: CallSite): boolean {
  return (
    call.callSyntax === 'static' &&
    call.className === 'json' &&
    call.methodName === 'string'
  );
}

function isRoundConditionArgument(call: CallSite, range: Range): boolean {
  return (
    CONTROL_FLOW_CALLS.has(call.methodName) &&
    isInsideCallArgument(call, range, 'round')
  );
}

function isSwitchCaseSquareArgument(call: CallSite, range: Range): boolean {
  return (
    call.receiverKind === 'main' &&
    call.callSyntax === 'main' &&
    SWITCH_CASE_CALLS.has(call.methodName) &&
    isInsideCallArgument(call, range, 'square')
  );
}

// Для round-условий сохраняется прежняя семантика ближайшего вызова,
// а square-условия main-вызовов switch/case ищутся на любой глубине.
function isInsideDirectConditionArgument(parsed: ParseResult, range: Range): boolean {
  let nearest: CallSite | undefined;
  for (const call of parsed.symbols.calls) {
    if (call.range.start > range.start || call.range.end < range.end) continue;
    if (call.range.start === range.start && call.range.end === range.end) continue;
    if (isSwitchCaseSquareArgument(call, range)) return true;
    if (!nearest || call.range.end - call.range.start < nearest.range.end - nearest.range.start) {
      nearest = call;
    }
  }
  return !!nearest && isRoundConditionArgument(nearest, range);
}

function isHtmlTaintCall(call: CallSite): boolean {
  if (
    call.receiverKind !== 'main' ||
    call.callSyntax !== 'main' ||
    call.methodName !== 'taint'
  ) {
    return false;
  }
  const parameters = call.parameters;
  if (parameters.length === 1) {
    return parameters[0]!.syntax === 'square';
  }
  if (parameters.length === 2) {
    const [language, value] = parameters;
    if (language!.syntax !== 'square' || value!.syntax !== 'square') return false;
    return language!.literalText?.trim() === 'html';
  }
  return false;
}

function isInsideCallArgument(
  call: CallSite,
  range: Range,
  syntax?: 'round' | 'square' | 'curly',
): boolean {
  return call.parameters.some(
    (parameter) =>
      (!syntax || parameter.syntax === syntax) &&
      parameter.contentRange.start <= range.start &&
      parameter.contentRange.end >= range.end,
  );
}

function containsHtmlLiteral(text: string, range: Range): boolean {
  const slice = text.slice(range.start, range.end);
  return /<[A-Za-z!\/][^>]*>/.test(slice);
}

function enclosingConstructHasHtml(
  parsed: ParseResult,
  text: string,
  range: Range,
): boolean {
  const candidates: Range[] = [];
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.range.start <= range.start && occurrence.range.end >= range.end) {
      if (occurrence.range.start === range.start && occurrence.range.end === range.end) continue;
      candidates.push(occurrence.range);
    }
  }
  for (const call of parsed.symbols.calls) {
    for (const argument of call.arguments) {
      if (argument.range.start <= range.start && argument.range.end >= range.end) {
        if (argument.range.start === range.start && argument.range.end === range.end) continue;
        candidates.push(argument.contentRange);
      }
    }
  }
  candidates.sort((a, b) => (a.end - a.start) - (b.end - b.start));
  for (const candidate of candidates) {
    if (containsHtmlLiteral(text, candidate)) return true;
  }
  return false;
}

function hasTaintAncestor(parsed: ParseResult, call: CallSite): boolean {
  for (const candidate of parsed.symbols.calls) {
    if (candidate === call) continue;
    if (candidate.range.start > call.range.start || candidate.range.end < call.range.end) continue;
    if (isHtmlTaintCall(candidate)) return true;
  }
  return false;
}

function enclosingWriteForCall(
  parsed: ParseResult,
  call: CallSite,
): VariableOccurrence | undefined {
  let best: VariableOccurrence | undefined;
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.kind !== 'write' || occurrence.propertyChain.length !== 0) continue;
    if (occurrence.rawName === 'self') continue;
    if (occurrence.range.start > call.range.start || occurrence.range.end < call.range.end) continue;
    if (!best || occurrence.range.end - occurrence.range.start < best.range.end - best.range.start) {
      best = occurrence;
    }
  }
  return best;
}

function readIsInsideSuppressingCall(
  parsed: ParseResult,
  occurrence: VariableOccurrence,
): boolean {
  for (const call of parsed.symbols.calls) {
    if (call.range.start > occurrence.range.start || call.range.end < occurrence.range.end) {
      continue;
    }
    if (isHtmlTaintCall(call) && isInsideCallArgument(call, occurrence.range)) {
      return true;
    }
    if (isRoundConditionArgument(call, occurrence.range)) return true;
    if (isSwitchCaseSquareArgument(call, occurrence.range)) return true;
  }
  return false;
}

function readIsOutputInTemplate(
  parsed: ParseResult,
  occurrence: VariableOccurrence,
): boolean {
  if (
    parsed.symbols.variables.some(
      (candidate) =>
        candidate !== occurrence &&
        candidate.kind === 'write' &&
        candidate.range.start <= occurrence.range.start &&
        candidate.range.end >= occurrence.range.end,
    )
  ) {
    return false;
  }
  return !readIsInsideSuppressingCall(parsed, occurrence);
}

function variableReadsInOutput(
  parsed: ParseResult,
  text: string,
  variableName: string,
  method: MethodDeclaration,
  assignmentStart: number,
  template: boolean,
  outputContext: HtmlOutputContext,
): boolean {
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.rawName !== variableName || occurrence.kind !== 'read') continue;
    if (occurrence.propertyChain.length !== 0) continue;
    if (occurrence.range.start <= assignmentStart) continue;
    if (occurrence.range.start < method.range.start || occurrence.range.end > method.range.end) {
      continue;
    }
    if (
      isDynamicOccurrence(occurrence, text) ||
      rangesContainRange(outputContext.dynamicNameRanges, occurrence.range) ||
      rangeContainsOffset(outputContext.scriptStyleRanges, occurrence.range.start)
    ) {
      continue;
    }
    if (template) {
      if (readIsOutputInTemplate(parsed, occurrence)) return true;
      continue;
    }
    if (readIsInsideSuppressingCall(parsed, occurrence)) continue;
    if (enclosingConstructHasHtml(parsed, text, occurrence.range)) return true;
  }
  return false;
}

function untaintedHtmlDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
): RuleItem[] {
  const items: RuleItem[] = [];
  const parsed = file.parse;
  const text = file.text;
  const template = parsed.isTemplate;
  const outputContext: HtmlOutputContext = {
    scriptStyleRanges: collectScriptStyleRanges(text),
    dynamicNameRanges: collectDynamicNameRanges(parsed, text),
  };
  for (const call of parsed.symbols.calls) {
    if (!isJsonStringCall(call)) continue;
    if (isDynamicAt(parsed, project, file, call.range.start)) continue;
    if (hasTaintAncestor(parsed, call)) continue;
    if (rangeContainsOffset(outputContext.scriptStyleRanges, call.range.start)) continue;
    if (rangesContainRange(outputContext.dynamicNameRanges, call.range)) continue;
    const callRange: Range = {
      start: call.range.start,
      end: call.methodRange.end,
    };
    const message = untaintedHtmlMessage(
      text.slice(callRange.start, callRange.end),
    );
    if (isInsideDirectConditionArgument(parsed, call.range)) continue;
    const write = enclosingWriteForCall(parsed, call);
    if (write) {
      const method = parsed.enclosingMethod(call.range.start);
      if (!method) continue;
      const html = enclosingConstructHasHtml(parsed, text, write.range);
      const output =
        html ||
        variableReadsInOutput(
          parsed,
          text,
          write.rawName,
          method,
          write.range.end,
          template,
          outputContext,
        );
      if (output) {
        items.push({ range: callRange, message });
      }
      continue;
    }
    if (template || enclosingConstructHasHtml(parsed, text, call.range)) {
      items.push({ range: callRange, message });
    }
  }
  return items;
}

function callVsConstructDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
): RuleItem[] {
  const items: RuleItem[] = [];
  const parsed = file.parse;
  const text = file.text;
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.kind !== 'write') continue;
    if (occurrence.propertyChain.length === 0) continue;
    if (text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.') continue;
    const lastIndex = occurrence.propertyChain.length - 1;
    const methodName = occurrence.propertyChain[lastIndex];
    const range = occurrence.propertyNameRanges[lastIndex];
    if (!methodName || !range) continue;
    if (
      !CALL_VS_CONSTRUCT_METHOD_NAMES.has(methodName) &&
      !CALL_VS_CONSTRUCT_PATTERN.test(methodName)
    ) {
      continue;
    }
    const support = receiverMethodSupport(
      file,
      project,
      occurrence,
      lastIndex,
      methodName,
    );
    if (support !== 'known') continue;
    if (shouldSkipOccurrence(parsed, project, file, occurrence, text)) continue;
    items.push({
      range,
      message: `Запись «${methodName}» без «^»\u00a0— это присваивание полю или ключу хеша, а\u00a0не вызов: метод не выполнится. Используйте «^…${methodName}…»`,
    });
  }
  return items;
}

export function collectDiagnostics(context: DiagnosticsContext): Diagnostic[] {
  const { file, project, rules, isCancelled } = context;
  const parsed = file.parse;
  const text = file.text;
  let methodInfos: Map<string, MethodLocalInfo> | undefined;
  const localInfos = (): Map<string, MethodLocalInfo> => {
    if (!methodInfos) {
      const foreachScopes = [
        ...collectForeachScopes(parsed, text),
        ...collectSelectBindings(parsed, text),
      ];
      methodInfos = collectMethodLocalInfos(parsed, text, foreachScopes);
    }
    return methodInfos;
  };
  const diagnostics: Diagnostic[] = parsed.errors.map((error) => ({
    range: {
      start: offsetToPosition(text, error.start),
      end: offsetToPosition(text, error.end),
    },
    severity: DiagnosticSeverity.Error,
    code: error.code,
    source: 'parser3-apus',
    message: error.message,
  }));
  let nolint: ReturnType<typeof analyzeNolint> | undefined;
  const nolintInfo = () =>
    (nolint ??= analyzeNolint(file, SUPPRESSIBLE_RULES, {
      commentedCode: rules['commented-code'] !== 'off',
    }));
  const emitRule = (rule: DiagnosticRuleId, compute: () => RuleItem[]) => {
    if (rules[rule] === 'off' || isCancelled?.()) return;
    const items = compute();
    if (isCancelled?.()) return;
    const visible = items.filter(
      (item) => !nolintInfo().isSuppressed(rule, item.range.start),
    );
    diagnostics.push(...ruleDiagnostics(file, rule, rules[rule], visible));
  };
  let callerScopesCache: CallerScope[] | undefined;
  const callerScopesProvider = (): CallerScope[] =>
    (callerScopesCache ??= callerScopesForFile(file, project, parsed));
  let commentedAssignmentItemsCache: RuleItem[] | undefined;
  const commentedAssignmentItems = (): RuleItem[] => {
    if (!commentedAssignmentItemsCache) {
      commentedAssignmentItemsCache = commentedAssignmentDiagnostics(
        file,
        project,
        localInfos(),
        callerScopesProvider,
      );
    }
    return commentedAssignmentItemsCache;
  };
  const visibleCommentedAssignments = (): RuleItem[] => {
    if (rules['commented-assignment'] === 'off') return [];
    return commentedAssignmentItems().filter(
      (item) => !nolintInfo().isSuppressed('commented-assignment', item.range.start),
    );
  };
  emitRule('undefined-local', () => {
    const items = undefinedLocalDiagnostics(
      file,
      project,
      localInfos(),
      callerScopesProvider,
    );
    const hidden = visibleCommentedAssignments();
    if (hidden.length === 0) return items;
    const hiddenRanges = new Set(
      hidden.map((item) => `${item.range.start}:${item.range.end}`),
    );
    return items.filter(
      (item) => !hiddenRanges.has(`${item.range.start}:${item.range.end}`),
    );
  });
  emitRule('commented-assignment', commentedAssignmentItems);
  emitRule('commented-code', () => commentedCodeDiagnostics(file));
  emitRule('unreachable-code', () => unreachableCodeDiagnostics(file));
  emitRule('unused-local', () => unusedLocalDiagnostics(file));
  emitRule('implicit-self-field', () =>
    implicitSelfDiagnostics(file, project, localInfos()),
  );
  emitRule('missing-locals', () => missingLocalsDiagnostics(file));
  emitRule('invalid-partial-option', () =>
    invalidPartialOptionDiagnostics(file, project),
  );
  emitRule('option-key', () => optionKeyDiagnostics(file, project));
  emitRule('untainted-html', () =>
    untaintedHtmlDiagnostics(file, project),
  );
  emitRule('call-vs-construct', () => callVsConstructDiagnostics(file, project));
  emitRule('method-doc-marker', () =>
    methodDocMarkerDiagnostics(
      file,
      context.methodDocMarkerClassPrefixes ?? DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES,
    ),
  );
  emitRule('method-doc-args', () => methodDocArgsDiagnostics(file, project));
  emitRule('nolint-directive', () => nolintInfo().diagnostics);
  return diagnostics;
}

export function parseDiagnosticRuleSettings(
  raw: unknown,
  base: DiagnosticRuleSettings = DEFAULT_DIAGNOSTIC_RULES,
): DiagnosticRuleSettings {
  const settings: DiagnosticRuleSettings = { ...base };
  if (!raw || typeof raw !== 'object') return settings;
  const object = raw as Record<string, unknown>;
  const source =
    object.diagnostics && typeof object.diagnostics === 'object'
      ? (object.diagnostics as Record<string, unknown>)
      : object;
  const rules =
    source.rules && typeof source.rules === 'object'
      ? (source.rules as Record<string, unknown>)
      : source;
  for (const rule of DIAGNOSTIC_RULE_IDS) {
    const value = rules[rule];
    if (value === 'off' || value === 'warning' || value === 'information') {
      settings[rule] = value;
    }
  }
  return settings;
}
