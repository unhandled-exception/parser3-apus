import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LayerInput, mergeLayers } from './merge';
import { CatalogLayer, NormalizedSnapshot } from './types';
import { ValidationError, validateLayer } from './validation';

export interface CatalogLoadOptions {
  builtinPath?: string;
  configDir?: string;
  projectRoots?: string[];
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homedir?: string;
}

export interface CatalogLoadResult {
  snapshot: NormalizedSnapshot;
  errors: ValidationError[];
  warnings: string[];
}

export function defaultConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  if (env.PARSER3_APUS_CONFIG_DIR) return env.PARSER3_APUS_CONFIG_DIR;
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'parser3-apus');
  }
  const xdg = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(xdg, 'parser3-apus');
}

export function defaultBuiltinPath(): string {
  return path.join(__dirname, 'builtin.json');
}

function readJsonFile(
  file: string,
  errors: ValidationError[],
): unknown | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    errors.push({ file, pointer: '/', message: `cannot read: ${(err as Error).message}` });
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    errors.push({ file, pointer: '/', message: `invalid JSON: ${(err as Error).message}` });
    return undefined;
  }
}

export function loadCatalog(options: CatalogLoadOptions = {}): CatalogLoadResult {
  const errors: ValidationError[] = [];
  const warnings: string[] = [];
  const layers: LayerInput[] = [];

  const builtinPath = options.builtinPath ?? defaultBuiltinPath();
  const builtinData = readJsonFile(builtinPath, errors);
  if (builtinData === undefined) {
    if (errors.length === 0) {
      errors.push({ file: builtinPath, pointer: '/', message: 'builtin catalog asset is missing' });
    }
  } else {
    const builtin = validateLayer(builtinData, builtinPath);
    if (builtin.ok && builtin.value) {
      layers.push({ origin: 'builtin', layer: builtin.value });
    } else {
      errors.push(...builtin.errors);
    }
  }

  const configDir = options.configDir ?? defaultConfigDir(options.env, options.platform, options.homedir);
  const userFile = path.join(configDir, 'catalog.json');
  const readOverlay = (file: string, origin: 'user' | 'project'): void => {
    const data = readJsonFile(file, errors);
    if (data === undefined) return;
    const result = validateLayer(data, file);
    if (result.ok && result.value) {
      layers.push({ origin, layer: result.value });
    } else {
      errors.push(...result.errors);
      warnings.push(`catalog layer rejected: ${file}`);
    }
  };
  readOverlay(userFile, 'user');
  for (const root of options.projectRoots ?? []) {
    readOverlay(path.join(root, '.parser3-apus', 'catalog.json'), 'project');
  }
  if (!layers.some((l) => l.origin === 'builtin')) {
    // Возвращаем пустой снимок, чтобы вызывающий код мог работать и сообщать об ошибках.
    const empty: CatalogLayer = { schemaVersion: 1, classes: [], sqlRules: [] };
    layers.push({ origin: 'builtin', layer: empty });
  }
  const snapshot = mergeLayers(layers, warnings);
  return { snapshot, errors, warnings };
}

export interface ValidateCatalogResult {
  ok: boolean;
  errors: ValidationError[];
  warnings: string[];
  snapshot?: NormalizedSnapshot;
  text: string;
}

export function validateCatalog(options: CatalogLoadOptions = {}): ValidateCatalogResult {
  const result = loadCatalog(options);
  const ok = result.errors.length === 0;
  const lines: string[] = [];
  if (ok) {
    lines.push(
      `Catalog OK: ${result.snapshot.classes.length} classes, ${result.snapshot.sqlRules.length} SQL rules`,
    );
  } else {
    lines.push(`Catalog validation failed: ${result.errors.length} error(s)`);
    for (const err of result.errors) {
      lines.push(`${err.file}${err.pointer}: ${err.message}`);
    }
  }
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  return {
    ok,
    errors: result.errors,
    warnings: result.warnings,
    snapshot: result.snapshot,
    text: lines.join('\n'),
  };
}

export type CatalogListener = (snapshot: NormalizedSnapshot, errors: ValidationError[]) => void;

export interface CatalogManagerOptions extends CatalogLoadOptions {
  debounceMs?: number;
  watch?: boolean;
}

function rootKey(root: string): string {
  try {
    return fs.realpathSync.native(root);
  } catch {
    return path.resolve(root);
  }
}

export class CatalogManager {
  private options: CatalogManagerOptions;
  private projectRoots: string[];
  private snapshot: NormalizedSnapshot;
  private snapshotsByRoot = new Map<string, NormalizedSnapshot>();
  private currentErrors: ValidationError[] = [];
  private listeners = new Set<CatalogListener>();
  private watchers: fs.FSWatcher[] = [];
  private timer: NodeJS.Timeout | undefined;
  private disposed = false;

  constructor(options: CatalogManagerOptions = {}) {
    this.options = { ...options };
    this.projectRoots = [...(options.projectRoots ?? [])];
    const initial = loadCatalog({ ...this.options, projectRoots: this.projectRoots });
    if (initial.snapshot) this.snapshot = initial.snapshot;
    else throw new Error('catalog snapshot unavailable');
    this.computePerRootSnapshots();
    this.currentErrors = this.projectRoots.length > 0 ? this.lastRootErrors : initial.errors;
    if (options.watch !== false) this.installWatchers();
  }

  private lastRootErrors: ValidationError[] = [];

  private computePerRootSnapshots(): void {
    const next = new Map<string, NormalizedSnapshot>();
    const errors: ValidationError[] = [];
    const seenErrors = new Set<string>();
    for (const root of this.projectRoots) {
      const result = loadCatalog({ ...this.options, projectRoots: [root] });
      for (const err of result.errors) {
        const key = `${err.file}|${err.pointer}|${err.message}`;
        if (!seenErrors.has(key)) {
          seenErrors.add(key);
          errors.push(err);
        }
      }
      const key = rootKey(root);
      const previous = this.snapshotsByRoot.get(key);
      if (result.errors.length === 0 || !previous) next.set(key, result.snapshot);
      else next.set(key, previous);
    }
    this.snapshotsByRoot = next;
    this.lastRootErrors = errors;
  }

  getSnapshot(): NormalizedSnapshot {
    return this.snapshot;
  }

  /** Снимок каталога для одного проекта workspace (builtin + user + этот project). */
  getSnapshotForRoot(root: string): NormalizedSnapshot {
    return this.snapshotsByRoot.get(rootKey(root)) ?? this.snapshot;
  }

  getErrors(): ValidationError[] {
    return this.currentErrors;
  }

  getWarnings(): string[] {
    return [...this.snapshot.warnings];
  }

  subscribe(listener: CatalogListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setProjectRoots(roots: string[]): void {
    const next = [...roots];
    if (next.length === this.projectRoots.length && next.every((r, i) => r === this.projectRoots[i])) {
      return;
    }
    this.projectRoots = next;
    this.reload();
    if (this.options.watch !== false) this.installWatchers();
  }

  reload(): NormalizedSnapshot {
    const result = loadCatalog({ ...this.options, projectRoots: this.projectRoots });
    this.computePerRootSnapshots();
    this.currentErrors = this.projectRoots.length > 0 ? this.lastRootErrors : result.errors;
    if (this.currentErrors.length === 0) {
      this.snapshot = result.snapshot;
    } else if (!this.snapshot) {
      this.snapshot = result.snapshot;
    }
    // При ошибках и наличии валидного снимка сохраняем предыдущий валидный
    // снимок (семантика последнего валидного снимка). Валидные корни всё равно
    // получают обновлённые проектные снимки из computePerRootSnapshots().
    for (const listener of this.listeners) {
      try {
        listener(this.snapshot, this.currentErrors);
      } catch {
        // Подписчики не должны ломать перезагрузку каталога.
      }
    }
    return this.snapshot;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.closeWatchers();
    this.listeners.clear();
  }

  private closeWatchers(): void {
    for (const watcher of this.watchers) {
      try {
        watcher.close();
      } catch {
        // игнорируем
      }
    }
    this.watchers = [];
  }

  private scheduleReload(): void {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    const delay = this.options.debounceMs ?? 100;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.reload();
      if (this.options.watch !== false) this.installWatchers();
    }, delay);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  private watchDirectory(dir: string, matchName?: string): void {
    if (!fs.existsSync(dir)) return;
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        if (matchName && filename && filename.toString() !== matchName) return;
        this.scheduleReload();
      });
      watcher.on('error', () => {
        // Ошибки watcher'а (например, удалённый каталог) не должны ронять сервер.
        try {
          watcher.close();
        } catch {
          // игнорируем
        }
      });
      this.watchers.push(watcher);
    } catch {
      // Игнорируем каталоги, которые исчезли или недоступны для наблюдения.
    }
  }

  private watchFileThroughDirectory(file: string): void {
    const dir = path.dirname(file);
    const base = path.basename(file);
    if (fs.existsSync(dir)) {
      this.watchDirectory(dir, base);
      return;
    }
    // Наблюдаем за ближайшим существующим предком, чтобы поймать создание каталога.
    let ancestor = path.dirname(dir);
    while (ancestor && ancestor !== path.dirname(ancestor) && !fs.existsSync(ancestor)) {
      ancestor = path.dirname(ancestor);
    }
    if (ancestor && fs.existsSync(ancestor)) {
      const next = path.relative(ancestor, dir).split(path.sep)[0];
      this.watchDirectory(ancestor, next || undefined);
    }
  }

  private installWatchers(): void {
    this.closeWatchers();
    const configDir = this.options.configDir ?? defaultConfigDir(this.options.env, this.options.platform, this.options.homedir);
    this.watchFileThroughDirectory(path.join(configDir, 'catalog.json'));
    for (const root of this.projectRoots) {
      this.watchFileThroughDirectory(path.join(root, '.parser3-apus', 'catalog.json'));
    }
  }
}
