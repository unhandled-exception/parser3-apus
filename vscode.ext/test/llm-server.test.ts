import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { offsetToPosition } from '@parser3-apus/parser';
import {
  FIX_RULE_IDS,
  LLM_METHODS,
  PARSER_SYNTAX_CODES,
} from '@parser3-apus/llm-contract';

const root = path.resolve(__dirname, '..');
const serverBundle = path.join(root, 'packages', 'server', 'dist', 'parser3-apus-lsp.js');
const tmpDirs: string[] = [];

function tmpDir(prefix = 'p3-llm-lsp-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

class LspClient {
  private child: cp.ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, (msg: any) => void>();
  notifications: any[] = [];

  constructor() {
    this.child = cp.spawn(process.execPath, [serverBundle, '--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PARSER3_APUS_CONFIG_DIR: path.join(os.tmpdir(), 'p3-llm-lsp-empty-config'),
      },
    });
    this.child.stdout.on('data', (data: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, data]);
      for (;;) {
        const headerEnd = this.buffer.indexOf('\r\n\r\n');
        if (headerEnd < 0) return;
        const header = this.buffer.slice(0, headerEnd).toString('utf8');
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) return;
        const length = Number(match[1]);
        const start = headerEnd + 4;
        if (this.buffer.length < start + length) return;
        const msg = JSON.parse(
          this.buffer.slice(start, start + length).toString('utf8'),
        );
        this.buffer = this.buffer.slice(start + length);
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const resolve = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          resolve(msg);
        } else if (typeof msg.id !== 'number') {
          this.notifications.push(msg);
        }
      }
    });
    this.child.stderr.on('data', () => {});
  }

  request(method: string, params: unknown): Promise<any> {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const response = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 10000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
    });
    this.child.stdin.write(
      `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`,
    );
    return response;
  }

  notify(method: string, params: unknown): void {
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params });
    this.child.stdin.write(
      `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`,
    );
  }

  async waitForDiagnostics(uri: string, timeout = 5000): Promise<any[]> {
    const deadline = Date.now() + timeout;
    for (;;) {
      for (let i = this.notifications.length - 1; i >= 0; i--) {
        const msg = this.notifications[i];
        if (msg.method === 'textDocument/publishDiagnostics' && msg.params?.uri === uri) {
          return msg.params.diagnostics;
        }
      }
      if (Date.now() > deadline) throw new Error('timeout waiting for diagnostics');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async close(): Promise<void> {
    try {
      await Promise.race([
        this.request('shutdown', null),
        new Promise((resolve) => setTimeout(resolve, 300)),
      ]);
      this.notify('exit', null);
    } catch {
      // ignore
    }
    this.child.kill();
  }
}

const source = [
  '@CLASS',
  'Demo',
  '@OPTIONS',
  'locals',
  '@run[a]',
  '## a — param.',
  '## missing — bad.',
  '  $result[1]',
  '',
].join('\n');

async function openFile(client: LspClient, uri: string, text: string): Promise<void> {
  client.notify('textDocument/didOpen', {
    textDocument: { uri, languageId: 'parser3', version: 1, text },
  });
  await client.waitForDiagnostics(uri);
}

describe('LLM custom LSP contract server integration', () => {
  it('advertises capabilities and serves docs/inline/fix/validate requests without side effects', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'a.p');
    fs.writeFileSync(file, source);
    const uri = pathToFileURL(file).href;
    const client = new LspClient();
    try {
      const init = await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      expect(init.result.capabilities.experimental.parser3ApusLlm).toEqual({
        contractVersion: 3,
        fixWithAi: { ruleIds: FIX_RULE_IDS, parserSyntaxCodes: PARSER_SYNTAX_CODES },
      });
      client.notify('initialized', {});
      await openFile(client, uri, source);
      const publicationsBefore = client.notifications.filter(
        (msg) => msg.method === 'textDocument/publishDiagnostics',
      ).length;
      const position = offsetToPosition(source, source.indexOf('@run') + 2);

      const trigger = await client.request(LLM_METHODS.docsTrigger, {
        contractVersion: 3,
        uri,
        version: 1,
        position,
      });
      expect(trigger.result.ok).toBe(true);
      expect(trigger.result.result.available).toBe(true);
      expect(trigger.result.result.action).toBe('regenerate');

      const context = await client.request(LLM_METHODS.docsContext, {
        contractVersion: 3,
        uri,
        version: 1,
        position,
      });
      expect(context.result.ok).toBe(true);
      expect(context.result.result.items.map((item: any) => item.label)).toContain(
        'target_signature',
      );
      const target = context.result.result.target;
      const candidate = '## a — param.';
      const newText = target.anchor.prefix + candidate + target.anchor.suffix;

      const validate = await client.request(LLM_METHODS.validateDocs, {
        contractVersion: 3,
        uri,
        version: 1,
        target,
        candidate,
      });
      expect(validate.result.ok).toBe(true);
      expect(validate.result.result.valid).toBe(true);

      const validateEdit = await client.request(LLM_METHODS.validateDocsEdit, {
        contractVersion: 3,
        uri,
        version: 1,
        target,
        edit: { range: target.anchor.editRange, newText },
      });
      expect(validateEdit.result.ok).toBe(true);
      expect(validateEdit.result.result.valid).toBe(true);

      const inline = await client.request(LLM_METHODS.inlineContext, {
        contractVersion: 3,
        uri,
        version: 1,
        position: offsetToPosition(source, source.indexOf('$result') + 2),
      });
      expect(inline.result.ok).toBe(true);
      expect(inline.result.result.eligible).toBe(true);
      expect(
        inline.result.result.items.some((item: any) => item.label === 'inline_scope'),
      ).toBe(true);

      const diagnostic = {
        source: 'parser3-apus',
        code: 'method-doc-args',
        range: {
          start: offsetToPosition(source, source.indexOf('missing')),
          end: offsetToPosition(source, source.indexOf('missing') + 'missing'.length),
        },
      };
      const fix = await client.request(LLM_METHODS.fixContext, {
        contractVersion: 3,
        uri,
        version: 1,
        diagnostic,
      });
      expect(fix.result.ok).toBe(true);
      expect(fix.result.result.target.kind).toBe('docsBlock');
      const fixEdit = await client.request(LLM_METHODS.validateCandidateEdit, {
        contractVersion: 3,
        uri,
        version: 1,
        diagnostic,
        edit: {
          range: target.anchor.editRange,
          newText,
        },
      });
      expect(fixEdit.result.ok).toBe(true);
      expect(fixEdit.result.result.valid).toBe(true);

      await new Promise((resolve) => setTimeout(resolve, 100));
      const publicationsAfter = client.notifications.filter(
        (msg) => msg.method === 'textDocument/publishDiagnostics',
      ).length;
      expect(publicationsAfter).toBe(publicationsBefore);

      const stale = await client.request(LLM_METHODS.docsTrigger, {
        contractVersion: 3,
        uri,
        version: 99,
        position,
      });
      expect(stale.result).toMatchObject({
        ok: false,
        reason: 'staleVersion',
        uri,
        version: 1,
      });

      const unknownUri = pathToFileURL(path.join(dir, 'missing.p')).href;
      const notOpen = await client.request(LLM_METHODS.docsTrigger, {
        contractVersion: 3,
        uri: unknownUri,
        version: 1,
        position,
      });
      expect(notOpen.result).toMatchObject({
        ok: false,
        reason: 'documentNotOpen',
        uri: unknownUri,
      });

      const invalidParams = await client.request(LLM_METHODS.docsContext, {
        contractVersion: 3,
        uri,
        version: 1,
      });
      expect(invalidParams.result.ok).toBe(false);
      expect(invalidParams.result.reason).toBe('invalidParams');

      await openFile(client, pathToFileURL(path.join(dir, 'new.p')).href, source);
      const newUri = pathToFileURL(path.join(dir, 'new.p')).href;
      const indexNotReady = await client.request(LLM_METHODS.docsContext, {
        contractVersion: 3,
        uri: newUri,
        version: 1,
        position,
      });
      expect(indexNotReady.result.ok === false ? indexNotReady.result.reason : 'ok').toMatch(/^(indexNotReady|ok)$/);
      const inlineLocal = await client.request(LLM_METHODS.inlineContext, {
        contractVersion: 3,
        uri: newUri,
        version: 1,
        position: offsetToPosition(source, source.indexOf('$result') + 2),
      });
      expect(inlineLocal.result.ok).toBe(true);
      expect(inlineLocal.result.result.eligible).toBe(true);

      const badVersion = await client.request(LLM_METHODS.docsTrigger, {
        contractVersion: 1,
        uri,
        version: 1,
        position,
      });
      expect(badVersion.error.code).toBe(-32010);
      const v2Version = await client.request(LLM_METHODS.docsTrigger, {
        contractVersion: 2,
        uri,
        version: 1,
        position,
      });
      expect(v2Version.error.code).toBe(-32010);
    } finally {
      await client.close();
    }
  });

  it('rejects files outside workspace roots fail-closed', async () => {
    const dir = tmpDir();
    const outside = tmpDir('p3-llm-outside-');
    const file = path.join(dir, 'a.p');
    const outsideFile = path.join(outside, 'x.p');
    fs.writeFileSync(file, source);
    fs.writeFileSync(outsideFile, source);
    const client = new LspClient();
    try {
      await client.request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {},
        workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'root' }],
      });
      client.notify('initialized', {});
      const outsideUri = pathToFileURL(outsideFile).href;
      await openFile(client, outsideUri, source);
      for (const method of [LLM_METHODS.docsTrigger, LLM_METHODS.inlineContext]) {
        const response = await client.request(method, {
          contractVersion: 3,
          uri: outsideUri,
          version: 1,
          position: offsetToPosition(source, source.indexOf('@run') + 2),
        });
        expect(response.result.ok).toBe(false);
        expect(response.result.reason).toBe('sourceNotAllowed');
      }
      const remote = await client.request(LLM_METHODS.inlineContext, {
        contractVersion: 3,
        uri: 'vscode-remote://ssh-remote+host/path/a.p',
        version: 1,
        position: { line: 0, character: 0 },
      });
      expect(remote.result.ok).toBe(false);
      expect(remote.result.reason).toBe('documentNotOpen');
    } finally {
      await client.close();
    }
  });
});
