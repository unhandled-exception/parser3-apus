import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { offsetToPosition } from '@parser3-apus/parser';
import { afterEach, describe, expect, it } from 'vitest';
import { SymbolKind } from 'vscode-languageserver/node';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  DocumentManager,
  parseDiagnosticRuleSettings,
} from '../packages/server/src';

const root = path.resolve(__dirname, '..');
const serverBundle = path.join(root, 'packages', 'server', 'dist', 'parser3-apus-lsp.js');
const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-lsp-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const ALL_DIAGNOSTIC_RULES = Object.keys(DEFAULT_DIAGNOSTIC_RULES);

function onlyRule(rule: string, level = 'warning'): Record<string, string> {
  const rules: Record<string, string> = {};
  for (const id of ALL_DIAGNOSTIC_RULES) rules[id] = id === rule ? level : 'off';
  return rules;
}

interface LoggedMessage {
  kind: 'notification' | 'response' | 'request';
  method?: string;
  id?: number | string;
  params?: any;
}

class LspClient {
  private child: cp.ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, { method: string; resolve: (msg: any) => void }>();
  private notifications: any[] = [];
  private messageWaiters = new Set<() => void>();
  readonly messages: LoggedMessage[] = [];
  private readonly rejectRequests: (method: string) => { code: number; message: string } | undefined;

  constructor(rejectRequests: (method: string) => { code: number; message: string } | undefined = () => undefined) {
    this.rejectRequests = rejectRequests;
    this.child = cp.spawn(process.execPath, [serverBundle, '--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PARSER3_APUS_CONFIG_DIR: path.join(os.tmpdir(), 'p3-lsp-empty-config') },
    });
    this.child.stdout.on('data', (data: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, data]);
      this.processBuffer();
    });
    this.child.stderr.on('data', () => {
      // игнорируем stderr-логи сервера
    });
  }

  private processBuffer(): void {
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = this.buffer.slice(0, headerEnd).toString('utf8');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) return;
      const length = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (this.buffer.length < bodyStart + length) return;
      const body = this.buffer.slice(bodyStart, bodyStart + length).toString('utf8');
      this.buffer = this.buffer.slice(bodyStart + length);
      const msg = JSON.parse(body);
      if (typeof msg.method === 'string') {
        if (typeof msg.id === 'number' || typeof msg.id === 'string') {
          this.messages.push({
            kind: 'request',
            id: msg.id,
            method: msg.method,
            params: msg.params,
          });
          for (const waiter of [...this.messageWaiters]) waiter();
          const error = this.rejectRequests(msg.method);
          const payload = error
            ? JSON.stringify({ jsonrpc: '2.0', id: msg.id, error })
            : JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: msg.method === 'workspace/applyEdit' ? { applied: true } : null,
              });
          this.child.stdin.write(
            `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`,
          );
        } else {
          this.notifications.push(msg);
          this.messages.push({
            kind: 'notification',
            method: msg.method,
            params: msg.params,
          });
          for (const waiter of [...this.messageWaiters]) waiter();
        }
      } else if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const pending = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        this.messages.push({ kind: 'response', id: msg.id, method: pending.method });
        pending.resolve(msg);
      }
    }
  }

  startRequest(method: string, params: unknown): { id: number; response: Promise<any> } {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const message = `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`;
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 10000);
      this.pending.set(id, {
        method,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      this.child.stdin.write(message);
    });
    return { id, response };
  }

  request(method: string, params: unknown): Promise<any> {
    return this.startRequest(method, params).response;
  }

  cancelRequest(id: number): void {
    this.notify('$/cancelRequest', { id });
  }

  notify(method: string, params: unknown): void {
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params });
    this.child.stdin.write(`Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`);
  }

  notifyMany(messages: Array<[string, unknown]>): void {
    const chunk = messages
      .map(([method, params]) => {
        const payload = JSON.stringify({ jsonrpc: '2.0', method, params });
        return `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`;
      })
      .join('');
    this.child.stdin.write(chunk);
  }

  private async waitForMessage<T>(
    find: () => T | undefined,
    label: string,
    timeout: number,
  ): Promise<T> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const found = find();
      if (found !== undefined) return found;
      if (Date.now() > deadline) {
        throw new Error(`timeout waiting for ${label}`);
      }
      await new Promise<void>((resolve, reject) => {
        let timer: NodeJS.Timeout | undefined;
        const waiter = (): void => {
          if (timer) clearTimeout(timer);
          this.messageWaiters.delete(waiter);
          resolve();
        };
        timer = setTimeout(() => {
          this.messageWaiters.delete(waiter);
          reject(new Error(`timeout waiting for ${label}`));
        }, Math.max(1, deadline - Date.now()));
        this.messageWaiters.add(waiter);
      });
    }
  }

  async waitForNotification(
    method: string,
    predicate: (params: any) => boolean = () => true,
    timeout = 4000,
  ): Promise<any> {
    return this.waitForMessage(
      () =>
        this.notifications.find((msg) => msg.method === method && predicate(msg.params))
          ?.params,
      `notification ${method}`,
      timeout,
    );
  }

  async waitForRequest(
    method: string,
    timeout = 4000,
  ): Promise<LoggedMessage> {
    return this.waitForMessage(
      () => this.messages.find((msg) => msg.kind === 'request' && msg.method === method),
      `request ${method}`,
      timeout,
    );
  }

  notificationCount(method: string, uri?: string): number {
    return this.notifications.filter(
      (msg) =>
        msg.method === method &&
        (uri === undefined || msg.params?.uri === uri),
    ).length;
  }

  latestDiagnostics(uri: string): any[] | undefined {
    for (let i = this.notifications.length - 1; i >= 0; i--) {
      const msg = this.notifications[i];
      if (msg.method === 'textDocument/publishDiagnostics' && msg.params?.uri === uri) {
        return msg.params.diagnostics;
      }
    }
    return undefined;
  }

  async waitForDiagnostics(
    uri: string,
    predicate: (diagnostics: any[]) => boolean = () => true,
    timeout = 4000,
  ): Promise<any[]> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const diagnostics = this.latestDiagnostics(uri);
      if (diagnostics && predicate(diagnostics)) return diagnostics;
      if (Date.now() > deadline) {
        throw new Error(
          `timeout waiting for diagnostics ${uri}: ${JSON.stringify(diagnostics)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  private waitForExit(): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.child.kill();
        resolve();
      }, 1000);
      this.child.on('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      setTimeout(() => {
        if (!this.child.killed) this.child.kill();
      }, 500);
    });
  }

  async closeAfterExit(): Promise<void> {
    await this.waitForExit();
  }

  async close(): Promise<void> {
    try {
      await this.request('shutdown', null);
      this.notify('exit', null);
    } catch {
      // игнорируем
    }
    await this.waitForExit();
  }
}

describe('LSP server over stdio', () => {
  it('provides signature help over LSP for incomplete calls and regexp arguments', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'sig.p');
    const text = [
      '@CLASS',
      'SigDemo',
      '',
      '@OPTIONS',
      'locals',
      '',
      '@collect[aKey;aValue]',
      '## Собирает значения.',
      '  $result[]',
      '',
      '@static:build[aItem;aOptions]',
      '## Создаёт объект.',
      '  $result[]',
      '',
      '@create[aOptions]',
      '  $result[]',
      '',
      '@run[]',
      '  ^self.collect[first;',
      '  ^self.collect[',
      '  ^self.collect[a^;b;',
      '  ^SigDemo:build[item][$.opts]',
      '  ^SigDemo::create[',
      '  ^if(condition',
      '  ^apus/crypto:aesEncrypt[data;',
      '  ^string.match[pattern;',
      '  ^if("hello ;" eq x){}',
      '  ^process{^self.collect[first;}',
      '',
      '# ^self.collect[',
      '',
    ].join('\n');
    fs.writeFileSync(file, text);
    fs.writeFileSync(
      path.join(dir, 'sig_partial.p'),
      [
        '@CLASS',
        'SigDemo',
        '',
        '@OPTIONS',
        'partial',
        '',
        '@collect[aKey;aValue;aExtra]',
        '  $result[]',
        '',
      ].join('\n'),
    );
    const uri = pathToFileURL(fs.realpathSync(file)).href;
    const positionAt = (needle: string, delta: number) => {
      const index = text.indexOf(needle);
      expect(index).toBeGreaterThanOrEqual(0);
      return offsetToPosition(text, index + delta);
    };
    const client = new LspClient();
    try {
      const init = await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      expect(init.result.capabilities.signatureHelpProvider).toEqual({
        triggerCharacters: ['[', '(', ';'],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      await client.waitForDiagnostics(uri, (diagnostics) => Array.isArray(diagnostics));

      const ask = (needle: string, delta: number) =>
        client.request('textDocument/signatureHelp', {
          textDocument: { uri },
          position: positionAt(needle, delta),
        });

      const first = await ask('^self.collect[first;', '^self.collect[first;'.length);
      expect(first.result.activeParameter).toBe(1);
      expect(first.result.signatures.map((s: { label: string }) => s.label)).toEqual([
        '@collect[aKey;aValue]',
        '@collect[aKey;aValue;aExtra]',
      ]);
      expect(first.result.signatures[0].documentation).toContain('Собирает значения.');

      const empty = await ask('^self.collect[', '^self.collect['.length);
      expect(empty.result.activeParameter).toBe(0);
      expect(empty.result.signatures[0].label).toBe('@collect[aKey;aValue]');

      const regex = await ask('^self.collect[a^;b;', '^self.collect[a^;b;'.length);
      expect(regex.result.activeParameter).toBe(1);

      const staticCall = await ask('^SigDemo:build[item][$.opts]', '^SigDemo:build[item]['.length);
      expect(staticCall.result.activeParameter).toBe(1);
      expect(staticCall.result.signatures[0].label).toBe('@static:build[aItem;aOptions]');

      const constructor = await ask('^SigDemo::create[', '^SigDemo::create['.length);
      expect(constructor.result.activeParameter).toBe(0);
      expect(constructor.result.signatures[0].label).toBe('@create[aOptions]');

      const mainIf = await ask('^if(condition', '^if('.length);
      expect(mainIf.result.signatures[0].label).toBe('^if(condition){then}{else}');
      expect(mainIf.result.activeParameter).toBe(0);

      const aes = await ask('^apus/crypto:aesEncrypt[data;', '^apus/crypto:aesEncrypt[data;'.length);
      expect(aes.result.activeParameter).toBe(1);
      expect(aes.result.signatures[0].label).toContain('aesEncrypt');

      const stringMatch = await ask('^string.match[pattern;', '^string.match[pattern;'.length);
      expect(stringMatch.result.activeParameter).toBe(1);

      const inString = await ask('^if("hello ;" eq x){}', '^if("hello'.length);
      expect(inString.result).toBeNull();

      const inDynamic = await ask(
        '^process{^self.collect[first;}',
        '^process{^self.collect['.length,
      );
      expect(inDynamic.result).toBeNull();

      const outside = await client.request('textDocument/signatureHelp', {
        textDocument: { uri },
        position: { line: 8, character: 4 },
      });
      expect(outside.result).toBeNull();
    } finally {
      await client.close();
    }
  });

  it('ignores a rejected workspace/semanticTokens/refresh request during startup', async () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'main.p'), '@main[]\n');
    const client = new LspClient((method) =>
      method === 'workspace/semanticTokens/refresh'
        ? { code: -32601, message: `Unhandled method ${method}` }
        : undefined,
    );
    try {
      const init = await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      expect(init.result.capabilities.semanticTokensProvider.full).toBe(true);
      client.notify('initialized', {});
      await client.waitForRequest('workspace/semanticTokens/refresh');
      const shutdown = await client.request('shutdown', null);
      expect(shutdown.result).toBeNull();
    } finally {
      await client.close();
    }
  });

  it('initializes, opens documents, returns definition/references and semanticTokens', async () => {
    const dir = tmpDir();
    fs.writeFileSync(
      path.join(dir, 'lib.p'),
      '@CLASS\nLib\n@run[a]\n$v[^hash::create[]]\n',
    );
    const mainFile = path.join(dir, 'main.p');
    const mainText = '@USE\nlib.p\n@main[]\n^Lib:run[1]\n^apus/crypto:genKey[]\n^void:sql{select 1}\n';
    const documentText = `${mainText}# ^\n"$"\n@CLASS\nVarClass\n@OPTIONS\nlocals\n@run[]\n  $lTest[1]\n  $\n`;
    fs.writeFileSync(mainFile, documentText);
    const uri = pathToFileURL(mainFile).href;
    const client = new LspClient();
    try {
      const init = await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      expect(init.result.capabilities.definitionProvider).toBe(true);
      expect(init.result.capabilities.referencesProvider).toBe(true);
      expect(init.result.capabilities.documentHighlightProvider).toBe(true);
      expect(init.result.capabilities.hoverProvider).toBe(true);
      expect(init.result.capabilities.completionProvider).toEqual({
        triggerCharacters: ['^', '$', '.', ':', '@', '#'],
      });
      expect(init.result.capabilities.signatureHelpProvider).toEqual({
        triggerCharacters: ['[', '(', ';'],
      });
      expect(init.result.capabilities.renameProvider).toEqual({ prepareProvider: true });
      expect(init.result.capabilities.codeActionProvider).toBeTruthy();
      expect(init.result.capabilities.documentLinkProvider).toBeTruthy();
      expect(init.result.capabilities.workspaceSymbolProvider).toBe(true);
      expect(init.result.capabilities.semanticTokensProvider.full).toBe(true);
      expect(init.result.capabilities.semanticTokensProvider.legend.tokenTypes).toContain('class');
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text: documentText },
      });
      const def = await client.request('textDocument/definition', {
        textDocument: { uri },
        position: { line: 3, character: 2 },
      });
      expect(Array.isArray(def.result)).toBe(true);
      expect(def.result.length).toBeGreaterThan(0);
      const targetUri = pathToFileURL(fs.realpathSync(path.join(dir, 'lib.p'))).href;
      expect(def.result.some((loc: { uri: string }) => loc.uri === targetUri)).toBe(true);

      const classHover = await client.request('textDocument/hover', {
        textDocument: { uri },
        position: { line: 3, character: 2 },
      });
      expect(classHover.result.contents.value).toContain('@CLASS Lib');
      const hover = await client.request('textDocument/hover', {
        textDocument: { uri },
        position: { line: 3, character: 6 },
      });
      expect(hover.result.contents.value).toContain('@run[a]');
      expect(hover.result.contents.value).toContain('Класс: Lib');

      const catalogDef = await client.request('textDocument/definition', {
        textDocument: { uri },
        position: { line: 4, character: 2 },
      });
      expect(catalogDef.result).toEqual([]);

      const completion = await client.request('textDocument/completion', {
        textDocument: { uri },
        position: { line: 3, character: 1 },
      });
      expect(
        completion.result.map((item: { label: string }) => item.label),
      ).toEqual(expect.arrayContaining(['if', 'use']));
      const staticCompletion = await client.request('textDocument/completion', {
        textDocument: { uri },
        position: { line: 4, character: '^apus/crypto:'.length },
      });
      expect(
        staticCompletion.result.map((item: { label: string }) => item.label),
      ).toEqual(expect.arrayContaining(['genKey', 'aesEncrypt']));
      const manualCompletion = await client.request('textDocument/completion', {
        textDocument: { uri },
        position: { line: 3, character: 1 },
        context: { triggerKind: 1 },
      });
      expect(
        manualCompletion.result.map((item: { label: string }) => item.label),
      ).toEqual(expect.arrayContaining(['if', 'use']));
      const filteredCompletion = await client.request('textDocument/completion', {
        textDocument: { uri },
        position: { line: 6, character: 3 },
        context: { triggerKind: 2, triggerCharacter: '^' },
      });
      expect(filteredCompletion.result).toEqual([]);
      const directiveCompletion = await client.request('textDocument/completion', {
        textDocument: { uri },
        position: { line: 0, character: 1 },
        context: { triggerKind: 2, triggerCharacter: '@' },
      });
      expect(
        directiveCompletion.result.map((item: { label: string }) => item.label),
      ).toEqual(expect.arrayContaining(['CLASS', 'USE']));
      const variableCompletion = await client.request('textDocument/completion', {
        textDocument: { uri },
        position: { line: 14, character: 3 },
        context: { triggerKind: 2, triggerCharacter: '$' },
      });
      expect(
        variableCompletion.result.map((item: { label: string }) => item.label),
      ).toContain('lTest');
      const refs = await client.request('textDocument/references', {
        textDocument: { uri },
        position: { line: 4, character: 2 },
        context: { includeDeclaration: true },
      });
      expect(refs.result.length).toBeGreaterThan(0);
      expect(refs.result.every((loc: { uri: string }) => loc.uri === uri)).toBe(true);

      const documentLinks = await client.request('textDocument/documentLink', {
        textDocument: { uri },
      });
      expect(documentLinks.result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            target: targetUri,
            range: {
              start: { line: 1, character: 0 },
              end: { line: 1, character: 5 },
            },
          }),
        ]),
      );

      const targetUriForSymbols = pathToFileURL(fs.realpathSync(path.join(dir, 'lib.p'))).href;
      const workspaceSymbols = await client.request('workspace/symbol', { query: 'run' });
      expect(workspaceSymbols.result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'run',
            kind: SymbolKind.Method,
            containerName: 'Lib',
            location: expect.objectContaining({ uri: targetUriForSymbols }),
          }),
        ]),
      );
      const classSymbols = await client.request('workspace/symbol', { query: 'Lib' });
      expect(classSymbols.result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Lib', kind: SymbolKind.Class }),
        ]),
      );

      const highlights = await client.request('textDocument/documentHighlight', {
        textDocument: { uri },
        position: { line: 3, character: 6 },
      });
      expect(highlights.result).toHaveLength(1);
      expect(highlights.result[0].range).toEqual({
        start: { line: 3, character: 5 },
        end: { line: 3, character: 8 },
      });

      const sem = await client.request('textDocument/semanticTokens/full', {
        textDocument: { uri },
      });
      expect(Array.isArray(sem.result.data)).toBe(true);
      expect(sem.result.data.length).toBeGreaterThan(0);

      // Инкрементальное изменение применяется, и запросы видят новый текст.
      client.notify('textDocument/didChange', {
        textDocument: { uri, version: 2 },
        contentChanges: [
          {
            range: { start: { line: 3, character: 9 }, end: { line: 3, character: 10 } },
            text: '2',
          },
        ],
      });
      const defAfter = await client.request('textDocument/definition', {
        textDocument: { uri },
        position: { line: 3, character: 2 },
      });
      expect(defAfter.result.length).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });

  it('initializes workspace with repeated self-referential arithmetic writes', async () => {
    const dir = tmpDir();
    const writes = Array.from({ length: 40 }, (_, i) => `$x($x+${i + 2})`).join('; ');
    fs.writeFileSync(
      path.join(dir, 'heavy.p'),
      `@CLASS\nBench\n@m[a;b]\n$x($a+1); ${writes}; $y[value]; ^if($x>0){$y}else{$b}\n`,
    );
    const client = new LspClient();
    try {
      const init = await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      expect(init.result.capabilities.workspaceSymbolProvider).toBe(true);
      const symbols = await client.request('workspace/symbol', { query: '' });
      expect(symbols.result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Bench', kind: SymbolKind.Class }),
          expect.objectContaining({ name: 'm', kind: SymbolKind.Method }),
        ]),
      );
    } finally {
      await client.close();
    }
  });

  it('initializes workspace with a long chain of true variable aliases', async () => {
    const dir = tmpDir();
    const aliases = Array.from({ length: 35 }, () => '$x[$x]').join('; ');
    const filePath = path.join(dir, 'aliases.p');
    const text = `@CLASS\nItem\n@m[]\n$base[^Item::create[]]; $x[$base]; ${aliases}; $z[$x]; $result[$z]\n`;
    fs.writeFileSync(filePath, text);
    const uri = pathToFileURL(filePath).href;
    const line = text.split('\n')[3]!;
    const zChar = line.lastIndexOf('$z') + 1;
    const client = new LspClient();
    try {
      const init = await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      expect(init.result.capabilities.hoverProvider).toBe(true);
      await client.request('workspace/symbol', { query: '' });
      const hover = await client.request('textDocument/hover', {
        textDocument: { uri },
        position: { line: 3, character: zChar },
      });
      expect(hover.result.contents.value).toContain('Тип: Item');
    } finally {
      await client.close();
    }
  });

  it('links assignModule classDef and resolves PF2 module navigation over LSP', async () => {
    const dir = tmpDir();
    fs.cpSync(path.join(root, 'fixtures', 'navigation', 'f18'), dir, { recursive: true });
    const coreFile = path.join(dir, 'core.p');
    const coreText = fs.readFileSync(coreFile, 'utf8');
    const coreUri = pathToFileURL(coreFile).href;
    const manCompsUri = pathToFileURL(
      fs.realpathSync(path.join(dir, 'models', 'profile', 'man_comps.p')),
    ).href;
    const lines = coreText.split('\n');
    const runLine = lines.findIndex((line) => line.includes('^self.mc.get'));
    const mcChar = lines[runLine]!.indexOf('mc') + 1;
    const classDefText = 'models/profile/man_comps.p@aqlProfileCoreManComps';
    const classDefStart = coreText.indexOf(classDefText);
    const startLine = coreText.slice(0, classDefStart).split('\n').length - 1;
    const startChar = classDefStart - coreText.lastIndexOf('\n', classDefStart - 1) - 1;

    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: coreUri, languageId: 'parser3', version: 1, text: coreText },
      });

      const links = await client.request('textDocument/documentLink', {
        textDocument: { uri: coreUri },
      });
      expect(links.result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            target: manCompsUri,
            range: {
              start: { line: startLine, character: startChar },
              end: { line: startLine, character: startChar + classDefText.length },
            },
          }),
        ]),
      );

      const def = await client.request('textDocument/definition', {
        textDocument: { uri: coreUri },
        position: { line: runLine, character: mcChar },
      });
      expect(def.result.some((loc: { uri: string }) => loc.uri === manCompsUri)).toBe(true);
      expect(def.result.some((loc: { uri: string }) => loc.uri === coreUri)).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('resolves classDef literals outside assignModule over LSP', async () => {
    const dir = tmpDir();
    fs.cpSync(path.join(root, 'fixtures', 'navigation', 'f34'), dir, { recursive: true });
    const pageFile = path.join(dir, 'page.p');
    const pageText = fs.readFileSync(pageFile, 'utf8');
    const pageUri = pathToFileURL(pageFile).href;
    const accountsFile = path.join(dir, 'models', 'profile', 'accounts.p');
    const accountsUri = pathToFileURL(fs.realpathSync(accountsFile)).href;
    const accountsText = fs.readFileSync(accountsFile, 'utf8');
    const positionOfOffset = (text: string, index: number) => {
      const before = text.slice(0, index).split('\n');
      return { line: before.length - 1, character: before[before.length - 1]!.length };
    };
    const literal = 'models/profile/accounts.p@aqlProfileCompanyAccounts';
    const ctorLiteral = `${literal}::create`;
    const literalStart = pageText.indexOf(literal);
    const ctorStart = pageText.indexOf(ctorLiteral);
    const accountsClassNameStart = accountsText.indexOf('aqlProfileCompanyAccounts');

    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: pageUri, languageId: 'parser3', version: 1, text: pageText },
      });
      await client.request('workspace/symbol', { query: '' });

      const links = await client.request('textDocument/documentLink', {
        textDocument: { uri: pageUri },
      });
      expect(links.result).toHaveLength(14);
      expect(links.result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            target: accountsUri,
            range: {
              start: positionOfOffset(pageText, ctorStart),
              end: positionOfOffset(pageText, ctorStart + ctorLiteral.length),
            },
          }),
        ]),
      );

      const pathDef = await client.request('textDocument/definition', {
        textDocument: { uri: pageUri },
        position: positionOfOffset(pageText, literalStart + 1),
      });
      expect(pathDef.result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            uri: accountsUri,
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 0 },
            },
          }),
        ]),
      );
      const classDef = await client.request('textDocument/definition', {
        textDocument: { uri: pageUri },
        position: positionOfOffset(pageText, literalStart + literal.indexOf('@') + 1),
      });
      expect(classDef.result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            uri: accountsUri,
            range: expect.objectContaining({
              start: positionOfOffset(accountsText, accountsClassNameStart),
            }),
          }),
        ]),
      );
      const ctorDef = await client.request('textDocument/definition', {
        textDocument: { uri: pageUri },
        position: positionOfOffset(pageText, ctorStart + ctorLiteral.indexOf('create') + 1),
      });
      expect(ctorDef.result).toEqual([]);

      const hover = await client.request('textDocument/hover', {
        textDocument: { uri: pageUri },
        position: positionOfOffset(pageText, literalStart + literal.indexOf('@') + 1),
      });
      expect(hover.result.contents.value).toContain('Класс: aqlProfileCompanyAccounts');
      expect(hover.result.contents.value).toContain(`Файл: ${fs.realpathSync(accountsFile)}`);

      const refs = await client.request('textDocument/references', {
        textDocument: { uri: accountsUri },
        position: positionOfOffset(accountsText, accountsClassNameStart + 1),
        context: { includeDeclaration: true },
      });
      expect(refs.result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            uri: pageUri,
            range: expect.objectContaining({
              start: positionOfOffset(pageText, literalStart + literal.indexOf('@') + 1),
            }),
          }),
        ]),
      );

      const renamed = await client.request('textDocument/rename', {
        textDocument: { uri: pageUri },
        position: positionOfOffset(pageText, literalStart + literal.indexOf('@') + 1),
        newName: 'AqlProfileRenamed',
      });
      expect(
        renamed.result.changes[accountsUri].some(
          (edit: { newText: string }) => edit.newText === 'AqlProfileRenamed',
        ),
      ).toBe(true);
      expect(
        renamed.result.changes[pageUri].filter(
          (edit: { newText: string }) => edit.newText === 'AqlProfileRenamed',
        ),
      ).toHaveLength(4);
    } finally {
      await client.close();
    }
  });

  it('resolves PF2 core/property chains and GET_/addFields over multi-root LSP', async () => {
    const dir20 = tmpDir();
    const dir21 = tmpDir();
    const dir22 = tmpDir();
    const dir23 = tmpDir();
    const dir24 = tmpDir();
    fs.cpSync(path.join(root, 'fixtures', 'navigation', 'f20'), dir20, { recursive: true });
    fs.cpSync(path.join(root, 'fixtures', 'navigation', 'f21'), dir21, { recursive: true });
    fs.cpSync(path.join(root, 'fixtures', 'navigation', 'f22'), dir22, { recursive: true });
    fs.cpSync(path.join(root, 'fixtures', 'navigation', 'f23'), dir23, { recursive: true });
    fs.cpSync(path.join(root, 'fixtures', 'navigation', 'f24'), dir24, { recursive: true });
    const service24 = path.join(dir24, 'hash_service.p');
    const service24Text = fs.readFileSync(service24, 'utf8');
    const service24Uri = pathToFileURL(service24).href;
    const exempts23 = path.join(dir23, 'models', 'profile', 'exempts.p');
    const exempts23Text = fs.readFileSync(exempts23, 'utf8');
    const exempts23Uri = pathToFileURL(exempts23).href;
    const connection23Uri = pathToFileURL(
      fs.realpathSync(path.join(dir23, 'models', 'sql', 'connection.p')),
    ).href;
    const docs22 = path.join(dir22, 'models', 'profile', 'docs.p');
    const docs22Text = fs.readFileSync(docs22, 'utf8');
    const docs22Uri = pathToFileURL(docs22).href;
    const bills22Uri = pathToFileURL(
      fs.realpathSync(path.join(dir22, 'models', 'profile', 'bills.p')),
    ).href;
    const accounts22Uri = pathToFileURL(
      fs.realpathSync(path.join(dir22, 'models', 'profile', 'accounts.p')),
    ).href;
    const structs22Uri = pathToFileURL(
      fs.realpathSync(path.join(dir22, 'models', 'profile', 'structs.p')),
    ).href;
    const accounts20 = path.join(dir20, 'models', 'profile', 'accounts.p');
    const accounts20Text = fs.readFileSync(accounts20, 'utf8');
    const accounts20Uri = pathToFileURL(accounts20).href;
    const core20Uri = pathToFileURL(fs.realpathSync(path.join(dir20, 'models', 'profile', 'core.p'))).href;
    const accounts21 = path.join(dir21, 'models', 'profile', 'accounts.p');
    const accounts21Text = fs.readFileSync(accounts21, 'utf8');
    const accounts21Uri = pathToFileURL(accounts21).href;
    const structs21Uri = pathToFileURL(
      fs.realpathSync(path.join(dir21, 'models', 'profile', 'structs.p')),
    ).href;
    const positionOf = (text: string, needle: string, delta = 0) => {
      const index = text.indexOf(needle) + delta;
      const before = text.slice(0, index).split('\n');
      return { line: before.length - 1, character: before[before.length - 1]!.length };
    };
    const chainNeedle = '$aOptions.core.tables.services_accounts';
    const teLine = accounts21Text.split('\n').findIndex((line) => line.trim() === '$self.TE');
    const teChar = accounts21Text.split('\n')[teLine]!.indexOf('TE') + 1;
    const outdatedLine = accounts21Text
      .split('\n')
      .findIndex((line) => line.trim() === '$self.isOutdated');
    const outdatedChar =
      accounts21Text.split('\n')[outdatedLine]!.indexOf('isOutdated') + 1;
    const keyLine = accounts21Text
      .split('\n')
      .findIndex((line) => line.includes('$.isOutdated[$.dbField'));
    const keyChar = accounts21Text.split('\n')[keyLine]!.indexOf('isOutdated');

    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [
          { uri: pathToFileURL(dir20).href, name: 'f20' },
          { uri: pathToFileURL(dir21).href, name: 'f21' },
          { uri: pathToFileURL(dir22).href, name: 'f22' },
          { uri: pathToFileURL(dir23).href, name: 'f23' },
          { uri: pathToFileURL(dir24).href, name: 'f24' },
        ],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: accounts20Uri, languageId: 'parser3', version: 1, text: accounts20Text },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: accounts21Uri, languageId: 'parser3', version: 1, text: accounts21Text },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: docs22Uri, languageId: 'parser3', version: 1, text: docs22Text },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: exempts23Uri, languageId: 'parser3', version: 1, text: exempts23Text },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: service24Uri, languageId: 'parser3', version: 1, text: service24Text },
      });

      const tablesDef = await client.request('textDocument/definition', {
        textDocument: { uri: accounts20Uri },
        position: positionOf(accounts20Text, chainNeedle, '$aOptions.core.'.length),
      });
      expect(tablesDef.result.map((loc: { uri: string; range: { start: { line: number } } }) => [
        loc.uri,
        loc.range.start.line,
      ])).toEqual([[core20Uri, 14]]);
      const keyDef = await client.request('textDocument/definition', {
        textDocument: { uri: accounts20Uri },
        position: positionOf(accounts20Text, chainNeedle, '$aOptions.core.tables.'.length),
      });
      expect(keyDef.result.map((loc: { uri: string; range: { start: { line: number; character: number } } }) => [
        loc.uri,
        loc.range.start.line,
        loc.range.start.character,
      ])).toEqual([[core20Uri, 15, 6]]);
      const coreDef = await client.request('textDocument/definition', {
        textDocument: { uri: accounts20Uri },
        position: positionOf(accounts20Text, chainNeedle, '$aOptions.'.length),
      });
      expect(coreDef.result.map((loc: { uri: string; range: { start: { line: number } } }) => [
        loc.uri,
        loc.range.start.line,
      ])).toEqual([[core20Uri, 3]]);

      const teDef = await client.request('textDocument/definition', {
        textDocument: { uri: accounts21Uri },
        position: { line: teLine, character: teChar },
      });
      expect(teDef.result.map((loc: { uri: string; range: { start: { line: number } } }) => [
        loc.uri,
        loc.range.start.line,
      ])).toEqual([[structs21Uri, 3]]);
      const fieldDef = await client.request('textDocument/definition', {
        textDocument: { uri: accounts21Uri },
        position: { line: outdatedLine, character: outdatedChar },
      });
      expect(fieldDef.result.map((loc: { uri: string; range: { start: { line: number; character: number } } }) => [
        loc.uri,
        loc.range.start.line,
        loc.range.start.character,
      ])).toEqual([[accounts21Uri, 12, 6]]);
      const keyUsages = await client.request('textDocument/definition', {
        textDocument: { uri: accounts21Uri },
        position: { line: keyLine, character: keyChar },
      });
      expect(keyUsages.result.map((loc: { range: { start: { line: number } } }) => loc.range.start.line)).toEqual([
        20, 28,
      ]);

      const aliasTeDef = await client.request('textDocument/definition', {
        textDocument: { uri: docs22Uri },
        position: positionOf(docs22Text, '$cb.TE', '$cb.'.length),
      });
      expect(aliasTeDef.result.map((loc: { uri: string; range: { start: { line: number } } }) => [
        loc.uri,
        loc.range.start.line,
      ])).toEqual([[structs22Uri, 3]]);
      const aliasFieldDef = await client.request('textDocument/definition', {
        textDocument: { uri: docs22Uri },
        position: positionOf(docs22Text, '$cb.accountID', '$cb.'.length),
      });
      expect(aliasFieldDef.result.map((loc: { uri: string; range: { start: { line: number } } }) => [
        loc.uri,
        loc.range.start.line,
      ])).toEqual([[bills22Uri, 21]]);
      const aliasClassDef = await client.request('textDocument/definition', {
        textDocument: { uri: docs22Uri },
        position: positionOf(docs22Text, 'select $cb.period', 'select $'.length),
      });
      expect(aliasClassDef.result.map((loc: { uri: string; range: { start: { line: number } } }) => [
        loc.uri,
        loc.range.start.line,
      ])).toEqual([[bills22Uri, 12]]);
      const moduleFieldDef = await client.request('textDocument/definition', {
        textDocument: { uri: docs22Uri },
        position: positionOf(docs22Text, '$b[$core.accounts.balances]', '$b[$core.accounts.'.length),
      });
      expect(moduleFieldDef.result.map((loc: { uri: string; range: { start: { line: number } } }) => [
        loc.uri,
        loc.range.start.line,
      ])).toEqual([
        [accounts22Uri, 9],
        [bills22Uri, 12],
      ]);

      const csqlDef = await client.request('textDocument/definition', {
        textDocument: { uri: exempts23Uri },
        position: positionOf(exempts23Text, '^CSQL.int', 1),
      });
      expect(csqlDef.result.map((loc: { uri: string; range: { start: { line: number } } }) => [
        loc.uri,
        loc.range.start.line,
      ])).toEqual([[connection23Uri, 1]]);
      const intDef = await client.request('textDocument/definition', {
        textDocument: { uri: exempts23Uri },
        position: positionOf(exempts23Text, '^CSQL.int', '^CSQL.'.length),
      });
      expect(intDef.result.map((loc: { uri: string; range: { start: { line: number } } }) => [
        loc.uri,
        loc.range.start.line,
      ])).toEqual([[connection23Uri, 3]]);

      const foreachFieldHover = await client.request('textDocument/hover', {
        textDocument: { uri: service24Uri },
        position: positionOf(service24Text, '$v.post', '$v.'.length),
      });
      expect(foreachFieldHover.result.contents.value).toContain('$.post');
      expect(foreachFieldHover.result.contents.value).toContain('Область: ключ hash');
      const methodHover = await client.request('textDocument/hover', {
        textDocument: { uri: service24Uri },
        position: positionOf(service24Text, '@documented[aParam]', 2),
      });
      expect(methodHover.result.contents.value).toContain('Документированный метод');
      expect(methodHover.result.contents.value).toContain('@documented[aParam]');
    } finally {
      await client.close();
    }
  });

  it('provides prepareRename, rename and quick-fix code actions over LSP', async () => {
    const dir = tmpDir();
    fs.cpSync(path.join(root, 'fixtures', 'navigation', 'f25'), dir, { recursive: true });
    const baseFile = path.join(dir, 'models', 'profile', 'base.p');
    const childFile = path.join(dir, 'models', 'profile', 'child.p');
    const useUserFile = path.join(dir, 'use_user.p');
    const baseText = fs.readFileSync(baseFile, 'utf8');
    const childText = fs.readFileSync(childFile, 'utf8');
    const useUserText = fs.readFileSync(useUserFile, 'utf8');
    const baseUri = pathToFileURL(baseFile).href;
    const childUri = pathToFileURL(childFile).href;
    const useUserUri = pathToFileURL(useUserFile).href;
    const positionOf = (text: string, needle: string, delta = 0) => {
      const index = text.indexOf(needle) + delta;
      const before = text.slice(0, index).split('\n');
      return { line: before.length - 1, character: before[before.length - 1]!.length };
    };
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      for (const [uri, text] of [
        [baseUri, baseText],
        [childUri, childText],
        [useUserUri, useUserText],
      ] as const) {
        client.notify('textDocument/didOpen', {
          textDocument: { uri, languageId: 'parser3', version: 1, text },
        });
      }

      const prepared = await client.request('textDocument/prepareRename', {
        textDocument: { uri: baseUri },
        position: positionOf(baseText, '$localVar', 1),
      });
      expect(prepared.result.placeholder).toBe('localVar');

      const renamed = await client.request('textDocument/rename', {
        textDocument: { uri: baseUri },
        position: positionOf(baseText, '$oldParam', 1),
        newName: 'freshParam',
      });
      expect(renamed.result.changes[baseUri].length).toBeGreaterThanOrEqual(2);
      expect(
        renamed.result.changes[baseUri].some(
          (edit: { newText: string }) => edit.newText === 'freshParam',
        ),
      ).toBe(true);

      const conflict = await client.request('textDocument/rename', {
        textDocument: { uri: baseUri },
        position: positionOf(baseText, '$localVar', 1),
        newName: 'oldParam',
      });
      expect(conflict.error.message).toContain('Имя уже занято');

      const getActions = await client.request('textDocument/codeAction', {
        textDocument: { uri: childUri },
        range: {
          start: positionOf(childText, '$self.missingProp', '$self.'.length),
          end: positionOf(childText, '$self.missingProp', '$self.'.length),
        },
        context: { diagnostics: [] },
      });
      const getAction = getActions.result.find(
        (action: { title: string }) => action.title === 'Создать @GET_missingProp[]',
      );
      expect(getAction).toBeDefined();
      expect(getAction.edit.changes[childUri][0].newText).toContain('@GET_missingProp[]');

      const useActions = await client.request('textDocument/codeAction', {
        textDocument: { uri: useUserUri },
        range: {
          start: positionOf(useUserText, '^ChildModel:work', 1),
          end: positionOf(useUserText, '^ChildModel:work', 1),
        },
        context: { diagnostics: [] },
      });
      expect(
        useActions.result.some((action: { title: string }) =>
          action.title.startsWith('Добавить @USE (models/profile/child.p)'),
        ),
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('closes an external document and restores disk state for navigation, symbols and diagnostics', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const vendor = path.join(parent, 'vendor', 'lib');
    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'site'), { recursive: true });
    fs.mkdirSync(vendor, { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        project: {
          documentRoot: 'site',
          classPathRoots: ['/../../vendor'],
          include: [],
          exclude: [],
        },
      }),
    );
    const page = path.join(dir, 'site', 'page.p');
    const pageText = '@USE\nlib/vendor_foo.p\n@main[]\n^VendorFoo:diskMethod[]\n';
    fs.writeFileSync(page, pageText);
    const external = path.join(vendor, 'vendor_foo.p');
    const diskText = '@CLASS\nVendorFoo\n@diskMethod[]\n  $result[disk]\n';
    fs.writeFileSync(external, diskText);
    const pageUri = pathToFileURL(page).href;
    const externalUri = pathToFileURL(fs.realpathSync(external)).href;
    const unsavedText = [
      '@CLASS',
      'VendorUnsaved',
      '@OPTIONS',
      'locals',
      '@unsavedMethod[]',
      '  $result[$missing]',
      '',
    ].join('\n');
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('undefined-local') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: pageUri, languageId: 'parser3', version: 1, text: pageText },
      });
      client.notify('textDocument/didOpen', {
        textDocument: {
          uri: externalUri,
          languageId: 'parser3',
          version: 1,
          text: unsavedText,
        },
      });
      await client.waitForDiagnostics(externalUri, (items) =>
        items.some((item: any) => item.code === 'undefined-local'),
      );
      let openSymbols: any[] = [];
      for (let i = 0; i < 50; i++) {
        const response = await client.request('workspace/symbol', { query: 'unsavedMethod' });
        openSymbols = Array.isArray(response.result) ? response.result : [];
        if (openSymbols.length > 0) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(openSymbols.length).toBeGreaterThan(0);

      client.notify('textDocument/didClose', { textDocument: { uri: externalUri } });
      let restored = false;
      for (let i = 0; i < 50; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const unsavedSymbols = await client.request('workspace/symbol', {
          query: 'unsavedMethod',
        });
        const definition = await client.request('textDocument/definition', {
          textDocument: { uri: pageUri },
          position: offsetToPosition(pageText, pageText.indexOf('diskMethod') + 1),
        });
        if (
          Array.isArray(unsavedSymbols.result) &&
          unsavedSymbols.result.length === 0 &&
          Array.isArray(definition.result) &&
          definition.result.some((loc: { uri: string }) => loc.uri === externalUri)
        ) {
          restored = true;
          break;
        }
      }
      expect(restored).toBe(true);
      const hover = await client.request('textDocument/hover', {
        textDocument: { uri: pageUri },
        position: offsetToPosition(pageText, pageText.indexOf('diskMethod') + 1),
      });
      expect(hover.result).not.toBeNull();
      expect(JSON.stringify(hover.result)).not.toContain('unsaved');
      const lint = await client.request('parser3-apus/lintFile', { uri: externalUri });
      expect(lint.result?.diagnostics ?? []).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'undefined-local' }),
        ]),
      );
    } finally {
      await client.close();
    }
  });

  it('watches reachable external targets and reloads the workspace index', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const vendor = path.join(parent, 'vendor', 'lib');
    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'site'), { recursive: true });
    fs.mkdirSync(vendor, { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        project: {
          documentRoot: 'site',
          classPathRoots: ['/../../vendor'],
          include: [],
          exclude: [],
        },
      }),
    );
    const page = path.join(dir, 'site', 'page.p');
    const pageText = '@USE\nlib/foo.p\n@main[]\n^Foo:two[]\n';
    fs.writeFileSync(page, pageText);
    const external = path.join(vendor, 'foo.p');
    fs.writeFileSync(external, '@CLASS\nFoo\n@one[]\n');
    const pageUri = pathToFileURL(page).href;
    const externalUri = pathToFileURL(fs.realpathSync(external)).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: pageUri, languageId: 'parser3', version: 1, text: pageText },
      });
      const before = await client.request('textDocument/definition', {
        textDocument: { uri: pageUri },
        position: { line: 3, character: 6 },
      });
      expect(before.result).toEqual([]);
      await new Promise((r) => setTimeout(r, 100));
      fs.writeFileSync(external, '@CLASS\nFoo\n@one[]\n@two[]\n');
      let resolved = false;
      for (let i = 0; i < 50; i++) {
        await new Promise((r) => setTimeout(r, 150));
        const response = await client.request('textDocument/definition', {
          textDocument: { uri: pageUri },
          position: { line: 3, character: 6 },
        });
        if (
          Array.isArray(response.result) &&
          response.result.some((loc: { uri: string }) => loc.uri === externalUri)
        ) {
          resolved = true;
          break;
        }
      }
      expect(resolved).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('preserves unsaved open-document content across watcher reloads', async () => {
    const dir = tmpDir();
    const mainFile = path.join(dir, 'main.p');
    const pageFile = path.join(dir, 'page.p');
    const diskMain = '@CLASS\nFoo\n@old[]\n';
    const openMain = '@CLASS\nFoo\n@fresh[]\n';
    fs.writeFileSync(mainFile, diskMain);
    const pageText = '@USE\nmain.p\n@main[]\n^Foo:fresh[]\n';
    fs.writeFileSync(pageFile, pageText);
    const pageUri = pathToFileURL(pageFile).href;
    const mainUri = pathToFileURL(fs.realpathSync(mainFile)).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: mainUri, languageId: 'parser3', version: 1, text: openMain },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: pageUri, languageId: 'parser3', version: 1, text: pageText },
      });
      await new Promise((r) => setTimeout(r, 120));
      const initial = await client.request('textDocument/definition', {
        textDocument: { uri: pageUri },
        position: { line: 3, character: 6 },
      });
      expect(initial.result.some((loc: { uri: string }) => loc.uri === mainUri)).toBe(true);
      // Событие watcher'а workspace запускает полную переиндексацию с диска.
      await new Promise((r) => setTimeout(r, 100));
      fs.writeFileSync(path.join(dir, 'extra.p'), '@CLASS\nExtra\n');
      await new Promise((r) => setTimeout(r, 400));
      const after = await client.request('textDocument/definition', {
        textDocument: { uri: pageUri },
        position: { line: 3, character: 6 },
      });
      expect(after.result.some((loc: { uri: string }) => loc.uri === mainUri)).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('isolates project catalogs across multi-root navigation and semantic tokens', async () => {
    const parent = tmpDir();
    const rootA = path.join(parent, 'rootA');
    const rootB = path.join(parent, 'rootB');
    fs.mkdirSync(path.join(rootA, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(path.join(rootB, '.parser3-apus'), { recursive: true });
    fs.writeFileSync(
      path.join(rootA, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        classes: [{ id: 'project.tool', name: 'Tool', methods: [{ name: 'run', callSyntax: 'static' }] }],
        sqlRules: [
          {
            id: 'project.csl',
            match: {
              kind: 'call',
              receiver: { kind: 'object', identifiers: ['CSL'] },
              methods: ['fetch'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3' },
          },
        ],
        settings: { sql: { defaultDialect: 'any', heuristic: { enabled: false }, include: [], exclude: [] } },
      }),
    );
    fs.writeFileSync(
      path.join(rootB, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        settings: { sql: { defaultDialect: 'any', heuristic: { enabled: false }, include: [], exclude: [] } },
      }),
    );
    const content = '@main[]\n^Tool:run[]\n^CSL.fetch{SELECT 1}\n';
    const pageA = path.join(rootA, 'page.p');
    const pageB = path.join(rootB, 'page.p');
    fs.writeFileSync(pageA, content);
    fs.writeFileSync(pageB, content);
    const uriA = pathToFileURL(pageA).href;
    const uriB = pathToFileURL(pageB).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [
          { uri: pathToFileURL(rootA).href, name: 'rootA' },
          { uri: pathToFileURL(rootB).href, name: 'rootB' },
        ],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: uriA, languageId: 'parser3', version: 1, text: content },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: uriB, languageId: 'parser3', version: 1, text: content },
      });
      await new Promise((r) => setTimeout(r, 150));

      const semA = await client.request('textDocument/semanticTokens/full', {
        textDocument: { uri: uriA },
      });
      const semB = await client.request('textDocument/semanticTokens/full', {
        textDocument: { uri: uriB },
      });
      const keywordTypeIndex = 8; // типы: class, method, parameter, variable, property, decorator, string, comment, keyword
      const hasKeyword = (data: number[]): boolean => {
        for (let i = 0; i < data.length; i += 5) {
          if (data[i + 3] === keywordTypeIndex) return true;
        }
        return false;
      };
      expect(hasKeyword(semA.result.data)).toBe(true);
      expect(hasKeyword(semB.result.data)).toBe(false);

      const refsA = await client.request('textDocument/references', {
        textDocument: { uri: uriA },
        position: { line: 1, character: 2 },
        context: { includeDeclaration: true },
      });
      const refsB = await client.request('textDocument/references', {
        textDocument: { uri: uriB },
        position: { line: 1, character: 2 },
        context: { includeDeclaration: true },
      });
      expect(refsA.result.length).toBeGreaterThan(0);
      expect(refsB.result).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('provides document symbols for classes and methods and updates them on change', async () => {
    const dir = tmpDir();
    const classFile = path.join(dir, 'class.p');
    const classText = [
      '@USE',
      'lib.p',
      '@CLASS',
      'Foo',
      '@BASE',
      'Bar',
      '@OPTIONS',
      'locals',
      '@one[a][x;y]',
      '$v[1]',
      '@static:two[b]',
      '$w[2]',
      '',
    ].join('\n');
    fs.writeFileSync(classFile, classText);
    const classUri = pathToFileURL(classFile).href;
    const plainFile = path.join(dir, 'plain.p');
    const plainText = '@main[]\n$v[1]\n';
    fs.writeFileSync(plainFile, plainText);
    const plainUri = pathToFileURL(plainFile).href;
    const client = new LspClient();
    try {
      const init = await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      expect(init.result.capabilities.documentSymbolProvider).toBe(true);
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: classUri, languageId: 'parser3', version: 1, text: classText },
      });
      const classSymbols = await client.request('textDocument/documentSymbol', {
        textDocument: { uri: classUri },
      });
      expect(classSymbols.result).toHaveLength(1);
      const classSymbol = classSymbols.result[0];
      expect(classSymbol.name).toBe('Foo');
      expect(classSymbol.kind).toBe(SymbolKind.Class);
      expect(classSymbol.selectionRange).toEqual({
        start: { line: 3, character: 0 },
        end: { line: 3, character: 3 },
      });
      expect(classSymbol.range.start).toEqual({ line: 2, character: 0 });
      expect(classSymbol.range.end.line).toBeGreaterThanOrEqual(11);
      expect(classSymbol.children).toHaveLength(2);
      expect(classSymbol.children[0]).toMatchObject({
        name: 'one',
        kind: SymbolKind.Method,
        selectionRange: {
          start: { line: 8, character: 1 },
          end: { line: 8, character: 4 },
        },
      });
      expect(classSymbol.children[1]).toMatchObject({
        name: 'two',
        kind: SymbolKind.Method,
        detail: 'static',
        selectionRange: {
          start: { line: 10, character: 8 },
          end: { line: 10, character: 11 },
        },
      });
      const names = (symbols: any[]): string[] =>
        symbols.flatMap((symbol) => [symbol.name, ...names(symbol.children ?? [])]);
      expect(names(classSymbols.result)).toEqual([
        'Foo',
        'one',
        'a',
        'x',
        'y',
        'v',
        'two',
        'b',
        'w',
      ]);

      client.notify('textDocument/didOpen', {
        textDocument: { uri: plainUri, languageId: 'parser3', version: 1, text: plainText },
      });
      const plainSymbols = await client.request('textDocument/documentSymbol', {
        textDocument: { uri: plainUri },
      });
      expect(plainSymbols.result).toHaveLength(1);
      expect(plainSymbols.result[0]).toMatchObject({
        name: 'main',
        kind: SymbolKind.Method,
        selectionRange: {
          start: { line: 0, character: 1 },
          end: { line: 0, character: 5 },
        },
      });

      client.notify('textDocument/didChange', {
        textDocument: { uri: plainUri, version: 2 },
        contentChanges: [
          {
            range: { start: { line: 0, character: 1 }, end: { line: 0, character: 5 } },
            text: 'renamed',
          },
        ],
      });
      const renamedSymbols = await client.request('textDocument/documentSymbol', {
        textDocument: { uri: plainUri },
      });
      expect(renamedSymbols.result[0].name).toBe('renamed');
    } finally {
      await client.close();
    }
  });

  it('shows class properties, method variables, locals modes and implicit main in document symbols', async () => {
    const dir = tmpDir();
    const plainFile = path.join(dir, 'plain.p');
    const plainText = [
      '@CLASS',
      'Plain',
      '@run[a][b]',
      '$self.prop[1]',
      '$plain[2]',
      '$b[3]',
      '$l[4]',
      '$result[5]',
      '@other[]',
      '$self.other[6]',
      '',
    ].join('\n');
    fs.writeFileSync(plainFile, plainText);
    const localFile = path.join(dir, 'local.p');
    const localText = [
      '@CLASS',
      'Local',
      '@OPTIONS',
      'locals',
      '@all[a][named]',
      '$self.field[1]',
      '$plain[2]',
      '$named[3]',
      '$result[4]',
      '@CLASS',
      'Marker',
      '@m[a;a][locals;result;lone;lone]',
      '$body[1]',
      '',
    ].join('\n');
    fs.writeFileSync(localFile, localText);
    const scriptFile = path.join(dir, 'script.p');
    const scriptText = ['$top[1]', '$self.field[2]', '$result[3]', ''].join('\n');
    fs.writeFileSync(scriptFile, scriptText);
    const onlyClassFile = path.join(dir, 'only-class.p');
    const onlyClassText = '@CLASS\nOnlyClass\n';
    fs.writeFileSync(onlyClassFile, onlyClassText);
    const mainMethodsFile = path.join(dir, 'main-methods.p');
    const mainMethodsText = '@one[]\n$x[1]\n@two[]\n$x[2]\n';
    fs.writeFileSync(mainMethodsFile, mainMethodsText);
    const plainUri = pathToFileURL(plainFile).href;
    const localUri = pathToFileURL(localFile).href;
    const scriptUri = pathToFileURL(scriptFile).href;
    const onlyClassUri = pathToFileURL(onlyClassFile).href;
    const mainMethodsUri = pathToFileURL(mainMethodsFile).href;
    const client = new LspClient();
    const summarize = (symbol: any): any => ({
      name: symbol.name,
      kind: symbol.kind,
      detail: symbol.detail,
      start: symbol.range.start,
      selection: symbol.selectionRange,
      children: (symbol.children ?? []).map(summarize),
    });
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      for (const [uri, text] of [
        [plainUri, plainText],
        [localUri, localText],
        [scriptUri, scriptText],
        [onlyClassUri, onlyClassText],
        [mainMethodsUri, mainMethodsText],
      ]) {
        client.notify('textDocument/didOpen', {
          textDocument: { uri, languageId: 'parser3', version: 1, text },
        });
      }

      const plain = (await client.request('textDocument/documentSymbol', {
        textDocument: { uri: plainUri },
      })).result;
      expect(plain).toHaveLength(1);
      expect(plain[0]).toMatchObject({ name: 'Plain', kind: SymbolKind.Class });
      expect(plain[0].children.map((s: any) => [s.name, s.kind, s.detail])).toEqual([
        ['run', SymbolKind.Method, undefined],
        ['prop', SymbolKind.Property, 'property'],
        ['plain', SymbolKind.Property, 'property'],
        ['l', SymbolKind.Property, 'property'],
        ['other', SymbolKind.Method, undefined],
        ['other', SymbolKind.Property, 'property'],
      ]);
      const run = plain[0].children[0];
      expect(run.children.map((s: any) => [s.name, s.kind, s.detail])).toEqual([
        ['a', SymbolKind.Variable, 'parameter'],
        ['b', SymbolKind.Variable, 'local'],
        ['result', SymbolKind.Variable, 'result'],
      ]);
      expect(run.children[0].selectionRange).toEqual({
        start: { line: 2, character: 5 },
        end: { line: 2, character: 6 },
      });
      expect(run.children[2].selectionRange).toEqual({
        start: { line: 7, character: 1 },
        end: { line: 7, character: 7 },
      });

      const local = (await client.request('textDocument/documentSymbol', {
        textDocument: { uri: localUri },
      })).result;
      expect(local.map((s: any) => s.name)).toEqual(['Local', 'Marker']);
      expect(local[0].children.map((s: any) => [s.name, s.kind, s.detail])).toEqual([
        ['all', SymbolKind.Method, undefined],
        ['field', SymbolKind.Property, 'property'],
      ]);
      expect(local[0].children[0].children.map((s: any) => [s.name, s.detail])).toEqual([
        ['a', 'parameter'],
        ['named', 'local'],
        ['plain', 'variable'],
        ['result', 'result'],
      ]);
      expect(local[1].children).toHaveLength(1);
      expect(local[1].children[0].name).toBe('m');
      expect(local[1].children[0].children.map((s: any) => [s.name, s.detail])).toEqual([
        ['a', 'parameter'],
        ['result', 'result'],
        ['lone', 'local'],
        ['body', 'variable'],
      ]);
      expect(
        local[1].children[0].children.find((s: any) => s.name === 'result').selectionRange.start.line,
      ).toBe(11);
      expect(local[1].children[0].children.find((s: any) => s.name === 'body').selectionRange).toEqual({
        start: { line: 12, character: 1 },
        end: { line: 12, character: 5 },
      });

      const script = (await client.request('textDocument/documentSymbol', {
        textDocument: { uri: scriptUri },
      })).result;
      expect(script).toHaveLength(1);
      expect(summarize(script[0])).toMatchObject({
        name: 'main',
        kind: SymbolKind.Method,
        children: [
          { name: 'top', kind: SymbolKind.Property, detail: 'property' },
          { name: 'field', kind: SymbolKind.Property, detail: 'property' },
          { name: 'result', kind: SymbolKind.Variable, detail: 'result' },
        ],
      });

      const onlyClass = (await client.request('textDocument/documentSymbol', {
        textDocument: { uri: onlyClassUri },
      })).result;
      expect(onlyClass.map((s: any) => s.name)).toEqual(['OnlyClass', 'main']);
      expect(onlyClass[0].kind).toBe(SymbolKind.Class);
      expect(onlyClass[0].children).toEqual([]);
      expect(onlyClass[1].kind).toBe(SymbolKind.Method);

      const mainMethods = (await client.request('textDocument/documentSymbol', {
        textDocument: { uri: mainMethodsUri },
      })).result;
      expect(mainMethods.map((s: any) => s.name)).toEqual(['one', 'two']);
      expect(mainMethods.map((s: any) => s.children.map((c: any) => [c.name, c.detail]))).toEqual([
        [['x', 'property']],
        [['x', 'property']],
      ]);
    } finally {
      await client.close();
    }
  });

  it('publishes undefined-local and implicit-self-field diagnostics with false-positive whitelists', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'locals.p');
    const text = [
      '@CLASS',
      'Localized',
      '@OPTIONS',
      'locals',
      '@run[aParam][x]',
      '  $self.field[1]',
      '  $x[2]',
      '  $lKnown[3]',
      '  $CSQL',
      '  $core',
      '  ^if(def $aParamm){$lKnown}',
      '  $lKnown[$field]',
      '  $late[$late2]',
      '  $late2[1]',
      '  $unknownName[1]',
      '  $$dynamic',
      '  ${dynamic}',
      '  $obj.[$key]',
      '  ^self.[$name][]',
      '  ^process{ $dynamicName[1] }',
      '  ^eval($dynamicName)',
      '  ^hash.foreach[k;v]{ $lKnown[$v] }',
      '  ^for[i](1;2){ $lKnown($i) }',
      '  $lKnown[$match.1]',
      '@plain[aValue]',
      '  $lKnown[$aValuee]',
      '@CLASS',
      'DynamicProps',
      '@OPTIONS',
      'locals',
      '@run[aName]',
      '  ^self.defProperty[$aName]',
      '  $unknownDynamicProperty',
      '',
    ].join('\n');
    fs.writeFileSync(file, text);
    const uri = pathToFileURL(file).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('undefined-local') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      const undefinedLocal = await client.waitForDiagnostics(
        uri,
        (items) => items.some((item) => item.code === 'undefined-local'),
      );
      expect(undefinedLocal.map((item: any) => item.range.start)).toEqual([
        { line: 10, character: 11 },
        { line: 16, character: 4 },
        { line: 17, character: 3 },
        { line: 25, character: 11 },
      ]);
      expect(undefinedLocal.every((item: any) => item.source === 'parser3-apus')).toBe(true);
    } finally {
      await client.close();
    }

    const selfDir = tmpDir();
    const selfFile = path.join(selfDir, 'self.p');
    const selfText = [
      '@CLASS',
      'SelfFallback',
      '@OPTIONS',
      'locals',
      '@run[aParam]',
      '  $self.field[1]',
      '  $self.beforeWrite[0]',
      '  $self.CSQL[1]',
      '  $self.core[1]',
      '  $localName[2]',
      '  $localName',
      '  $field',
      '  $CSQL',
      '  $core',
      '  $aParam',
      '  $beforeWrite',
      '  $beforeWrite[3]',
      '  $unknownThing',
      '  $match',
      '  $exception',
      '  $caller',
      '  ^hash.foreach[k;v]{$aParam($v)}',
      '  ^for[i](1;2){$aParam($i)}',
      '  $result[$field]',
      '@GET_enabled[]',
      '  $result(true)',
      '@withGetter[]',
      '  $enabled',
      '',
    ].join('\n');
    fs.writeFileSync(selfFile, selfText);
    const selfUri = pathToFileURL(selfFile).href;
    const selfClient = new LspClient();
    try {
      await selfClient.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('implicit-self-field') } },
        workspaceFolders: [{ uri: pathToFileURL(selfDir).href, name: 'root' }],
      });
      selfClient.notify('initialized', {});
      selfClient.notify('textDocument/didOpen', {
        textDocument: { uri: selfUri, languageId: 'parser3', version: 1, text: selfText },
      });
      const selfDiagnostics = await selfClient.waitForDiagnostics(
        selfUri,
        (items) => items.some((item) => item.code === 'implicit-self-field'),
      );
      expect(selfDiagnostics.map((item: any) => item.range.start)).toEqual([
        { line: 11, character: 3 },
        { line: 15, character: 3 },
        { line: 23, character: 11 },
      ]);
    } finally {
      await selfClient.close();
    }
  });

  it('publishes missing-locals diagnostics for classes without @OPTIONS locals', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'missing.p');
    const text = [
      '@CLASS',
      'NoLocals',
      '@run[]',
      '  $lLocked[1]',
      '@CLASS',
      'WithLocals',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $lLocked[1]',
      '@CLASS',
      'ForLoop',
      '@run[aCount]',
      '  ^for[i](1;$aCount){$result($i)}',
      '@CLASS',
      'Clean',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'MethodLocals',
      '@run[][locals;x]',
      '  $lLocked[1]',
      '',
    ].join('\n');
    fs.writeFileSync(file, text);
    const uri = pathToFileURL(file).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      const diagnostics = await client.waitForDiagnostics(
        uri,
        (items) => items.some((item) => item.code === 'missing-locals'),
      );
      expect(diagnostics.map((item: any) => item.range.start)).toEqual([
        { line: 1, character: 0 },
        { line: 11, character: 0 },
      ]);
    } finally {
      await client.close();
    }
  });

  it('publishes invalid-partial-option according to upstream @OPTIONS partial rules', async () => {
    const dir = tmpDir();
    const existingFile = path.join(dir, 'existing.p');
    const existingText = [
      '@CLASS',
      'Existing',
      '@OPTIONS',
      'partial',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'ExistingDup',
      '@OPTIONS',
      'partial',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'ExistingStrict',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'ExistingBarrier',
      '@OPTIONS',
      'partial',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'ExistingPartialBarrier',
      '@OPTIONS',
      'partial',
      '@run[]',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(existingFile, existingText);
    const file = path.join(dir, 'reopen.p');
    const text = [
      '@CLASS',
      'Existing',
      '@OPTIONS',
      'locals',
      'partial',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'Fresh',
      '@OPTIONS',
      'locals',
      'partial',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'ExistingDup',
      '@OPTIONS',
      'partial',
      'locals',
      'partial',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'MethodBeforePartial',
      '@early[]',
      '  $result[ok]',
      '@OPTIONS',
      'partial',
      '@CLASS',
      'ExistingStrict',
      '@OPTIONS',
      'partial',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'ExistingStrict',
      '@OPTIONS',
      'partial',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'ExistingBarrier',
      '@early[]',
      '  $result[ok]',
      '@OPTIONS',
      'partial',
      '@CLASS',
      'ExistingPartialBarrier',
      '@early[]',
      '  $result[ok]',
      '@OPTIONS',
      'partial',
      '@CLASS',
      'ExistingPartialBarrier',
      '@OPTIONS',
      'partial',
      '@run[]',
      '  $result[ok]',
      '@CLASS',
      'FreshPartialFirst',
      '@OPTIONS',
      'partial',
      'locals',
      '@run[]',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(file, text);
    const uri = pathToFileURL(file).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('invalid-partial-option') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      const diagnostics = await client.waitForDiagnostics(
        uri,
        (items) =>
          items.filter((item) => item.code === 'invalid-partial-option').length >= 7,
      );
      const straightAfter = {
        code: 'invalid-partial-option',
        source: 'parser3-apus',
        severity: 2,
        message: "'partial' option should be used straight after @CLASS",
      };
      const cantAppend = {
        code: 'invalid-partial-option',
        source: 'parser3-apus',
        severity: 2,
        message:
          "can't append methods to 'ExistingStrict' - the class wasn't marked as partial",
      };
      expect(diagnostics).toEqual([
        expect.objectContaining({
          ...straightAfter,
          range: { start: { line: 4, character: 0 }, end: { line: 4, character: 7 } },
        }),
        expect.objectContaining({
          ...straightAfter,
          range: { start: { line: 19, character: 0 }, end: { line: 19, character: 7 } },
        }),
        expect.objectContaining({
          ...straightAfter,
          range: { start: { line: 27, character: 0 }, end: { line: 27, character: 7 } },
        }),
        expect.objectContaining({
          ...cantAppend,
          range: { start: { line: 31, character: 0 }, end: { line: 31, character: 7 } },
        }),
        expect.objectContaining({
          ...cantAppend,
          range: { start: { line: 37, character: 0 }, end: { line: 37, character: 7 } },
        }),
        expect.objectContaining({
          ...straightAfter,
          range: { start: { line: 45, character: 0 }, end: { line: 45, character: 7 } },
        }),
        expect.objectContaining({
          ...straightAfter,
          range: { start: { line: 51, character: 0 }, end: { line: 51, character: 7 } },
        }),
      ]);

      const existingUri = pathToFileURL(existingFile).href;
      client.notify('textDocument/didOpen', {
        textDocument: {
          uri: existingUri,
          languageId: 'parser3',
          version: 1,
          text: existingText,
        },
      });
      expect(
        await client.waitForDiagnostics(existingUri, (items) => items.length === 0),
      ).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('publishes method-doc-marker diagnostics and offers a quick fix', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'docs.p');
    const text = [
      '@CLASS',
      'pfDocMarker',
      '@OPTIONS',
      'locals',
      '@documented[aParam]',
      '## Документация метода.',
      '## aParam — параметр.',
      '  $result[$aParam]',
      '@single[aParam]',
      '# Документация одиночным.',
      '# Вторая строка.',
      '  $result[$aParam]',
      '@mixed[aParam]',
      '## Первая строка.',
      '# Смешанная строка.',
      '  $result[$aParam]',
      '@bodyOnly[]',
      '  $x[1]',
      '@blankThenComment[]',
      '',
      '# Комментарий тела.',
      '  $result[]',
      '@static:build[]',
      '# Статический метод.',
      '  $result[]',
      '',
    ].join('\n');
    fs.writeFileSync(file, text);
    const templateFile = path.join(dir, 'page.pt');
    const templateText = [
      '@run[]',
      '## Документация шаблона.',
      '# Комментарий шаблона.',
      '  $x[1]',
      '',
    ].join('\n');
    fs.writeFileSync(templateFile, templateText);
    const uri = pathToFileURL(file).href;
    const templateUri = pathToFileURL(templateFile).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('method-doc-marker') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: templateUri, languageId: 'parser3', version: 1, text: templateText },
      });
      const diagnostics = await client.waitForDiagnostics(
        uri,
        (items) => items.filter((item) => item.code === 'method-doc-marker').length >= 4,
      );
      expect(diagnostics.map((item: any) => item.range.start)).toEqual([
        { line: 9, character: 0 },
        { line: 10, character: 0 },
        { line: 14, character: 0 },
        { line: 23, character: 0 },
      ]);
      expect(diagnostics[0]).toMatchObject({
        code: 'method-doc-marker',
        source: 'parser3-apus',
        severity: 2,
        range: {
          start: { line: 9, character: 0 },
          end: { line: 9, character: 1 },
        },
      });
      expect(diagnostics[0].message).toContain('@single');
      const templateDiagnostics = await client.waitForDiagnostics(
        templateUri,
        (items) => items.some((item) => item.code === 'method-doc-marker'),
      );
      expect(templateDiagnostics.map((item: any) => item.range.start)).toEqual([
        { line: 2, character: 0 },
      ]);
      const actions = (
        await client.request('textDocument/codeAction', {
          textDocument: { uri },
          range: { start: { line: 9, character: 0 }, end: { line: 9, character: 1 } },
          context: { diagnostics: [] },
        })
      ).result as Array<{ title: string; kind?: string; edit?: { changes: Record<string, any[]> } }>;
      expect(actions.map((action) => action.title)).toEqual([
        'Заменить все «#» на «##» в методе',
        'Подавить правило «method-doc-marker» в классе',
        'Extract Method',
        'Introduce Variable',
      ]);
      expect(actions.slice(2).every((action) => action.kind === 'refactor.extract')).toBe(
        true,
      );
      const quickFix = actions.find(
        (action) => action.title === 'Заменить все «#» на «##» в методе',
      );
      expect(quickFix?.edit?.changes[uri]).toEqual([
        expect.objectContaining({
          newText: '##',
          range: {
            start: { line: 9, character: 0 },
            end: { line: 9, character: 1 },
          },
        }),
        expect.objectContaining({
          newText: '##',
          range: {
            start: { line: 10, character: 0 },
            end: { line: 10, character: 1 },
          },
        }),
      ]);
      const templateActions = (
        await client.request('textDocument/codeAction', {
          textDocument: { uri: templateUri },
          range: { start: { line: 2, character: 0 }, end: { line: 2, character: 1 } },
          context: { diagnostics: [] },
        })
      ).result as Array<{ title: string; edit?: { changes: Record<string, any[]> } }>;
      expect(templateActions.map((action) => action.title)).toEqual([
        'Заменить «#» на «##»',
        'Подавить правило «method-doc-marker» в файле',
      ]);
      const fileFix = templateActions.find(
        (action) => action.title === 'Подавить правило «method-doc-marker» в файле',
      );
      expect(fileFix?.edit?.changes[templateUri]).toEqual([
        expect.objectContaining({
          newText: '# nolint: method-doc-marker\n',
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
          },
        }),
      ]);
    } finally {
      await client.close();
    }
  });

  it('updates method-doc-marker strict prefixes on configuration change', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'custom.p');
    const text = [
      '@CLASS',
      'customDemo',
      '@m[]',
      '# Комментарий.',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(file, text);
    const uri = pathToFileURL(file).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: {
          diagnostics: {
            rules: onlyRule('method-doc-marker'),
            methodDocMarkerClassPrefixes: ['custom'],
          },
        },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      const diagnostics = await client.waitForDiagnostics(uri, (items) =>
        items.some((item: any) => item.code === 'method-doc-marker'),
      );
      expect(
        diagnostics
          .filter((item: any) => item.code === 'method-doc-marker')
          .map((item: any) => item.range.start),
      ).toEqual([{ line: 3, character: 0 }]);

      client.notify('workspace/didChangeConfiguration', {
        settings: {
          diagnostics: {
            rules: onlyRule('method-doc-marker'),
            methodDocMarkerClassPrefixes: [],
          },
        },
      });
      const cleared = await client.waitForDiagnostics(
        uri,
        (items) => !items.some((item: any) => item.code === 'method-doc-marker'),
      );
      expect(cleared.filter((item: any) => item.code === 'method-doc-marker')).toEqual([]);

      client.notify('workspace/didChangeConfiguration', {
        settings: {
          diagnostics: {
            rules: onlyRule('method-doc-marker'),
            methodDocMarkerClassPrefixes: ['custom'],
          },
        },
      });
      const restored = await client.waitForDiagnostics(uri, (items) =>
        items.some((item: any) => item.code === 'method-doc-marker'),
      );
      expect(
        restored
          .filter((item: any) => item.code === 'method-doc-marker')
          .map((item: any) => item.range.start),
      ).toEqual([{ line: 3, character: 0 }]);
    } finally {
      await client.close();
    }
  });

  it('resolves ORM field hover in an open document against the workspace index', async () => {
    const dir = tmpDir();
    const text = [
      '@CLASS',
      'Model',
      '@create[]',
      '  ^self.addFields[',
      '    $.isAdmin[$.dbField[is_admin]]',
      '  ]',
      '',
    ].join('\n');
    const file = path.join(dir, 'model.p');
    fs.writeFileSync(file, text);
    const uri = pathToFileURL(file).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      await client.waitForDiagnostics(uri);
      await client.request('workspace/symbol', { query: '' });
      const hover = await client.request('textDocument/hover', {
        textDocument: { uri },
        position: { line: 4, character: 8 },
      });
      expect(hover.result.contents.value).toContain('Вид: ORM-поле');
      const changedText = `${text}# changed\n`;
      client.notify('textDocument/didChange', {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: changedText }],
      });
      const freshHover = await client.request('textDocument/hover', {
        textDocument: { uri },
        position: { line: 4, character: 8 },
      });
      expect(freshHover.result.contents.value).toContain('Вид: ORM-поле');
      const freshReferences = await client.request('textDocument/references', {
        textDocument: { uri },
        position: { line: 4, character: 8 },
        context: { includeDeclaration: true },
      });
      expect(Array.isArray(freshReferences.result)).toBe(true);
      expect(freshReferences.result.length).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });

  it('publishes option-key diagnostics for documented options and ORM fields', async () => {
    const dir = tmpDir();
    const docsFile = path.join(dir, 'docs.p');
    const docsText = [
      '@CLASS',
      'OptionUser',
      '@generate[aModel;aOptions]',
      '## aOptions.argName',
      '  $aOptions.argName[$aOptions.agrName]',
      '  $aOptions.otherOption[1]',
      '',
    ].join('\n');
    fs.writeFileSync(docsFile, docsText);
    const modelFile = path.join(dir, 'model.p');
    const modelText = [
      '@CLASS',
      'UserModel',
      '@create[]',
      '  ^self.addFields[',
      '    $.isAdmin[$.dbField[is_admin]]',
      '    $.login[$.dbField[login]]',
      '  ]',
      '  $self._defaultOrderBy[$.isAdmn[asc]]',
      '@list[]',
      '  $result[]',
      '@use[]',
      '  $self.sut[^UserModel::create[]]',
      '  ^self.sut.new[',
      '    $.login[user]',
      '    $.IsAdmin(true)',
      '  ]',
      '',
    ].join('\n');
    fs.writeFileSync(modelFile, modelText);
    const docsUri = pathToFileURL(docsFile).href;
    const modelUri = pathToFileURL(modelFile).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('option-key') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: docsUri, languageId: 'parser3', version: 1, text: docsText },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: modelUri, languageId: 'parser3', version: 1, text: modelText },
      });
      const docsDiagnostics = await client.waitForDiagnostics(
        docsUri,
        (items) => items.some((item) => item.code === 'option-key'),
      );
      expect(docsDiagnostics).toHaveLength(1);
      expect(docsDiagnostics[0].range.start).toEqual({ line: 4, character: 30 });
      expect(docsDiagnostics[0].message).toContain('argName');
      const modelDiagnostics = await client.waitForDiagnostics(
        modelUri,
        (items) => items.some((item) => item.code === 'option-key'),
      );
      expect(
        modelDiagnostics
          .map((item: any) => item.range.start)
          .sort((a: any, b: any) => a.line - b.line || a.character - b.character),
      ).toEqual([
        { line: 7, character: 26 },
        { line: 14, character: 6 },
      ]);
      expect(modelDiagnostics.every((item: any) => item.message.includes('isAdmin'))).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('publishes untainted-html diagnostics only for json output in HTML', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'page.pt');
    const text = [
      '@main[aData]',
      '^if(^json:string[$aData] eq "x"){ok}',
      '$lSafe[^json:string[$aData]]',
      '<div>^taint[html][$lSafe]</div>',
      '<pre>^json:string[$aData]</pre>',
      '$lRaw[^json:string[$aData]]',
      '<pre>$lRaw</pre>',
      '<pre>^taint[html][^json:string[$aData]]</pre>',
      '<pre>^untaint[html]{^json:string[$aData]}</pre>',
      '<pre>^taint[as-is][^json:string[$aData]]</pre>',
      '<pre>^taint[js][^json:string[$aData]]</pre>',
      '$lCopy[^json:string[$aData]]',
      '$lHolder[$lCopy]',
      '',
    ].join('\n');
    fs.writeFileSync(file, text);
    const selfDateFile = path.join(dir, 'selfdate.p');
    const selfDateText = [
      '@CLASS',
      'SelfDateOrder',
      '@m[]',
      '  $result[<pre>^self.date.sql-string[]</pre>]',
      '  $self.date[^date::now[]]',
      '',
    ].join('\n');
    fs.writeFileSync(selfDateFile, selfDateText);
    const uri = pathToFileURL(file).href;
    const selfDateUri = pathToFileURL(selfDateFile).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('untainted-html') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      client.notify('textDocument/didOpen', {
        textDocument: {
          uri: selfDateUri,
          languageId: 'parser3',
          version: 1,
          text: selfDateText,
        },
      });
      const diagnostics = await client.waitForDiagnostics(
        uri,
        (items) => items.filter((item) => item.code === 'untainted-html').length >= 5,
      );
      expect(diagnostics.map((item: any) => item.range.start.line)).toEqual([
        4, 5, 8, 9, 10,
      ]);
      expect(diagnostics.every((item: any) => item.source === 'parser3-apus')).toBe(true);
      expect(
        await client.waitForDiagnostics(selfDateUri, (items) => items.length === 0),
      ).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('publishes parser syntax errors, including untitled documents', async () => {
    const dir = tmpDir();
    const uri = 'untitled:Untitled-1';
    const text = '@main[]\n$v["unterminated\n';
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('undefined-local', 'off') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      const diagnostics = await client.waitForDiagnostics(
        uri,
        (items) => items.some((item) => item.severity === 1),
      );
      expect(diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: expect.stringMatching(/^unterminated-/),
            source: 'parser3-apus',
            severity: 1,
          }),
        ]),
      );
    } finally {
      await client.close();
    }
  });

  it('lints the whole workspace and publishes diagnostics for closed files', async () => {
    const dir = tmpDir();
    const badFile = path.join(dir, 'bad.p');
    const cleanFile = path.join(dir, 'clean.p');
    const overlayFile = path.join(dir, 'overlay.p');
    const ignoredFile = path.join(dir, 'ignored', 'skip.p');
    const htmlFile = path.join(dir, 'notes.html');
    const cleanText = '@CLASS\nClean\n@run[]\n  $result[ok]\n';
    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'ignored'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        project: {
          documentRoot: '.',
          classPathRoots: [],
          include: [],
          exclude: ['ignored/**'],
        },
      }),
    );
    fs.writeFileSync(badFile, '@CLASS\nBad\n@run[]\n  $lLocked[1]\n');
    fs.writeFileSync(cleanFile, cleanText);
    fs.writeFileSync(overlayFile, cleanText.replace('Clean', 'Overlay'));
    fs.writeFileSync(ignoredFile, '@CLASS\nIgnored\n@run[]\n  $lLocked[1]\n');
    fs.writeFileSync(htmlFile, '@CLASS\nNotes\n@run[]\n  $lLocked[1]\n');
    const badUri = pathToFileURL(badFile).href;
    const cleanUri = pathToFileURL(cleanFile).href;
    const overlayUri = pathToFileURL(overlayFile).href;
    const ignoredUri = pathToFileURL(ignoredFile).href;
    const htmlUri = pathToFileURL(htmlFile).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: {
          uri: overlayUri,
          languageId: 'parser3',
          version: 1,
          text: '@CLASS\nOverlay\n@run[]\n  $lOverlay[1]\n',
        },
      });
      client.notify('textDocument/didOpen', {
        textDocument: {
          uri: ignoredUri,
          languageId: 'parser3',
          version: 1,
          text: '@CLASS\nIgnored\n@run[]\n  $lLocked[1]\n',
        },
      });
      client.notify('textDocument/didOpen', {
        textDocument: {
          uri: htmlUri,
          languageId: 'parser3',
          version: 1,
          text: '@CLASS\nNotes\n@run[]\n  $lLocked[1]\n',
        },
      });
      const response = await client.request('parser3-apus/lintWorkspace', {});
      expect(response.error).toBeUndefined();
      const result = response.result;
      expect(result.cancelled).toBe(false);
      expect(result.summary.checkedFiles).toBe(3);
      expect(result.summary.problemFiles).toBe(2);
      expect(result.summary.problems).toBeGreaterThanOrEqual(2);
      const files = result.folders[0].files;
      const byPath = new Map(
        files.map((file: any) => [file.relativePath, file] as const),
      );
      expect([...byPath.keys()].sort()).toEqual([
        'bad.p',
        'clean.p',
        'overlay.p',
      ]);
      expect(
        byPath.get('bad.p')?.diagnostics.some(
          (item: any) =>
            item.code === 'missing-locals' && item.source === 'parser3-apus',
        ),
      ).toBe(true);
      expect(
        byPath.get('overlay.p')?.diagnostics.some(
          (item: any) => item.code === 'missing-locals',
        ),
      ).toBe(true);
      expect(byPath.get('clean.p')?.diagnostics).toEqual([]);
      const badDiagnostics = await client.waitForDiagnostics(
        badUri,
        (items) => items.some((item) => item.code === 'missing-locals'),
      );
      expect(badDiagnostics[0].source).toBe('parser3-apus');
      const cleanDiagnostics = await client.waitForDiagnostics(
        cleanUri,
        (items) => items.length === 0,
      );
      expect(cleanDiagnostics).toEqual([]);
      client.notify('workspace/didChangeConfiguration', {
        settings: { diagnostics: { rules: { 'missing-locals': 'off' } } },
      });
      await client.waitForDiagnostics(badUri, (items) => items.length === 0);
      client.notify('workspace/didChangeConfiguration', {
        settings: { diagnostics: { rules: { 'missing-locals': 'warning' } } },
      });
      await client.waitForDiagnostics(badUri, (items) =>
        items.some((item) => item.code === 'missing-locals'),
      );
      client.notify('textDocument/didOpen', {
        textDocument: {
          uri: badUri,
          languageId: 'parser3',
          version: 1,
          text: '@CLASS\nBad\n@run[]\n  $lLocked[1]\n',
        },
      });
      await client.waitForDiagnostics(badUri, (items) =>
        items.some((item) => item.code === 'missing-locals'),
      );
      client.notify('textDocument/didClose', {
        textDocument: { uri: badUri },
      });
      const closedDiagnostics = await client.waitForDiagnostics(
        badUri,
        (items) => items.some((item) => item.code === 'missing-locals'),
      );
      expect(closedDiagnostics[0].source).toBe('parser3-apus');
    } finally {
      await client.close();
    }
  });

  it('publishes diagnostics once per edit without intermediate or unchanged republication', async () => {
    const dir = tmpDir();
    const editedFile = path.join(dir, 'edited.p');
    const otherFile = path.join(dir, 'other.p');
    const editedText = [
      '@CLASS',
      'pfEdited',
      '@OPTIONS',
      'locals',
      '@run[]',
      '# old marker',
      '  $result[$unknown]',
      '',
    ].join('\n');
    const otherText = [
      '@CLASS',
      'pfOther',
      '@run[]',
      '# other marker',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(editedFile, editedText);
    fs.writeFileSync(otherFile, otherText);
    const editedUri = pathToFileURL(editedFile).href;
    const otherUri = pathToFileURL(otherFile).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: editedUri, languageId: 'parser3', version: 1, text: editedText },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: otherUri, languageId: 'parser3', version: 1, text: otherText },
      });
      await client.waitForDiagnostics(
        editedUri,
        (items) =>
          items.some((item) => item.code === 'method-doc-marker') &&
          items.some((item) => item.code === 'undefined-local'),
      );
      await client.waitForDiagnostics(otherUri, (items) =>
        items.some((item) => item.code === 'method-doc-marker'),
      );
      const editedBefore = client.notificationCount('textDocument/publishDiagnostics', editedUri);
      const otherBefore = client.notificationCount('textDocument/publishDiagnostics', otherUri);

      client.notify('textDocument/didChange', {
        textDocument: { uri: editedUri, version: 2 },
        contentChanges: [
          {
            range: {
              start: { line: 5, character: 0 },
              end: { line: 5, character: 12 },
            },
            text: '## docs',
          },
        ],
      });
      const diagnostics = await client.waitForDiagnostics(
        editedUri,
        (items) =>
          !items.some((item) => item.code === 'method-doc-marker') &&
          items.some((item) => item.code === 'undefined-local'),
      );
      expect(diagnostics.some((item) => item.code === 'undefined-local')).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(
        client.notificationCount('textDocument/publishDiagnostics', editedUri) - editedBefore,
      ).toBe(1);
      expect(
        client.notificationCount('textDocument/publishDiagnostics', otherUri) - otherBefore,
      ).toBe(0);
    } finally {
      await client.close();
    }
  });

  it('returns project-resolved document links immediately after editing @OPTIONS locals', async () => {
    const dir = tmpDir();
    const targetFile = path.join(dir, 'lib', 'target.p');
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, '@CLASS\nTarget\n');
    const mainFile = path.join(dir, 'sub', 'main.p');
    fs.mkdirSync(path.dirname(mainFile), { recursive: true });
    const withLocals = [
      '@CLASS',
      'Main',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  ^use[lib/target.p]',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(mainFile, withLocals);
    const uri = pathToFileURL(mainFile).href;
    const targetUri = pathToFileURL(fs.realpathSync(targetFile)).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text: withLocals },
      });
      await client.request('workspace/symbol', { query: '' });
      const expectTargetLink = async () => {
        const response = await client.request('textDocument/documentLink', {
          textDocument: { uri },
        });
        expect(response.result).toEqual([
          expect.objectContaining({ target: targetUri }),
        ]);
      };
      await expectTargetLink();

      client.notify('textDocument/didChange', {
        textDocument: { uri, version: 2 },
        contentChanges: [
          {
            range: {
              start: { line: 2, character: 0 },
              end: { line: 4, character: 0 },
            },
            text: '',
          },
        ],
      });
      await expectTargetLink();

      client.notify('textDocument/didChange', {
        textDocument: { uri, version: 3 },
        contentChanges: [
          {
            range: {
              start: { line: 2, character: 0 },
              end: { line: 2, character: 0 },
            },
            text: '@OPTIONS\nlocals\n',
          },
        ],
      });
      await expectTargetLink();
    } finally {
      await client.close();
    }
  });

  it('streams workspace lint diagnostics and throttled progress before the final response', async () => {
    const dir = tmpDir();
    const files = ['a.p', 'b.p', 'c.p'];
    const uris = files.map((name) => pathToFileURL(path.join(dir, name)).href);
    fs.writeFileSync(path.join(dir, 'a.p'), '@CLASS\nA\n@run[]\n  $lA[1]\n');
    fs.writeFileSync(path.join(dir, 'b.p'), '@CLASS\nB\n@run[]\n  $result[ok]\n');
    fs.writeFileSync(path.join(dir, 'c.p'), '@CLASS\nC\n@run[]\n  $lC[1]\n');
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      const { id, response } = client.startRequest('parser3-apus/lintWorkspace', {});
      const responseMessage = await response;
      expect(responseMessage.error).toBeUndefined();
      const result = responseMessage.result;
      expect(result.cancelled).toBe(false);
      expect(result.summary.checkedFiles).toBe(3);

      const diagnosticsMessages = client.messages.filter(
        (message) =>
          message.kind === 'notification' &&
          message.method === 'textDocument/publishDiagnostics' &&
          uris.includes(message.params?.uri),
      );
      expect(diagnosticsMessages.map((message) => message.params.uri)).toEqual(uris);
      expect(diagnosticsMessages[0].params.diagnostics).toEqual(
        result.folders[0].files[0].diagnostics,
      );
      expect(diagnosticsMessages[1].params.diagnostics).toEqual([]);

      const progressMessages = client.messages.filter(
        (message) =>
          message.kind === 'notification' &&
          message.method === 'parser3-apus/lintWorkspaceProgress',
      );
      expect(progressMessages.length).toBeGreaterThanOrEqual(2);
      const firstProgress = progressMessages[0].params;
      expect(firstProgress.totalFiles).toBe(3);
      expect(firstProgress.summary.checkedFiles).toBe(1);
      expect(firstProgress.folders[0].files.map((file: any) => file.relativePath)).toEqual([
        'a.p',
      ]);
      const lastProgressEntry = progressMessages[progressMessages.length - 1];
      expect(lastProgressEntry.params).toEqual({
        folders: result.folders,
        summary: result.summary,
        totalFiles: 3,
        final: true,
      });
      expect(firstProgress.final).toBe(false);

      const firstProgressIndex = client.messages.indexOf(progressMessages[0]);
      const lastDiagnosticsIndex = client.messages.indexOf(
        diagnosticsMessages[diagnosticsMessages.length - 1],
      );
      const responseIndex = client.messages.findIndex(
        (message) => message.kind === 'response' && message.id === id,
      );
      const lastProgressIndex = client.messages.indexOf(lastProgressEntry);
      expect(firstProgressIndex).toBeLessThan(lastDiagnosticsIndex);
      expect(lastProgressIndex).toBeLessThan(responseIndex);
      expect(lastDiagnosticsIndex).toBeLessThan(responseIndex);
    } finally {
      await client.close();
    }
  });

  it('restores the previous diagnostics snapshot when lintWorkspace is cancelled mid-scan', async () => {
    const parent = tmpDir();
    const rootA = path.join(parent, 'rootA');
    const rootB = path.join(parent, 'rootB');
    fs.mkdirSync(rootA, { recursive: true });
    fs.mkdirSync(rootB, { recursive: true });
    const badText = (name: string): string => {
      const lines = ['@CLASS', name, '@run[]'];
      for (let i = 0; i < 20; i++) lines.push(`  $l${i}[1]`);
      return `${lines.join('\n')}\n`;
    };
    for (let i = 0; i < 80; i++) {
      const suffix = String(i).padStart(3, '0');
      fs.writeFileSync(path.join(rootA, `a${suffix}.p`), badText(`A${suffix}`));
      fs.writeFileSync(path.join(rootB, `b${suffix}.p`), badText(`B${suffix}`));
    }
    const openFile = path.join(rootB, 'open.p');
    const openText = badText('Open');
    fs.writeFileSync(openFile, openText);
    const openUri = pathToFileURL(openFile).href;
    const rootAUri = pathToFileURL(rootA).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [
          { uri: rootAUri, name: 'rootA' },
          { uri: pathToFileURL(rootB).href, name: 'rootB' },
        ],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: openUri, languageId: 'parser3', version: 1, text: openText },
      });
      const openDiagnostics = await client.waitForDiagnostics(openUri, (items) =>
        items.some((item) => item.code === 'missing-locals'),
      );

      const { id, response } = client.startRequest('parser3-apus/lintWorkspace', {});
      const firstProgress = await client.waitForNotification(
        'parser3-apus/lintWorkspaceProgress',
        (params) => params?.summary?.checkedFiles >= 1,
      );
      expect(firstProgress.totalFiles).toBe(160);
      client.cancelRequest(id);
      const responseMessage = await response;
      expect(responseMessage.error).toBeUndefined();
      expect(responseMessage.result.cancelled).toBe(true);
      expect(responseMessage.result.folders).toEqual([]);
      expect(responseMessage.result.summary.checkedFiles).toBe(0);

      const progressMessages = client.messages.filter(
        (message) =>
          message.kind === 'notification' &&
          message.method === 'parser3-apus/lintWorkspaceProgress',
      );
      const lastProgressEntry = progressMessages[progressMessages.length - 1];
      expect(lastProgressEntry.params.final).toBe(true);
      expect(lastProgressEntry.params.totalFiles).toBe(161);
      expect(lastProgressEntry.params.summary.checkedFiles).toBeGreaterThanOrEqual(1);
      expect(lastProgressEntry.params.summary.checkedFiles).toBeLessThan(161);

      const streamedClosed = client.messages.find(
        (message) =>
          message.kind === 'notification' &&
          message.method === 'textDocument/publishDiagnostics' &&
          message.params?.uri.startsWith(rootAUri) &&
          message.params.uri !== openUri &&
          message.params.diagnostics.length > 0,
      );
      expect(streamedClosed).toBeDefined();
      expect(client.latestDiagnostics(streamedClosed!.params.uri)).toEqual([]);
      expect(client.latestDiagnostics(openUri)).toEqual(openDiagnostics);

      const lastProgressIndex = client.messages.indexOf(lastProgressEntry);
      const responseIndex = client.messages.findIndex(
        (message) => message.kind === 'response' && message.id === id,
      );
      expect(lastProgressIndex).toBeLessThan(responseIndex);
      const restoreOpenIndex = client.messages.findIndex(
        (message, index) =>
          index < lastProgressIndex &&
          message.kind === 'notification' &&
          message.method === 'textDocument/publishDiagnostics' &&
          message.params?.uri === openUri,
      );
      expect(restoreOpenIndex).toBeGreaterThanOrEqual(0);
      let restoreClosedIndex = -1;
      for (let index = lastProgressIndex - 1; index >= 0; index--) {
        const message = client.messages[index]!;
        if (
          message.kind === 'notification' &&
          message.method === 'textDocument/publishDiagnostics' &&
          message.params?.uri === streamedClosed!.params.uri
        ) {
          restoreClosedIndex = index;
          break;
        }
      }
      expect(restoreClosedIndex).toBeGreaterThanOrEqual(0);
      expect(client.messages[restoreClosedIndex].params.diagnostics).toEqual([]);

      const afterCancel = await client.request('parser3-apus/lintWorkspace', {});
      expect(afterCancel.error).toBeUndefined();
      expect(afterCancel.result.cancelled).toBe(false);
      expect(afterCancel.result.summary.checkedFiles).toBe(161);
    } finally {
      await client.close();
    }
  });

  it('runs one active lintWorkspace scan and cancels concurrent requests without touching it', async () => {
    const dir = tmpDir();
    const badText = (name: string): string => {
      const lines = ['@CLASS', name, '@run[]'];
      for (let i = 0; i < 20; i++) lines.push(`  $l${i}[1]`);
      return `${lines.join('\n')}\n`;
    };
    for (let i = 0; i < 160; i++) {
      const suffix = String(i).padStart(3, '0');
      fs.writeFileSync(path.join(dir, `f${suffix}.p`), badText(`F${suffix}`));
    }
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      const { id: activeId, response: activeResponse } = client.startRequest(
        'parser3-apus/lintWorkspace',
        {},
      );
      const progress = await client.waitForNotification(
        'parser3-apus/lintWorkspaceProgress',
        (params) => params?.summary?.checkedFiles >= 1,
      );
      expect(progress.totalFiles).toBe(160);
      const checkedFile = progress.folders[0].files[0];
      const second = client.startRequest('parser3-apus/lintWorkspace', {});
      client.cancelRequest(second.id);
      const secondMessage = await second.response;
      expect(secondMessage.error).toBeUndefined();
      expect(secondMessage.result).toEqual({
        cancelled: true,
        folders: [],
        summary: {
          checkedFiles: 0,
          problemFiles: 0,
          problems: 0,
          errors: 0,
          warnings: 0,
          informations: 0,
        },
      });
      expect(
        client.messages.some((message) => message.kind === 'response' && message.id === activeId),
      ).toBe(false);
      expect(client.latestDiagnostics(checkedFile.uri)).toEqual(checkedFile.diagnostics);

      const activeMessage = await activeResponse;
      expect(activeMessage.error).toBeUndefined();
      expect(activeMessage.result.cancelled).toBe(false);
      expect(activeMessage.result.summary.checkedFiles).toBe(160);
      expect(activeMessage.result.folders[0].files).toHaveLength(160);
      const progressMessages = client.messages.filter(
        (message) =>
          message.kind === 'notification' &&
          message.method === 'parser3-apus/lintWorkspaceProgress',
      );
      expect(progressMessages.length).toBeGreaterThanOrEqual(2);
      expect(
        progressMessages.every(
          (message) =>
            message.params.totalFiles === 160 && message.params.summary.checkedFiles > 0,
        ),
      ).toBe(true);

      const repeat = await client.request('parser3-apus/lintWorkspace', {});
      expect(repeat.error).toBeUndefined();
      expect(repeat.result.cancelled).toBe(false);
      expect(repeat.result.summary.checkedFiles).toBe(160);
    } finally {
      await client.close();
    }
  });

  it('ignores gitignored files in indexing and checks, but resolves explicit links and lints them on demand', async () => {
    const dir = tmpDir();
    const localFile = path.join(dir, 'local.p');
    const generatedFile = path.join(dir, 'generated', 'bad.p');
    const keptFile = path.join(dir, 'kept.p');
    const useFile = path.join(dir, 'use.p');
    fs.mkdirSync(path.join(dir, 'generated'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.gitignore'), 'generated/\nlocal.p\n');
    const localText = '@CLASS\nLocal\n@run[]\n  $lLocked[1]\n';
    const keptText = '@CLASS\nKept\n@run[]\n  $lLocked[1]\n';
    const useText = '@USE\nlocal.p\n@CLASS\nUse\n@run[]\n  $result[ok]\n';
    fs.writeFileSync(localFile, localText);
    fs.writeFileSync(generatedFile, '@CLASS\nGenerated\n@run[]\n  $lLocked[1]\n');
    fs.writeFileSync(keptFile, keptText);
    fs.writeFileSync(useFile, useText);
    const localUri = pathToFileURL(localFile).href;
    const keptUri = pathToFileURL(keptFile).href;
    const useUri = pathToFileURL(useFile).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: localUri, languageId: 'parser3', version: 1, text: localText },
      });
      await client.waitForDiagnostics(localUri, (items) => items.length === 0);
      expect(client.latestDiagnostics(localUri)).toEqual([]);

      const semantic = await client.request('textDocument/semanticTokens/full', {
        textDocument: { uri: localUri },
      });
      expect(semantic.result.data).toEqual([]);

      const lintFile = await client.request('parser3-apus/lintFile', { uri: localUri });
      expect(lintFile.result).toMatchObject({ uri: localUri, relativePath: 'local.p' });
      expect(
        lintFile.result.diagnostics.some((item: any) => item.code === 'missing-locals'),
      ).toBe(true);

      client.notify('textDocument/didOpen', {
        textDocument: { uri: useUri, languageId: 'parser3', version: 1, text: useText },
      });
      await client.request('textDocument/definition', {
        textDocument: { uri: useUri },
        position: { line: 1, character: 0 },
      }).then((response) => {
        expect(
          Array.isArray(response.result) &&
            response.result.some((loc: { uri: string }) => loc.uri === localUri),
        ).toBe(true);
      });
      const symbols = await client.request('workspace/symbol', { query: 'Local' });
      expect(symbols.result).toEqual([]);

      const result = (await client.request('parser3-apus/lintWorkspace', {})).result;
      expect(result.cancelled).toBe(false);
      const byPath = new Map(
        result.folders[0].files.map((file: any) => [file.relativePath, file] as const),
      );
      expect([...byPath.keys()].sort()).toEqual(['kept.p', 'use.p']);
      expect(result.summary.checkedFiles).toBe(2);
      expect(
        byPath.get('kept.p')?.diagnostics.some(
          (item: any) => item.code === 'missing-locals',
        ),
      ).toBe(true);
      await client.waitForDiagnostics(keptUri, (items) =>
        items.some((item) => item.code === 'missing-locals'),
      );
    } finally {
      await client.close();
    }
  });

  it('applies nolint directives in Lint Workspace', async () => {
    const dir = tmpDir();
    const suppressedText = [
      '@CLASS',
      'Suppressed',
      '# nolint: missing-locals',
      '@run[]',
      '  $lLocked[1]',
      '',
    ].join('\n');
    const reportedText = [
      '@CLASS',
      'Reported',
      '# nolint: bogus',
      '@run[]',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'suppressed.p'), suppressedText);
    fs.writeFileSync(path.join(dir, 'reported.p'), reportedText);
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: {
          diagnostics: {
            rules: { ...onlyRule('missing-locals'), 'nolint-directive': 'warning' },
          },
        },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      const result = (await client.request('parser3-apus/lintWorkspace', {})).result;
      expect(result.cancelled).toBe(false);
      expect(result.summary).toMatchObject({
        checkedFiles: 2,
        problemFiles: 1,
        warnings: 1,
      });
      const byPath = new Map(
        result.folders[0].files.map((file: any) => [file.relativePath, file] as const),
      );
      expect(byPath.get('suppressed.p')?.diagnostics).toEqual([]);
      expect(byPath.get('reported.p')?.diagnostics).toEqual([
        expect.objectContaining({
          code: 'nolint-directive',
          severity: 2,
          range: expect.objectContaining({ start: { line: 2, character: 0 } }),
        }),
      ]);
    } finally {
      await client.close();
    }
  });

  it('applies .gitignore per workspace root in multi-root mode', async () => {
    const parent = tmpDir();
    const rootA = path.join(parent, 'rootA');
    const rootB = path.join(parent, 'rootB');
    fs.mkdirSync(rootA, { recursive: true });
    fs.mkdirSync(rootB, { recursive: true });
    fs.writeFileSync(path.join(rootA, '.gitignore'), 'a-ignored.p\n');
    fs.writeFileSync(path.join(rootA, 'a-ignored.p'), '@main[]\n$lA[1]\n');
    fs.writeFileSync(path.join(rootA, 'a-kept.p'), '@main[]\n$lA[1]\n');
    fs.writeFileSync(path.join(rootB, 'a-ignored.p'), '@main[]\n$lB[1]\n');
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [
          { uri: pathToFileURL(rootA).href, name: 'rootA' },
          { uri: pathToFileURL(rootB).href, name: 'rootB' },
        ],
      });
      client.notify('initialized', {});
      const result = (await client.request('parser3-apus/lintWorkspace', {})).result;
      expect(result.folders).toHaveLength(2);
      const byRoot = new Map(
        result.folders.map((folder: any) => [
          folder.root,
          folder.files.map((file: any) => file.relativePath).sort(),
        ]),
      );
      expect(byRoot.get(rootA)).toEqual(['a-kept.p']);
      expect(byRoot.get(rootB)).toEqual(['a-ignored.p']);
    } finally {
      await client.close();
    }
  });

  it('does not reload the workspace when an ignored file changes', async () => {
    const dir = tmpDir();
    const openFile = path.join(dir, 'open.p');
    const openText = '@CLASS\nOpen\n@run[]\n  $lLocked[1]\n';
    fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.p\n');
    fs.writeFileSync(openFile, openText);
    const openUri = pathToFileURL(openFile).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: openUri, languageId: 'parser3', version: 1, text: openText },
      });
      await client.waitForDiagnostics(openUri, (items) =>
        items.some((item) => item.code === 'missing-locals'),
      );
      await new Promise((resolve) => setTimeout(resolve, 600));
      const before = client.notificationCount('textDocument/publishDiagnostics', openUri);
      fs.writeFileSync(path.join(dir, 'ignored.p'), '@main[]\n$lIgnored[1]\n');
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(client.notificationCount('textDocument/publishDiagnostics', openUri)).toBe(before);
    } finally {
      await client.close();
    }
  });

  it('reloads the workspace and clears scan diagnostics when .gitignore changes', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'kept.p');
    const text = '@CLASS\nKept\n@run[]\n  $lLocked[1]\n';
    fs.writeFileSync(file, text);
    const uri = pathToFileURL(file).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      const before = (await client.request('parser3-apus/lintWorkspace', {})).result;
      expect(before.summary.checkedFiles).toBe(1);
      await client.waitForDiagnostics(uri, (items) =>
        items.some((item) => item.code === 'missing-locals'),
      );
      fs.writeFileSync(path.join(dir, '.gitignore'), 'kept.p\n');
      const diagnostics = await client.waitForDiagnostics(uri, (items) => items.length === 0);
      expect(diagnostics).toEqual([]);
      const after = (await client.request('parser3-apus/lintWorkspace', {})).result;
      expect(after.summary.checkedFiles).toBe(0);
    } finally {
      await client.close();
    }
  });

  it('lints a single file and clears published lint diagnostics', async () => {
    const dir = tmpDir();
    const first = path.join(dir, 'first.p');
    const second = path.join(dir, 'second.p');
    fs.writeFileSync(first, '@CLASS\nFirst\n@run[]\n  $lFirst[1]\n');
    fs.writeFileSync(second, '@CLASS\nSecond\n@run[]\n  $lSecond[1]\n');
    const firstUri = pathToFileURL(first).href;
    const secondUri = pathToFileURL(second).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('parser3-apus/lintWorkspace', {});
      await client.waitForDiagnostics(firstUri, (items) =>
        items.some((item) => item.code === 'missing-locals'),
      );
      await client.waitForDiagnostics(secondUri, (items) =>
        items.some((item) => item.code === 'missing-locals'),
      );
      const lintFile = await client.request('parser3-apus/lintFile', { uri: firstUri });
      expect(lintFile.result).toMatchObject({ uri: firstUri, relativePath: 'first.p' });
      expect(
        lintFile.result.diagnostics.some((item: any) => item.code === 'missing-locals'),
      ).toBe(true);
      await client.waitForDiagnostics(secondUri, (items) => items.length === 0);
      await client.waitForDiagnostics(firstUri, (items) =>
        items.some((item) => item.code === 'missing-locals'),
      );
      const cleared = await client.request('parser3-apus/clearLintDiagnostics', {});
      expect(cleared.result.cleared).toBeGreaterThanOrEqual(1);
      await client.waitForDiagnostics(firstUri, (items) => items.length === 0);
    } finally {
      await client.close();
    }
  });

  it('handles shutdown promptly during workspace indexing', async () => {
    const dir = tmpDir();
    for (let d = 0; d < 20; d++) {
      const sub = path.join(dir, `dir${d}`);
      fs.mkdirSync(sub, { recursive: true });
      for (let i = 0; i < 20; i++) {
        fs.writeFileSync(
          path.join(sub, `file${i}.p`),
          `@CLASS\nClass${d}_${i}\n@run[]\n  $result[ok]\n`,
        );
      }
    }
    const client = new LspClient();
    let finished = false;
    try {
      const init = client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      }).catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));
      const shutdown = await client.request('shutdown', null);
      expect(shutdown.error).toBeUndefined();
      client.notify('exit', null);
      await client.closeAfterExit();
      finished = true;
      await init;
    } finally {
      if (!finished) await client.close().catch(() => undefined);
    }
  });

  it('handles shutdown during workspace reload', async () => {
    const dir = tmpDir();
    const main = path.join(dir, 'main.p');
    fs.writeFileSync(main, '@CLASS\nMain\n@run[]\n  $result[ok]\n');
    const client = new LspClient();
    let finished = false;
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      for (let d = 0; d < 25; d++) {
        const sub = path.join(dir, `reload-dir${d}`);
        fs.mkdirSync(sub, { recursive: true });
        for (let i = 0; i < 25; i++) {
          fs.writeFileSync(
            path.join(sub, `file${i}.p`),
            `@CLASS\nReload${d}_${i}\n@run[]\n  $result[ok]\n`,
          );
        }
      }
      fs.writeFileSync(main, '@CLASS\nMain\n@run[]\n  $result[changed]\n');
      await new Promise((resolve) => setTimeout(resolve, 150));
      const shutdown = await client.request('shutdown', null);
      expect(shutdown.error).toBeUndefined();
      client.notify('exit', null);
      await client.closeAfterExit();
      finished = true;
    } finally {
      if (!finished) await client.close().catch(() => undefined);
    }
  });

  it('serves local document requests while workspace indexing runs', async () => {
    const dir = tmpDir();
    const target = path.join(dir, 'lib', 'target.p');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '@CLASS\nTarget\n@work[]\n');
    const mainText = '@USE\nlib/target.p\n@CLASS\nMain\n@run[]\n  $result[ok]\n';
    const main = path.join(dir, 'main.p');
    fs.writeFileSync(main, mainText);
    for (let d = 0; d < 20; d++) {
      const sub = path.join(dir, `other${d}`);
      fs.mkdirSync(sub, { recursive: true });
      for (let i = 0; i < 20; i++) {
        fs.writeFileSync(
          path.join(sub, `file${i}.p`),
          `@CLASS\nOther${d}_${i}\n@run[]\n  $result[ok]\n`,
        );
      }
    }
    const mainUri = pathToFileURL(main).href;
    const targetUri = pathToFileURL(target).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: mainUri, languageId: 'parser3', version: 1, text: mainText },
      });
      const symbols = await client.request('textDocument/documentSymbol', {
        textDocument: { uri: mainUri },
      });
      expect(symbols.result.map((symbol: any) => symbol.name)).toContain('Main');
      const semantic = await client.request('textDocument/semanticTokens/full', {
        textDocument: { uri: mainUri },
      });
      expect(semantic.result.data.length).toBeGreaterThan(0);
      const links = await client.request('textDocument/documentLink', {
        textDocument: { uri: mainUri },
      });
      expect(links.result).toEqual(
        expect.arrayContaining([expect.objectContaining({ target: targetUri })]),
      );
    } finally {
      await client.close();
    }
  });

  it('serves local hover and diagnostic quick fix while workspace indexing runs', async () => {
    const dir = tmpDir();
    const text = [
      '@CLASS',
      'pfLocalFast',
      '@run[]',
      '# marker',
      '  $result[ok]',
      '',
    ].join('\n');
    const file = path.join(dir, 'local.p');
    fs.writeFileSync(file, text);
    for (let d = 0; d < 20; d++) {
      const sub = path.join(dir, `other${d}`);
      fs.mkdirSync(sub, { recursive: true });
      for (let i = 0; i < 20; i++) {
        fs.writeFileSync(
          path.join(sub, `file${i}.p`),
          `@CLASS\nOther${d}_${i}\n@run[]\n  $result[ok]\n`,
        );
      }
    }
    const uri = pathToFileURL(file).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      const hover = await client.request('textDocument/hover', {
        textDocument: { uri },
        position: { line: 2, character: 1 },
      });
      expect(hover.result.contents.value).toContain('@run[]');
      const actions = await client.request('textDocument/codeAction', {
        textDocument: { uri },
        range: {
          start: { line: 3, character: 0 },
          end: { line: 3, character: 1 },
        },
        context: { diagnostics: [] },
      });
      expect(
        actions.result.some(
          (action: { title: string }) => action.title === 'Заменить «#» на «##»',
        ),
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('reloads the index when an indexed directory is removed', async () => {
    const dir = tmpDir();
    const sub = path.join(dir, 'v1.2');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'item.p'), '@CLASS\nDirClass\n@run[]\n');
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      const before = await client.request('workspace/symbol', { query: 'DirClass' });
      expect(before.result.some((symbol: any) => symbol.name === 'DirClass')).toBe(true);
      fs.rmSync(sub, { recursive: true, force: true });
      let removed = false;
      for (let i = 0; i < 40; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const response = await client.request('workspace/symbol', { query: 'DirClass' });
        if (response.result.length === 0) {
          removed = true;
          break;
        }
      }
      expect(removed).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('reports an empty workspace without Parser3 files', async () => {
    const dir = tmpDir();
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      const response = await client.request('parser3-apus/lintWorkspace', {});
      expect(response.result).toMatchObject({
        cancelled: false,
        summary: {
          checkedFiles: 0,
          problemFiles: 0,
          problems: 0,
        },
      });
    } finally {
      await client.close();
    }
  });

  it('suppresses undefined-local for caller variables created by resolved helpers', async () => {
    const dir = tmpDir();
    const helperFile = path.join(dir, 'helper.p');
    const useFile = path.join(dir, 'use.p');
    fs.writeFileSync(
      helperFile,
      [
        '@CLASS',
        'CallerHelper',
        '@tempFile[aPath;aVarName;aCode]',
        '  $caller.[$aVarName][$aPath]',
        '  $result[$aCode]',
        '@dollarHelper[aPath;aVarName;aCode]',
        '  $caller.$aVarName[$aPath]',
        '  $result[$aCode]',
        '@notHelper[aFirst;aVarName;aLast;aCode]',
        '  $result[$aCode]',
        '@literalHelper[aCode]',
        '  $caller.[fixedCallerVar][1]',
        '  $result[$aCode]',
        '',
      ].join('\n'),
    );
    const useText = [
      '@USE',
      'helper.p',
      '@CLASS',
      'CallerUser',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  ^CallerHelper:tempFile[/tmp;lTempDir]{',
      '    $lSeen[$lTempDir]',
      '    ^CallerHelper:tempFile[/tmp;lOther]{$lSeen[$lOther]}',
      '  }{',
      '    $lSeen[$lTempDir]',
      '  }',
      '  ^CallerHelper:notHelper[x;lTempName;y]{',
      '    $lSeen[$lTempName]',
      '  }',
      '  ^CallerHelper:literalHelper[]{',
      '    $lSeen[$fixedCallerVar]',
      '  }',
      '  ^CallerHelper:dollarHelper[/tmp;lDollarVar]{',
      '    $lSeen[$lDollarVar]',
      '  }',
      '',
    ].join('\n');
    fs.writeFileSync(useFile, useText);
    const uri = pathToFileURL(useFile).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('undefined-local') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text: useText },
      });
      const diagnostics = await client.waitForDiagnostics(
        uri,
        (items) => items.some((item) => item.code === 'undefined-local'),
      );
      expect(diagnostics.map((item: any) => item.range.start)).toEqual([
        { line: 14, character: 12 },
      ]);
      expect(diagnostics[0].message).toContain('$lTempName');
    } finally {
      await client.close();
    }
  });

  it('merges partial diagnostic settings over live configuration', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'partial.p');
    const text = [
      '@CLASS',
      'PartialCfg',
      '@run[aOptions]',
      '  $lOptions[^hash::create[]]',
      '  ^if($lOptions.contains[action]){^return[]}',
      '@CLASS',
      'NoLocalsPartial',
      '@run[]',
      '  $lLocked[1]',
      '',
    ].join('\n');
    fs.writeFileSync(file, text);
    const uri = pathToFileURL(file).href;
    const client = new LspClient();
    try {
      const rules: Record<string, string> = {
        'undefined-local': 'off',
        'implicit-self-field': 'off',
        'missing-locals': 'warning',
        'option-key': 'off',
        'untainted-html': 'off',
        'call-vs-construct': 'warning',
        'method-doc-marker': 'off',
      };
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      await client.waitForDiagnostics(
        uri,
        (items) =>
          items.some((item) => item.code === 'call-vs-construct') &&
          items.some((item) => item.code === 'missing-locals'),
      );
      client.notify('workspace/didChangeConfiguration', {
        settings: { diagnostics: { rules: { 'missing-locals': 'off' } } },
      });
      const diagnostics = await client.waitForDiagnostics(
        uri,
        (items) => !items.some((item) => item.code === 'missing-locals'),
      );
      expect(diagnostics.some((item: any) => item.code === 'call-vs-construct')).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('offers quick fixes for the first five diagnostic rules', async () => {
    const dir = tmpDir();
    const fixFile = path.join(dir, 'fix.p');
    const fixText = [
      '@CLASS',
      'QuickFixClass',
      '@OPTIONS',
      'locals',
      '@run[aParam]',
      '  $self.field[1]',
      '  $field',
      '  ${field}',
      '  $aParamm',
      '@CLASS',
      'NoLocalsFix',
      '@run[]',
      '  $lLocked[1]',
      '@CLASS',
      'BaseFix',
      '',
      '## Документация класса.',
      '',
      '@BASE',
      'QuickFixClass',
      '',
      '@run[]',
      '  $lLocked[1]',
      '@CLASS',
      'MethodDocsFix',
      '@run[]',
      '## Документация метода.',
      '  $lLocked[1]',
      '@CLASS',
      'StaticOptionsFix',
      '@OPTIONS',
      'static',
      '',
      '@run[]',
      '  $lLocked[1]',
      '',
    ].join('\n');
    const optsFile = path.join(dir, 'opts.p');
    const optsText = [
      '@CLASS',
      'OptsFix',
      '@run[aOptions]',
      '## aOptions.argName',
      '  $aOptions.agrName[1]',
      '@CLASS',
      'GetterOptions',
      '@GET_DEFAULT[aName]',
      '  $result[]',
      '@create[]',
      '  ^self.addFields[$.isAdmin[]]',
      '@run[aOptions]',
      '## aOptions.argName',
      '  $aOptions.agrName[1]',
      '@use[]',
      '  $self.sut[^GetterOptions::create[]]',
      '  ^self.sut.new[$.isAdmn(true)]',
      '@CLASS',
      'GetterChild',
      '@BASE',
      'GetterOptions',
      '@run[aOptions]',
      '## aOptions.argName',
      '  $aOptions.agrName[1]',
      '@CLASS',
      'ModuleGetterHost',
      '@create[]',
      '  ^self.assignModule[getter;mod_getter.p@ModGetter]',
      '@run[aOptions]',
      '## aOptions.argName',
      '  $aOptions.agrName[1]',
      '@CLASS',
      'MixinGetterHost',
      '@create[]',
      '  ^pfChainMixin:mixin[$self]',
      '@run[aOptions]',
      '## aOptions.argName',
      '  $aOptions.agrName[1]',
      '',
    ].join('\n');
    const modGetterFile = path.join(dir, 'mod_getter.p');
    const modGetterText = [
      '@CLASS',
      'ModGetter',
      '@GET_DEFAULT[aName]',
      '  $result[]',
      '@CLASS',
      'pfChainMixin',
      '@GET_DEFAULT[aName]',
      '  $result[]',
      '',
    ].join('\n');
    const pageFile = path.join(dir, 'page.pt');
    const pageText = [
      '@main[aData]',
      '<pre>^json:string[$aData]</pre>',
      '$lHash[^math:md5[$aData]]',
      '<pre>$lHash</pre>',
      '$lNow[^date::now[]]',
      '$lDate[^lNow.sql-string[]]',
      '<pre>$lDate</pre>',
      '$lText[plain]',
      '<pre>^lText.sql-string[]</pre>',
      '$lOrder[^lOrder.sql-string[]]',
      '$lOrder[^date::now[]]',
      '<pre>$lOrder</pre>',
      '',
    ].join('\n');
    const ormFile = path.join(dir, 'orm.p');
    const ormText = [
      '@CLASS',
      'OrmQuickFix',
      '@create[]',
      '  ^self.addFields[$.isAdmin[]]',
      '@use[]',
      '  $self.sut[^OrmQuickFix::create[]]',
      '  ^self.sut.new[$.IsAdmin(true)]',
      '',
    ].join('\n');
    fs.writeFileSync(fixFile, fixText);
    fs.writeFileSync(optsFile, optsText);
    fs.writeFileSync(modGetterFile, modGetterText);
    fs.writeFileSync(pageFile, pageText);
    fs.writeFileSync(ormFile, ormText);
    const fixUri = pathToFileURL(fixFile).href;
    const optsUri = pathToFileURL(optsFile).href;
    const modGetterUri = pathToFileURL(modGetterFile).href;
    const pageUri = pathToFileURL(pageFile).href;
    const ormUri = pathToFileURL(ormFile).href;
    const posOf = (text: string, needle: string, delta = 0) => {
      const index = text.indexOf(needle) + delta;
      const before = text.slice(0, index).split('\n');
      return { line: before.length - 1, character: before[before.length - 1]!.length };
    };
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      for (const [uri, text] of [
        [fixUri, fixText],
        [optsUri, optsText],
        [modGetterUri, modGetterText],
        [pageUri, pageText],
        [ormUri, ormText],
      ] as const) {
        client.notify('textDocument/didOpen', {
          textDocument: { uri, languageId: 'parser3', version: 1, text },
        });
      }
      const fixDiagnostics = await client.waitForDiagnostics(
        fixUri,
        (items) =>
          ['implicit-self-field', 'undefined-local'].every((code) =>
            items.some((item) => item.code === code),
          ) && items.filter((item) => item.code === 'missing-locals').length >= 2,
      );
      const actionAt = async (uri: string, position: { line: number; character: number }) =>
        (
          await client.request('textDocument/codeAction', {
            textDocument: { uri },
            range: { start: position, end: position },
            context: { diagnostics: [] },
          })
        ).result as Array<{ title: string; edit?: { changes: Record<string, any[]> } }>;

      const fieldPos = posOf(fixText, '$field', 1);
      const fieldActions = await actionAt(fixUri, fieldPos);
      const selfAction = fieldActions.find((a) => a.title === 'Заменить на $self.field');
      expect(selfAction?.edit?.changes[fixUri][0].newText).toBe('self.field');
      const bulkFieldAction = fieldActions.find(
        (a) => a.title === 'Заменить все «$field» на «$self.field» в\u00a0методе',
      );
      expect(bulkFieldAction?.edit?.changes[fixUri]).toHaveLength(2);

      const typoDiag = fixDiagnostics.find((item) => item.code === 'undefined-local');
      expect(typoDiag.range.start).toEqual(posOf(fixText, '$aParamm', 1));
      const typoActions = await actionAt(fixUri, typoDiag.range.start);
      const renameAction = typoActions.find((a) => a.title === 'Заменить на $aParam');
      expect(renameAction?.edit?.changes[fixUri][0].newText).toBe('aParam');

      const applyFix = (text: string, action: { edit?: { changes: Record<string, any[]> } }) => {
        const edit = action.edit?.changes[fixUri][0];
        if (!edit) return undefined;
        const offsetOf = (position: { line: number; character: number }) =>
          text
            .split('\n')
            .slice(0, position.line)
            .reduce((sum, line) => sum + line.length + 1, 0) + position.character;
        const start = offsetOf(edit.range.start);
        const end = offsetOf(edit.range.end);
        return `${text.slice(0, start)}${edit.newText}${text.slice(end)}`;
      };
      const localsActionFor = async (className: string) => {
        const actions = await actionAt(fixUri, posOf(fixText, className));
        return actions.find((a) => a.title === 'Добавить @OPTIONS locals');
      };
      const noLocalsAction = await localsActionFor('NoLocalsFix');
      expect(applyFix(fixText, noLocalsAction!)).toContain(
        '@CLASS\nNoLocalsFix\n\n@OPTIONS\nlocals\n\n@run[]',
      );
      const baseFixAction = await localsActionFor('BaseFix');
      const baseFixResult = applyFix(fixText, baseFixAction!);
      expect(baseFixResult).toContain(
        '@BASE\nQuickFixClass\n\n@OPTIONS\nlocals\n\n@run[]',
      );
      expect(baseFixResult).toContain(
        '@CLASS\nBaseFix\n\n## Документация класса.\n\n@BASE\nQuickFixClass',
      );
      const methodDocsAction = await localsActionFor('MethodDocsFix');
      expect(applyFix(fixText, methodDocsAction!)).toContain(
        '@CLASS\nMethodDocsFix\n\n@OPTIONS\nlocals\n\n@run[]\n## Документация метода.',
      );
      const staticLocalsAction = await localsActionFor('StaticOptionsFix');
      expect(applyFix(fixText, staticLocalsAction!)).toContain(
        '@OPTIONS\nstatic\nlocals\n\n@run[]',
      );

      const optsDiagnostics = await client.waitForDiagnostics(
        optsUri,
        (items) => items.some((item) => item.code === 'option-key'),
      );
      const optsOptionKey = optsDiagnostics.filter((item) => item.code === 'option-key');
      expect(optsOptionKey).toHaveLength(1);
      expect(
        optsDiagnostics.filter((item) => item.code === 'method-doc-args'),
      ).toHaveLength(5);
      const untitledUri = 'untitled:GetterDoc';
      const untitledText = [
        '@CLASS',
        'UntitledGetter',
        '@GET_DEFAULT[aName]',
        '  $result[]',
        '@run[aOptions]',
        '## aOptions.argName',
        '  $aOptions.agrName[1]',
        '@CLASS',
        'UntitledNoGetter',
        '@run[aOptions]',
        '## aOptions.argName',
        '  $aOptions.agrName[1]',
        '',
      ].join('\n');
      client.notify('textDocument/didOpen', {
        textDocument: { uri: untitledUri, languageId: 'parser3', version: 1, text: untitledText },
      });
      const untitledDiagnostics = await client.waitForDiagnostics(
        untitledUri,
        (items) => items.length > 0,
      );
      expect(untitledDiagnostics).toHaveLength(1);
      expect(untitledDiagnostics[0].code).toBe('option-key');
      expect(untitledDiagnostics[0].range.start.line).toBe(11);
      const optsActions = await actionAt(optsUri, optsOptionKey[0].range.start);
      const optsAction = optsActions.find((a) => a.title === 'Заменить на «argName»');
      expect(optsAction?.edit?.changes[optsUri][0].newText).toBe('argName');

      const ormDiagnostics = await client.waitForDiagnostics(
        ormUri,
        (items) => items.some((item) => item.code === 'option-key'),
      );
      const ormActions = await actionAt(ormUri, ormDiagnostics[0].range.start);
      const ormAction = ormActions.find((a) => a.title === 'Заменить на «isAdmin»');
      expect(ormAction?.edit?.changes[ormUri][0].newText).toBe('isAdmin');

      const pageDiagnostics = await client.waitForDiagnostics(
        pageUri,
        (items) => items.filter((item) => item.code === 'untainted-html').length >= 1,
      );
      expect(pageDiagnostics).toHaveLength(1);
      expect(pageDiagnostics[0].range.start.line).toBe(1);
      const pageActions = await actionAt(pageUri, pageDiagnostics[0].range.start);
      const taintAction = pageActions.find((a) => a.title === 'Обернуть в ^taint[…]');
      expect(taintAction?.edit?.changes[pageUri][0].newText).toBe(
        '^taint[^json:string[$aData]]',
      );
      const mathActions = await actionAt(pageUri, posOf(pageText, '^math:md5'));
      expect(
        mathActions.find((a) => a.title === 'Обернуть в ^taint[…]'),
      ).toBeUndefined();
      const dateActions = await actionAt(pageUri, posOf(pageText, '^lNow.sql-string', 1));
      expect(
        dateActions.find((a) => a.title === 'Обернуть в ^taint[…]'),
      ).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it('publishes call-vs-construct diagnostics and honors rule settings', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'main.p');
    const text = [
      '@CLASS',
      'ActionList',
      '@OPTIONS',
      'locals',
      '@check[aOptions]',
      '  $lOptions[^hash::create[]]',
      '  $self._optionActions[^hash::create[]]',
      '  ^if($lOptions.contains[action]){',
      '    ^if($self._optionActions.contains[action]){^return[]}',
      '    $unknownReceiver.contains[action]',
      '    $self.prog[$lOptions.action]',
      '    $ns.[count]',
      '    $hash.[$key]',
      '    $$name',
      '    ${name}',
      '    ^self.[$name][]',
      '    ^process{ $x.contains[$y] }',
      '    ^eval($x.contains[$y])',
      '    ^if(^lOptions.contains[action]){^return[]}',
      '  }',
      '',
    ].join('\n');
    fs.writeFileSync(file, text);
    const uri = pathToFileURL(file).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: {
          diagnostics: {
            rules: {
              'undefined-local': 'off',
              'implicit-self-field': 'off',
              'missing-locals': 'off',
              'option-key': 'off',
              'untainted-html': 'off',
              'call-vs-construct': 'warning',
              'method-doc-marker': 'off',
            },
          },
        },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      const diagnostics = await client.waitForDiagnostics(
        uri,
        (items) => items.filter((item) => item.code === 'call-vs-construct').length >= 2,
      );
      expect(diagnostics).toHaveLength(2);
      expect(diagnostics[0]).toMatchObject({
        code: 'call-vs-construct',
        source: 'parser3-apus',
        severity: 2,
        range: {
          start: { line: 7, character: 16 },
          end: { line: 7, character: 24 },
        },
      });
      expect(diagnostics[1]).toMatchObject({
        code: 'call-vs-construct',
        source: 'parser3-apus',
        severity: 2,
        range: {
          start: { line: 8, character: 29 },
          end: { line: 8, character: 37 },
        },
      });

      client.notify('workspace/didChangeConfiguration', {
        settings: { diagnostics: { rules: onlyRule('call-vs-construct', 'off') } },
      });
      await client.waitForDiagnostics(uri, (items) => items.length === 0);
      client.notify('workspace/didChangeConfiguration', {
        settings: { diagnostics: { rules: onlyRule('call-vs-construct', 'warning') } },
      });
      await client.waitForDiagnostics(
        uri,
        (items) => items.filter((item) => item.code === 'call-vs-construct').length >= 2,
      );
      client.notify('workspace/didChangeConfiguration', {
        settings: { other: true },
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(
        client
          .latestDiagnostics(uri)
          ?.filter((item: any) => item.code === 'call-vs-construct'),
      ).toHaveLength(2);

      client.notify('textDocument/didChange', {
        textDocument: { uri, version: 2 },
        contentChanges: [
          {
            range: {
              start: { line: 7, character: 6 },
              end: { line: 7, character: 7 },
            },
            text: '^',
          },
          {
            range: {
              start: { line: 8, character: 8 },
              end: { line: 8, character: 9 },
            },
            text: '^',
          },
        ],
      });
      await client.waitForDiagnostics(uri, (items) => items.length === 0);
    } finally {
      await client.close();
    }

    const infoClient = new LspClient();
    try {
      await infoClient.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: {
          diagnostics: {
            rules: {
              'undefined-local': 'off',
              'implicit-self-field': 'off',
              'missing-locals': 'off',
              'option-key': 'off',
              'untainted-html': 'off',
              'call-vs-construct': 'information',
              'method-doc-marker': 'off',
            },
          },
        },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      infoClient.notify('initialized', {});
      infoClient.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      const infoDiagnostics = await infoClient.waitForDiagnostics(
        uri,
        (items) => items.some((item) => item.code === 'call-vs-construct'),
      );
      expect(infoDiagnostics[0]).toMatchObject({
        code: 'call-vs-construct',
        source: 'parser3-apus',
        severity: 3,
      });
    } finally {
      await infoClient.close();
    }

    const offClient = new LspClient();
    try {
      await offClient.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: {
          diagnostics: {
            rules: {
              'undefined-local': 'off',
              'implicit-self-field': 'off',
              'missing-locals': 'off',
              'option-key': 'off',
              'untainted-html': 'off',
              'call-vs-construct': 'off',
              'method-doc-marker': 'off',
            },
          },
        },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      offClient.notify('initialized', {});
      offClient.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      const emitted = await offClient.waitForDiagnostics(uri, () => true);
      expect(emitted).toEqual([]);
    } finally {
      await offClient.close();
    }
  });

  it('lints fresh text on immediate lintFile after didChange and clears other diagnostics', async () => {
    const dir = tmpDir();
    const target = path.join(dir, 'target.p');
    const other = path.join(dir, 'other.p');
    const cleanText = [
      '@CLASS',
      'Target',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(target, cleanText);
    fs.writeFileSync(
      other,
      ['@CLASS', 'OtherBad', '@run[]', '  $lOther[1]', ''].join('\n'),
    );
    const targetUri = pathToFileURL(target).href;
    const otherUri = pathToFileURL(other).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      client.notify('textDocument/didOpen', {
        textDocument: {
          uri: otherUri,
          languageId: 'parser3',
          version: 1,
          text: fs.readFileSync(other, 'utf8'),
        },
      });
      await client.waitForDiagnostics(otherUri, (items) =>
        items.some((item: any) => item.code === 'missing-locals'),
      );
      client.notify('textDocument/didOpen', {
        textDocument: { uri: targetUri, languageId: 'parser3', version: 1, text: cleanText },
      });
      await client.request('workspace/symbol', { query: '' });
      await new Promise((resolve) => setTimeout(resolve, 80));

      const firstBad = ['@CLASS', 'FirstBad', '@run[]', '  $lOne[1]', ''].join('\n');
      const secondBad = ['@CLASS', 'SecondBad', '@run[]', '  $lTwo[1]', ''].join('\n');
      client.notify('textDocument/didChange', {
        textDocument: { uri: targetUri, version: 2 },
        contentChanges: [{ text: firstBad }],
      });
      client.notify('textDocument/didChange', {
        textDocument: { uri: targetUri, version: 3 },
        contentChanges: [{ text: secondBad }],
      });
      const response = await client.request('parser3-apus/lintFile', { uri: targetUri });
      expect(response.result).toMatchObject({ uri: targetUri, relativePath: 'target.p' });
      expect(
        response.result.diagnostics.some(
          (item: any) =>
            item.code === 'missing-locals' && item.message.includes('SecondBad'),
        ),
      ).toBe(true);
      expect(
        response.result.diagnostics.some((item: any) => item.message.includes('FirstBad')),
      ).toBe(false);
      await client.waitForDiagnostics(
        targetUri,
        (items) =>
          items.some(
            (item: any) =>
              item.code === 'missing-locals' && item.message.includes('SecondBad'),
          ),
      );
      await client.waitForDiagnostics(otherUri, (items) => items.length === 0);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const targetPublications = client.notificationCount(
        'textDocument/publishDiagnostics',
        targetUri,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        client.notificationCount('textDocument/publishDiagnostics', targetUri),
      ).toBe(targetPublications);
      expect(targetPublications).toBeGreaterThanOrEqual(2);
      expect(
        client
          .latestDiagnostics(targetUri)
          ?.some((item: any) => item.code === 'missing-locals'),
      ).toBe(true);
      expect(client.latestDiagnostics(otherUri)).toEqual([]);

      const [first, second] = await Promise.all([
        client.request('parser3-apus/lintFile', { uri: targetUri }),
        client.request('parser3-apus/lintFile', { uri: targetUri }),
      ]);
      for (const result of [first.result, second.result]) {
        expect(
          result.diagnostics.some((item: any) => item.code === 'missing-locals'),
        ).toBe(true);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        client
          .latestDiagnostics(targetUri)
          ?.some((item: any) => item.code === 'missing-locals'),
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('lints closed files from disk, waits for didClose overlay removal and handles deleted files', async () => {
    const dir = tmpDir();
    const overlay = path.join(dir, 'overlay.p');
    const closed = path.join(dir, 'closed.p');
    const deleted = path.join(dir, 'deleted.p');
    const template = path.join(dir, 'view.pt');
    fs.writeFileSync(overlay, ['@CLASS', 'OverlayDisk', '@run[]', '  $lDisk[1]', ''].join('\n'));
    fs.writeFileSync(template, '@main[]\n<div>ok</div>\n');
    fs.writeFileSync(
      closed,
      ['@CLASS', 'ClosedOld', '@run[]', '  $lOld[1]', ''].join('\n'),
    );
    fs.writeFileSync(
      deleted,
      ['@CLASS', 'DeletedBad', '@run[]', '  $lDeleted[1]', ''].join('\n'),
    );
    const overlayUri = pathToFileURL(overlay).href;
    const closedUri = pathToFileURL(closed).href;
    const deletedUri = pathToFileURL(deleted).href;
    const templateUri = pathToFileURL(template).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      fs.writeFileSync(
        closed,
        ['@CLASS', 'ClosedNew', '@run[]', '  $lChanged[1]', ''].join('\n'),
      );
      const closedResult = await client.request('parser3-apus/lintFile', { uri: closedUri });
      expect(closedResult.result).toMatchObject({ uri: closedUri, relativePath: 'closed.p' });
      expect(
        closedResult.result.diagnostics.some(
          (item: any) =>
            item.code === 'missing-locals' && item.message.includes('ClosedNew'),
        ),
      ).toBe(true);

      const openCleanText = [
        '@CLASS',
        'OverlayOpen',
        '@OPTIONS',
        'locals',
        '@run[]',
        '  $result[ok]',
        '',
      ].join('\n');
      client.notify('textDocument/didOpen', {
        textDocument: { uri: overlayUri, languageId: 'parser3', version: 1, text: openCleanText },
      });
      const openLint = await client.request('parser3-apus/lintFile', { uri: overlayUri });
      expect(openLint.result.diagnostics).toEqual([]);
      client.notify('textDocument/didClose', { textDocument: { uri: overlayUri } });
      const closedOverlay = await client.request('parser3-apus/lintFile', { uri: overlayUri });
      expect(
        closedOverlay.result.diagnostics.some(
          (item: any) =>
            item.code === 'missing-locals' && item.message.includes('OverlayDisk'),
        ),
      ).toBe(true);

      fs.writeFileSync(template, '@main[]\n  ^foo\n');
      const templateResult = await client.request('parser3-apus/lintFile', { uri: templateUri });
      expect(templateResult.result).toMatchObject({ uri: templateUri, relativePath: 'view.pt' });
      expect(
        templateResult.result.diagnostics.some(
          (item: any) => item.code === 'missing-call-arguments',
        ),
      ).toBe(true);

      fs.unlinkSync(deleted);
      const deletedResult = await client.request('parser3-apus/lintFile', { uri: deletedUri });
      expect(deletedResult.result).toBeNull();
    } finally {
      await client.close();
    }
  });

  it('returns null for unindexed closed files after clearing diagnostics but not for invalid requests', async () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.p\n');
    const ignored = path.join(dir, 'ignored.p');
    const other = path.join(dir, 'other.p');
    fs.writeFileSync(ignored, ['@CLASS', 'Ignored', '@run[]', '  $lIgnored[1]', ''].join('\n'));
    fs.writeFileSync(other, ['@CLASS', 'OtherBad', '@run[]', '  $lOther[1]', ''].join('\n'));
    const ignoredUri = pathToFileURL(ignored).href;
    const otherUri = pathToFileURL(other).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      client.notify('textDocument/didOpen', {
        textDocument: {
          uri: otherUri,
          languageId: 'parser3',
          version: 1,
          text: fs.readFileSync(other, 'utf8'),
        },
      });
      await client.waitForDiagnostics(otherUri, (items) =>
        items.some((item: any) => item.code === 'missing-locals'),
      );
      const invalid = await client.request('parser3-apus/lintFile', {});
      expect(invalid.result).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        client
          .latestDiagnostics(otherUri)
          ?.some((item: any) => item.code === 'missing-locals'),
      ).toBe(true);

      const ignoredClosed = await client.request('parser3-apus/lintFile', { uri: ignoredUri });
      expect(ignoredClosed.result).toBeNull();
      await client.waitForDiagnostics(otherUri, (items) => items.length === 0);

      const ignoredText = fs.readFileSync(ignored, 'utf8');
      client.notify('textDocument/didOpen', {
        textDocument: { uri: ignoredUri, languageId: 'parser3', version: 1, text: ignoredText },
      });
      const ignoredOpen = await client.request('parser3-apus/lintFile', { uri: ignoredUri });
      expect(ignoredOpen.result).toMatchObject({ uri: ignoredUri, relativePath: 'ignored.p' });
      expect(
        ignoredOpen.result.diagnostics.some((item: any) => item.code === 'missing-locals'),
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('lints an open untitled document when no workspace folder is open', async () => {
    const client = new LspClient();
    const uri = 'untitled:NoWorkspace.p';
    const text = '@main[]\n$v["unterminated\n';
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text },
      });
      await client.waitForDiagnostics(uri, (items) =>
        items.some((item: any) => item.code === 'unterminated-group'),
      );
      const result = await client.request('parser3-apus/lintFile', { uri });
      expect(result.result).toMatchObject({ uri, relativePath: uri });
      expect(
        result.result.diagnostics.some((item: any) => item.code === 'unterminated-group'),
      ).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        client
          .latestDiagnostics(uri)
          ?.some((item: any) => item.code === 'unterminated-group'),
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('serializes lintFile with active lintWorkspace and takes the latest didChange version', async () => {
    const dir = tmpDir();
    const target = path.join(dir, 'target.p');
    const cleanText = [
      '@CLASS',
      'Target',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(target, cleanText);
    for (let i = 0; i < 24; i++) {
      fs.writeFileSync(
        path.join(dir, `f${String(i).padStart(2, '0')}.p`),
        `@CLASS\nFile${i}\n@run[]\n  $result[ok]\n`,
      );
    }
    const firstFileUri = pathToFileURL(path.join(dir, 'f00.p')).href;
    const targetUri = pathToFileURL(target).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: targetUri, languageId: 'parser3', version: 1, text: cleanText },
      });
      await client.request('workspace/symbol', { query: '' });
      const { response: workspaceResponse } = client.startRequest(
        'parser3-apus/lintWorkspace',
        {},
      );
      await client.waitForNotification(
        'textDocument/publishDiagnostics',
        (params: any) => params.uri === firstFileUri,
      );
      const firstBad = ['@CLASS', 'FirstWait', '@run[]', '  $lOne[1]', ''].join('\n');
      const secondBad = ['@CLASS', 'SecondWait', '@run[]', '  $lTwo[1]', ''].join('\n');
      client.notify('textDocument/didChange', {
        textDocument: { uri: targetUri, version: 2 },
        contentChanges: [{ text: firstBad }],
      });
      const lintFilePromise = client.request('parser3-apus/lintFile', { uri: targetUri });
      client.notify('textDocument/didChange', {
        textDocument: { uri: targetUri, version: 3 },
        contentChanges: [{ text: secondBad }],
      });
      const lintFile = await lintFilePromise;
      expect(
        lintFile.result.diagnostics.some(
          (item: any) =>
            item.code === 'missing-locals' && item.message.includes('SecondWait'),
        ),
      ).toBe(true);
      expect(
        lintFile.result.diagnostics.some((item: any) => item.message.includes('FirstWait')),
      ).toBe(false);
      const workspaceResult = await workspaceResponse;
      expect(workspaceResult.error).toBeUndefined();
      expect(workspaceResult.result.cancelled).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const latest = client.latestDiagnostics(targetUri) ?? [];
      expect(
        latest.some(
          (item: any) =>
            item.code === 'missing-locals' && item.message.includes('SecondWait'),
        ),
      ).toBe(true);
      expect(latest.some((item: any) => item.message.includes('FirstWait'))).toBe(false);

      const thirdBad = ['@CLASS', 'ThirdWait', '@run[]', '  $lThree[1]', ''].join('\n');
      client.notify('textDocument/didChange', {
        textDocument: { uri: targetUri, version: 4 },
        contentChanges: [{ text: thirdBad }],
      });
      const lintFileStart = client.startRequest('parser3-apus/lintFile', { uri: targetUri });
      const workspaceStart = client.startRequest('parser3-apus/lintWorkspace', {});
      const [thirdLintFile, thirdWorkspace] = await Promise.all([
        lintFileStart.response,
        workspaceStart.response,
      ]);
      expect(
        thirdLintFile.result.diagnostics.some(
          (item: any) =>
            item.code === 'missing-locals' && item.message.includes('ThirdWait'),
        ),
      ).toBe(true);
      expect(thirdWorkspace.result.cancelled).toBe(false);
      const lintFileResponseIndex = client.messages.findIndex(
        (message) => message.kind === 'response' && message.id === lintFileStart.id,
      );
      const workspaceResponseIndex = client.messages.findIndex(
        (message) => message.kind === 'response' && message.id === workspaceStart.id,
      );
      expect(lintFileResponseIndex).toBeGreaterThanOrEqual(0);
      expect(workspaceResponseIndex).toBeGreaterThan(lintFileResponseIndex);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        (client.latestDiagnostics(targetUri) ?? []).some(
          (item: any) =>
            item.code === 'missing-locals' && item.message.includes('ThirdWait'),
        ),
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('handles didChangeWorkspaceFolders with capability and updates symbols, lint and watchers', async () => {
    const parent = tmpDir();
    const dirA = path.join(parent, 'a');
    const dirB = path.join(parent, 'b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    const aFile = path.join(dirA, 'a.p');
    const bFile = path.join(dirB, 'b.p');
    const closedFile = path.join(dirB, 'closed.p');
    fs.mkdirSync(path.join(dirB, '.parser3-apus'), { recursive: true });
    fs.writeFileSync(
      path.join(dirB, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        project: { documentRoot: '.', classPathRoots: [], include: ['**/*.p'], exclude: [] },
      }),
    );
    fs.writeFileSync(aFile, '@CLASS\nAlpha\n@run[]\n  $result[ok]\n');
    fs.writeFileSync(bFile, '@CLASS\nBeta\n@run[]\n  $lLocked[1]\n');
    fs.writeFileSync(closedFile, '@CLASS\nClosedBeta\n@run[]\n  $lClosed[1]\n');
    const linkA = path.join(parent, 'link-a');
    const linkB = path.join(parent, 'link-b');
    fs.symlinkSync(dirA, linkA, 'dir');
    fs.symlinkSync(dirB, linkB, 'dir');
    const bUri = pathToFileURL(bFile).href;
    const closedUri = pathToFileURL(closedFile).href;
    const client = new LspClient();
    const waitForSymbols = async (
      predicate: (symbols: any[]) => boolean,
      timeout = 5000,
    ): Promise<any[]> => {
      const deadline = Date.now() + timeout;
      for (;;) {
        const response = await client.request('workspace/symbol', { query: '' });
        const symbols = response.result ?? [];
        if (predicate(symbols)) return symbols;
        if (Date.now() > deadline) {
          throw new Error(`timeout waiting for workspace symbols: ${JSON.stringify(symbols)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: { workspace: { workspaceFolders: true } },
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [
          { uri: pathToFileURL(`${dirA}${path.sep}`).href, name: 'a' },
          { uri: pathToFileURL(`${linkA}${path.sep}`).href, name: 'a-link' },
        ],
      });
      client.notify('initialized', {});
      client.notify('initialized', {});
      const initial = await waitForSymbols((symbols) =>
        symbols.some((symbol) => symbol.name === 'Alpha'),
      );
      expect(initial.some((symbol) => symbol.name === 'Beta')).toBe(false);
      expect(
        client.messages.filter(
          (message) => message.kind === 'request' && message.method === 'client/registerCapability',
        ),
      ).toEqual([]);
      const initialLint = await client.request('parser3-apus/lintWorkspace', {});
      expect(initialLint.result.folders).toHaveLength(1);
      expect(initialLint.result.folders[0].root).toBe(dirA);

      client.notify('workspace/didChangeWorkspaceFolders', {
        event: {
          added: [
            { uri: pathToFileURL(`${linkB}${path.sep}`).href, name: 'b-link' },
            { uri: pathToFileURL(dirB).href, name: 'b' },
          ],
          removed: [],
        },
      });
      const added = await waitForSymbols((symbols) =>
        symbols.some((symbol) => symbol.name === 'Beta'),
      );
      expect(added.some((symbol) => symbol.name === 'Alpha')).toBe(true);
      const addedLint = await client.request('parser3-apus/lintWorkspace', {});
      expect(addedLint.result.folders.map((folder: any) => folder.root).sort()).toEqual(
        [dirA, linkB].sort(),
      );
      const bFolder = addedLint.result.folders.find((folder: any) => folder.root === linkB);
      expect(
        bFolder?.files.map((file: any) => file.relativePath).sort(),
      ).toEqual(['b.p', 'closed.p']);
      expect(bFolder?.files.map((file: any) => file.uri).sort()).toEqual(
        [
          pathToFileURL(path.join(linkB, 'b.p')).href,
          pathToFileURL(path.join(linkB, 'closed.p')).href,
        ].sort(),
      );
      expect(
        bFolder?.files.every((file: any) =>
          file.diagnostics.some((diagnostic: any) => diagnostic.code === 'missing-locals'),
        ),
      ).toBe(true);
      const linkBClosedUri = pathToFileURL(path.join(linkB, 'closed.p')).href;
      const closedDiagnostics = await client.waitForDiagnostics(linkBClosedUri, (items) =>
        items.some((item: any) => item.code === 'missing-locals'),
      );
      expect(closedDiagnostics.length).toBeGreaterThan(0);

      fs.writeFileSync(bFile, '@CLASS\nBetaWatched\n@run[]\n  $result[ok]\n');
      await waitForSymbols(
        (symbols) => symbols.some((symbol) => symbol.name === 'BetaWatched'),
        6000,
      );

      client.notify('workspace/didChangeWorkspaceFolders', {
        event: {
          added: [],
          removed: [{ uri: pathToFileURL(linkB).href, name: 'b-link' }],
        },
      });
      await waitForSymbols(
        (symbols) => symbols.some((symbol) => symbol.name === 'BetaWatched'),
      );
      const migratedDiagnostics = await client.waitForDiagnostics(closedUri, (items) =>
        items.some((item: any) => item.code === 'missing-locals'),
      );
      expect(migratedDiagnostics.length).toBeGreaterThan(0);
      const migratedLint = await client.request('parser3-apus/lintWorkspace', {});
      expect(migratedLint.result.folders.map((folder: any) => folder.root).sort()).toEqual(
        [dirA, dirB].sort(),
      );

      client.notify('workspace/didChangeWorkspaceFolders', {
        event: {
          added: [],
          removed: [{ uri: pathToFileURL(dirB).href, name: 'b' }],
        },
      });
      await waitForSymbols(
        (symbols) =>
          !symbols.some((symbol) => symbol.name === 'Beta' || symbol.name === 'BetaWatched'),
      );
      await client.waitForDiagnostics(closedUri, (items) => items.length === 0);
      const removedLint = await client.request('parser3-apus/lintWorkspace', {});
      expect(removedLint.result.folders).toHaveLength(1);
      expect(removedLint.result.folders[0].root).toBe(dirA);

      fs.writeFileSync(bFile, '@CLASS\nBetaAfterRemove\n@run[]\n  $result[ok]\n');
      await new Promise((resolve) => setTimeout(resolve, 400));
      const afterRemove = await client.request('workspace/symbol', { query: 'BetaAfterRemove' });
      expect(afterRemove.result).toEqual([]);
      expect(
        client.messages.filter(
          (message) => message.kind === 'request' && message.method === 'client/registerCapability',
        ),
      ).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('keeps local diagnostics for open documents after their workspace folder is removed', async () => {
    const parent = tmpDir();
    const dirA = path.join(parent, 'a');
    const dirB = path.join(parent, 'b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(path.join(dirA, 'a.p'), '@CLASS\nAlpha\n@run[]\n  $result[ok]\n');
    const openFile = path.join(dirB, 'open.p');
    const openText = [
      '@CLASS',
      'OpenBeta',
      '@OPTIONS',
      'locals',
      '@run[aParam]',
      '  $lMissingRef',
      '  ^foo',
      '',
    ].join('\n');
    fs.writeFileSync(openFile, openText);
    const openUri = pathToFileURL(openFile).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: { workspace: { workspaceFolders: true } },
        initializationOptions: { diagnostics: { rules: onlyRule('undefined-local') } },
        workspaceFolders: [{ uri: pathToFileURL(dirA).href, name: 'a' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      client.notify('workspace/didChangeWorkspaceFolders', {
        event: {
          added: [{ uri: pathToFileURL(dirB).href, name: 'b' }],
          removed: [],
        },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: openUri, languageId: 'parser3', version: 1, text: openText },
      });
      const withProject = await client.waitForDiagnostics(
        openUri,
        (items) =>
          items.some((item: any) => item.code === 'undefined-local') &&
          items.some((item: any) => item.code === 'missing-call-arguments'),
      );
      expect(withProject.length).toBeGreaterThanOrEqual(2);

      client.notify('workspace/didChangeWorkspaceFolders', {
        event: {
          added: [],
          removed: [{ uri: pathToFileURL(dirB).href, name: 'b' }],
        },
      });
      const localOnly = await client.waitForDiagnostics(
        openUri,
        (items) =>
          items.some((item: any) => item.code === 'missing-call-arguments') &&
          !items.some((item: any) => item.code === 'undefined-local'),
      );
      expect(localOnly.some((item: any) => item.code === 'missing-call-arguments')).toBe(true);
      expect(localOnly.some((item: any) => item.code === 'undefined-local')).toBe(false);
    } finally {
      await client.close();
    }
  });

  it('normalizes rootUri and rootPath symlinks and trailing slashes', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'real');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.p'), '@CLASS\nRootAlpha\n@run[]\n  $result[ok]\n');
    const link = path.join(parent, 'link');
    fs.symlinkSync(dir, link, 'dir');
    const cases: Array<Record<string, unknown>> = [
      { rootUri: pathToFileURL(`${link}${path.sep}`).href },
      { rootPath: `${link}${path.sep}` },
    ];
    for (const initParams of cases) {
      const client = new LspClient();
      try {
        await client.request('initialize', {
          processId: null,
          rootUri: null,
          capabilities: {},
          initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
          ...initParams,
        });
        client.notify('initialized', {});
        const symbols = await client.request('workspace/symbol', { query: '' });
        expect(symbols.result.some((symbol: any) => symbol.name === 'RootAlpha')).toBe(true);
        const lint = await client.request('parser3-apus/lintWorkspace', {});
        expect(lint.result.folders).toHaveLength(1);
        expect(lint.result.folders[0].root).toBe(link);
      } finally {
        await client.close();
      }
    }
  });

  it('serves symlink workspace with client URIs for navigation, links, symbols, rename and lint', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'real');
    const link = path.join(parent, 'link');
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(dir, link, 'dir');
    const targetFile = path.join(dir, 'target.p');
    const pageFile = path.join(dir, 'page.p');
    fs.writeFileSync(targetFile, '@CLASS\nTarget\n@run[]\n  $result[ok]\n');
    const pageText = '@USE\ntarget.p\n@main[]\n^Target:run[option]\n';
    fs.writeFileSync(pageFile, pageText);
    const linkTargetUri = pathToFileURL(path.join(link, 'target.p')).href;
    const linkPageUri = pathToFileURL(path.join(link, 'page.p')).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(link).href, name: 'link' }],
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri: linkPageUri, languageId: 'parser3', version: 1, text: pageText },
      });
      const symbols = await client.request('workspace/symbol', { query: 'Target' });
      expect(symbols.result.map((symbol: any) => symbol.location.uri)).toEqual([linkTargetUri]);
      const def = await client.request('textDocument/definition', {
        textDocument: { uri: linkPageUri },
        position: offsetToPosition(pageText, pageText.indexOf('Target') + 1),
      });
      expect(def.result.map((location: any) => location.uri)).toEqual([linkTargetUri]);
      const refs = await client.request('textDocument/references', {
        textDocument: { uri: linkPageUri },
        position: offsetToPosition(pageText, pageText.indexOf('Target') + 1),
        context: { includeDeclaration: true },
      });
      expect(refs.result.map((location: any) => location.uri).sort()).toEqual(
        [linkPageUri, linkTargetUri].sort(),
      );
      const links = await client.request('textDocument/documentLink', {
        textDocument: { uri: linkPageUri },
      });
      expect(links.result.map((linkItem: any) => linkItem.target)).toEqual([linkTargetUri]);
      const rename = await client.request('textDocument/rename', {
        textDocument: { uri: linkPageUri },
        position: offsetToPosition(pageText, pageText.indexOf('Target') + 1),
        newName: 'RenamedTarget',
      });
      expect(Object.keys(rename.result.changes).sort()).toEqual(
        [linkPageUri, linkTargetUri].sort(),
      );
      const lint = await client.request('parser3-apus/lintWorkspace', {});
      expect(lint.result.folders[0].root).toBe(link);
      expect(lint.result.folders[0].files.map((file: any) => file.uri).sort()).toEqual(
        [linkPageUri, linkTargetUri].sort(),
      );
      const lintFile = await client.request('parser3-apus/lintFile', {
        uri: linkTargetUri,
      });
      expect(lintFile.result.uri).toBe(linkTargetUri);
    } finally {
      await client.close();
    }
  });

  it('does not register folder capabilities for clients without workspace folder support', async () => {
    const parent = tmpDir();
    const dirA = path.join(parent, 'a');
    const dirB = path.join(parent, 'b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(path.join(dirA, 'a.p'), '@CLASS\nAlpha\n@run[]\n  $result[ok]\n');
    fs.writeFileSync(path.join(dirB, 'b.p'), '@CLASS\nBeta\n@run[]\n  $result[ok]\n');
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dirA).href, name: 'a' }],
      });
      client.notify('initialized', {});
      const initial = await client.request('workspace/symbol', { query: '' });
      expect(initial.result.some((symbol: any) => symbol.name === 'Alpha')).toBe(true);
      client.notify('workspace/didChangeWorkspaceFolders', {
        event: {
          added: [{ uri: pathToFileURL(dirB).href, name: 'b' }],
          removed: [],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const afterEvent = await client.request('workspace/symbol', { query: '' });
      expect(afterEvent.result.some((symbol: any) => symbol.name === 'Beta')).toBe(false);
      expect(
        client.messages.filter(
          (message) => message.kind === 'request' && message.method === 'client/registerCapability',
        ),
      ).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('reports a clear error from validate-catalog and respects docs-only CLI', () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({ schemaVersion: 1, classes: [{ id: 'x', name: 'X', methods: [], nope: 1 }] }),
    );
    const result = cp.spawnSync(
      process.execPath,
      [serverBundle, 'validate-catalog', '--workspace', dir],
      { encoding: 'utf8' },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('/classes/0/nope');
  });
});

describe('client URI identity FSM and lifecycle', () => {
  it('coalesces didOpen/didClose of two symlink aliases before debounce and clears both', async () => {
    const parent = tmpDir();
    const realDir = path.join(parent, 'real');
    const linkDir = path.join(parent, 'link');
    fs.mkdirSync(realDir, { recursive: true });
    fs.symlinkSync(realDir, linkDir, 'dir');
    const file = path.join(realDir, 'target.p');
    fs.writeFileSync(file, '@CLASS\nDiskBad\n@run[]\n  $lDisk[1]\n');
    const canonicalUri = pathToFileURL(file).href;
    const linkUri = pathToFileURL(path.join(linkDir, 'target.p')).href;
    const cleanText = '@CLASS\nClean\n@OPTIONS\nlocals\n@run[]\n  $result[ok]\n';
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(linkDir).href, name: 'link' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      client.notifyMany([
        [
          'textDocument/didOpen',
          {
            textDocument: {
              uri: canonicalUri,
              languageId: 'parser3',
              version: 1,
              text: cleanText,
            },
          },
        ],
        [
          'textDocument/didOpen',
          {
            textDocument: { uri: linkUri, languageId: 'parser3', version: 1, text: cleanText },
          },
        ],
        ['textDocument/didClose', { textDocument: { uri: canonicalUri } }],
        ['textDocument/didClose', { textDocument: { uri: linkUri } }],
      ]);
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(client.latestDiagnostics(canonicalUri)).toEqual([]);
      expect(client.latestDiagnostics(linkUri)).toEqual([]);
      const published = client.messages.filter(
        (message) =>
          message.kind === 'notification' &&
          message.method === 'textDocument/publishDiagnostics' &&
          (message.params?.uri === canonicalUri || message.params?.uri === linkUri),
      );
      expect(published.every((message) => message.params.diagnostics.length === 0)).toBe(true);
      expect(client.notificationCount('textDocument/publishDiagnostics', canonicalUri)).toBeGreaterThanOrEqual(1);
      expect(client.notificationCount('textDocument/publishDiagnostics', linkUri)).toBeGreaterThanOrEqual(1);
      const lintFile = await client.request('parser3-apus/lintFile', { uri: canonicalUri });
      expect(
        lintFile.result.diagnostics.some((item: any) => item.code === 'missing-locals'),
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('resets the armed untitled timer on lintFile so the next didChange publishes once', async () => {
    const client = new LspClient();
    const uri = 'untitled:Resetable.p';
    const first = '@main[]\n$v["unterminated\n';
    const second = '@main[]\n$v2["unterminated\n';
    const third = '@main[]\n$v3["unterminated\n';
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
      });
      client.notify('initialized', {});
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text: first },
      });
      const lintFile = await client.request('parser3-apus/lintFile', { uri });
      expect(
        lintFile.result.diagnostics.some(
          (item: any) => item.code === 'unterminated-group',
        ),
      ).toBe(true);
      const afterLint = client.notificationCount('textDocument/publishDiagnostics', uri);
      client.notify('textDocument/didChange', {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: second }],
      });
      const waitForPublication = async (expected: number): Promise<void> => {
        const deadline = Date.now() + 3000;
        while (client.notificationCount('textDocument/publishDiagnostics', uri) < expected) {
          if (Date.now() > deadline) throw new Error('timeout waiting for untitled publication');
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      await waitForPublication(afterLint + 1);
      await new Promise((resolve) => setTimeout(resolve, 180));
      expect(client.notificationCount('textDocument/publishDiagnostics', uri)).toBe(afterLint + 1);
      client.notify('textDocument/didChange', {
        textDocument: { uri, version: 3 },
        contentChanges: [{ text: third }],
      });
      await waitForPublication(afterLint + 2);
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(client.notificationCount('textDocument/publishDiagnostics', uri)).toBe(afterLint + 2);
    } finally {
      await client.close();
    }
  });

  it('resets an armed file timer on lintFile so the next didChange publishes once', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'reset.p');
    const first = '@CLASS\nResetable\n@OPTIONS\nlocals\n@run[]\n  $result[ok]\n';
    fs.writeFileSync(file, first);
    const uri = pathToFileURL(file).href;
    const second = '@CLASS\nResetable\n@run[]\n  $lSecond[1]\n';
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'parser3', version: 1, text: first },
      });
      const lintFile = await client.request('parser3-apus/lintFile', { uri });
      expect(lintFile.result.diagnostics).toEqual([]);
      const afterLint = client.notificationCount('textDocument/publishDiagnostics', uri);
      client.notify('textDocument/didChange', {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: second }],
      });
      await client.waitForDiagnostics(uri, (items) =>
        items.some((item: any) => item.code === 'missing-locals'),
      );
      await new Promise((resolve) => setTimeout(resolve, 180));
      expect(client.notificationCount('textDocument/publishDiagnostics', uri)).toBe(afterLint + 1);
    } finally {
      await client.close();
    }
  });

  it('rolls back lintWorkspace and sends final progress on configuration epoch mismatch', async () => {
    const dir = tmpDir();
    const badText = (name: string): string => {
      const lines = ['@CLASS', name, '@run[]'];
      for (let i = 0; i < 20; i++) lines.push(`  $l${i}[1]`);
      return `${lines.join('\n')}\n`;
    };
    const fileCount = 160;
    for (let i = 0; i < fileCount; i++) {
      const suffix = String(i).padStart(3, '0');
      fs.writeFileSync(path.join(dir, `f${suffix}.p`), badText(`F${suffix}`));
    }
    const dirUri = pathToFileURL(dir).href;
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: dirUri, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      const { id, response } = client.startRequest('parser3-apus/lintWorkspace', {});
      const progress = await client.waitForNotification(
        'parser3-apus/lintWorkspaceProgress',
        (params) => params?.summary?.checkedFiles >= 1,
      );
      expect(progress.totalFiles).toBe(fileCount);
      client.notify('workspace/didChangeConfiguration', {
        settings: { diagnostics: { rules: { 'missing-locals': 'off' } } },
      });
      const responseMessage = await response;
      expect(responseMessage.error).toBeUndefined();
      expect(responseMessage.result.cancelled).toBe(true);
      expect(responseMessage.result.folders).toEqual([]);
      const progressMessages = client.messages.filter(
        (message) =>
          message.kind === 'notification' &&
          message.method === 'parser3-apus/lintWorkspaceProgress',
      );
      const lastProgress = progressMessages[progressMessages.length - 1]!;
      expect(lastProgress.params.final).toBe(true);
      expect(lastProgress.params.totalFiles).toBe(fileCount);
      const streamedClosed = client.messages.find(
        (message) =>
          message.kind === 'notification' &&
          message.method === 'textDocument/publishDiagnostics' &&
          message.params?.uri.startsWith(dirUri) &&
          message.params.diagnostics.length > 0,
      );
      expect(streamedClosed).toBeDefined();
      const lastProgressIndex = client.messages.indexOf(lastProgress);
      const responseIndex = client.messages.findIndex(
        (message) => message.kind === 'response' && message.id === id,
      );
      expect(lastProgressIndex).toBeLessThan(responseIndex);
      let restoreIndex = -1;
      for (let index = lastProgressIndex - 1; index >= 0; index--) {
        const message = client.messages[index]!;
        if (
          message.kind === 'notification' &&
          message.method === 'textDocument/publishDiagnostics' &&
          message.params?.uri === streamedClosed!.params.uri
        ) {
          restoreIndex = index;
          break;
        }
      }
      expect(restoreIndex).toBeGreaterThanOrEqual(0);
      expect(client.messages[restoreIndex]!.params.diagnostics).toEqual([]);
      await client.waitForDiagnostics(streamedClosed!.params.uri, (items) => items.length === 0);
    } finally {
      await client.close();
    }
  });

  it('clears diagnostics with exact count and keeps closed lintFile on the primary open alias', async () => {
    const parent = tmpDir();
    const realDir = path.join(parent, 'real');
    const linkDir = path.join(parent, 'link');
    fs.mkdirSync(realDir, { recursive: true });
    fs.symlinkSync(realDir, linkDir, 'dir');
    const first = path.join(realDir, 'first.p');
    const second = path.join(realDir, 'second.p');
    fs.writeFileSync(first, '@CLASS\nFirst\n@run[]\n  $lFirst[1]\n');
    fs.writeFileSync(second, '@CLASS\nSecond\n@run[]\n  $lSecond[1]\n');
    const firstLink = path.join(linkDir, 'first.p');
    const firstCanonicalUri = pathToFileURL(first).href;
    const firstLinkUri = pathToFileURL(firstLink).href;
    const cleanText = '@CLASS\nFirst\n@OPTIONS\nlocals\n@run[]\n  $result[ok]\n';
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(linkDir).href, name: 'link' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      await client.request('parser3-apus/lintWorkspace', {});
      await client.waitForDiagnostics(pathToFileURL(path.join(linkDir, 'second.p')).href, (items) =>
        items.some((item: any) => item.code === 'missing-locals'),
      );
      const cleared = await client.request('parser3-apus/clearLintDiagnostics', {});
      expect(cleared.result.cleared).toBe(2);
      const clearedAgain = await client.request('parser3-apus/clearLintDiagnostics', {});
      expect(clearedAgain.result.cleared).toBe(0);

      client.notify('textDocument/didOpen', {
        textDocument: { uri: firstLinkUri, languageId: 'parser3', version: 1, text: cleanText },
      });
      const lintFile = await client.request('parser3-apus/lintFile', { uri: firstCanonicalUri });
      expect(lintFile.result.uri).toBe(firstLinkUri);
      expect(
        lintFile.result.diagnostics.some((item: any) => item.code === 'missing-locals'),
      ).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(
        (client.latestDiagnostics(firstLinkUri) ?? []).some(
          (item: any) => item.code === 'missing-locals',
        ),
      ).toBe(false);
    } finally {
      await client.close();
    }
  });
  it('serves live document links from an open buffer during lintWorkspace without waiting for the scan', async () => {
    const dir = tmpDir();
    const badText = (name: string): string => {
      const lines = ['@CLASS', name, '@run[]'];
      for (let i = 0; i < 20; i++) lines.push(`  $l${i}[1]`);
      return `${lines.join('\n')}\n`;
    };
    for (let i = 0; i < 120; i++) {
      const suffix = String(i).padStart(3, '0');
      fs.writeFileSync(path.join(dir, `f${suffix}.p`), badText(`F${suffix}`));
    }
    const targetUri = pathToFileURL(path.join(dir, 'target.p')).href;
    fs.writeFileSync(path.join(dir, 'target.p'), '@CLASS\nTarget\n@run[]\n  $result[ok]\n');
    const pageFile = path.join(dir, 'page.p');
    const pageUri = pathToFileURL(pageFile).href;
    fs.writeFileSync(pageFile, '@CLASS\nPage\n@main[]\n  $result[ok]\n');
    const freshPage = '@USE\ntarget.p\n@CLASS\nPage\n@main[]\n  $result[ok]\n';
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      const scan = client.startRequest('parser3-apus/lintWorkspace', {});
      await client.waitForNotification(
        'parser3-apus/lintWorkspaceProgress',
        (params) => params?.summary?.checkedFiles >= 1,
      );
      client.notify('textDocument/didOpen', {
        textDocument: { uri: pageUri, languageId: 'parser3', version: 1, text: freshPage },
      });
      const linkRequest = client.startRequest('textDocument/documentLink', {
        textDocument: { uri: pageUri },
      });
      const links = await linkRequest.response;
      expect(links.result.map((item: any) => item.target)).toEqual([targetUri]);
      const linksIndex = client.messages.findIndex(
        (message) => message.kind === 'response' && message.id === linkRequest.id,
      );
      const scanIndex = client.messages.findIndex(
        (message) => message.kind === 'response' && message.id === scan.id,
      );
      expect(scanIndex).toBe(-1);
      expect(linksIndex).toBeGreaterThanOrEqual(0);
      const scanResult = await scan.response;
      expect(scanResult.error).toBeUndefined();
      expect(scanResult.result.cancelled).toBe(false);
      client.notify('textDocument/didClose', { textDocument: { uri: pageUri } });
    } finally {
      await client.close();
    }
  });

  it('clears a provisional streamed publication when a closed file opens during lintWorkspace', async () => {
    const dir = tmpDir();
    const fileCount = 200;
    const badText = (name: string): string => {
      const lines = ['@CLASS', name, '@run[]'];
      for (let i = 0; i < 20; i++) lines.push(`  $l${i}[1]`);
      return `${lines.join('\n')}\n`;
    };
    for (let i = 0; i < fileCount; i++) {
      const suffix = String(i).padStart(3, '0');
      const content = i === 0 ? badText('FirstClosed') : badText(`F${suffix}`);
      fs.writeFileSync(path.join(dir, `f${suffix}.p`), content);
    }
    const firstUri = pathToFileURL(path.join(dir, 'f000.p')).href;
    const openClean = '@CLASS\nFirstOpen\n@OPTIONS\nlocals\n@run[]\n  $result[ok]\n';
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      const scan = client.startRequest('parser3-apus/lintWorkspace', {});
      await client.waitForNotification(
        'parser3-apus/lintWorkspaceProgress',
        (params) => params?.summary?.checkedFiles >= 1,
      );
      client.notify('textDocument/didOpen', {
        textDocument: { uri: firstUri, languageId: 'parser3', version: 1, text: openClean },
      });
      const scanResult = await scan.response;
      expect(scanResult.error).toBeUndefined();
      expect(scanResult.result.cancelled).toBe(false);
      const finalFile = scanResult.result.folders[0].files.find(
        (file: any) => file.relativePath === 'f000.p',
      );
      expect(finalFile.diagnostics).toEqual([]);
      await client.waitForDiagnostics(firstUri, (items) => items.length === 0);
      const firstMessages = client.messages.filter(
        (message) =>
          message.kind === 'notification' &&
          message.method === 'textDocument/publishDiagnostics' &&
          message.params?.uri === firstUri,
      );
      const firstNonEmpty = firstMessages.findIndex(
        (message) => message.params.diagnostics.length > 0,
      );
      expect(firstNonEmpty).toBeGreaterThanOrEqual(0);
      const emptyAfterProvisional = firstMessages
        .slice(firstNonEmpty + 1)
        .filter((message) => message.params.diagnostics.length === 0);
      expect(emptyAfterProvisional.length).toBeGreaterThanOrEqual(2);
      expect(firstMessages[firstMessages.length - 1]!.params.diagnostics).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('keeps per-alias buffers and clears only the closed alias in a symlink workspace', async () => {
    const parent = tmpDir();
    const realDir = path.join(parent, 'real');
    const linkDir = path.join(parent, 'link');
    fs.mkdirSync(realDir, { recursive: true });
    fs.symlinkSync(realDir, linkDir, 'dir');
    const file = path.join(realDir, 'shared.p');
    fs.writeFileSync(file, '@CLASS\nDisk\n@run[]\n  $result[ok]\n');
    const canonicalUri = pathToFileURL(file).href;
    const linkUri = pathToFileURL(path.join(linkDir, 'shared.p')).href;
    const canonicalText = '@CLASS\nCanonicalAlias\n@run[]\n  $lCanon[1]\n';
    const linkText = '@CLASS\nLinkAlias\n@run[]\n  $lLink[1]\n';
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(linkDir).href, name: 'link' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: canonicalUri, languageId: 'parser3', version: 1, text: canonicalText },
      });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: linkUri, languageId: 'parser3', version: 1, text: linkText },
      });
      await client.waitForDiagnostics(canonicalUri, (items) =>
        items.some(
          (item: any) =>
            item.code === 'missing-locals' && item.message.includes('CanonicalAlias'),
        ),
      );
      await client.waitForDiagnostics(linkUri, (items) =>
        items.some(
          (item: any) => item.code === 'missing-locals' && item.message.includes('LinkAlias'),
        ),
      );
      client.notify('textDocument/didClose', { textDocument: { uri: linkUri } });
      await client.waitForDiagnostics(linkUri, (items) => items.length === 0);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(
        (client.latestDiagnostics(canonicalUri) ?? []).some(
          (item: any) =>
            item.code === 'missing-locals' && item.message.includes('CanonicalAlias'),
        ),
      ).toBe(true);
      client.notify('textDocument/didClose', { textDocument: { uri: canonicalUri } });
      await client.waitForDiagnostics(canonicalUri, (items) => items.length === 0);
      expect(client.latestDiagnostics(linkUri)).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('keeps disk diagnostics when a file opens and closes during lintWorkspace', async () => {
    const dir = tmpDir();
    const fileCount = 200;
    const badText = (name: string): string => {
      const lines = ['@CLASS', name, '@run[]'];
      for (let i = 0; i < 20; i++) lines.push(`  $l${i}[1]`);
      return `${lines.join('\n')}\n`;
    };
    for (let i = 0; i < fileCount; i++) {
      const suffix = String(i).padStart(3, '0');
      fs.writeFileSync(
        path.join(dir, `f${suffix}.p`),
        badText(i === 0 ? 'FirstClose' : `F${suffix}`),
      );
    }
    const targetUri = pathToFileURL(path.join(dir, 'f000.p')).href;
    const openClean = '@CLASS\nFirstClose\n@OPTIONS\nlocals\n@run[]\n  $result[ok]\n';
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      const scan = client.startRequest('parser3-apus/lintWorkspace', {});
      await client.waitForNotification(
        'parser3-apus/lintWorkspaceProgress',
        (params) => params?.summary?.checkedFiles >= 1,
      );
      client.notifyMany([
        [
          'textDocument/didOpen',
          {
            textDocument: {
              uri: targetUri,
              languageId: 'parser3',
              version: 1,
              text: openClean,
            },
          },
        ],
        ['textDocument/didClose', { textDocument: { uri: targetUri } }],
      ]);
      const scanResult = await scan.response;
      expect(scanResult.error).toBeUndefined();
      expect(scanResult.result.cancelled).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const diagnostics = client.latestDiagnostics(targetUri) ?? [];
      expect(
        diagnostics.some(
          (item: any) =>
            item.code === 'missing-locals' && item.message.includes('FirstClose'),
        ),
      ).toBe(true);
      const returned = await client.request('parser3-apus/lintFile', { uri: targetUri });
      expect(
        returned.result.diagnostics.some((item: any) => item.code === 'missing-locals'),
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('turns a queued pending task after lintFile into a no-op', async () => {
    const dir = tmpDir();
    const fileCount = 200;
    const badText = (name: string): string => {
      const lines = ['@CLASS', name, '@run[]'];
      for (let i = 0; i < 20; i++) lines.push(`  $l${i}[1]`);
      return `${lines.join('\n')}\n`;
    };
    for (let i = 0; i < fileCount; i++) {
      const suffix = String(i).padStart(3, '0');
      fs.writeFileSync(
        path.join(dir, `f${suffix}.p`),
        badText(i === 0 ? 'QueuedNoop' : `F${suffix}`),
      );
    }
    const targetUri = pathToFileURL(path.join(dir, 'f000.p')).href;
    const openClean = '@CLASS\nQueuedNoop\n@OPTIONS\nlocals\n@run[]\n  $result[ok]\n';
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      const scan = client.startRequest('parser3-apus/lintWorkspace', {});
      await client.waitForNotification(
        'parser3-apus/lintWorkspaceProgress',
        (params) => params?.summary?.checkedFiles >= 1,
      );
      client.notify('textDocument/didOpen', {
        textDocument: { uri: targetUri, languageId: 'parser3', version: 1, text: openClean },
      });
      const lintFile = client.startRequest('parser3-apus/lintFile', { uri: targetUri });
      client.notify('textDocument/didClose', { textDocument: { uri: targetUri } });
      const scanResult = await scan.response;
      expect(scanResult.error).toBeUndefined();
      const lintResult = await lintFile.response;
      expect(lintResult.error).toBeUndefined();
      expect(
        lintResult.result.diagnostics.some((item: any) => item.code === 'missing-locals'),
      ).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 120));
      const countAtResponse = client.notificationCount(
        'textDocument/publishDiagnostics',
        targetUri,
      );
      await new Promise((resolve) => setTimeout(resolve, 180));
      expect(
        client.notificationCount('textDocument/publishDiagnostics', targetUri),
      ).toBe(countAtResponse);
      expect(
        (client.latestDiagnostics(targetUri) ?? []).some(
          (item: any) => item.code === 'missing-locals',
        ),
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('clears a secondary symlink alias closed during lintWorkspace', async () => {
    const parent = tmpDir();
    const realDir = path.join(parent, 'real');
    const linkDir = path.join(parent, 'link');
    fs.mkdirSync(realDir, { recursive: true });
    fs.symlinkSync(realDir, linkDir, 'dir');
    const badText = (name: string): string => {
      const lines = ['@CLASS', name, '@run[]'];
      for (let i = 0; i < 15; i++) lines.push(`  $l${i}[1]`);
      return `${lines.join('\n')}\n`;
    };
    const targetFile = path.join(realDir, 'target.p');
    fs.writeFileSync(targetFile, badText('DiskTarget'));
    for (let i = 0; i < 120; i++) {
      const suffix = String(i).padStart(3, '0');
      fs.writeFileSync(path.join(realDir, `f${suffix}.p`), badText(`F${suffix}`));
    }
    const canonicalUri = pathToFileURL(targetFile).href;
    const linkUri = pathToFileURL(path.join(linkDir, 'target.p')).href;
    const canonicalText = badText('CanonicalBuffer');
    const linkText = badText('LinkBuffer');
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(linkDir).href, name: 'link' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      client.notifyMany([
        [
          'textDocument/didOpen',
          {
            textDocument: {
              uri: canonicalUri,
              languageId: 'parser3',
              version: 1,
              text: canonicalText,
            },
          },
        ],
        [
          'textDocument/didOpen',
          {
            textDocument: { uri: linkUri, languageId: 'parser3', version: 1, text: linkText },
          },
        ],
      ]);
      await client.waitForDiagnostics(canonicalUri, (items) =>
        items.some((item: any) => item.message.includes('CanonicalBuffer')),
      );
      await client.waitForDiagnostics(linkUri, (items) =>
        items.some((item: any) => item.message.includes('LinkBuffer')),
      );
      const scan = client.startRequest('parser3-apus/lintWorkspace', {});
      await client.waitForNotification(
        'parser3-apus/lintWorkspaceProgress',
        (params) => params?.summary?.checkedFiles >= 1,
      );
      client.notify('textDocument/didClose', { textDocument: { uri: linkUri } });
      const scanResult = await scan.response;
      expect(scanResult.error).toBeUndefined();
      expect(scanResult.result.cancelled).toBe(false);
      await client.waitForDiagnostics(linkUri, (items) => items.length === 0);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(client.latestDiagnostics(linkUri)).toEqual([]);
      expect(
        (client.latestDiagnostics(canonicalUri) ?? []).some(
          (item: any) => item.code === 'missing-locals',
        ),
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('uses project semantic tokens and highlights for changed buffers during lintWorkspace', async () => {
    const dir = tmpDir();
    const badText = (name: string): string => {
      const lines = ['@CLASS', name, '@run[]'];
      for (let i = 0; i < 15; i++) lines.push(`  $l${i}[1]`);
      return `${lines.join('\n')}\n`;
    };
    fs.writeFileSync(
      path.join(dir, 'lib.p'),
      '@CLASS\nLib\n@run[a]\n  $result[$a]\n',
    );
    for (let i = 0; i < 120; i++) {
      const suffix = String(i).padStart(3, '0');
      fs.writeFileSync(path.join(dir, `f${suffix}.p`), badText(`F${suffix}`));
    }
    const mainFile = path.join(dir, 'main.p');
    const initialText = '@USE\nlib.p\n@main[]\n  $result[ok]\n';
    fs.writeFileSync(mainFile, initialText);
    const mainUri = pathToFileURL(mainFile).href;
    const changedText = [
      '@USE',
      'lib.p',
      '@main[]',
      '  $lValue[1]',
      '  ^Lib:run[$lValue]',
      '  ^void:sql{select 1}',
      '',
    ].join('\n');
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        initializationOptions: { diagnostics: { rules: onlyRule('missing-locals') } },
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      await client.request('workspace/symbol', { query: '' });
      client.notify('textDocument/didOpen', {
        textDocument: { uri: mainUri, languageId: 'parser3', version: 1, text: initialText },
      });
      const scan = client.startRequest('parser3-apus/lintWorkspace', {});
      await client.waitForNotification(
        'parser3-apus/lintWorkspaceProgress',
        (params) => params?.summary?.checkedFiles >= 1,
      );
      client.notify('textDocument/didChange', {
        textDocument: { uri: mainUri, version: 2 },
        contentChanges: [{ text: changedText }],
      });
      const freshTokens = await client.request('textDocument/semanticTokens/full', {
        textDocument: { uri: mainUri },
      });
      const freshHighlights = await client.request('textDocument/documentHighlight', {
        textDocument: { uri: mainUri },
        position: { line: 4, character: 7 },
      });
      expect(freshTokens.result.data.length).toBeGreaterThan(0);
      expect(Array.isArray(freshHighlights.result)).toBe(true);
      expect(freshHighlights.result.length).toBeGreaterThan(0);
      const scanResult = await scan.response;
      expect(scanResult.error).toBeUndefined();
      expect(scanResult.result.cancelled).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 250));
      const settledTokens = await client.request('textDocument/semanticTokens/full', {
        textDocument: { uri: mainUri },
      });
      const settledHighlights = await client.request('textDocument/documentHighlight', {
        textDocument: { uri: mainUri },
        position: { line: 4, character: 7 },
      });
      expect(freshTokens.result.data).toEqual(settledTokens.result.data);
      expect(freshHighlights.result).toEqual(settledHighlights.result);
    } finally {
      await client.close();
    }
  });

});

describe('diagnostic settings', () => {
  it('merges partial rule updates over current settings', () => {
    const base = {
      'undefined-local': 'warning' as const,
      'implicit-self-field': 'off' as const,
      'missing-locals': 'warning' as const,
      'invalid-partial-option': 'warning' as const,
      'option-key': 'off' as const,
      'untainted-html': 'warning' as const,
      'call-vs-construct': 'information' as const,
      'method-doc-marker': 'off' as const,
      'nolint-directive': 'warning' as const,
    };
    const next = parseDiagnosticRuleSettings(
      {
        diagnostics: {
          rules: {
            'undefined-local': 'information',
            'option-key': 'warning',
          },
        },
      },
      base,
    );
    expect(next).toEqual({
      'undefined-local': 'information',
      'implicit-self-field': 'off',
      'missing-locals': 'warning',
      'invalid-partial-option': 'warning',
      'option-key': 'warning',
      'untainted-html': 'warning',
      'call-vs-construct': 'information',
      'method-doc-marker': 'off',
      'nolint-directive': 'warning',
    });
  });
});

describe('DocumentManager parse-only contract', () => {
  it('parses on demand and calls onParsed only for explicit notify', () => {
    const parsed: string[] = [];
    const manager = new DocumentManager({
      notify: true,
      onParsed: (_uri, text) => parsed.push(text),
    });
    try {
      manager.open('file:///a.p', 'one');
      manager.change('file:///a.p', [
        { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, text: 'two' },
      ]);
      manager.change('file:///a.p', [
        { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, text: 'three' },
      ]);
      expect(parsed).toEqual([]);
      const ensured = manager.ensureParsed('file:///a.p');
      expect(ensured?.document.getText()).toBe('three');
      expect(parsed).toEqual(['three']);
      manager.change('file:///a.p', [
        { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, text: 'four' },
      ]);
      const quiet = manager.ensureParsed('file:///a.p', { notify: false });
      expect(quiet?.document.getText()).toBe('four');
      expect(parsed).toEqual(['three']);
    } finally {
      manager.dispose();
    }
  });
});
