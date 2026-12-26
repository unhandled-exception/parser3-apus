#!/usr/bin/env node
import cp from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';

const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(scriptDir, '..');

const catalogPath = path.join(extRoot, 'packages', 'catalog', 'dist', 'index.js');
const serverIndexPath = path.join(extRoot, 'packages', 'server', 'dist', 'index.js');
const diagnosticsPath = path.join(extRoot, 'packages', 'server', 'dist', 'diagnostics.js');
const variablesPath = path.join(extRoot, 'packages', 'server', 'dist', 'variables.js');
const parserPath = path.join(extRoot, 'packages', 'parser', 'dist', 'index.js');
const serverBundle = path.join(extRoot, 'packages', 'server', 'dist', 'parser3-apus-lsp.js');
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
  ProjectIndex,
  collectDiagnostics,
  getCodeActionsForFile,
  getRefactorCodeActionsForFile,
  getCompletions,
  getDefinition,
  getSignatureHelp,
  lintWorkspace,
  DEFAULT_DIAGNOSTIC_RULES,
  handleDocsTrigger,
  handleDocsContext,
  handleInlineContext,
  handleFixContext,
  handleValidateDocs,
  handleValidateDocsEdit,
  handleValidateCandidateEdit,
} = require(serverIndexPath);
const buildVariableIndex = variablesModule.buildVariableIndex;

function loadDocsAdapter() {
  const sourcePath = path.join(extRoot, 'packages', 'extension', 'src', 'llm', 'docs', 'adapter.ts');
  const contractPath = path.join(extRoot, 'packages', 'llm-contract', 'dist', 'index.js');
  if (!fs.existsSync(sourcePath) || !fs.existsSync(contractPath)) return undefined;
  const ts = require('typescript');
  const Module = require('module');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const filename = path.join(extRoot, 'scripts', 'benchmark-docs-adapter.cjs');
  const loaded = new Module(filename);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = (id) => (id === '@parser3-apus/llm-contract' ? require(contractPath) : originalRequire(id));
  loaded._compile(output, filename);
  return loaded.exports;
}
const extraCounters = { getFiles: 0, getOrmFieldDeclarations: 0 };
const originalGetFiles = ProjectIndex.prototype.getFiles;
ProjectIndex.prototype.getFiles = function (...args) {
  extraCounters.getFiles++;
  return originalGetFiles.apply(this, args);
};
const originalGetOrm = ProjectIndex.prototype.getOrmFieldDeclarations;
ProjectIndex.prototype.getOrmFieldDeclarations = function (...args) {
  extraCounters.getOrmFieldDeclarations++;
  return originalGetOrm.apply(this, args);
};
const resetCounters = () => {
  counters.collectDiagnostics = 0;
  counters.buildVariableIndex = 0;
  extraCounters.getFiles = 0;
  extraCounters.getOrmFieldDeclarations = 0;
};
const counterText = () =>
  `collectDiagnostics=${counters.collectDiagnostics}, buildVariableIndex=${counters.buildVariableIndex}, getFiles=${extraCounters.getFiles}, getOrmFieldDeclarations=${extraCounters.getOrmFieldDeclarations}`;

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
  callOptionChecks.push('  ^self.consume[$.unknownBench(1)]');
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
      'orm.p',
      '@CLASS',
      'AuthModel',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  $self.sut[^BaseModel::create[]]',
      '@consume[aOptions]',
      '## aOptions.opt0 — benchmark option.',
      '## aOptions.opt1 — benchmark option.',
      '## aOptions.opt2 — benchmark option.',
      '  $aOptions.opt0',
      '  $aOptions.opt1',
      '  $aOptions.opt2',
      '  $result[ok]',
      '@run[aOptions]',
      '## aOptions.benchOption — benchmark option.',
      ...optionCalls,
      ...callOptionChecks,
      '  $aOptions.',
      '  $lMissing[1]',
      '  $result[$lMissin]',
      '@bulk[]',
      ...bulkReads,
      '@doc[]',
      '# single marker',
      '  $result[ok]',
      ...extraDocs,
      '',
    ].join('\n'),
  );

  writeFile(
    root,
    'src/models/bench_core.p',
    ['@CLASS', 'BenchCore', '@ping[]', '  $result[ok]', ''].join('\n'),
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

  const files = listParserFiles(root);
  const loaded = validateCatalog({ projectRoots: [root], configDir: cfg });
  if (loaded.errors.length > 0) {
    throw new Error(`synthetic catalog errors: ${JSON.stringify(loaded.errors)}`);
  }
  return {
    roots: [root],
    snapshot: loaded.snapshot,
    targetPath: path.join(root, 'src/models/auth.p'),
    commandTargetPath: path.join(root, 'src/commands/bench_command.p'),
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

async function runLspEditFlow(roots, targetPath) {
  const uri = pathToFileURL(targetPath).href;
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

  const send = (method, params) => {
    const id =
      method === 'initialize' || method === 'shutdown' ? nextId++ : undefined;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      ...(id !== undefined ? { id } : {}),
      method,
      params,
    });
    const promise = new Promise((resolve) => {
      if (id !== undefined) pending.set(id, resolve);
    });
    child.stdin.write(
      `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`,
    );
    return promise;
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
    await send('initialize', {
      processId: null,
      rootUri: null,
      capabilities: {},
      initializationOptions: { diagnostics: { rules: DEFAULT_DIAGNOSTIC_RULES } },
      workspaceFolders: roots.map((root) => ({ uri: pathToFileURL(root).href, name: 'root' })),
    });
    send('initialized', {});
    send('textDocument/didOpen', {
      textDocument: { uri, languageId: 'parser3', version: 1, text: original },
    });
    await waitFor(() => diagnosticsByUri.has(uri));

    const beforeEdit = publicationCounts.get(uri) ?? 0;
    const started = performance.now();
    send('textDocument/didChange', {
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
  } finally {
    try {
      await Promise.race([
        send('shutdown', null),
        new Promise((resolve) => setTimeout(resolve, 500)),
      ]);
      send('exit', null);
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

    const diagnostics = await measure(
      'collectDiagnostics(target)',
      () => collectDiagnostics({ file, project, rules: DEFAULT_DIAGNOSTIC_RULES }),
    );
    console.log(`target diagnostics: ${diagnostics.length}`);
    const optionKeyRules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(optionKeyRules)) optionKeyRules[key] = 'off';
    optionKeyRules['option-key'] = 'warning';
    counters.buildVariableIndex = 0;
    const optionKeyDiagnostics = await measure(
      'collectDiagnostics option-key(target)',
      () => collectDiagnostics({ file, project, rules: optionKeyRules }),
      repeats,
    );
    console.log(
      `option-key diagnostics: ${optionKeyDiagnostics.length}; buildVariableIndex=${counters.buildVariableIndex}`,
    );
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

    if (typeof handleInlineContext === 'function') {
      const llmPosition = offsetToPosition(
        file.text,
        file.text.indexOf('  $aOptions.') + 2,
      );
      const llmRequest = {
        file: {
          uri: file.uri,
          version: 1,
          text: file.text,
          parsed: file.parse,
          source: 'workspace',
          fsPath: file.path,
          displayPath: project.relativePathInside(file.path) ?? 'target.p',
          isTemplate: file.parse.isTemplate,
        },
        project,
        catalog: project.getSnapshot(),
        local: false,
      };
      resetCounters();
      const inlineContext = await measure(
        'handleInlineContext(target)',
        () => handleInlineContext(llmRequest, { position: llmPosition }),
        repeats,
      );
      console.log(
        `inlineContext counters: ${counterText()}; eligible=${inlineContext.ok && inlineContext.result.eligible}`,
      );
      resetCounters();
      const docsTrigger = await measure(
        'handleDocsTrigger(target)',
        () => handleDocsTrigger(llmRequest, offsetToPosition(file.text, file.text.indexOf('@consume') + 2)),
        repeats,
      );
      console.log(
        `docsTrigger counters: ${counterText()}; available=${docsTrigger.ok && docsTrigger.result.available}`,
      );
      resetCounters();
      const docsContext = await measure(
        'handleDocsContext(target)',
        () => handleDocsContext(llmRequest, offsetToPosition(file.text, file.text.indexOf('@consume') + 2), undefined),
        repeats,
      );
      console.log(
        `docsContext counters: ${counterText()}; ok=${docsContext.ok}; items=${docsContext.ok ? docsContext.result.items.length : 0}`,
      );
      if (docsContext.ok) {
        const llmTarget = docsContext.result.target;
        const candidate = '## Summary.\n## aOptions.opt0 — benchmark option.';
        resetCounters();
        const validateDocs = await measure(
          'handleValidateDocs(target)',
          () => handleValidateDocs(llmRequest, llmTarget, candidate),
          repeats,
        );
        console.log(
          `validateDocs counters: ${counterText()}; valid=${validateDocs.ok && validateDocs.result.valid}`,
        );
        const anchor = llmTarget.anchor;
        const editNewText = anchor.prefix + candidate.split('\n').join(anchor.lineEnding) + anchor.suffix;
        resetCounters();
        const validateDocsEdit = await measure(
          'handleValidateDocsEdit(target)',
          () => handleValidateDocsEdit(llmRequest, llmTarget, {
            range: anchor.editRange,
            newText: editNewText,
          }),
          repeats,
        );
        console.log(
          `validateDocsEdit counters: ${counterText()}; valid=${validateDocsEdit.ok && validateDocsEdit.result.valid}`,
        );
      }
      const docsAdapter = loadDocsAdapter();
      if (docsAdapter?.buildTemplates) {
        const retryCodes = [
          'doc.empty',
          'doc.not_doc_line',
          'doc.forbidden_construct',
          'doc.control_char',
          'doc.line_limit',
          'doc.char_limit',
          'doc.empty_summary',
          'doc.unknown_param',
          'doc.unknown_option',
          'doc.duplicate_param',
          'doc.duplicate_option',
          'doc.class_line',
          'edit.out_of_range',
          'edit.scope_escape',
          'edit.directive_change',
          'edit.declaration_change',
          'edit.new_parse_error',
          'edit.new_diagnostic',
          'edit.target_unresolved',
          'edit.empty_body',
          'edit.code_changed',
          'edit.limit',
          'edit.invalid_range',
          'output.invalid',
        ];
        const templates = await measure(
          'docs buildTemplates(all retry codes)',
          () =>
            docsAdapter.buildTemplates({
              language: 'ru',
              targetMeta: { kind: 'method' },
              retryCodes: retryCodes.map((code) => ({ code })),
            }),
          repeats,
        );
        console.log(
          `docs templates: system=${templates.system.length}, user=${templates.user.length}, total=${templates.system.length + templates.user.length}`,
        );
      } else {
        console.log('docs buildTemplates unavailable');
      }
      const llmDiagnostic =
        diagnostics.find((item) => item.code === 'method-doc-args') ??
        diagnostics.find((item) => item.code === 'call-vs-construct') ??
        diagnostics.find((item) => item.code === 'invalid-partial-option');
      if (llmDiagnostic) {
        const diagnosticRef = {
          source: 'parser3-apus',
          code: llmDiagnostic.code,
          range: llmDiagnostic.range,
        };
        resetCounters();
        const fixContext = await measure(
          'handleFixContext(target)',
          () => handleFixContext(llmRequest, diagnosticRef, undefined),
          repeats,
        );
        console.log(
          `fixContext counters: ${counterText()}; ok=${fixContext.ok}`,
        );
        if (fixContext.ok) {
          const allowed = fixContext.result.target.allowedEditRange;
          resetCounters();
          const candidateEdit = await measure(
            'handleValidateCandidateEdit(target)',
            () => handleValidateCandidateEdit(llmRequest, diagnosticRef, {
              range: allowed,
              newText: ' ',
            }),
            repeats,
          );
          console.log(
            `validateCandidateEdit counters: ${counterText()}; ok=${candidateEdit.ok}`,
          );
        }
      } else {
        console.log('LLM fix/validateCandidateEdit fixture diagnostics unavailable');
      }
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

    await runLspEditFlow(fixture.roots, fixture.targetPath);
  } finally {
    fixture.cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
