import type { DisposableLike } from '../ui/types';
import type { PipelineCancellationToken } from './types';

export class CancellationTokenSource {
  private cancelled = false;
  private readonly listeners = new Set<() => void>();
  private readonly childDisposables: DisposableLike[] = [];

  readonly token: PipelineCancellationToken = {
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

  constructor(private readonly parent?: PipelineCancellationToken) {
    Object.defineProperty(this.token, 'isCancellationRequested', {
      get: () => this.cancelled,
    });
    if (parent) {
      if (parent.isCancellationRequested) this.cancel();
      else {
        this.childDisposables.push(
          parent.onCancellationRequested(() => this.cancel()),
        );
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
        // Отмена не должна падать из-за слушателя.
      }
    }
    this.listeners.clear();
  }

  dispose(): void {
    for (const disposable of this.childDisposables.splice(0)) {
      try {
        disposable.dispose();
      } catch {
        // Игнорируем ошибку dispose.
      }
    }
    this.listeners.clear();
  }
}

export function createCancellationTokenSource(
  parent?: PipelineCancellationToken,
): CancellationTokenSource {
  return new CancellationTokenSource(parent);
}

export function abortedSignalToken(signal: AbortSignal): {
  readonly token: PipelineCancellationToken;
  dispose(): void;
} {
  const source = new CancellationTokenSource();
  const onAbort = (): void => source.cancel();
  if (signal.aborted) source.cancel();
  else signal.addEventListener('abort', onAbort, { once: true });
  return {
    token: source.token,
    dispose: () => {
      signal.removeEventListener('abort', onAbort);
      source.dispose();
    },
  };
}

export function linkCancellation(
  token: PipelineCancellationToken,
  cancel: () => void,
): DisposableLike {
  if (token.isCancellationRequested) {
    cancel();
    return { dispose: () => undefined };
  }
  return token.onCancellationRequested(cancel);
}
