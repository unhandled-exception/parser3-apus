#!/usr/bin/env node
import cp from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import { BENCHMARK_RULE_SETS, benchmarkRuleSettings } from './benchmark-lsp-rules.mjs';

const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(scriptDir, '..');
const distRoot = process.env.BENCH_DIST_ROOT
  ? path.resolve(process.env.BENCH_DIST_ROOT)
  : extRoot;

const catalogPath = path.join(distRoot, 'packages', 'catalog', 'dist', 'index.js');
const serverIndexPath = path.join(distRoot, 'packages', 'server', 'dist', 'index.js');
const diagnosticsPath = path.join(distRoot, 'packages', 'server', 'dist', 'diagnostics.js');
const variablesPath = path.join(distRoot, 'packages', 'server', 'dist', 'variables.js');
const parserPath = path.join(distRoot, 'packages', 'parser', 'dist', 'index.js');
const serverBundle = path.join(distRoot, 'packages', 'server', 'dist', 'parser3-apus-lsp.js');
const clientUrisPath = path.join(distRoot, 'packages', 'server', 'dist', 'client-uris.js');
for (const file of [catalogPath, serverIndexPath, variablesPath, parserPath, serverBundle]) {
  if (!fs.existsSync(file)) {
    console.error(`dist is missing (${file}); run \`npm run build\` first`);
    process.exit(1);
  }
}

const { validateCatalog } = require(catalogPath);
const { parse, offsetToPosition } = require(parserPath);
const diagnosticsModule = require(diagnosticsPath);
const variablesModule = require(variablesPath);
const counters = { collectDiagnostics: 0, buildVariableIndex: 0 };
const originalCollectDiagnostics = diagnosticsModule.collectDiagnostics;
const originalBuildVariableIndex = variablesModule.buildVariableIndex;
diagnosticsModule.collectDiagnostics = (...args) => {
  counters.collectDiagnostics++;
  return originalCollectDiagnostics(...args);
};
variablesModule.buildVariableIndex = (...args) => {
  counters.buildVariableIndex++;
  return originalBuildVariableIndex(...args);
};
const {
  WorkspaceManager,
  collectDiagnostics,
  getCodeActionsForFile,
  getRefactorCodeActionsForFile,
  getCompletions,
  getDefinition,
  getDocumentLinks,
  getDocumentHighlights,
  getHover,
  getReferences,
  getRenameEdits,
  getSignatureHelp,
  getWorkspaceSymbols,
  computeSemanticTokens,
  lintWorkspace,
  DEFAULT_DIAGNOSTIC_RULES,
} = require(serverIndexPath);
const buildVariableIndex = variablesModule.buildVariableIndex;
let ClientUriMapper;
let benchmarkPathCodec;
let benchmarkFileUrlCodec;
try {
  const clientUris = require(clientUrisPath);
  ClientUriMapper = clientUris.ClientUriMapper;
  benchmarkPathCodec = clientUris.pathCodec;
  benchmarkFileUrlCodec = clientUris.fileUrlCodec;
} catch {
  // Старый dist без client-uris.js: используем identity-адаптер.
}
const benchmarkMapper = ClientUriMapper
  ? new ClientUriMapper({
      platform: process.platform,
      path: benchmarkPathCodec(process.platform),
      url: benchmarkFileUrlCodec(process.platform),
    })
  : {
      toClientUri: (target) => ('uri' in target ? target.uri : target.canonicalPath),
    };

const repeats = Math.max(1, Number(process.env.BENCH_REPEATS || 3));
const externalRoots = (process.env.BENCH_ROOTS || '')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean);

function writeFile(root, relative, content) {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function createSyntheticWorkspace() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-bench-lsp-'));
  const root = path.join(parent, 'project');
  const cfg = path.join(parent, 'cfg');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(cfg, { recursive: true });
  writeFile(root, '.gitignore', 'ignored/\n*.generated.p\n');

  for (let i = 0; i < 120; i++) {
    writeFile(
      root,
      `src/mod${i % 10}/file${i}.p`,
      `@CLASS\nCase${i}\n@run[]\n  $result[ok]\n`,
    );
  }
  for (let i = 0; i < 20; i++) {
    writeFile(root, `ignored/hidden${i}.p`, `@CLASS\nHidden${i}\n`);
  }
  writeFile(root, 'src/generated.generated.p', '@CLASS\nGenerated\n');

  const fieldCount = 2100;
  const fieldLines = [];
  for (let i = 0; i < fieldCount; i++) {
    fieldLines.push(`    $.field${i}[$.label[Field ${i}]]`);
  }
  writeFile(
    root,
    'src/models/orm.p',
    ['@CLASS', 'BaseModel', '@OPTIONS', 'locals', '@create[]', '  ^self.addFields[', ...fieldLines, '  ]', ''].join('\n'),
  );

  const optionCalls = [];
  for (let i = 0; i < 30; i++) {
    optionCalls.push(
      `  ^self.sut.new[$.field${i % fieldCount}[1] $.field${(i + 1) % fieldCount}[2] $.field${(i + 2) % fieldCount}[3] $.field${(i + 3) % fieldCount}[4] $.field${(i + 4) % fieldCount}[5]]`,
    );
  }
  const callOptionChecks = [];
  for (let i = 0; i < 30; i++) {
    callOptionChecks.push(
      i % 2 === 0
        ? '  ^self.consume[$lCallOpts]'
        : '  ^self.consume[$.opt0(1) $.opt1(2) $.opt2(3)]',
    );
  }
  callOptionChecks.unshift('  $lCallOpts[$.opt0(1) $.opt1(2) $.opt2(3)]');
  callOptionChecks.push(
    '  ^self.consume[$.unknownBench(1)]',
    '  ^self.consume[$.otp0(1)]',
    '  ^self.consume[$.timeout(1)]',
    '  ^self.commented[$.skipHeader(1)]',
    '  ^curl:options[$.http_versoin(1)]',
    '  ^self.sut.new[$.fiel0(1)]',
    '  $aOptions.benchOptio',
    '  ^self.consume[',
    '# $.commentBogus(1)',
    '    $.opt0(1)',
    '  ]',
    '  $lComment[$.opt0(1)',
    '# $.commentBogus(2)',
    '  ]',
    '  ^self.consume[$lComment]',
    '  $lOrder[$.opt0(1)]',
    '  ^self.consume[$lOrder]',
    '  $lOrder.opt2[2]',
    '  ^self.consume[$lOrder]',
    '  $lOrder.badOrder[3]',
    '  ^self.consume[$lOrder]',
  );
  const extraDocs = [];
  for (let i = 0; i < 20; i++) {
    extraDocs.push(`@doc${i}[]`, `# old marker ${i}`, '  $result[ok]');
  }
  const bulkReads = Array.from({ length: 40 }, (_, i) =>
    i % 2 === 0 ? '  $sut' : '  ${sut}',
  );
  writeFile(
    root,
    'manage.p',
    [
      '@main[]',
      '  ^CLASS_PATH.append{./src}',
      '  ^CLASS_PATH.append[/lib]',
      '  ^if(true){',
      '    ^CLASS_PATH.append{./src/models}',
      '  }',
      '',
    ].join('\n'),
  );

  writeFile(
    root,
    'src/models/auth.p',
    [
      '@USE',
      'models/orm.p',
      '@CLASS',
      'AuthModel',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  $self.sut[^BaseModel::create[]]',
      '  $AuthModel:staticBench[1]',
      '@consume[aOptions]',
      '## aOptions.opt0 — benchmark option.',
      '## aOptions.opt1 — benchmark option.',
      '## aOptions.opt2 — benchmark option.',
      '## aOptions.timeout_ms — benchmark option.',
      '  $aOptions.opt0',
      '  $aOptions.timeout_ms',
      '  $aOptions.opt1',
      '  $aOptions.opt2',
      '  $result[ok]',
      '@commented[aOptions]',
      '## aOptions.skipHeader — benchmark option.',
      '# $aOptions.skipHeader',
      '  $result[ok]',
      '@run[aOptions]',
      '## aOptions.benchOption — benchmark option.',
      ...optionCalls,
      ...callOptionChecks,
      '  $aOptions.',
      '# $lBenchCommented[1]',
      '  $lMissing[1]',
      '  $result[$lMissin $lBenchCommented]',
      '@bulk[]',
      ...bulkReads,
      '@doc[]',
      '# single marker',
      '  $result[ok]',
      ...extraDocs,
      '@links[]',
      '  ^use[models/bench_core.p]',
      '  ^use("models/bench_core.p")',
      '  $result[ok]',
      '@staticBench[]',
      '  $result[$AuthModel:staticBench]',
      '  $gost[${apus/crypto:versions.gostAvailable}]',
      '  ^AuthModel:staticBench.inc[]',
      '',
    ].join('\n'),
  );

  writeFile(
    root,
    'src/models/bench_core.p',
    ['@CLASS', 'BenchCore', '@ping[]', '  $result[ok]', ''].join('\n'),
  );

  const moduleHostPath = path.join(root, 'src/module_host.p');
  writeFile(
    root,
    'src/module_host.p',
    [
      '@CLASS',
      'ModuleHost',
      '',
      '@OPTIONS',
      'locals',
      '',
      '@create[]',
      '  ^pfChainMixin:mixin[$self;$.exportFields[$.exported[secret]]]',
      '  ^self.assignModule[coreMod;models/bench_core.p@BenchCore]',
      '',
      '@run[]',
      '  $result[^self.coreMod.ping[]]',
      '  $result2[$self.exported]',
      '',
    ].join('\n'),
  );
  const shortCompletionPath = path.join(root, 'src/models/short_completion.p');
  writeFile(
    root,
    'src/models/short_completion.p',
    [
      '@USE',
      'models/orm.p',
      '@CLASS',
      'ShortCompletion',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  $self.child[^ShortCompletion::create[]]',
      '  $self.a[^BaseModel::create[]]',
      '@run[]',
      '  $.child.',
      '  $.child.a.',
      '',
    ].join('\n'),
  );
  const passThroughCalls = [];
  for (let i = 0; i < 20; i++) {
    passThroughCalls.push('  ^self.consume[$lForward]', '  ^self.acceptExtra[$lForward]');
  }
  const passThroughPath = path.join(root, 'src/models/pass_through.p');
  writeFile(
    root,
    'src/models/pass_through.p',
    [
      '@CLASS',
      'PassThrough',
      '@OPTIONS',
      'locals',
      '@consume[aOptions]',
      '## aOptions.opt0 — benchmark option.',
      '## aOptions.opt1 — benchmark option.',
      '  $aOptions.opt0',
      '  $aOptions.opt1',
      '  $result[ok]',
      '@acceptExtra[aOptions]',
      '## aOptions.opt0 — benchmark option.',
      '## aOptions.localExtra — benchmark option.',
      '  $aOptions.opt0',
      '  $aOptions.localExtra',
      '  $result[ok]',
      '@run[]',
      '  $lForward[$.opt0(1) $.localExtra(2)]',
      ...passThroughCalls,
      '  $result[ok]',
      '',
    ].join('\n'),
  );

  const linkFieldsPath = path.join(root, 'src/models/link_fields.p');
  writeFile(
    root,
    'src/models/link_fields.p',
    [
      '@CLASS',
      'LinkFields',
      '@OPTIONS',
      'locals',
      '@linkTo[aAction;aOptions]',
      '## aOptions — query fields.',
      '  $lArgs[^hash::create[$aOptions.fields]]',
      '  $result[ok]',
      '@run[]',
      '  ^self.linkTo[page;$.page[1] $.query[test]]',
      '  $result[ok]',
      '',
    ].join('\n'),
  );

  const edgeLines = Array.from({ length: 200 }, (_, i) => `  ^self.collect[value}${i}]`);
  writeFile(
    root,
    'src/parser_edges.p',
    [
      '@CLASS',
      'ParserEdges',
      '@OPTIONS',
      'locals',
      '@collect[aValue]',
      '  $result[$aValue]',
      '@run[]',
      ...edgeLines,
      '  <script>var s = "</scripture>";</script >',
      '  <style>.a { content: "</styles>"; }</style/>',
      '  $result[ok]',
      '',
    ].join('\n'),
  );

  const dynamicPathLines = Array.from(
    { length: 100 },
    (_, i) => `  $hash.$key${i}[value${i}]`,
  );
  const dynamicStaticLines = Array.from(
    { length: 100 },
    (_, i) => `  $DynamicPaths:$field${i}[value${i}]`,
  );
  writeFile(
    root,
    'src/dynamic_paths.p',
    [
      '@CLASS',
      'DynamicPaths',
      '@OPTIONS',
      'locals',
      '@run[]',
      ...dynamicPathLines,
      ...dynamicStaticLines,
      '  $result[ok]',
      '',
    ].join('\n'),
  );

  writeFile(
    root,
    'src/commands/bench_command.p',
    [
      '@CLASS',
      'BenchCommand',
      '@OPTIONS',
      'locals',
      '@create[aOptions]',
      '  ^pfModelChainMixin:mixin[$self;$aOptions]',
      '@run[]',
      '  $result[^self.core.ping[]]',
      '',
    ].join('\n'),
  );
  writeFile(
    root,
    'src/commands/bench_app.p',
    [
      '@CLASS',
      'BenchConsoleApp',
      '@OPTIONS',
      'locals',
      '@init[]',
      '  $self.core[^BenchCore::create[]]',
      '  ^self.assignCommand[bench;src/commands/bench_command.p@BenchCommand][',
      '    $.core[$self.core]',
      '  ]',
      '',
    ].join('\n'),
  );

  const implicitSelfMethods = [];
  for (let i = 0; i < 80; i++) {
    implicitSelfMethods.push(`@m${i}[]`);
    for (let f = 0; f < 8; f++) {
      implicitSelfMethods.push(`  $field${f}`);
    }
  }
  writeFile(
    root,
    'src/models/implicit_self_bench.p',
    [
      '@CLASS',
      'ImplicitSelfBench',
      '@OPTIONS',
      'locals',
      '@init[]',
      ...Array.from({ length: 8 }, (_, i) => `  $self.field${i}[${i + 1}]`),
      ...implicitSelfMethods,
      '',
    ].join('\n'),
  );
  const implicitSelfPath = path.join(root, 'src/models/implicit_self_bench.p');
  const files = listParserFiles(root);
  const loaded = validateCatalog({ projectRoots: [root], configDir: cfg });
  if (loaded.errors.length > 0) {
    throw new Error(`synthetic catalog errors: ${JSON.stringify(loaded.errors)}`);
  }
  const canonicalRoot = fs.realpathSync(root);
  const linkRoot = path.join(parent, 'project-link');
  let clientRoot = root;
  try {
    fs.symlinkSync(
      canonicalRoot,
      linkRoot,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    clientRoot = linkRoot;
  } catch {
    // На Windows без прав на symlink/junction оставляем обычный корень.
  }
  const targetPath = path.join(root, 'src/models/auth.p');
  return {
    roots: [root],
    snapshot: loaded.snapshot,
    clientRoot,
    clientRoots: [clientRoot],
    clientRootEntries: [
      {
        uri: pathToFileURL(clientRoot).href,
        canonicalPath: canonicalRoot,
      },
    ],
    clientTargetPath: path.join(clientRoot, path.relative(root, targetPath)),
    targetPath,
    passThroughPath,
    linkFieldsPath,
    parserEdgePath: path.join(root, 'src/parser_edges.p'),
    dynamicPath: path.join(root, 'src/dynamic_paths.p'),
    commandTargetPath: path.join(root, 'src/commands/bench_command.p'),
    implicitSelfPath,
    moduleHostPath,
    shortCompletionPath,
    cleanup: () => fs.rmSync(parent, { recursive: true, force: true }),
    files,
  };
}

function listParserFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.parser3-apus') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listParserFiles(full, out);
    else if (/\.(p|pt)$/i.test(entry.name)) out.push(full);
  }
  return out;
}

function canonicalPathOr(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return filePath;
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function measure(label, fn, count = repeats) {
  const times = [];
  let result;
  for (let i = 0; i < count; i++) {
    const started = performance.now();
    result = await fn();
    times.push(performance.now() - started);
  }
  const summary = count > 1
    ? `${median(times).toFixed(1)} ms median (${times.map((v) => v.toFixed(1)).join(', ')} ms)`
    : `${times[0].toFixed(1)} ms`;
  console.log(`${label}: ${summary}`);
  return result;
}

function editedTargetText(original) {
  return original.includes('# single marker')
    ? original
        .replace('# single marker', '## single marker')
        .replace('  $lMissing[1]', '  $lMissing[2]')
    : `${original}\n# benchmark edit\n`;
}

async function runLspEditFlow(roots, targetPath, clientTargetPath = targetPath) {
  const uri = pathToFileURL(clientTargetPath).href;
  const original = fs.readFileSync(targetPath, 'utf8');
  const updated = editedTargetText(original);
  const child = cp.spawn(process.execPath, [serverBundle, '--stdio'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PARSER3_APUS_CONFIG_DIR: path.join(os.tmpdir(), 'p3-bench-lsp-empty-config'),
    },
  });
  let buffer = Buffer.alloc(0);
  let nextId = 1;
  const pending = new Map();
  const diagnosticsByUri = new Map();
  const publicationCounts = new Map();
  const waiters = new Set();

  const onMessage = (message) => {
    if (typeof message.id === 'number' && pending.has(message.id)) {
      const resolve = pending.get(message.id);
      pending.delete(message.id);
      resolve(message);
      return;
    }
    if (message.method === 'textDocument/publishDiagnostics') {
      const { uri: diagUri, diagnostics } = message.params;
      diagnosticsByUri.set(diagUri, diagnostics);
      publicationCounts.set(diagUri, (publicationCounts.get(diagUri) ?? 0) + 1);
    }
    for (const waiter of [...waiters]) waiter();
  };
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = buffer.slice(0, headerEnd).toString('utf8');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) return;
      const length = Number(match[1]);
      const start = headerEnd + 4;
      if (buffer.length < start + length) return;
      const body = buffer.slice(start, start + length).toString('utf8');
      buffer = buffer.slice(start + length);
      onMessage(JSON.parse(body));
    }
  });
  child.stderr.on('data', () => {});

  const writeMessage = (message) => {
    const payload = JSON.stringify({ jsonrpc: '2.0', ...message });
    child.stdin.write(
      `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`,
    );
  };
  const notify = (method, params) => writeMessage({ method, params });
  const request = (method, params) => {
    const id = nextId++;
    const promise = new Promise((resolve) => pending.set(id, resolve));
    writeMessage({ id, method, params });
    return promise;
  };
  const requestDocumentLinks = async (uri) => {
    const started = performance.now();
    const response = await request('textDocument/documentLink', {
      textDocument: { uri },
    });
    return {
      elapsedMs: performance.now() - started,
      links: Array.isArray(response.result) ? response.result : [],
    };
  };

  const waitFor = async (predicate, timeout = 30000) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (predicate()) return;
      if (Date.now() > deadline) throw new Error('timeout waiting for LSP condition');
      await new Promise((resolve, reject) => {
        let timer;
        const waiter = () => {
          clearTimeout(timer);
          waiters.delete(waiter);
          resolve();
        };
        timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error('timeout waiting for LSP notification'));
        }, Math.max(1, deadline - Date.now()));
        waiters.add(waiter);
      });
    }
  };

  try {
    await request('initialize', {
      processId: null,
      rootUri: null,
      capabilities: { workspace: { workspaceFolders: true } },
      initializationOptions: { diagnostics: { rules: DEFAULT_DIAGNOSTIC_RULES } },
      workspaceFolders: roots.map((root) => ({ uri: pathToFileURL(root).href, name: 'root' })),
    });
    notify('initialized', {});
    notify('textDocument/didOpen', {
      textDocument: { uri, languageId: 'parser3', version: 1, text: original },
    });
    await waitFor(() => diagnosticsByUri.has(uri));
    await request('workspace/symbol', { query: '' });
    const settledLinks = await requestDocumentLinks(uri);
    console.log(
      `LSP documentLink settled: ${settledLinks.elapsedMs.toFixed(1)} ms; links=${settledLinks.links.length}`,
    );

    const beforeEdit = publicationCounts.get(uri) ?? 0;
    const started = performance.now();
    notify('textDocument/didChange', {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: updated }],
    });
    await waitFor(() => (publicationCounts.get(uri) ?? 0) > beforeEdit);
    const firstPublishMs = performance.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 900));
    const editPublishCount = (publicationCounts.get(uri) ?? 0) - beforeEdit;
    console.log(
      `LSP didChange → first publish: ${firstPublishMs.toFixed(1)} ms; publications for edit: ${editPublishCount}`,
    );

    const withoutLocals = updated.replace('@OPTIONS\nlocals\n', '');
    const structuralStarted = performance.now();
    notify('textDocument/didChange', {
      textDocument: { uri, version: 3 },
      contentChanges: [{ text: withoutLocals }],
    });
    const structuralLinks = await requestDocumentLinks(uri);
    const structuralMs = performance.now() - structuralStarted;
    console.log(
      `LSP documentLink after @OPTIONS locals removal: ${structuralMs.toFixed(1)} ms; links=${structuralLinks.links.length}`,
    );

    const lintTargetText = `${withoutLocals}\n@lintTarget[]\n  ^unclosedLint\n`;
    const lintFileStarted = performance.now();
    notify('textDocument/didChange', {
      textDocument: { uri, version: 4 },
      contentChanges: [{ text: lintTargetText }],
    });
    const lintFileResponse = await request('parser3-apus/lintFile', { uri });
    const lintFileMs = performance.now() - lintFileStarted;
    const lintFileDiagnostics = Array.isArray(lintFileResponse.result?.diagnostics)
      ? lintFileResponse.result.diagnostics
      : [];
    const lintFileCodes = lintFileDiagnostics.map((item) => item.code).filter(Boolean);
    console.log(
      `LSP didChange → lintFile: ${lintFileMs.toFixed(1)} ms; diagnostics=${lintFileDiagnostics.length}; codes=${lintFileCodes.join(',') || 'none'}`,
    );

    const extraRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-bench-lsp-extra-'));
    try {
      fs.writeFileSync(
        path.join(extraRoot, 'extra.p'),
        '@CLASS\nWorkspaceRootExtra\n@run[]\n  $result[ok]\n',
      );
      const extraUri = pathToFileURL(extraRoot).href;
      const pollSymbols = async (wantPresent, timeout = 1200) => {
        const deadline = Date.now() + timeout;
        let count = 0;
        for (;;) {
          const response = await request('workspace/symbol', { query: 'WorkspaceRootExtra' });
          count = Array.isArray(response.result) ? response.result.length : 0;
          if (wantPresent ? count > 0 : count === 0) return { ok: true, count };
          if (Date.now() > deadline) return { ok: false, count };
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
      };
      const addStartedAt = performance.now();
      notify('workspace/didChangeWorkspaceFolders', {
        event: { added: [{ uri: extraUri, name: 'extra' }], removed: [] },
      });
      const added = await pollSymbols(true);
      const addMs = performance.now() - addStartedAt;
      console.log(
        `LSP didChangeWorkspaceFolders add root: ${addMs.toFixed(1)} ms; applied=${added.ok}; symbols=${added.count}`,
      );
      const removeStartedAt = performance.now();
      notify('workspace/didChangeWorkspaceFolders', {
        event: { added: [], removed: [{ uri: extraUri, name: 'extra' }] },
      });
      const removed = await pollSymbols(false);
      const removeMs = performance.now() - removeStartedAt;
      console.log(
        `LSP didChangeWorkspaceFolders remove root: ${removeMs.toFixed(1)} ms; removed=${removed.ok}; symbols=${removed.count}`,
      );
    } finally {
      fs.rmSync(extraRoot, { recursive: true, force: true });
    }
  } finally {
    try {
      await Promise.race([
        request('shutdown', null),
        new Promise((resolve) => setTimeout(resolve, 500)),
      ]);
      notify('exit', null);
    } catch {
      // игнорируем ошибки остановки
    }
    child.kill();
  }
}

async function main() {
  const fixture = externalRoots.length > 0
    ? (() => {
        const loaded = validateCatalog({ projectRoots: externalRoots });
        if (loaded.errors.length > 0) {
          throw new Error(`catalog errors: ${JSON.stringify(loaded.errors)}`);
        }
        const targetPath =
          process.env.BENCH_TARGET ||
          externalRoots
            .flatMap((root) => listParserFiles(root))
            .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
        return {
          roots: externalRoots,
          snapshot: loaded.snapshot,
          targetPath,
          clientRoot: externalRoots[0],
          clientRoots: externalRoots,
          clientRootEntries: externalRoots.map((root) => ({
            uri: pathToFileURL(root).href,
            canonicalPath: canonicalPathOr(root),
          })),
          clientTargetPath: targetPath,
          cleanup: () => {},
          files: externalRoots.flatMap((root) => listParserFiles(root)),
        };
      })()
    : createSyntheticWorkspace();

  console.log(`workspace roots: ${fixture.roots.join(', ')}`);
  console.log(`target: ${fixture.targetPath}`);
  console.log(`parser files: ${fixture.files.length}`);

  try {
    const workspace = await measure(
      'WorkspaceManager.create',
      () => WorkspaceManager.create(fixture.roots, fixture.snapshot),
      1,
    );
    const project = workspace.findProjectForPath(fixture.targetPath);
    const file = project?.getFile(fixture.targetPath);
    if (!project || !file) throw new Error('target file is not indexed');

    await measure(
      'parse all parser files',
      () => {
        for (const filePath of fixture.files) {
          const text = fs.readFileSync(filePath, 'utf8');
          parse(text, { file: filePath });
        }
      },
      1,
    );
    if (fixture.parserEdgePath) {
      const parserEdgeText = fs.readFileSync(fixture.parserEdgePath, 'utf8');
      const parserEdgeResult = await measure(
        'parse parser edge fixture',
        () => parse(parserEdgeText, { file: fixture.parserEdgePath }),
        repeats,
      );
      console.log(
        `parser edge counters: tokens=${parserEdgeResult.tokens.length}, calls=${parserEdgeResult.symbols.calls.length}, errors=${parserEdgeResult.errors.length}`,
      );
    }
    if (fixture.dynamicPath) {
      const dynamicText = fs.readFileSync(fixture.dynamicPath, 'utf8');
      const dynamicResult = await measure(
        'parse dynamic path fixture',
        () => parse(dynamicText, { file: fixture.dynamicPath }),
        repeats,
      );
      console.log(
        `dynamic path counters: tokens=${dynamicResult.tokens.length}, variables=${dynamicResult.symbols.variables.length}, staticFields=${dynamicResult.symbols.staticFields.length}, errors=${dynamicResult.errors.length}`,
      );
    }

    const diagnostics = await measure(
      'collectDiagnostics(target)',
      () => collectDiagnostics({ file, project, rules: DEFAULT_DIAGNOSTIC_RULES }),
    );
    console.log(`target diagnostics: ${diagnostics.length}`);
    const untaintedPath = path.join(fixture.roots[0], 'src/untainted.pt');
    const untaintedText = [
      '@main[aData]',
      '  $lStrPeriod[^lPeriod.sql-string[^date.sql-string[date]]]',
      '  $lTotalStat.[${lStrPeriod}_2]',
      '  $lRaw[^json:string[$aData]]',
      '  $lHash[^hash::create[]]',
      '  $lHash.[$lRaw]',
      '  <pre>^json:string[$aData]</pre>',
      '  <script>^json:string[$aData]</script>',
      '  <style>^json:string[$aData]</style>',
      '  ^include[part.p;$lRaw]',
      '  $lSwitch[^json:string[$aData]]',
      '  ^switch[$lSwitch]{^case[1]{one}}',
      '  ^switch[^json:string[$aData]]{^case[1]{one}}',
      '  ^case[^json:string[$aData]]{one}',
      '  ^case[1]{^json:string[$aData]}',
      '  ^hash.foreach[$k;$lRaw]{ok}',
      '',
    ].join('\n');
    const untaintedFile = {
      path: untaintedPath,
      uri: pathToFileURL(untaintedPath).href,
      text: untaintedText,
      parse: parse(untaintedText, { file: untaintedPath }),
      external: false,
    };
    const untaintedRules = benchmarkRuleSettings(
      DEFAULT_DIAGNOSTIC_RULES,
      BENCHMARK_RULE_SETS.untainted,
    );
    const untaintedDiagnostics = await measure(
      'collectDiagnostics(untainted-html fixture)',
      () => collectDiagnostics({ file: untaintedFile, rules: untaintedRules }),
      repeats,
    );
    console.log(
      `untainted-html fixture diagnostics: ${untaintedDiagnostics.length}`,
    );
    const taintPath = path.join(fixture.roots[0], 'src/untainted_taint.pt');
    const taintText = [
      '@main[aData]',
      '  $lStr[^taint[^json:string[$aData;$.indent(true)]]]',
      '  <div>$lStr</div>',
      '  <div>^taint[html;$lData]</div>',
      '  <div>^taint[html][^json:string[$aData]]</div>',
      '  <div>^taint[$lData]</div>',
      '  <div>^apply-taint[html][^json:string[$aData]]</div>',
      '  <div>^untaint[html]{^json:string[$aData]}</div>',
      '  <div>^taint[html]{^json:string[$aData]}</div>',
      '',
    ].join('\n');
    const taintFile = {
      path: taintPath,
      uri: pathToFileURL(taintPath).href,
      text: taintText,
      parse: parse(taintText, { file: taintPath }),
      external: false,
    };
    const taintDiagnostics = await measure(
      'collectDiagnostics(untainted-html taint fixture)',
      () => collectDiagnostics({ file: taintFile, rules: untaintedRules }),
      repeats,
    );
    console.log(
      `untainted-html taint fixture diagnostics: ${taintDiagnostics.length}`,
    );
    const methodDocPath = path.join(fixture.roots[0], 'src/method_doc_bench.p');
    const methodDocText = [
      '@CLASS',
      'DocArgsBench',
      '@OPTIONS',
      'locals',
      '@run[aConds;aOP;aKnown]',
      '## aOp[AND|OR|NOT]',
      '## AConds — uppercase typo.',
      '## aKnown — known.',
      '## aKno — prefix typo.',
      '## aConds — known.',
      '## Returns — prose.',
      '## storeTrue: флаг.',
      '## store-опция',
      '## dest-правило',
      '## create[] без опций',
      '  $result[ok]',
      '',
    ].join('\n');
    const methodDocFile = {
      path: methodDocPath,
      uri: pathToFileURL(methodDocPath).href,
      text: methodDocText,
      parse: parse(methodDocText, { file: methodDocPath }),
      external: false,
    };
    const methodDocRules = benchmarkRuleSettings(
      DEFAULT_DIAGNOSTIC_RULES,
      BENCHMARK_RULE_SETS.methodDoc,
    );
    const methodDocDiagnostics = await measure(
      'collectDiagnostics(method-doc-args fixture)',
      () => collectDiagnostics({ file: methodDocFile, rules: methodDocRules }),
      repeats,
    );
    const methodDocPrefixSuggestions = methodDocDiagnostics.filter(
      (diagnostic) =>
        diagnostic.data?.suggestion === 'aKnown' &&
        diagnostic.message.includes('«aKno»'),
    ).length;
    console.log(
      `method-doc-args fixture diagnostics: ${methodDocDiagnostics.length}; prefixSuggestions=${methodDocPrefixSuggestions}`,
    );
    const methodDocQuickFixDiagnostic =
      methodDocDiagnostics.find((diagnostic) => diagnostic.data?.suggestion) ??
      methodDocDiagnostics[0];
    if (methodDocQuickFixDiagnostic) {
      counters.collectDiagnostics = 0;
      counters.buildVariableIndex = 0;
      const actions = await measure(
        'getCodeActionsForFile(method-doc-args fixture)',
        () =>
          getCodeActionsForFile(
            undefined,
            methodDocFile,
            methodDocQuickFixDiagnostic.range.start,
            methodDocDiagnostics,
          ),
      );
      console.log(
        `method-doc-args codeAction counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; actions=${actions.length}`,
      );
    }
    if (typeof getDocumentLinks === 'function') {
      const documentLinks = await measure(
        'getDocumentLinks(target)',
        () => getDocumentLinks(file, project),
        repeats,
      );
      console.log(`target document links: ${documentLinks.length}`);
    }
    const commentedCodePath = path.join(fixture.roots[0], 'src/commented_code_bench.p');
    const commentedCodeLines = [];
    for (let i = 0; i < 80; i++) {
      commentedCodeLines.push(
        '# ^self.consume[value]',
        `# $lValue${i}[${i}]`,
        '# Комментарий с прозой.',
        '',
      );
    }
    for (let i = 0; i < 20; i++) {
      commentedCodeLines.push(
        '# Прозаический комментарий.',
        '# Ещё одна строка без кода.',
        '',
      );
    }
    for (let i = 0; i < 10; i++) {
      commentedCodeLines.push(
        '# nolint: commented-code',
        '# ^self.consume[value]',
        `# $lMarker${i}[${i}]`,
        '',
      );
    }
    const commentedCodeText = [
      '@CLASS',
      'CommentedCodeBench',
      '@OPTIONS',
      'locals',
      '@run[]',
      ...commentedCodeLines,
      '  $result[ok]',
      '',
    ].join('\n');
    const commentedCodeFile = {
      path: commentedCodePath,
      uri: pathToFileURL(commentedCodePath).href,
      text: commentedCodeText,
      parse: parse(commentedCodeText, { file: commentedCodePath }),
      external: false,
    };
    const commentedCodeRules = benchmarkRuleSettings(
      DEFAULT_DIAGNOSTIC_RULES,
      BENCHMARK_RULE_SETS.commentedCode,
    );
    const commentedCodeDiagnostics = await measure(
      'collectDiagnostics(commented-code fixture)',
      () => collectDiagnostics({ file: commentedCodeFile, rules: commentedCodeRules }),
      repeats,
    );
    console.log(`commented-code diagnostics: ${commentedCodeDiagnostics.length}`);
    if (commentedCodeDiagnostics[0]) {
      counters.collectDiagnostics = 0;
      counters.buildVariableIndex = 0;
      const actions = await measure(
        'getCodeActionsForFile(commented-code fixture)',
        () =>
          getCodeActionsForFile(
            undefined,
            commentedCodeFile,
            commentedCodeDiagnostics[0].range.start,
            commentedCodeDiagnostics,
          ),
        repeats,
      );
      console.log(
        `commented-code codeAction counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; actions=${actions.length}`,
      );
    }
    const deadCodePath = path.join(fixture.roots[0], 'src/dead_code_bench.p');
    const deadCodeLines = [
      '@CLASS',
      'DeadCodeBench',
      '@OPTIONS',
      'locals',
    ];
    for (let i = 0; i < 120; i++) {
      deadCodeLines.push(
        `@m${i}[]`,
        `  $lUnused${i}[${i}]`,
        `  ^rem{ $lRemoved${i}[1] }`,
        '  $result[ok]',
        '  ^return[$result]',
        '  $result[after]',
        '',
      );
    }
    deadCodeLines.push('@big[]');
    for (let i = 0; i < 300; i++) deadCodeLines.push(`  $lBig${i}[${i}]`);
    for (let i = 0; i < 300; i++) deadCodeLines.push('  ^self.ping[]');
    const deadCodeText = [...deadCodeLines, ''].join('\n');
    const deadCodeFile = {
      path: deadCodePath,
      uri: pathToFileURL(deadCodePath).href,
      text: deadCodeText,
      parse: parse(deadCodeText, { file: deadCodePath }),
      external: false,
    };
    const unreachableRules = benchmarkRuleSettings(
      DEFAULT_DIAGNOSTIC_RULES,
      BENCHMARK_RULE_SETS.unreachableCode,
    );
    const unreachableDiagnostics = await measure(
      'collectDiagnostics(unreachable-code fixture)',
      () => collectDiagnostics({ file: deadCodeFile, rules: unreachableRules }),
      repeats,
    );
    console.log(`unreachable-code diagnostics: ${unreachableDiagnostics.length}`);
    const unusedRules = benchmarkRuleSettings(
      DEFAULT_DIAGNOSTIC_RULES,
      BENCHMARK_RULE_SETS.unusedLocal,
    );
    const unusedDiagnostics = await measure(
      'collectDiagnostics(unused-local fixture)',
      () => collectDiagnostics({ file: deadCodeFile, rules: unusedRules }),
      repeats,
    );
    console.log(`unused-local diagnostics: ${unusedDiagnostics.length}`);
    const optionKeyRules = benchmarkRuleSettings(
      DEFAULT_DIAGNOSTIC_RULES,
      BENCHMARK_RULE_SETS.optionKey,
    );
    counters.buildVariableIndex = 0;
    const optionKeyDiagnostics = await measure(
      'collectDiagnostics option-key(target)',
      () => collectDiagnostics({ file, project, rules: optionKeyRules }),
      repeats,
    );
    const optionKeySuggestions = optionKeyDiagnostics.filter(
      (diagnostic) => diagnostic.data?.suggestion,
    ).length;
    const optionKeyPrefixSuggestions = optionKeyDiagnostics.filter(
      (diagnostic) =>
        diagnostic.data?.suggestion === 'timeout_ms' &&
        diagnostic.message.includes('«aOptions.timeout»'),
    ).length;
    console.log(
      `option-key diagnostics: ${optionKeyDiagnostics.length}; suggestions=${optionKeySuggestions}; prefixSuggestions=${optionKeyPrefixSuggestions}; buildVariableIndex=${counters.buildVariableIndex}`,
    );
    if (fixture.passThroughPath) {
      const passProject = workspace.findProjectForPath(fixture.passThroughPath);
      const passFile = passProject?.getFile(fixture.passThroughPath);
      if (passProject && passFile) {
        const passDiagnostics = await measure(
          'collectDiagnostics option-key(pass-through)',
          () => collectDiagnostics({ file: passFile, project: passProject, rules: optionKeyRules }),
          repeats,
        );
        console.log(`pass-through option-key diagnostics: ${passDiagnostics.length}`);
      }
    }
    if (fixture.linkFieldsPath) {
      const linkProject = workspace.findProjectForPath(fixture.linkFieldsPath);
      const linkFile = linkProject?.getFile(fixture.linkFieldsPath);
      if (linkProject && linkFile) {
        const linkDiagnostics = await measure(
          'collectDiagnostics option-key(link-fields)',
          () => collectDiagnostics({ file: linkFile, project: linkProject, rules: optionKeyRules }),
          repeats,
        );
        console.log(`link-fields option-key diagnostics: ${linkDiagnostics.length}`);
      }
    }
    await measure(
      'collectDiagnostics(all files)',
      () => {
        let total = 0;
        for (const candidateProject of workspace.getProjects()) {
          for (const candidate of candidateProject.getFiles()) {
            total += collectDiagnostics({
              file: candidate,
              project: candidateProject,
              rules: DEFAULT_DIAGNOSTIC_RULES,
            }).length;
          }
        }
        return total;
      },
      1,
    );
    await measure(
      'lintWorkspace',
      () => lintWorkspace(workspace, DEFAULT_DIAGNOSTIC_RULES, () => false),
      1,
    );
    const semanticTokens = await measure(
      'computeSemanticTokens(target)',
      () => computeSemanticTokens(file, project, workspace.getSnapshot()),
      repeats,
    );
    console.log(`target semantic tokens: ${semanticTokens.length / 5}`);

    await measure('buildVariableIndex (first)', () => buildVariableIndex(project), 1);
    await measure('buildVariableIndex (repeat)', () => buildVariableIndex(project), repeats);

    const completionOffset = file.text.indexOf('$lMissing');
    if (completionOffset >= 0) {
      const completionPosition = offsetToPosition(file.text, completionOffset + 1);
      counters.collectDiagnostics = 0;
      counters.buildVariableIndex = 0;
      const completionItems = await measure(
        'getCompletions(target)',
        () => getCompletions(workspace, file.uri, completionPosition),
        repeats,
      );
      console.log(
        `completion counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; items=${completionItems.length}`,
      );
    }

    const callArgNeedle = '^self.consume[';
    const callArgIndex = file.text.indexOf(callArgNeedle);
    if (callArgIndex >= 0) {
      const callArgPosition = offsetToPosition(
        file.text,
        callArgIndex + callArgNeedle.length,
      );
      counters.collectDiagnostics = 0;
      counters.buildVariableIndex = 0;
      const callArgumentItems = await measure(
        'getCompletions(call argument)',
        () => getCompletions(workspace, file.uri, callArgPosition),
        repeats,
      );
      console.log(
        `call argument completion counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; items=${callArgumentItems.length}`,
      );
    }

    const optionOffset = file.text.indexOf('$aOptions.');
    if (optionOffset >= 0) {
      const optionPosition = offsetToPosition(file.text, optionOffset + '$aOptions.'.length);
      counters.collectDiagnostics = 0;
      counters.buildVariableIndex = 0;
      const optionItems = await measure(
        'getOptionCompletions(target)',
        () => getCompletions(workspace, file.uri, optionPosition),
        repeats,
      );
      console.log(
        `option completion counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; items=${optionItems.length}`,
      );
    }

    const staticBenchOffset = file.text.indexOf('@staticBench');
    if (staticBenchOffset >= 0) {
      const staticFieldOffset =
        file.text.indexOf('$AuthModel:staticBench', staticBenchOffset) +
        '$AuthModel:'.length;
      const staticDefinitionPosition = offsetToPosition(file.text, staticFieldOffset);
      counters.collectDiagnostics = 0;
      counters.buildVariableIndex = 0;
      const staticDefinitions = await measure(
        'getDefinition(static field)',
        () => getDefinition(workspace, file.uri, staticDefinitionPosition),
        repeats,
      );
      console.log(
        `static field definition targets: ${staticDefinitions.length}; buildVariableIndex=${counters.buildVariableIndex}`,
      );
      const staticCompletionOffset =
        file.text.indexOf('${apus/crypto:', staticBenchOffset) +
        '${apus/crypto:'.length;
      counters.collectDiagnostics = 0;
      counters.buildVariableIndex = 0;
      const staticItems = await measure(
        'getCompletions(static field)',
        () =>
          getCompletions(
            workspace,
            file.uri,
            offsetToPosition(file.text, staticCompletionOffset),
          ),
        repeats,
      );
      console.log(
        `static field completion counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; items=${staticItems.length}`,
      );
      const staticMethodOffset =
        file.text.indexOf('^AuthModel:staticBench.', staticBenchOffset) +
        '^AuthModel:staticBench.'.length;
      const staticMethodPosition = offsetToPosition(file.text, staticMethodOffset);
      const staticHover = await measure(
        'getHover(static field method)',
        () => getHover(workspace, file.uri, staticMethodPosition),
        repeats,
      );
      console.log(`static field method hover: ${staticHover ? 'yes' : 'no'}`);
    }

    const ordinaryCandidates = [];
    const addOrdinaryCandidate = (offset, label) => {
      if (offset === undefined || offset < 0) return;
      ordinaryCandidates.push({
        label,
        position: offsetToPosition(file.text, offset),
      });
    };
    const consumeOffset = file.text.indexOf('^self.consume[');
    if (consumeOffset >= 0) {
      addOrdinaryCandidate(consumeOffset + '^self.'.length, 'call');
    }
    for (const call of file.parse.symbols.calls.slice(0, 20)) {
      addOrdinaryCandidate(call.methodRange.start + 1, `call ${call.methodName}`);
    }
    for (const decl of file.parse.symbols.classes.slice(0, 10)) {
      addOrdinaryCandidate(decl.nameRange.start + 1, `class ${decl.name}`);
    }
    for (const method of file.parse.symbols.methods.slice(0, 20)) {
      if (method.nameRange.end > method.nameRange.start) {
        addOrdinaryCandidate(method.nameRange.start + 1, `method ${method.name}`);
      }
    }
    let ordinaryTarget;
    for (const candidate of ordinaryCandidates) {
      if (getDefinition(workspace, file.uri, candidate.position).length === 0) continue;
      if (!getHover(workspace, file.uri, candidate.position)) continue;
      ordinaryTarget = candidate;
      break;
    }
    if (!ordinaryTarget) {
      if (externalRoots.length > 0) {
        console.warn('benchmark warning: no resolvable ordinary symbol in target; skipping definition/hover');
      } else {
        throw new Error('benchmark ordinary getDefinition/getHover target not found');
      }
    } else {
      const ordinaryDefinitions = await measure(
        'getDefinition(ordinary)',
        () => getDefinition(workspace, file.uri, ordinaryTarget.position),
        repeats,
      );
      if (ordinaryDefinitions.length === 0) {
        throw new Error('benchmark getDefinition(ordinary) returned no results');
      }
      console.log(`ordinary definition (${ordinaryTarget.label}) targets: ${ordinaryDefinitions.length}`);
      const ordinaryHover = await measure(
        'getHover(ordinary)',
        () => getHover(workspace, file.uri, ordinaryTarget.position),
        repeats,
      );
      if (!ordinaryHover) {
        throw new Error('benchmark getHover(ordinary) returned no hover');
      }
      console.log(`ordinary hover (${ordinaryTarget.label}): yes`);
      if (typeof benchmarkMapper.setClientRoots === 'function') {
        benchmarkMapper.setClientRoots(fixture.clientRootEntries ?? []);
      }
      if (typeof benchmarkMapper.noteOpen === 'function') {
        benchmarkMapper.noteOpen(
          pathToFileURL(fixture.clientTargetPath).href,
          file.path,
        );
      }
      const identityLocations = ordinaryDefinitions.map((location) => location.uri);
      const mappingItems = await measure(
        'map client URIs (locations)',
        () =>
          ordinaryDefinitions.map((location) =>
            benchmarkMapper.toClientUri({ uri: location.uri }),
          ),
        repeats,
      );
      console.log(
        `mapping locations: items=${mappingItems.length}; changed=${mappingItems.filter((uri, index) => uri !== identityLocations[index]).length}`,
      );
      const editForMapping = getRenameEdits(
        workspace,
        file.uri,
        ordinaryTarget.position,
        'renamedBenchmarkIdentifier',
      );
      const identityEdits =
        'error' in editForMapping
          ? []
          : Object.keys(editForMapping.edit.changes ?? {});
      const mappingEdits = await measure(
        'map client URIs (WorkspaceEdit keys)',
        () => {
          if ('error' in editForMapping) return [];
          return Object.keys(editForMapping.edit.changes ?? {}).map((uri) =>
            benchmarkMapper.toClientUri({ uri }),
          );
        },
        repeats,
      );
      console.log(
        `mapping edits: keys=${mappingEdits.length}; changed=${mappingEdits.filter((uri, index) => uri !== identityEdits[index]).length}`,
      );
      console.log(
        `mapping identity-baseline: locations=${identityLocations.length}; edits=${identityEdits.length}`,
      );
    }

    let referenceTarget;
    const ormPath = path.join(fixture.roots[0], 'src/models/orm.p');
    const ormFile = workspace.findProjectForPath(ormPath)?.getFile(ormPath);
    if (ormFile && ormFile.text.includes('BaseModel')) {
      const classOffset = ormFile.text.indexOf('BaseModel');
      referenceTarget = {
        file: ormFile,
        label: 'BaseModel',
        position: offsetToPosition(ormFile.text, classOffset + 1),
      };
    } else {
      const classDecl = file.parse.symbols.classes[0];
      const methodDecl =
        file.parse.symbols.methods.find((method) => !method.implicitMain) ??
        file.parse.symbols.methods[0];
      const range = classDecl?.nameRange ?? methodDecl?.nameRange;
      if (range && range.end > range.start) {
        referenceTarget = {
          file,
          label: classDecl?.name ?? methodDecl?.name ?? 'symbol',
          position: offsetToPosition(file.text, range.start + 1),
        };
      }
    }
    if (!referenceTarget) {
      if (externalRoots.length > 0) {
        console.warn('benchmark warning: no symbol in target; skipping references/rename');
      } else {
        throw new Error('benchmark getReferences/getRenameEdits target not found');
      }
    } else {
      const references = await measure(
        'getReferences(symbol)',
        () =>
          getReferences(
            workspace,
            referenceTarget.file.uri,
            referenceTarget.position,
            true,
          ),
        repeats,
      );
      if (references.length === 0) {
        if (externalRoots.length > 0) {
          console.warn(`benchmark warning: getReferences(${referenceTarget.label}) returned no results`);
        } else {
          throw new Error('benchmark getReferences(symbol) returned no results');
        }
      }
      console.log(`${referenceTarget.label} references: ${references.length}`);
      const rename = await measure(
        'getRenameEdits(symbol)',
        () =>
          getRenameEdits(
            workspace,
            referenceTarget.file.uri,
            referenceTarget.position,
            `${referenceTarget.label}BenchRenamed`,
          ),
        repeats,
      );
      const renameEdits =
        'edit' in rename && rename.edit.changes
          ? Object.values(rename.edit.changes).reduce((sum, edits) => sum + edits.length, 0)
          : 0;
      if (renameEdits === 0) {
        if (externalRoots.length > 0) {
          console.warn(`benchmark warning: getRenameEdits(${referenceTarget.label}) returned no edits`);
        } else {
          throw new Error('benchmark getRenameEdits(symbol) returned no edits');
        }
      }
      console.log(`${referenceTarget.label} rename edits: ${renameEdits}`);
    }

    const resolveHighlightCall = (call) => project.resolveCall(file, call);
    const foreachScopes = project.getForeachBindings(file).map((binding) => binding.scope);
    const highlightCandidates = [];
    const callOptsOffset = file.text.indexOf('$lCallOpts');
    if (callOptsOffset >= 0) highlightCandidates.push(callOptsOffset + 1);
    for (const occurrence of file.parse.symbols.variables.slice(0, 50)) {
      if (occurrence.nameRange.end > occurrence.nameRange.start) {
        highlightCandidates.push(occurrence.nameRange.start);
      }
    }
    for (const method of file.parse.symbols.methods.slice(0, 10)) {
      if (method.nameRange.end > method.nameRange.start) {
        highlightCandidates.push(method.nameRange.start);
      }
    }
    let highlightPosition;
    for (const offset of highlightCandidates) {
      const position = offsetToPosition(file.text, offset);
      const probe = getDocumentHighlights(
        file.parse,
        file.text,
        position,
        resolveHighlightCall,
        foreachScopes,
      );
      if (probe && probe.length > 0) {
        highlightPosition = position;
        break;
      }
    }
    if (!highlightPosition) {
      if (externalRoots.length > 0) {
        console.warn('benchmark warning: no highlightable symbol in target; skipping highlights');
      } else {
        throw new Error('benchmark getDocumentHighlights target not found');
      }
    } else {
      const highlights = await measure(
        'getDocumentHighlights(ordinary)',
        () =>
          getDocumentHighlights(
            file.parse,
            file.text,
            highlightPosition,
            resolveHighlightCall,
            foreachScopes,
          ),
        repeats,
      );
      if (!highlights || highlights.length === 0) {
        throw new Error('benchmark getDocumentHighlights(ordinary) returned no results');
      }
      console.log(`ordinary highlights: ${highlights.length}`);
    }

    const symbolQuery = file.parse.symbols.classes[0]?.name ?? '';
    const workspaceSymbols = await measure(
      'getWorkspaceSymbols',
      () => getWorkspaceSymbols(workspace, symbolQuery),
      repeats,
    );
    if (workspaceSymbols.length === 0) {
      if (externalRoots.length > 0) {
        console.warn(`benchmark warning: getWorkspaceSymbols(${symbolQuery || 'all'}) returned no results`);
      } else {
        throw new Error('benchmark getWorkspaceSymbols returned no results');
      }
    }
    console.log(`workspace symbols (${symbolQuery || 'all'}): ${workspaceSymbols.length}`);

    if (fixture.moduleHostPath) {
      const moduleHostProject = workspace.findProjectForPath(fixture.moduleHostPath);
      const moduleHostFile = moduleHostProject?.getFile(fixture.moduleHostPath);
      if (moduleHostProject && moduleHostFile) {
        const moduleNameOffset = moduleHostFile.text.indexOf('coreMod');
        if (moduleNameOffset >= 0) {
          const moduleNamePosition = offsetToPosition(moduleHostFile.text, moduleNameOffset + 1);
          const moduleRefs = await measure(
            'getReferences(assignModule)',
            () => getReferences(workspace, moduleHostFile.uri, moduleNamePosition, true),
            repeats,
          );
          if (moduleRefs.length === 0) {
            throw new Error('benchmark getReferences(assignModule) returned no results');
          }
          console.log(`assignModule references: ${moduleRefs.length}`);
        }
        const exportedUsageOffset = moduleHostFile.text.indexOf('$self.exported');
        if (exportedUsageOffset >= 0) {
          const exportedPosition = offsetToPosition(
            moduleHostFile.text,
            exportedUsageOffset + '$self.'.length,
          );
          const exportedRefs = await measure(
            'getReferences(exported field)',
            () => getReferences(workspace, moduleHostFile.uri, exportedPosition, true),
            repeats,
          );
          if (exportedRefs.length === 0) {
            throw new Error('benchmark getReferences(exported field) returned no results');
          }
          console.log(`exported field references: ${exportedRefs.length}`);
          const exportedRename = await measure(
            'getRenameEdits(exported field)',
            () =>
              getRenameEdits(
                workspace,
                moduleHostFile.uri,
                exportedPosition,
                'renamedExported',
              ),
            repeats,
          );
          const exportedRenameEdits =
            'edit' in exportedRename && exportedRename.edit.changes
              ? Object.values(exportedRename.edit.changes).reduce(
                  (sum, edits) => sum + edits.length,
                  0,
                )
              : 0;
          if (exportedRenameEdits === 0) {
            throw new Error('benchmark getRenameEdits(exported field) returned no edits');
          }
          console.log(`exported field rename edits: ${exportedRenameEdits}`);
        }
      }
    }

    if (fixture.commandTargetPath) {
      const commandProject = workspace.findProjectForPath(fixture.commandTargetPath);
      const commandFile = commandProject?.getFile(fixture.commandTargetPath);
      if (commandProject && commandFile) {
        const coreOffset =
          commandFile.text.indexOf('^self.core.') + '^self.core.'.length;
        const coreDefinitions = await measure(
          'getDefinition(core chain)',
          () =>
            getDefinition(
              workspace,
              commandFile.uri,
              offsetToPosition(commandFile.text, coreOffset),
            ),
          repeats,
        );
        console.log(`core chain definition targets: ${coreDefinitions.length}`);
        const selfOffset =
          commandFile.text.indexOf('^self.') + '^self.'.length;
        const selfItems = await measure(
          'getCompletions(self methods)',
          () =>
            getCompletions(
              workspace,
              commandFile.uri,
              offsetToPosition(commandFile.text, selfOffset),
            ),
          repeats,
        );
        console.log(`self completion items: ${selfItems.length}`);
      }
    }

    if (fixture.shortCompletionPath) {
      const shortProject = workspace.findProjectForPath(fixture.shortCompletionPath);
      const shortFile = shortProject?.getFile(fixture.shortCompletionPath);
      if (shortProject && shortFile) {
        for (const [label, needle] of [
          ['getCompletions(short $. child)', '$.child.'],
          ['getCompletions(short $. child.a)', '$.child.a.'],
        ]) {
          const offset = shortFile.text.indexOf(needle) + needle.length;
          counters.collectDiagnostics = 0;
          counters.buildVariableIndex = 0;
          const items = await measure(
            label,
            () =>
              getCompletions(
                workspace,
                shortFile.uri,
                offsetToPosition(shortFile.text, offset),
              ),
            repeats,
          );
          console.log(
            `short completion (${needle}) counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; items=${items.length}`,
          );
        }
      }
    }

    const signatureOffset = file.text.indexOf('^self.consume[');
    if (signatureOffset >= 0) {
      const signaturePosition = offsetToPosition(
        file.text,
        signatureOffset + '^self.consume['.length,
      );
      counters.collectDiagnostics = 0;
      counters.buildVariableIndex = 0;
      const signatureHelp = await measure(
        'getSignatureHelp(target)',
        () =>
          typeof getSignatureHelp === 'function'
            ? getSignatureHelp(workspace, file.uri, signaturePosition)
            : null,
        repeats,
      );
      console.log(
        `signature help counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; signatures=${signatureHelp?.signatures.length ?? 0}; active=${signatureHelp?.activeParameter ?? 'none'}`,
      );
    }

    const quickFixDiagnostic =
      diagnostics.find((item) => item.code === 'undefined-local') ??
      diagnostics.find((item) => item.code === 'method-doc-marker') ??
      diagnostics.find((item) => item.data?.suggestion) ??
      diagnostics[0];
    if (quickFixDiagnostic) {
      const position = quickFixDiagnostic.range.start;
      counters.collectDiagnostics = 0;
      counters.buildVariableIndex = 0;
      const actions = await measure(
        'getCodeActionsForFile(target)',
        () => getCodeActionsForFile(project, file, position, diagnostics),
      );
      console.log(
        `codeAction counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; actions=${actions.length}`,
      );
    }

    if (typeof getRefactorCodeActionsForFile === 'function') {
      const consumeStart = file.text.indexOf('@consume');
      const refactorStart = file.text.indexOf('$result[ok]', consumeStart);
      if (refactorStart >= 0) {
        const refactorRange = {
          start: offsetToPosition(file.text, refactorStart),
          end: offsetToPosition(file.text, refactorStart + '$result[ok]'.length),
        };
        counters.collectDiagnostics = 0;
        counters.buildVariableIndex = 0;
        const refactorActions = await measure(
          'getRefactorCodeActionsForFile(target)',
          () => getRefactorCodeActionsForFile(project, file, refactorRange),
        );
        console.log(
          `refactor code action counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; actions=${refactorActions.length}`,
        );
      }
    } else {
      console.log('getRefactorCodeActionsForFile unavailable (base revision)');
    }

    const implicitDiagnostic = diagnostics.find(
      (item) => item.code === 'implicit-self-field',
    );
    if (implicitDiagnostic) {
      const position = implicitDiagnostic.range.start;
      counters.collectDiagnostics = 0;
      counters.buildVariableIndex = 0;
      const actions = await measure(
        'getCodeActionsForFile(implicit-self-field bulk)',
        () => getCodeActionsForFile(project, file, position, diagnostics),
      );
      console.log(
        `implicit-self-field codeAction counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; actions=${actions.length}`,
      );
    }

    if (fixture.implicitSelfPath) {
      const implicitSelfProject = workspace.findProjectForPath(fixture.implicitSelfPath);
      const implicitSelfFile = implicitSelfProject?.getFile(fixture.implicitSelfPath);
      if (implicitSelfProject && implicitSelfFile) {
        const implicitSelfDiagnostics = collectDiagnostics({
          file: implicitSelfFile,
          project: implicitSelfProject,
          rules: DEFAULT_DIAGNOSTIC_RULES,
        });
        const classDiagnostic = implicitSelfDiagnostics.find(
          (item) => item.code === 'implicit-self-field',
        );
        if (classDiagnostic) {
          counters.collectDiagnostics = 0;
          counters.buildVariableIndex = 0;
          const classActions = await measure(
            'getCodeActionsForFile(implicit-self-field class)',
            () =>
              getCodeActionsForFile(
                implicitSelfProject,
                implicitSelfFile,
                classDiagnostic.range.start,
                implicitSelfDiagnostics,
              ),
          );
          const classAction = classActions.find(
            (action) =>
              action.title.startsWith('Заменить все «') &&
              action.title.includes('классе'),
          );
          const classEdits = classAction?.edit?.changes
            ? Object.values(classAction.edit.changes).reduce(
                (sum, edits) => sum + edits.length,
                0,
              )
            : 0;
          console.log(
            `implicit-self-field class action counters: collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}; actions=${classActions.length}; edits=${classEdits}; diagnostics=${implicitSelfDiagnostics.length}`,
          );
        }
      }
    }

    const originalTarget = fs.readFileSync(fixture.targetPath, 'utf8');
    const editedTarget = editedTargetText(originalTarget);
    const rebuildsBefore = project.getStats().metadataRebuilds;
    await measure(
      'incremental method-body edit (updateOpenDocumentAsync)',
      () =>
        workspace.updateOpenDocumentAsync(
          pathToFileURL(fixture.targetPath).href,
          editedTarget,
          parse(editedTarget, { file: fixture.targetPath }),
          undefined,
          false,
        ),
      1,
    );
    console.log(
      `metadata rebuilds for body edit: ${project.getStats().metadataRebuilds - rebuildsBefore}`,
    );

    await measure(
      'explicit refreshMetadataAsync after body edit',
      () => workspace.refreshMetadataAsync(),
      1,
    );

    const structuralTarget = `${editedTarget}\n@CLASS\nBenchExtra\n@run[]\n  $result[ok]\n`;
    const structuralRebuildsBefore = project.getStats().metadataRebuilds;
    await measure(
      'structural edit (updateOpenDocumentAsync)',
      () =>
        workspace.updateOpenDocumentAsync(
          pathToFileURL(fixture.targetPath).href,
          structuralTarget,
          parse(structuralTarget, { file: fixture.targetPath }),
          undefined,
          false,
        ),
      1,
    );
    console.log(
      `metadata rebuilds for structural edit: ${project.getStats().metadataRebuilds - structuralRebuildsBefore}`,
    );

    const extraWorkspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-bench-lifecycle-'));
    try {
      fs.writeFileSync(
        path.join(extraWorkspaceRoot, 'extra.p'),
        '@CLASS\nBenchLifecycleExtra\n@run[]\n  $result[ok]\n',
      );
      const snapshotFor = () => workspace.getSnapshot();
      const projectsBefore = workspace.getProjects();
      const rebuildsBefore = projectsBefore.reduce(
        (sum, entry) => sum + entry.getStats().metadataRebuilds,
        0,
      );
      const lifecycleAddStarted = performance.now();
      await workspace.setRootsAsync(
        [...fixture.roots, extraWorkspaceRoot],
        undefined,
        snapshotFor,
      );
      await workspace.updateSnapshotsAsync(snapshotFor);
      const lifecycleAddMs = performance.now() - lifecycleAddStarted;
      const projectsAfterAdd = workspace.getProjects();
      const rebuiltAfterAdd = projectsAfterAdd.reduce(
        (sum, entry) => sum + entry.getStats().metadataRebuilds,
        0,
      );
      const extraCanonical = fs.realpathSync(extraWorkspaceRoot);
      const extraProject = projectsAfterAdd.find((entry) => entry.root === extraCanonical);
      console.log(
        `workspace lifecycle roots add: ${lifecycleAddMs.toFixed(1)} ms; projects=${projectsAfterAdd.length}; reusedProjects=${projectsBefore.every((entry) => projectsAfterAdd.includes(entry))}; newRootInitializations=${extraProject?.getStats().fullInitializations ?? 0}; metadataRebuildsDelta=${rebuiltAfterAdd - rebuildsBefore}`,
      );
      const lifecycleRemoveStarted = performance.now();
      await workspace.setRootsAsync(fixture.roots, undefined, snapshotFor);
      await workspace.updateSnapshotsAsync(snapshotFor);
      const lifecycleRemoveMs = performance.now() - lifecycleRemoveStarted;
      const projectsAfterRemove = workspace.getProjects();
      const rebuiltAfterRemove = projectsAfterRemove.reduce(
        (sum, entry) => sum + entry.getStats().metadataRebuilds,
        0,
      );
      console.log(
        `workspace lifecycle roots remove: ${lifecycleRemoveMs.toFixed(1)} ms; projects=${projectsAfterRemove.length}; reusedProjects=${projectsBefore.every((entry) => projectsAfterRemove.includes(entry))}; metadataRebuildsDelta=${rebuiltAfterRemove - rebuildsBefore}`,
      );
    } finally {
      fs.rmSync(extraWorkspaceRoot, { recursive: true, force: true });
    }

    await runLspEditFlow(
      fixture.clientRoots ?? fixture.roots,
      fixture.targetPath,
      fixture.clientTargetPath ?? fixture.targetPath,
    );
  } finally {
    fixture.cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
