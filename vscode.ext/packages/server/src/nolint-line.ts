const NOLINT_DIRECTIVE_LINE = /^#[ \t]*nolint(?:$|[ \t:])/;

/** Строка комментария Parser3, которая выглядит как директива nolint. */
export function isNolintDirectiveLine(content: string): boolean {
  return NOLINT_DIRECTIVE_LINE.test(content);
}
