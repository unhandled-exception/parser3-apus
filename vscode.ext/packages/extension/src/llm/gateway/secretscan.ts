const SECRET_PATTERNS: readonly RegExp[] = Object.freeze([
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /-----BEGIN PGP PRIVATE KEY BLOCK-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i,
]);

export function containsSecret(text: string): boolean {
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  return false;
}

export function scanForSecrets(parts: readonly string[]): boolean {
  if (parts.length === 0) return false;
  if (parts.reduce((sum, part) => sum + part.length, 0) > 200_000) return true;
  if (parts.some((part) => containsSecret(part))) return true;
  const rendered = parts.join('\n');
  if (containsSecret(rendered)) return true;
  const json = JSON.stringify(rendered);
  if (containsSecret(json)) return true;
  const jsonUnescaped = JSON.stringify(parts);
  if (containsSecret(jsonUnescaped)) return true;
  return false;
}
