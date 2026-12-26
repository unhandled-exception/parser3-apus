import type { ProviderAuthMode, ProviderDescriptor, CoreOperation, BuildErrorCode } from './types';

const RESOLVED_ENDPOINT_BRAND = Symbol('ResolvedEndpoint');

export type EndpointMethod = 'GET' | 'POST';

export interface ResolvedEndpoint {
  readonly [RESOLVED_ENDPOINT_BRAND]: true;
  readonly url: string;
  readonly origin: string;
  readonly pathname: string;
  readonly method: EndpointMethod;
  readonly operation: CoreOperation;
  readonly auth: ProviderAuthMode;
  readonly descriptor: ProviderDescriptor;
}

export type ResolveEndpointResult =
  | { readonly ok: true; readonly endpoint: ResolvedEndpoint }
  | { readonly ok: false; readonly code: BuildErrorCode };

const SAFE_SEGMENT = /^[A-Za-z0-9._~-]+$/;

function safeRelativePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.endsWith('/')) return false;
  if (path.includes('//') || path.includes('\\') || path.includes('?') || path.includes('#')) {
    return false;
  }
  for (const segment of path.split('/')) {
    if (!segment || segment === '.' || segment === '..') return false;
    if (!SAFE_SEGMENT.test(segment)) return false;
  }
  return true;
}

function operationMethod(operation: CoreOperation): EndpointMethod {
  return operation === 'models' ? 'GET' : 'POST';
}

export function resolveEndpoint(
  descriptor: ProviderDescriptor,
  operation: CoreOperation,
): ResolveEndpointResult {
  if (!descriptor.capabilities[operation]) return { ok: false, code: 'notEligible' };
  const relativePath = descriptor.paths[operation];
  if (typeof relativePath !== 'string' || !safeRelativePath(relativePath)) {
    return { ok: false, code: 'notEligible' };
  }
  const pathname = `${descriptor.basePath}${relativePath}`;
  const url = `${descriptor.serviceBase}${relativePath}`;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, code: 'invalidRequest' };
  }
  if (
    parsed.origin !== descriptor.origin ||
    parsed.pathname !== pathname ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return { ok: false, code: 'invalidRequest' };
  }
  const endpoint = {
    [RESOLVED_ENDPOINT_BRAND]: true as const,
    url,
    origin: descriptor.origin,
    pathname,
    method: operationMethod(operation),
    operation,
    auth: descriptor.auth,
    descriptor,
  };
  Object.defineProperty(endpoint, RESOLVED_ENDPOINT_BRAND, { enumerable: false });
  Object.freeze(endpoint);
  return { ok: true, endpoint };
}

export function isResolvedEndpoint(value: unknown): value is ResolvedEndpoint {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ResolvedEndpoint> & { [RESOLVED_ENDPOINT_BRAND]?: unknown };
  if (candidate[RESOLVED_ENDPOINT_BRAND] !== true) return false;
  const descriptor = candidate.descriptor;
  const operation = candidate.operation;
  if (!descriptor || typeof descriptor !== 'object') return false;
  if (operation !== 'chat' && operation !== 'fim' && operation !== 'models') return false;
  const expected = resolveEndpoint(descriptor, operation);
  if (!expected.ok) return false;
  return (
    expected.endpoint.url === candidate.url &&
    expected.endpoint.origin === candidate.origin &&
    expected.endpoint.pathname === candidate.pathname &&
    expected.endpoint.method === candidate.method &&
    expected.endpoint.auth === candidate.auth
  );
}

export type BuiltRequest =
  | {
      readonly ok: true;
      readonly endpoint: ResolvedEndpoint;
      readonly method: EndpointMethod;
      readonly serializedBody?: string;
    }
  | { readonly ok: false; readonly code: BuildErrorCode };
