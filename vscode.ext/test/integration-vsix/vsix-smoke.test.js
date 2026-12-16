const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

const workspaceFixture = path.resolve(__dirname, '..', '..', 'fixtures', 'integration-workspace');

async function waitFor(predicate, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

suite('Parser3 APUS installed VSIX smoke', function () {
  this.timeout(30000);

  test('installed VSIX activates, opens .p and starts bundled server', async function () {
    const ext = vscode.extensions.getExtension('unhandled-exception.parser3-apus-code');
    assert.ok(ext, 'extension installed from VSIX');
    await ext.activate();
    const main = await vscode.workspace.openTextDocument(path.join(workspaceFixture, 'main.p'));
    await vscode.window.showTextDocument(main);
    assert.strictEqual(main.languageId, 'parser3');
    const libUri = vscode.Uri.file(fs.realpathSync(path.join(workspaceFixture, 'lib.p'))).toString();
    const resolved = await waitFor(async () => {
      const defs = await vscode.commands.executeCommand(
        'vscode.executeDefinitionProvider',
        main.uri,
        new vscode.Position(3, 2),
      );
      return Array.isArray(defs) && defs.some((loc) => loc.uri.toString() === libUri);
    });
    assert.ok(resolved, 'bundled server from VSIX resolved definition');
    const legend = await vscode.commands.executeCommand(
      'vscode.provideDocumentSemanticTokensLegend',
      main.uri,
    );
    assert.ok(legend && legend.tokenTypes.includes('comment'));
  });
});
