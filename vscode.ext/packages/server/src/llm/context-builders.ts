import { MethodDeclaration, Range as ParserRange } from '@parser3-apus/parser';
import type { ContextItem, Range } from '@parser3-apus/llm-contract';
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
  currentSourceUri,
  docsForMethodFromLines,
  lspRange,
  methodBodyText,
  methodSignatureLineRange,
  methodSignatureText,
  textOf,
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
  const id = options.inline ? 'inline_option' : 'option_model';
  return {
    ok: true,
    items: [
      contextItem({
        id,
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
    const signature = methodSignatureText(declaration.file, declaration.method);
    if (!signature) return;
    const lines = splitTextLines(declaration.file.text);
    const sigLineIndex = lines.findIndex(
      (line) => declaration.method.range.start >= line.start && declaration.method.range.start < line.end,
    );
    const sigLineStart = sigLineIndex >= 0 ? lines[sigLineIndex]!.start : declaration.method.range.start;
    const sigEnd = methodSignatureLineRange(declaration.file.text, declaration.method).end;
    const label = options.inline ? 'inline_callee' : 'callee_signature';
    items.push(
      contextItem({
        id: `${label}:${index}`,
        label,
        source: 'workspace',
        uri: declaration.file.uri,
        range: lspRange(declaration.file.text, sigLineStart, sigEnd),
        text: declaration.file.text.slice(sigLineStart, sigEnd).replace(/\r$/, ''),
        category: 'semantic_context',
      }),
    );
    if (options.inline) return;
    const docs = docsForMethodFromLines(lines, declaration.method);
    if (docs) {
      items.push(
        contextItem({
          id: `callee_docs:${index}`,
          label: 'callee_docs',
          source: 'workspace',
          uri: declaration.file.uri,
          range: lspRange(declaration.file.text, docs.start, docs.end),
          text: docs.text,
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
    const docs = docsForMethodFromLines(lines, method);
    if (!docs) continue;
    items.push(
      contextItem({
        id: `neighbor_docs:${items.length}`,
        label: 'neighbor_docs',
        source: 'workspace',
        uri: file.uri,
        range: lspRange(file.text, docs.start, docs.end),
        text: docs.text,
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
  if (!req.project) {
    for (const method of declFile.parse.symbols.methods) {
      if (method.implicitMain || method.className !== className) continue;
      const signature = methodSignatureText(declFile, method);
      if (!signature) continue;
      const sigRange = methodSignatureLineRange(declFile.text, method);
      items.push(
        contextItem({
          id: `callee_signature:local:${method.name}`,
          label: 'callee_signature',
          source: currentSourceUri(req).source,
          uri: declFile.uri,
          range: lspRange(declFile.text, sigRange.start, sigRange.end),
          text: declFile.text.slice(sigRange.start, sigRange.end).replace(/\r$/, ''),
          category: 'semantic_context',
        }),
      );
      if (items.length >= maxItems) return items;
      const docs = docsForMethodFromLines(splitTextLines(declFile.text), method);
      if (docs) {
        items.push(
          contextItem({
            id: `callee_docs:local:${method.name}`,
            label: 'callee_docs',
            source: currentSourceUri(req).source,
            uri: declFile.uri,
            range: lspRange(declFile.text, docs.start, docs.end),
            text: docs.text,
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
      const sigLineIndex = lines.findIndex(
        (line) =>
          declaration.method.range.start >= line.start &&
          declaration.method.range.start < line.end,
      );
      const sigStart =
        sigLineIndex >= 0 ? lines[sigLineIndex]!.start : declaration.method.range.start;
      const sigEnd = methodSignatureLineRange(declaration.file.text, declaration.method).end;
      const label = options.inline ? 'inline_callee' : 'callee_signature';
      items.push(
        contextItem({
          id: `${label}:class:${name}`,
          label,
          source: 'workspace',
          uri: declaration.file.uri,
          range: lspRange(declaration.file.text, sigStart, sigEnd),
          text: declaration.file.text.slice(sigStart, sigEnd).replace(/\r$/, ''),
          category: 'semantic_context',
        }),
      );
      if (items.length >= maxItems) return items;
      if (!options.inline) {
        const docs = docsForMethodFromLines(lines, declaration.method);
        if (docs) {
          items.push(
            contextItem({
              id: `callee_docs:class:${name}`,
              label: 'callee_docs',
              source: 'workspace',
              uri: declaration.file.uri,
              range: lspRange(declaration.file.text, docs.start, docs.end),
              text: docs.text,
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
  const mandatory = items.filter((item) => mandatoryIds.has(item.id));
  const optional = items.filter((item) => !mandatoryIds.has(item.id));
  if (mandatory.length > MAX_ITEMS) return { ok: false, items: [], totalChars: 0 };
  let total = 0;
  const output: ContextItem[] = [];
  for (const item of mandatory) {
    if (item.text.length > MAX_ITEM_CHARS) return { ok: false, items: [], totalChars: 0 };
    total += item.text.length;
    if (total > maxChars) return { ok: false, items: [], totalChars: 0 };
    output.push(item);
  }
  for (const item of optional) {
    if (output.length >= MAX_ITEMS) break;
    const remaining = maxChars - total;
    if (remaining <= 0) break;
    const maxForItem = Math.min(MAX_ITEM_CHARS, remaining);
    if (item.text.length > maxForItem) {
      if (maxForItem <= 0) continue;
      const truncated = truncateText(item.text, maxForItem);
      if (!truncated.text) continue;
      output.push({ ...item, text: truncated.text, truncated: true });
      total += truncated.text.length;
    } else {
      output.push(item);
      total += item.text.length;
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

export function docsItemForLines(
  req: LlmRequestBase,
  id: string,
  label: 'target_docs' | 'neighbor_docs' | 'callee_docs' | 'diagnostic',
  text: string,
  range: ParserRange,
  category: 'current_code' | 'semantic_context' | 'diagnostics',
): ContextItem {
  const current = currentSourceUri(req);
  return contextItem({
    id,
    label,
    source: current.source,
    uri: current.uri,
    range: lspRange(req.file.text, range.start, range.end),
    text,
    category,
  });
}

export function filePathWithBudget(
  req: LlmRequestBase,
  item: ContextItem,
): ContextItem {
  return item;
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
    text: file.text.slice(range.start, range.end).replace(/\r$/, ''),
    category: 'current_code',
  });
}
