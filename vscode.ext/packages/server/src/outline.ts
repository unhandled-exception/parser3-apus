import { offsetToPosition, ParseResult, Range } from '@parser3-apus/parser';
import { DocumentSymbol, Range as LspRange, SymbolKind } from 'vscode-languageserver/node';

function lspRange(text: string, range: Range): LspRange {
  return LspRange.create(
    offsetToPosition(text, range.start),
    offsetToPosition(text, range.end),
  );
}

export function getDocumentSymbols(parsed: ParseResult, text: string): DocumentSymbol[] {
  const classes = [...parsed.symbols.classes].sort((a, b) => a.range.start - b.range.start);
  const methods = parsed.symbols.methods
    .filter((method) => !method.implicitMain)
    .sort((a, b) => a.range.start - b.range.start);

  const groups = classes.map((decl, index) => ({
    decl,
    start: decl.range.start,
    end: index + 1 < classes.length ? classes[index + 1].range.start : Number.POSITIVE_INFINITY,
    rangeEnd: decl.range.end,
    children: [] as DocumentSymbol[],
  }));

  const topLevel: { start: number; symbol: DocumentSymbol }[] = [];
  for (const method of methods) {
    const symbol: DocumentSymbol = {
      name: method.name,
      kind: SymbolKind.Method,
      range: lspRange(text, method.range),
      selectionRange: lspRange(text, method.nameRange),
      ...(method.isStatic ? { detail: 'static' } : {}),
    };
    const owner = groups.find((group) => method.range.start >= group.start && method.range.start < group.end);
    if (owner) {
      owner.children.push(symbol);
      owner.rangeEnd = Math.max(owner.rangeEnd, method.range.end);
    } else {
      topLevel.push({ start: method.range.start, symbol });
    }
  }

  const entries: { start: number; symbol: DocumentSymbol }[] = groups.map((group) => ({
    start: group.decl.range.start,
    symbol: {
      name: group.decl.name,
      kind: SymbolKind.Class,
      range: lspRange(text, { start: group.decl.range.start, end: group.rangeEnd }),
      selectionRange: lspRange(text, group.decl.nameRange),
      children: group.children,
    },
  }));
  entries.push(...topLevel);
  entries.sort((a, b) => a.start - b.start);
  return entries.map((entry) => entry.symbol);
}
