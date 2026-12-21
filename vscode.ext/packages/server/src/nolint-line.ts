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
