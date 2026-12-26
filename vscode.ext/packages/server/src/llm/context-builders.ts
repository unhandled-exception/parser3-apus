import { MethodDeclaration } from '@parser3-apus/parser';
import type { ContextItem } from '@parser3-apus/llm-contract';
import { MAX_ITEM_CHARS, MAX_ITEMS } from '@parser3-apus/llm-contract';
import { splitTextLines } from '../doc-comments';
import {
  IndexedFile,
  ProjectMethodDeclaration,
} from '../project';
import {
  isOptionParameter,
  isOptionParameterName,
  resolveOptionUsage,
} from '../options';
import {
  LlmRequestBase,
  catalogFactForClass,
  catalogFactForMethod,
  contextItem,
  truncateContextItem,
  currentSourceUri,
  docsForMethodFromLines,
  lspRange,
  methodBodyText,
  methodSignatureLineRange,
  methodSignatureText,
  truncateText,
} from './shared';

export interface OptionModelResult {
  ok: boolean;
  items: ContextItem[];
}

export function collectOptionModels(
  req: LlmRequestBase,
  declarations: ProjectMethodDeclaration[],
  options: { required: boolean; inline?: boolean },
): OptionModelResult {
  const lines: string[] = [];
  for (const declaration of declarations) {
    for (let index = 0; index < declaration.method.parameters.length; index++) {
      const parameter = declaration.method.parameters[index]!;
      let isOption = false;
      let model: ReturnType<typeof resolveOptionUsage> | undefined;
      if (req.project) {
        isOption = isOptionParameter(req.project, declaration, index);
        if (isOption) {
          model = resolveOptionUsage(req.project, declaration, index);
          if (!model) return { ok: false, items: [] };
        }
      } else if (isOptionParameterName(parameter.name)) {
        return { ok: false, items: [] };
      }
      if (!isOption || !model) continue;
      const keys = [...model.keys.keys()].sort();
      lines.push(
        `${parameter.name}: ${model.open ? 'open' : keys.length > 0 ? keys.join(', ') : '(empty)'}`,
      );
    }
  }
  if (lines.length === 0) return { ok: true, items: [] };
  const current = currentSourceUri(req);
  const label = options.inline ? 'inline_option' : 'option_model';
  return {
    ok: true,
    items: [
      contextItem({
        id: label,
        label,
        source: current.source,
        uri: current.uri,
        text: lines.join('\n'),
        category: 'semantic_context',
      }),
    ],
  };
}

function workspaceDeclaration(req: LlmRequestBase, decl: ProjectMethodDeclaration): boolean {
  if (!req.project) return false;
  if (decl.file.external) return false;
  return req.project.relativePathInside(decl.file.path) !== undefined;
}

function signatureSpan(file: IndexedFile, method: MethodDeclaration): { start: number; end: number } {
  const lines = splitTextLines(file.text);
  const signatureLineIndex = lines.findIndex(
    (line) => method.range.start >= line.start && method.range.start < line.end,
  );
  const signatureStart =
    signatureLineIndex >= 0 ? lines[signatureLineIndex]!.start : method.range.start;
  const end = methodSignatureLineRange(file.text, method).end;
  return { start: signatureStart, end };
}

export function collectCalleeItems(
  req: LlmRequestBase,
  file: IndexedFile,
  method: MethodDeclaration | undefined,
  options: { inline: boolean; maxCallees?: number },
): ContextItem[] {
  if (!req.project || !method) return [];
  const maxCallees = options.maxCallees ?? 8;
  const calls = file.parse.symbols.calls.filter(
    (call) =>
      !call.isRem &&
      call.range.start >= method.range.start && call.range.end <= method.range.end,
  );
  const seen = new Set<string>();
  const declarations: ProjectMethodDeclaration[] = [];
  for (const call of calls) {
    const resolved = req.project.resolveCall(file, call);
    for (const declaration of resolved.projectDeclarations) {
      if (!workspaceDeclaration(req, declaration)) continue;
      const key = `${declaration.file.path}|${declaration.method.nameRange.start}|${declaration.method.nameRange.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      declarations.push(declaration);
      if (declarations.length >= maxCallees) break;
    }
    if (declarations.length >= maxCallees) break;
  }
  const items: ContextItem[] = [];
  declarations.forEach((declaration, index) => {
    if (items.length >= maxCallees) return;
    const signature = methodSignatureText(declaration.file, declaration.method);
    if (!signature) return;
    const lines = splitTextLines(declaration.file.text);
    const span = signatureSpan(declaration.file, declaration.method);
    const label = options.inline ? 'inline_callee' : 'callee_signature';
    items.push(
      contextItem({
        id: `${label}:${index}`,
        label,
        source: 'workspace',
        uri: declaration.file.uri,
        range: lspRange(declaration.file.text, span.start, span.end),
        text: declaration.file.text.slice(span.start, span.end),
        category: 'semantic_context',
      }),
    );
    if (options.inline) return;
    if (items.length >= maxCallees) return;
    const docs = docsForMethodFromLines(lines, declaration.method, declaration.file.text);
    if (docs) {
      items.push(
        contextItem({
          id: `callee_docs:${index}`,
          label: 'callee_docs',
          source: 'workspace',
          uri: declaration.file.uri,
          range: lspRange(declaration.file.text, docs.start, docs.end),
          text: declaration.file.text.slice(docs.start, docs.end),
          category: 'semantic_context',
        }),
      );
    }
  });
  return items;
}

export function collectCatalogItems(
  req: LlmRequestBase,
  file: IndexedFile,
  method: MethodDeclaration | undefined,
  options: { inline: boolean; maxFacts?: number },
): ContextItem[] {
  if (!req.project || !method) return [];
  const maxFacts = options.maxFacts ?? 12;
  const seen = new Set<string>();
  const items: ContextItem[] = [];
  const addFact = (fact: ReturnType<typeof catalogFactForMethod>): void => {
    if (!fact || seen.has(fact.key) || items.length >= maxFacts) return;
    seen.add(fact.key);
    const label = options.inline ? 'inline_catalog' : 'catalog_fact';
    items.push(
      contextItem({
        id: `${label}:${items.length}`,
        label,
        source: fact.source,
        uri: fact.uri,
        ...(fact.assetHash ? { assetHash: fact.assetHash } : {}),
        text: fact.text,
        category: 'semantic_context',
      }),
    );
  };
  const calls = file.parse.symbols.calls.filter(
    (call) =>
      !call.isRem &&
      call.range.start >= method.range.start && call.range.end <= method.range.end,
  );
  for (const call of calls) {
    if (items.length >= maxFacts) break;
    const resolved = req.project.resolveCall(file, call);
    if (resolved.catalogClass && resolved.catalogMethod) {
      addFact(catalogFactForMethod(req, resolved.catalogClass, resolved.catalogMethod));
      continue;
    }
    if (call.receiverKind === 'class' || call.callSyntax === 'static' || call.callSyntax === 'constructor') {
      const className = call.className ?? call.receiverSegments?.[0];
      if (className && req.catalog.classByName.has(className)) {
        addFact(catalogFactForClass(req, className));
      }
    }
  }
  // Факт о классе-родителе цели, если он есть в каталоге.
  if (req.catalog.classByName.has(method.className)) {
    addFact(catalogFactForClass(req, method.className));
  }
  return items;
}

export function collectNeighborDocsItems(
  req: LlmRequestBase,
  file: IndexedFile,
  target: { className: string; name: string; start: number },
  limit = 2,
): ContextItem[] {
  const lines = splitTextLines(file.text);
  const candidates = file.parse.symbols.methods
    .filter(
      (method) =>
        !method.implicitMain &&
        method.className === target.className &&
        !(method.name === target.name && method.range.start === target.start),
    )
    .sort((a, b) => a.range.start - b.range.start);
  const before = candidates.filter((method) => method.range.start < target.start).reverse();
  const after = candidates.filter((method) => method.range.start > target.start);
  const ordered = [...before.slice(0, 1), ...after.slice(0, 1)];
  const items: ContextItem[] = [];
  for (const method of ordered) {
    if (items.length >= limit) break;
    const docs = docsForMethodFromLines(lines, method, file.text);
    if (!docs) continue;
    items.push(
      contextItem({
        id: `neighbor_docs:${items.length}`,
        label: 'neighbor_docs',
        source: 'workspace',
        uri: file.uri,
        range: lspRange(file.text, docs.start, docs.end),
        text: file.text.slice(docs.start, docs.end),
        category: 'semantic_context',
      }),
    );
  }
  return items;
}

export function collectClassMethodItems(
  req: LlmRequestBase,
  declFile: IndexedFile,
  className: string,
  options: { inline: boolean; maxItems?: number },
): ContextItem[] {
  const maxItems = options.maxItems ?? 32;
  const items: ContextItem[] = [];
  let itemIndex = 0;
  if (!req.project) {
    for (const method of declFile.parse.symbols.methods) {
      if (method.implicitMain || method.className !== className) continue;
      const signature = methodSignatureText(declFile, method);
      if (!signature) continue;
      const sigRange = methodSignatureLineRange(declFile.text, method);
      items.push(
        contextItem({
          id: `callee_signature:local:${itemIndex++}`,
          label: 'callee_signature',
          source: currentSourceUri(req).source,
          uri: declFile.uri,
          range: lspRange(declFile.text, sigRange.start, sigRange.end),
          text: declFile.text.slice(sigRange.start, sigRange.end),
          category: 'semantic_context',
        }),
      );
      if (items.length >= maxItems) return items;
      const docs = docsForMethodFromLines(splitTextLines(declFile.text), method, declFile.text);
      if (docs) {
        items.push(
          contextItem({
            id: `callee_docs:local:${itemIndex++}`,
            label: 'callee_docs',
            source: currentSourceUri(req).source,
            uri: declFile.uri,
            range: lspRange(declFile.text, docs.start, docs.end),
            text: declFile.text.slice(docs.start, docs.end),
            category: 'semantic_context',
          }),
        );
        if (items.length >= maxItems) return items;
      }
    }
    return items;
  }
  const names = req.project.getDirectMethodNames(className).sort();
  for (const name of names) {
    for (const declaration of req.project.getDirectMethodDeclarations(className, name)) {
      if (!workspaceDeclaration(req, declaration)) continue;
      const signature = methodSignatureText(declaration.file, declaration.method);
      if (!signature) continue;
      const lines = splitTextLines(declaration.file.text);
      const span = signatureSpan(declaration.file, declaration.method);
      const label = options.inline ? 'inline_callee' : 'callee_signature';
      items.push(
        contextItem({
          id: `${label}:class:${itemIndex++}`,
          label,
          source: 'workspace',
          uri: declaration.file.uri,
          range: lspRange(declaration.file.text, span.start, span.end),
          text: declaration.file.text.slice(span.start, span.end),
          category: 'semantic_context',
        }),
      );
      if (items.length >= maxItems) return items;
      if (!options.inline) {
        const docs = docsForMethodFromLines(lines, declaration.method, declaration.file.text);
        if (docs) {
          items.push(
            contextItem({
              id: `callee_docs:class:${itemIndex++}`,
              label: 'callee_docs',
              source: 'workspace',
              uri: declaration.file.uri,
              range: lspRange(declaration.file.text, docs.start, docs.end),
              text: declaration.file.text.slice(docs.start, docs.end),
              category: 'semantic_context',
            }),
          );
          if (items.length >= maxItems) return items;
        }
      }
    }
  }
  return items;
}

export interface BudgetResult {
  ok: boolean;
  items: ContextItem[];
  totalChars: number;
}

export function applyItemBudget(
  items: ContextItem[],
  mandatoryIds: ReadonlySet<string>,
  maxChars: number,
): BudgetResult {
  if (items.length > MAX_ITEMS) return { ok: false, items: [], totalChars: 0 };
  let mandatoryTotal = 0;
  for (const item of items) {
    if (!mandatoryIds.has(item.id)) continue;
    if (item.text.length > MAX_ITEM_CHARS) return { ok: false, items: [], totalChars: 0 };
    mandatoryTotal += item.text.length;
  }
  if (mandatoryTotal > maxChars) return { ok: false, items: [], totalChars: 0 };
  let remainingOptional = maxChars - mandatoryTotal;
  let total = 0;
  const output: ContextItem[] = [];
  for (const item of items) {
    if (mandatoryIds.has(item.id)) {
      output.push(item);
      total += item.text.length;
      continue;
    }
    if (output.length >= MAX_ITEMS) break;
    if (remainingOptional <= 0) continue;
    const maxForItem = Math.min(MAX_ITEM_CHARS, remainingOptional);
    if (maxForItem <= 0) continue;
    if (item.text.length > maxForItem) {
      const truncated = truncateContextItem(item, maxForItem);
      if (!truncated) continue;
      output.push(truncated);
      total += truncated.text.length;
      remainingOptional -= truncated.text.length;
    } else {
      output.push(item);
      total += item.text.length;
      remainingOptional -= item.text.length;
    }
  }
  return { ok: true, items: output, totalChars: total };
}

export function targetBodyItem(
  req: LlmRequestBase,
  file: IndexedFile,
  method: MethodDeclaration,
  maxChars = 4000,
): ContextItem {
  const current = currentSourceUri(req);
  const body = methodBodyText(file, method);
  const truncated = truncateText(body.text, maxChars);
  return contextItem({
    id: 'target_body',
    label: 'target_body',
    source: current.source,
    uri: current.uri,
    range: lspRange(file.text, body.start, body.start + truncated.text.length),
    text: truncated.text,
    category: 'current_code',
    ...(truncated.truncated ? { truncated: true } : {}),
  });
}

export function signatureItem(
  req: LlmRequestBase,
  file: IndexedFile,
  method: MethodDeclaration,
): ContextItem {
  const current = currentSourceUri(req);
  const range = methodSignatureLineRange(file.text, method);
  return contextItem({
    id: 'target_signature',
    label: 'target_signature',
    source: current.source,
    uri: current.uri,
    range: lspRange(file.text, range.start, range.end),
    text: file.text.slice(range.start, range.end),
    category: 'current_code',
  });
}
