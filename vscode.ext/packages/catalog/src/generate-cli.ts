import * as fs from 'fs';
import * as path from 'path';
import { generateBuiltinMeta, generateBuiltinSource } from './generate';

const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const srcDir = path.join(__dirname, '..', 'src');
// При запуске из src через ts-node/tsx путь отличался бы; мы запускаемся из dist.
fs.mkdirSync(srcDir, { recursive: true });
fs.writeFileSync(path.join(srcDir, 'builtin.json'), generateBuiltinSource(repoRoot), 'utf8');
fs.writeFileSync(path.join(srcDir, 'builtin-meta.json'), generateBuiltinMeta(repoRoot), 'utf8');
console.log('generated vscode.ext/packages/catalog/src/builtin.json');
