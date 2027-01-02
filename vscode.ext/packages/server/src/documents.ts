import {
  TextDocument,
  TextDocumentContentChangeEvent,
} from 'vscode-languageserver-textdocument';
import { ParseResult, parse } from '@parser3-apus/parser';

export interface DocumentState {
  uri: string;
  document: TextDocument;
  version: number;
  parsed?: ParseResult | undefined;
  dirty: boolean;
  generation: number;
}

export type ParseCallback = (uri: string, text: string, parsed: ParseResult) => void;

export interface DocumentManagerOptions {
  notify?: boolean;
  onParsed?: ParseCallback;
}

export interface EnsureParsedOptions {
  notify?: boolean;
  canonicalPath?: string;
}

export class DocumentManager {
  private docs = new Map<string, DocumentState>();
  private readonly defaultNotify: boolean;
  private readonly onParsed: ParseCallback | undefined;

  constructor(options: DocumentManagerOptions = {}) {
    this.onParsed = options.onParsed;
    this.defaultNotify = options.notify === true && options.onParsed !== undefined;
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
  }

  change(uri: string, changes: TextDocumentContentChangeEvent[], version?: number): void {
    const state = this.docs.get(uri);
    if (!state) return;
    const nextVersion = version ?? state.version + 1;
    state.document = TextDocument.update(state.document, changes, nextVersion);
    state.version = nextVersion;
    state.dirty = true;
    state.parsed = undefined;
    state.generation++;
  }

  close(uri: string): void {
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

  getVersion(uri: string): number | undefined {
    return this.docs.get(uri)?.version;
  }

  /** Вернуть документ и разбор, синхронно разобрав буфер при необходимости. */
  ensureParsed(
    uri: string,
    options: EnsureParsedOptions = {},
  ): { document: TextDocument; parsed: ParseResult } | undefined {
    const state = this.docs.get(uri);
    if (!state) return undefined;
    if (state.dirty || !state.parsed) {
      const text = state.document.getText();
      const parsed = parse(text, { file: options.canonicalPath ?? state.uri });
      state.parsed = parsed;
      state.dirty = false;
      const notify =
        options.notify !== undefined ? options.notify : this.defaultNotify;
      if (notify && this.onParsed) this.onParsed(state.uri, text, parsed);
    }
    return { document: state.document, parsed: state.parsed! };
  }

  dispose(): void {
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
    let state = documents.ensureParsed(uri, { notify: false });
    let iterations = 0;
    for (;;) {
      iterations++;
      const text = state?.document.getText();
      const parsed = state?.parsed;
      await this.waitIdle(getWorkspaceReady);
      const latest = documents.ensureParsed(uri, { notify: false });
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
