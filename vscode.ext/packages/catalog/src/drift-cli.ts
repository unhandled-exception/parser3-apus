import * as fs from 'fs';
import * as path from 'path';
import { generateBuiltinMeta, generateBuiltinSource } from './generate';
import { checkOperatorsDocsDrift } from './operators-docs';

const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const pkgRoot = path.resolve(__dirname, '..');
const committedPath = path.join(pkgRoot, 'src', 'builtin.json');
const committedMetaPath = path.join(pkgRoot, 'src', 'builtin-meta.json');

const expected = generateBuiltinSource(repoRoot);
const expectedMeta = generateBuiltinMeta(repoRoot);
const actual = fs.existsSync(committedPath) ? fs.readFileSync(committedPath, 'utf8') : '';
const actualMeta = fs.existsSync(committedMetaPath) ? fs.readFileSync(committedMetaPath, 'utf8') : '';
const catalogDrift = actual !== expected || actualMeta !== expectedMeta;
const operatorsDrift = checkOperatorsDocsDrift(repoRoot);
if (catalogDrift || operatorsDrift.length > 0) {
  if (catalogDrift) {
    console.error(
      'builtin catalog drift detected: run `npm run catalog:generate` in vscode.ext/ and commit vscode.ext/packages/catalog/src/builtin.json',
    );
  }
  if (operatorsDrift.length > 0) {
    console.error(
      `operators docs drift detected (${operatorsDrift
        .map((item) => item.relativePath)
        .join(', ')}): run \`npm run catalog:generate\` in vscode.ext/ and commit docs/operators.txt and docs/operators.ru.txt`,
    );
  }
  process.exit(1);
}
console.log('builtin catalog is up to date');
