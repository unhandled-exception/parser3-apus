import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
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

function resolveLocalLinkTarget(
  file: IndexedFile,
  rawPath: string,
  documentRoot?: string,
): string | undefined {
  if (!path.isAbsolute(file.path)) return undefined;
  const normalized = rawPath.trim().replace(/\\/g, '/');
  if (!normalized || /[$^]/.test(normalized)) return undefined;
  let base: string;
  let relative: string;
  if (normalized.startsWith('/')) {
    if (!documentRoot) return undefined;
    base = documentRoot;
    relative = normalized.replace(/^\/+/, '');
  } else {
    base = path.dirname(file.path);
    relative = normalized;
  }
  try {
    const candidate = path.resolve(base, relative);
    if (!fs.statSync(candidate).isFile()) return undefined;
    return pathToFileURL(candidate).href;
  } catch {
    return undefined;
  }
}

function collectPathLinks(
  file: IndexedFile,
  resolve: (rawPath: string, range: { start: number; end: number }) => string | undefined,
  isDynamicOffset?: (offset: number) => boolean,
  includeTemplateDirectives = false,
): DocumentLink[] {
  const links: DocumentLink[] = [];
  const add = (
    rawPath: string | undefined,
    range: { start: number; end: number },
    dynamicOffset: number,
  ): void => {
    if (!rawPath || isDynamicOffset?.(dynamicOffset)) return;
    const target = resolve(rawPath, range);
    if (!target) return;
    links.push({ range: rangeToLsp(file, range), target });
  };
  for (const directive of file.parse.symbols.useDirectives) {
    add(directive.path, directive.pathRange, directive.pathRange.start);
  }
  for (const useCall of file.parse.symbols.useCalls) {
    if (!useCall.literal || !useCall.pathRange || useCall.path === undefined) continue;
    if (!useCall.originLiteral) continue;
    add(useCall.path, useCall.pathRange, useCall.callSite.range.start);
  }
  if (includeTemplateDirectives) {
    for (const directive of file.parse.symbols.templateDirectives) {
      add(directive.path, directive.pathRange, directive.pathRange.start);
    }
  }
  return links;
}

export function getLocalDocumentLinks(
  file: IndexedFile,
  documentRoot?: string,
): DocumentLink[] {
  return collectPathLinks(
    file,
    (rawPath) => resolveLocalLinkTarget(file, rawPath, documentRoot),
    undefined,
    true,
  );
}

export function getDocumentLinks(file: IndexedFile, project: ProjectIndex): DocumentLink[] {
  const links = collectPathLinks(
    file,
    (rawPath, range) => resolveLinkTarget(file, project, rawPath, range),
    (offset) => project.isDynamicOffset(file, offset),
  );
  for (const binding of project.getModuleBindings()) {
    if (binding.file.path !== file.path) continue;
    const classDef = binding.classDef;
    if (!classDef || !classDef.targetPath) continue;
    const targetFile = project.getFile(classDef.targetPath);
    if (!targetFile) continue;
    links.push({ range: rangeToLsp(file, classDef.range), target: targetFile.uri });
  }
  for (const literal of project.getClassDefLiterals()) {
    if (literal.file.path !== file.path) continue;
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
