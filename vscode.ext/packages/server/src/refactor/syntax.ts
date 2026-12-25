import { MethodDeclaration } from '@parser3-apus/parser';
import type { WorkspaceEdit } from 'vscode-languageserver/node';
import { IndexedFile, ProjectIndex } from '../project';
import type { RawEdit } from '../text-edits';
export type { RawEdit } from '../text-edits';

export type RefactorResult =
  | { edit: WorkspaceEdit; notice?: string }
  | { error: string };

export interface TextSpan {
  start: number;
  end: number;
}

export interface CodeBlock extends TextSpan {
  contentStart: number;
  contentEnd: number;
  root: boolean;
}

export interface Statement extends TextSpan {
  lineStart: number;
  indent: string;
}

export interface BracketGroup extends TextSpan {
  contentStart: number;
  contentEnd: number;
  open: string;
}

export interface MethodBody {
  method: MethodDeclaration;
  bodyStart: number;
  bodyEnd: number;
  lineEnding: string;
  opaque: TextSpan[];
  blocks: CodeBlock[];
}

const OPAQUE_TOKEN_KINDS = new Set([
  'comment',
  'string',
  'html-comment',
  'html-script',
  'html-style',
  'escape',
]);

export function lineStartAt(text: string, offset: number): number {
  return text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
}

export function lineEndAt(text: string, offset: number): number {
  const end = text.indexOf('\n', offset);
  return end < 0 ? text.length : end;
}

export function lineIndentAt(text: string, offset: number): string {
  const start = lineStartAt(text, offset);
  const match = /^[ \t]*/.exec(text.slice(start));
  return match?.[0] ?? '';
}

export function lineEndingFor(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function trimSpan(text: string, start: number, end: number): TextSpan | undefined {
  let left = start;
  let right = end;
  while (left < right && /\s/.test(text[left]!)) left++;
  while (right > left && /\s/.test(text[right - 1]!)) right--;
  return right > left ? { start: left, end: right } : undefined;
}

export function opaqueRanges(
  file: IndexedFile,
  start: number,
  end: number,
): TextSpan[] {
  const ranges: TextSpan[] = [];
  for (const token of file.parse.tokens) {
    if (token.end <= start || token.start >= end) continue;
    if (!OPAQUE_TOKEN_KINDS.has(token.kind)) continue;
    let tokenEnd = Math.min(token.end, end);
    const tokenStart = Math.max(token.start, start);
    if (token.kind === 'comment' && file.text[tokenEnd - 1] === '\n') {
      tokenEnd--;
    }
    if (tokenEnd > tokenStart) ranges.push({ start: tokenStart, end: tokenEnd });
  }
  ranges.sort((a, b) => a.start - b.start);
  const merged: TextSpan[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

export function forEachCodeChar(
  text: string,
  start: number,
  end: number,
  opaque: TextSpan[],
  visit: (offset: number, ch: string) => void,
): void {
  let opaqueIndex = 0;
  while (opaqueIndex < opaque.length && opaque[opaqueIndex]!.end <= start) {
    opaqueIndex++;
  }
  let offset = start;
  while (offset < end) {
    const skip = opaque[opaqueIndex];
    if (skip && offset >= skip.start && offset < skip.end) {
      offset = Math.min(skip.end, end);
      continue;
    }
    if (skip && skip.start === offset) {
      offset = Math.min(skip.end, end);
      opaqueIndex++;
      continue;
    }
    if (skip && offset > skip.start) {
      opaqueIndex++;
      continue;
    }
    visit(offset, text[offset]!);
    offset++;
  }
}

function collectBlocks(
  file: IndexedFile,
  bodyStart: number,
  bodyEnd: number,
  opaque: TextSpan[],
): CodeBlock[] {
  const root: CodeBlock = {
    start: bodyStart,
    end: bodyEnd,
    contentStart: bodyStart,
    contentEnd: bodyEnd,
    root: true,
  };
  const blocks: CodeBlock[] = [root];
  const stack: Array<{ open: number }> = [];
  forEachCodeChar(file.text, bodyStart, bodyEnd, opaque, (offset, ch) => {
    if (ch === '{') {
      stack.push({ open: offset });
    } else if (ch === '}' && stack.length > 0) {
      const entry = stack.pop()!;
      const block: CodeBlock = {
        start: entry.open,
        end: offset + 1,
        contentStart: entry.open + 1,
        contentEnd: offset,
        root: false,
      };
      blocks.push(block);
    }
  });
  blocks.sort((a, b) => a.contentStart - b.contentStart || b.contentEnd - a.contentEnd);
  return blocks;
}

export function methodBodyAt(
  file: IndexedFile,
  method: MethodDeclaration,
): MethodBody | undefined {
  const headerEnd = lineEndAt(file.text, method.range.start);
  if (headerEnd >= method.range.end) return undefined;
  const bodyStart = headerEnd + (file.text[headerEnd] === '\n' ? 1 : 0);
  const bodyEnd = method.range.end;
  if (bodyStart > bodyEnd) return undefined;
  const opaque = opaqueRanges(file, bodyStart, bodyEnd);
  const blocks = collectBlocks(file, bodyStart, bodyEnd, opaque);
  return {
    method,
    bodyStart,
    bodyEnd,
    lineEnding: lineEndingFor(file.text),
    opaque,
    blocks,
  };
}

export function findMethodBodyForSelection(
  file: IndexedFile,
  selection: TextSpan,
): MethodBody | { error: string } {
  if (file.parse.isTemplate || !file.path.toLowerCase().endsWith('.p')) {
    return { error: 'Рефакторинг доступен только для методов в .p-файлах' };
  }
  if (selection.end <= selection.start) {
    return { error: 'Выделите фрагмент кода' };
  }
  const method = file.parse.symbols.methods.find(
    (candidate) =>
      candidate.className !== 'MAIN' &&
      !candidate.implicitMain &&
      candidate.range.start <= selection.start &&
      selection.end <= candidate.range.end,
  );
  if (!method) {
    return { error: 'Выделение должно находиться внутри метода класса' };
  }
  const body = methodBodyAt(file, method);
  if (!body) {
    return { error: 'У метода нет тела' };
  }
  if (selection.start < body.bodyStart || selection.end > body.bodyEnd) {
    return { error: 'Выделение должно находиться в теле метода' };
  }
  return body;
}

export function findInnermostBlock(
  body: MethodBody,
  selection: TextSpan,
): CodeBlock {
  let best: CodeBlock | undefined;
  for (const block of body.blocks) {
    if (block.root) continue;
    if (
      block.contentStart <= selection.start &&
      selection.end <= block.contentEnd &&
      (!best || block.contentEnd - block.contentStart < best.contentEnd - best.contentStart)
    ) {
      best = block;
    }
  }
  return best ?? body.blocks[0]!;
}

export function statementsInBlock(
  file: IndexedFile,
  body: MethodBody,
  block: CodeBlock,
): Statement[] {
  const text = file.text;
  const statements: Statement[] = [];
  let statementStart: number | undefined;
  let lastCodeEnd: number | undefined;
  let squareDepth = 0;
  let roundDepth = 0;
  let curlyDepth = 0;

  const finish = (): void => {
    if (statementStart !== undefined && lastCodeEnd !== undefined && lastCodeEnd > statementStart) {
      const start = statementStart;
      const end = lastCodeEnd;
      const lineStart = lineStartAt(text, start);
      statements.push({
        start,
        end,
        lineStart,
        indent: lineIndentAt(text, start),
      });
    }
    statementStart = undefined;
    lastCodeEnd = undefined;
    squareDepth = 0;
    roundDepth = 0;
    curlyDepth = 0;
  };

  forEachCodeChar(text, block.contentStart, block.contentEnd, body.opaque, (offset, ch) => {
    if (ch === '[') squareDepth++;
    else if (ch === ']') squareDepth = Math.max(0, squareDepth - 1);
    else if (ch === '(') roundDepth++;
    else if (ch === ')') roundDepth = Math.max(0, roundDepth - 1);
    else if (ch === '{') curlyDepth++;
    else if (ch === '}') curlyDepth = Math.max(0, curlyDepth - 1);

    if (
      (ch === '\n' || ch === '\r') &&
      squareDepth === 0 &&
      roundDepth === 0 &&
      curlyDepth === 0
    ) {
      finish();
      return;
    }
    if (/\s/.test(ch)) return;
    if (statementStart === undefined) statementStart = offset;
    lastCodeEnd = offset + 1;
  });
  finish();
  return statements;
}

export function overlappingStatements(
  file: IndexedFile,
  body: MethodBody,
  block: CodeBlock,
  selection: TextSpan,
): Statement[] {
  return statementsInBlock(file, body, block).filter(
    (statement) => statement.start < selection.end && statement.end > selection.start,
  );
}

export function collectGroups(
  file: IndexedFile,
  start: number,
  end: number,
  opaque: TextSpan[],
): BracketGroup[] {
  const groups: BracketGroup[] = [];
  const stack: Array<{ open: string; offset: number }> = [];
  forEachCodeChar(file.text, start, end, opaque, (offset, ch) => {
    if (ch === '[' || ch === '(' || ch === '{') {
      stack.push({ open: ch, offset });
      return;
    }
    if (ch !== ']' && ch !== ')' && ch !== '}') return;
    const expectedOpen = ch === ']' ? '[' : ch === ')' ? '(' : '{';
    const top = stack[stack.length - 1];
    if (!top || top.open !== expectedOpen) return;
    stack.pop();
    groups.push({
      start: top.offset,
      end: offset + 1,
      contentStart: top.offset + 1,
      contentEnd: offset,
      open: top.open,
    });
  });
  groups.sort(
    (a, b) =>
      a.contentEnd - a.contentStart - (b.contentEnd - b.contentStart) ||
      a.start - b.start,
  );
  return groups;
}

export function classHasLocalsOption(
  project: ProjectIndex,
  className: string,
): boolean {
  return project
    .findClassDeclarations(className)
    .some((declaration) => declaration.decl.options.includes('locals'));
}

export function methodLocalHeaderEdit(
  file: IndexedFile,
  method: MethodDeclaration,
  name: string,
  classAllVarsLocal: boolean,
): RawEdit | undefined {
  if (classAllVarsLocal) return undefined;
  const text = file.text;
  if (method.localsRange) {
    const existing = text.slice(method.localsRange.start, method.localsRange.end);
    const trimmedEnd = existing.replace(/\s+$/, '');
    const separator = trimmedEnd.length === 0 || trimmedEnd.endsWith(';') ? '' : ';';
    return {
      file,
      range: { start: method.localsRange.end, end: method.localsRange.end },
      newText: `${separator}${name}`,
    };
  }
  if (method.parametersRange) {
    const insertAt = method.parametersRange.end + 1;
    return {
      file,
      range: { start: insertAt, end: insertAt },
      newText: `[${name}]`,
    };
  }
  return undefined;
}
