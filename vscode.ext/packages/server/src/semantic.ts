import {
  CallSite,
  OptionEntry,
  Range,
  Token,
  offsetToPosition,
} from '@parser3-apus/parser';
import { NormalizedSnapshot, SqlDialect } from '@parser3-apus/catalog';
import { IndexedFile, ProjectIndex } from './project';
import {
  buildProjection,
  callHasSqlOptionEntries,
  isHashSqlOptionEntry,
  lexSqlProjection,
  looksLikeSqlSelectList,
  matchHeuristicSql,
} from './sql';
import { cachedRegExp, matchesAnyGlob } from './util';

export const SEMANTIC_TOKEN_TYPES = [
  'class',
  'method',
  'parameter',
  'variable',
  'property',
  'decorator',
  'string',
  'comment',
  'keyword',
  'number',
  'operator',
] as const;

export const SEMANTIC_TOKEN_MODIFIERS = [
  'declaration',
  'static',
  'defaultLibrary',
  'modification',
] as const;

export const semanticTokensLegend = {
  tokenTypes: [...SEMANTIC_TOKEN_TYPES],
  tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
};

type SemanticType = (typeof SEMANTIC_TOKEN_TYPES)[number];
type SemanticModifier = (typeof SEMANTIC_TOKEN_MODIFIERS)[number];

// Должен совпадать с keyword-правилами syntaxes/parser3.json.
const KEYWORD_CALLS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'case',
  'continue',
  'break',
  'return',
  'eval',
  'process',
]);

interface RawSemanticToken {
  start: number;
  end: number;
  type: SemanticType;
  modifiers: SemanticModifier[];
  priority: number;
}

function modifierMask(modifiers: SemanticModifier[]): number {
  let mask = 0;
  for (const m of modifiers) {
    const idx = SEMANTIC_TOKEN_MODIFIERS.indexOf(m);
    if (idx >= 0) mask |= 1 << idx;
  }
  return mask;
}

interface SqlRegion {
  start: number;
  end: number;
  dialect: SqlDialect;
  mode: 'statement' | 'expression';
  originPriority: number;
  specificity: number;
  confidencePriority: number;
  source: string;
  resultVariables?: string[];
}

function layerPriority(origin: string): number {
  if (origin === 'project') return 3;
  if (origin === 'user') return 2;
  return 1;
}

function parameterForCatalogIndex(
  call: CallSite,
  index: number,
  matches: (parameter: CallSite['parameters'][number]) => boolean,
): CallSite['parameters'][number] | undefined {
  const direct = call.parameters[index];
  if (direct && matches(direct)) return direct;
  const argument = call.arguments[index];
  if (!argument) return undefined;
  return call.parameters.find(
    (parameter) => parameter.argument === argument && matches(parameter),
  );
}

function receiverSpecificity(receiver: { kind: string }): number {
  if (receiver.kind === 'class' || receiver.kind === 'object' || receiver.kind === 'main') return 2;
  return 1;
}

function chooseRegion(existing: SqlRegion | undefined, candidate: SqlRegion): SqlRegion {
  if (!existing) return candidate;
  let chosen: SqlRegion;
  if (candidate.originPriority !== existing.originPriority) {
    chosen = candidate.originPriority > existing.originPriority ? candidate : existing;
  } else if (candidate.specificity !== existing.specificity) {
    chosen = candidate.specificity > existing.specificity ? candidate : existing;
  } else if (candidate.confidencePriority !== existing.confidencePriority) {
    chosen = candidate.confidencePriority > existing.confidencePriority ? candidate : existing;
  } else {
    chosen = existing;
  }
  const variables = new Set([
    ...(existing.resultVariables ?? []),
    ...(candidate.resultVariables ?? []),
  ]);
  if (variables.size === 0) return chosen;
  return { ...chosen, resultVariables: [...variables] };
}

function finalizeSemanticTokens(
  text: string,
  tokens: RawSemanticToken[],
): number[] {
  // Разрешаем перекрытия по приоритету (rem > SQL > общие).
  tokens.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return b.end - a.end;
  });
  const selected: RawSemanticToken[] = [];
  for (const token of tokens) {
    const last = selected[selected.length - 1];
    if (last && token.start < last.end) {
      if (token.priority > last.priority) {
        selected[selected.length - 1] = token;
      }
      continue;
    }
    selected.push(token);
  }
  selected.sort((a, b) => a.start - b.start);

  // Кодируем как LSP semantic tokens (с разбиением по строкам).
  const data: number[] = [];
  let prevLine = 0;
  let prevChar = 0;
  for (const token of selected) {
    // Делим токен по переводам строк, чтобы каждый сегмент оставался на одной строке.
    let segStart = token.start;
    while (segStart < token.end) {
      let segEnd = segStart;
      while (segEnd < token.end && text[segEnd] !== '\n' && text[segEnd] !== '\r') {
        segEnd++;
      }
      if (segEnd > segStart) {
        const pos = offsetToPosition(text, segStart);
        const length = segEnd - segStart;
        const deltaLine = pos.line - prevLine;
        const deltaStart = deltaLine === 0 ? pos.character - prevChar : pos.character;
        const typeIndex = SEMANTIC_TOKEN_TYPES.indexOf(token.type);
        const mods = modifierMask(token.modifiers);
        if (typeIndex >= 0 && length > 0) {
          data.push(deltaLine, deltaStart, length, typeIndex, mods);
          prevLine = pos.line;
          prevChar = pos.character;
        }
      }
      if (segEnd >= token.end) break;
      // Пропускаем перевод строки (\r\n как один или \n).
      if (text[segEnd] === '\r' && text[segEnd + 1] === '\n') segStart = segEnd + 2;
      else segStart = segEnd + 1;
    }
  }
  return data;
}

function callMethodModifiers(
  file: IndexedFile,
  call: CallSite,
  project: ProjectIndex | undefined,
  snapshot: NormalizedSnapshot | undefined,
): SemanticModifier[] {
  const methodMods: SemanticModifier[] = [];
  if (project && snapshot) {
    const resolved = project.resolveCall(file, call);
    if (resolved.catalogDefaultLibrary) methodMods.push('defaultLibrary');
    else if (call.callSyntax === 'main') {
      const cat = snapshot.classByName.get('MAIN');
      if (cat && cat.methods.some((m) => m.name === call.methodName)) {
        methodMods.push('defaultLibrary');
      }
    }
  }
  if (call.callSyntax === 'static') methodMods.push('static');
  return methodMods;
}

function addBaseSemanticTokens(
  file: IndexedFile,
  add: (
    range: Range,
    type: SemanticType,
    modifiers?: SemanticModifier[],
    priority?: number,
  ) => void,
  project?: ProjectIndex,
  snapshot?: NormalizedSnapshot,
): void {
  const text = file.text;
  const parse = file.parse;
  const writeRanges = new Set<string>();
  for (const occ of parse.symbols.variables) {
    if (occ.kind === 'write' && occ.nameRange.end > occ.nameRange.start) {
      writeRanges.add(`${occ.nameRange.start}:${occ.nameRange.end}`);
    }
  }
  const parseTokens = parse.tokens;
  const adjacent = (a: Token, b: Token): boolean => a.end === b.start;
  const hashKeyEnd = (index: number): { end: number; consumed: number } | undefined => {
    if (
      parseTokens[index]?.kind !== 'punctuation' ||
      parseTokens[index].text !== '$' ||
      parseTokens[index + 1]?.kind !== 'punctuation' ||
      parseTokens[index + 1].text !== '.' ||
      !adjacent(parseTokens[index], parseTokens[index + 1])
    ) {
      return undefined;
    }
    const afterDot = parseTokens[index + 2];
    if (!afterDot || !adjacent(parseTokens[index + 1], afterDot)) return undefined;
    let lastIndex: number;
    if (afterDot.kind === 'property') {
      lastIndex = index + 2;
    } else if (afterDot.kind === 'punctuation' && afterDot.text === '[') {
      let depth = 0;
      let closeIndex = -1;
      for (let j = index + 2; j < parseTokens.length; j++) {
        const token = parseTokens[j];
        if (token.kind === 'newline') break;
        if (token.kind !== 'punctuation') continue;
        if (token.text === '[') depth++;
        else if (token.text === ']') {
          depth--;
          if (depth === 0) {
            closeIndex = j;
            break;
          }
        }
      }
      if (closeIndex < 0) return undefined;
      lastIndex = closeIndex;
    } else {
      return undefined;
    }
    while (
      parseTokens[lastIndex + 1]?.kind === 'punctuation' &&
      parseTokens[lastIndex + 1].text === '.' &&
      adjacent(parseTokens[lastIndex], parseTokens[lastIndex + 1]) &&
      parseTokens[lastIndex + 2]?.kind === 'property' &&
      adjacent(parseTokens[lastIndex + 1], parseTokens[lastIndex + 2])
    ) {
      lastIndex += 2;
    }
    return { end: parseTokens[lastIndex].end, consumed: lastIndex - index + 1 };
  };
  for (let i = 0; i < parseTokens.length; i++) {
    const token = parseTokens[i];
    const hashKey = hashKeyEnd(i);
    if (hashKey) {
      add({ start: token.start, end: hashKey.end }, 'property', [], 10);
      i += hashKey.consumed - 1;
      continue;
    }
    if (token.kind === 'variable') {
      const mods: SemanticModifier[] = [];
      if (writeRanges.has(`${token.start}:${token.end}`)) mods.push('modification');
      add(token, 'variable', mods, 10);
    } else if (token.kind === 'property') {
      add(token, 'property', [], 10);
    } else if (token.kind === 'parameter') {
      add(token, 'parameter', ['declaration'], 10);
    } else if (token.kind === 'local') {
      add(token, 'variable', ['declaration'], 10);
    } else if (token.kind === 'directive') {
      add(token, 'decorator', [], 10);
    }
  }
  for (const decl of parse.symbols.classes) {
    add(trimRange(text, decl.nameRange), 'class', ['declaration'], 10);
  }
  for (const method of parse.symbols.methods) {
    if (method.implicitMain || method.nameRange.end <= method.nameRange.start) continue;
    const mods: SemanticModifier[] = ['declaration'];
    if (method.isStatic) mods.push('static');
    add({ start: method.range.start, end: method.nameRange.end }, 'method', mods, 10);
  }
  for (const directive of parse.symbols.useDirectives) {
    add(directive.pathRange, 'string', [], 10);
  }
  for (const directive of parse.symbols.templateDirectives) {
    add(directive.pathRange, 'string', [], 10);
  }
  if (project && snapshot) {
    for (const ref of project.getTemplatePathRefs(file)) {
      add(ref.pathRange, 'string', [], 10);
    }
    for (const usage of project.getTemplateContextUsages(file)) {
      add(usage.range, 'variable', [], 11);
    }
  }
  for (const useCall of parse.symbols.useCalls) {
    if (useCall.pathRange) add(useCall.pathRange, 'string', [], 10);
  }
  for (const ref of parse.symbols.classReferences) {
    if (ref.kind !== 'base') continue;
    const mods: SemanticModifier[] = [];
    const cat = snapshot?.classByName.get(ref.name);
    if (cat && (cat.origin === 'builtin' || cat.origin === 'apus')) mods.push('defaultLibrary');
    add(trimRange(text, ref.nameRange), 'class', mods, 10);
  }
  for (const call of parse.symbols.calls) {
    if (call.isRem) {
      add(call.range, 'comment', [], 100);
      continue;
    }
    if (call.staticField) {
      const methodMods = callMethodModifiers(file, call, project, snapshot);
      add(trimRange(text, call.staticField.classRange), 'variable', [], 10);
      if (call.staticField.fieldRange) add(call.staticField.fieldRange, 'property', [], 10);
      for (const range of call.staticField.propertyNameRanges) {
        add(range, 'property', [], 10);
      }
      add(call.methodRange, 'method', methodMods, 10);
      continue;
    }
    const head = { start: call.range.start, end: call.methodRange.end };
    if (call.receiverKind === 'main' && KEYWORD_CALLS.has(call.methodName)) {
      add(head, 'keyword', [], 10);
      continue;
    }
    add(head, 'method', callMethodModifiers(file, call, project, snapshot), 10);
  }
}

export function computeSemanticTokens(
  file: IndexedFile,
  project: ProjectIndex,
  snapshot: NormalizedSnapshot,
): number[] {
  if (project.isIgnoredPath(file.path)) return [];
  const tokens: RawSemanticToken[] = [];
  const text = file.text;
  const parse = file.parse;

  const add = (
    range: Range,
    type: SemanticType,
    modifiers: SemanticModifier[] = [],
    priority = 10,
  ): void => {
    if (range.end <= range.start) return;
    tokens.push({
      start: range.start,
      end: range.end,
      type,
      modifiers,
      priority,
    });
  };

  addBaseSemanticTokens(file, add, project, snapshot);

  // SQL-регионы (сначала правила каталога, затем эвристический fallback).
  const sqlSettings = snapshot.settings.sql;
  const sqlAllowed = (): boolean => {
    if (sqlSettings.exclude.length > 0 && matchesAnyGlob(file.path, sqlSettings.exclude, project.root)) {
      return false;
    }
    if (
      sqlSettings.include.length > 0 &&
      !matchesAnyGlob(file.path, sqlSettings.include, project.root)
    ) {
      return false;
    }
    return true;
  };
  if (sqlAllowed()) {
    const regions = new Map<string, SqlRegion>();
    const defaultDialect = sqlSettings.defaultDialect ?? 'any';
    const addRegion = (start: number, end: number, region: SqlRegion): void => {
      if (end <= start) return;
      const key = `${start}:${end}`;
      regions.set(key, chooseRegion(regions.get(key), region));
    };
    const catalogMatchedBodyRanges = new Set<string>();
    const activeRules = snapshot.sqlRules.filter((r) => {
      if (r.disabled === true) return false;
      return !(r.files && r.files.length > 0) || matchesAnyGlob(file.path, r.files, project.root);
    });
    const sqlOptionKeysByMethod = new Map<string, Set<string>>();
    for (const rule of activeRules) {
      if (rule.match.kind !== 'option') continue;
      for (const method of rule.match.callMethods) {
        let keys = sqlOptionKeysByMethod.get(method);
        if (!keys) {
          keys = new Set<string>();
          sqlOptionKeysByMethod.set(method, keys);
        }
        for (const key of rule.match.optionKeys) keys.add(key);
      }
    }
    for (const rule of activeRules) {
      if (rule.match.kind === 'method-body') {
        const match = rule.match;
        let pattern: RegExp | undefined;
        if (match.namePattern) {
          pattern = cachedRegExp(match.namePattern);
          if (!pattern) continue;
        }
        for (const method of parse.symbols.methods) {
          if (match.methods && !match.methods.includes(method.name)) continue;
          if (pattern && !pattern.test(method.name)) continue;
          const lineEnd = text.indexOf('\n', method.range.start);
          const bodyStart =
            lineEnd >= 0 && lineEnd < method.range.end ? lineEnd + 1 : method.range.end;
          if (bodyStart >= method.range.end) continue;
          addRegion(bodyStart, method.range.end, {
            start: bodyStart,
            end: method.range.end,
            dialect: rule.sql.dialect ?? defaultDialect,
            mode: rule.sql.mode,
            originPriority: layerPriority(rule.origin),
            specificity: 2,
            confidencePriority: rule.confidence === 'exact' ? 2 : 1,
            source: rule.id,
            ...(match.resultVariables ? { resultVariables: match.resultVariables } : {}),
          });
        }
        continue;
      }
      if (rule.match.kind === 'call') {
        const match = rule.match;
        for (const call of parse.symbols.calls) {
          if (!match.methods.includes(call.methodName)) continue;
          if (match.callSyntax && !match.callSyntax.includes(call.callSyntax)) continue;
          // Сопоставление получателя.
          const rec = match.receiver;
          const receiverMatches = (() => {
            if (rec.kind === 'main') return call.receiverKind === 'main';
            if (call.receiverKind === 'main' || !call.receiverName) return false;
            if (rec.kind === 'class') {
              if (call.receiverKind !== 'class' || !call.className) return false;
              if (rec.classes && !rec.classes.includes(call.className)) return false;
            } else if (rec.kind === 'object') {
              if (call.receiverKind !== 'object' && call.receiverKind !== 'variable') {
                return false;
              }
            }
            const receiverName = call.receiverName;
            if (rec.identifiers && rec.identifiers.length > 0) {
              const chain = (call.receiverSegments ?? receiverName.split('.')).join('.');
              const matchesIdentifier =
                rec.identifiers.includes(receiverName) ||
                rec.identifiers.includes(chain) ||
                rec.identifiers.join('.') === chain;
              if (!matchesIdentifier) return false;
            }
            if (rec.pattern) {
              const pattern = cachedRegExp(rec.pattern);
              if (!pattern || !pattern.test(receiverName)) return false;
            }
            if (rec.excludePattern) {
              const excludePattern = cachedRegExp(rec.excludePattern);
              if (excludePattern && excludePattern.test(receiverName)) return false;
            }
            return true;
          })();
          if (!receiverMatches) continue;
          const bodySyntax = match.body.syntax;
          const primary = parameterForCatalogIndex(
            call,
            match.body.argumentIndex,
            (parameter) => {
              if (bodySyntax === 'code-block') return parameter.syntax === 'curly';
              if (bodySyntax === 'square') return parameter.syntax === 'square';
              if (bodySyntax === 'string') {
                return parameter.syntax === 'square' || parameter.syntax === 'round';
              }
              return ['curly', 'square', 'round'].includes(parameter.syntax);
            },
          );
          if (!primary) continue;
          if (match.body.guard) {
            const guard = match.body.guard;
            const guardParameter = parameterForCatalogIndex(
              call,
              guard.argumentIndex,
              (parameter) =>
                parameter.literalText !== undefined &&
                guard.values.includes(parameter.literalText.trim()),
            );
            if (!guardParameter) continue;
          }
          const bodyParameters = [primary];
          if (
            match.body.syntax === 'square' &&
            (primary.optionEntries?.length ?? 0) === 0
          ) {
            for (let index = primary.index + 1; index < call.parameters.length; index++) {
              const next = call.parameters[index]!;
              if (next.syntax !== 'square' || (next.optionEntries?.length ?? 0) > 0) break;
              bodyParameters.push(next);
            }
          }
          if (match.body.requireSqlLike) {
            const sqlLike = bodyParameters.some((parameter) =>
              looksLikeSqlSelectList(
                buildProjection(parse, parameter.contentRange.start, parameter.contentRange.end),
              ),
            );
            if (
              !sqlLike &&
              !callHasSqlOptionEntries(call, sqlOptionKeysByMethod.get(call.methodName) ?? new Set())
            ) {
              continue;
            }
          }
          for (const parameter of bodyParameters) {
            catalogMatchedBodyRanges.add(
              `${parameter.contentRange.start}:${parameter.contentRange.end}`,
            );
            addRegion(parameter.contentRange.start, parameter.contentRange.end, {
              start: parameter.contentRange.start,
              end: parameter.contentRange.end,
              dialect: rule.sql.dialect ?? defaultDialect,
              mode: rule.sql.mode,
              originPriority: layerPriority(rule.origin),
              specificity: receiverSpecificity(rec),
              confidencePriority: rule.confidence === 'exact' ? 2 : 1,
              source: rule.id,
            });
          }
        }
      } else {
        const match = rule.match;
        for (const call of parse.symbols.calls) {
          if (!match.callMethods.includes(call.methodName)) continue;
          for (const arg of call.arguments) {
            const roots = arg.optionEntries ?? [];
            const visit = (entry: OptionEntry, depth: number): void => {
              if (match.optionKeys.includes(entry.key) && !isHashSqlOptionEntry(entry)) {
                const valueKind = entry.valueSyntax === 'curly' ? 'code-block' : 'string';
                if (match.valueSyntax.includes(valueKind)) {
                  addRegion(entry.valueContentRange.start, entry.valueContentRange.end, {
                    start: entry.valueContentRange.start,
                    end: entry.valueContentRange.end,
                    dialect: rule.sql.dialect ?? defaultDialect,
                    mode: rule.sql.mode,
                    originPriority: layerPriority(rule.origin),
                    specificity: 2,
                    confidencePriority: rule.confidence === 'exact' ? 2 : 1,
                    source: rule.id,
                  });
                }
              }
              if (match.nested && entry.entries) {
                for (const child of entry.entries) visit(child, depth + 1);
              }
            };
            for (const entry of roots) visit(entry, 0);
          }
        }
      }
    }
    // Эвристический fallback.
    if (sqlSettings.heuristic.enabled) {
      for (const call of parse.symbols.calls) {
        const heuristic = matchHeuristicSql(call, parse);
        if (!heuristic) continue;
        const parameter = call.parameters[heuristic.argumentIndex];
        if (!parameter) continue;
        const key = `${parameter.contentRange.start}:${parameter.contentRange.end}`;
        if (catalogMatchedBodyRanges.has(key) || regions.has(key)) continue;
        addRegion(parameter.contentRange.start, parameter.contentRange.end, {
          start: parameter.contentRange.start,
          end: parameter.contentRange.end,
          dialect: defaultDialect,
          mode: heuristic.mode,
          originPriority: 0,
          specificity: 0,
          confidencePriority: 0,
          source: 'heuristic',
        });
      }
    }
    for (const region of regions.values()) {
      const projection = buildProjection(parse, region.start, region.end, {
        resultVariables: region.resultVariables,
      });
      const sqlTokens = lexSqlProjection(projection, region.dialect);
      for (const t of sqlTokens) {
        if (t.end <= t.start) continue;
        add(
          { start: t.start, end: t.end },
          t.type as SemanticType,
          [],
          50,
        );
      }
    }
  }

  return finalizeSemanticTokens(text, tokens);
}


export function computeLocalSemanticTokens(file: IndexedFile): number[] {
  const tokens: RawSemanticToken[] = [];
  const add = (
    range: Range,
    type: SemanticType,
    modifiers: SemanticModifier[] = [],
    priority = 10,
  ): void => {
    if (range.end <= range.start) return;
    tokens.push({ start: range.start, end: range.end, type, modifiers, priority });
  };
  addBaseSemanticTokens(file, add);
  const parse = file.parse;
  for (const call of parse.symbols.calls) {
    const heuristic = matchHeuristicSql(call, parse);
    if (!heuristic) continue;
    const parameter = call.parameters[heuristic.argumentIndex];
    if (!parameter) continue;
    const start = parameter.contentRange.start;
    const end = parameter.contentRange.end;
    if (end <= start) continue;
    const projection = buildProjection(parse, start, end);
    for (const token of lexSqlProjection(projection, 'any')) {
      if (token.end <= token.start) continue;
      add({ start: token.start, end: token.end }, token.type as SemanticType, [], 50);
    }
  }
  return finalizeSemanticTokens(file.text, tokens);
}

function trimRange(text: string, range: Range): Range {
  let start = range.start;
  let end = range.end;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return { start, end };
}
