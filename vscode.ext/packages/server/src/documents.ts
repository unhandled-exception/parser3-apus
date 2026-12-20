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

export class DocumentManager {
  private docs = new Map<string, DocumentState>();
  private debounceMs: number;
  private onParsed: ParseCallback;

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
    const updated = TextDocument.update(
      state.document,
      changes,
      version ?? state.version + 1,
    );
    state.document = updated;
    state.version = version ?? state.version + 1;
    state.dirty = true;
    this.schedule(state);
  }

  close(uri: string): void {
    const state = this.docs.get(uri);
    if (state?.timer) clearTimeout(state.timer);
    this.docs.delete(uri);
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

  dispose(): void {
    for (const state of this.docs.values()) {
      if (state.timer) clearTimeout(state.timer);
    }
    this.docs.clear();
  }
}
