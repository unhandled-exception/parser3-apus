export type IndentMode = 'indent' | 'outdent';

export function indentUnit(tabSize: number, insertSpaces: boolean): string {
  return insertSpaces ? ' '.repeat(Math.max(1, tabSize)) : '\t';
}

function adjustNormal(rest: string, mode: IndentMode, tabSize: number, insertSpaces: boolean): string {
  if (mode === 'indent') {
    return indentUnit(tabSize, insertSpaces) + rest;
  }
  if (rest.startsWith('\t')) return rest.slice(1);
  let removed = 0;
  while (removed < tabSize && rest[removed] === ' ') removed++;
  return rest.slice(removed);
}

/**
 * Transform selected line texts for comment-aware indent/outdent.
 * Lines whose first character is '#' keep '#' in column 1; only indentation
 * after '# ' (or after '#' when there is no space) changes.
 */
export function applyCommentAwareIndent(
  lines: string[],
  mode: IndentMode,
  tabSize: number,
  insertSpaces: boolean,
): string[] {
  const unit = indentUnit(tabSize, insertSpaces);
  return lines.map((line) => {
    if (line.startsWith('# ')) {
      return '# ' + adjustNormal(line.slice(2), mode, tabSize, insertSpaces);
    }
    if (line === '#') {
      if (mode === 'indent') return '# ' + unit;
      return line;
    }
    if (line.startsWith('#')) {
      return '#' + adjustNormal(line.slice(1), mode, tabSize, insertSpaces);
    }
    return adjustNormal(line, mode, tabSize, insertSpaces);
  });
}
