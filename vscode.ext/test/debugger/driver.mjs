import { spawn } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const fixturesDir = path.join(repoRoot, 'vscode.ext', 'fixtures', 'debugger');

export function runtimePath() {
  return process.env.PARSER3_DEBUGGER_RUNTIME || path.join(repoRoot, 'bin', 'parser3');
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export class ProtocolError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

export class DebuggerClient {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.eventWaiters = [];
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('close', () => this.onClose());
  }

  static async connect(port, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    let lastError;
    while (Date.now() < deadline) {
      try {
        const socket = await new Promise((resolve, reject) => {
          const s = createConnection({ host: '127.0.0.1', port });
          s.once('connect', () => resolve(s));
          s.once('error', reject);
        });
        return new DebuggerClient(socket);
      } catch (error) {
        lastError = error;
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    throw lastError ?? new Error('debugger port is not available');
  }

  onData(chunk) {
    this.buffer += chunk;
    for (;;) {
      const nl = this.buffer.indexOf('\n');
      if (nl < 0) return;
      const line = this.buffer.slice(0, nl).replace(/\r$/, '');
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (Object.prototype.hasOwnProperty.call(msg, 'event')) {
        const waiterIndex = this.eventWaiters.findIndex((w) => w.predicate(msg));
        if (waiterIndex >= 0) {
          const [waiter] = this.eventWaiters.splice(waiterIndex, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
        } else {
          this.events.push(msg);
        }
      } else if (Object.prototype.hasOwnProperty.call(msg, 'id')) {
        const pending = this.pending.get(msg.id);
        if (!pending) continue;
        this.pending.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.error) pending.reject(new ProtocolError(msg.error.code, msg.error.message));
        else pending.resolve(msg.result);
      }
    }
  }

  onClose() {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('debugger connection closed'));
    }
    this.pending.clear();
    for (const waiter of this.eventWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('debugger connection closed'));
    }
  }

  request(method, params = {}, timeoutMs = 5000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  waitForEvent(predicate, timeoutMs = 5000) {
    const index = this.events.findIndex(predicate);
    if (index >= 0) {
      const [msg] = this.events.splice(index, 1);
      return Promise.resolve(msg);
    }
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const i = this.eventWaiters.indexOf(waiter);
        if (i >= 0) this.eventWaiters.splice(i, 1);
        reject(new Error('timeout waiting for debugger event'));
      }, timeoutMs);
      this.eventWaiters.push(waiter);
    });
  }

  async hello(token, version = 1) {
    return this.request('hello', { protocolVersion: version, token });
  }

  close() {
    this.socket.destroy();
  }
}

export async function launchConsole(runtime, program, options = {}) {
  const port = options.port ?? (await freePort());
  const token = options.token ?? randomBytes(12).toString('hex');
  const env = {
    ...process.env,
    ...(options.env ?? {}),
    PARSER3_DEBUG_PORT: String(port),
    PARSER3_DEBUG_TOKEN: token,
    PARSER3_DEBUG_WAIT: '1',
  };
  const args = [...(options.args ?? []), program, ...(options.programArgs ?? [])];
  const child = spawn(runtime, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += String(d); });
  child.stderr.on('data', (d) => { stderr += String(d); });
  let client;
  try {
    client = await DebuggerClient.connect(port);
    await client.hello(token);
    return {
      client,
      child,
      port,
      token,
      output: () => ({ stdout, stderr }),
      async close() {
        try { await client.request('disconnect').catch(() => {}); } catch {}
        client.close();
        if (child.exitCode === null) child.kill();
        await new Promise((r) => {
          if (child.exitCode !== null) return r();
          child.once('exit', () => r());
          setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); r(); }, 1000);
        });
      },
    };
  } catch (error) {
    child.kill();
    client?.close();
    throw new Error(`${error.message}\nstdout: ${stdout}\nstderr: ${stderr}`);
  }
}

export async function launchHttpd(runtime, options = {}) {
  const port = options.port ?? (await freePort());
  const token = options.token ?? randomBytes(12).toString('hex');
  const httpPort = options.httpPort ?? (await freePort());
  const docroot = options.docroot ?? path.join(fixturesDir, 'httpdoc');
  const config = options.config ?? path.join(docroot, 'auto.p');
  const env = {
    ...process.env,
    ...(options.env ?? {}),
    PARSER3_DEBUG_PORT: String(port),
    PARSER3_DEBUG_TOKEN: token,
    PARSER3_DEBUG_WAIT: '1',
  };
  const child = spawn(runtime, ['-p', String(httpPort), '-d', docroot, '-f', config], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += String(d); });
  child.stderr.on('data', (d) => { stderr += String(d); });
  try {
    const client = await DebuggerClient.connect(port);
    await client.hello(token);
    return {
      client,
      child,
      port,
      token,
      httpPort,
      output: () => ({ stdout, stderr }),
      async close() {
        try { await client.request('disconnect').catch(() => {}); } catch {}
        client.close();
        if (child.exitCode === null) child.kill();
        await new Promise((r) => {
          if (child.exitCode !== null) return r();
          child.once('exit', () => r());
          setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); r(); }, 1000);
        });
      },
    };
  } catch (error) {
    child.kill();
    throw new Error(`${error.message}\nstdout: ${stdout}\nstderr: ${stderr}`);
  }
}

export async function waitForHttp(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/hello.p`);
      await res.text();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  throw lastError ?? new Error('httpd is not ready');
}
