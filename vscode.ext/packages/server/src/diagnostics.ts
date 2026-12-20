import {
  CallSite,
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
} from './foreach';
import { IndexedFile, ProjectIndex } from './project';

export type DiagnosticRuleId =
  | 'undefined-local'
  | 'implicit-self-field'
  | 'missing-locals'
  | 'option-key'
  | 'untainted-json-html'
  | 'call-vs-construct';

export type DiagnosticRuleLevel = 'off' | 'warning' | 'information';

export type DiagnosticRuleSettings = Record<DiagnosticRuleId, DiagnosticRuleLevel>;

export const DIAGNOSTIC_RULE_IDS: DiagnosticRuleId[] = [
  'undefined-local',
  'implicit-self-field',
  'missing-locals',
  'option-key',
  'untainted-json-html',
  'call-vs-construct',
];

export const DEFAULT_DIAGNOSTIC_RULES: DiagnosticRuleSettings = {
  'undefined-local': 'warning',
  'implicit-self-field': 'warning',
  'missing-locals': 'warning',
  'option-key': 'warning',
  'untainted-json-html': 'warning',
  'call-vs-construct': 'warning',
};

// Seed из «Короткой шпаргалки встроенных классов» skills/parser3-apus/SKILL.md
// плюс семейства проверок contains/is*/has*. При добавлении метода в шпаргалку
// обнови эту копию в сервере.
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
  // Массивы и хеши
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
  // Регулярки и математика
  'abs',
  'round',
  'floor',
  'ceiling',
  'uuid',
  'uuid7',
  'uid64',
]);

const CALL_VS_CONSTRUCT_PATTERN = /^(?:is[A-Z]|has[A-Z])/;

const BUILTIN_NAMES = new Set([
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



export interface DiagnosticsContext {
  file: IndexedFile;
  project?: ProjectIndex;
  rules: DiagnosticRuleSettings;
}

type RuleItem = { range: Range; message: string };

function toLspDiagnostic(
  file: IndexedFile,
  range: Range,
  rule: DiagnosticRuleId,
  message: string,
  level: DiagnosticRuleLevel,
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
    const diagnostic = toLspDiagnostic(file, item.range, rule, item.message, level);
    if (diagnostic) out.push(diagnostic);
  }
  return out;
}

function isCallVsConstructName(name: string): boolean {
  return CALL_VS_CONSTRUCT_METHOD_NAMES.has(name);
}

function isCallVsConstructFamilyName(name: string): boolean {
  return CALL_VS_CONSTRUCT_PATTERN.test(name);
}

function typeHasKnownMethod(
  project: ProjectIndex,
  type: { kind: 'class'; className: string } | { kind: 'hash' } | { kind: 'primitive'; name: string },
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
  if (occurrence.rawName === 'self' || occurrence.rawName === 'this' || occurrence.rawName === 'aThis') {
    if (className) {
      if (project.findMethodDeclarations(className, methodName).length > 0) return 'known';
      if (findCatalogMethod(project.getSnapshot(), className, methodName)) return 'known';
    }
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

function rangeText(text: string, range: Range): string {
  return text.slice(range.start, range.end);
}

function isDynamicOccurrence(occurrence: VariableOccurrence, text: string): boolean {
  let headEnd = occurrence.range.end;
  if (occurrence.node.detail?.isPut) {
    const constructs = occurrence.node.children
      .map((child) => child.node)
      .filter((node): node is NonNullable<typeof node> => !!node && /Constructor$/.test(node.type));
    const lastConstruct = constructs[constructs.length - 1];
    if (lastConstruct) headEnd = lastConstruct.start;
  }
  const slice = text.slice(occurrence.range.start, headEnd);
  if (slice.startsWith('$$') || slice.startsWith('${')) return true;
  if (occurrence.range.start > 0 && text[occurrence.range.start - 1] === '$') return true;
  if (/\.\s*[(\[$:]/.test(slice)) return true;
  return false;
}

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
    if (/[.:]\s*[\[(]/.test(prefix) || /[.:]\s*\$$/.test(prefix)) return true;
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

function isHashKeyOccurrence(occurrence: VariableOccurrence, text: string): boolean {
  return (
    occurrence.rawName === 'self' &&
    text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.'
  );
}

interface MethodLocalInfo {
  method: MethodDeclaration;
  localNames: Set<string>;
  declaredNames: Set<string>;
  writeRanges: Map<string, Range[]>;
  dynamic: boolean;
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
    const parts = namesText.split(';');
    const binding = (index: number, kind: 'key' | 'value') => {
      const part = parts[index];
      if (!part) return undefined;
      const trimmed = part.trim();
      if (!trimmed || !/^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*$/.test(trimmed)) {
        return undefined;
      }
      const leading = part.length - part.trimStart().length;
      const start = namesArg.contentRange.start + leading;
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
          const name = raw.split(';')[0]?.trim();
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
          if (!/^\s*(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*)?\s*(?:;\s*(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*)?\s*)?$/.test(raw)) {
            continue;
          }
          for (const part of raw.split(';')) {
            const name = part.trim();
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
      dynamic: false,
    });
  }
  const foreachScopes = [
    ...collectForeachScopes(parsed, text),
    ...collectSelectBindings(parsed, text),
  ];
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
  if (!info) return false;
  if (info.declaredNames.has(name) || info.localNames.has(name)) {
    if (!info.method.allVarsLocal) return info.declaredNames.has(name);
    if (info.declaredNames.has(name)) return true;
    // В locals-режиме локальное имя существует с момента первого присваивания;
    // переменные циклов и объявления считаются существующими во всём методе.
    const writes = info.writeRanges.get(name);
    if (!writes) return true;
    if (writes.length === 0) return true;
    return writes.some((range) => range.start < offset);
  }
  return false;
}

function classNamesForFile(parsed: ParseResult): string[] {
  const names: string[] = [];
  for (const method of parsed.symbols.methods) {
    if (!names.includes(method.className)) names.push(method.className);
  }
  for (const decl of parsed.symbols.classes) {
    if (!names.includes(decl.name)) names.push(decl.name);
  }
  return names;
}

function undefinedLocalDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
  infos: Map<string, MethodLocalInfo>,
  foreachScopes: ForeachScope[],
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
  for (const occurrence of parsed.symbols.variables) {
    if (occurrence.kind !== 'read') continue;
    if (occurrence.rawName === 'self' || !occurrence.rawName) continue;
    if (occurrence.propertyChain.length > 0) {
      // Проверяем базовое имя цепочки, но не динамические сегменты.
    }
    if (isDynamicOccurrence(occurrence, text)) continue;
    if (isInsideDynamicIndex(occurrence, parsed.symbols.variables, text)) continue;
    if (isDynamicAt(parsed, project, file, occurrence.range.start)) continue;
    const method = parsed.enclosingMethod(occurrence.range.start);
    if (!method || method.implicitMain) continue;
    if (
      method.parameters.length === 0 &&
      method.locals.length === 0 &&
      !method.allVarsLocal
    ) {
      continue;
    }
    const info = infos.get(methodKey(method));
    const name = occurrence.rawName;
    if (BUILTIN_NAMES.has(name)) continue;
    if (occurrence.nameRange.end < text.length && text[occurrence.nameRange.end] === ':') {
      continue;
    }
    if (info && (info.localNames.has(name) || info.declaredNames.has(name))) continue;
    if (membersFor(method.className).has(name)) continue;
    if (project?.isKnownGlobalField(name)) continue;
    // foreach-переменные из project.getForeachBindings тоже локальны.
    if (
      foreachScopes.some(
        (scope) =>
          occurrence.range.start >= scope.bodyRange.start &&
          occurrence.range.start <= scope.bodyRange.end &&
          (scope.key?.name === name || scope.value?.name === name),
      )
    ) {
      continue;
    }
    // Имена, созданные через $caller-хелперы, подавляем в методах с записью в $caller.
    if (
      parsed.symbols.variables.some(
        (candidate) =>
          candidate.kind === 'write' &&
          candidate.rawName === 'caller' &&
          candidate.range.start >= method.range.start &&
          candidate.range.end <= method.range.end,
      ) &&
      name.startsWith('l')
    ) {
      continue;
    }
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
    if (isDynamicOccurrence(occurrence, text)) continue;
    if (isInsideDynamicIndex(occurrence, parsed.symbols.variables, text)) continue;
    if (isDynamicAt(parsed, project, file, occurrence.range.start)) continue;
    const method = parsed.enclosingMethod(occurrence.range.start);
    if (!method || method.implicitMain || !method.allVarsLocal) continue;
    const info = infos.get(methodKey(method));
    const name = occurrence.rawName;
    if (BUILTIN_NAMES.has(name)) continue;
    if (occurrence.nameRange.end < text.length && text[occurrence.nameRange.end] === ':') {
      continue;
    }
    if (info && localAt(info, name, occurrence.range.start)) continue;
    let members = membersCache.get(method.className);
    if (!members) {
      members = project ? project.getKnownFieldNames(method.className) : new Set();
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

function damerauLevenshtein(a: string, b: string): number {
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
  for (const className of classes) {
    if (!className) continue;
    result.add(className);
    for (const ancestor of project.getClassAncestors(className)) result.add(ancestor);
    for (const mixin of project.getClassMixins(className)) result.add(mixin);
  }
  return result;
}

function ormFieldNamesForClasses(project: ProjectIndex, classes: Iterable<string>): Set<string> {
  const hierarchy = classHierarchyAndMixins(project, classes);
  const fields = new Set<string>();
  for (const declaration of project.getOrmFieldDeclarations()) {
    if (hierarchy.has(declaration.className)) fields.add(declaration.name);
  }
  return fields;
}

function compareOptionKey(
  project: ProjectIndex,
  classes: Iterable<string>,
  key: string,
  range: Range,
  items: RuleItem[],
  kindLabel: string,
): void {
  const fields = ormFieldNamesForClasses(project, classes);
  if (fields.size === 0) return;
  if (fields.has(key)) return;
  const suggestion = typoSuggestion(key, fields);
  if (!suggestion) return;
  items.push({
    range,
    message: `Ключ ${kindLabel} «${key}» не найден в полях модели; возможно, имелось в виду «${suggestion}»`,
  });
}

function optionKeyDiagnostics(
  file: IndexedFile,
  project: ProjectIndex | undefined,
): RuleItem[] {
  const items: RuleItem[] = [];
  const parsed = file.parse;
  const text = file.text;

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
      if (!isHashKeyOccurrence(inner, text)) continue;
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
      );
    }
  }

  return items;
}

function isCleanFunctionCall(call: CallSite): boolean {
  return (
    call.callSyntax === 'static' &&
    call.className === 'json' &&
    call.methodName === 'string'
  );
}

function isTaintWrapperCall(call: CallSite): boolean {
  return ['taint', 'apply-taint', 'untaint'].includes(call.methodName);
}

function isInsideCallArgument(
  parsed: ParseResult,
  call: CallSite,
  range: Range,
  syntax?: 'round' | 'square' | 'curly',
): boolean {
  for (const argument of call.arguments) {
    if (syntax && argument.syntax !== syntax) continue;
    if (argument.range.start <= range.start && argument.range.end >= range.end) return true;
  }
  return false;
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
    if (isTaintWrapperCall(candidate)) return true;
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
  text: string,
): boolean {
  // Чтение внутри круглого аргумента условия/выражения — не вывод HTML.
  for (const call of parsed.symbols.calls) {
    if (call.range.start > occurrence.range.start || call.range.end < occurrence.range.end) {
      continue;
    }
    if (isInsideCallArgument(parsed, call, occurrence.range, 'round')) {
      if (CONTROL_FLOW_CALLS.has(call.methodName)) return false;
    }
  }
  for (const call of parsed.symbols.calls) {
    if (call.range.start > occurrence.range.start || call.range.end < occurrence.range.end) {
      continue;
    }
    if (isTaintWrapperCall(call) && isInsideCallArgument(parsed, call, occurrence.range)) {
      return false;
    }
  }
  void text;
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
      if (readIsOutputInTemplate(parsed, occurrence, text)) return true;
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
    if (!isCleanFunctionCall(call)) continue;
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
      isInsideCallArgument(parsed, enclosing, call.range, 'round');
    if (inRoundCondition) continue;
    const write = enclosingWriteForCall(parsed, call);
    if (write) {
      const method = parsed.enclosingMethod(call.range.start);
      if (!method) continue;
      const html = enclosingConstructHasHtml(parsed, text, write.range);
      const output =
        template
          ? html || variableReadsInOutput(parsed, text, write.rawName, method, write.range.end, true)
          : html || variableReadsInOutput(parsed, text, write.rawName, method, write.range.end, false);
      if (output) {
        items.push({
          range: callRange,
          message:
            'Чистый результат ^json:string в HTML не экранируется; оберните его в ^taint[html][…] или ^apply-taint[html][…]',
        });
      }
      continue;
    }
    if (template || enclosingConstructHasHtml(parsed, text, call.range)) {
      items.push({
        range: callRange,
        message:
          'Чистый результат ^json:string в HTML не экранируется; оберните его в ^taint[html][…] или ^apply-taint[html][…]',
      });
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
    const seedMatch = isCallVsConstructName(methodName);
    const familyMatch = isCallVsConstructFamilyName(methodName);
    if (!seedMatch && !familyMatch) continue;
    const support = receiverMethodSupport(
      file,
      project,
      occurrence,
      lastIndex,
      methodName,
    );
    if (support === 'absent') continue;
    if (support === 'unknown' && methodName !== 'contains') continue;
    if (isDynamicOccurrence(occurrence, text)) continue;
    if (isInsideDynamicIndex(occurrence, parsed.symbols.variables, text)) continue;
    if (isDynamicAt(parsed, project, file, occurrence.range.start)) continue;
    items.push({
      range,
      message: `Метод «${methodName}» записан без «^»: это конструкт поля, а не вызов; проверка не выполняется. Используйте «^…${methodName}…»`,
    });
  }
  return items;
}

export function collectDiagnostics(context: DiagnosticsContext): Diagnostic[] {
  const { file, project, rules } = context;
  const parsed = file.parse;
  const text = file.text;
  const infos = collectMethodLocalInfos(parsed, text);
  const foreachScopes = [
    ...collectForeachScopes(parsed, text),
    ...collectSelectBindings(parsed, text),
  ];
  const diagnostics: Diagnostic[] = [];
  diagnostics.push(
    ...ruleDiagnostics(
      file,
      'undefined-local',
      rules['undefined-local'],
      undefinedLocalDiagnostics(file, project, infos, foreachScopes),
    ),
    ...ruleDiagnostics(
      file,
      'implicit-self-field',
      rules['implicit-self-field'],
      implicitSelfDiagnostics(file, project, infos),
    ),
    ...ruleDiagnostics(
      file,
      'missing-locals',
      rules['missing-locals'],
      missingLocalsDiagnostics(file),
    ),
    ...ruleDiagnostics(
      file,
      'option-key',
      rules['option-key'],
      optionKeyDiagnostics(file, project),
    ),
    ...ruleDiagnostics(
      file,
      'untainted-json-html',
      rules['untainted-json-html'],
      untaintedJsonHtmlDiagnostics(file, project),
    ),
    ...ruleDiagnostics(
      file,
      'call-vs-construct',
      rules['call-vs-construct'],
      callVsConstructDiagnostics(file, project),
    ),
  );
  return diagnostics;
}

export function parseDiagnosticRuleSettings(raw: unknown): DiagnosticRuleSettings {
  const settings: DiagnosticRuleSettings = { ...DEFAULT_DIAGNOSTIC_RULES };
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
