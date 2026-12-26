let readOnlyDepth = 0;

/**
 * Выполняет синхронную операцию в режиме read-only кэшей: модульные кэши
 * (например, разбор option-документации) не должны менять постоянное
 * состояние при LLM-запросах.
 */
export function withRequestReadOnly<T>(fn: () => T): T {
  readOnlyDepth++;
  try {
    return fn();
  } finally {
    readOnlyDepth--;
  }
}

export function isRequestReadOnly(): boolean {
  return readOnlyDepth > 0;
}
