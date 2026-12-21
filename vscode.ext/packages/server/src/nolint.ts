import { Range } from '@parser3-apus/parser';
import {
  lineIndexContaining,
  splitTextLines,
  TextLine,
} from './doc-comments';
import { nolintDirectiveRest } from './nolint-line';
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

type ParsedDirective =
  | { kind: 'ok'; ids: Set<DiagnosticRuleId> | 'all' }
  | { kind: 'error'; message: string };

interface ScopeRange {
  ranges: Range[];
  ids: Set<DiagnosticRuleId> | 'all';
}

interface AllowedZone {
  ranges: Range[];
}

function firstCodeLineIndex(lines: TextLine[], from: number): number {
  let index = from;
  while (index < lines.length) {
    const content = lines[index]!.content;
    if (content.trim() === '' || content.startsWith('#')) {
      index++;
      continue;
    }
    break;
  }
  return index;
}

function parseDirectiveRest(
  rest: string,
  knownRules: ReadonlySet<DiagnosticRuleId>,
): ParsedDirective {
  if (/^[ \t]*$/.test(rest)) return { kind: 'ok', ids: 'all' };
  const colon = /^[ \t]*:[ \t]*/.exec(rest);
  if (!colon) {
    return {
      kind: 'error',
      message: 'После «# nolint» допустимы только «:» со списком правил или конец строки',
    };
  }
  const list = rest.slice(colon[0].length).replace(/[ \t]+$/, '');
  if (!list) {
    return { kind: 'error', message: 'Пустой список правил после «:» в директиве nolint' };
  }
  const ids = new Set<DiagnosticRuleId>();
  for (const rawPart of list.split(',')) {
    const id = rawPart.replace(/^[ \t]+|[ \t]+$/g, '');
    if (!id) {
      return { kind: 'error', message: 'Пустой ID правила в директиве nolint' };
    }
    if (/[ \t]/.test(id)) {
      return {
        kind: 'error',
        message: `Несколько ID правил без запятой в директиве nolint: «${id}»`,
      };
    }
    if (id === 'all') {
      return {
        kind: 'error',
        message:
          '«all» не является ID правила: для подавления всех правил используйте «# nolint»',
      };
    }
    if (id === 'nolint-directive') {
      return {
        kind: 'error',
        message: 'Правило «nolint-directive» нельзя подавить директивой nolint',
      };
    }
    if (!knownRules.has(id as DiagnosticRuleId)) {
      return { kind: 'error', message: `Неизвестное правило «${id}» в директиве nolint` };
    }
    ids.add(id as DiagnosticRuleId);
  }
  return { kind: 'ok', ids };
}

function isInsideRemOrString(file: IndexedFile, offset: number): boolean {
  for (const call of file.parse.symbols.calls) {
    if (call.isRem && call.range.start < offset && offset < call.range.end) return true;
  }
  for (const occurrence of file.parse.symbols.variables) {
    if (occurrence.range.start < offset && offset < occurrence.range.end) return true;
  }
  return false;
}

function collectAllowedZones(file: IndexedFile, lines: TextLine[]): Map<number, AllowedZone> {
  const parsed = file.parse;
  const allowed = new Map<number, AllowedZone>();
  const classes = parsed.symbols.classes;
  for (let classIndex = 0; classIndex < classes.length; classIndex++) {
    const decl = classes[classIndex]!;
    const nextClass = classes[classIndex + 1];
    const nameLine = lineIndexContaining(lines, decl.nameRange.start);
    const nextClassLine = nextClass
      ? lineIndexContaining(lines, nextClass.range.start)
      : lines.length;
    const nextClassOffset = nextClass ? nextClass.range.start : file.text.length;
    let firstMethodLine = lines.length;
    const ranges: Range[] = [{ start: decl.range.start, end: decl.range.end }];
    for (const method of parsed.symbols.methods) {
      if (method.implicitMain || method.className !== decl.name) continue;
      if (method.range.start < decl.range.start || method.range.start >= nextClassOffset) {
        continue;
      }
      const methodLine = lineIndexContaining(lines, method.range.start);
      if (methodLine >= 0 && methodLine < firstMethodLine) firstMethodLine = methodLine;
      ranges.push({ start: method.range.start, end: method.range.end });
    }
    const headerEnd = Math.min(nextClassLine, firstMethodLine);
    const zone: AllowedZone = { ranges };
    for (let index = nameLine + 1; index < headerEnd; index++) {
      allowed.set(index, zone);
    }
  }

  for (const method of parsed.symbols.methods) {
    if (method.implicitMain) continue;
    const signatureLine = lineIndexContaining(lines, method.range.start);
    if (signatureLine < 0) continue;
    const firstCodeLine = firstCodeLineIndex(lines, signatureLine + 1);
    let lastDocLine = signatureLine;
    for (let index = signatureLine + 1; index < firstCodeLine; index++) {
      if (lines[index]!.content.startsWith('##')) lastDocLine = index;
    }
    const zone: AllowedZone = {
      ranges: [{ start: method.range.start, end: method.range.end }],
    };
    for (let index = lastDocLine + 1; index < firstCodeLine; index++) {
      allowed.set(index, zone);
    }
  }

  if (classes.length === 0 && (parsed.isTemplate || !parsed.hasExplicitMethods)) {
    const firstCodeLine = firstCodeLineIndex(lines, 0);
    const zone: AllowedZone = {
      ranges: [{ start: 0, end: file.text.length }],
    };
    for (let index = 0; index < firstCodeLine; index++) {
      if (!allowed.has(index)) allowed.set(index, zone);
    }
  }

  return allowed;
}

export function analyzeNolint(
  file: IndexedFile,
  suppressibleRules: readonly DiagnosticRuleId[],
): NolintAnalysis {
  const lines = splitTextLines(file.text);
  const knownRules = new Set(suppressibleRules);
  const allowed = collectAllowedZones(file, lines);
  const parsed = file.parse;

  const commentStarts = new Set<number>();
  for (const token of parsed.tokens) {
    if (token.kind === 'comment' && token.role === 'line') {
      commentStarts.add(token.start);
    }
  }

  const diagnostics: NolintDiagnostic[] = [];
  const scopes: ScopeRange[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const rest = nolintDirectiveRest(line.content);
    if (rest === undefined) continue;
    if (!commentStarts.has(line.start)) continue;
    if (isInsideRemOrString(file, line.start)) continue;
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
    const parsedState = parseDirectiveRest(rest, knownRules);
    if (parsedState.kind === 'error') {
      diagnostics.push({ range: lineRange, message: parsedState.message });
      continue;
    }
    scopes.push({
      ranges: zone.ranges,
      ids: parsedState.ids,
    });
  }

  return {
    diagnostics,
    isSuppressed(rule: DiagnosticRuleId, offset: number): boolean {
      if (rule === 'nolint-directive') return false;
      for (const scope of scopes) {
        if (scope.ids !== 'all' && !scope.ids.has(rule)) continue;
        for (const range of scope.ranges) {
          if (offset >= range.start && offset < range.end) return true;
        }
      }
      return false;
    },
  };
}
