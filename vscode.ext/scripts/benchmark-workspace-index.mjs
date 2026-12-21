#!/usr/bin/env node
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(scriptDir, '..');

const catalogPath = path.join(extRoot, 'packages', 'catalog', 'dist', 'index.js');
const serverPath = path.join(extRoot, 'packages', 'server', 'dist', 'index.js');
const parserPath = path.join(extRoot, 'packages', 'parser', 'dist', 'index.js');
if (!fs.existsSync(catalogPath) || !fs.existsSync(serverPath) || !fs.existsSync(parserPath)) {
  console.error('dist is missing; run `npm run build` first');
  process.exit(1);
}

const { validateCatalog } = require(catalogPath);
const { parse } = require(parserPath);
const {
  WorkspaceManager,
  computeLocalSemanticTokens,
  getDocumentLinks,
  getLocalDocumentLinks,
} = require(serverPath);

const fileCount = Number(process.env.BENCH_FILES || 400);
const ignoredCount = Number(process.env.BENCH_IGNORED || 200);
const suffixQueries = Number(process.env.BENCH_SUFFIX_QUERIES || 200);

const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-bench-'));
const dir = path.join(parent, 'project');
const cfg = path.join(parent, 'cfg');
fs.mkdirSync(cfg, { recursive: true });
fs.mkdirSync(path.join(dir, 'ignored'), { recursive: true });
fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored/\n');

const dirs = Math.max(1, Math.round(Math.sqrt(fileCount)));
for (let i = 0; i < fileCount; i++) {
  const folder = path.join(dir, 'app', `mod${i % dirs}`);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    path.join(folder, `file${i}.p`),
    `@CLASS\nCase${i}\n@run[]\n  $result[ok]\n`,
  );
}
for (let i = 0; i < ignoredCount; i++) {
  fs.writeFileSync(
    path.join(dir, 'ignored', `hidden${i}.p`),
    `@CLASS\nHidden${i}\n@run[]\n  $result[ok]\n`,
  );
}
const mainPath = path.join(dir, 'main.p');
fs.writeFileSync(
  mainPath,
  ['@USE', 'hidden0.p', '@CLASS', 'Main', '@run[]', '  $result[ok]', ''].join('\n'),
);

async function measure(label, fn) {
  const started = performance.now();
  const result = await fn();
  const elapsed = performance.now() - started;
  console.log(`${label}: ${elapsed.toFixed(1)} ms`);
  return result;
}

try {
  const loaded = await measure('validateCatalog', () =>
    validateCatalog({ projectRoots: [dir], configDir: cfg }),
  );
  if (loaded.errors.length > 0) throw new Error(JSON.stringify(loaded.errors));
  const workspace = await measure('WorkspaceManager.create', () =>
    WorkspaceManager.create([dir], loaded.snapshot),
  );
  const project = workspace.getProjects()[0];
  await measure(`suffix lookups x${suffixQueries}`, () => {
    for (let i = 0; i < suffixQueries; i++) {
      project.resolvePathCandidates(mainPath, `hidden${i % ignoredCount}.p`);
      project.resolvePathCandidates(mainPath, `missing${i}.p`);
    }
    return Promise.resolve();
  });
  await measure('getDocumentLinks', () => {
    const mainFile = project.getFile(mainPath);
    if (!mainFile) throw new Error('main.p is not indexed');
    return Promise.resolve(getDocumentLinks(mainFile, project));
  });
  const mainText = fs.readFileSync(mainPath, 'utf8');
  const mainParsed = parse(mainText, { file: mainPath });
  const localMain = {
    path: mainPath,
    uri: pathToFileURL(mainPath).href,
    text: mainText,
    parse: mainParsed,
    external: false,
  };
  await measure('local semanticTokens', () =>
    Promise.resolve(computeLocalSemanticTokens(localMain)),
  );
  await measure('local documentLinks', () =>
    Promise.resolve(getLocalDocumentLinks(localMain)),
  );
  const openText = mainText.replace('$result[ok]', '$result[open]');
  const openParsed = parse(openText, { file: mainPath });
  await measure('updateOpenDocumentAsync (deferred metadata)', () =>
    workspace.updateOpenDocumentAsync(
      pathToFileURL(mainPath).href,
      openText,
      openParsed,
      undefined,
      false,
    ),
  );
  await measure('local semanticTokens after edit', () =>
    Promise.resolve(
      computeLocalSemanticTokens({ ...localMain, text: openText, parse: openParsed }),
    ),
  );
  await measure('refreshMetadataAsync after edit', () => workspace.refreshMetadataAsync());
  await measure('closeDocumentAsync', () =>
    workspace.closeDocumentAsync(pathToFileURL(mainPath).href),
  );
  const firstFile = path.join(dir, 'app', 'mod0', 'file0.p');
  fs.writeFileSync(firstFile, '@CLASS\nCase0\n@run[]\n  $result[changed]\n');
  await measure('syncPathsFromDiskAsync (1 file)', () =>
    workspace.syncPathsFromDiskAsync([firstFile]),
  );
  await measure('refreshMetadataAsync after watcher sync', () =>
    workspace.refreshMetadataAsync(),
  );
  await measure('reloadAsync', () => workspace.reloadAsync());
} finally {
  fs.rmSync(parent, { recursive: true, force: true });
}
