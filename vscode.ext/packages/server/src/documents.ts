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
  timer?: NodeJS.Timeout | undefined;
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

  dispose(): void {
    for (const state of this.docs.values()) {
      if (state.timer) clearTimeout(state.timer);
    }
    this.docs.clear();
  }
}

export interface PendingDocumentWorkStats {
  waitCalls: number;
  waitIterations: number;
}

/**
 * Отслеживает фоновые задачи обновления/закрытия открытых документов и
 * позволяет запросу дождаться согласованного состояния ProjectIndex.
 */
export class PendingDocumentWork {
  private pending = new Set<Promise<void>>();
  private waitCalls = 0;
  private waitIterations = 0;

  track(task: Promise<void>): void {
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task));
  }

  get stats(): PendingDocumentWorkStats {
    return { waitCalls: this.waitCalls, waitIterations: this.waitIterations };
  }

  async waitIdle(getWorkspaceReady: () => Promise<void>): Promise<void> {
    this.waitCalls++;
    for (;;) {
      this.waitIterations++;
      const pendingWorkspace = getWorkspaceReady();
      const pending = [...this.pending];
      await Promise.allSettled([pendingWorkspace, ...pending]);
      if (pendingWorkspace === getWorkspaceReady() && this.pending.size === 0) return;
    }
  }

  async settleLatest(
    documents: DocumentManager,
    uri: string,
    getWorkspaceReady: () => Promise<void>,
  ): Promise<{
    state: ReturnType<DocumentManager['ensureParsed']>;
    iterations: number;
  }> {
    let state = documents.ensureParsed(uri);
    let iterations = 0;
    for (;;) {
      iterations++;
      const text = state?.document.getText();
      const parsed = state?.parsed;
      await this.waitIdle(getWorkspaceReady);
      const latest = documents.ensureParsed(uri);
      if (!state && !latest) {
        state = latest;
        break;
      }
      if (state && latest && latest.document.getText() === text && latest.parsed === parsed) {
        state = latest;
        break;
      }
      state = latest;
    }
    return { state, iterations };
  }
}
