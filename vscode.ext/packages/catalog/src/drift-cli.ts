import * as fs from 'fs';
import * as path from 'path';
import { generateBuiltinMeta, generateBuiltinSource } from './generate';

const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const pkgRoot = path.resolve(__dirname, '..');
const committedPath = path.join(pkgRoot, 'src', 'builtin.json');
const committedMetaPath = path.join(pkgRoot, 'src', 'builtin-meta.json');

const expected = generateBuiltinSource(repoRoot);
const expectedMeta = generateBuiltinMeta(repoRoot);
const actual = fs.existsSync(committedPath) ? fs.readFileSync(committedPath, 'utf8') : '';
const actualMeta = fs.existsSync(committedMetaPath) ? fs.readFileSync(committedMetaPath, 'utf8') : '';
if (actual !== expected || actualMeta !== expectedMeta) {
  console.error(
    'builtin catalog drift detected: run `npm run catalog:generate` in vscode.ext/ and commit vscode.ext/packages/catalog/src/builtin.json',
  );
  process.exit(1);
}
console.log('builtin catalog is up to date');
