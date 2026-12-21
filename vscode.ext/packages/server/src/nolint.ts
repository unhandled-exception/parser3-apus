import { Range } from '@parser3-apus/parser';
import { splitTextLines, TextLine } from './doc-comments';
import { isNolintDirectiveLine } from './nolint-line';
import { IndexedFile } from './project';
import type { DiagnosticRuleId } from './diagnostics';

export interface NolintDiagnostic {
  range: Range;
  message: string;
}

export interface NolintAnalysis {
  diagnostics: NolintDiagnostic[];
  isSuppressed(rule: DiagnosticRuleId, offset: number): boolean;
}

interface ParsedDirective {
  ids: Set<DiagnosticRuleId> | 'all';
}

interface ParsedDirectiveError {
  message: string;
}

interface ScopeRange {
  start: number;
  end: number;
  ids: Set<DiagnosticRuleId> | 'all';
}

interface AllowedZone {
  scopeStart: number;
  scopeEnd: number;
}

function lineIndexContaining(lines: TextLine[], offset: number): number {
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (offset < line.start) return -1;
    if (offset < line.end) return index;
  }
  return lines.length - 1;
}

function parseDirectiveLine(
  content: string,
  knownRules: ReadonlySet<DiagnosticRuleId>,
): ParsedDirective | ParsedDirectiveError {
  const head = /^#[ \t]*nolint/.exec(content);
  if (!head) return { message: 'Некорректная директива nolint' };
  const rest = content.slice(head[0].length);
  if (/^[ \t]*$/.test(rest)) return { ids: 'all' };
  const colon = /^[ \t]*:[ \t]*/.exec(rest);
  if (!colon) {
    return {
      message: 'После «# nolint» допустимы только «:» со списком правил или конец строки',
    };
  }
  const list = rest.slice(colon[0].length).replace(/[ \t]+$/, '');
  if (!list) {
    return { message: 'Пустой список правил после «:» в директиве nolint' };
  }
  const ids = new Set<DiagnosticRuleId>();
  for (const rawPart of list.split(',')) {
    const id = rawPart.replace(/^[ \t]+|[ \t]+$/g, '');
    if (!id) {
      return { message: 'Пустой ID правила в директиве nolint' };
    }
    if (/[ \t]/.test(id)) {
      return {
        message: `Несколько ID правил без запятой в директиве nolint: «${id}»`,
      };
    }
    if (id === 'all') {
      return {
        message: '«all» не является ID правила: для подавления всех правил используйте «# nolint»',
      };
    }
    if (!knownRules.has(id as DiagnosticRuleId)) {
      return { message: `Неизвестное правило «${id}» в директиве nolint` };
    }
    ids.add(id as DiagnosticRuleId);
  }
  return { ids };
}

export function analyzeNolint(
  file: IndexedFile,
  suppressibleRules: readonly DiagnosticRuleId[],
): NolintAnalysis {
  const lines = splitTextLines(file.text);
  const knownRules = new Set(suppressibleRules);
  const allowed = new Map<number, AllowedZone>();
  const parsed = file.parse;

  const classes = parsed.symbols.classes;
  for (let classIndex = 0; classIndex < classes.length; classIndex++) {
    const decl = classes[classIndex]!;
    const nextClass = classes[classIndex + 1];
    const classStartLine = lineIndexContaining(lines, decl.range.start);
    const nameLine = lineIndexContaining(lines, decl.nameRange.start);
    const nextClassLine = nextClass
      ? lineIndexContaining(lines, nextClass.range.start)
      : lines.length;
    const nextClassOffset = nextClass ? nextClass.range.start : file.text.length;
    let firstMethodLine = lines.length;
    for (const method of parsed.symbols.methods) {
      if (method.implicitMain || method.className !== decl.name) continue;
      if (method.range.start < decl.range.start || method.range.start >= nextClassOffset) {
        continue;
      }
      const methodLine = lineIndexContaining(lines, method.range.start);
      if (methodLine >= 0 && methodLine < firstMethodLine) firstMethodLine = methodLine;
    }
    const headerEnd = Math.min(nextClassLine, firstMethodLine);
    const zone: AllowedZone = {
      scopeStart: classStartLine >= 0 ? lines[classStartLine]!.start : decl.range.start,
      scopeEnd: nextClass ? nextClassOffset : file.text.length,
    };
    for (let index = nameLine + 1; index < headerEnd; index++) {
      allowed.set(index, zone);
    }
  }

  for (const method of parsed.symbols.methods) {
    if (method.implicitMain) continue;
    const signatureLine = lineIndexContaining(lines, method.range.start);
    if (signatureLine < 0) continue;
    let firstCodeLine = signatureLine + 1;
    while (firstCodeLine < lines.length) {
      const content = lines[firstCodeLine]!.content;
      if (content.trim() === '' || content.startsWith('#')) {
        firstCodeLine++;
        continue;
      }
      break;
    }
    let lastDocLine = signatureLine;
    for (let index = signatureLine + 1; index < firstCodeLine; index++) {
      if (lines[index]!.content.startsWith('##')) lastDocLine = index;
    }
    const zone: AllowedZone = {
      scopeStart: method.range.start,
      scopeEnd: method.range.end,
    };
    for (let index = lastDocLine + 1; index < firstCodeLine; index++) {
      allowed.set(index, zone);
    }
  }

  if (classes.length === 0 && (parsed.isTemplate || !parsed.hasExplicitMethods)) {
    let firstCodeLine = 0;
    while (firstCodeLine < lines.length) {
      const content = lines[firstCodeLine]!.content;
      if (content.trim() === '' || content.startsWith('#')) {
        firstCodeLine++;
        continue;
      }
      break;
    }
    const zone: AllowedZone = { scopeStart: 0, scopeEnd: file.text.length };
    for (let index = 0; index < firstCodeLine; index++) {
      if (!allowed.has(index)) allowed.set(index, zone);
    }
  }

  const diagnostics: NolintDiagnostic[] = [];
  const scopes: ScopeRange[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (!isNolintDirectiveLine(line.content)) continue;
    const lineRange: Range = {
      start: line.start,
      end: line.start + line.content.length,
    };
    const zone = allowed.get(index);
    if (!zone) {
      diagnostics.push({
        range: lineRange,
        message:
          'Директива nolint не действует: она должна находиться в заголовке класса, ведущей зоне метода или начале файла до первой строки кода',
      });
      continue;
    }
    const parsedState = parseDirectiveLine(line.content, knownRules);
    if ('message' in parsedState) {
      diagnostics.push({ range: lineRange, message: parsedState.message });
      continue;
    }
    scopes.push({
      start: zone.scopeStart,
      end: zone.scopeEnd,
      ids: parsedState.ids,
    });
  }

  return {
    diagnostics,
    isSuppressed(rule: DiagnosticRuleId, offset: number): boolean {
      if (rule === 'nolint-directive') return false;
      for (const scope of scopes) {
        if (offset < scope.start || offset >= scope.end) continue;
        if (scope.ids === 'all' || scope.ids.has(rule)) return true;
      }
      return false;
    },
  };
}
