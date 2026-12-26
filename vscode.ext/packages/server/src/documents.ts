import {
  TextDocument,
  TextDocumentContentChangeEvent,
} from 'vscode-languageserver-textdocument';
import { ParseResult, parse } from '@parser3-apus/parser';

export interface DocumentState {
  uri: string;
  document: TextDocument;
  version: number;
  parsed?: ParseResult;
  dirty: boolean;
  generation: number;
  timer?: NodeJS.Timeout;
}

export type ParseCallback = (uri: string, text: string, parsed: ParseResult) => void;

export interface DocumentSnapshot {
  uri: string;
  version: number;
  text: string;
  parsed: ParseResult;
}

export type DocumentSnapshotResult =
  | { status: 'ok'; snapshot: DocumentSnapshot }
  | { status: 'notOpen' }
  | { status: 'stale'; currentVersion: number };

const REQUEST_PARSE_CACHE_SIZE = 32;

export class DocumentManager {
  private docs = new Map<string, DocumentState>();
  private debounceMs: number;
  private onParsed: ParseCallback;
  private requestParseCache = new Map<string, { text: string; parsed: ParseResult }>();

  constructor(onParsed: ParseCallback, debounceMs = 40) {
    this.onParsed = onParsed;
    this.debounceMs = debounceMs;
  }

  open(uri: string, text: string, version = 0): void {
    const document = TextDocument.create(uri, 'parser3', version, text);
    const state: DocumentState = {
      uri,
      document,
      version,
      dirty: true,
      generation: 0,
    };
    this.docs.set(uri, state);
    this.schedule(state);
  }

  change(uri: string, changes: TextDocumentContentChangeEvent[], version?: number): void {
    const state = this.docs.get(uri);
    if (!state) return;
    const nextVersion = version ?? state.version + 1;
    state.document = TextDocument.update(state.document, changes, nextVersion);
    state.version = nextVersion;
    state.dirty = true;
    this.schedule(state);
  }

  close(uri: string): void {
    const state = this.docs.get(uri);
    if (state?.timer) clearTimeout(state.timer);
    this.docs.delete(uri);
    for (const key of [...this.requestParseCache.keys()]) {
      if (key.startsWith(`${uri}\0`)) this.requestParseCache.delete(key);
    }
  }

  has(uri: string): boolean {
    return this.docs.has(uri);
  }

  uris(): string[] {
    return [...this.docs.keys()];
  }

  getText(uri: string): string | undefined {
    return this.docs.get(uri)?.document.getText();
  }

  getDocument(uri: string): TextDocument | undefined {
    return this.docs.get(uri)?.document;
  }

  private schedule(state: DocumentState): void {
    if (state.timer) clearTimeout(state.timer);
    const generation = ++state.generation;
    state.timer = setTimeout(() => {
      if (state.generation !== generation) return;
      state.timer = undefined;
      this.parseState(state);
    }, this.debounceMs);
    if (typeof state.timer.unref === 'function') state.timer.unref();
  }

  private parseState(state: DocumentState): void {
    if (!state.dirty && state.parsed) return;
    const text = state.document.getText();
    const parsed = parse(text, { file: state.uri });
    state.parsed = parsed;
    state.dirty = false;
    this.onParsed(state.uri, text, parsed);
  }

  /** Вернуть текущий разбор, синхронно разобрав, если дебаунс ещё ожидает. */
  ensureParsed(uri: string): { document: TextDocument; parsed: ParseResult } | undefined {
    const state = this.docs.get(uri);
    if (!state) return undefined;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = undefined;
    }
    if (state.dirty || !state.parsed) {
      this.parseState(state);
    }
    return { document: state.document, parsed: state.parsed! };
  }

  /** Дождаться срабатывания таймера дебаунса (используется в тестах). */
  waitForScheduled(uri: string): Promise<void> {
    const state = this.docs.get(uri);
    if (!state || !state.timer) return Promise.resolve();
    return new Promise((resolve) => {
      const generation = state.generation;
      const check = (): void => {
        if (!this.docs.has(uri) || state.generation !== generation || !state.timer) {
          resolve();
          return;
        }
        setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });
  }

  /**
   * Не мутирующий снимок документа для LLM-запросов: не трогает таймеры,
   * состояние и колбэк разбора. Единственный кэш — ограниченный parse-кэш по
   * uri+version, который очищается при закрытии и dispose.
   */
  snapshot(uri: string, version: number): DocumentSnapshotResult {
    const state = this.docs.get(uri);
    if (!state) return { status: 'notOpen' };
    if (state.version !== version) {
      return { status: 'stale', currentVersion: state.version };
    }
    const text = state.document.getText();
    const key = `${uri}\0${version}`;
    const cached = this.requestParseCache.get(key);
    if (cached && cached.text === text) {
      this.requestParseCache.delete(key);
      this.requestParseCache.set(key, cached);
      return {
        status: 'ok',
        snapshot: { uri, version, text, parsed: cached.parsed },
      };
    }
    const parsed = parse(text, { file: uri });
    this.requestParseCache.set(key, { text, parsed });
    if (this.requestParseCache.size > REQUEST_PARSE_CACHE_SIZE) {
      const oldest = this.requestParseCache.keys().next().value;
      if (oldest !== undefined) this.requestParseCache.delete(oldest);
    }
    return { status: 'ok', snapshot: { uri, version, text, parsed } };
  }

  dispose(): void {
    for (const state of this.docs.values()) {
      if (state.timer) clearTimeout(state.timer);
    }
    this.docs.clear();
    this.requestParseCache.clear();
  }
}
