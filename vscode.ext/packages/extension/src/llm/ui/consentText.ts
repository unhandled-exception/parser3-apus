import type {
  ConsentDescriptor,
  DataCategory,
  EndpointConsentDescriptor,
  InlineAutoConsentDescriptor,
  LlmFeature,
  LocalDiscoveryDescriptor,
  TestConnectionMode,
} from '@parser3-apus/llm-contract';
import { consentValue } from './sanitize';
import { formatHostLocation } from './status';

const FEATURE_LABELS: Record<LlmFeature, string> = {
  docs: 'Generate ## documentation',
  inline_manual: 'Inline completion (manual)',
  inline_auto: 'Inline completion (automatic)',
  fix: 'Fix with AI',
};

const CATEGORY_LABELS: Record<DataCategory | 'local_probe', string> = {
  current_code: 'Current code',
  semantic_context: 'Semantic context (signatures, docs, options, catalog)',
  file_paths: 'File paths',
  diagnostics: 'Diagnostics',
  local_probe: 'Local probe (GET only, no code or key)',
};

function exact(value: string, lines: string[], label: string): boolean {
  const safe = consentValue(value);
  if (safe === null) return false;
  lines.push(`${label}: ${safe}`);
  return true;
}

function renderOperations(
  operations: readonly EndpointConsentDescriptor['allowedOperations'][number][],
  lines: string[],
): boolean {
  lines.push('Allowed requests:');
  for (const op of operations) {
    const safe = consentValue(op.url);
    if (safe === null) return false;
    if (op.operation === 'testConnection') {
      const mode = op.method === 'GET' ? 'get-models' : 'post-chat';
      lines.push(`  - testConnection (${mode}) ${op.method}: ${safe}`);
    } else {
      lines.push(`  - ${op.operation} ${op.method}: ${safe}`);
    }
  }
  return true;
}

export function buildEndpointConsentDetail(descriptor: EndpointConsentDescriptor): string | null {
  const lines: string[] = [];
  lines.push(`Connection: ${descriptor.connectionId}`);
  lines.push(`Workspace: ${descriptor.workspaceId}`);
  lines.push(`Host: ${formatHostLocation(descriptor.hostLocation)}`);
  lines.push(`Provider: ${descriptor.provider}`);
  if (!exact(descriptor.serviceBase, lines, 'Service base')) return null;
  if (!renderOperations(descriptor.allowedOperations, lines)) return null;
  lines.push('Features and data categories:');
  for (const feature of descriptor.allowedFeatures) {
    const info = descriptor.features.find((entry) => entry.feature === feature);
    lines.push(`  - ${FEATURE_LABELS[feature]} (${feature})`);
    if (info) {
      lines.push(`    operations: ${info.operations.join(', ')}`);
      lines.push(`    required categories: ${info.requiredCategories.map((cat) => CATEGORY_LABELS[cat]).join(', ')}`);
    }
    const featureCats = descriptor.allowedCategories.filter((cat) =>
      info ? info.requiredCategories.includes(cat) || cat === 'file_paths' : true,
    );
    lines.push(`    allowed categories: ${featureCats.map((cat) => CATEGORY_LABELS[cat]).join(', ')}`);
  }
  lines.push('All allowed data categories:');
  for (const cat of descriptor.allowedCategories) {
    lines.push(`  - ${CATEGORY_LABELS[cat]}`);
  }
  lines.push(`Policy version: ${descriptor.policyVersion}`);
  lines.push(
    'Global git-excludes are not read; sensitive files are always blocked; a separate consent is required for automatic inline completion.',
  );
  lines.push(
    'Removing inline_auto or narrowing categories/operations removes an existing automatic inline consent.',
  );
  return lines.join('\n');
}

export function buildInlineAutoConsentDetail(descriptor: InlineAutoConsentDescriptor): string | null {
  const lines: string[] = [];
  lines.push(`Connection: ${descriptor.connectionId}`);
  lines.push(`Workspace: ${descriptor.workspaceId}`);
  lines.push(`Host: ${formatHostLocation(descriptor.hostLocation)}`);
  lines.push(`Provider: ${descriptor.provider}`);
  if (!exact(descriptor.serviceBase, lines, 'Service base')) return null;
  if (!renderOperations(descriptor.allowedOperations, lines)) return null;
  lines.push('Background automatic inline requests can use only these operations and categories:');
  for (const cat of descriptor.allowedCategories) {
    lines.push(`  - ${CATEGORY_LABELS[cat]}`);
  }
  lines.push(`Policy version: ${descriptor.policyVersion}`);
  return lines.join('\n');
}

export function buildLocalDiscoveryConsentDetail(descriptor: LocalDiscoveryDescriptor): string | null {
  const lines: string[] = [];
  lines.push(`Host: ${formatHostLocation(descriptor.hostLocation)}`);
  lines.push('Local discovery sends GET requests only, without Authorization, keys or code, even when a key is stored:');
  for (const probe of descriptor.probes) {
    if (!exact(probe.url, lines, `  ${probe.runtime}`)) return null;
  }
  lines.push('Data category: local_probe (GET only, no code or key)');
  lines.push(`Category label: ${CATEGORY_LABELS.local_probe}`);
  lines.push('Local ports and these requests are visible to processes on this host.');
  lines.push(`Probe set version: ${descriptor.probeSetVersion}`);
  lines.push(`Policy version: ${descriptor.policyVersion}`);
  return lines.join('\n');
}

export function buildConsentDetail(descriptor: ConsentDescriptor): string | null {
  if (descriptor.kind === 'endpoint') return buildEndpointConsentDetail(descriptor);
  if (descriptor.kind === 'inlineAuto') return buildInlineAutoConsentDetail(descriptor);
  return buildLocalDiscoveryConsentDetail(descriptor);
}

export function buildPolicyIntroDetail(hostLocationText: string): string {
  return [
    'Parser3 APUS LLM assistant',
    `Host: ${hostLocationText}`,
    'No data is sent until you explicitly allow an endpoint and its operations.',
    'Data categories: current code, semantic context, file paths, diagnostics; local probe is separate.',
    'Only provenance-checked workspace context is eligible; sensitive files and secrets are blocked.',
    'Prompts may be kept in memory only for the explicit Show Last Prompt command; logs contain metadata only.',
    'Global git-excludes are not read; TLS proxy/MITM is outside the threat model.',
  ].join('\n');
}

export function testConnectionModeLabel(mode?: TestConnectionMode): string {
  return mode === 'post-chat' ? 'POST chat' : 'GET models';
}
