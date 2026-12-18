import { DocumentLink } from 'vscode-languageserver/node';
import { IndexedFile, ProjectIndex, rangeToLsp } from './project';

function resolveLinkTarget(
  file: IndexedFile,
  project: ProjectIndex,
  rawPath: string,
  range: { start: number; end: number },
): string | undefined {
  const edge = project.findEdgeBySource(file.uri, range);
  if (edge) {
    return project.getFile(edge.targetPath)?.uri ?? edge.targetUri;
  }
  const candidates = project.resolvePathCandidates(file.path, rawPath);
  if (candidates.length !== 1) return undefined;
  return project.getFile(candidates[0])?.uri;
}

export function getDocumentLinks(file: IndexedFile, project: ProjectIndex): DocumentLink[] {
  const links: DocumentLink[] = [];
  for (const directive of file.parse.symbols.useDirectives) {
    const target = resolveLinkTarget(file, project, directive.path, directive.pathRange);
    if (!target) continue;
    links.push({ range: rangeToLsp(file, directive.pathRange), target });
  }
  for (const useCall of file.parse.symbols.useCalls) {
    if (!useCall.literal || !useCall.pathRange || useCall.path === undefined) continue;
    const target = resolveLinkTarget(file, project, useCall.path, useCall.pathRange);
    if (!target) continue;
    links.push({ range: rangeToLsp(file, useCall.pathRange), target });
  }
  return links;
}
