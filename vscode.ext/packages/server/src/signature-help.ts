import {
  CallArgument,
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
import { methodDocs, methodSignature } from './hover';
import { renderDocMarkdown } from './doc-render';
import { splitTopLevelSemicolon } from './foreach';
import { IndexedFile, ProjectIndex, WorkspaceManager } from './project';
import { CancellationCheck, cachedRegExp } from './util';

const SKIPPED_TOKEN_KINDS = new Set([
  'comment',
  'html-comment',
  'string',
  'html-script',
  'html-style',
]);

export interface SignatureHelpOptions {
  isCancelled?: CancellationCheck | undefined;
}

interface ArgumentHit {
  call: CallSite;
  argumentIndex: number;
  argument: CallArgument;
  span: number;
}

function insideSkippedToken(file: IndexedFile, offset: number): boolean {
  const tokens = file.parse.tokens;
  let low = 0;
  let high = tokens.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const token = tokens[middle]!;
    if (offset < token.start) high = middle - 1;
    else if (offset > token.end) low = middle + 1;
    else {
      return offset > token.start && SKIPPED_TOKEN_KINDS.has(token.kind);
    }
  }
  return false;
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

function argumentContent(file: IndexedFile, argument: CallArgument): string {
  return file.text.slice(argument.contentRange.start, argument.contentRange.end);
}

function insideQuotedArgument(
  file: IndexedFile,
  hit: ArgumentHit,
  offset: number,
): boolean {
  if (hit.argument.syntax === 'round') return false;
  const content = argumentContent(file, hit.argument);
  const localOffset = Math.min(
    Math.max(offset - hit.argument.contentRange.start, 0),
    content.length,
  );
  let quote: string | undefined;
  for (let i = 0; i < localOffset; i++) {
    const ch = content[i]!;
    if (ch === '^') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
  }
  return quote !== undefined;
}

function activeArgumentPart(
  file: IndexedFile,
  hit: ArgumentHit,
  offset: number,
): { parts: Array<{ text: string; start: number; end: number }>; partIndex: number } {
  const current = argumentContent(file, hit.argument);
  const localOffset = Math.min(
    Math.max(offset - hit.argument.contentRange.start, 0),
    current.length,
  );
  const parts = splitTopLevelSemicolon(current);
  let partIndex = 0;
  for (let i = 0; i < parts.length; i++) {
    if (localOffset <= parts[i]!.end) {
      partIndex = i;
      break;
    }
    partIndex = i;
  }
  return { parts, partIndex };
}

function activeParameterIndex(
  file: IndexedFile,
  hit: ArgumentHit,
  offset: number,
): number {
  let index = 0;
  for (let i = 0; i < hit.argumentIndex; i++) {
    index += splitTopLevelSemicolon(
      argumentContent(file, hit.call.arguments[i]!),
    ).length;
  }
  const { partIndex } = activeArgumentPart(file, hit, offset);
  return index + partIndex;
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
  const { parts, partIndex } = activeArgumentPart(file, hit, offset);
  const part = parts[partIndex]!;
  return {
    call: hit.call,
    argument: hit.argument,
    partStart: hit.argument.contentRange.start + part.start,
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
  if (insideQuotedArgument(file, hit, offset)) return null;
  const signatures = resolveSignatures(project, file, hit.call);
  if (options.isCancelled?.() || signatures.length === 0) return null;
  const activeParameter = activeParameterIndex(file, hit, offset);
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
