import * as path from 'path';

export type CancellationCheck = () => boolean;

const GLOB_SPECIAL_CHARS = '.+^${}()|[]\\';
const globRegexCache = new Map<string, RegExp>();
const regexCache = new Map<string, RegExp | undefined>();
const MAX_REGEX_CACHE_SIZE = 1000;

function cacheRegex(key: string, regex: RegExp | undefined): void {
  if (regexCache.size >= MAX_REGEX_CACHE_SIZE) {
    const oldest = regexCache.keys().next().value;
    if (oldest !== undefined) regexCache.delete(oldest);
  }
  regexCache.set(key, regex);
}

export function cachedRegExp(source: string, flags = ''): RegExp | undefined {
  const key = `${flags}\0${source}`;
  if (regexCache.has(key)) return regexCache.get(key);
  let compiled: RegExp | undefined;
  try {
    compiled = new RegExp(source, flags);
  } catch {
    compiled = undefined;
  }
  cacheRegex(key, compiled);
  return compiled;
}

export function globToRegExp(glob: string): RegExp {
  const cached = globRegexCache.get(glob);
  if (cached) return cached;
  let pattern = '';
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i]!;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        i += 2;
        if (glob[i] === '/') {
          i++;
          pattern += '(?:.*/)?';
        } else {
          pattern += '.*';
        }
        continue;
      }
      pattern += '[^/]*';
      i++;
      continue;
    }
    if (ch === '?') {
      pattern += '[^/]';
      i++;
      continue;
    }
    pattern += GLOB_SPECIAL_CHARS.includes(ch) ? `\\${ch}` : ch;
    i++;
  }
  const regex = new RegExp(`^${pattern}$`);
  if (globRegexCache.size >= MAX_REGEX_CACHE_SIZE) {
    const oldest = globRegexCache.keys().next().value;
    if (oldest !== undefined) globRegexCache.delete(oldest);
  }
  globRegexCache.set(glob, regex);
  return regex;
}

export function matchesGlob(filePath: string, glob: string, baseDir?: string): boolean {
  const normalized = filePath.split(path.sep).join('/');
  const rel = baseDir ? path.relative(baseDir, filePath).split(path.sep).join('/') : normalized;
  const re = globToRegExp(glob.replaceAll('\\', '/'));
  if (re.test(normalized) || re.test(rel)) return true;
  if (!glob.includes('/') && re.test(path.posix.basename(normalized))) return true;
  return false;
}

export function matchesAnyGlob(filePath: string, globs: string[] | undefined, baseDir?: string): boolean {
  if (!globs || globs.length === 0) return false;
  return globs.some((g) => matchesGlob(filePath, g, baseDir));
}

export function relativePathInside(baseDir: string, filePath: string): string | undefined {
  const rel = path.relative(baseDir, filePath);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return undefined;
  }
  return rel.split(path.sep).join('/');
}

export function compareLocations(
  a: { uri: string; range: { start: { line: number; character: number } } },
  b: { uri: string; range: { start: { line: number; character: number } } },
): number {
  if (a.uri !== b.uri) return a.uri < b.uri ? -1 : 1;
  if (a.range.start.line !== b.range.start.line) return a.range.start.line - b.range.start.line;
  return a.range.start.character - b.range.start.character;
}
