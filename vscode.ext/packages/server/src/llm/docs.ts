import {
  ClassDeclaration,
  MethodDeclaration,
} from '@parser3-apus/parser';
import type {
  ContextItem,
  DocsContextResult,
  DocsTriggerResult,
  LlmEnvelope,
  Position,
} from '@parser3-apus/llm-contract';
import {
  DOCS_CONTEXT_DEFAULT_CHARS,
  DOCS_CONTEXT_MAX_CHARS,
  MAX_DOCUMENT_CHARS,
  MAX_ITEM_CHARS,
} from '@parser3-apus/llm-contract';
import { splitTextLines } from '../doc-comments';
import { ProjectMethodDeclaration } from '../project';
import {
  applyItemBudget,
  collectCalleeItems,
  collectCatalogItems,
  collectClassMethodItems,
  collectNeighborDocsItems,
  collectOptionModels,
  signatureItem,
  targetBodyItem,
} from './context-builders';
import { resolveDocsTargetAt, ResolvedDocsTarget } from './docs-target';
import {
  LlmRequestBase,
  classHeaderEndOffset,
  contextItem,
  currentIndexedFile,
  currentSourceUri,
  errorEnvelope,
  filePathItem,
  isCancelled,
  lspRange,
  inRequestScope,
  okEnvelope,
  positionOffsetStrict,
} from './shared';

export function headerItemForClass(
  req: LlmRequestBase,
  decl: ClassDeclaration,
  id: string,
): ContextItem | undefined {
  const targetFile =
    req.file.parsed.symbols.classes.includes(decl)
      ? currentIndexedFile(req)
      : req.project?.findVisibleClassDeclarations(decl.name)[0]?.file;
  if (!targetFile) return undefined;
  const lines = splitTextLines(targetFile.text);
  const classLine =
    lines.find(
      (line) => line.start <= decl.range.start && decl.range.start < line.end,
    )?.start ?? decl.range.start;
  const end = classHeaderEndOffset(targetFile, decl);
  let trimmedEnd = end;
  while (
    trimmedEnd > classLine &&
    (targetFile.text[trimmedEnd - 1] === '\n' || targetFile.text[trimmedEnd - 1] === '\r')
  ) {
    trimmedEnd--;
  }
  const text = targetFile.text.slice(classLine, Math.max(classLine, trimmedEnd));
  if (!text) return undefined;
  const source =
    targetFile.uri === req.file.uri
      ? currentSourceUri(req).source
      : 'workspace';
  return contextItem({
    id,
    label: 'class_header',
    source,
    uri: targetFile.uri,
    range: lspRange(targetFile.text, classLine, Math.max(classLine, trimmedEnd)),
    text,
    category: 'semantic_context',
  });
}

function currentClassDecl(req: LlmRequestBase, className: string): ClassDeclaration | undefined {
  const local = req.file.parsed.symbols.classes.find((decl) => decl.name === className);
  if (local) return local;
  return req.project?.findVisibleClassDeclarations(className)[0]?.decl;
}

function localClassMethodDeclarations(
  req: LlmRequestBase,
  className: string,
): ProjectMethodDeclaration[] {
  const file = currentIndexedFile(req);
  return req.file.parsed.symbols.methods
    .filter((method) => !method.implicitMain && method.className === className)
    .map((method) => ({ file, method }));
}

function classMethodDeclarations(
  req: LlmRequestBase,
  className: string,
): ProjectMethodDeclaration[] {
  if (!req.project) return localClassMethodDeclarations(req, className);
  const result: ProjectMethodDeclaration[] = [];
  const names = req.project.getDirectMethodNames(className).sort();
  for (const name of names) {
    for (const declaration of req.project.getDirectMethodDeclarations(className, name)) {
      if (declaration.file.external) continue;
      if (req.project.relativePathInside(declaration.file.path) === undefined) continue;
      result.push(declaration);
    }
  }
  if (result.length === 0) return localClassMethodDeclarations(req, className);
  return result;
}

function docsDocumentItem(
  req: LlmRequestBase,
  resolved: ResolvedDocsTarget,
): ContextItem | undefined {
  if (!resolved.docsLines || resolved.docsLines.length === 0) return undefined;
  if (resolved.docsIsPlaceholder) return undefined;
  const lines = resolved.docsLines;
  const start = lines[0]!.start;
  const last = lines[lines.length - 1]!;
  const end = last.start + last.content.length;
  const current = currentSourceUri(req);
  return contextItem({
    id: 'target_docs',
    label: 'target_docs',
    source: current.source,
    uri: current.uri,
    range: lspRange(req.file.text, start, end),
    text: resolved.docsText ?? '',
    category: 'current_code',
  });
}

function handleDocsTriggerInner(
  req: LlmRequestBase,
  position: Position,
): LlmEnvelope<DocsTriggerResult> {
  const text = req.file.text;
  if (text.length > MAX_DOCUMENT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  const offset = positionOffsetStrict(text, position);
  if (offset === undefined) {
    return errorEnvelope('invalidPosition', req.file.uri, req.file.version);
  }
  if (isCancelled(req)) return errorEnvelope('cancelled', req.file.uri, req.file.version);
  const result = resolveDocsTargetAt(req, offset);
  if (!result.ok) {
    return okEnvelope(req.file.uri, req.file.version, {
      available: false,
      reason: result.reason,
    });
  }
  const resolved = result.resolved;
  const action: 'generate' | 'regenerate' =
    resolved.docsLines && resolved.docsLines.length > 0 && !resolved.docsIsPlaceholder
      ? 'regenerate'
      : 'generate';
  return okEnvelope<DocsTriggerResult>(req.file.uri, req.file.version, {
    available: true,
    action,
    targetKind: resolved.target.kind,
    triggerRanges: resolved.triggerRanges,
  });
}

function handleDocsContextInner(
  req: LlmRequestBase,
  position: Position,
  maxCharsInput: number | undefined,
): LlmEnvelope<DocsContextResult> {
  const text = req.file.text;
  if (text.length > MAX_DOCUMENT_CHARS) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  const offset = positionOffsetStrict(text, position);
  if (offset === undefined) {
    return errorEnvelope('invalidPosition', req.file.uri, req.file.version);
  }
  if (req.local && req.file.source === 'workspace') {
    return errorEnvelope('indexNotReady', req.file.uri, req.file.version);
  }
  const maxChars =
    maxCharsInput === undefined ? DOCS_CONTEXT_DEFAULT_CHARS : maxCharsInput;
  if (
    maxCharsInput !== undefined &&
    (!Number.isInteger(maxCharsInput) ||
      maxCharsInput < 1 ||
      maxCharsInput > DOCS_CONTEXT_MAX_CHARS)
  ) {
    return errorEnvelope('invalidParams', req.file.uri, req.file.version);
  }
  if (isCancelled(req)) return errorEnvelope('cancelled', req.file.uri, req.file.version);
  const resolution = resolveDocsTargetAt(req, offset);
  if (!resolution.ok) {
    return errorEnvelope(resolution.reason, req.file.uri, req.file.version);
  }
  const resolved = resolution.resolved;
  const file = currentIndexedFile(req);
  const mandatory = new Set<string>();
  const items: ContextItem[] = [];
  if (resolved.method) {
    const method = resolved.method;
    const signature = signatureItem(req, file, method);
    mandatory.add(signature.id);
    items.push(signature);
    const classHeader = (() => {
      const decl = currentClassDecl(req, method.className);
      return decl ? headerItemForClass(req, decl, 'class_header') : undefined;
    })();
    if (classHeader) items.push(classHeader);
    const docs = docsDocumentItem(req, resolved);
    if (docs) {
      mandatory.add(docs.id);
      items.push(docs);
    }
    const declaration: ProjectMethodDeclaration = { file, method };
    const optionModels = collectOptionModels(req, [declaration], { required: true });
    if (!optionModels.ok) {
      return errorEnvelope('optionModelUnavailable', req.file.uri, req.file.version);
    }
    for (const item of optionModels.items) {
      mandatory.add(item.id);
      items.push(item);
    }
    items.push(targetBodyItem(req, file, method));
    items.push(...collectCalleeItems(req, file, method, { inline: false }));
    items.push(...collectCatalogItems(req, file, method, { inline: false }));
    if (req.project) {
      items.push(
        ...collectNeighborDocsItems(req, file, {
          className: method.className,
          name: method.name,
          start: method.range.start,
        }),
      );
    }
  } else if (resolved.classDecl) {
    const decl = resolved.classDecl;
    const header = headerItemForClass(req, decl, 'class_header');
    if (!header) {
      return errorEnvelope('noTarget', req.file.uri, req.file.version);
    }
    mandatory.add(header.id);
    items.push(header);
    const docs = docsDocumentItem(req, resolved);
    if (docs) {
      mandatory.add(docs.id);
      items.push(docs);
    }
    const declarations = classMethodDeclarations(req, decl.name);
    const optionModels = collectOptionModels(req, declarations, { required: true });
    if (!optionModels.ok) {
      return errorEnvelope('optionModelUnavailable', req.file.uri, req.file.version);
    }
    for (const item of optionModels.items) {
      mandatory.add(item.id);
      items.push(item);
    }
    items.push(
      ...collectClassMethodItems(req, file, decl.name, { inline: false, maxItems: 32 }),
    );
  } else {
    return errorEnvelope('noTarget', req.file.uri, req.file.version);
  }
  items.push(filePathItem(req));
  if (isCancelled(req)) return errorEnvelope('cancelled', req.file.uri, req.file.version);
  const budget = applyItemBudget(items, mandatory, maxChars);
  if (!budget.ok) {
    return errorEnvelope('limitExceeded', req.file.uri, req.file.version);
  }
  return okEnvelope(req.file.uri, req.file.version, {
    target: resolved.target,
    items: budget.items,
    totalChars: budget.totalChars,
  });
}


export function handleDocsTrigger(
  req: LlmRequestBase,
  position: Position,
): LlmEnvelope<DocsTriggerResult> {
  return inRequestScope(req, () => handleDocsTriggerInner(req, position));
}

export function handleDocsContext(
  req: LlmRequestBase,
  position: Position,
  maxCharsInput: number | undefined,
): LlmEnvelope<DocsContextResult> {
  return inRequestScope(req, () =>
    handleDocsContextInner(req, position, maxCharsInput),
  );
}
