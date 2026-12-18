import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import {
  CallSite,
  CstNode,
  ClassDeclaration,
  ClassReference,
  IncludeCall,
  IncludeDirective,
  MethodDeclaration,
  ParseResult,
  Range,
  UseCall,
  offsetToPosition,
  parse,
} from '@parser3-apus/parser';
import { NormalizedSnapshot, findMethod as findCatalogMethod } from '@parser3-apus/catalog';
import { compareLocations, matchesAnyGlob } from './util';

export interface TextRangeLocation {
  uri: string;
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

export interface IndexedFile {
  path: string;
  uri: string;
  text: string;
  parse: ParseResult;
  external: boolean;
}

export interface IncludeEdge {
  fromPath: string;
  fromUri: string;
  kind: 'use-directive' | 'use-call';
  targetPath: string;
  targetUri: string;
  sourceRange: Range;
  rawPath: string;
}

export interface ProjectMethodDeclaration {
  file: IndexedFile;
  method: MethodDeclaration;
}

export interface ProjectClassDeclaration {
  file: IndexedFile;
  decl: ClassDeclaration;
}

export interface CallResolution {
  projectDeclarations: ProjectMethodDeclaration[];
  catalogClass?: string;
  catalogMethod?: string;
  catalogDefaultLibrary?: boolean;
  assumedInt?: boolean;
}

export interface ChainModuleBinding {
  name: string;
  className: string;
  file: IndexedFile;
  range: Range;
}

export interface ChainPropertyTarget {
  className: string;
  binding: ChainModuleBinding;
}

export interface WorkspaceContext {
  snapshot: NormalizedSnapshot;
}

function toUri(filePath: string): string {
  return pathToFileURL(filePath).href;
}

function canonicalPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export function rangeToLsp(file: IndexedFile, range: Range): TextRangeLocation['range'] {
  return {
    start: offsetToPosition(file.text, range.start),
    end: offsetToPosition(file.text, range.end),
  };
}

export function locationAt(file: IndexedFile, range: Range): TextRangeLocation {
  return { uri: file.uri, range: rangeToLsp(file, range) };
}



export function extractClassPathLiterals(text: string): string[] {
  const results: string[] = [];
  // Сканировать только тела @auto/@conf? Статическое извлечение из всего auto.p
  // подходит: литеральные присваивания $CLASS_PATH однозначны; вычисляемые
  // (с $ внутри) игнорируются.
  let index = 0;
  while (true) {
    const pos = text.indexOf('$CLASS_PATH', index);
    if (pos < 0) break;
    index = pos + '$CLASS_PATH'.length;
    let i = index;
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] !== '[') continue;
    // Ищем парную ], учитывая скобки и кавычки.
    const open = i;
    let depth = 0;
    let j = open;
    for (; j < text.length; j++) {
      const ch = text[j];
      if (ch === '^') {
        j++;
        continue;
      }
      if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (j >= text.length) continue;
    const content = text.slice(open + 1, j);
    if (content.includes('append') || /\[[^\]]*\$/.test(content)) continue;
    // Табличная форма: ^table::create{...}
    const tableMatch = /\^table::create\s*(?:\[[^\]]*\])?\s*\{/.exec(content);
    if (tableMatch) {
      const braceOpen = content.indexOf('{', tableMatch.index);
      let braceDepth = 0;
      let k = braceOpen;
      for (; k < content.length; k++) {
        if (content[k] === '^') {
          k++;
          continue;
        }
        if (content[k] === '{') braceDepth++;
        else if (content[k] === '}') {
          braceDepth--;
          if (braceDepth === 0) break;
        }
      }
      const body = content.slice(braceOpen + 1, k);
      const lines = body.split(/\r?\n/);
      for (let li = 0; li < lines.length; li++) {
        const line = lines[li];
        if (li === 0) {
          // Строка заголовка table::create (например, "path")
          const firstCell = line.split(/[\t ]/)[0]?.trim() ?? '';
          if (firstCell === 'path' || firstCell === 'class_path' || firstCell === 'column') continue;
        }
        if (!line.trim() || line.trim().startsWith('#')) continue;
        const cell = line.split(/[\t ]+/)[0]?.trim();
        if (cell && !cell.includes('$') && !cell.includes('^')) results.push(cell);
      }
      continue;
    }
    // Строковая форма: $CLASS_PATH[/lib] или $CLASS_PATH[lib]
    const trimmed = content.trim();
    if (trimmed && !trimmed.includes('$') && !trimmed.includes('^') && !/[{}]/.test(trimmed)) {
      results.push(trimmed);
    }
  }
  return results;
}

function canonicalUriPath(uri: string): string | undefined {
  try {
    return canonicalPath(fileURLToPath(uri));
  } catch {
    return undefined;
  }
}

export class ProjectIndex {
  readonly root: string;
  private snapshot: NormalizedSnapshot;
  private files = new Map<string, IndexedFile>();
  private parseCache = new Map<string, { text: string; parse: ParseResult }>();
  private overlays = new Map<string, { uri: string; text: string; parse: ParseResult }>();
  private indexInclude: string[] = [];
  private indexExclude: string[] = [];
  private indexConfigKey = '';
  private classPathSourcePaths = new Set<string>();
  private edges: IncludeEdge[] = [];
  private classDeclsByName = new Map<string, ProjectClassDeclaration[]>();
  private methodsByClass = new Map<string, Map<string, ProjectMethodDeclaration[]>>();
  private baseByClass = new Map<string, string[]>();
  private chainClasses = new Set<string>();
  private mixinsByClass = new Map<string, Set<string>>();
  private modulesByClass = new Map<string, Map<string, ChainModuleBinding>>();
  private exportedFieldsByClass = new Map<
    string,
    Map<string, { file: IndexedFile; range: Range }>
  >();
  private variableClassTypes = new Map<string, Set<string>>();
  private documentRoot: string;
  private classPath: string[];
  private hasCustomUse = false;
  private initialized = false;

  constructor(root: string, snapshot: NormalizedSnapshot) {
    this.root = canonicalPath(root);
    this.snapshot = snapshot;
    this.documentRoot = path.resolve(this.root, snapshot.project.documentRoot ?? '.');
    this.classPath = [];
  }

  getSnapshot(): NormalizedSnapshot {
    return this.snapshot;
  }

  private projectConfigKey(snapshot: NormalizedSnapshot, docRoot: string): string {
    return JSON.stringify([
      docRoot,
      snapshot.project.classPathRoots ?? [],
      snapshot.project.include ?? [],
      snapshot.project.exclude ?? [],
    ]);
  }

  updateSnapshot(snapshot: NormalizedSnapshot): void {
    this.snapshot = snapshot;
    // Изменения каталога не переразбирают CST: initialize() переиспользует
    // результаты разбора из кеша для неизменённого текста файлов, включая
    // смену document root или CLASS_PATH в project-настройках. Перезагрузка
    // только SQL/классов каталога вообще не читает диск и не парсит auto.p/config.
    const newDocRoot = path.resolve(this.root, snapshot.project.documentRoot ?? '.');
    const newConfigKey = this.projectConfigKey(snapshot, newDocRoot);
    if (!this.initialized || newConfigKey !== this.indexConfigKey) {
      this.initialize();
    }
  }

  initialize(): void {
    this.files.clear();
    this.edges = [];
    this.classDeclsByName.clear();
    this.methodsByClass.clear();
    this.baseByClass.clear();
    this.documentRoot = path.resolve(this.root, this.snapshot.project.documentRoot ?? '.');
    this.classPath = this.computeClassPath(this.documentRoot);
    this.indexConfigKey = this.projectConfigKey(this.snapshot, this.documentRoot);
    this.hasCustomUse = false;
    const settings = this.snapshot.project;
    const include = settings.include ?? [];
    const exclude = settings.exclude ?? [];
    this.indexInclude = [...include];
    this.indexExclude = [...exclude];
    const candidates: string[] = [];
    const walk = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const entry of entries) {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.parser3-apus') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() || entry.isSymbolicLink()) {
          if (!/\.(p|pt)$/i.test(entry.name)) continue;
          if (include.length > 0 && !matchesAnyGlob(full, include, this.root)) continue;
          if (exclude.length > 0 && matchesAnyGlob(full, exclude, this.root)) continue;
          candidates.push(full);
        }
      }
    };
    walk(this.root);
    for (const file of candidates) {
      if (this.overlays.has(canonicalPath(file))) continue;
      this.loadFile(file, false);
    }
    // Повторно применяем unsaved-оверлеи открытых документов, не трогая копию на диске.
    for (const [filePath, overlay] of this.overlays) {
      const existing = this.files.get(filePath);
      const file: IndexedFile = existing ?? {
        path: filePath,
        uri: overlay.uri,
        text: overlay.text,
        parse: overlay.parse,
        external: false,
      };
      file.uri = overlay.uri;
      file.text = overlay.text;
      file.parse = overlay.parse;
      this.files.set(filePath, file);
      this.parseCache.set(filePath, { text: overlay.text, parse: overlay.parse });
    }
    // Определяем пользовательские перехваты MAIN:use/@autouse до разрешения включений.
    this.hasCustomUse = this.computeCustomUse();
    // Разрешаем включения итеративно, пока не появятся новые достижимые файлы.
    let iterations = 0;
    while (iterations++ < 20) {
      const filesBefore = this.files.size;
      for (const file of [...this.files.values()]) {
        this.resolveIncludesForFile(file);
      }
      if (this.files.size === filesBefore) break;
    }
    // Дедуплицируем рёбра по sourceRange+kind+target.
    const seenEdges = new Set<string>();
    this.edges = this.edges.filter((e) => {
      const key = `${e.fromPath}|${e.kind}|${e.sourceRange.start}|${e.sourceRange.end}|${e.targetPath}`;
      if (seenEdges.has(key)) return false;
      seenEdges.add(key);
      return true;
    });
    this.rebuildSymbols();
    this.initialized = true;
  }

  private computeClassPath(documentRoot: string = this.documentRoot): string[] {
    let entries: string[];
    if (this.snapshot.project.classPathRoots && this.snapshot.project.classPathRoots.length > 0) {
      entries = [...this.snapshot.project.classPathRoots];
    } else {
      entries = this.collectClassPathEntries(documentRoot);
    }
    return entries.map((entry) => {
      const normalized = entry.replace(/\\/g, '/');
      if (normalized.startsWith('/')) {
        return path.join(documentRoot, normalized);
      }
      return path.resolve(documentRoot, normalized);
    });
  }

  private collectClassPathEntries(documentRoot: string): string[] {
    // Собираем файлы цепочки auto.p (сначала корень, затем более глубокие auto.p)
    // и идём по литеральным включениям @USE/^use из auto.p к config-файлам,
    // которые могут содержать литералы $CLASS_PATH в @conf/@auto.
    const autoFiles = new Set<string>();
    const walkAuto = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const entry of entries) {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.parser3-apus') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkAuto(full);
        else if (entry.isFile() && entry.name === 'auto.p') autoFiles.add(canonicalPath(full));
      }
    };
    walkAuto(documentRoot);
    if (this.root !== documentRoot) walkAuto(this.root);
    const sortedAutoFiles = [...autoFiles].sort((a, b) => {
      const depth = (p: string) => p.split(path.sep).length;
      if (depth(a) !== depth(b)) return depth(a) - depth(b);
      return a < b ? -1 : 1;
    });
    const seen = new Set<string>();
    const extracted: string[] = [];
    this.classPathSourcePaths = new Set<string>();
    let guard = 0;
    const visit = (source: string): void => {
      if (seen.has(source) || guard++ > 100) return;
      seen.add(source);
      const canonical = canonicalPath(source);
      const overlay = this.overlays.get(canonical);
      let text: string;
      let parsed: ParseResult;
      if (overlay) {
        text = overlay.text;
        parsed = overlay.parse;
      } else {
        try {
          text = fs.readFileSync(canonical, 'utf8');
        } catch {
          return;
        }
        const cached = this.parseCache.get(canonical);
        if (cached && cached.text === text) {
          parsed = cached.parse;
        } else {
          parsed = parse(text, { file: canonical });
          this.parseCache.set(canonical, { text, parse: parsed });
        }
      }
      this.classPathSourcePaths.add(canonical);
      extracted.push(...extractClassPathLiterals(text));
      // Идём по статическим включениям из auto.p/config-файлов к config-файлам.
      const follow = (rawPath: string): void => {
        const normalized = rawPath.replace(/\\/g, '/');
        let candidate: string | undefined;
        if (normalized.startsWith('/')) {
          const target = path.join(documentRoot, normalized);
          if (fs.existsSync(target)) candidate = canonicalPath(target);
        } else {
          const target = path.resolve(path.dirname(source), normalized);
          if (fs.existsSync(target)) candidate = canonicalPath(target);
        }
        if (candidate) visit(candidate);
      };
      for (const directive of parsed.symbols.useDirectives) follow(directive.path);
      for (const useCall of parsed.symbols.useCalls) {
        if (useCall.literal && useCall.path && useCall.originLiteral) follow(useCall.path);
      }
    };
    for (const autoFile of sortedAutoFiles) visit(autoFile);
    return extracted;
  }

  private loadFile(filePath: string, external: boolean): IndexedFile | undefined {
    const canonical = canonicalPath(filePath);
    const existing = this.files.get(canonical);
    if (existing) {
      if (!external) existing.external = false;
      return existing;
    }
    let text: string;
    try {
      text = fs.readFileSync(canonical, 'utf8');
    } catch {
      return undefined;
    }
    const cached = this.parseCache.get(canonical);
    const parsed =
      cached && cached.text === text ? cached.parse : parse(text, { file: canonical });
    this.parseCache.set(canonical, { text, parse: parsed });
    const file: IndexedFile = {
      path: canonical,
      uri: toUri(canonical),
      text,
      parse: parsed,
      external,
    };
    this.files.set(canonical, file);
    return file;
  }

  private resolveIncludePathDirect(
    originFile: string,
    rawPath: string,
  ): string | undefined {
    if (!rawPath) return undefined;
    let p = rawPath.replace(/\\/g, '/');
    // URI-схемы
    const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(p);
    if (scheme) {
      const name = scheme[1].toLowerCase();
      if (name !== 'file') return undefined;
      try {
        const fsPath = fileURLToPath(p);
        if (fs.existsSync(fsPath)) return canonicalPath(fsPath);
      } catch {
        return undefined;
      }
      return undefined;
    }
    if (p.startsWith('/')) {
      const candidate = path.join(this.documentRoot, p);
      if (fs.existsSync(candidate)) return canonicalPath(candidate);
      return undefined;
    }
    if (/^[A-Za-z]:\//.test(p)) {
      if (fs.existsSync(p)) return canonicalPath(p);
      return undefined;
    }
    const originDir = path.dirname(originFile);
    const relative = path.resolve(originDir, p);
    if (fs.existsSync(relative)) return canonicalPath(relative);
    for (let i = this.classPath.length - 1; i >= 0; i--) {
      const base = this.classPath[i];
      const candidate = path.resolve(base, p);
      if (fs.existsSync(candidate)) return canonicalPath(candidate);
    }
    return undefined;
  }

  private findFilesBySuffix(rawPath: string): string[] {
    let p = rawPath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
    p = path.posix.normalize(p);
    if (!p || p === '.' || p.startsWith('..')) return [];
    const suffix = `/${p}`;
    return [...this.files.keys()]
      .filter((filePath) => filePath.replace(/\\/g, '/').endsWith(suffix))
      .sort();
  }

  resolvePathCandidates(originFile: string, rawPath: string): string[] {
    if (this.hasCustomUse) return [];
    const direct = this.resolveIncludePathDirect(originFile, rawPath);
    if (direct) return [direct];
    return this.findFilesBySuffix(rawPath);
  }

  private resolveIncludePath(originFile: string, rawPath: string): string | undefined {
    const direct = this.resolveIncludePathDirect(originFile, rawPath);
    if (direct) return direct;
    const candidates = this.findFilesBySuffix(rawPath);
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  private resolveIncludesForFile(file: IndexedFile): void {
    const addEdge = (
      kind: 'use-directive' | 'use-call',
      sourceRange: Range,
      rawPath: string,
      targetPath: string,
    ): void => {
      const targetFile = this.loadFile(targetPath, true);
      if (!targetFile) return;
      const exists = this.edges.some(
        (e) =>
          e.fromPath === file.path &&
          e.kind === kind &&
          e.sourceRange.start === sourceRange.start &&
          e.sourceRange.end === sourceRange.end,
      );
      if (!exists) {
        this.edges.push({
          fromPath: file.path,
          fromUri: file.uri,
          kind,
          targetPath: targetFile.path,
          targetUri: targetFile.uri,
          sourceRange,
          rawPath,
        });
      }
    };
    if (!this.hasCustomUse) {
      for (const directive of file.parse.symbols.useDirectives) {
        const target = this.resolveIncludePath(file.path, directive.path);
        if (target) addEdge('use-directive', directive.pathRange, directive.path, target);
      }
      for (const useCall of file.parse.symbols.useCalls) {
        if (this.isDynamicOffset(file, useCall.callSite.range.start)) continue;
        if (!useCall.literal || useCall.path === undefined || !useCall.pathRange) continue;
        if (!useCall.originLiteral) continue;
        let originFile = file.path;
        if (useCall.originPath !== undefined) {
          const resolvedOrigin = this.resolveIncludePath(file.path, useCall.originPath);
          // $.origin может указывать на ещё не существующий файл; по возможности
          // разрешаем лексически.
          if (resolvedOrigin) originFile = resolvedOrigin;
          else {
            let op = useCall.originPath.replace(/\\/g, '/');
            if (op.startsWith('/')) originFile = path.join(this.documentRoot, op);
            else originFile = path.resolve(path.dirname(file.path), op);
          }
        }
        const target = this.resolveIncludePath(originFile, useCall.path);
        if (target) addEdge('use-call', useCall.pathRange, useCall.path, target);
      }
    }
  }

  private computeCustomUse(): boolean {
    for (const file of this.files.values()) {
      for (const method of file.parse.symbols.methods) {
        if (method.className === 'MAIN' && (method.name === 'use' || method.name === 'autouse')) {
          return true;
        }
      }
    }
    return false;
  }

  private rebuildSymbols(): void {
    this.classDeclsByName.clear();
    this.methodsByClass.clear();
    this.baseByClass.clear();
    const sortedFiles = [...this.files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
    for (const file of sortedFiles) {
      for (const decl of file.parse.symbols.classes) {
        const list = this.classDeclsByName.get(decl.name) ?? [];
        list.push({ file, decl });
        this.classDeclsByName.set(decl.name, list);
        if (decl.baseName) {
          const bases = this.baseByClass.get(decl.name) ?? [];
          if (!bases.includes(decl.baseName)) bases.push(decl.baseName);
          this.baseByClass.set(decl.name, bases);
        }
      }
      for (const method of file.parse.symbols.methods) {
        let byMethod = this.methodsByClass.get(method.className);
        if (!byMethod) {
          byMethod = new Map();
          this.methodsByClass.set(method.className, byMethod);
        }
        const list = byMethod.get(method.name) ?? [];
        list.push({ file, method });
        byMethod.set(method.name, list);
      }
    }
    for (const list of this.classDeclsByName.values()) {
      list.sort((a, b) => {
        const cmp = compareLocations(
          locationAt(a.file, a.decl.nameRange),
          locationAt(b.file, b.decl.nameRange),
        );
        return cmp;
      });
    }
    for (const byMethod of this.methodsByClass.values()) {
      for (const list of byMethod.values()) {
        list.sort((a, b) =>
          compareLocations(
            locationAt(a.file, a.method.nameRange),
            locationAt(b.file, b.method.nameRange),
          ),
        );
      }
    }
    this.rebuildChainMetadata(sortedFiles);
  }

  private splitTopLevelSemicolon(text: string): string[] {
    const parts: string[] = [];
    let start = 0;
    let depth = 0;
    let quote: string | undefined;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '^') {
        i++;
        continue;
      }
      if (quote) {
        if (ch === quote) quote = undefined;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '[' || ch === '(' || ch === '{') depth++;
      else if (ch === ']' || ch === ')' || ch === '}') depth = Math.max(0, depth - 1);
      else if (ch === ';' && depth === 0) {
        parts.push(text.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(text.slice(start));
    return parts;
  }

  private parseModuleClassName(raw: string, sourceFile: IndexedFile): string | undefined {
    let value = raw.trim();
    if (!value) return undefined;
    const colon = value.indexOf(':');
    if (colon >= 0) value = value.slice(0, colon).trim();
    const at = value.indexOf('@');
    if (at >= 0) {
      const className = value.slice(at + 1).trim();
      return className || undefined;
    }
    if (value.includes('/') || value.includes('\\') || /\.p$/i.test(value)) {
      const resolved = this.resolveIncludePath(sourceFile.path, value);
      if (resolved) {
        const targetFile = this.files.get(resolved);
        const declared = targetFile?.parse.symbols.classes[0]?.name;
        if (declared) return declared;
      }
      return path.basename(value.replace(/\\/g, '/')).replace(/\.p$/i, '') || undefined;
    }
    return value;
  }

  private parseAssignModuleCall(
    file: IndexedFile,
    call: CallSite,
  ): ChainModuleBinding | undefined {
    const argumentText = (index: number): string | undefined => {
      const arg = call.arguments[index];
      return arg ? file.text.slice(arg.contentRange.start, arg.contentRange.end) : undefined;
    };
    let parts: string[];
    if (call.arguments.length >= 2) {
      const first = argumentText(0);
      const second = argumentText(1);
      if (first === undefined || second === undefined) return undefined;
      parts = [first, second];
    } else {
      const first = argumentText(0);
      if (first === undefined) return undefined;
      parts = this.splitTopLevelSemicolon(first);
    }
    const name = parts[0]?.trim();
    const classDef = parts[1]?.trim();
    if (!name || !classDef || name.includes('$') || name.includes('^')) return undefined;
    if (classDef.includes('$') || classDef.includes('^')) return undefined;
    const className = this.parseModuleClassName(classDef, file);
    if (!className) return undefined;
    const arg = call.arguments[0];
    const firstText = argumentText(0) ?? '';
    const localStart = firstText.indexOf(name);
    const range = arg
      ? {
          start: arg.contentRange.start + Math.max(0, localStart),
          end: arg.contentRange.start + Math.max(0, localStart) + name.length,
        }
      : call.methodRange;
    return {
      name,
      className,
      file,
      range,
    };
  }

  private extractExportedFields(
    file: IndexedFile,
    call: CallSite,
  ): Array<{ name: string; range: Range }> {
    const fields = new Map<string, Range>();
    for (const arg of call.arguments) {
      const text = file.text.slice(arg.contentRange.start, arg.contentRange.end);
      const exportIndex = text.indexOf('exportFields');
      if (exportIndex < 0) continue;
      const regex = /\$\.([A-Za-z_][A-Za-z0-9_-]*)\s*\[/g;
      let match: RegExpExecArray | null;
      const slice = text.slice(exportIndex);
      while ((match = regex.exec(slice)) !== null) {
        if (match[1] === 'exportFields') continue;
        const start = arg.contentRange.start + exportIndex + match.index;
        fields.set(match[1], { start, end: start + 2 + match[1].length });
      }
    }
    return [...fields.entries()].map(([name, range]) => ({ name, range }));
  }

  private rebuildChainMetadata(sortedFiles: IndexedFile[]): void {
    this.chainClasses.clear();
    this.mixinsByClass.clear();
    this.modulesByClass.clear();
    this.exportedFieldsByClass.clear();
    this.variableClassTypes.clear();
    const primitiveTypes = new Set([
      'hash',
      'table',
      'array',
      'string',
      'int',
      'double',
      'bool',
      'void',
      'file',
    ]);
    for (const file of sortedFiles) {
      for (const occurrence of file.parse.symbols.variables) {
        if (occurrence.kind !== 'write') continue;
        const owner = file.parse.enclosingMethod(occurrence.range.start);
        if (owner && owner.className !== 'MAIN') continue;
        const inferred = this.inferPutType(file, occurrence.node);
        if (!inferred || primitiveTypes.has(inferred)) continue;
        let types = this.variableClassTypes.get(occurrence.name);
        if (!types) {
          types = new Set<string>();
          this.variableClassTypes.set(occurrence.name, types);
        }
        types.add(inferred);
      }
      for (const call of file.parse.symbols.calls) {
        const owner = call.enclosingMethod?.className;
        if (!owner) continue;
        if (
          call.callSyntax === 'static' &&
          (call.className === 'pfChainMixin' || call.className === 'pfModelChainMixin') &&
          call.methodName === 'mixin'
        ) {
          this.chainClasses.add(owner);
          let mixins = this.mixinsByClass.get(owner);
          if (!mixins) {
            mixins = new Set<string>();
            this.mixinsByClass.set(owner, mixins);
          }
          mixins.add(call.className!);
          const exported = this.extractExportedFields(file, call);
          if (exported.length > 0) {
            let fields = this.exportedFieldsByClass.get(owner);
            if (!fields) {
              fields = new Map();
              this.exportedFieldsByClass.set(owner, fields);
            }
            for (const field of exported) {
              if (!fields.has(field.name)) {
                fields.set(field.name, { file, range: field.range });
              }
            }
          }
        }
        if (call.methodName === 'assignModule') {
          this.chainClasses.add(owner);
          const binding = this.parseAssignModuleCall(file, call);
          if (binding) {
            let modules = this.modulesByClass.get(owner);
            if (!modules) {
              modules = new Map();
              this.modulesByClass.set(owner, modules);
            }
            if (!modules.has(binding.name)) modules.set(binding.name, binding);
          }
        }
      }
    }
    const knownBases = new Set([
      'pfModelModule',
      'pfModelTable',
      'pfSQLTable',
      'pfChainMixin',
      'pfModelChainMixin',
    ]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [className, bases] of this.baseByClass) {
        if (this.chainClasses.has(className)) continue;
        if (bases.some((base) => knownBases.has(base) || this.chainClasses.has(base))) {
          this.chainClasses.add(className);
          changed = true;
        }
      }
    }
  }

  private collectExportedFieldBindings(
    className: string,
  ): Map<string, { file: IndexedFile; range: Range }> {
    const fields = new Map<string, { file: IndexedFile; range: Range }>();
    const visited = new Set<string>();
    const visit = (cls: string): void => {
      if (visited.has(cls)) return;
      visited.add(cls);
      for (const [name, binding] of this.exportedFieldsByClass.get(cls) ?? []) {
        if (!fields.has(name)) fields.set(name, binding);
      }
      for (const base of this.baseByClass.get(cls) ?? []) visit(base);
    };
    visit(className);
    return fields;
  }

  getExportedFields(className: string): string[] {
    return [...this.collectExportedFieldBindings(className).keys()].sort();
  }

  private findChainModuleBinding(
    className: string,
    moduleName: string,
  ): ChainModuleBinding | undefined {
    const visited = new Set<string>();
    const visit = (cls: string): ChainModuleBinding | undefined => {
      if (visited.has(cls)) return undefined;
      visited.add(cls);
      if (!this.chainClasses.has(cls)) return undefined;
      const found = this.modulesByClass.get(cls)?.get(moduleName);
      if (found) return found;
      for (const base of this.baseByClass.get(cls) ?? []) {
        const inherited = visit(base);
        if (inherited) return inherited;
      }
      return undefined;
    };
    return visit(className);
  }

  private resolveChainRootClasses(file: IndexedFile, call: CallSite): string[] {
    const segments = call.receiverSegments;
    if (!segments || segments.length === 0) return [];
    const first = segments[0];
    const method = call.enclosingMethod;
    if (first === 'self' || first === 'this') {
      return method ? [method.className] : [];
    }
    const varName = first.startsWith('$') ? first.slice(1) : first;
    const local = this.inferVariableType(file, varName, call.range.start, method);
    if (local) return [local];
    return [...(this.variableClassTypes.get(varName) ?? [])];
  }

  private resolveChainClasses(
    file: IndexedFile,
    call: CallSite,
    moduleNames: string[],
  ): string[] {
    let classes = new Set(this.resolveChainRootClasses(file, call));
    for (const moduleName of moduleNames) {
      const next = new Set<string>();
      for (const className of classes) {
        const binding = this.findChainModuleBinding(className, moduleName);
        if (binding) next.add(binding.className);
      }
      classes = next;
      if (classes.size === 0) break;
    }
    return [...classes];
  }

  findChainSegmentAt(file: IndexedFile, call: CallSite, offset: number): number | undefined {
    if (!call.receiverRange || !call.receiverSegments || call.receiverSegments.length === 0) {
      return undefined;
    }
    let cursor = call.receiverRange.start;
    for (let i = 0; i < call.receiverSegments.length; i++) {
      const segment = call.receiverSegments[i];
      const start = file.text.indexOf(segment, cursor);
      if (start < 0 || start >= call.receiverRange.end) return undefined;
      const end = start + segment.length;
      if (offset >= start && offset <= end) return i;
      cursor = end;
    }
    return undefined;
  }

  resolveChainPropertyTargets(
    file: IndexedFile,
    call: CallSite,
    segmentIndex: number,
  ): ChainPropertyTarget[] {
    if (
      !call.receiverSegments ||
      segmentIndex < 1 ||
      segmentIndex >= call.receiverSegments.length
    ) {
      return [];
    }
    const parentClasses = this.resolveChainClasses(
      file,
      call,
      call.receiverSegments.slice(1, segmentIndex),
    );
    const moduleName = call.receiverSegments[segmentIndex];
    const targets: ChainPropertyTarget[] = [];
    const seen = new Set<string>();
    for (const parent of parentClasses) {
      const binding = this.findChainModuleBinding(parent, moduleName);
      if (!binding || seen.has(binding.className)) continue;
      seen.add(binding.className);
      targets.push({ className: binding.className, binding });
    }
    return targets;
  }

  resolveChainPropertyGetters(
    file: IndexedFile,
    call: CallSite,
    segmentIndex: number,
  ): ProjectMethodDeclaration[] {
    if (
      !call.receiverSegments ||
      segmentIndex < 1 ||
      segmentIndex >= call.receiverSegments.length
    ) {
      return [];
    }
    const parentClasses = this.resolveChainClasses(
      file,
      call,
      call.receiverSegments.slice(1, segmentIndex),
    );
    const getterName = `GET_${call.receiverSegments[segmentIndex]}`;
    const declarations: ProjectMethodDeclaration[] = [];
    const seen = new Set<string>();
    for (const parent of parentClasses) {
      for (const declaration of this.findMethodDeclarations(parent, getterName)) {
        const key = `${declaration.file.path}|${declaration.method.nameRange.start}|${declaration.method.nameRange.end}`;
        if (seen.has(key)) continue;
        seen.add(key);
        declarations.push(declaration);
      }
    }
    return declarations;
  }

  resolveChainExportedField(
    file: IndexedFile,
    call: CallSite,
    segmentIndex: number,
  ): Array<{ file: IndexedFile; range: Range }> {
    if (
      !call.receiverSegments ||
      segmentIndex < 1 ||
      segmentIndex >= call.receiverSegments.length
    ) {
      return [];
    }
    const parentClasses = this.resolveChainClasses(
      file,
      call,
      call.receiverSegments.slice(1, segmentIndex),
    );
    const fieldName = call.receiverSegments[segmentIndex];
    const locations: Array<{ file: IndexedFile; range: Range }> = [];
    const seen = new Set<string>();
    for (const parent of parentClasses) {
      const binding = this.collectExportedFieldBindings(parent).get(fieldName);
      if (!binding) continue;
      const key = `${binding.file.path}|${binding.range.start}|${binding.range.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      locations.push(binding);
    }
    return locations;
  }

  updateOpenDocument(uri: string, text: string, parsed: ParseResult): void {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return;
    const existing = this.files.get(filePath);
    const file: IndexedFile = existing ?? {
      path: filePath,
      uri: toUri(filePath),
      text,
      parse: parsed,
      external: false,
    };
    file.text = text;
    file.parse = parsed;
    this.parseCache.set(filePath, { text, parse: parsed });
    this.overlays.set(filePath, { uri: file.uri, text, parse: parsed });
    this.files.set(filePath, file);
    // Если открытый auto.p/config меняет CLASS_PATH, обновляем индекс
    // (parse cache и оверлеи делают это дешёвым и сохраняют unsaved-текст).
    if (
      this.classPathSourcePaths.has(filePath) ||
      path.basename(filePath).toLowerCase() === 'auto.p'
    ) {
      const newClassPath = this.computeClassPath(this.documentRoot);
      if (newClassPath.join('\0') !== this.classPath.join('\0')) {
        this.initialize();
        return;
      }
    }
    // Обновляем символы и рёбра изменённого файла без полного пересканирования и
    // пересчитываем подавление пользовательских @use/@autouse при правке документа.
    const previousCustomUse = this.hasCustomUse;
    this.hasCustomUse = this.computeCustomUse();
    if (this.hasCustomUse) {
      this.edges = [];
    } else if (previousCustomUse) {
      this.edges = [];
      let iterations = 0;
      while (iterations++ < 20) {
        const filesBefore = this.files.size;
        for (const current of [...this.files.values()]) {
          this.resolveIncludesForFile(current);
        }
        if (this.files.size === filesBefore) break;
      }
    } else {
      this.edges = this.edges.filter((e) => e.fromPath !== filePath);
      this.resolveIncludesForFile(file);
    }
    this.rebuildSymbols();
  }

  removeOpenDocumentOverride(uri: string): void {
    const filePath = canonicalUriPath(uri);
    if (filePath) this.overlays.delete(filePath);
    // Синхронизируем индексированное содержимое с диском при закрытии.
    this.initialize();
  }

  getFiles(): IndexedFile[] {
    return [...this.files.values()];
  }

  getFile(uriOrPath: string): IndexedFile | undefined {
    if (uriOrPath.startsWith('file://')) {
      const pathFromUri = canonicalUriPath(uriOrPath);
      return pathFromUri ? this.files.get(pathFromUri) : undefined;
    }
    return this.files.get(canonicalPath(uriOrPath));
  }

  getEdges(): IncludeEdge[] {
    return this.edges;
  }

  findClassDeclarations(name: string): ProjectClassDeclaration[] {
    return this.classDeclsByName.get(name) ?? [];
  }

  getClassBases(className: string): string[] {
    return this.baseByClass.get(className) ?? [];
  }

  getClassMixins(className: string): string[] {
    const result: string[] = [];
    for (const cls of [className, ...this.getClassAncestors(className)]) {
      for (const mixin of this.mixinsByClass.get(cls) ?? []) {
        if (!result.includes(mixin)) result.push(mixin);
      }
    }
    return result;
  }

  getClassAncestors(className: string): string[] {
    const result: string[] = [];
    const visited = new Set<string>([className]);
    let frontier = [className];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const cls of frontier) {
        for (const base of this.baseByClass.get(cls) ?? []) {
          if (visited.has(base)) continue;
          visited.add(base);
          result.push(base);
          next.push(base);
        }
      }
      frontier = next;
    }
    return result;
  }

  private methodDeclarationKey(declaration: ProjectMethodDeclaration): string {
    return `${declaration.file.path}|${declaration.method.nameRange.start}|${declaration.method.nameRange.end}`;
  }

  findMethodDeclarations(className: string, methodName: string): ProjectMethodDeclaration[] {
    const direct = this.methodsByClass.get(className)?.get(methodName) ?? [];
    if (direct.length > 0) return direct;
    const visited = new Set<string>([className]);
    let frontier = [className];
    while (frontier.length > 0) {
      const next: string[] = [];
      const found: ProjectMethodDeclaration[] = [];
      const seen = new Set<string>();
      for (const cls of frontier) {
        for (const base of this.baseByClass.get(cls) ?? []) {
          if (visited.has(base)) continue;
          visited.add(base);
          const declarations = this.methodsByClass.get(base)?.get(methodName) ?? [];
          if (declarations.length > 0) {
            for (const declaration of declarations) {
              const key = this.methodDeclarationKey(declaration);
              if (!seen.has(key)) {
                seen.add(key);
                found.push(declaration);
              }
            }
          } else {
            next.push(base);
          }
        }
      }
      if (found.length > 0) return found;
      frontier = next;
    }
    return [];
  }

  findMethodDeclarationsIncludingBases(className: string, methodName: string): ProjectMethodDeclaration[] {
    const result: ProjectMethodDeclaration[] = [];
    const seenPaths = new Set<string>();
    const visited = new Set<string>();
    const visit = (cls: string): void => {
      if (visited.has(cls)) return;
      visited.add(cls);
      const found = this.methodsByClass.get(cls)?.get(methodName) ?? [];
      for (const p of found) {
        const key = `${p.file.path}|${p.method.range.start}|${p.method.range.end}`;
        if (!seenPaths.has(key)) {
          seenPaths.add(key);
          result.push(p);
        }
      }
      for (const base of this.baseByClass.get(cls) ?? []) visit(base);
    };
    visit(className);
    return result;
  }

  findIncludeDeclarations(): ProjectMethodDeclaration[] {
    const result: ProjectMethodDeclaration[] = [];
    for (const byMethod of this.methodsByClass.values()) {
      const list = byMethod.get('include');
      if (list) for (const m of list) result.push(m);
    }
    result.sort((a, b) =>
      compareLocations(locationAt(a.file, a.method.nameRange), locationAt(b.file, b.method.nameRange)),
    );
    return result;
  }

  findEdgeBySource(uri: string, range: Range): IncludeEdge | undefined {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return undefined;
    return this.edges.find(
      (e) =>
        e.fromPath === filePath &&
        e.sourceRange.start <= range.start &&
        e.sourceRange.end >= range.end,
    );
  }

  inferVariableType(
    file: IndexedFile,
    varName: string,
    beforeOffset: number,
    method: MethodDeclaration | undefined,
  ): string | undefined {
    const types = new Set<string>();
    for (const occ of file.parse.symbols.variables) {
      if (occ.name !== varName || occ.kind !== 'write') continue;
      if (occ.range.start >= beforeOffset) continue;
      if (method && (occ.range.start < method.range.start || occ.range.end > method.range.end)) continue;
      const inferred = this.inferPutType(file, occ.node);
      if (inferred) types.add(inferred);
      else {
        // Неизвестное присваивание конфликтует с известным типом? Помечаем
        // unknown отдельным маркером, чтобы смешанные присваивания стали неоднозначными.
        types.add('<unknown>');
      }
    }
    if (types.size === 1) {
      const only = [...types][0];
      return only === '<unknown>' ? undefined : only;
    }
    return undefined;
  }

  private inferPutType(file: IndexedFile, putNode: CstNode): string | undefined {
    const construct = putNode.children
      .map((c) => c.node)
      .find(
        (n): n is CstNode =>
          !!n &&
          (n.type === 'RoundConstructor' ||
            n.type === 'SquareConstructor' ||
            n.type === 'CurlyConstructor'),
      );
    if (!construct) return undefined;
    // Вызов конструктора внутри конструкции: ^hash::create[...] / ^Class::create[...]
    const calls = file.parse.symbols.calls.filter(
      (c) =>
        c.callSyntax === 'constructor' &&
        c.methodName === 'create' &&
        c.range.start >= construct.start &&
        c.range.end <= construct.end,
    );
    if (calls.length > 0) {
      const outer = calls.sort((a, b) => a.range.start - b.range.start)[0];
      const cls = outer.className;
      if (cls === 'hash' || cls === 'table' || cls === 'array') return cls;
      if (cls) return cls;
    }
    const content = file.text.slice(construct.start + 1, Math.max(construct.start + 1, construct.end - 1));
    const trimmed = content.trim();
    if (!trimmed) return undefined;
    // Внутри есть интерполяция/вызов: не литерал.
    if (/(^|[^\\])\$/.test(trimmed) || trimmed.includes('^')) {
      // Простой строковый литерал в кавычках может содержать интерполяцию; пропускаем.
      return undefined;
    }
    if (/^-?(?:\d+|0[xX][0-9A-Fa-f]+)$/.test(trimmed)) return 'int';
    if (/^-?\d+\.\d+(?:[eE][+-]?\d+)?$/.test(trimmed)) return 'double';
    if (trimmed === 'true' || trimmed === 'false') return 'bool';
    if (construct.type === 'RoundConstructor') {
      if (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'"))
      ) {
        return 'string';
      }
      return undefined;
    }
    // Литеральный текст в квадратных/фигурных скобках — строка.
    return 'string';
  }

  /** Истина, если смещение внутри динамического кода, переданного в ^process или ^eval. */
  isDynamicOffset(file: IndexedFile, offset: number): boolean {
    for (const call of file.parse.symbols.calls) {
      if (
        call.receiverKind === 'main' &&
        (call.methodName === 'process' || call.methodName === 'eval') &&
        call.range.start < offset &&
        offset < call.range.end
      ) {
        return true;
      }
    }
    return false;
  }

  resolveCall(file: IndexedFile, call: CallSite): CallResolution {
    const result: CallResolution = { projectDeclarations: [] };
    if (this.isDynamicOffset(file, call.range.start)) return result;
    const snapshot = this.getSnapshot();
    const catalogLookup = (
      className: string | undefined,
      methodName: string,
    ): { catalogClass?: string; catalogMethod?: string; catalogDefaultLibrary?: boolean } => {
      if (!className) return {};
      const found = findCatalogMethod(snapshot, className, methodName);
      if (!found) return {};
      const defaultLibrary = found.cls.origin === 'builtin' || found.cls.origin === 'apus';
      return {
        catalogClass: found.cls.name,
        catalogMethod: found.method.name,
        catalogDefaultLibrary: defaultLibrary,
      };
    };

    const dedupeDeclarations = (
      declarations: ProjectMethodDeclaration[],
    ): ProjectMethodDeclaration[] => {
      const seen = new Set<string>();
      const out: ProjectMethodDeclaration[] = [];
      for (const declaration of declarations) {
        const key = this.methodDeclarationKey(declaration);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(declaration);
      }
      return out;
    };
    const lookupMixinDeclarations = (
      className: string,
      methodName: string,
    ): ProjectMethodDeclaration[] => {
      const declarations: ProjectMethodDeclaration[] = [];
      for (const mixin of this.getClassMixins(className)) {
        declarations.push(...this.findMethodDeclarations(mixin, methodName));
      }
      return dedupeDeclarations(declarations);
    };
    const catalogFallbackForHierarchy = (
      className: string,
      methodName: string,
    ): CallResolution | undefined => {
      const visited = new Set<string>();
      const queue = [className];
      while (queue.length > 0) {
        const cls = queue.shift()!;
        if (visited.has(cls)) continue;
        visited.add(cls);
        if (this.findClassDeclarations(cls).length === 0) {
          const cat = catalogLookup(cls, methodName);
          if (cat.catalogClass) return { projectDeclarations: [], ...cat };
          continue;
        }
        for (const base of this.baseByClass.get(cls) ?? []) queue.push(base);
      }
      return undefined;
    };

    if (call.callSyntax === 'static' || call.callSyntax === 'constructor') {
      const className = call.className;
      if (!className) return result;
      if (className === 'BASE') {
        const owner = call.enclosingMethod?.className;
        if (!owner) return result;
        const bases = this.getClassBases(owner);
        const declarations: ProjectMethodDeclaration[] = [];
        for (const base of bases) {
          declarations.push(...this.findMethodDeclarations(base, call.methodName));
          declarations.push(...lookupMixinDeclarations(base, call.methodName));
        }
        if (declarations.length > 0) {
          result.projectDeclarations = dedupeDeclarations(declarations);
          return result;
        }
        for (const base of bases) {
          const cat = catalogFallbackForHierarchy(base, call.methodName);
          if (cat) return cat;
        }
        return result;
      }
      const projectDecls = dedupeDeclarations([
        ...this.findMethodDeclarations(className, call.methodName),
        ...lookupMixinDeclarations(className, call.methodName),
      ]);
      if (projectDecls.length > 0) {
        result.projectDeclarations = projectDecls;
        return result;
      }
      return catalogFallbackForHierarchy(className, call.methodName) ?? result;
    }

    if (call.callSyntax === 'main') {
      if (call.methodName === 'include') {
        result.projectDeclarations = this.findIncludeDeclarations();
        return result;
      }
      // Ищем в объемлющем классе и MAIN.
      const enclosing = call.enclosingMethod;
      const candidateClasses = new Set<string>();
      if (enclosing) candidateClasses.add(enclosing.className);
      candidateClasses.add('MAIN');
      const decls: ProjectMethodDeclaration[] = [];
      for (const cls of candidateClasses) {
        for (const d of this.findMethodDeclarations(cls, call.methodName)) decls.push(d);
      }
      if (decls.length > 0) {
        result.projectDeclarations = decls;
        return result;
      }
      return { projectDeclarations: [], ...catalogLookup('MAIN', call.methodName) };
    }

    // Вызов метода на получателе: ^var.method[...] / ^obj.method[...].
    if (call.receiverSegments && call.receiverSegments.length >= 2) {
      const finalClasses = this.resolveChainClasses(file, call, call.receiverSegments.slice(1));
      if (finalClasses.length > 0) {
        const declarations: ProjectMethodDeclaration[] = [];
        const seen = new Set<string>();
        for (const className of finalClasses) {
          for (const declaration of this.findMethodDeclarations(className, call.methodName)) {
            const key = `${declaration.file.path}|${declaration.method.nameRange.start}|${declaration.method.nameRange.end}`;
            if (seen.has(key)) continue;
            seen.add(key);
            declarations.push(declaration);
          }
        }
        if (declarations.length > 0) {
          result.projectDeclarations = declarations;
          return result;
        }
        for (const className of finalClasses) {
          const cat = catalogLookup(className, call.methodName);
          if (cat.catalogClass) return { projectDeclarations: [], ...cat };
        }
        return result;
      }
    }
    if (call.receiverSegments && call.receiverSegments.length === 1) {
      const receiver = call.receiverSegments[0];
      if (receiver === 'self' || receiver === '$self' || receiver === 'this' || receiver === '$this') {
        const owner = call.enclosingMethod?.className;
        if (owner) {
          const declarations = dedupeDeclarations([
            ...this.findMethodDeclarations(owner, call.methodName),
            ...lookupMixinDeclarations(owner, call.methodName),
          ]);
          if (declarations.length > 0) {
            result.projectDeclarations = declarations;
            return result;
          }
          const cat = catalogFallbackForHierarchy(owner, call.methodName);
          if (cat) return cat;
        }
        return result;
      }
      if (!receiver.startsWith('$')) {
        const method = file.parse.enclosingMethod(call.range.start);
        const inferred = this.inferVariableType(file, receiver, call.range.start, method);
        const candidates = inferred
          ? [inferred]
          : [...(this.variableClassTypes.get(receiver) ?? [])];
        for (const candidate of candidates) {
          const projectDecls = this.findMethodDeclarations(candidate, call.methodName);
          if (projectDecls.length > 0) {
            result.projectDeclarations = projectDecls;
            return result;
          }
          const cat = catalogLookup(candidate, call.methodName);
          if (cat.catalogClass) return { projectDeclarations: [], ...cat };
        }
        if (inferred) return result;
      }
    }
    // Особый случай встроенных inc/dec на переменных без вывода типа.
    if (
      call.receiverKind === 'variable' &&
      ['inc', 'dec', '++', '--'].includes(call.methodName)
    ) {
      return {
        projectDeclarations: [],
        catalogClass: 'int',
        catalogMethod: call.methodName,
        catalogDefaultLibrary: true,
        assumedInt: true,
      };
    }
    return result;
  }

  /** Разрешить позицию asset/класса/метода для definition/references. */
  findCallAt(file: IndexedFile, offset: number): { call: CallSite; part: 'class' | 'method' | 'receiver' } | undefined {
    for (const call of file.parse.symbols.calls) {
      if (offset < call.range.start || offset > call.range.end) continue;
      if (
        call.classRange &&
        offset >= call.classRange.start &&
        offset <= call.classRange.end
      ) {
        return { call, part: 'class' };
      }
      if (offset >= call.methodRange.start && offset <= call.methodRange.end) {
        return { call, part: 'method' };
      }
      if (call.receiverRange && offset >= call.receiverRange.start && offset <= call.receiverRange.end) {
        return { call, part: 'receiver' };
      }
    }
    return undefined;
  }

  getEdgeTargetLocation(edge: IncludeEdge): TextRangeLocation | undefined {
    const target = this.files.get(edge.targetPath);
    if (!target) return undefined;
    return {
      uri: target.uri,
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    };
  }

  getAllClassReferences(name: string): Array<{ file: IndexedFile; ref: ClassReference }> {
    const out: Array<{ file: IndexedFile; ref: ClassReference }> = [];
    for (const file of this.files.values()) {
      for (const ref of file.parse.symbols.classReferences) {
        if (ref.name === name) out.push({ file, ref });
      }
    }
    return out;
  }

  getAllCalls(): Array<{ file: IndexedFile; call: CallSite }> {
    const out: Array<{ file: IndexedFile; call: CallSite }> = [];
    for (const file of this.files.values()) {
      for (const call of file.parse.symbols.calls) out.push({ file, call });
    }
    return out;
  }
}

export class WorkspaceManager {
  private projects: ProjectIndex[] = [];
  private allFiles = new Map<string, IndexedFile>();
  private snapshot: NormalizedSnapshot;

  constructor(rootPaths: string[], snapshot: NormalizedSnapshot) {
    this.snapshot = snapshot;
    for (const root of rootPaths) {
      if (!root) continue;
      const project = new ProjectIndex(root, snapshot);
      project.initialize();
      this.projects.push(project);
    }
    this.refreshAllFiles();
  }

  private refreshAllFiles(): void {
    this.allFiles.clear();
    for (const project of this.projects) {
      for (const file of project.getFiles()) this.allFiles.set(file.path, file);
    }
  }

  getProjects(): ProjectIndex[] {
    return this.projects;
  }

  setRoots(roots: string[]): void {
    // Сохраняем существующие экземпляры проектов, если корни совпадают.
    const existing = new Map(this.projects.map((p) => [p.root, p]));
    const next: ProjectIndex[] = [];
    for (const root of roots) {
      if (!root) continue;
      const canonical = canonicalPath(root);
      const found = existing.get(canonical) ?? new ProjectIndex(canonical, this.snapshot);
      if (!existing.has(canonical)) found.initialize();
      next.push(found);
    }
    this.projects = next;
    this.refreshAllFiles();
  }

  updateSnapshot(snapshot: NormalizedSnapshot): void {
    this.snapshot = snapshot;
    for (const project of this.projects) project.updateSnapshot(snapshot);
    this.refreshAllFiles();
  }

  updateSnapshots(getSnapshot: (root: string) => NormalizedSnapshot): void {
    for (const project of this.projects) project.updateSnapshot(getSnapshot(project.root));
    this.refreshAllFiles();
  }

  /** Переиндексировать файлы workspace с диска (события file watcher). */
  reload(): void {
    for (const project of this.projects) project.initialize();
    this.refreshAllFiles();
  }

  findProjectForPath(filePath: string): ProjectIndex | undefined {
    const canonical = canonicalPath(filePath);
    let best: ProjectIndex | undefined;
    for (const project of this.projects) {
      const rel = path.relative(project.root, canonical);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        if (!best || project.root.length > best.root.length) best = project;
      }
    }
    return best;
  }

  findProjectForFile(file: IndexedFile): ProjectIndex | undefined {
    const direct = this.findProjectForPath(file.path);
    if (direct) return direct;
    for (const project of this.projects) {
      if (project.getFile(file.path)) return project;
    }
    return undefined;
  }

  findFileByUri(uri: string): IndexedFile | undefined {
    const canonical = canonicalUriPath(uri);
    if (!canonical) return undefined;
    const direct = this.allFiles.get(canonical);
    if (direct) return direct;
    for (const project of this.projects) {
      const f = project.getFile(canonical);
      if (f) return f;
    }
    return undefined;
  }

  updateOpenDocument(uri: string, text: string, parsed: ParseResult): void {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return;
    // Обновляем в проекте-владельце или добавляем в наиболее подходящий проект.
    let project = this.findProjectForPath(filePath);
    if (!project) {
      // Внешний открытый документ: относим к первому проекту.
      project = this.projects[0];
    }
    if (!project) return;
    project.updateOpenDocument(uri, text, parsed);
    this.refreshAllFiles();
  }

  closeDocument(uri: string): void {
    const filePath = canonicalUriPath(uri);
    if (!filePath) return;
    const project = this.findProjectForPath(filePath);
    if (project) {
      project.removeOpenDocumentOverride(uri);
      this.refreshAllFiles();
    }
  }

  getTextForUri(uri: string): string | undefined {
    const file = this.findFileByUri(uri);
    return file?.text;
  }

  getFileForUri(uri: string): IndexedFile | undefined {
    return this.findFileByUri(uri);
  }

  /** Разрешить file URI в его текст и проект. */
  locate(uri: string): { file?: IndexedFile; project?: ProjectIndex } {
    const file = this.findFileByUri(uri);
    if (!file) {
      const canonical = canonicalUriPath(uri);
      const project = canonical ? this.findProjectForPath(canonical) : undefined;
      return project ? { project } : {};
    }
    const project = this.findProjectForFile(file);
    return { file, project };
  }

  getSnapshot(): NormalizedSnapshot {
    return this.snapshot;
  }
}


