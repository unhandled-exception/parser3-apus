import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { DebugProtocol } from '@vscode/debugprotocol';
import { Parser3DebugAdapter } from '../packages/extension/src/debug/debugAdapter';
import { getFreeLoopbackPort } from '../packages/extension/src/debug/engineClient';

interface RecordedRequest {
  method: string;
  params: Record<string, unknown>;
}

class FakeEngine {
  private server: net.Server;
  private socket: net.Socket | undefined;
  private buffer = '';
  readonly requests: RecordedRequest[] = [];
  readonly handlers = new Map<string, (params: Record<string, unknown>) => unknown>();
  readonly errors = new Map<string, { code: string; message: string }>();
  port = 0;

  constructor() {
    this.server = net.createServer((socket) => {
      this.socket = socket;
      socket.setEncoding('utf8');
      socket.on('error', () => undefined);
      socket.on('data', (chunk: string) => this.onData(chunk));
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = this.server.address();
    if (typeof address !== 'object' || address === null) throw new Error('no address');
    this.port = address.port;
  }

  handle(method: string, handler: (params: Record<string, unknown>) => unknown): void {
    this.handlers.set(method, handler);
  }

  sendEvent(event: string, body: unknown): void {
    this.socket?.write(`${JSON.stringify({ event, body })}\n`);
  }

  async close(): Promise<void> {
    this.socket?.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line) as {
        id: number;
        method: string;
        params?: Record<string, unknown>;
      };
      const params = message.params ?? {};
      this.requests.push({ method: message.method, params });
      const error = this.errors.get(message.method);
      if (error) {
        this.socket?.write(
          `${JSON.stringify({ id: message.id, error })}\n`,
        );
        continue;
      }
      const handler = this.handlers.get(message.method);
      Promise.resolve(handler ? handler(params) : {})
        .then((result) => {
          this.socket?.write(
            `${JSON.stringify({ id: message.id, result: result ?? {} })}\n`,
          );
        })
        .catch((err: unknown) => {
          const record = err as { code?: string; message?: string };
          this.socket?.write(
            `${JSON.stringify({
              id: message.id,
              error: {
                code: record.code ?? 'error',
                message: record.message ?? String(err),
              },
            })}\n`,
          );
        });
    }
  }
}

class AdapterHarness {
  readonly adapter: Parser3DebugAdapter;
  readonly messages: DebugProtocol.ProtocolMessage[] = [];
  private nextSeq = 1;
  private waiters: Array<{
    predicate: (message: DebugProtocol.ProtocolMessage) => boolean;
    resolve: (message: DebugProtocol.ProtocolMessage) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];

  constructor(options: ConstructorParameters<typeof Parser3DebugAdapter>[0] = {}) {
    this.adapter = new Parser3DebugAdapter(options);
    this.adapter.onDidSendMessage((message) => {
      this.messages.push(message);
      for (const waiter of [...this.waiters]) {
        if (!waiter.predicate(message)) continue;
        clearTimeout(waiter.timer);
        this.waiters = this.waiters.filter((item) => item !== waiter);
        waiter.resolve(message);
      }
    });
  }

  request(command: string, args: unknown = {}): Promise<DebugProtocol.Response> {
    const seq = this.nextSeq++;
    const waiting = this.waitForMessage(
      (message) =>
        message.type === 'response' &&
        (message as DebugProtocol.Response).request_seq === seq,
      8000,
    );
    this.adapter.handleMessage({
      seq,
      type: 'request',
      command,
      arguments: args,
    } as DebugProtocol.Request);
    return waiting as Promise<DebugProtocol.Response>;
  }

  waitForMessage(
    predicate: (message: DebugProtocol.ProtocolMessage) => boolean,
    timeoutMs = 5000,
  ): Promise<DebugProtocol.ProtocolMessage> {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((item) => item.timer !== timer);
        reject(new Error('DAP message timeout'));
      }, timeoutMs);
      timer.unref?.();
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  waitForEvent(
    event: string,
    predicate: (message: DebugProtocol.Event) => boolean = () => true,
    timeoutMs = 5000,
  ): Promise<DebugProtocol.Event> {
    return this.waitForMessage(
      (message) =>
        message.type === 'event' &&
        (message as DebugProtocol.Event).event === event &&
        predicate(message as DebugProtocol.Event),
      timeoutMs,
    ) as Promise<DebugProtocol.Event>;
  }

  events(event: string): DebugProtocol.Event[] {
    return this.messages.filter(
      (message): message is DebugProtocol.Event =>
        message.type === 'event' && (message as DebugProtocol.Event).event === event,
    );
  }
}

function initializeArgs(): DebugProtocol.InitializeRequestArguments {
  return {
    adapterID: 'parser3-apus',
    linesStartAt1: true,
    columnsStartAt1: true,
    pathFormat: 'path',
  };
}

const tmpDirs: string[] = [];

function tempDir(prefix = 'p3-debug-adapter-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Parser3 DAP adapter', () => {
  it('advertises only configurationDone and no unsupported capabilities', async () => {
    const harness = new AdapterHarness();
    const response = await harness.request('initialize', initializeArgs());
    expect(response.success).toBe(true);
    const caps = response.body as DebugProtocol.Capabilities;
    expect(caps.supportsConfigurationDoneRequest).toBe(true);
    for (const key of [
      'supportsEvaluateForHovers',
      'supportsSetVariable',
      'supportsConditionalBreakpoints',
      'supportsHitConditionalBreakpoints',
      'supportsLogPoints',
      'supportsStepBack',
      'supportsTerminateRequest',
      'supportsRestartRequest',
    ]) {
      expect((caps as Record<string, unknown>)[key]).toBeUndefined();
    }
    const terminate = await harness.request('terminate');
    expect(terminate.success).toBe(false);
  });

  it('attaches to a fake engine and translates all DAP requests and events', async () => {
    const fake = new FakeEngine();
    await fake.start();
    try {
      fake.handle('hello', (params) => {
        expect(params).toEqual({ protocolVersion: 1, token: 'secret-token' });
        return { protocolVersion: 1, capabilities: { breakpoints: true } };
      });
      fake.handle('setBreakpoints', () => ({
        breakpoints: [
          { verified: true, line: 3 },
          { verified: false, line: 7, message: 'line has no executable code' },
        ],
      }));
      fake.handle('configurationDone', () => ({}));
      fake.handle('threads', () => ({
        threads: [{ id: 1, name: 'console: /ws/main.p' }],
      }));
      fake.handle('stackTrace', () => ({
        stackFrames: [
          {
            id: 10,
            name: 'MAIN:main',
            source: { path: '/ws/lib.p' },
            line: 5,
          },
        ],
        totalFrames: 1,
        truncated: false,
      }));
      fake.handle('scopes', () => ({
        scopes: [{ name: 'Locals', variablesReference: 100, expensive: false }],
      }));
      fake.handle('variables', () => ({
        variables: [
          {
            name: '$x',
            value: '"a"',
            type: 'string',
            variablesReference: 0,
          },
        ],
      }));
      fake.handle('continue', () => ({ allThreadsContinued: false }));
      for (const method of ['pause', 'next', 'stepIn', 'stepOut', 'disconnect']) {
        fake.handle(method, () => ({}));
      }

      const harness = new AdapterHarness({
        workspaceFolder: '/ws',
        defaultCwd: '/ws',
        parentEnv: {},
        platform: process.platform,
      });
      await harness.request('initialize', initializeArgs());
      const attach = await harness.request('attach', {
        type: 'parser3-apus',
        request: 'attach',
        name: 'Attach',
        debugPort: fake.port,
        debugToken: 'secret-token',
      });
      expect(attach.success).toBe(true);
      await harness.waitForEvent('initialized');
      expect(fake.requests[0]).toEqual({
        method: 'hello',
        params: { protocolVersion: 1, token: 'secret-token' },
      });

      const setBreakpoints = await harness.request('setBreakpoints', {
        source: { path: '/ws/main.p', name: 'main.p' },
        breakpoints: [{ line: 3 }, { line: 7 }],
        lines: [3, 7],
      });
      expect(setBreakpoints.success).toBe(true);
      expect(setBreakpoints.body).toEqual({
        breakpoints: [
          { id: 1, verified: true, line: 3 },
          { id: 2, verified: false, line: 7, message: 'line has no executable code' },
        ],
      });
      expect(fake.requests.at(-1)).toEqual({
        method: 'setBreakpoints',
        params: {
          source: { path: '/ws/main.p' },
          breakpoints: [{ line: 3 }, { line: 7 }],
        },
      });

      const configurationDone = await harness.request('configurationDone', {});
      expect(configurationDone.success).toBe(true);
      expect(fake.requests.at(-1)).toEqual({
        method: 'configurationDone',
        params: {},
      });

      const threads = await harness.request('threads');
      expect(threads.body).toEqual({
        threads: [{ id: 1, name: 'console: /ws/main.p' }],
      });
      expect(fake.requests.at(-1)).toEqual({ method: 'threads', params: {} });

      fake.sendEvent('stopped', { threadId: 1, reason: 'breakpoint' });
      const stopped = await harness.waitForEvent('stopped');
      expect(stopped.body).toEqual({ reason: 'breakpoint', threadId: 1 });

      const stackTrace = await harness.request('stackTrace', { threadId: 1 });
      expect(stackTrace.body).toMatchObject({
        stackFrames: [
          {
            id: 10,
            name: 'MAIN:main',
            line: 5,
            column: 1,
            source: { name: 'lib.p', path: '/ws/lib.p' },
          },
        ],
        totalFrames: 1,
      });
      expect(fake.requests.at(-1)).toEqual({
        method: 'stackTrace',
        params: { threadId: 1 },
      });

      const scopes = await harness.request('scopes', { frameId: 10 });
      expect(scopes.body).toEqual({
        scopes: [{ name: 'Locals', variablesReference: 100, expensive: false }],
      });
      expect(fake.requests.at(-1)).toEqual({
        method: 'scopes',
        params: { frameId: 10 },
      });

      const variables = await harness.request('variables', {
        variablesReference: 100,
        start: 2,
        count: 5,
      });
      expect(variables.body).toEqual({
        variables: [
          {
            name: '$x',
            value: '"a"',
            type: 'string',
            variablesReference: 0,
          },
        ],
      });
      expect(fake.requests.at(-1)).toEqual({
        method: 'variables',
        params: { variablesReference: 100, start: 2, count: 5 },
      });
      await harness.request('variables', { variablesReference: 100 });
      expect(fake.requests.at(-1)).toEqual({
        method: 'variables',
        params: { variablesReference: 100, start: 0, count: 100 },
      });

      const continued = await harness.request('continue', { threadId: 1 });
      expect(continued.body).toEqual({ allThreadsContinued: false });
      expect(fake.requests.at(-1)).toEqual({
        method: 'continue',
        params: { threadId: 1 },
      });

      await harness.request('pause', { threadId: 1 });
      expect(fake.requests.at(-1)).toEqual({
        method: 'pause',
        params: { threadId: 1 },
      });
      for (const method of ['next', 'stepIn', 'stepOut']) {
        const response = await harness.request(method, { threadId: 1 });
        expect(response.success).toBe(true);
        expect(fake.requests.at(-1)).toEqual({
          method,
          params: { threadId: 1 },
        });
      }

      fake.sendEvent('stopped', { threadId: 7, reason: 'entry' });
      const entryStopped = await harness.waitForEvent(
        'stopped',
        (event) => (event.body as { reason?: string }).reason === 'entry',
      );
      expect(entryStopped.body).toEqual({ reason: 'entry', threadId: 7 });

      fake.sendEvent('terminated', {});
      await harness.waitForEvent('terminated');

      const disconnect = await harness.request('disconnect', {});
      expect(disconnect.success).toBe(true);
      expect(fake.requests.at(-1)).toEqual({
        method: 'disconnect',
        params: {},
      });
    } finally {
      await fake.close();
    }
  });

  it('reports attach connection and handshake errors without retrying', async () => {
    const closedPort = await getFreeLoopbackPort();
    const harness = new AdapterHarness({
      workspaceFolder: '/ws',
      parentEnv: {},
      platform: process.platform,
    });
    await harness.request('initialize', initializeArgs());
    const started = Date.now();
    const refused = await harness.request('attach', {
      type: 'parser3-apus',
      request: 'attach',
      name: 'Attach',
      debugPort: closedPort,
      debugToken: 'secret-token',
    });
    expect(refused.success).toBe(false);
    expect(refused.message).toMatch(/Cannot connect to Parser3 debugger/);
    expect(refused.message).not.toContain('secret-token');
    expect(Date.now() - started).toBeLessThan(1500);

    const fake = new FakeEngine();
    await fake.start();
    try {
      fake.errors.set('hello', { code: 'unauthorized', message: 'unauthorized' });
      const unauthorized = await harness.request('attach', {
        type: 'parser3-apus',
        request: 'attach',
        name: 'Attach',
        debugPort: fake.port,
        debugToken: 'bad-token',
      });
      expect(unauthorized.success).toBe(false);
      expect(unauthorized.message).toMatch(/unauthorized/);
      expect(unauthorized.message).not.toContain('bad-token');
    } finally {
      await fake.close();
    }
  });

  it('launches a stub runtime, forwards output and sends stopOnEntry', async () => {
    const workspace = tempDir();
    const statePath = path.join(workspace, 'state.json');
    const logPath = `${statePath}.log`;
    const scriptPath = path.join(workspace, 'parser3-stub');
    const stub = `#!/usr/bin/env node
const fs = require('fs');
const net = require('net');
if (process.argv.includes('-h')) {
  process.stdout.write('Parser/3.5.2 debugger openssl\\n');
  process.exit(22);
}
const statePath = process.env.STUB_STATE;
const logPath = statePath + '.log';
const record = (entry) => fs.appendFileSync(logPath, JSON.stringify(entry) + '\\n');
fs.writeFileSync(statePath, JSON.stringify({ argv: process.argv.slice(2), env: process.env, pid: process.pid }));
const port = Number(process.env.PARSER3_DEBUG_PORT);
const token = process.env.PARSER3_DEBUG_TOKEN;
const server = net.createServer((socket) => {
  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk.toString();
    for (;;) {
      const index = buffer.indexOf('\\n');
      if (index < 0) return;
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      record({ method: message.method, params: message.params });
      const reply = (result) => socket.write(JSON.stringify({ id: message.id, result }) + '\\n');
      const fail = (code, message) => socket.write(JSON.stringify({ id: message.id, error: { code, message } }) + '\\n');
      if (message.method === 'hello') {
        if (message.params && message.params.token === token) reply({ protocolVersion: 1, capabilities: {} });
        else fail('unauthorized', 'unauthorized');
      } else if (message.method === 'setBreakpoints') {
        reply({ breakpoints: (message.params.breakpoints || []).map((bp) => ({ verified: true, line: bp.line })) });
      } else if (message.method === 'configurationDone') {
        reply({});
        setTimeout(() => {
          process.stdout.write('template output\\n');
          process.stderr.write('template warning\\n');
          socket.write(JSON.stringify({ event: 'stopped', body: { threadId: 9, reason: 'entry' } }) + '\\n');
        }, 20);
      } else if (message.method === 'disconnect') {
        reply({});
        socket.end();
        setTimeout(() => process.exit(0), 20);
      } else if (message.method === 'threads') {
        reply({ threads: [{ id: 9, name: 'console: main.p' }] });
      } else if (message.method === 'continue') {
        reply({ allThreadsContinued: false });
      } else {
        reply({});
      }
    }
  });
  socket.on('error', () => {});
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => process.exit(0));
`;
    fs.writeFileSync(scriptPath, stub, { mode: 0o755 });
    fs.chmodSync(scriptPath, 0o755);

    const harness = new AdapterHarness({
      workspaceFolder: workspace,
      defaultCwd: workspace,
      parentEnv: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        GREETING: 'hi',
      },
      platform: process.platform,
      retryTimeoutMs: 3000,
      preflightTimeoutMs: 3000,
    });
    await harness.request('initialize', initializeArgs());
    const launch = await harness.request('launch', {
      type: 'parser3-apus',
      request: 'launch',
      name: 'Debug main',
      mode: 'console',
      program: 'main.p',
      documentRoot: workspace,
      configFile: path.join(workspace, 'auto.p'),
      logFile: null,
      args: ['arg1', '${env:GREETING}'],
      env: {
        STUB_STATE: statePath,
        PARSER3_DEBUG_PORT: '1',
        PARSER3_DEBUG_TOKEN: 'user-token',
        PARSER3_DEBUG_WAIT: '0',
        PARSER3_HTTPD_MODE: 'threaded',
        GATEWAY_INTERFACE: 'CGI/1.1',
        REQUEST_METHOD: 'GET',
      },
      cwd: workspace,
      stopOnEntry: true,
      runtime: scriptPath,
    });
    expect(launch.success).toBe(true);
    await harness.waitForEvent('initialized');

    const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as {
      argv: string[];
      env: Record<string, string>;
    };
    expect(state.argv).toEqual([
      '-d',
      workspace,
      '-f',
      path.join(workspace, 'auto.p'),
      path.join(workspace, 'main.p'),
      'arg1',
      'hi',
    ]);
    expect(state.env.PARSER3_DEBUG_WAIT).toBe('1');
    expect(state.env.PARSER3_DEBUG_PORT).toMatch(/^\d+$/);
    expect(state.env.PARSER3_DEBUG_PORT).not.toBe('1');
    expect(state.env.PARSER3_DEBUG_TOKEN).not.toBe('user-token');
    expect(state.env.PARSER3_DEBUG_TOKEN).toMatch(/^[0-9a-f]{48}$/);
    expect(state.env.PARSER3_HTTPD_MODE).toBeUndefined();
    expect(state.env.GATEWAY_INTERFACE).toBeUndefined();
    expect(state.env.REQUEST_METHOD).toBeUndefined();

    await harness.request('setBreakpoints', {
      source: { path: path.join(workspace, 'main.p') },
      breakpoints: [{ line: 2 }],
    });
    const configurationDone = await harness.request('configurationDone', {});
    expect(configurationDone.success).toBe(true);
    const stopped = await harness.waitForEvent('stopped');
    expect(stopped.body).toEqual({ reason: 'entry', threadId: 9 });
    const stdout = await harness.waitForEvent(
      'output',
      (event) => (event.body as { output?: string }).output?.includes('template output') === true,
    );
    expect((stdout.body as { category?: string }).category).toBe('stdout');
    const stderr = await harness.waitForEvent(
      'output',
      (event) => (event.body as { output?: string }).output?.includes('template warning') === true,
    );
    expect((stderr.body as { category?: string }).category).toBe('stderr');

    const log = fs
      .readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as RecordedRequest);
    expect(log[0]?.method).toBe('hello');
    expect(log.find((entry) => entry.method === 'setBreakpoints')?.params).toEqual({
      source: { path: path.join(workspace, 'main.p') },
      breakpoints: [{ line: 2 }],
    });
    expect(log.find((entry) => entry.method === 'configurationDone')?.params).toEqual({
      stopOnEntry: true,
    });

    const disconnect = await harness.request('disconnect', {});
    expect(disconnect.success).toBe(true);
  });

  it('reports early exit with captured output', async () => {
    const workspace = tempDir();
    const scriptPath = path.join(workspace, 'parser3-early-exit');
    const stub = `#!/usr/bin/env node
if (process.argv.includes('-h')) {
  process.stdout.write('Parser/3.5.2 debugger openssl\\n');
  process.exit(22);
}
process.stderr.write('boom from stub\\n');
process.exit(3);
`;
    fs.writeFileSync(scriptPath, stub, { mode: 0o755 });
    fs.chmodSync(scriptPath, 0o755);

    const harness = new AdapterHarness({
      workspaceFolder: workspace,
      defaultCwd: workspace,
      parentEnv: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
      platform: process.platform,
      retryTimeoutMs: 2000,
      preflightTimeoutMs: 3000,
    });
    await harness.request('initialize', initializeArgs());
    const started = Date.now();
    const launch = await harness.request('launch', {
      type: 'parser3-apus',
      request: 'launch',
      name: 'Debug early exit',
      mode: 'console',
      program: 'main.p',
      cwd: workspace,
      runtime: scriptPath,
    });
    expect(launch.success).toBe(false);
    expect(launch.message).toMatch(/exited before the debugger connected/);
    expect(launch.message).toMatch(/exit code 3/);
    expect(launch.message).toContain('boom from stub');
    expect(Date.now() - started).toBeLessThan(1500);
    expect(harness.events('initialized')).toHaveLength(0);
  });

  it('rejects launch configurations with missing required fields', async () => {
    const harness = new AdapterHarness({
      workspaceFolder: tempDir(),
      parentEnv: {},
      platform: process.platform,
    });
    await harness.request('initialize', initializeArgs());
    const launch = await harness.request('launch', {
      type: 'parser3-apus',
      request: 'launch',
      name: 'Bad launch',
      mode: 'httpd',
      args: ['not-allowed'],
      httpdPort: 8080,
    });
    expect(launch.success).toBe(false);
    expect(launch.message).toMatch(/args/);
  });
});
