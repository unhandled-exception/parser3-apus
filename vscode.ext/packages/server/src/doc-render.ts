/**
 * Безопасный рендеринг `##`-документации в Markdown-ответах LSP.
 * Документация приходит из недоверенного workspace-кода, поэтому выводится
 * только как plain text внутри fenced-блока: изображения, ссылки, HTML и
 * команды не интерпретируются.
 */
function normalizeDocText(docs: string): string {
  return docs
    .replace(/\r\n?/g, '\n')
    .replace(
      // bidi/zero-width/control-символы: управление, невидимые метки направления.
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g,
      '',
    );
}

export function renderDocMarkdown(docs: string): string {
  const text = normalizeDocText(docs);
  let longestRun = 0;
  for (const match of text.matchAll(/`+/g)) {
    longestRun = Math.max(longestRun, match[0].length);
  }
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return `${fence}text\n${text}\n${fence}`;
}
