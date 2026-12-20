import * as fs from 'fs';
import * as path from 'path';

interface GitignoreRule {
  base: string;
  negated: boolean;
  directoryOnly: boolean;
  hasSlash: boolean;
  regex: RegExp;
}

function escapeRegexChar(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch;
}

function isOutsideRelative(rel: string): boolean {
  return !rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

function trimTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === ' ') {
    let backslashes = 0;
    for (let i = end - 2; i >= 0 && line[i] === '\\'; i--) backslashes++;
    if (backslashes % 2 === 1) break;
    end--;
  }
  return line.slice(0, end);
}

function globToRegExp(pattern: string): RegExp {
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*') {
      let stars = 0;
      while (pattern[i + stars] === '*') stars++;
      const prevSlash = i === 0 || pattern[i - 1] === '/';
      const nextSlash = pattern[i + stars] === '/';
      const nextEnd = i + stars >= pattern.length;
      if (stars >= 2 && prevSlash && nextSlash) {
        out += '(?:.*/)?';
        i += stars + 1;
        continue;
      }
      if (stars >= 2 && prevSlash && nextEnd && i > 0) {
        out += '.*';
        i += stars;
        continue;
      }
      out += '[^/]*';
      i += stars;
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      i++;
      continue;
    }
    if (ch === '[') {
      let j = i + 1;
      let cls = '[';
      if (pattern[j] === '!' || pattern[j] === '^') {
        cls += '^';
        j++;
      }
      if (pattern[j] === ']') {
        cls += '\\]';
        j++;
      }
      let closed = false;
      while (j < pattern.length) {
        const cc = pattern[j];
        if (cc === ']') {
          cls += ']';
          j++;
          closed = true;
          break;
        }
        if (cc === '\\' && j + 1 < pattern.length) {
          cls += escapeRegexChar(pattern[j + 1]);
          j += 2;
          continue;
        }
        if (cc === '\\' || cc === ']' || cc === '^') cls += `\\${cc}`;
        else cls += cc;
        j++;
      }
      if (closed) {
        // Символ '/' в пути не может совпасть с классом даже через отрицание.
        out += `(?!/)${cls}`;
        i = j;
        continue;
      }
      out += '\\[';
      i++;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < pattern.length) {
        out += escapeRegexChar(pattern[i + 1]);
        i += 2;
      } else {
        out += '\\\\';
        i++;
      }
      continue;
    }
    out += escapeRegexChar(ch);
    i++;
  }
  return new RegExp(`^${out}$`);
}

function parseGitignore(text: string, base: string): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = trimTrailingSpaces(rawLine);
    if (!line || line.startsWith('#')) continue;
    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1);
    }
    let anchored = false;
    if (line.startsWith('/')) {
      anchored = true;
      line = line.slice(1);
    }
    let directoryOnly = false;
    if (line.endsWith('/')) {
      directoryOnly = true;
      line = line.replace(/\/+$/, '');
    }
    if (!line) continue;
    const hasSlash = anchored || line.includes('/');
    rules.push({
      base,
      negated,
      directoryOnly,
      hasSlash,
      regex: globToRegExp(line),
    });
  }
  return rules;
}

export class GitignoreMatcher {
  private root: string;
  private enabled: boolean;
  private dirRules = new Map<string, GitignoreRule[]>();

  constructor(root: string, enabled = true) {
    this.root = path.resolve(root);
    this.enabled = enabled;
  }

  private rulesForDir(dir: string): GitignoreRule[] {
    const cached = this.dirRules.get(dir);
    if (cached) return cached;
    let rules: GitignoreRule[] = [];
    try {
      rules = parseGitignore(
        fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'),
        dir,
      );
    } catch {
      // Нет .gitignore или каталог недоступен — правил для каталога нет.
    }
    this.dirRules.set(dir, rules);
    return rules;
  }

  isIgnored(filePath: string, isDirectory = false): boolean {
    if (!this.enabled) return false;
    const resolved = path.resolve(filePath);
    const rel = path.relative(this.root, resolved);
    if (isOutsideRelative(rel)) return false;
    const components = rel.split(path.sep);
    let currentDir = this.root;
    const active: GitignoreRule[] = [];
    for (let i = 0; i < components.length; i++) {
      const isDir = i < components.length - 1 ? true : isDirectory;
      for (const rule of this.rulesForDir(currentDir)) active.push(rule);
      const target = path.join(currentDir, components[i]);
      let ignored = false;
      for (const rule of active) {
        if (rule.directoryOnly && !isDir) continue;
        const relative = path.relative(rule.base, target);
        if (isOutsideRelative(relative)) continue;
        const relToBase = relative.split(path.sep).join('/');
        const subject = rule.hasSlash ? relToBase : components[i];
        if (rule.regex.test(subject)) ignored = !rule.negated;
      }
      if (ignored) return true;
      if (i < components.length - 1) currentDir = target;
    }
    return false;
  }
}
