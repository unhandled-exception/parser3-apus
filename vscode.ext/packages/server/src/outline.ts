import { offsetToPosition, ParseResult, Range } from '@parser3-apus/parser';
import { DocumentSymbol, Range as LspRange, SymbolKind } from 'vscode-languageserver/node';

interface Entry {
  start: number;
  symbol: DocumentSymbol;
}

function lspRange(text: string, range: Range): LspRange {
  return LspRange.create(
    offsetToPosition(text, range.start),
    offsetToPosition(text, range.end),
  );
}

function variableSymbol(
  text: string,
  name: string,
  detail: string,
  range: Range,
  nameRange: Range,
): DocumentSymbol {
  return {
    name,
    kind: SymbolKind.Variable,
    detail,
    range: lspRange(text, range),
    selectionRange: lspRange(text, nameRange),
  };
}

function propertySymbol(
  text: string,
  name: string,
  range: Range,
  nameRange: Range,
): DocumentSymbol {
  return {
    name,
    kind: SymbolKind.Property,
    detail: 'property',
    range: lspRange(text, range),
    selectionRange: lspRange(text, nameRange),
  };
}

function byStart(a: Entry, b: Entry): number {
  return a.start - b.start;
}

export function getDocumentSymbols(parsed: ParseResult, text: string): DocumentSymbol[] {
  const classes = [...parsed.symbols.classes].sort((a, b) => a.range.start - b.range.start);
  const methods = [...parsed.symbols.methods].sort((a, b) => a.range.start - b.range.start);

  const groups = classes.map((decl, index) => ({
    decl,
    start: decl.range.start,
    end: index + 1 < classes.length ? classes[index + 1].range.start : Number.POSITIVE_INFINITY,
    rangeEnd: decl.range.end,
    entries: [] as Entry[],
    properties: new Map<string, Entry>(),
  }));

  const topLevel: Entry[] = [];

  const addProperty = (
    properties: Map<string, Entry>,
    name: string,
    range: Range,
    nameRange: Range,
    entries?: Entry[],
  ): void => {
    if (properties.has(name)) return;
    const entry = {
      start: range.start,
      symbol: propertySymbol(text, name, range, nameRange),
    };
    properties.set(name, entry);
    entries?.push(entry);
  };

  for (const method of methods) {
    const entries: Entry[] = [];
    const localNames = new Set<string>();

    for (const parameter of method.parameters) {
      if (localNames.has(parameter.name)) continue;
      entries.push({
        start: parameter.range.start,
        symbol: variableSymbol(
          text,
          parameter.name,
          'parameter',
          parameter.range,
          parameter.nameRange,
        ),
      });
      localNames.add(parameter.name);
    }
    for (const local of method.locals) {
      if (localNames.has(local.name)) continue;
      entries.push({
        start: local.range.start,
        symbol: variableSymbol(text, local.name, 'local', local.range, local.nameRange),
      });
      localNames.add(local.name);
    }
    let resultAdded = false;
    if (method.explicitResult && method.explicitResultRange) {
      resultAdded = true;
      entries.push({
        start: method.explicitResultRange.start,
        symbol: variableSymbol(
          text,
          'result',
          'result',
          method.explicitResultRange,
          method.explicitResultRange,
        ),
      });
    }

    const owner = method.implicitMain
      ? undefined
      : groups.find(
          (group) => method.range.start >= group.start && method.range.start < group.end,
        );
    const methodProperties = new Map<string, Entry>();

    for (const occurrence of parsed.symbols.variables) {
      if (occurrence.kind !== 'write') continue;
      if (
        occurrence.range.start < method.range.start ||
        occurrence.range.start >= method.range.end
      ) {
        continue;
      }
      if (occurrence.name === 'result' && occurrence.propertyChain.length === 0) {
        if (!resultAdded) {
          resultAdded = true;
          entries.push({
            start: occurrence.range.start,
            symbol: variableSymbol(
              text,
              'result',
              'result',
              occurrence.range,
              occurrence.nameRange,
            ),
          });
        }
        continue;
      }
      if (occurrence.name === 'self' && occurrence.propertyChain.length > 0) {
        const name = occurrence.propertyChain[0];
        const nameRange = occurrence.propertyNameRanges[0] ?? occurrence.nameRange;
        if (owner) {
          addProperty(owner.properties, name, occurrence.range, nameRange);
        } else {
          addProperty(methodProperties, name, occurrence.range, nameRange, entries);
        }
        continue;
      }
      if (occurrence.propertyChain.length > 0 || occurrence.name === 'self') continue;

      const name = occurrence.name;
      if (method.allVarsLocal || localNames.has(name)) {
        if (!localNames.has(name)) {
          localNames.add(name);
          entries.push({
            start: occurrence.range.start,
            symbol: variableSymbol(
              text,
              name,
              'variable',
              occurrence.range,
              occurrence.nameRange,
            ),
          });
        }
      } else if (owner) {
        addProperty(owner.properties, name, occurrence.range, occurrence.nameRange);
      } else {
        addProperty(methodProperties, name, occurrence.range, occurrence.nameRange, entries);
      }
    }

    entries.sort(byStart);
    const symbol: DocumentSymbol = {
      name: method.name,
      kind: SymbolKind.Method,
      range: lspRange(text, method.range),
      selectionRange: lspRange(text, method.nameRange),
      ...(method.isStatic ? { detail: 'static' } : {}),
      children: entries.map((entry) => entry.symbol),
    };
    if (owner) {
      owner.entries.push({ start: method.range.start, symbol });
      owner.rangeEnd = Math.max(owner.rangeEnd, method.range.end);
    } else {
      topLevel.push({ start: method.range.start, symbol });
    }
  }

  const entries: Entry[] = groups.map((group) => {
    for (const property of group.properties.values()) {
      group.entries.push(property);
    }
    group.entries.sort(byStart);
    return {
      start: group.decl.range.start,
      symbol: {
        name: group.decl.name,
        kind: SymbolKind.Class,
        range: lspRange(text, { start: group.decl.range.start, end: group.rangeEnd }),
        selectionRange: lspRange(text, group.decl.nameRange),
        children: group.entries.map((entry) => entry.symbol),
      },
    };
  });
  entries.push(...topLevel);
  entries.sort(byStart);
  return entries.map((entry) => entry.symbol);
}
