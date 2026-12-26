import type { DisposableLike, InlineSnoozeService } from './types';

export function createInlineSnoozeService(): InlineSnoozeService {
  let snoozed = false;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Ошибка слушателя не должна ломать snooze.
      }
    }
  };
  const set = (value: boolean) => {
    if (snoozed === value) return;
    snoozed = value;
    notify();
  };
  return {
    isSnoozed: () => snoozed,
    snooze: () => set(true),
    cancel: () => set(false),
    onDidChange: (listener): DisposableLike => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    reset: () => set(false),
  };
}
