import { INLINE_CACHE_SIZE } from '@parser3-apus/llm-contract';
import type { InlineFeature, InlineTriggerKind } from './types';

export interface InlineCacheEntry {
  readonly uri: string;
  readonly feature: InlineFeature;
  readonly triggerKind: InlineTriggerKind;
  readonly instance: object;
  readonly version: number;
  readonly eol: '\n' | '\r\n';
  readonly text: string;
}

export class InlineCache {
  private readonly entries = new Map<string, InlineCacheEntry>();

  constructor(private readonly maxEntries = INLINE_CACHE_SIZE) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string): InlineCacheEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set(key: string, entry: InlineCacheEntry): void {
    if (this.maxEntries <= 0) return;
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  clearUri(uri: string): void {
    for (const [key, entry] of [...this.entries]) {
      if (entry.uri === uri) this.entries.delete(key);
    }
  }

  clearAutomatic(): void {
    for (const [key, entry] of [...this.entries]) {
      if (entry.triggerKind === 'Automatic') this.entries.delete(key);
    }
  }
}
