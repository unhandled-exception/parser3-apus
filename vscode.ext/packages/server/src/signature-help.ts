import {
  CallArgument,
  CallParameter,
  CallSite,
  MethodDeclaration,
  positionToOffset,
} from '@parser3-apus/parser';
import { findMethod as findCatalogMethod } from '@parser3-apus/catalog';
import {
  ParameterInformation,
  Position,
  SignatureHelp,
  SignatureInformation,
} from 'vscode-languageserver/node';
import { methodDocs, methodSignature } from './doc-comments';
import { insideSkippedToken } from './positions';
import { renderDocMarkdown } from './doc-render';
import { IndexedFile, ProjectIndex, WorkspaceManager } from './project';
import { CancellationCheck, cachedRegExp } from './util';

export interface SignatureHelpOptions {
  isCancelled?: CancellationCheck | undefined;
}

interface ArgumentHit {
  call: CallSite;
  argumentIndex: number;
  argument: CallArgument;
  span: number;
}

function findInnermostArgumentAt(
  file: IndexedFile,
  offset: number,
): ArgumentHit | undefined {
  let best: ArgumentHit | undefined;
  for (const call of file.parse.symbols.calls) {
    if (call.isRem || call.arguments.length === 0) continue;
    for (let index = 0; index < call.arguments.length; index++) {
      const argument = call.arguments[index]!;
      if (offset < argument.contentRange.start || offset > argument.contentRange.end) {
        continue;
      }
      const span = call.range.end - call.range.start;
      if (
        !best ||
        span < best.span ||
        (span === best.span && call.range.start > best.call.range.start)
      ) {
        best = { call, argumentIndex: index, argument, span };
      }
      break;
    }
  }
  return best;
}

function activeParameterForHit(
  hit: ArgumentHit,
  offset: number,
): CallParameter | undefined {
  const parameters = hit.call.parameters.filter(
    (parameter) => parameter.argumentIndex === hit.argumentIndex,
  );
  if (parameters.length === 0) return undefined;
  for (const parameter of parameters) {
    if (offset <= parameter.contentRange.end) return parameter;
  }
  return parameters[parameters.length - 1];
}

function activeParameterIndex(
  hit: ArgumentHit,
  offset: number,
): number {
  const parameter = activeParameterForHit(hit, offset);
  if (parameter) return parameter.index;
  return hit.call.parameters.filter(
    (candidate) => candidate.argumentIndex < hit.argumentIndex,
  ).length;
}

export interface ActiveCallArgument {
  call: CallSite;
  argument: CallArgument;
  partStart: number;
}

export function findActiveCallArgument(
  file: IndexedFile,
  offset: number,
): ActiveCallArgument | undefined {
  const hit = findInnermostArgumentAt(file, offset);
  if (!hit) return undefined;
  const parameter = activeParameterForHit(hit, offset);
  return {
    call: hit.call,
    argument: parameter?.argument ?? hit.argument,
    partStart: parameter?.contentRange.start ?? hit.argument.contentRange.start,
  };
}

function projectSignature(
  declaration: { file: IndexedFile; method: MethodDeclaration },
): SignatureInformation {
  const method = declaration.method;
  const parameters: ParameterInformation[] = method.parameters.map((parameter) => ({
    label: (parameter.raw || parameter.name).trim() || parameter.name,
  }));
  const docs = methodDocs(declaration.file, method);
  return {
    label: methodSignature(method, false),
    parameters,
    ...(docs ? { documentation: renderDocMarkdown(docs) } : {}),
  };
}

function catalogParameterLabel(
  name: string,
  signatureLabel: string,
): ParameterInformation['label'] {
  if (signatureLabel.includes(name)) return name;
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    const pattern = cachedRegExp(
      words
        .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('[\\s+]*'),
    );
    const match = pattern?.exec(signatureLabel);
    if (match && match.index >= 0) {
      return [match.index, match.index + match[0].length];
    }
  }
  return name;
}

function catalogSignature(
  cls: { name: string },
  method: {
    name: string;
    callSyntax: string;
    signature?: string;
    description?: string;
    parameters?: Array<{ name: string }>;
  },
  callSyntax: CallSite['callSyntax'],
): SignatureInformation {
  const kind =
    callSyntax === 'constructor'
      ? 'constructor'
      : callSyntax === 'static' || method.callSyntax === 'static'
        ? 'static'
        : 'dynamic';
  const separator = kind === 'constructor' ? '::' : kind === 'static' ? ':' : '.';
  const fallbackLabel =
    callSyntax === 'main'
      ? `^${method.name}[${(method.parameters ?? []).map((parameter) => parameter.name).join(';')}]`
      : `^${cls.name}${separator}${method.name}[${(method.parameters ?? [])
          .map((parameter) => parameter.name)
          .join(';')}]`;
  const label = method.signature ?? fallbackLabel;
  const parameters: ParameterInformation[] = (method.parameters ?? []).map((parameter) => ({
    label: catalogParameterLabel(parameter.name, label),
  }));
  return {
    label,
    parameters,
    ...(method.description ? { documentation: renderDocMarkdown(method.description) } : {}),
  };
}

function catalogFallbackForCall(
  project: ProjectIndex,
  call: CallSite,
): ReturnType<typeof findCatalogMethod> {
  if (
    call.callSyntax !== 'method' ||
    call.staticField ||
    call.receiverSegments?.length !== 1
  ) {
    return undefined;
  }
  const receiver = call.receiverSegments[0]!;
  if (receiver.startsWith('$')) return undefined;
  return findCatalogMethod(project.getSnapshot(), receiver, call.methodName);
}

function dedupeSignatures(signatures: SignatureInformation[]): SignatureInformation[] {
  const byLabel = new Map<string, SignatureInformation>();
  for (const signature of signatures) {
    const existing = byLabel.get(signature.label);
    if (!existing) {
      byLabel.set(signature.label, signature);
    } else if (!existing.documentation && signature.documentation) {
      existing.documentation = signature.documentation;
    }
  }
  return [...byLabel.values()];
}

function resolveSignatures(
  project: ProjectIndex,
  file: IndexedFile,
  call: CallSite,
): SignatureInformation[] {
  const resolved = project.resolveCall(file, call);
  const signatures: SignatureInformation[] = resolved.projectDeclarations.map(
    projectSignature,
  );
  if (signatures.length === 0) {
    let found: ReturnType<typeof findCatalogMethod>;
    if (resolved.catalogClass && resolved.catalogMethod) {
      found = findCatalogMethod(
        project.getSnapshot(),
        resolved.catalogClass,
        resolved.catalogMethod,
      );
    }
    if (!found) found = catalogFallbackForCall(project, call);
    if (found) {
      signatures.push(catalogSignature(found.cls, found.method, call.callSyntax));
    }
  }
  return dedupeSignatures(signatures);
}

export function getSignatureHelpForFile(
  project: ProjectIndex,
  file: IndexedFile,
  position: Position,
  options: SignatureHelpOptions = {},
): SignatureHelp | null {
  if (options.isCancelled?.()) return null;
  const offset = positionToOffset(file.text, position);
  if (project.isDynamicOffset(file, offset)) return null;
  if (insideSkippedToken(file, offset)) return null;
  const hit = findInnermostArgumentAt(file, offset);
  if (!hit) return null;
  const signatures = resolveSignatures(project, file, hit.call);
  if (options.isCancelled?.() || signatures.length === 0) return null;
  const activeParameter = activeParameterIndex(hit, offset);
  let activeSignature = 0;
  if (signatures.length > 1) {
    const matching = signatures.findIndex(
      (signature) => activeParameter < (signature.parameters?.length ?? 0),
    );
    if (matching >= 0) activeSignature = matching;
  }
  return { signatures, activeSignature, activeParameter };
}

export function getSignatureHelp(
  workspace: WorkspaceManager,
  uri: string,
  position: Position,
  isCancelled?: CancellationCheck,
): SignatureHelp | null {
  const { file, project } = workspace.locate(uri);
  if (!file || !project) return null;
  return getSignatureHelpForFile(project, file, position, { isCancelled });
}
