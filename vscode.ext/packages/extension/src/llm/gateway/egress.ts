import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  FEATURE_CONTEXT_CONTRACT,
  MAX_ITEM_CHARS,
  MAX_ITEMS,
  MAX_PROMPT_CHARS,
  compileGlob,
  isSensitivePath,
  matchCompiledGlob,
  parseGitignoreRules,
  parseStrictFileUri,
  validateExcludePatterns,
} from '@parser3-apus/llm-contract';
import type {
  ContextItem,
  ContextLabel,
  DataCategory,
  DataCategoryWithProbe,
  LlmFeature,
  ProvenanceSource,
} from '@parser3-apus/llm-contract';
import type { GatewayHost, ResolvedSettings, StoredEndpointConsent } from './types';

const LABEL_CATEGORY: Readonly<Record<ContextLabel, DataCategory>> = Object.freeze({
  file_path: 'file_paths',
  target_signature: 'current_code',
  target_docs: 'current_code',
  target_body: 'current_code',
  class_header: 'semantic_context',
  option_model: 'semantic_context',
  callee_signature: 'semantic_context',
  callee_docs: 'semantic_context',
  catalog_fact: 'semantic_context',
  neighbor_docs: 'semantic_context',
  diagnostic: 'diagnostics',
  inline_scope: 'current_code',
  inline_prefix: 'current_code',
  inline_suffix: 'current_code',
  inline_callee: 'semantic_context',
  inline_option: 'semantic_context',
  inline_catalog: 'semantic_context',
});

const CATALOG_LABELS = new Set<ContextLabel>(['catalog_fact', 'inline_catalog']);

export interface FilterItemStats {
  readonly dropped: Record<string, number>;
}

export interface EgressFilterResult {
  readonly ok: true;
  readonly items: readonly ContextItem[];
  readonly droppedCounts: Readonly<Record<string, number>>;
  readonly currentPath?: string;
}

export interface EgressFilterError {
  readonly ok: false;
  readonly code: 'sourceNotAllowed' | 'filterFailed' | 'limitExceeded' | 'requiredItemMissing' | 'categoryNotAllowed';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function lstatOrMissing(filePath: string): 'missing' | 'ok' | 'error' {
  try {
    fs.lstatSync(filePath);
    return 'ok';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
    return 'error';
  }
}

function readRegularTextInsideRoot(
  filePath: string,
  rootReal: string,
  platform: NodeJS.Platform,
  maxBytes = 256 * 1024,
): { ok: true; text: string } | { ok: false; missing?: boolean } {
  const stat = lstatOrMissing(filePath);
  if (stat === 'missing') return { ok: false, missing: true };
  if (stat === 'error') return { ok: false };
  try {
    const lstat = fs.lstatSync(filePath);
    if (lstat.isSymbolicLink()) {
      const real = fs.realpathSync(filePath);
      if (!isInside(real, rootReal, platform)) return { ok: false };
      const targetStat = fs.statSync(filePath);
      if (!targetStat.isFile()) return { ok: false };
    } else if (!lstat.isFile()) {
      return { ok: false };
    }
    if (fs.statSync(filePath).size > maxBytes) return { ok: false };
    const buffer = fs.readFileSync(filePath);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return { ok: true, text };
  } catch {
    return { ok: false };
  }
}

function isInside(candidate: string, root: string, platform: NodeJS.Platform): boolean {
  const fold = (value: string): string =>
    platform === 'win32' || platform === 'darwin' ? value.toLowerCase() : value;
  const c = fold(path.resolve(candidate));
  const r = fold(path.resolve(root));
  if (c === r) return true;
  return c.startsWith(r.endsWith(path.sep) ? r : `${r}${path.sep}`);
}

function readCatalogRules(rootReal: string, platform: NodeJS.Platform): {
  ok: true;
  include?: readonly RegExp[];
  exclude?: readonly RegExp[];
} | { ok: false } {
  const catalogPath = path.join(rootReal, '.parser3-apus', 'catalog.json');
  const result = readRegularTextInsideRoot(catalogPath, rootReal, platform, 1024 * 1024);
  if (!result.ok) {
    if (result.missing) return { ok: true };
    return { ok: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.text);
  } catch {
    return { ok: false };
  }
  if (!isPlainRecord(parsed)) return { ok: false };
  const toRegex = (value: unknown): RegExp[] | undefined | false => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) return false;
    const regexes: RegExp[] = [];
    for (const entry of value) {
      if (typeof entry !== 'string' || !entry) return false;
      regexes.push(compileGlob(entry, { caseInsensitive: true }).regex);
    }
    return regexes;
  };
  const include = toRegex(parsed.include);
  const exclude = toRegex(parsed.exclude);
  if (include === false || exclude === false) return { ok: false };
  return { ok: true, include, exclude };
}

function gitExcludeRules(
  rootReal: string,
  fileDir: string,
  platform: NodeJS.Platform,
): { ok: true; rules: ReturnType<typeof parseGitignoreRules> } | { ok: false } {
  let current = fileDir;
  while (isInside(current, rootReal, platform)) {
    const gitPath = path.join(current, '.git');
    const exists = lstatOrMissing(gitPath);
    if (exists === 'error') return { ok: false };
    if (exists === 'ok') {
      try {
        const lstat = fs.lstatSync(gitPath);
        if (lstat.isSymbolicLink()) return { ok: false };
        let gitDir = gitPath;
        if (lstat.isFile()) {
          const source = readRegularTextInsideRoot(gitPath, rootReal, platform, 64 * 1024);
          if (!source.ok) return { ok: false };
          const match = /^gitdir:\s*(.+?)\s*$/i.exec(source.text.trim());
          if (!match) return { ok: false };
          gitDir = path.resolve(current, match[1]!);
          if (!isInside(gitDir, rootReal, platform)) return { ok: false };
          const realGitDir = fs.realpathSync(gitDir);
          if (!isInside(realGitDir, rootReal, platform)) return { ok: false };
          gitDir = realGitDir;
        } else if (!lstat.isDirectory()) {
          return { ok: false };
        }
        const infoPath = path.join(gitDir, 'info');
        const infoState = lstatOrMissing(infoPath);
        if (infoState === 'error') return { ok: false };
        if (infoState === 'ok') {
          const infoStat = fs.lstatSync(infoPath);
          if (infoStat.isSymbolicLink()) {
            const realInfo = fs.realpathSync(infoPath);
            if (!isInside(realInfo, rootReal, platform)) return { ok: false };
          } else if (!infoStat.isDirectory()) {
            return { ok: false };
          }
        }
        const excludePath = path.join(gitDir, 'info', 'exclude');
        const result = readRegularTextInsideRoot(excludePath, rootReal, platform, 256 * 1024);
        if (!result.ok) {
          if (result.missing) return { ok: true, rules: [] };
          return { ok: false };
        }
        return {
          ok: true,
          rules: parseGitignoreRules(result.text, platform === 'win32' || platform === 'darwin'),
        };
      } catch {
        return { ok: false };
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return { ok: true, rules: [] };
}

function readGitignoreChain(
  rootReal: string,
  fileDir: string,
  platform: NodeJS.Platform,
): { ok: true; rules: ReturnType<typeof parseGitignoreRules> } | { ok: false } {
  const dirs: string[] = [];
  let current = fileDir;
  while (isInside(current, rootReal, platform)) {
    dirs.push(current);
    if (path.resolve(current) === path.resolve(rootReal)) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const rules: ReturnType<typeof parseGitignoreRules>[] = [];
  for (const dir of dirs.reverse()) {
    const ignorePath = path.join(dir, '.gitignore');
    const result = readRegularTextInsideRoot(ignorePath, rootReal, platform);
    if (!result.ok) {
      if (result.missing) continue;
      return { ok: false };
    }
    rules.push(parseGitignoreRules(result.text, platform === 'win32' || platform === 'darwin'));
  }
  return { ok: true, rules: rules.flat() };
}

function isIgnoredByRules(
  relativeToRoot: string,
  rules: readonly ReturnType<typeof parseGitignoreRules>[number][],
): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (matchCompiledGlob(rule.compiled, relativeToRoot)) ignored = !rule.negated;
  }
  return ignored;
}

export interface EvaluatedPath {
  readonly ok: true;
  readonly relativePath: string;
  readonly rootReal: string;
}

export type PathEvaluation =
  | EvaluatedPath
  | { readonly ok: false; readonly code: 'sourceNotAllowed' | 'filterFailed' };

export function selectWorkspaceRoot(roots: readonly string[], targetPath: string, platform: NodeJS.Platform): string | undefined {
  let best: string | undefined;
  for (const root of roots) {
    if (isInside(targetPath, root, platform)) {
      if (!best || path.resolve(root).length > path.resolve(best).length) best = root;
    }
  }
  return best;
}

export function evaluateWorkspacePath(
  host: Pick<GatewayHost, 'getWorkspaceRoots' | 'platform'>,
  targetPath: string,
  settings: Pick<ResolvedSettings, 'exclude'>,
): PathEvaluation {
  const platform = host.platform ?? process.platform;
  const roots = host.getWorkspaceRoots();
  const lexicalRoot = selectWorkspaceRoot(roots, targetPath, platform);
  if (!lexicalRoot) return { ok: false, code: 'sourceNotAllowed' };
  let rootReal: string;
  let targetReal: string;
  try {
    rootReal = fs.realpathSync(lexicalRoot);
    targetReal = fs.realpathSync(targetPath);
  } catch {
    return { ok: false, code: 'filterFailed' };
  }
  if (!isInside(targetReal, rootReal, platform)) return { ok: false, code: 'sourceNotAllowed' };
  const relative = path.relative(rootReal, targetReal).split(path.sep).join('/');
  const lexicalRelative = path.relative(path.resolve(lexicalRoot), path.resolve(targetPath)).split(path.sep).join('/');
  if (isSensitivePath(relative) || isSensitivePath(lexicalRelative)) {
    return { ok: false, code: 'sourceNotAllowed' };
  }
  const exclude = validateExcludePatterns(settings.exclude);
  if (!exclude.ok) return { ok: false, code: 'filterFailed' };
  const excludeGlobs = exclude.patterns.map((pattern) =>
    compileGlob(pattern, { caseInsensitive: platform === 'win32' || platform === 'darwin' }),
  );
  if (
    excludeGlobs.some(
      (glob) =>
        matchCompiledGlob(glob, relative) || matchCompiledGlob(glob, lexicalRelative),
    )
  ) {
    return { ok: false, code: 'sourceNotAllowed' };
  }
  const catalog = readCatalogRules(rootReal, platform);
  if (!catalog.ok) return { ok: false, code: 'filterFailed' };
  if (catalog.exclude?.some((regex) => regex.test(relative))) return { ok: false, code: 'sourceNotAllowed' };
  if (catalog.include && catalog.include.length > 0 && !catalog.include.some((regex) => regex.test(relative))) {
    return { ok: false, code: 'sourceNotAllowed' };
  }
  const fileDir = path.dirname(targetReal);
  const gitignore = readGitignoreChain(rootReal, fileDir, platform);
  if (!gitignore.ok) return { ok: false, code: 'filterFailed' };
  const gitExclude = gitExcludeRules(rootReal, fileDir, platform);
  if (!gitExclude.ok) return { ok: false, code: 'filterFailed' };
  const allRules = [...gitignore.rules, ...gitExclude.rules];
  if (isIgnoredByRules(relative, allRules)) return { ok: false, code: 'sourceNotAllowed' };
  return { ok: true, relativePath: relative, rootReal };
}

function labelCategoryValid(label: ContextLabel, category: DataCategory): boolean {
  return LABEL_CATEGORY[label] === category;
}

function validItemShape(item: unknown): item is ContextItem {
  if (!isPlainRecord(item)) return false;
  if (typeof item.id !== 'string' || item.id.length === 0 || item.id.length > 128) return false;
  if (typeof item.text !== 'string') return false;
  if (typeof item.uri !== 'string' || item.uri.length === 0 || item.uri.length > 2048) return false;
  if (typeof item.label !== 'string' || !(item.label in LABEL_CATEGORY)) return false;
  if (typeof item.category !== 'string' || typeof item.source !== 'string') return false;
  if (item.range !== undefined && (!isPlainRecord(item.range))) return false;
  return true;
}

function itemSourceAllowed(
  host: GatewayHost,
  item: ContextItem,
  currentUri: string,
  currentPath: string | undefined,
  settings: ResolvedSettings,
): { ok: true; relativePath?: string } | { ok: false; code: 'sourceNotAllowed' | 'filterFailed' } {
  const platform = host.platform ?? process.platform;
  const source = item.source as ProvenanceSource;
  if (CATALOG_LABELS.has(item.label)) {
    if (source !== 'catalogBuiltin' && source !== 'catalogProject') {
      return { ok: false, code: 'sourceNotAllowed' };
    }
  } else if (source === 'catalogBuiltin' || source === 'catalogProject' || source === 'catalogUser' || source === 'external') {
    return { ok: false, code: 'sourceNotAllowed' };
  }
  if (source === 'untitled') {
    if (item.uri !== currentUri || !currentUri.startsWith('untitled:')) {
      return { ok: false, code: 'sourceNotAllowed' };
    }
    if (item.uri.includes('?') || item.uri.includes('#')) return { ok: false, code: 'sourceNotAllowed' };
    if (item.label === 'file_path' && item.text !== 'untitled') {
      return { ok: false, code: 'sourceNotAllowed' };
    }
    return { ok: true };
  }
  if (source === 'catalogBuiltin') {
    const expectedHash = host.getBuiltinCatalogHash?.();
    if (
      item.uri !== 'parser3-apus-catalog://builtin' ||
      !expectedHash ||
      !/^[0-9a-f]{64}$/i.test(item.assetHash ?? '') ||
      item.assetHash!.toLowerCase() !== expectedHash.toLowerCase()
    ) {
      return { ok: false, code: 'sourceNotAllowed' };
    }
    return { ok: true };
  }
  const parsed = parseStrictFileUri(item.uri, platform);
  if (!parsed.ok) return { ok: false, code: 'sourceNotAllowed' };
  const evaluated = evaluateWorkspacePath(host, parsed.path, settings);
  if (!evaluated.ok) return evaluated;
  if (source === 'catalogProject') {
    const expected = path.join(evaluated.rootReal, '.parser3-apus', 'catalog.json');
    try {
      const real = fs.realpathSync(parsed.path);
      if (path.resolve(real) !== path.resolve(expected)) return { ok: false, code: 'sourceNotAllowed' };
    } catch {
      return { ok: false, code: 'filterFailed' };
    }
    return { ok: true, relativePath: '.parser3-apus/catalog.json' };
  }
  if (source !== 'workspace') return { ok: false, code: 'sourceNotAllowed' };
  if (item.label === 'file_path') {
    if (parsed.path !== currentPath) return { ok: false, code: 'sourceNotAllowed' };
    if (item.text !== evaluated.relativePath && item.text !== 'untitled') {
      return { ok: false, code: 'sourceNotAllowed' };
    }
  }
  return { ok: true, relativePath: evaluated.relativePath };
}

export interface PrepareContextOptions {
  readonly feature: LlmFeature;
  readonly current: { readonly uri: string; readonly version: number };
  readonly items: readonly ContextItem[];
  readonly contextFlags?: Readonly<Record<string, boolean>>;
}

export function filterContextItems(
  host: GatewayHost,
  settings: ResolvedSettings,
  consent: StoredEndpointConsent | undefined,
  options: PrepareContextOptions,
): EgressFilterResult | EgressFilterError {
  const contract = FEATURE_CONTEXT_CONTRACT[options.feature];
  if (!Array.isArray(options.items)) return { ok: false, code: 'sourceNotAllowed' };
  if (options.items.length > MAX_ITEMS) return { ok: false, code: 'limitExceeded' };
  const openDoc = host.getOpenDocument(options.current.uri);
  if (!openDoc || openDoc.uri !== options.current.uri || openDoc.version !== options.current.version) {
    return { ok: false, code: 'sourceNotAllowed' };
  }
  let currentPath: string | undefined;
  if (options.current.uri.startsWith('untitled:')) {
    if (options.current.uri.includes('?') || options.current.uri.includes('#')) {
      return { ok: false, code: 'sourceNotAllowed' };
    }
    if (options.feature === 'inline_auto') {
      // Автоматический inline не запускается в untitled-документах.
      return { ok: false, code: 'sourceNotAllowed' };
    }
  } else {
    const platform = host.platform ?? process.platform;
    const parsed = parseStrictFileUri(options.current.uri, platform);
    if (!parsed.ok) return { ok: false, code: 'sourceNotAllowed' };
    currentPath = parsed.path;
    const evaluated = evaluateWorkspacePath(host, parsed.path, settings);
    if (!evaluated.ok) return { ok: false, code: evaluated.code };
  }
  if (!consent) return { ok: false, code: 'categoryNotAllowed' };
  for (const required of contract.requiredConsentCategories) {
    if (!consent.allowedCategories.includes(required)) {
      return { ok: false, code: 'categoryNotAllowed' };
    }
  }
  const dropped: Record<string, number> = {};
  const bump = (key: string) => {
    dropped[key] = (dropped[key] ?? 0) + 1;
  };
  const requiredLabels = new Set<ContextLabel>(contract.requiredItems);
  for (const label of contract.conditionalRequiredItems) {
    if (options.contextFlags?.[label] === true) requiredLabels.add(label);
  }
  const filtered: ContextItem[] = [];
  for (const raw of options.items) {
    if (!validItemShape(raw)) {
      return { ok: false, code: 'sourceNotAllowed' };
    }
    const item = raw;
    if (!contract.allowedLabels.includes(item.label) || !contract.allowedCategories.includes(item.category)) {
      bump('notAllowed');
      continue;
    }
    if (!labelCategoryValid(item.label, item.category)) {
      bump('labelCategory');
      continue;
    }
    if (item.category === 'diagnostics' && options.feature === 'docs') {
      bump('category');
      continue;
    }
    const sourceResult = itemSourceAllowed(host, item, options.current.uri, currentPath, settings);
    if (!sourceResult.ok) {
      if (options.feature === 'inline_auto') {
        bump('source');
        continue;
      }
      return { ok: false, code: sourceResult.code };
    }
    filtered.push(item);
  }
  const presentLabels = new Set(filtered.map((item) => item.label));
  for (const label of requiredLabels) {
    if (!presentLabels.has(label)) return { ok: false, code: 'requiredItemMissing' };
  }
  let total = 0;
  const kept: ContextItem[] = [];
  const droppedOptional: Record<string, number> = { ...dropped };
  for (const item of filtered) {
    const required = requiredLabels.has(item.label);
    if (item.text.length > MAX_ITEM_CHARS) {
      if (required) return { ok: false, code: 'limitExceeded' };
      droppedOptional.truncated = (droppedOptional.truncated ?? 0) + 1;
      continue;
    }
    if (total + item.text.length > MAX_PROMPT_CHARS) {
      if (required) return { ok: false, code: 'limitExceeded' };
      droppedOptional.limit = (droppedOptional.limit ?? 0) + 1;
      continue;
    }
    total += item.text.length;
    kept.push(item);
  }
  if (kept.length > MAX_ITEMS) return { ok: false, code: 'limitExceeded' };
  return { ok: true, items: kept, droppedCounts: droppedOptional, currentPath };
}

export function metadataForItems(items: readonly ContextItem[]): readonly {
  id: string;
  label: ContextLabel;
  category: DataCategory;
  truncated?: boolean;
}[] {
  return Object.freeze(
    items.map((item) =>
      Object.freeze({
        id: item.id,
        label: item.label,
        category: item.category,
        ...(item.truncated ? { truncated: true } : {}),
      }),
    ),
  );
}
