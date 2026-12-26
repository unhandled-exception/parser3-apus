/** Чистые правила путей, sensitive-паттернов и glob-сопоставления для egress-фильтра LLM. */

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const SENSITIVE_EXACT = new Set([
  '.env',
  '.netrc',
  '.npmrc',
  '.git-credentials',
  '.htpasswd',
  'auth.json',
  'credentials',
  'secrets',
]);

const SENSITIVE_PREFIX = ['.env.', 'credentials.', 'secrets.'];
const SENSITIVE_EXT = [
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.crt',
  '.cer',
  '.jks',
  '.keystore',
  '.secret',
  '.secrets',
  '.ppk',
  '.gpg',
  '.pgp',
  '.token',
];
const SENSITIVE_ID = ['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519'];
const SENSITIVE_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.kube', '.secrets', 'secrets']);

export function normalizeNfc(value: string): string {
  return value.normalize('NFC');
}

export function isSensitiveSegment(segment: string): boolean {
  const normalized = normalizeNfc(segment).toLowerCase();
  if (!normalized) return false;
  if (SENSITIVE_EXACT.has(normalized)) return true;
  if (SENSITIVE_PREFIX.some((prefix) => normalized.startsWith(prefix))) return true;
  if (SENSITIVE_EXT.some((ext) => normalized.endsWith(ext))) return true;
  if (SENSITIVE_ID.some((id) => normalized === id || normalized.startsWith(`${id}.`))) return true;
  if (SENSITIVE_DIRS.has(normalized)) return true;
  return false;
}

export function isSensitivePath(path: string): boolean {
  return path.split(/[\\/]+/).some((segment) => isSensitiveSegment(segment));
}

export type UriPathResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly code: 'invalidUri' | 'unsupportedScheme' };

const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function parseStrictFileUri(uri: string, platform: NodeJS.Platform = process.platform): UriPathResult {
  if (typeof uri !== 'string' || CONTROL_CHARS.test(uri)) return { ok: false, code: 'invalidUri' };
  if (!uri.startsWith('file://')) {
    return { ok: false, code: uri.includes(':') ? 'unsupportedScheme' : 'invalidUri' };
  }
  if (uri.includes('?') || uri.includes('#') || uri.includes('\\')) {
    return { ok: false, code: 'invalidUri' };
  }
  const encoded = uri.slice('file://'.length);
  if (!encoded.startsWith('/')) {
    if (!/^[A-Za-z]:\//.test(encoded) && !/^[A-Za-z]:%2f/i.test(encoded)) {
      return { ok: false, code: 'invalidUri' };
    }
  }
  const lower = encoded.toLowerCase();
  if (lower.includes('%2f') || lower.includes('%5c') || lower.includes('%00')) {
    return { ok: false, code: 'invalidUri' };
  }
  const decodedSegments: string[] = [];
  for (const part of encoded.split('/')) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      return { ok: false, code: 'invalidUri' };
    }
    if (decoded.includes('\u0000') || decoded.includes('\\')) return { ok: false, code: 'invalidUri' };
    if (decoded === '.' || decoded === '..') return { ok: false, code: 'invalidUri' };
    if (platform === 'win32' || platform === 'darwin' || platform === 'linux') {
      if (decoded.endsWith('.') || decoded.endsWith(' ')) return { ok: false, code: 'invalidUri' };
    }
    if (decoded.includes(':')) {
      if (!(platform === 'win32' && decodedSegments.length === 0 && /^[A-Za-z]:$/.test(decoded))) {
        return { ok: false, code: 'invalidUri' };
      }
    }
    if (DEVICE_NAME.test(decoded)) return { ok: false, code: 'invalidUri' };
    decodedSegments.push(decoded);
  }
  let path = decodedSegments.join('/');
  if (platform === 'win32' && /^[A-Za-z]:\//.test(encoded)) {
    path = decodedSegments.join('/');
    if (!path.startsWith('/')) path = `/${path}`;
  }
  if (!path.startsWith('/')) path = `/${path}`;
  if (platform === 'win32' && /^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
  return { ok: true, path };
}

export type ExcludePatternResult =
  | { readonly ok: true; readonly patterns: readonly string[] }
  | { readonly ok: false };

export function validateExcludePatterns(raw: unknown): ExcludePatternResult {
  if (!Array.isArray(raw)) return { ok: false };
  const patterns: string[] = [];
  for (const value of raw) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 512) return { ok: false };
    if (CONTROL_CHARS.test(value) || value.includes('\\')) return { ok: false };
    if (value.startsWith('!') || value.startsWith('/')) return { ok: false };
    if (value.split('/').includes('..')) return { ok: false };
    if (/^[A-Za-z]:/.test(value)) return { ok: false };
    patterns.push(value);
  }
  return { ok: true, patterns };
}

export interface CompiledGlob {
  readonly pattern: string;
  readonly globstar: boolean;
  readonly regex: RegExp;
  readonly dirOnly: boolean;
}

function escapeRegex(value: string): string {
  return value.replace(/[.+^${}()|\\]/g, '\\$&');
}

function globToRegex(pattern: string): string {
  let out = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else if (char === '[') {
      const end = pattern.indexOf(']', index + 1);
      if (end < 0) out += '\\[';
      else {
        out += `[${pattern.slice(index + 1, end).replace(/[\\^]/g, '\\$&')}]`;
        index = end;
      }
    } else {
      out += escapeRegex(char);
    }
  }
  return out;
}

export function compileGlob(
  pattern: string,
  options: { readonly anchored?: boolean; readonly caseInsensitive?: boolean; readonly negated?: boolean } = {},
): CompiledGlob {
  let raw = normalizeNfc(pattern);
  let negated = options.negated ?? false;
  let dirOnly = false;
  if (raw.startsWith('!') && !options.anchored) {
    negated = true;
    raw = raw.slice(1);
  }
  if (raw.endsWith('/')) {
    dirOnly = true;
    raw = raw.slice(0, -1);
  }
  const anchored = options.anchored || raw.startsWith('/') || raw.includes('/');
  if (raw.startsWith('/')) raw = raw.slice(1);
  const body = globToRegex(raw);
  const prefix = anchored ? '^' : '(?:^|.*/)';
  const suffix = dirOnly ? '(?:/.*)?$' : '$';
  const source = `${prefix}${body}${suffix}`;
  return {
    pattern: `${negated ? '!' : ''}${pattern}`,
    globstar: raw.includes('**'),
    dirOnly,
    regex: new RegExp(source, options.caseInsensitive ? 'i' : ''),
  };
}

export function matchCompiledGlob(glob: CompiledGlob, relativePath: string): boolean {
  return glob.regex.test(normalizeNfc(relativePath).replace(/\\/g, '/'));
}

export interface IgnoreRule {
  readonly negated: boolean;
  readonly compiled: CompiledGlob;
}

export function parseGitignoreRules(text: string, caseInsensitive: boolean): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim() || line.startsWith('#')) continue;
    const negated = line.startsWith('!');
    const body = negated ? line.slice(1) : line;
    if (!body) continue;
    rules.push({
      negated,
      compiled: compileGlob(body, { caseInsensitive }),
    });
  }
  return rules;
}
