const NOLINT_DIRECTIVE_LINE = /^(#[ \t]*nolint)(?:$|[ \t:])/;

function nolintDirectiveHead(content: string): string | undefined {
  return NOLINT_DIRECTIVE_LINE.exec(content)?.[1];
}

/** Строка комментария Parser3, которая выглядит как директива nolint. */
export function isNolintDirectiveLine(content: string): boolean {
  return nolintDirectiveHead(content) !== undefined;
}

/** Остаток строки после «# nolint», если строка выглядит как директива nolint. */
export function nolintDirectiveRest(content: string): string | undefined {
  const head = nolintDirectiveHead(content);
  return head === undefined ? undefined : content.slice(head.length);
}

/** Строка-маркер блочного подавления правила `commented-code`. */
export function isCommentedCodeBlockMarkerLine(content: string): boolean {
  const rest = nolintDirectiveRest(content);
  if (rest === undefined) return false;
  const colon = /^[ \t]*:[ \t]*/.exec(rest);
  if (!colon) return false;
  const list = rest.slice(colon[0].length).replace(/[ \t]+$/, '');
  return list === 'commented-code';
}
