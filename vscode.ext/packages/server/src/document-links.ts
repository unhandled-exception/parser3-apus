import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { DocumentLink } from 'vscode-languageserver/node';
import {
  IndexedFile,
  ProjectIndex,
  canonicalPath,
  isRouterAssignCall,
  rangeToLsp,
} from './project';
import {
  findRouterAssignTargetInCall,
  resolveRouteMethodDeclarations,
} from './route-targets';

export interface ResolvedDocumentLink {
  link: DocumentLink;
  canonicalPath?: string;
}

interface ResolvedTarget {
  target: string;
  canonicalPath?: string;
}

function resolveLinkTarget(
  file: IndexedFile,
  project: ProjectIndex,
  rawPath: string,
  range: { start: number; end: number },
): ResolvedTarget | undefined {
  const edge = project.findEdgeBySource(file.uri, range);
  if (edge) {
    const targetFile = project.getFile(edge.targetPath);
    if (targetFile) return { target: targetFile.uri, canonicalPath: targetFile.path };
    return { target: edge.targetUri, canonicalPath: edge.targetPath };
  }
  const candidates = project.resolvePathCandidates(file.path, rawPath);
  if (candidates.length !== 1) return undefined;
  const targetFile = project.getFile(candidates[0]!);
  if (!targetFile) return undefined;
  return { target: targetFile.uri, canonicalPath: targetFile.path };
}

function resolveLocalLinkTarget(
  file: IndexedFile,
  rawPath: string,
  documentRoot: string | undefined,
  withCanonicalPath: boolean,
): ResolvedTarget | undefined {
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
    // canonicalPath вызывается ровно один раз на цель, чтобы сервер не
    // повторял realpath при построении presentation URI.
    return {
      target: pathToFileURL(candidate).href,
      ...(withCanonicalPath ? { canonicalPath: canonicalPath(candidate) } : {}),
    };
  } catch {
    return undefined;
  }
}

function collectPathLinks(
  file: IndexedFile,
  resolve: (
    rawPath: string,
    range: { start: number; end: number },
  ) => ResolvedTarget | undefined,
  isDynamicOffset?: (offset: number) => boolean,
  includeTemplateDirectives = false,
): ResolvedDocumentLink[] {
  const links: ResolvedDocumentLink[] = [];
  const add = (
    rawPath: string | undefined,
    range: { start: number; end: number },
    dynamicOffset: number,
  ): void => {
    if (!rawPath || isDynamicOffset?.(dynamicOffset)) return;
    const resolved = resolve(rawPath, range);
    if (!resolved) return;
    links.push({
      link: { range: rangeToLsp(file, range), target: resolved.target },
      ...(resolved.canonicalPath !== undefined
        ? { canonicalPath: resolved.canonicalPath }
        : {}),
    });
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

export function resolveLocalDocumentLinks(
  file: IndexedFile,
  documentRoot?: string,
): ResolvedDocumentLink[] {
  return collectPathLinks(
    file,
    (rawPath) => resolveLocalLinkTarget(file, rawPath, documentRoot, true),
    undefined,
    true,
  );
}

export function getLocalDocumentLinks(
  file: IndexedFile,
  documentRoot?: string,
): DocumentLink[] {
  return collectPathLinks(
    file,
    (rawPath) => resolveLocalLinkTarget(file, rawPath, documentRoot, false),
    undefined,
    true,
  ).map((resolved) => resolved.link);
}

export function resolveDocumentLinks(
  file: IndexedFile,
  project: ProjectIndex,
): ResolvedDocumentLink[] {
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
    links.push({
      link: { range: rangeToLsp(file, classDef.range), target: targetFile.uri },
      canonicalPath: targetFile.path,
    });
  }
  for (const literal of project.getClassDefLiterals()) {
    if (literal.file.path !== file.path) continue;
    links.push({
      link: {
        range: rangeToLsp(file, literal.classDef.range),
        target: literal.targetFile.uri,
      },
      canonicalPath: literal.targetFile.path,
    });
  }
  for (const ref of project.getTemplatePathRefs(file)) {
    if (project.isDynamicOffset(file, ref.pathRange.start)) continue;
    if (!ref.targetPath) continue;
    const targetFile = project.getFile(ref.targetPath);
    if (!targetFile) continue;
    links.push({
      link: { range: rangeToLsp(file, ref.pathRange), target: targetFile.uri },
      canonicalPath: targetFile.path,
    });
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
    const declaration = declarations[0]!;
    links.push({
      link: {
        range: rangeToLsp(file, hit.range),
        target: declaration.file.uri,
      },
      canonicalPath: declaration.file.path,
    });
  }
  return links;
}

export function getDocumentLinks(file: IndexedFile, project: ProjectIndex): DocumentLink[] {
  return resolveDocumentLinks(file, project).map((resolved) => resolved.link);
}
