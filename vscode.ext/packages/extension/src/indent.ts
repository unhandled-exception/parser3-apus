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
 * Преобразует тексты выбранных строк для comment-aware indent/outdent.
 * Строки, начинающиеся с '#', сохраняют '#' в колонке 0; меняется только
 * отступ после '# ' (или после '#', если пробела нет).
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
