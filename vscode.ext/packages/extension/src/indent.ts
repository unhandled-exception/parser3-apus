export type IndentMode = 'indent' | 'outdent';

// Декоративные линейки комментариев: # + 3+ одинаковых знака + хвостовые пробелы.
const DECORATIVE_COMMENT = /^#[ \t]*([#\-=_*~+])\1{2,}[ \t]*$/;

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
 * Строки, начинающиеся с '#', сохраняют маркер комментария в колонке 0;
 * меняется только отступ после '# ' / '## ' (или после маркера, если пробела
 * нет). Спецкомментарии '#@...' и декоративные линейки не трогаются.
 */
export function applyCommentAwareIndent(
  lines: string[],
  mode: IndentMode,
  tabSize: number,
  insertSpaces: boolean,
): string[] {
  const unit = indentUnit(tabSize, insertSpaces);
  return lines.map((line) => {
    if (line.startsWith('#@') || DECORATIVE_COMMENT.test(line)) {
      return line;
    }
    if (line.startsWith('##')) {
      let markerEnd = 0;
      while (line[markerEnd] === '#') markerEnd++;
      const marker = line.slice(0, markerEnd);
      const rest = line.slice(markerEnd);
      if (rest.trim() === '') return line;
      if (rest.startsWith(' ')) {
        return marker + ' ' + adjustNormal(rest.slice(1), mode, tabSize, insertSpaces);
      }
      return marker + adjustNormal(rest, mode, tabSize, insertSpaces);
    }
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
