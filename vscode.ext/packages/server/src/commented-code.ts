import { ParseResult, Range } from '@parser3-apus/parser';
import { splitTextLines, TextLine } from './doc-comments';
import { isCommentedCodeBlockMarkerLine } from './nolint-line';
import type { IndexedFile } from './project';

export interface CommentedCodeBlock {
  range: Range;
  suppressed: boolean;
  matchesHeuristic: boolean;
}

export interface CommentedCodeDiagnosticItem {
  range: Range;
  message: string;
}

export const COMMENTED_CODE_MESSAGE =
  'Блок закомментированного кода; удалите его или пометьте «# nolint: commented-code», если он нужен намеренно';

interface CommentLine {
  line: TextLine;
  lineIndex: number;
  stripped: string;
  isMarker: boolean;
}

interface CommentedCodeAnalysis {
  blocks: CommentedCodeBlock[];
  markerLineIndexes: ReadonlySet<number>;
}

const ANCHOR_PATTERNS: readonly RegExp[] = [
  /\^[A-Za-z_\u0080-\uFFFF][-A-Za-z0-9_\u0080-\uFFFF/:.]*[\[({]/,
  /\$\{?[A-Za-z_\u0080-\uFFFF][-A-Za-z0-9_\u0080-\uFFFF]*\}?[\[(]/,
  /\$\.[A-Za-z_\u0080-\uFFFF][-A-Za-z0-9_\u0080-\uFFFF]*\[/,
  /\$[A-Za-z_\u0080-\uFFFF][-A-Za-z0-9_\u0080-\uFFFF]*(?:\.[A-Za-z_\u0080-\uFFFF][-A-Za-z0-9_\u0080-\uFFFF]*)+[\[(]/,
  /@(?:static:)?[A-Za-z_\u0080-\uFFFF][-A-Za-z0-9_\u0080-\uFFFF:]*\[/,
  /\^(?:if|foreach|for|while|switch|try|return|throw|break|continue)(?![A-Za-z0-9_\u0080-\uFFFF-])/,
];
const STRUCTURAL_CODE_RE = /^[{}\])]+$/;

const analysisByParse = new WeakMap<ParseResult, CommentedCodeAnalysis>();

function stripComment(content: string): string {
  let stripped = content.slice(1);
  if (stripped.startsWith(' ') || stripped.startsWith('\t')) {
    stripped = stripped.slice(1);
  }
  return stripped;
}

function hasAnchor(stripped: string): boolean {
  return ANCHOR_PATTERNS.some((pattern) => pattern.test(stripped));
}

function buildBlock(lines: CommentLine[]): CommentedCodeBlock {
  let anchors = 0;
  let structural = 0;
  let prose = 0;
  for (const line of lines) {
    if (line.stripped.trim() === '') continue;
    if (hasAnchor(line.stripped)) anchors++;
    else if (STRUCTURAL_CODE_RE.test(line.stripped.trim())) structural++;
    else prose++;
  }
  const codeLikeLines = anchors + structural;
  const total = codeLikeLines + prose;
  const matchesHeuristic =
    anchors >= 1 &&
    codeLikeLines >= 2 &&
    total > 0 &&
    codeLikeLines / total >= 0.5;
  const first = lines[0]!.line;
  const last = lines[lines.length - 1]!.line;
  return {
    range: { start: first.start, end: last.start + last.content.length },
    suppressed: false,
    matchesHeuristic,
  };
}

type SegmentItem =
  | { kind: 'run'; runIndex: number }
  | { kind: 'markers'; markers: CommentLine[] };

function processSegment(
  segment: CommentLine[],
  blocks: CommentedCodeBlock[],
  markerLineIndexes: Set<number>,
): void {
  const runs: CommentedCodeBlock[] = [];
  const items: SegmentItem[] = [];
  let index = 0;
  while (index < segment.length) {
    if (segment[index]!.isMarker) {
      const markers: CommentLine[] = [];
      while (index < segment.length && segment[index]!.isMarker) {
        markers.push(segment[index]!);
        index++;
      }
      items.push({ kind: 'markers', markers });
      continue;
    }
    const lines: CommentLine[] = [];
    while (index < segment.length && !segment[index]!.isMarker) {
      lines.push(segment[index]!);
      index++;
    }
    const runIndex = runs.length;
    runs.push(buildBlock(lines));
    items.push({ kind: 'run', runIndex });
  }
  for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
    const item = items[itemIndex]!;
    if (item.kind !== 'markers') continue;
    const previous = items[itemIndex - 1];
    const next = items[itemIndex + 1];
    const previousRun = previous?.kind === 'run' ? previous.runIndex : null;
    const nextRun = next?.kind === 'run' ? next.runIndex : null;
    if (item.markers.length >= 2) {
      if (previousRun === null && nextRun === null) continue;
      if (previousRun !== null) runs[previousRun]!.suppressed = true;
      if (nextRun !== null) runs[nextRun]!.suppressed = true;
      for (const marker of item.markers) markerLineIndexes.add(marker.lineIndex);
      continue;
    }
    let target: number | null;
    if (previousRun !== null && nextRun !== null) {
      const previousCode = runs[previousRun]!.matchesHeuristic;
      const nextCode = runs[nextRun]!.matchesHeuristic;
      target = !previousCode && nextCode ? nextRun : previousRun;
    } else {
      target = previousRun ?? nextRun;
    }
    if (target === null) continue;
    runs[target]!.suppressed = true;
    for (const marker of item.markers) markerLineIndexes.add(marker.lineIndex);
  }
  blocks.push(...runs);
}

export function analyzeCommentedCode(file: IndexedFile): CommentedCodeAnalysis {
  const cached = analysisByParse.get(file.parse);
  if (cached) return cached;
  const lines = splitTextLines(file.text);
  const lineIndexByStart = new Map<number, number>();
  for (let index = 0; index < lines.length; index++) {
    lineIndexByStart.set(lines[index]!.start, index);
  }
  const remRanges = file.parse.symbols.calls
    .filter((call) => call.isRem)
    .map((call) => call.range);
  const lineCommentIndexes = new Set<number>();
  for (const token of file.parse.tokens) {
    if (token.kind !== 'comment' || token.role !== 'line') continue;
    const lineIndex = lineIndexByStart.get(token.start);
    if (lineIndex === undefined) continue;
    const line = lines[lineIndex]!;
    if (
      !line.content.startsWith('#') ||
      line.content.startsWith('##') ||
      line.content.startsWith('#@')
    ) {
      continue;
    }
    if (
      remRanges.some(
        (range) => token.start >= range.start && token.start < range.end,
      )
    ) {
      continue;
    }
    lineCommentIndexes.add(lineIndex);
  }

  const blocks: CommentedCodeBlock[] = [];
  const markerLineIndexes = new Set<number>();
  let segment: CommentLine[] = [];
  const flush = (): void => {
    if (segment.length > 0) {
      processSegment(segment, blocks, markerLineIndexes);
      segment = [];
    }
  };
  for (let index = 0; index < lines.length; index++) {
    if (!lineCommentIndexes.has(index)) {
      flush();
      continue;
    }
    const line = lines[index]!;
    const content = line.content;
    segment.push({
      line,
      lineIndex: index,
      stripped: stripComment(content),
      isMarker: isCommentedCodeBlockMarkerLine(content),
    });
  }
  flush();
  const analysis: CommentedCodeAnalysis = { blocks, markerLineIndexes };
  analysisByParse.set(file.parse, analysis);
  return analysis;
}

export function commentedCodeDiagnostics(
  file: IndexedFile,
): CommentedCodeDiagnosticItem[] {
  return analyzeCommentedCode(file)
    .blocks.filter((block) => block.matchesHeuristic)
    .map((block) => ({ range: block.range, message: COMMENTED_CODE_MESSAGE }));
}

export function commentedCodeMarkerInsertion(
  file: IndexedFile,
  range: Range,
): { offset: number; newText: string } | undefined {
  const block = analyzeCommentedCode(file).blocks.find(
    (candidate) =>
      range.start >= candidate.range.start && range.start < candidate.range.end,
  );
  if (!block) return undefined;
  const newline = file.text.includes('\r\n') ? '\r\n' : '\n';
  return {
    offset: block.range.start,
    newText: `# nolint: commented-code${newline}`,
  };
}
