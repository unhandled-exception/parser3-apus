import type { DisposableLike } from '../../ui/types';
import type { InlineCancellationToken } from './types';

export class InlineCancellationSource {
  private cancelled = false;
  private readonly listeners = new Set<() => void>();
  private readonly children: DisposableLike[] = [];

  readonly token: InlineCancellationToken = {
    isCancellationRequested: false,
    onCancellationRequested: (listener: () => void): DisposableLike => {
      if (this.cancelled) {
        listener();
        return { dispose: () => undefined };
      }
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    },
  };

  constructor(parent?: InlineCancellationToken) {
    Object.defineProperty(this.token, 'isCancellationRequested', {
      get: () => this.cancelled,
    });
    if (parent) {
      if (parent.isCancellationRequested) {
        this.cancel();
      } else {
        const link = parent.onCancellationRequested(() => this.cancel());
        this.children.push(link);
      }
    }
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // Ошибка слушателя не должна ломать отмену.
      }
    }
    this.listeners.clear();
  }

  dispose(): void {
    for (const child of this.children.splice(0)) {
      try {
        child.dispose();
      } catch {
        // Игнорируем ошибку dispose.
      }
    }
    this.listeners.clear();
  }
}

export function linkInlineCancellation(
  token: InlineCancellationToken,
  cancel: () => void,
): DisposableLike {
  if (token.isCancellationRequested) {
    cancel();
    return { dispose: () => undefined };
  }
  return token.onCancellationRequested(cancel);
}
