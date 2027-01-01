const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');

const extensionRoot = path.resolve(__dirname, '..', '..', 'packages', 'extension');
const workspaceFixture = path.resolve(__dirname, '..', '..', 'fixtures', 'integration-workspace');


async function openParser3(content, name = 'test.p') {
  const dir = vscode.Uri.file(path.join(os.tmpdir(), `p3-integration-${Date.now()}-${Math.random().toString(36).slice(2)}`));
  await vscode.workspace.fs.createDirectory(dir);
  const uri = vscode.Uri.joinPath(dir, name);
  await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc);
  return { editor, doc, uri };
}

async function waitFor(predicate, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
function shellQuote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
async function setParser3Config(config, key, value) {
  if (value === undefined) {
    if (config.inspect(key)?.globalValue === undefined) return;
  } else if (config.get(key) === value) {
    return;
  }
  const changed = new Promise((resolve) => {
    const subscription = vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(`parser3-apus.${key}`)) {
        subscription.dispose();
        resolve();
      }
    });
  });
  await config.update(key, value, vscode.ConfigurationTarget.Global);
  await changed;
}

function writeServerWrapper(dir, bundledServer, options = {}) {
  const marker = path.join(dir, 'server-started.marker');
  const wrapper = path.join(dir, 'slow-server.sh');
  const wait = options.gatePath
    ? `while [ ! -f ${shellQuote(options.gatePath)} ]; do sleep 0.05; done`
    : `sleep ${options.sleepSeconds ?? 0.5}`;
  fs.writeFileSync(
    wrapper,
    `#!/bin/sh\n: > ${shellQuote(marker)}\n${wait}\nexec node ${shellQuote(bundledServer)} "$@"\n`,
    { mode: 0o755 },
  );
  return { wrapper, marker };
}

suite('Parser3 APUS extension integration', function () {
  this.timeout(30000);

  test('contributes language parser3 for .p/.pt and not .html', async function () {
    const pkg = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.publisher, 'unhandled-exception');
    assert.strictEqual(pkg.name, 'parser3-apus-code');
    assert.strictEqual(pkg.activationEvents, undefined);
    const lang = pkg.contributes.languages[0];
    assert.strictEqual(lang.id, 'parser3');
    assert.deepStrictEqual(lang.extensions, ['.p', '.pt']);
    assert.ok(!lang.extensions.includes('.html'));
    const { doc } = await openParser3('@main[]\n');
    assert.strictEqual(doc.languageId, 'parser3');
  });

  test('Toggle Line Comment uses # in column 1 with noIndent and no blockComment', async function () {
    const { editor, doc } = await openParser3(
      [
        '    $a[1]',
        '\t$b[2]',
        '',
        '<div>$x</div>',
        '<script>var x = 1;</script>',
        '<style>.a { color: red; }</style>',
      ].join('\n'),
    );
    const lastLine = doc.lineCount - 1;
    const lastLineLength = doc.lineAt(lastLine).text.length;
    const original = doc.getText();
    editor.selection = new vscode.Selection(0, 0, lastLine, lastLineLength);
    await vscode.commands.executeCommand('editor.action.commentLine');
    await waitFor(() => doc.getText().startsWith('#'), 3000);
    const lines = doc.getText().split('\n');
    lines.forEach((line, index) => {
      if (index === 2) {
        assert.strictEqual(line, '');
      } else {
        assert.ok(line.startsWith('#'), `expected column-1 comment: ${JSON.stringify(line)}`);
      }
    });
    // Повторное переключение снимает все комментарии.
    editor.selection = new vscode.Selection(0, 0, lastLine, lastLineLength);
    await vscode.commands.executeCommand('editor.action.commentLine');
    await waitFor(() => doc.getText().startsWith('    $a[1]'), 3000);
    const restored = doc.getText().split('\n');
    assert.strictEqual(restored[0], '    $a[1]');
    assert.strictEqual(restored[1], '\t$b[2]');
    assert.strictEqual(restored[2], '');

    // # с отступом не комментарий, а Toggle Line Comment всё равно ставит # в колонку 0.
    const second = await openParser3('  $x[1]\n');
    second.editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand('editor.action.commentLine');
    await waitFor(() => second.doc.getText().startsWith('#'), 3000);
    assert.strictEqual(second.doc.getText(), '#   $x[1]\n');
  });

  test('comment-aware commands delegate for non-Parser3 and keybindings are parser3-only', async function () {
    const plain = await openParser3('#   $a[1]\n  normal\n', 'notes.txt');
    plain.editor.options.insertSpaces = true;
    plain.editor.options.tabSize = 2;
    plain.editor.selection = new vscode.Selection(0, 0, 1, 8);
    await vscode.commands.executeCommand('parser3-apus.indentCommentAware');
    await waitFor(() => plain.doc.getText().startsWith('  '), 3000);
    assert.ok(
      plain.doc.getText().split('\n')[0].startsWith('  #'),
      'non-Parser3 falls back to standard indentation',
    );
    const pkg = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
    const allowedKeys = new Set([
      'cmd+[BracketRight]',
      'cmd+[BracketLeft]',
      'ctrl+[BracketRight]',
      'ctrl+[BracketLeft]',
      'cmd+[Period]',
      'ctrl+[Period]',
    ]);
    for (const binding of pkg.contributes.keybindings) {
      assert.ok(binding.when.includes('editorLangId == parser3'));
      assert.ok(allowedKeys.has(binding.key), `unexpected keybinding: ${binding.key}`);
      if (binding.mac !== undefined) assert.ok(allowedKeys.has(binding.mac));
      if (binding.command === 'editor.action.quickFix') {
        assert.strictEqual(binding.key, 'ctrl+[Period]');
        assert.strictEqual(binding.mac, 'cmd+[Period]');
        assert.ok(binding.when.includes('editorHasCodeActionsProvider'));
        assert.ok(binding.when.includes('!editorReadonly'));
      } else if (binding.key.startsWith('cmd+')) {
        assert.ok(binding.when.includes('isMac'));
      } else {
        assert.ok(binding.when.includes('!isMac'));
      }
    }
    const pt = await openParser3('@main[]\n$value[1]\n', 'sample.pt');
    assert.strictEqual(pt.doc.languageId, 'parser3');
  });

  test('editor keyboard shortcuts resolve Ctrl+]/Ctrl+[ only in parser3 files', async function () {
    const probe = cp.spawnSync('which', ['xdotool']);
    assert.strictEqual(probe.status, 0, 'xdotool is available in the integration image');
    const findWindow = () => {
      const result = cp.spawnSync('xdotool', ['search', '--onlyvisible', '--name', 'Visual Studio Code']);
      const ids = result.stdout.toString().trim().split('\n').filter(Boolean);
      assert.ok(ids.length > 0, 'VS Code window found by xdotool');
      return ids[ids.length - 1];
    };
    const sendKey = (windowId, key) => {
      cp.spawnSync('xdotool', ['windowfocus', '--sync', windowId]);
      cp.spawnSync('xdotool', ['key', '--clearmodifiers', key]);
    };

    const { editor, doc } = await openParser3('# $a[1]\n#   $b[2]\n', 'keys.pt');
    editor.options.insertSpaces = true;
    editor.options.tabSize = 2;
    editor.selection = new vscode.Selection(0, 0, 1, 10);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await new Promise((r) => setTimeout(r, 250));
    let win = findWindow();
    sendKey(win, 'ctrl+bracketright');
    const indented = await waitFor(() => doc.getText().split('\n')[0] === '#   $a[1]', 3000);
    assert.ok(indented, `Ctrl+] comment-aware indent failed: ${JSON.stringify(doc.getText())}`);
    sendKey(win, 'ctrl+bracketleft');
    const outdented = await waitFor(() => doc.getText().split('\n')[0] === '# $a[1]', 3000);
    assert.ok(outdented, `Ctrl+[ comment-aware outdent failed: ${JSON.stringify(doc.getText())}`);

    const plain = await openParser3('# $a[1]\n', 'keys.txt');
    plain.editor.options.insertSpaces = true;
    plain.editor.options.tabSize = 2;
    plain.editor.selection = new vscode.Selection(0, 0, 0, 8);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await new Promise((r) => setTimeout(r, 250));
    win = findWindow();
    sendKey(win, 'ctrl+bracketright');
    const standard = await waitFor(() => plain.doc.getText().startsWith('  #'), 3000);
    assert.ok(standard, `Ctrl+] non-Parser3 standard indent failed: ${JSON.stringify(plain.doc.getText())}`);
  });

  test('Toggle Block Comment is a no-op for parser3', async function () {
    const { editor, doc } = await openParser3('@main[]\n$value[1]\n');
    const before = doc.getText();
    editor.selection = new vscode.Selection(0, 0, 1, 0);
    await vscode.commands.executeCommand('editor.action.blockComment');
    assert.strictEqual(doc.getText(), before);
  });

  test('comment-aware indent/outdent keeps # in column 1 and respects setting', async function () {
    const { editor, doc } = await openParser3(
      ['# $a[1]', '#   $b[2]', '  normal', 'plain'].join('\n'),
    );
    editor.options.insertSpaces = true;
    editor.options.tabSize = 2;
    editor.selection = new vscode.Selection(0, 0, 3, 5);
    await vscode.commands.executeCommand('parser3-apus.indentCommentAware');
    assert.strictEqual(
      doc.getText(),
      ['#   $a[1]', '#     $b[2]', '    normal', '  plain'].join('\n'),
    );
    editor.selection = new vscode.Selection(0, 0, 3, 5);
    await vscode.commands.executeCommand('parser3-apus.outdentCommentAware');
    assert.strictEqual(
      doc.getText(),
      ['# $a[1]', '#   $b[2]', '  normal', 'plain'].join('\n'),
    );

    await vscode.workspace
      .getConfiguration('parser3-apus')
      .update('indent.commentAware', false, vscode.ConfigurationTarget.Global);
    try {
      const second = await openParser3('#   $x[1]\n  normal\n');
      second.editor.options.insertSpaces = true;
      second.editor.options.tabSize = 2;
      second.editor.selection = new vscode.Selection(0, 0, 1, 0);
      await vscode.commands.executeCommand('parser3-apus.indentCommentAware');
      assert.ok(second.doc.getText().split('\n')[0].startsWith('  # '));
    } finally {
      await vscode.workspace
        .getConfiguration('parser3-apus')
        .update('indent.commentAware', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  test('comment-aware indent works on a single line/cursor and keeps special comments', async function () {
    const { editor, doc } = await openParser3(
      ['## text', '#@import ./people_mode.pt', '#-----', '# $a[1]'].join('\n'),
      'single.pt',
    );
    editor.options.insertSpaces = true;
    editor.options.tabSize = 2;
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand('parser3-apus.indentCommentAware');
    assert.strictEqual(doc.lineAt(0).text, '##   text');

    editor.selection = new vscode.Selection(1, 0, 1, 0);
    await vscode.commands.executeCommand('parser3-apus.indentCommentAware');
    assert.strictEqual(doc.lineAt(1).text, '#@import ./people_mode.pt');

    editor.selection = new vscode.Selection(2, 0, 2, 0);
    await vscode.commands.executeCommand('parser3-apus.indentCommentAware');
    assert.strictEqual(doc.lineAt(2).text, '#-----');

    editor.selection = new vscode.Selection(3, 0, 3, 0);
    await vscode.commands.executeCommand('parser3-apus.indentCommentAware');
    assert.strictEqual(doc.lineAt(3).text, '#   $a[1]');

    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand('parser3-apus.outdentCommentAware');
    assert.strictEqual(doc.lineAt(0).text, '## text');
  });

  test('language server provides definition, references and semantic tokens (including ^rem)', async function () {
    const wsUri = vscode.Uri.file(workspaceFixture);
    const main = await vscode.workspace.openTextDocument(path.join(workspaceFixture, 'main.p'));
    await vscode.window.showTextDocument(main);
    const libPath = fs.realpathSync(path.join(workspaceFixture, 'lib.p'));
    const libUri = vscode.Uri.file(libPath).toString();

    // Папка фикстур открыта как workspace-папка теста.
    assert.ok(
      vscode.workspace.workspaceFolders?.some((f) => f.uri.toString() === wsUri.toString()),
      'fixture workspace folder is open',
    );
    await new Promise((r) => setTimeout(r, 800));

    const defs = await waitFor(async () => {
      const result = await vscode.commands.executeCommand(
        'vscode.executeDefinitionProvider',
        main.uri,
        new vscode.Position(3, 2),
      );
      return Array.isArray(result) && result.some((loc) => loc.uri.toString() === libUri);
    });
    assert.ok(defs, 'definition from ^Lib:run resolved to lib.p');

    const refs = await vscode.commands.executeCommand(
      'vscode.executeReferenceProvider',
      main.uri,
      new vscode.Position(3, 6),
    );
    assert.ok(Array.isArray(refs) && refs.length > 0, 'references for ^Lib:run resolved');
    assert.ok(refs.some((loc) => loc.uri.toString() === libUri));

    const legend = await vscode.commands.executeCommand(
      'vscode.provideDocumentSemanticTokensLegend',
      main.uri,
    );
    assert.ok(legend && legend.tokenTypes.includes('comment'));
    const tokens = await vscode.commands.executeCommand(
      'vscode.provideDocumentSemanticTokens',
      main.uri,
    );
    const tokenData = tokens && tokens.data ? Array.from(tokens.data) : Array.isArray(tokens) ? tokens : [];
    assert.ok(tokenData.length > 0, `semantic tokens: ${JSON.stringify(tokens)}`);
    const commentType = legend.tokenTypes.indexOf('comment');
    const lines = main.getText().split('\n');
    const remLine = lines.findIndex((line) => line.startsWith('^rem{'));
    assert.ok(remLine >= 0);
    let currentLine = 0;
    let currentChar = 0;
    let remComment = false;
    for (let i = 0; i < tokenData.length; i += 5) {
      const deltaLine = tokenData[i];
      const deltaStart = tokenData[i + 1];
      const length = tokenData[i + 2];
      const typeIndex = tokenData[i + 3];
      currentLine += deltaLine;
      currentChar = deltaLine === 0 ? currentChar + deltaStart : deltaStart;
      if (
        currentLine === remLine &&
        currentChar === 0 &&
        typeIndex === commentType &&
        length === lines[remLine].length
      ) {
        remComment = true;
      }
    }
    assert.ok(remComment, '^rem line is styled as a full-line comment semantic token');
  });

  test('a broken server.path does not crash the extension and can be recovered', async function () {
    try {
      await vscode.workspace
        .getConfiguration('parser3-apus')
        .update('server.path', '/nonexistent/parser3-apus-lsp', vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand('parser3-apus.restartServer');
      const { doc } = await openParser3('@main[]\n$value[1]\n');
      assert.strictEqual(doc.languageId, 'parser3');
      const ext = vscode.extensions.getExtension('unhandled-exception.parser3-apus-code');
      assert.ok(ext && ext.isActive);
    } finally {
      await vscode.workspace
        .getConfiguration('parser3-apus')
        .update('server.path', undefined, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand('parser3-apus.restartServer');
    }
  });

  test('commands restartServer/validateCatalog work and server.enabled=false is respected', async function () {
    await vscode.commands.executeCommand('parser3-apus.restartServer');
    const ext = vscode.extensions.getExtension('unhandled-exception.parser3-apus-code');
    const api = await ext.activate();
    let offset = api.getOutputText().length;
    await vscode.commands.executeCommand('parser3-apus.validateCatalog');
    const successOk = await waitFor(
      () => api.getOutputText().slice(offset).includes('catalog validation passed'),
      3000,
    );
    assert.ok(successOk, 'validate output captured in Parser3 APUS channel');
    assert.ok(api.getOutputText().slice(offset).includes('Validate Catalog:'));
    assert.ok(api.getOutputText().slice(offset).includes('Catalog OK'));

    const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-bad-catalog-'));
    fs.mkdirSync(path.join(badDir, '.parser3-apus'), { recursive: true });
    fs.writeFileSync(
      path.join(badDir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        classes: [{ id: 'x', name: 'X', methods: [], extraField: true }],
      }),
    );
    const folders = vscode.workspace.workspaceFolders ?? [];
    const folderOffset = api.getOutputText().length;
    vscode.workspace.updateWorkspaceFolders(folders.length, 0, {
      uri: vscode.Uri.file(badDir),
      name: 'bad-catalog',
    });
    await new Promise((r) => setTimeout(r, 300));
    const folderDelta = api.getOutputText().slice(folderOffset);
    assert.strictEqual(
      (folderDelta.match(/\[info\] language server started/g) ?? []).length,
      0,
      `workspace folder change must not restart the server:\n${folderDelta}`,
    );
    try {
      offset = api.getOutputText().length;
      await vscode.commands.executeCommand('parser3-apus.validateCatalog');
      const failedOk = await waitFor(
        () => api.getOutputText().slice(offset).includes('catalog validation failed'),
        3000,
      );
      assert.ok(failedOk, 'failure path captured in output');
      assert.ok(api.getOutputText().slice(offset).includes('/classes/0/extraField'));
    } finally {
      const current = vscode.workspace.workspaceFolders ?? [];
      const index = current.findIndex((f) => f.uri.fsPath === badDir);
      if (index >= 0) vscode.workspace.updateWorkspaceFolders(index, 1);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
    assert.ok(pkg.contributes.commands.some((c) => c.command === 'parser3-apus.restartServer'));
    assert.ok(pkg.contributes.commands.some((c) => c.command === 'parser3-apus.validateCatalog'));
    await vscode.workspace
      .getConfiguration('parser3-apus')
      .update('server.enabled', false, vscode.ConfigurationTarget.Global);
    try {
      await vscode.commands.executeCommand('parser3-apus.restartServer');
      // Базовая подсветка/язык продолжают работать без сервера.
      const { doc } = await openParser3('@main[]\n');
      assert.strictEqual(doc.languageId, 'parser3');
    } finally {
      await vscode.workspace
        .getConfiguration('parser3-apus')
        .update('server.enabled', undefined, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand('parser3-apus.restartServer');
    }
  });
  test('changing trace.server does not restart the language server', async function () {
    const ext = vscode.extensions.getExtension('unhandled-exception.parser3-apus-code');
    assert.ok(ext);
    const api = await ext.activate();
    await openParser3('@main[]\n');
    const running = await waitFor(
      () => api.getOutputText().includes('[info] language server started'),
      8000,
    );
    assert.ok(running, 'language server started before trace change');
    const config = vscode.workspace.getConfiguration('parser3-apus');
    const offset = api.getOutputText().length;
    try {
      await config.update('trace.server', 'verbose', vscode.ConfigurationTarget.Global);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const delta = api.getOutputText().slice(offset);
      assert.strictEqual(
        (delta.match(/\[info\] language server started/g) ?? []).length,
        0,
        `trace.server change must not restart the server:\n${delta}`,
      );
    } finally {
      await config.update('trace.server', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  test('diagnostic setting changes during slow start and restart are applied', async function () {
    const ext = vscode.extensions.getExtension('unhandled-exception.parser3-apus-code');
    assert.ok(ext);
    const api = await ext.activate();
    const config = vscode.workspace.getConfiguration('parser3-apus');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-diag-sync-'));
    const bundledServer = path.join(ext.extensionPath, 'dist', 'server.js');
    const gate = path.join(dir, 'server-release.marker');
    const { wrapper, marker } = writeServerWrapper(dir, bundledServer, { gatePath: gate });
    const releaseServer = () => fs.writeFileSync(gate, '');
    const content = [
      '@CLASS',
      'SlowDiag',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $lUnused[1]',
      '  ^return[]',
      '  $result[after]',
      '',
    ].join('\n');
    const clearMarker = () => {
      for (const file of [marker, gate]) {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      }
    };
    const waitStartedAfter = async (offset) => {
      const started = await waitFor(
        () => api.getOutputText().slice(offset).includes('[info] language server started'),
        8000,
      );
      assert.ok(started, `language server started:\n${api.getOutputText().slice(offset)}`);
    };
    const openWithDiagnostics = async (name) => {
      const opened = await openParser3(content, name);
      const settled = await waitFor(() => {
        const diagnostics = vscode.languages.getDiagnostics(opened.doc.uri);
        return diagnostics.some((diagnostic) => diagnostic.code === 'unreachable-code');
      }, 5000);
      assert.ok(settled, `diagnostics published for ${name}`);
      return vscode.languages.getDiagnostics(opened.doc.uri).map((diagnostic) => diagnostic.code);
    };
    try {
      await setParser3Config(config, 'server.enabled', undefined);
      await setParser3Config(config, 'server.path', undefined);
      await setParser3Config(config, 'diagnostics.unused-local', 'information');
      await vscode.commands.executeCommand('parser3-apus.restartServer');

      clearMarker();
      const startOffset = api.getOutputText().length;
      await setParser3Config(config, 'server.path', wrapper);
      const slowStart = await waitFor(() => fs.existsSync(marker), 5000);
      assert.ok(slowStart, 'slow server started');
      await setParser3Config(config, 'diagnostics.unused-local', 'off');
      releaseServer();
      await waitStartedAfter(startOffset);
      const startCodes = await openWithDiagnostics('diag_start.p');
      assert.ok(
        !startCodes.includes('unused-local'),
        `unused-local must be off after slow start: ${startCodes.join(',')}`,
      );

      await setParser3Config(config, 'diagnostics.unused-local', 'warning');
      const activeCodes = await openWithDiagnostics('diag_active.p');
      assert.ok(
        activeCodes.includes('unused-local'),
        `unused-local must be warning after active change: ${activeCodes.join(',')}`,
      );

      clearMarker();
      const activeRestartOffset = api.getOutputText().length;
      const activeRestarting = vscode.commands.executeCommand('parser3-apus.restartServer');
      const activeRestartStarted = await waitFor(() => fs.existsSync(marker), 5000);
      assert.ok(activeRestartStarted, 'slow server started during active restart');
      releaseServer();
      await activeRestarting;
      await waitStartedAfter(activeRestartOffset);
      const snapshotCodes = await openWithDiagnostics('diag_restart_snapshot.p');
      assert.ok(
        snapshotCodes.includes('unused-local'),
        `unused-local must stay warning after restart: ${snapshotCodes.join(',')}`,
      );

      await setParser3Config(config, 'diagnostics.unused-local', 'information');
      clearMarker();
      const restartOffset = api.getOutputText().length;
      const restarting = vscode.commands.executeCommand('parser3-apus.restartServer');
      const slowRestart = await waitFor(() => fs.existsSync(marker), 5000);
      assert.ok(slowRestart, 'slow server started during restart');
      await setParser3Config(config, 'diagnostics.unused-local', 'off');
      releaseServer();
      await restarting;
      await waitStartedAfter(restartOffset);
      const restartCodes = await openWithDiagnostics('diag_restart.p');
      assert.ok(
        !restartCodes.includes('unused-local'),
        `unused-local must be off after slow restart: ${restartCodes.join(',')}`,
      );
    } finally {
      if (!fs.existsSync(gate)) fs.writeFileSync(gate, '');
      await setParser3Config(config, 'diagnostics.unused-local', undefined);
      await setParser3Config(config, 'server.path', undefined);
      await setParser3Config(config, 'server.enabled', undefined);
      const cleanupOffset = api.getOutputText().length;
      await vscode.commands.executeCommand('parser3-apus.restartServer');
      const restarted = await waitFor(
        () => api.getOutputText().slice(cleanupOffset).includes('[info] language server started'),
        8000,
      );
      assert.ok(restarted, 'language server restarted after cleanup');
    }
  });

  test('concurrent document opens and server.path changes start one language server', async function () {
    const ext = vscode.extensions.getExtension('unhandled-exception.parser3-apus-code');
    assert.ok(ext);
    const api = await ext.activate();
    const config = vscode.workspace.getConfiguration('parser3-apus');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-race-'));
    const bundledServer = path.join(ext.extensionPath, 'dist', 'server.js');
    const { wrapper, marker } = writeServerWrapper(dir, bundledServer);
    const uris = [];
    for (let index = 0; index < 4; index++) {
      const uri = vscode.Uri.file(path.join(dir, `race-${index}.p`));
      fs.writeFileSync(uri.fsPath, `@main[]\n$value[${index}]\n`, 'utf8');
      uris.push(uri);
    }
    const startCount = (text) => (text.match(/\[info\] language server started/g) ?? []).length;

    try {
      await config.update('server.path', undefined, vscode.ConfigurationTarget.Global);
      await config.update('server.enabled', undefined, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand('parser3-apus.restartServer');

      const pathOffset = api.getOutputText().length;
      await config.update('server.path', wrapper, vscode.ConfigurationTarget.Global);
      const pathStarted = await waitFor(
        () => api.getOutputText().slice(pathOffset).includes('[info] language server started'),
        5000,
      );
      assert.ok(pathStarted, 'changing server.path restarts the server');
      await new Promise((resolve) => setTimeout(resolve, 700));
      assert.strictEqual(
        startCount(api.getOutputText().slice(pathOffset)),
        1,
        `server.path change must restart once:\n${api.getOutputText().slice(pathOffset)}`,
      );

      if (fs.existsSync(marker)) fs.unlinkSync(marker);
      const raceOffset = api.getOutputText().length;
      const restarting = vscode.commands.executeCommand('parser3-apus.restartServer');
      const markerSeen = await waitFor(() => fs.existsSync(marker), 5000);
      assert.ok(markerSeen, 'slow server started during restart');
      const opens = uris.map(async (uri) => {
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);
      });
      await Promise.all([restarting, ...opens]);
      const started = await waitFor(
        () => api.getOutputText().slice(raceOffset).includes('[info] language server started'),
        5000,
      );
      assert.ok(started, 'language server started after restart');
      await new Promise((resolve) => setTimeout(resolve, 700));
      const raceDelta = api.getOutputText().slice(raceOffset);
      assert.strictEqual(
        startCount(raceDelta),
        1,
        `expected one language server start, got:\n${raceDelta}`,
      );

    } finally {
      await config.update('server.enabled', undefined, vscode.ConfigurationTarget.Global);
      await config.update('server.path', undefined, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand('parser3-apus.restartServer');
    }
  });
});
