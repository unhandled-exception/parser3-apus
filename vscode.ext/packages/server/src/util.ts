import * as path from 'path';

export type CancellationCheck = () => boolean;

const GLOB_SPECIAL_CHARS = '.+^${}()|[]\\';
const globRegexCache = new Map<string, RegExp>();
const regexCache = new Map<string, RegExp | undefined>();
const MAX_REGEX_CACHE_SIZE = 1000;

function cacheBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.size >= MAX_REGEX_CACHE_SIZE) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function cachedValue<K, V>(map: Map<K, V>, key: K, compute: () => V): V {
  if (map.has(key)) return map.get(key) as V;
  const value = compute();
  cacheBounded(map, key, value);
  return value;
}

export function cachedRegExp(source: string, flags = ''): RegExp | undefined {
  const create = (): RegExp | undefined => {
    try {
      return new RegExp(source, flags);
    } catch {
      return undefined;
    }
  };
  if (flags.includes('g') || flags.includes('y')) return create();
  return cachedValue(regexCache, `${flags}\0${source}`, create);
}

export function globToRegExp(glob: string): RegExp {
  return cachedValue(globRegexCache, glob, () => {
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
    return new RegExp(`^${pattern}$`);
  });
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
