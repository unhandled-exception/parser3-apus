import { SymbolInformation, SymbolKind } from 'vscode-languageserver/node';
import {
  ProjectIndex,
  WorkspaceManager,
  locationAt,
} from './project';
import { buildVariableIndex, listFieldSymbols } from './variables';
import { CancellationCheck, compareLocations } from './util';

function matchesQuery(symbol: SymbolInformation, query: string): boolean {
  if (!query) return true;
  return symbol.name.toLowerCase().includes(query.toLowerCase());
}

function collectProjectSymbols(
  project: ProjectIndex,
  isCancelled?: CancellationCheck,
): SymbolInformation[] {
  const symbols: SymbolInformation[] = [];
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return [];
    for (const decl of file.parse.symbols.classes) {
      symbols.push({
        name: decl.name,
        kind: SymbolKind.Class,
        location: locationAt(file, decl.nameRange),
      });
    }
    for (const method of file.parse.symbols.methods) {
      if (method.implicitMain) continue;
      symbols.push({
        name: method.name,
        kind: SymbolKind.Method,
        ...(method.className ? { containerName: method.className } : {}),
        location: locationAt(file, method.nameRange),
      });
    }
  }

  const variableIndex = buildVariableIndex(project, isCancelled);
  if (!variableIndex) return [];
  for (const field of listFieldSymbols(variableIndex)) {
    symbols.push({
      name: field.name,
      kind: SymbolKind.Field,
      containerName: field.ownerClass,
      location: locationAt(field.site.file, field.site.range),
    });
  }
  return symbols;
}

export function getWorkspaceSymbols(
  workspace: WorkspaceManager,
  query: string,
  isCancelled?: CancellationCheck,
): SymbolInformation[] {
  const symbols: SymbolInformation[] = [];
  for (const project of workspace.getProjects()) {
    if (isCancelled?.()) return [];
    symbols.push(...collectProjectSymbols(project, isCancelled));
  }
  if (isCancelled?.()) return [];
  symbols.sort((a, b) => compareLocations(a.location, b.location));
  return isCancelled?.() ? [] : symbols.filter((symbol) => matchesQuery(symbol, query));
}
