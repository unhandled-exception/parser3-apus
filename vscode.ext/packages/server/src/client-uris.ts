import * as path from 'path';

export interface PathCodec {
  readonly sep: string;
  resolve(...parts: string[]): string;
  join(...parts: string[]): string;
  relative(from: string, to: string): string;
  normalize(input: string): string;
  normalizeForCompare(input: string): string;
  isAbsolute(input: string): boolean;
}

export interface FileUrlCodec {
  pathToFileURL(filePath: string): string;
  fileURLToPath(uri: string): string;
}

export type ClientUriTarget = { canonicalPath: string } | { uri: string };

export interface ClientUriContext {
  uri: string;
  canonicalPath: string | null;
}

export interface ClientRootInfo {
  canonicalRoot: string;
  clientRootPath: string;
  clientRootUri: string;
}

interface OpenAlias {
  uri: string;
  canonicalKey: string | null;
  recency: number;
}

interface ClientRootEntry {
  canonicalRoot: string;
  canonicalKey: string;
  clientRootPath: string;
  clientRootUri: string;
  clientPathKey: string;
}

function encodePathSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ':');
}

function encodeFilePath(filePath: string, platform: NodeJS.Platform): string {
  const normalized = filePath.replace(/\\/g, '/');
  if (platform === 'win32') {
    if (normalized.startsWith('//')) {
      const rest = normalized.slice(2).split('/').filter((part) => part.length > 0);
      const host = rest.shift() ?? '';
      const pathPart = rest.map(encodePathSegment).join('/');
      return `file://${host}${pathPart ? `/${pathPart}` : '/'}`;
    }
    const driveMatch = /^([A-Za-z]):\/?(.*)$/.exec(normalized);
    if (driveMatch) {
      const drive = driveMatch[1]!.toUpperCase();
      const rest = driveMatch[2]!.split('/').map(encodePathSegment).join('/');
      return `file:///${drive}:/${rest}`;
    }
  }
  const leadingSlash = normalized.startsWith('/');
  const segments = normalized
    .split('/')
    .filter((segment, index) => segment.length > 0 || (leadingSlash && index === 0))
    .map((segment) => encodePathSegment(segment));
  const body = segments.join('/');
  return leadingSlash ? `file://${body}` : `file:///${body}`;
}

function decodeFileUrl(uri: string, platform: NodeJS.Platform): string {
  if (!uri.startsWith('file:')) {
    throw new Error(`not a file URL: ${uri}`);
  }
  const withoutHash = uri.slice(0, uri.indexOf('#') < 0 ? uri.length : uri.indexOf('#'));
  const withoutQuery = withoutHash.slice(
    0,
    withoutHash.indexOf('?') < 0 ? withoutHash.length : withoutHash.indexOf('?'),
  );
  const rest = withoutQuery.slice('file:'.length);
  let authority = '';
  let pathname = rest;
  if (rest.startsWith('//')) {
    const slash = rest.indexOf('/', 2);
    authority = slash < 0 ? rest.slice(2) : rest.slice(2, slash);
    pathname = slash < 0 ? '/' : rest.slice(slash);
  }
  const decodedPath = decodeURIComponent(pathname);
  if (platform === 'win32') {
    if (authority && authority.toLowerCase() !== 'localhost') {
      return path.win32.normalize(`\\\\${authority}${decodedPath.replace(/\//g, '\\')}`);
    }
    const drivePath = decodedPath.replace(/\//g, '\\');
    if (/^\\[A-Za-z]:/.test(drivePath)) return path.win32.normalize(drivePath.slice(1));
    return path.win32.normalize(drivePath);
  }
  return path.posix.normalize(decodedPath);
}

export function pathCodec(platform: NodeJS.Platform): PathCodec {
  const impl = platform === 'win32' ? path.win32 : path.posix;
  return {
    sep: impl.sep,
    resolve: (...parts) => impl.resolve(...parts),
    join: (...parts) => impl.join(...parts),
    relative: (from, to) => impl.relative(from, to),
    normalize: (input) => impl.normalize(input),
    normalizeForCompare: (input) =>
      platform === 'win32' ? impl.normalize(input).toLowerCase() : impl.normalize(input),
    isAbsolute: (input) => impl.isAbsolute(input),
  };
}

export function fileUrlCodec(platform: NodeJS.Platform): FileUrlCodec {
  return {
    pathToFileURL: (filePath) => encodeFilePath(filePath, platform),
    fileURLToPath: (uri) => decodeFileUrl(uri, platform),
  };
}

function isRootPath(rootPath: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') {
    if (/^[A-Za-z]:\\$/.test(rootPath)) return true;
    if (/^\\\\[^\\]+\\[^\\]+\\$/.test(rootPath)) return true;
    return rootPath === '\\';
  }
  return rootPath === '/';
}

function stripTrailingSeparators(input: string, platform: NodeJS.Platform): string {
  let current = input;
  if (isRootPath(current, platform)) return current;
  const sep = platform === 'win32' ? '\\' : '/';
  while (current.length > 1 && current.endsWith(sep) && !isRootPath(current, platform)) {
    current = current.slice(0, -1);
  }
  return current;
}

function normalizeClientRootPath(rootPath: string, codec: PathCodec, platform: NodeJS.Platform): string {
  const resolved = codec.resolve(rootPath);
  return stripTrailingSeparators(codec.normalize(resolved), platform);
}

function containsPath(codec: PathCodec, root: string, candidate: string): boolean {
  const rel = codec.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${codec.sep}`) && rel !== '..' && !codec.isAbsolute(rel));
}

function canonicalUriFor(canonicalPath: string, codec: PathCodec, urlCodec: FileUrlCodec): string {
  return urlCodec.pathToFileURL(codec.normalize(canonicalPath));
}

export class ClientUriMapper {
  private readonly platform: NodeJS.Platform;
  private readonly codec: PathCodec;
  private readonly urlCodec: FileUrlCodec;
  private roots: ClientRootEntry[] = [];
  private openAliases = new Map<string, OpenAlias>();
  private openedByCanonical = new Map<string, Set<string>>();
  private recencyCounter = 0;

  constructor(options: {
    platform: NodeJS.Platform;
    path: PathCodec;
    url: FileUrlCodec;
  }) {
    this.platform = options.platform;
    this.codec = options.path;
    this.urlCodec = options.url;
  }

  private clientKey(uri: string): string {
    try {
      if (uri.startsWith('file:')) {
        return this.codec.normalizeForCompare(this.urlCodec.fileURLToPath(uri));
      }
    } catch {
      // Non-file URI: keep the exact string.
    }
    return uri;
  }

  private clientPathKey(filePath: string): string {
    return this.codec.normalizeForCompare(filePath);
  }

  private canonicalKey(canonicalPath: string): string {
    return this.codec.normalizeForCompare(canonicalPath);
  }

  setClientRoots(entries: Array<{ uri: string; canonicalPath: string }>): void {
    const seen = new Set<string>();
    const next: ClientRootEntry[] = [];
    for (const entry of entries) {
      let clientPath: string;
      try {
        clientPath = this.urlCodec.fileURLToPath(entry.uri);
      } catch {
        continue;
      }
      const normalizedClient = normalizeClientRootPath(clientPath, this.codec, this.platform);
      const clientPathKey = this.clientPathKey(normalizedClient);
      if (seen.has(clientPathKey)) continue;
      seen.add(clientPathKey);
      const canonicalRoot = this.codec.normalize(entry.canonicalPath);
      next.push({
        canonicalRoot,
        canonicalKey: this.canonicalKey(canonicalRoot),
        clientRootPath: normalizedClient,
        clientRootUri: this.urlCodec.pathToFileURL(normalizedClient),
        clientPathKey,
      });
    }
    this.roots = next;
  }

  noteOpen(uri: string, canonicalPath: string | null): void {
    const key = this.clientKey(uri);
    const canonicalKey = canonicalPath === null ? null : this.canonicalKey(canonicalPath);
    const previous = this.openAliases.get(key);
    if (previous?.canonicalKey && previous.canonicalKey !== canonicalKey) {
      this.openedByCanonical.get(previous.canonicalKey)?.delete(key);
    }
    this.recencyCounter++;
    this.openAliases.set(key, { uri, canonicalKey, recency: this.recencyCounter });
    if (canonicalKey !== null) {
      let keys = this.openedByCanonical.get(canonicalKey);
      if (!keys) {
        keys = new Set();
        this.openedByCanonical.set(canonicalKey, keys);
      }
      keys.add(key);
    }
  }

  noteChange(uri: string): void {
    const key = this.clientKey(uri);
    const entry = this.openAliases.get(key);
    if (!entry) return;
    this.recencyCounter++;
    entry.recency = this.recencyCounter;
  }

  noteClose(uri: string): void {
    const key = this.clientKey(uri);
    const entry = this.openAliases.get(key);
    if (!entry) return;
    this.openAliases.delete(key);
    if (entry.canonicalKey !== null) {
      this.openedByCanonical.get(entry.canonicalKey)?.delete(key);
    }
  }

  openUrisFor(canonicalPath: string): string[] {
    const canonicalKey = this.canonicalKey(canonicalPath);
    const keys = this.openedByCanonical.get(canonicalKey);
    if (!keys || keys.size === 0) return [];
    return [...keys]
      .map((key) => this.openAliases.get(key))
      .filter((entry): entry is OpenAlias => entry !== undefined)
      .sort((left, right) => right.recency - left.recency)
      .map((entry) => entry.uri);
  }

  private canonicalAliasFor(canonicalPath: string, canonicalKey: string): string | undefined {
    for (const uri of this.openUrisFor(canonicalPath)) {
      if (this.clientKey(uri) === canonicalKey) return uri;
    }
    return undefined;
  }

  private aliasForRoot(canonicalPath: string, contextUri?: string): ClientRootInfo | undefined {
    const entries = this.roots.filter((entry) => containsPath(this.codec, entry.canonicalRoot, canonicalPath));
    if (entries.length === 0) return undefined;
    const maxLength = Math.max(...entries.map((entry) => entry.canonicalKey.length));
    const matchingRoot = entries.filter((entry) => entry.canonicalKey.length === maxLength);
    const canonicalRootKey = matchingRoot[0]!.canonicalKey;
    const aliases = this.roots.filter((entry) => entry.canonicalKey === canonicalRootKey);
    let chosen = aliases[0]!;
    if (contextUri) {
      try {
        if (contextUri.startsWith('file:')) {
          const contextPath = this.codec.normalize(this.urlCodec.fileURLToPath(contextUri));
          const candidates = aliases.filter((entry) =>
            containsPath(this.codec, entry.clientRootPath, contextPath),
          );
          if (candidates.length > 0) {
            chosen = candidates.sort(
              (left, right) => right.clientPathKey.length - left.clientPathKey.length,
            )[0]!;
          }
        }
      } catch {
        // Non-file or malformed context: keep the first registered alias.
      }
    }
    if (aliases.length === 0) return undefined;
    return {
      canonicalRoot: chosen.canonicalRoot,
      clientRootPath: chosen.clientRootPath,
      clientRootUri: chosen.clientRootUri,
    };
  }

  rootFor(canonicalPath: string, contextUri?: string): ClientRootInfo | undefined {
    return this.aliasForRoot(canonicalPath, contextUri);
  }

  private isKnownClientUri(uri: string): boolean {
    if (!uri.startsWith('file:')) return true;
    let clientPath: string;
    try {
      clientPath = this.codec.normalize(this.urlCodec.fileURLToPath(uri));
    } catch {
      return true;
    }
    const key = this.clientPathKey(clientPath);
    if (this.openAliases.has(key)) return true;
    return this.roots.some((root) => containsPath(this.codec, root.clientRootPath, clientPath));
  }

  primaryUriFor(canonicalPath: string): string {
    const canonical = this.codec.normalize(canonicalPath);
    const canonicalKey = this.canonicalKey(canonical);
    const root = this.rootFor(canonical);
    if (root) {
      const relativePath = this.codec.relative(root.canonicalRoot, canonical);
      return this.urlCodec.pathToFileURL(
        this.codec.join(root.clientRootPath, relativePath),
      );
    }
    const canonicalAlias = this.canonicalAliasFor(canonical, canonicalKey);
    if (canonicalAlias) return canonicalAlias;
    const newest = this.openUrisFor(canonical).find(
      (uri) => this.clientKey(uri) !== canonicalKey,
    );
    return newest ?? canonicalUriFor(canonical, this.codec, this.urlCodec);
  }

  primaryOpenUriFor(canonicalPath: string): string | undefined {
    const canonicalKey = this.canonicalKey(canonicalPath);
    const uris = this.openUrisFor(canonicalPath);
    if (uris.length === 0) return undefined;
    const canonicalAlias = uris.find((uri) => this.clientKey(uri) === canonicalKey);
    return canonicalAlias ?? uris[0];
  }

  toClientUri(target: ClientUriTarget, context?: ClientUriContext): string {
    if ('uri' in target) {
      if (context && context.uri === target.uri) return context.uri;
      if (!target.uri.startsWith('file:')) return target.uri;
      if (this.isKnownClientUri(target.uri)) return target.uri;
      let canonicalPath: string;
      try {
        canonicalPath = this.codec.normalize(this.urlCodec.fileURLToPath(target.uri));
      } catch {
        return target.uri;
      }
      return this.mapCanonicalPath(canonicalPath, context);
    }
    const canonicalPath = this.codec.normalize(target.canonicalPath);
    if (
      context?.canonicalPath &&
      this.codec.normalizeForCompare(context.canonicalPath) ===
        this.codec.normalizeForCompare(canonicalPath)
    ) {
      return context.uri;
    }
    return this.mapCanonicalPath(canonicalPath, context);
  }

  private mapCanonicalPath(canonicalPath: string, context?: ClientUriContext): string {
    const canonicalKey = this.canonicalKey(canonicalPath);
    const root = this.rootFor(canonicalPath, context?.uri);
    if (root) {
      const relativePath = this.codec.relative(root.canonicalRoot, canonicalPath);
      return this.urlCodec.pathToFileURL(
        this.codec.join(root.clientRootPath, relativePath),
      );
    }
    const uris = this.openUrisFor(canonicalPath);
    const canonicalAlias = uris.find((uri) => this.clientKey(uri) === canonicalKey);
    if (canonicalAlias) return canonicalAlias;
    const symlinkAlias = uris.find((uri) => this.clientKey(uri) !== canonicalKey);
    if (symlinkAlias) return symlinkAlias;
    return canonicalUriFor(canonicalPath, this.codec, this.urlCodec);
  }
}
