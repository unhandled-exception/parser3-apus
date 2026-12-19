import { DocumentLink } from 'vscode-languageserver/node';
import {
  IndexedFile,
  ProjectIndex,
  isRouterAssignCall,
  rangeToLsp,
} from './project';
import {
  findRouterAssignTargetInCall,
  resolveRouteMethodDeclarations,
} from './route-targets';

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
    if (project.isDynamicOffset(file, directive.pathRange.start)) continue;
    const target = resolveLinkTarget(file, project, directive.path, directive.pathRange);
    if (!target) continue;
    links.push({ range: rangeToLsp(file, directive.pathRange), target });
  }
  for (const useCall of file.parse.symbols.useCalls) {
    if (project.isDynamicOffset(file, useCall.callSite.range.start)) continue;
    if (!useCall.literal || !useCall.pathRange || useCall.path === undefined) continue;
    if (!useCall.originLiteral) continue;
    const target = resolveLinkTarget(file, project, useCall.path, useCall.pathRange);
    if (!target) continue;
    links.push({ range: rangeToLsp(file, useCall.pathRange), target });
  }
  for (const binding of project.getModuleBindings()) {
    if (binding.file !== file) continue;
    const classDef = binding.classDef;
    if (!classDef || !classDef.targetPath) continue;
    const targetFile = project.getFile(classDef.targetPath);
    if (!targetFile) continue;
    links.push({ range: rangeToLsp(file, classDef.range), target: targetFile.uri });
  }
  for (const literal of project.getClassDefLiterals()) {
    if (literal.file !== file) continue;
    links.push({
      range: rangeToLsp(file, literal.classDef.range),
      target: literal.targetFile.uri,
    });
  }
  for (const ref of project.getTemplatePathRefs(file)) {
    if (project.isDynamicOffset(file, ref.pathRange.start)) continue;
    if (!ref.targetPath) continue;
    const targetFile = project.getFile(ref.targetPath);
    if (!targetFile) continue;
    links.push({ range: rangeToLsp(file, ref.pathRange), target: targetFile.uri });
  }
  for (const call of file.parse.symbols.calls) {
    if (!isRouterAssignCall(call)) continue;
    if (project.isDynamicOffset(file, call.range.start)) continue;
    const hit = findRouterAssignTargetInCall(file, call);
    if (!hit || hit.range.start === hit.range.end) continue;
    const declarations = resolveRouteMethodDeclarations(project, file, hit);
    if (declarations.length === 0) continue;
    const targetUris = new Set(declarations.map((declaration) => declaration.file.uri));
    if (targetUris.size !== 1) continue;
    links.push({
      range: rangeToLsp(file, hit.range),
      target: [...targetUris][0]!,
    });
  }
  return links;
}
