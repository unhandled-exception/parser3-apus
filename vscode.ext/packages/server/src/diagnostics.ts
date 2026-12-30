import {
  CLASS_OPTIONS,
  CallSite,
  ClassDeclaration,
  MethodDeclaration,
  CstNode,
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
  splitTopLevelSemicolon,
} from './foreach';
import {
  IndexedFile,
  OrmFieldDeclaration,
  ProjectIndex,
  StaticValue,
} from './project';
import { methodDocMarkerLines } from './doc-comments';
import { analyzeNolint } from './nolint';
import { methodDocArgsDiagnostics } from './method-doc-args';
import {
  callArgumentRanges,
  isRenderHashArgument,
  literalHashOptionKeys,
  parseSimpleVariableName,
  resolveCallOptionModel,
  resolveLocalVariableHashKeys,
  resolveVariableHashKeys,
} from './options';
import type { OptionSet } from './options';
import { CancellationCheck } from './util';

export type DiagnosticRuleId =
  | 'undefined-local'
  | 'implicit-self-field'
  | 'missing-locals'
  | 'invalid-partial-option'
  | 'option-key'
  | 'untainted-json-html'
  | 'call-vs-construct'
  | 'missing-variable-sign'
  | 'method-doc-marker'
  | 'method-doc-args'
  | 'nolint-directive';

export type DiagnosticRuleLevel = 'off' | 'warning' | 'information';

export type DiagnosticRuleSettings = Record<DiagnosticRuleId, DiagnosticRuleLevel>;

export const DIAGNOSTIC_RULE_IDS: DiagnosticRuleId[] = [
  'undefined-local',
  'implicit-self-field',
  'missing-locals',
  'invalid-partial-option',
  'option-key',
  'untainted-json-html',
  'call-vs-construct',
  'missing-variable-sign',
  'method-doc-marker',
  'method-doc-args',
  'nolint-directive',
];

export const DEFAULT_DIAGNOSTIC_RULES: DiagnosticRuleSettings = {
  'undefined-local': 'warning',
  'implicit-self-field': 'warning',
  'missing-locals': 'warning',
  'invalid-partial-option': 'warning',
  'option-key': 'warning',
  'untainted-json-html': 'warning',
  'call-vs-construct': 'warning',
  'missing-variable-sign': 'warning',
  'method-doc-marker': 'warning',
  'method-doc-args': 'warning',
  'nolint-directive': 'warning',
};

export const LOCAL_DIAGNOSTIC_RULE_IDS: ReadonlySet<DiagnosticRuleId> = new Set([
  'missing-locals',
  'invalid-partial-option',
  'option-key',
  'untainted-json-html',
  'missing-variable-sign',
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

const CLEAN_FUNCTION_NAMES = new Set(['md5', 'digest', 'uuid']);

const MISSING_VARIABLE_PATH =
  /^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*(?:\.[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*)*$/;
const MISSING_VARIABLE_AMBIGUOUS_AFTER = /[A-Za-z0-9_\u0080-\uFFFF.$:-]/;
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

const LOCAL_BUILTIN_CALL_NAMES = new Set([
  ...CONTROL_FLOW_CALLS,
  'return',
  'break',
  'continue',
  'throw',
  'eval',
  'process',
  'unsafe',
  'rem',
  'use',
  'include',
  'taint',
  'apply-taint',
]);

const JSON_HTML_MESSAGE =
  'Чистый результат ^json:string в HTML не экранируется; оберните его в ^taint[html][…] или ^apply-taint[html][…]';



export interface DiagnosticsContext {
  file: IndexedFile;
  project?: ProjectIndex;
  rules: DiagnosticRuleSettings;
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

function isInsideDynamicIndex(
  occurrence: VariableOccurrence,
  occurrences: VariableOccurrence[],
  text: string,
): boolean {
  for (const outer of occurrences) {
    if (outer === occurrence) continue;
    if (outer.range.start >= occurrence.range.start) continue;
    if (outer.range.end < occurrence.range.end) continue;
    const prefix = text.slice(outer.range.start, occurrence.range.start);
    if (DYNAMIC_INDEX_PREFIX.test(prefix)) return true;
  }
  return false;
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

function methodKey(method: MethodDeclaration): string {
  return `${method.range.start}:${method.range.end}:${method.className}:${method.name}`;
}

function collectSelectBindings(parsed: ParseResult, text: string): ForeachScope[] {
  const scopes: ForeachScope[] = [];
  for (const call of parsed.symbols.calls) {
    if (call.methodName !== 'select' || call.callSyntax !== 'method') continue;
    if (!call.receiverSegments || call.receiverSegments.length === 0) continue;
    if (call.arguments.length < 2) continue;
    const namesArg = call.arguments[0];
    const bodyArg = call.arguments[1];
    if (!namesArg || !bodyArg) continue;
    if (namesArg.syntax !== 'square' || bodyArg.syntax !== 'round') continue;
    const namesText = text.slice(namesArg.contentRange.start, namesArg.contentRange.end);
    const parts = splitTopLevelSemicolon(namesText);
    const binding = (index: number, kind: 'key' | 'value') => {
      const part = parts[index];
      if (!part) return undefined;
      const trimmed = part.text.trim();
      if (!trimmed || !/^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*$/.test(trimmed)) {
        return undefined;
      }
      const leading = part.text.length - part.text.trimStart().length;
      const start = namesArg.contentRange.start + part.start + leading;
      return { name: trimmed, range: { start, end: start + trimmed.length }, kind };
    };
    const key = binding(0, 'key');
    const value = binding(1, 'value');
    if (!key && !value) continue;
    scopes.push({
      call,
      bodyRange: bodyArg.contentRange,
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
        const arg = call.arguments[0];
        if (arg && arg.syntax === 'square') {
          const raw = text
            .slice(arg.contentRange.start, arg.contentRange.end)
            .trim();
          const name = splitTopLevelSemicolon(raw)[0]?.text.trim();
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
        for (let i = 1; i < call.arguments.length; i++) {
          const bodyArg = call.arguments[i];
          const namesArg = call.arguments[i - 1];
          if (!bodyArg || !namesArg) continue;
          if (bodyArg.syntax !== 'curly' || namesArg.syntax !== 'square') continue;
          const raw = text.slice(namesArg.contentRange.start, namesArg.contentRange.end);
          if (!CALL_NAME_LIST.test(raw)) continue;
          for (const part of splitTopLevelSemicolon(raw)) {
            const name = part.text.trim();
            if (!name) continue;
            localNames.add(name);
            if (!writeRanges.has(name)) writeRanges.set(name, []);
          }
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
    const arg = call.arguments[0];
    const rawLiteral = arg?.literalText;
    const literal = rawLiteral
      ? splitTopLevelSemicolon(rawLiteral)[0]?.text.trim()
      : undefined;
    if (
      !arg ||
      (arg.syntax !== 'square' && arg.syntax !== 'curly') ||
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
  const result: FlattenedCallArgument[] = [];
  for (const argument of call.arguments) {
    if (argument.syntax === 'curly') {
      const raw = file.text.slice(argument.contentRange.start, argument.contentRange.end);
      const text = raw.trim();
      const leading = raw.length - raw.trimStart().length;
      const start = argument.contentRange.start + leading;
      result.push({
        index: result.length,
        text,
        syntax: 'curly',
        range: { start, end: start + text.length },
      });
      continue;
    }
    const raw = file.text.slice(argument.contentRange.start, argument.contentRange.end);
    for (const part of splitTopLevelSemicolon(raw)) {
      const text = part.text.trim();
      const leading = part.text.length - part.text.trimStart().length;
      const start = argument.contentRange.start + part.start + leading;
      result.push({
        index: result.length,
        text,
        syntax: argument.syntax,
        range: { start, end: start + text.length },
      });
    }
  }
  return result;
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
): RuleItem[] {
  if (file.parse.isTemplate) return [];
  const items: RuleItem[] = [];
  const parsed = file.parse;
  const text = file.text;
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
  const callerScopes = callerScopesForFile(file, project, parsed);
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
      message: `Локальная переменная «$${name}» не объявлена в методе @${method.name}; Parser3 молча подставит void, поле или junction`,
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
      message: `Неявное чтение «$${name}» в классе с @OPTIONS locals: без локального присваивания имя берётся из $self; укажите «$self.${name}» явно`,
    });
  }
  return items;
}

function methodDocMarkerDiagnostics(file: IndexedFile): RuleItem[] {
  const items: RuleItem[] = [];
  for (const method of file.parse.symbols.methods) {
    if (method.implicitMain) continue;
    for (const line of methodDocMarkerLines(file, method)) {
      items.push({
        range: { start: line.start, end: line.start + 1 },
        message: `Документация метода «@${method.name}» должна начинаться с «##», а не с одиночного «#»`,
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

function typoSuggestion(key: string, candidates: Iterable<string>): string | undefined {
  let best: { candidate: string; distance: number } | undefined;
  for (const candidate of candidates) {
    if (candidate === key) return undefined;
    if (
      candidate === `${key}s` ||
      key === `${candidate}s` ||
      candidate === `${key}es` ||
      key === `${candidate}es`
    ) {
      continue;
    }
    const keyNumber = /^(.*?)(\d+)$/.exec(key);
    const candidateNumber = /^(.*?)(\d+)$/.exec(candidate);
    if (keyNumber && candidateNumber && keyNumber[1] === candidateNumber[1]) {
      continue;
    }
    // stime/utime — легальные соседние поля ресурсов, не опечатка.
    if (
      (key === 'stime' && candidate === 'utime') ||
      (key === 'utime' && candidate === 'stime')
    ) {
      continue;
    }
    if (candidate.toLowerCase() === key.toLowerCase()) {
      return candidate;
    }
    if (key.length < 3 || candidate.length < 3) continue;
    const distance = damerauLevenshtein(key, candidate);
    if (distance <= 1 && (!best || distance < best.distance)) {
      best = { candidate, distance };
    }
  }
  return best?.candidate;
}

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
    const regex = /##\s*([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_-]*)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(token.text))) {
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

function compareOptionKey(
  project: ProjectIndex,
  classes: Iterable<string>,
  key: string,
  range: Range,
  items: RuleItem[],
  kindLabel: string,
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
  const suggestion = typoSuggestion(key, fields);
  if (!suggestion) return;
  items.push({
    range,
    message: `Ключ ${kindLabel} «${key}» не найден в полях модели; возможно, имелось в виду «${suggestion}»`,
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
      for (const arg of call.arguments) {
        if (arg.syntax !== 'square') continue;
        const content = parsed.text.slice(arg.contentRange.start, arg.contentRange.end);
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
      const suggestion = typoSuggestion(key, keys);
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
  for (const call of parsed.symbols.calls) {
    if (call.callSyntax !== 'method' && call.callSyntax !== 'static') continue;
    const receiverClasses = receiverClassesFor(call);
    if (receiverClasses.length === 0) continue;
    const dataIndex = dataArgIndex[call.methodName];
    const isOrderCall = ['all', 'select', 'delete', 'shift', 'modifyAll', 'aggregate'].includes(
      call.methodName,
    );
    if (dataIndex === undefined && !isOrderCall) continue;
    for (let argIndex = 0; argIndex < call.arguments.length; argIndex++) {
      const arg = call.arguments[argIndex]!;
      for (const entry of arg.optionEntries ?? []) {
        if (dataIndex !== undefined && argIndex === dataIndex) {
          compareOptionKey(
            project,
            receiverClasses,
            entry.key,
            entry.keyRange,
            items,
            'данных ORM',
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
              entry.key === 'orderBy' ? 'orderBy' : 'groupBy',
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
        prop === '_defaultOrderBy' ? '_defaultOrderBy' : '_defaultGroupBy',
        modelCache,
      );
    }
  }

  const callKeyMessage = (key: string, methodName: string, allowedText: string): string =>
    `Ключ «${key}» не принимается методом @${methodName}; допустимые: ${allowedText}`;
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
  // Кеши ниже живут один вызов optionKeyDiagnostics: при следующем пересчёте диагностик они создаются заново.
  const localKeysByMethod = new Map<MethodDeclaration, Map<string, OptionSet>>();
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
      const ranges = callArgumentRanges(file, candidateCall);
      for (let argIndex = 0; argIndex < ranges.length; argIndex++) {
        if (isRenderHashArgument(candidateCall, argIndex)) continue;
        const argText = text.slice(ranges[argIndex]!.start, ranges[argIndex]!.end).trim();
        const name = parseSimpleVariableName(argText);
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
  const acceptedVariableKeysCache = new Map<
    MethodDeclaration,
    Map<string, { keys: Set<string>; uncontracted: boolean }>
  >();
  const acceptedVariableKeys = (
    method: MethodDeclaration,
    variableName: string,
  ): { keys: Set<string>; uncontracted: boolean } => {
    let byVariable = acceptedVariableKeysCache.get(method);
    if (!byVariable) {
      byVariable = new Map();
      acceptedVariableKeysCache.set(method, byVariable);
    }
    const cached = byVariable.get(variableName);
    if (cached) return cached;
    const accepted = { keys: new Set<string>(), uncontracted: false };
    const variableCalls = variableCallsFor(method).get(variableName) ?? [];
    for (const { call: candidateCall, argIndex } of variableCalls) {
      const candidateModel = callOptionModel(candidateCall, argIndex);
      if (
        !candidateModel.applicable ||
        candidateModel.options.open ||
        !candidateModel.explicitContract
      ) {
        accepted.uncontracted = true;
        continue;
      }
      for (const key of candidateModel.options.keys.keys()) accepted.keys.add(key);
    }
    byVariable.set(variableName, accepted);
    return accepted;
  };
  for (const call of parsed.symbols.calls) {
    if (!call.methodName) continue;
    const argumentRanges = callArgumentRanges(file, call);
    for (let argIndex = 0; argIndex < argumentRanges.length; argIndex++) {
      if (isRenderHashArgument(call, argIndex)) continue;
      const range = argumentRanges[argIndex]!;
      const argumentText = text.slice(range.start, range.end).trim();
      const literalKeys = literalHashOptionKeys(file, range);
      let variableName: string | undefined;
      if (literalKeys.length === 0) {
        variableName = parseSimpleVariableName(argumentText);
        if (!variableName) continue;
      }
      const model = callOptionModel(call, argIndex);
      if (!model.applicable || model.options.open || !model.explicitContract) continue;
      const allowed = [...model.options.keys.keys()].sort();
      const allowedSet = new Set(allowed);
      const allowedText = allowed.length > 0 ? allowed.join(', ') : '—';
      if (literalKeys.length > 0) {
        for (const entry of literalKeys) {
          if (allowedSet.has(entry.key)) continue;
          const suggestion = typoSuggestion(entry.key, allowed);
          items.push({
            range: entry.range,
            message: callKeyMessage(entry.key, call.methodName, allowedText),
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
        let localKeys = localKeysByMethod.get(method);
        if (!localKeys) {
          localKeys = resolveLocalVariableHashKeys(project, file, method);
          localKeysByMethod.set(method, localKeys);
        }
        source = localKeys.get(variableName);
      }
      if (!source || source.open) continue;
      const candidates = [...source.literalKeys]
        .filter((key) => !source.consumedKeys.has(key) && !allowedSet.has(key))
        .sort();
      if (candidates.length === 0) continue;
      const accepted = acceptedVariableKeys(method, variableName);
      if (accepted.uncontracted) continue;
      for (const key of candidates) {
        if (accepted.keys.has(key)) continue;
        items.push({
          range,
          message: callKeyMessage(key, call.methodName, allowedText),
        });
      }
    }
  }

  return items;
}

function putConstructText(file: IndexedFile, occurrence: VariableOccurrence): string | undefined {
  const construct = occurrence.node.children
    .map((child) => child.node)
    .find((node): node is NonNullable<typeof node> => !!node && /Constructor$/.test(node.type));
  if (!construct) return undefined;
  return file.text.slice(construct.start + 1, Math.max(construct.start + 1, construct.end - 1)).trim();
}

function isDateConstructText(content: string | undefined): boolean {
  return !!content && /^\^date(?:::|:)/.test(content);
}

function receiverIsDate(
  file: IndexedFile,
  project: ProjectIndex | undefined,
  call: CallSite,
): boolean {
  const segments = call.receiverSegments;
  if (!segments || segments.length === 0) return false;
  const first = segments[0]!;
  const normalized = first.startsWith('$') ? first.slice(1) : first;
  const method = file.parse.enclosingMethod(call.range.start);
  if (['self', 'this', 'aThis'].includes(normalized)) {
    if (segments.length !== 2) return false;
    const className = method?.className;
    if (!className || !project) return false;
    const classes = classHierarchyAndMixins(project, [className]);
    const searchFiles: IndexedFile[] = [];
    for (const cls of classes) {
      for (const decl of project.findClassDeclarations(cls)) {
        if (!searchFiles.includes(decl.file)) searchFiles.push(decl.file);
      }
    }
    const fieldName = segments[1]!;
    let latestSameMethod: VariableOccurrence | undefined;
    for (const candidateFile of searchFiles) {
      for (const occurrence of candidateFile.parse.symbols.variables) {
        if (occurrence.kind !== 'write') continue;
        const occurrenceMethod = candidateFile.parse.enclosingMethod(
          occurrence.range.start,
        );
        if (!occurrenceMethod || !classes.has(occurrenceMethod.className)) continue;
        if (
          !['self', 'this', 'aThis'].includes(occurrence.rawName) ||
          occurrence.propertyChain.length !== 1 ||
          occurrence.propertyChain[0] !== fieldName
        ) {
          continue;
        }
        if (candidateFile === file && occurrenceMethod === method) {
          if (occurrence.range.end > call.range.start) continue;
          if (!latestSameMethod || occurrence.range.start > latestSameMethod.range.start) {
            latestSameMethod = occurrence;
          }
          continue;
        }
        if (isDateConstructText(putConstructText(candidateFile, occurrence))) return true;
      }
    }
    return (
      !!latestSameMethod &&
      isDateConstructText(putConstructText(file, latestSameMethod))
    );
  }
  if (segments.length !== 1 || !method) return false;
  let latest: VariableOccurrence | undefined;
  for (const occurrence of file.parse.symbols.variables) {
    if (occurrence.kind !== 'write' || occurrence.rawName !== normalized) continue;
    if (occurrence.propertyChain.length !== 0) continue;
    if (occurrence.range.start < method.range.start || occurrence.range.end > method.range.end) {
      continue;
    }
    if (occurrence.range.end > call.range.start) continue;
    if (!latest || occurrence.range.start > latest.range.start) latest = occurrence;
  }
  return !!latest && isDateConstructText(putConstructText(file, latest));
}

function isCleanFunctionCall(
  call: CallSite,
  file: IndexedFile,
  project: ProjectIndex | undefined,
): boolean {
  if (call.callSyntax === 'static') {
    if (call.className === 'json' && call.methodName === 'string') return true;
    if (call.className === 'math' && CLEAN_FUNCTION_NAMES.has(call.methodName)) return true;
  }
  return (
    call.callSyntax === 'method' &&
    call.methodName === 'sql-string' &&
    receiverIsDate(file, project, call)
  );
}

function isJsonStringCall(call: CallSite): boolean {
  return (
    call.callSyntax === 'static' &&
    call.className === 'json' &&
    call.methodName === 'string'
  );
}

function isFullAssignmentRhs(file: IndexedFile, write: VariableOccurrence, call: CallSite): boolean {
  return (
    putConstructText(file, write) === file.text.slice(call.range.start, call.range.end)
  );
}

function isHtmlTaintCall(call: CallSite): boolean {
  if (call.methodName !== 'taint' && call.methodName !== 'apply-taint') return false;
  const first = call.arguments[0];
  if (!first || first.syntax !== 'square') return false;
  const literal = first.literalText
    ? splitTopLevelSemicolon(first.literalText)[0]?.text.trim()
    : undefined;
  return literal === 'html';
}

function isInsideCallArgument(
  call: CallSite,
  range: Range,
  syntax?: 'round' | 'square' | 'curly',
): boolean {
  return call.arguments.some(
    (argument) =>
      (!syntax || argument.syntax === syntax) &&
      argument.range.start <= range.start &&
      argument.range.end >= range.end,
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

function enclosingCallForRange(parsed: ParseResult, range: Range): CallSite | undefined {
  let best: CallSite | undefined;
  for (const call of parsed.symbols.calls) {
    if (call.range.start > range.start || call.range.end < range.end) continue;
    if (
      call.range.start === range.start &&
      call.range.end === range.end
    ) {
      continue;
    }
    if (!best || call.range.end - call.range.start < best.range.end - best.range.start) {
      best = call;
    }
  }
  return best;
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
  for (const call of parsed.symbols.calls) {
    if (call.range.start > occurrence.range.start || call.range.end < occurrence.range.end) {
      continue;
    }
    if (
      isHtmlTaintCall(call) &&
      isInsideCallArgument(call, occurrence.range)
    ) {
      return false;
    }
    if (
      CONTROL_FLOW_CALLS.has(call.methodName) &&
      isInsideCallArgument(call, occurrence.range, 'round')
    ) {
      return false;
    }
  }
  return true;
}

function variableReadsInOutput(
  parsed: ParseResult,
  text: string,
  variableName: string,
  method: MethodDeclaration,
  assignmentStart: number,
  template: boolean,
): boolean {
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.rawName !== variableName || occurrence.kind !== 'read') continue;
    if (occurrence.propertyChain.length !== 0) continue;
    if (occurrence.range.start <= assignmentStart) continue;
    if (occurrence.range.start < method.range.start || occurrence.range.end > method.range.end) {
      continue;
    }
    if (isDynamicOccurrence(occurrence, text)) continue;
    if (template) {
      if (readIsOutputInTemplate(parsed, occurrence)) return true;
      continue;
    }
    if (enclosingConstructHasHtml(parsed, text, occurrence.range)) return true;
  }
  return false;
}

function untaintedJsonHtmlDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
): RuleItem[] {
  const items: RuleItem[] = [];
  const parsed = file.parse;
  const text = file.text;
  const template = parsed.isTemplate;
  for (const call of parsed.symbols.calls) {
    if (!isCleanFunctionCall(call, file, project)) continue;
    if (isDynamicAt(parsed, project, file, call.range.start)) continue;
    if (hasTaintAncestor(parsed, call)) continue;
    const callRange: Range = {
      start: call.range.start,
      end: call.methodRange.end,
    };
    const enclosing = enclosingCallForRange(parsed, call.range);
    const inRoundCondition =
      !!enclosing &&
      CONTROL_FLOW_CALLS.has(enclosing.methodName) &&
      isInsideCallArgument(enclosing, call.range, 'round');
    if (inRoundCondition) continue;
    const write = enclosingWriteForCall(parsed, call);
    if (write) {
      if (!isJsonStringCall(call) && !isFullAssignmentRhs(file, write, call)) continue;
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
        );
      if (output) items.push({ range: callRange, message: JSON_HTML_MESSAGE });
      continue;
    }
    if (!isJsonStringCall(call)) continue;
    if (template || enclosingConstructHasHtml(parsed, text, call.range)) {
      items.push({ range: callRange, message: JSON_HTML_MESSAGE });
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
      message: `Метод «${methodName}» записан без «^»: это конструкт поля, а не вызов; проверка не выполняется. Используйте «^…${methodName}…»`,
    });
  }
  return items;
}

function mergeRanges(ranges: Range[]): Range[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      if (range.end > last.end) last.end = range.end;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function rangeInsideMerged(ranges: Range[], start: number, end: number): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle]!;
    if (end <= range.start) {
      high = middle - 1;
    } else if (start >= range.end) {
      low = middle + 1;
    } else {
      return start >= range.start && end <= range.end;
    }
  }
  return false;
}

function missingVariableCodeRanges(parsed: ParseResult): {
  square: Range[];
  expression: Range[];
} {
  const square: Range[] = [];
  const expression: Range[] = [];
  const addConstructor = (node: CstNode): void => {
    const construct = node.children
      .map((child) => child.node)
      .find(
        (child): child is CstNode =>
          !!child &&
          (child.type === 'RoundConstructor' ||
            child.type === 'SquareConstructor' ||
            child.type === 'CurlyConstructor'),
      );
    if (!construct) return;
    const inner: Range = {
      start: construct.start + 1,
      end: Math.max(construct.start + 1, construct.end - 1),
    };
    if (construct.type === 'SquareConstructor') square.push(inner);
    else if (construct.type === 'RoundConstructor') expression.push(inner);
  };
  for (const call of parsed.symbols.calls) {
    for (const argument of call.arguments) {
      if (argument.syntax === 'square') square.push(argument.contentRange);
      else if (argument.syntax === 'round') expression.push(argument.contentRange);
    }
  }
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.node.detail?.isPut) addConstructor(occurrence.node);
  }
  for (const occurrence of parsed.symbols.staticFields) {
    if (occurrence.node.detail?.isPut) addConstructor(occurrence.node);
  }
  return {
    square: mergeRanges(square),
    expression: mergeRanges(expression),
  };
}

interface MissingVariableCandidate {
  range: Range;
  literal: string;
}

function collectMissingVariableCandidates(file: IndexedFile): MissingVariableCandidate[] {
  const { square, expression } = missingVariableCodeRanges(file.parse);
  const tokens = file.parse.tokens;
  const candidates: MissingVariableCandidate[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind !== 'text') continue;
    let start = token.start;
    let end = token.end;
    if (rangeInsideMerged(square, start, end)) {
      const literal = file.text.slice(start, end);
      if (MISSING_VARIABLE_PATH.test(literal)) {
        candidates.push({ range: { start, end }, literal });
      }
      continue;
    }
    if (!rangeInsideMerged(expression, start, end)) continue;
    let lastIndex = index;
    while (lastIndex + 1 < tokens.length) {
      const next = tokens[lastIndex + 1]!;
      if (next.start !== end || next.kind !== 'text') break;
      if (!rangeInsideMerged(expression, next.start, next.end)) break;
      if (rangeInsideMerged(square, next.start, next.end)) break;
      end = next.end;
      lastIndex++;
    }
    const literal = file.text.slice(start, end);
    if (MISSING_VARIABLE_PATH.test(literal)) {
      candidates.push({ range: { start, end }, literal });
    }
    index = lastIndex;
  }
  return candidates;
}

function missingVariableBuiltinSkipRanges(
  file: IndexedFile,
  parsed: ParseResult,
): Range[] {
  const ranges: Range[] = [];
  const text = file.text;
  const isNameList = (range: Range): boolean =>
    CALL_NAME_LIST.test(text.slice(range.start, range.end));
  for (const call of parsed.symbols.calls) {
    const method = call.methodName;
    if (call.callSyntax === 'static' && call.className === 'reflection' && method === 'is') {
      for (const argument of call.arguments) {
        if (argument.syntax !== 'curly') ranges.push(argument.contentRange);
      }
      continue;
    }
    if (method === 'for' && (call.receiverKind === 'main' || call.callSyntax === 'method')) {
      const first = call.arguments[0];
      if (first?.syntax === 'square' && isNameList(first.contentRange)) {
        ranges.push(first.contentRange);
      }
    }
    if (method === 'ifdef' || method === 'ifndef') {
      const first = call.arguments[0];
      if (first?.syntax === 'square' && isNameList(first.contentRange)) {
        ranges.push(first.contentRange);
      }
    }
    if (method === 'sort' || method === 'select') {
      const namesArg = call.arguments[0];
      const bodyArg = call.arguments[1];
      if (
        namesArg?.syntax === 'square' &&
        bodyArg &&
        (bodyArg.syntax === 'round' || bodyArg.syntax === 'curly') &&
        isNameList(namesArg.contentRange)
      ) {
        ranges.push(namesArg.contentRange);
      }
    }
    const genericAllowed =
      method === 'foreach' ||
      (!CONTROL_FLOW_CALLS.has(method) &&
        !['ifdef', 'ifndef', 'process', 'eval', 'unsafe'].includes(method));
    if (!genericAllowed) continue;
    for (let index = 1; index < call.arguments.length; index++) {
      const namesArg = call.arguments[index - 1];
      const bodyArg = call.arguments[index];
      if (!namesArg || !bodyArg) continue;
      if (namesArg.syntax !== 'square' || bodyArg.syntax !== 'curly') continue;
      if (isNameList(namesArg.contentRange)) ranges.push(namesArg.contentRange);
    }
  }
  return mergeRanges(ranges);
}

interface MissingVariableCallerSlots {
  indexes: Set<number>;
  literals: Set<string>;
}

function missingVariableCallerSlots(declaration: {
  file: IndexedFile;
  method: MethodDeclaration;
}): MissingVariableCallerSlots {
  const indexes = new Set<number>();
  const literals = new Set<string>();
  const method = declaration.method;
  if (method.parameters.length === 0) return { indexes, literals };
  const parameterIndexes = new Map(
    method.parameters.map((parameter, index) => [parameter.name, index] as const),
  );
  const binding = callerVariableBindingForMethod(declaration);
  for (const name of binding.params) {
    const index = parameterIndexes.get(name);
    if (index !== undefined) indexes.add(index);
  }
  for (const literal of binding.literals) literals.add(literal);
  const text = declaration.file.text;
  for (const call of declaration.file.parse.symbols.calls) {
    if (call.range.start < method.range.start || call.range.end > method.range.end) continue;
    if (
      call.callSyntax !== 'static' ||
      call.className !== 'reflection' ||
      call.methodName !== 'is'
    ) {
      continue;
    }
    const first = call.arguments[0];
    if (!first || first.syntax === 'curly') continue;
    const raw = text.slice(first.contentRange.start, first.contentRange.end);
    for (const part of splitTopLevelSemicolon(raw)) {
      const name = parseSimpleVariableName(part.text) ?? part.text.trim();
      const index = parameterIndexes.get(name);
      if (index !== undefined) indexes.add(index);
    }
  }
  return { indexes, literals };
}

function missingVariableReplacement(text: string, range: Range, literal: string): string {
  const after = text[range.end];
  const ambiguousAfter = !!after && MISSING_VARIABLE_AMBIGUOUS_AFTER.test(after);
  const needsBraces =
    literal.split('.').some((segment) => segment.includes('-')) || ambiguousAfter;
  return needsBraces ? `\${${literal}}` : `$${literal}`;
}

interface LocalMethodDeclaration {
  file: IndexedFile;
  method: MethodDeclaration;
}

function localMethodDeclarationsForCall(
  file: IndexedFile,
  parsed: ParseResult,
  call: CallSite,
): LocalMethodDeclaration[] {
  const methods: MethodDeclaration[] = [];
  const addFromClass = (className: string | undefined): void => {
    if (!className) return;
    for (const method of parsed.symbols.methods) {
      if (method.implicitMain || method.className !== className || method.name !== call.methodName) {
        continue;
      }
      methods.push(method);
    }
  };
  const enclosing = parsed.enclosingMethod(call.range.start);
  const enclosingClass = enclosing && !enclosing.implicitMain ? enclosing.className : undefined;
  if (call.callSyntax === 'main') {
    addFromClass(enclosingClass);
    addFromClass('MAIN');
  } else if (call.callSyntax === 'method') {
    const receiver = call.receiverSegments?.[0] ?? call.receiverName;
    if (receiver === 'self' || receiver === 'this' || receiver === 'aThis') {
      addFromClass(enclosingClass);
    }
  } else {
    addFromClass(call.className);
  }
  const unique = new Map<number, MethodDeclaration>();
  for (const method of methods) unique.set(method.range.start, method);
  return [...unique.values()].map((method) => ({ file, method }));
}

function missingVariableSignDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
  parsed: ParseResult,
  infos: Map<string, MethodLocalInfo>,
  isCancelled?: CancellationCheck,
): RuleItem[] {
  const candidates = collectMissingVariableCandidates(file);
  if (candidates.length === 0) return [];
  const text = file.text;
  const builtinSkip = missingVariableBuiltinSkipRanges(file, parsed);
  const callSlices = new Map<CallSite, FlattenedCallArgument[]>();
  const resolutions = new Map<CallSite, ReturnType<ProjectIndex['resolveCall']>>();
  const callerSlots = new Map<string, MissingVariableCallerSlots>();
  const classFields = new Map<string, Set<string>>();
  const variablePathsByMethod = new Map<string, Set<string>>();
  let variablesIndexed = false;
  const addPath = (paths: Map<string, Set<string>>, key: string, path: string): void => {
    if (!path) return;
    let set = paths.get(key);
    if (!set) {
      set = new Set<string>();
      paths.set(key, set);
    }
    set.add(path);
  };
  const ensureVariablesIndexed = (): void => {
    if (variablesIndexed) return;
    variablesIndexed = true;
    for (const occurrence of parsed.symbols.variables) {
      const method = parsed.enclosingMethod(occurrence.range.start);
      if (!method || !occurrence.rawName) continue;
      const key = methodKey(method);
      addPath(variablePathsByMethod, key, [occurrence.rawName, ...occurrence.propertyChain].join('.'));
      if (
        ['self', 'this', 'aThis'].includes(occurrence.rawName) &&
        occurrence.propertyChain.length > 0
      ) {
        addPath(variablePathsByMethod, key, occurrence.propertyChain.join('.'));
        addPath(variablePathsByMethod, key, occurrence.propertyChain[0]!);
      }
    }
  };
  const fieldsForClass = (className: string): Set<string> => {
    let names = classFields.get(className);
    if (names) return names;
    names = new Set<string>();
    if (project) {
      for (const name of project.getKnownFieldNames(className)) names.add(name);
    }
    for (const method of parsed.symbols.methods) {
      if (method.className !== className) continue;
      if (method.name.startsWith('GET_') || method.name.startsWith('SET_')) {
        names.add(method.name.slice(4));
      }
    }
    for (const occurrence of parsed.symbols.variables) {
      if (!['self', 'this', 'aThis'].includes(occurrence.rawName)) continue;
      if (occurrence.propertyChain.length > 0) names.add(occurrence.propertyChain[0]!);
    }
    classFields.set(className, names);
    return names;
  };
  const visiblePaths = new Map<string, Set<string>>();
  const visiblePathsFor = (method: MethodDeclaration): Set<string> => {
    const key = methodKey(method);
    let paths = visiblePaths.get(key);
    if (paths) return paths;
    paths = new Set<string>();
    const info = infos.get(key);
    if (info) {
      for (const name of info.localNames) paths.add(name);
      for (const name of info.declaredNames) paths.add(name);
    }
    ensureVariablesIndexed();
    for (const path of variablePathsByMethod.get(key) ?? []) paths.add(path);
    if (method.className) {
      for (const name of fieldsForClass(method.className)) paths.add(name);
    }
    for (const name of BUILTIN_NAMES) paths.add(name);
    paths.add('CLASS');
    visiblePaths.set(key, paths);
    return paths;
  };
  const globalFields = new Map<string, boolean>();
  const isKnownGlobalField = (name: string): boolean => {
    if (!project) return false;
    let known = globalFields.get(name);
    if (known === undefined) {
      known = project.isKnownGlobalField(name);
      globalFields.set(name, known);
    }
    return known;
  };
  const declarationBlocks = (
    declarations: LocalMethodDeclaration[],
    containing: FlattenedCallArgument[],
  ): boolean => {
    for (const declaration of declarations) {
      const key = `${declaration.file.path}|${declaration.method.range.start}:${declaration.method.range.end}`;
      let slots = callerSlots.get(key);
      if (!slots) {
        slots = missingVariableCallerSlots(declaration);
        callerSlots.set(key, slots);
      }
      for (const slice of containing) {
        if (slice.syntax === 'curly') continue;
        if (slots.indexes.has(slice.index)) return true;
        if (slice.text && slots.literals.has(slice.text)) return true;
      }
    }
    return false;
  };
  const items: RuleItem[] = [];
  for (const candidate of candidates) {
    if (isCancelled?.()) break;
    const method = parsed.enclosingMethod(candidate.range.start);
    if (!method) continue;
    const visible = visiblePathsFor(method).has(candidate.literal) ||
      (!candidate.literal.includes('.') && isKnownGlobalField(candidate.literal));
    if (!visible) continue;
    if (rangeInsideMerged(builtinSkip, candidate.range.start, candidate.range.end)) continue;
    let blocked = false;
    for (const call of parsed.symbols.calls) {
      if (candidate.range.start < call.range.start || candidate.range.end > call.range.end) {
        continue;
      }
      let slices = callSlices.get(call);
      if (!slices) {
        slices = flattenCallArguments(file, call);
        callSlices.set(call, slices);
      }
      const containing = slices.filter(
        (slice) =>
          candidate.range.start >= slice.range.start &&
          candidate.range.end <= slice.range.end,
      );
      if (containing.length === 0) continue;
      if (project) {
        let resolution = resolutions.get(call);
        if (!resolution) {
          resolution = project.resolveCall(file, call);
          resolutions.set(call, resolution);
        }
        if (resolution.projectDeclarations.length > 0) {
          if (declarationBlocks(resolution.projectDeclarations, containing)) {
            blocked = true;
            break;
          }
          continue;
        }
        if (
          resolution.catalogClass ||
          resolution.catalogMethod ||
          (call.callSyntax === 'main' && LOCAL_BUILTIN_CALL_NAMES.has(call.methodName))
        ) {
          continue;
        }
      } else if (
        call.callSyntax === 'main' &&
        LOCAL_BUILTIN_CALL_NAMES.has(call.methodName)
      ) {
        continue;
      } else {
        const declarations = localMethodDeclarationsForCall(file, parsed, call);
        if (declarations.length > 0) {
          if (declarationBlocks(declarations, containing)) {
            blocked = true;
            break;
          }
          continue;
        }
      }
      if (containing.some((slice) => slice.syntax !== 'curly')) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    const suggestion = missingVariableReplacement(text, candidate.range, candidate.literal);
    items.push({
      range: candidate.range,
      message: `Строковый литерал «${candidate.literal}» совпадает с переменной $${candidate.literal}; возможно, пропущен $`,
      data: { suggestion },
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
  const nolintInfo = () => (nolint ??= analyzeNolint(file, SUPPRESSIBLE_RULES));
  const emitRule = (rule: DiagnosticRuleId, compute: () => RuleItem[]) => {
    if (rules[rule] === 'off' || isCancelled?.()) return;
    const items = compute();
    if (isCancelled?.()) return;
    const visible = items.filter(
      (item) => !nolintInfo().isSuppressed(rule, item.range.start),
    );
    diagnostics.push(...ruleDiagnostics(file, rule, rules[rule], visible));
  };
  emitRule('undefined-local', () =>
    undefinedLocalDiagnostics(file, project, localInfos()),
  );
  emitRule('implicit-self-field', () =>
    implicitSelfDiagnostics(file, project, localInfos()),
  );
  emitRule('missing-locals', () => missingLocalsDiagnostics(file));
  emitRule('invalid-partial-option', () =>
    invalidPartialOptionDiagnostics(file, project),
  );
  emitRule('option-key', () => optionKeyDiagnostics(file, project));
  emitRule('untainted-json-html', () =>
    untaintedJsonHtmlDiagnostics(file, project),
  );
  emitRule('call-vs-construct', () => callVsConstructDiagnostics(file, project));
  emitRule('missing-variable-sign', () =>
    missingVariableSignDiagnostics(file, project, parsed, localInfos(), isCancelled),
  );
  emitRule('method-doc-marker', () => methodDocMarkerDiagnostics(file));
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
