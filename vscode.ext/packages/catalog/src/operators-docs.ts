import * as fs from 'fs';
import * as path from 'path';

export const OPERATORS_ADDITIONS_HEADER = 'apus_operators_additions';

interface OperatorsDocsTarget {
  relativePath: string;
  upstreamPath: string;
  additionsPath: string;
}

const OPERATORS_DOCS_TARGETS: readonly OperatorsDocsTarget[] = [
  {
    relativePath: 'docs/operators.txt',
    upstreamPath: 'parser3/operators.txt',
    additionsPath: 'docs/operators_additions.txt',
  },
  {
    relativePath: 'docs/operators.ru.txt',
    upstreamPath: 'parser3/operators.ru.txt',
    additionsPath: 'docs/operators_additions.ru.txt',
  },
];

export interface OperatorsDocsFile {
  relativePath: string;
  content: string;
}

export interface OperatorsDocsDrift {
  relativePath: string;
  expected: string;
  actual: string;
}

function ensureTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

export function combineOperatorsDocs(upstream: string, additions: string): string {
  const body = additions.replace(/^\n+/, '');
  return `${ensureTrailingNewline(upstream)}\n${ensureTrailingNewline(body)}`;
}

export function splitCombinedOperatorsDocs(text: string): string[] {
  const marker = `\n${OPERATORS_ADDITIONS_HEADER}\n`;
  const index = text.indexOf(marker);
  if (index < 0) return [text];
  return [text.slice(0, index), text.slice(index + 1)];
}

export function generateOperatorsDocs(root: string): OperatorsDocsFile[] {
  return OPERATORS_DOCS_TARGETS.map(({ relativePath, upstreamPath, additionsPath }) => {
    const upstream = fs.readFileSync(path.join(root, upstreamPath), 'utf8');
    const additions = fs.readFileSync(path.join(root, additionsPath), 'utf8');
    if (!additions.startsWith(`${OPERATORS_ADDITIONS_HEADER}\n`)) {
      throw new Error(`${additionsPath} must start with "${OPERATORS_ADDITIONS_HEADER}"`);
    }
    return { relativePath, content: combineOperatorsDocs(upstream, additions) };
  });
}

export function checkOperatorsDocsDrift(root: string): OperatorsDocsDrift[] {
  const drift: OperatorsDocsDrift[] = [];
  for (const file of generateOperatorsDocs(root)) {
    const target = path.join(root, file.relativePath);
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    if (actual !== file.content) {
      drift.push({ relativePath: file.relativePath, expected: file.content, actual });
    }
  }
  return drift;
}
