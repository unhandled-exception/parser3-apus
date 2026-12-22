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

export type NolintZoneKind = 'method' | 'class' | 'file';

interface ZoneBase {
  ranges: Range[];
  lineStart: number;
  lineEnd: number;
}

interface ClassZone extends ZoneBase {
  kind: 'class';
  nameLine: number;
  headerEnd: number;
}

interface MethodZone extends ZoneBase {
  kind: 'method';
  signatureLine: number;
  lastDocLine: number;
  firstCodeLine: number;
}

interface FileZone extends ZoneBase {
  kind: 'file';
  firstCodeLine: number;
}

type NolintZone = ClassZone | MethodZone | FileZone;

export interface NolintQuickFixInsertion {
  zone: NolintZoneKind;
  range: Range;
  newText: string;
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
    return { kind: 'error', message: 'Пустой список правил после «:» в директиве nolint' };
  }
  const ids = new Set<DiagnosticRuleId>();
  for (const rawPart of list.split(',')) {
    const id = rawPart.replace(/^[ \t]+|[ \t]+$/g, '');
    if (!id) {
      return { kind: 'error', message: 'Пустой ID правила в директиве nolint' };
    }
    if (/[ \t]/.test(id)) {
      return {
        kind: 'error',
        message: `Несколько ID правил без запятой в директиве nolint: «${id}»`,
      };
    }
    if (id === 'all') {
      return {
        kind: 'error',
        message:
          '«all» — не ID правила: чтобы подавить все правила, используйте «# nolint»',
      };
    }
    if (id === 'nolint-directive') {
      return {
        kind: 'error',
        message: 'Правило «nolint-directive» нельзя подавить директивой nolint',
      };
    }
    if (!knownRules.has(id as DiagnosticRuleId)) {
      return { kind: 'error', message: `Неизвестное правило «${id}» в директиве nolint` };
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

function collectAllowedZones(
  file: IndexedFile,
  lines: TextLine[],
): { zones: NolintZone[]; allowed: Map<number, NolintZone> } {
  const parsed = file.parse;
  const zones: NolintZone[] = [];
  const allowed = new Map<number, NolintZone>();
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
    const zone: ClassZone = {
      kind: 'class',
      ranges,
      nameLine,
      headerEnd,
      lineStart: nameLine + 1,
      lineEnd: headerEnd,
    };
    zones.push(zone);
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
    const zone: MethodZone = {
      kind: 'method',
      ranges: [{ start: method.range.start, end: method.range.end }],
      signatureLine,
      lastDocLine,
      firstCodeLine,
      lineStart: lastDocLine + 1,
      lineEnd: firstCodeLine,
    };
    zones.push(zone);
    for (let index = lastDocLine + 1; index < firstCodeLine; index++) {
      allowed.set(index, zone);
    }
  }

  if (classes.length === 0 && (parsed.isTemplate || !parsed.hasExplicitMethods)) {
    const firstCodeLine = firstCodeLineIndex(lines, 0);
    const zone: FileZone = {
      kind: 'file',
      ranges: [{ start: 0, end: file.text.length }],
      firstCodeLine,
      lineStart: 0,
      lineEnd: firstCodeLine,
    };
    zones.push(zone);
    for (let index = 0; index < firstCodeLine; index++) {
      if (!allowed.has(index)) allowed.set(index, zone);
    }
  }

  return { zones, allowed };
}

function lineCommentStarts(file: IndexedFile): Set<number> {
  const starts = new Set<number>();
  for (const token of file.parse.tokens) {
    if (token.kind === 'comment' && token.role === 'line') {
      starts.add(token.start);
    }
  }
  return starts;
}

function directiveRestAt(
  file: IndexedFile,
  line: TextLine,
  commentStarts: ReadonlySet<number>,
): string | undefined {
  const rest = nolintDirectiveRest(line.content);
  if (rest === undefined) return undefined;
  if (!commentStarts.has(line.start)) return undefined;
  if (isInsideRemOrString(file, line.start)) return undefined;
  return rest;
}

export function analyzeNolint(
  file: IndexedFile,
  suppressibleRules: readonly DiagnosticRuleId[],
): NolintAnalysis {
  const lines = splitTextLines(file.text);
  const knownRules = new Set(suppressibleRules);
  const { allowed } = collectAllowedZones(file, lines);
  const commentStarts = lineCommentStarts(file);

  const diagnostics: NolintDiagnostic[] = [];
  const scopes: ScopeRange[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const rest = directiveRestAt(file, line, commentStarts);
    if (rest === undefined) continue;
    const lineRange: Range = {
      start: line.start,
      end: line.start + line.content.length,
    };
    const zone = allowed.get(index);
    if (!zone) {
      diagnostics.push({
        range: lineRange,
        message:
          'Директива nolint не действует: она должна находиться в заголовке класса, ведущей зоне метода или начале файла до первой строки кода',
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

const NOLINT_ZONE_ORDER: Record<NolintZoneKind, number> = {
  method: 0,
  class: 1,
  file: 2,
};

function insertAfterLine(
  file: IndexedFile,
  lines: TextLine[],
  lineIndex: number,
  directive: string,
  newline: string,
): { range: Range; newText: string } {
  const line = lines[lineIndex];
  if (!line) {
    const offset = file.text.length;
    return { range: { start: offset, end: offset }, newText: `${directive}${newline}` };
  }
  if (line.end > line.start && file.text[line.end - 1] === '\n') {
    return {
      range: { start: line.end, end: line.end },
      newText: `${directive}${newline}`,
    };
  }
  return {
    range: { start: line.end, end: line.end },
    newText: `${newline}${directive}`,
  };
}

export function getNolintQuickFixInsertions(
  file: IndexedFile,
  rule: DiagnosticRuleId,
  offset: number,
  knownRules: readonly DiagnosticRuleId[],
): NolintQuickFixInsertion[] {
  const lines = splitTextLines(file.text);
  const { zones } = collectAllowedZones(file, lines);
  const known = new Set(knownRules);
  const commentStarts = lineCommentStarts(file);
  const newline = file.text.includes('\r\n') ? '\r\n' : '\n';
  const directive = `# nolint: ${rule}`;
  const containing = zones
    .filter((zone) =>
      zone.ranges.some((range) => offset >= range.start && offset < range.end),
    )
    .sort((a, b) => NOLINT_ZONE_ORDER[a.kind] - NOLINT_ZONE_ORDER[b.kind]);

  const insertions: NolintQuickFixInsertion[] = [];
  for (const zone of containing) {
    if (rule === 'method-doc-marker' && zone.kind === 'method') continue;
    let lastValid:
      | { line: TextLine; ids: Set<DiagnosticRuleId> }
      | undefined;
    let hasAllDirective = false;
    for (let index = zone.lineStart; index < zone.lineEnd; index++) {
      const line = lines[index]!;
      const rest = directiveRestAt(file, line, commentStarts);
      if (rest === undefined) continue;
      const parsed = parseDirectiveRest(rest, known);
      if (parsed.kind !== 'ok') continue;
      if (parsed.ids === 'all') {
        hasAllDirective = true;
        continue;
      }
      lastValid = { line, ids: parsed.ids };
    }
    if (hasAllDirective) continue;
    if (lastValid) {
      if (lastValid.ids.has(rule)) continue;
      const trimmed = lastValid.line.content.replace(/[ \t]+$/, '');
      const insertOffset = lastValid.line.start + trimmed.length;
      insertions.push({
        zone: zone.kind,
        range: { start: insertOffset, end: insertOffset },
        newText: `, ${rule}`,
      });
      continue;
    }

    if (zone.kind === 'method') {
      let anchorIndex = zone.lastDocLine;
      for (let index = zone.lastDocLine + 1; index < zone.firstCodeLine; index++) {
        if (directiveRestAt(file, lines[index]!, commentStarts) !== undefined) {
          anchorIndex = index;
        }
      }
      insertions.push({
        zone: zone.kind,
        ...insertAfterLine(file, lines, anchorIndex, directive, newline),
      });
    } else if (zone.kind === 'class') {
      let anchorIndex = zone.nameLine;
      for (let index = zone.nameLine + 1; index < zone.headerEnd; index++) {
        if (lines[index]!.content.trim() !== '') anchorIndex = index;
      }
      insertions.push({
        zone: zone.kind,
        ...insertAfterLine(file, lines, anchorIndex, directive, newline),
      });
    } else {
      const line = lines[zone.firstCodeLine];
      if (line) {
        insertions.push({
          zone: zone.kind,
          range: { start: line.start, end: line.start },
          newText: `${directive}${newline}`,
        });
      } else {
        const offsetAtEnd = file.text.length;
        const newText =
          file.text.length > 0 && !file.text.endsWith('\n')
            ? `${newline}${directive}${newline}`
            : `${directive}${newline}`;
        insertions.push({
          zone: zone.kind,
          range: { start: offsetAtEnd, end: offsetAtEnd },
          newText,
        });
      }
    }
  }
  return insertions;
}
