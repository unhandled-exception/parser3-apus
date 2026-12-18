import { EventEmitter } from 'events';
import * as net from 'net';

export const MAX_PROTOCOL_LINE_BYTES = 1024 * 1024;

export interface EngineStoppedBody {
  threadId: number;
  reason: string;
}

export interface EngineHelloResult {
  protocolVersion: number;
  capabilities?: Record<string, unknown>;
}

export class EngineRequestError extends Error {
  readonly code: string | number | undefined;

  constructor(code: string | number | undefined, message: string) {
    super(message);
    this.name = 'EngineRequestError';
    this.code = code;
  }
}

export class EngineProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineProtocolError';
  }
}

export interface EngineConnectOptions {
  host?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface EngineRetryOptions extends EngineConnectOptions {
  retryTimeoutMs?: number;
  initialRetryDelayMs?: number;
  maxRetryDelayMs?: number;
}

export interface EngineCloseInfo {
  intentional: boolean;
  error?: Error;
}

interface PendingRequest {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

function abortError(): Error {
  const error = new Error('Connection aborted');
  (error as NodeJS.ErrnoException).code = 'ABORT_ERR';
  return error;
}

function isConnectionRefused(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ECONNREFUSED';
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function connectSocket(
  port: number,
  host: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const socket = new net.Socket();
    let settled = false;
    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.removeListener('connect', onConnect);
      socket.removeListener('error', onError);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(error);
    };
    const onConnect = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.setNoDelay(true);
      resolve(socket);
    };
    const onError = (error: Error): void => {
      fail(error);
    };
    const onAbort = (): void => {
      fail(abortError());
    };
    const timer = setTimeout(() => {
      const error = new Error(
        `Timed out connecting to Parser3 debugger on ${host}:${port}`,
      ) as NodeJS.ErrnoException;
      error.code = 'ETIMEDOUT';
      fail(error);
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.once('connect', onConnect);
    socket.once('error', onError);
    socket.connect(port, host);
  });
}

export async function getFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (error) => {
      reject(error);
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (typeof address === 'object' && address !== null) {
        const port = address.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('failed to allocate a loopback port')));
      }
    });
  });
}

export class EngineClient extends EventEmitter {
  private readonly socket: net.Socket;
  private buffer: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private closed = false;
  private intentionalClose = false;
  private lastError: Error | undefined;

  constructor(socket: net.Socket) {
    super();
    this.socket = socket;
    this.socket.on('data', (chunk: Buffer | string) => {
      this.onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
    });
    this.socket.on('error', (error: Error) => {
      this.lastError = error;
      this.socket.destroy();
    });
    this.socket.once('close', () => {
      this.finalizeClose();
    });
  }

  static async connect(
    port: number,
    options: EngineConnectOptions = {},
  ): Promise<EngineClient> {
    const socket = await connectSocket(
      port,
      options.host ?? '127.0.0.1',
      options.timeoutMs ?? 5000,
      options.signal,
    );
    return new EngineClient(socket);
  }

  static async connectWithRetry(
    port: number,
    options: EngineRetryOptions = {},
  ): Promise<EngineClient> {
    const retryTimeoutMs = options.retryTimeoutMs ?? 3000;
    const initialDelay = options.initialRetryDelayMs ?? 20;
    const maxDelay = options.maxRetryDelayMs ?? 100;
    const deadline = Date.now() + retryTimeoutMs;
    let currentDelay = initialDelay;
    let lastError: unknown;
    for (;;) {
      if (options.signal?.aborted) throw abortError();
      try {
        return await EngineClient.connect(port, {
          ...options,
          timeoutMs: options.timeoutMs ?? 1000,
        });
      } catch (error) {
        lastError = error;
        if (!isConnectionRefused(error) || options.signal?.aborted) throw error;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw lastError;
        await delay(Math.min(currentDelay, remaining), options.signal);
        currentDelay = Math.min(currentDelay * 2, maxDelay);
      }
    }
  }

  async hello(token: string): Promise<EngineHelloResult> {
    const result = await this.request<EngineHelloResult>('hello', {
      protocolVersion: 1,
      token,
    });
    if (!result || result.protocolVersion !== 1) {
      throw new EngineRequestError(
        'incompatible_version',
        `Unsupported Parser3 debugger protocol version: ${String(result?.protocolVersion)}`,
      );
    }
    return result;
  }

  request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15000,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error('Parser3 debugger connection is closed'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        pending.reject(
          new Error(`Parser3 debugger request "${method}" timed out`),
        );
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        method,
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      const line = `${JSON.stringify({ id, method, params })}\n`;
      try {
        this.socket.write(line, 'utf8');
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.intentionalClose = true;
    this.socket.destroy();
    this.finalizeClose();
  }

  private finalizeClose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(
        this.lastError
          ? new Error(
              `Parser3 debugger connection closed during "${pending.method}": ${this.lastError.message}`,
            )
          : new Error(`Parser3 debugger connection closed during "${pending.method}"`),
      );
      this.pending.delete(id);
    }
    const info: EngineCloseInfo = {
      intentional: this.intentionalClose,
      error: this.lastError,
    };
    this.emit('close', info);
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const newlineIndex = this.buffer.indexOf(0x0a);
      if (newlineIndex < 0) {
        if (this.buffer.length > MAX_PROTOCOL_LINE_BYTES) {
          this.reportProtocolError(
            new EngineProtocolError('Parser3 debugger message exceeds 1 MiB limit'),
          );
        }
        return;
      }
      if (newlineIndex > MAX_PROTOCOL_LINE_BYTES) {
        this.reportProtocolError(
          new EngineProtocolError('Parser3 debugger message exceeds 1 MiB limit'),
        );
        return;
      }
      let line = this.buffer.subarray(0, newlineIndex).toString('utf8');
      this.buffer = this.buffer.subarray(newlineIndex + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.trim().length === 0) continue;
      this.handleLine(line);
      if (this.closed) return;
    }
  }

  private reportProtocolError(error: Error): void {
    this.lastError = error;
    this.emit('protocolError', error);
    this.socket.destroy();
    this.finalizeClose();
  }

  private handleLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.reportProtocolError(
        new EngineProtocolError('Parser3 debugger sent invalid JSON'),
      );
      return;
    }
    if (typeof message !== 'object' || message === null || Array.isArray(message)) {
      this.reportProtocolError(
        new EngineProtocolError('Parser3 debugger sent an invalid NDJSON message'),
      );
      return;
    }
    const record = message as Record<string, unknown>;
    if (typeof record.event === 'string') {
      this.emit(record.event, record.body ?? {});
      return;
    }
    if (typeof record.id === 'number') {
      const pending = this.pending.get(record.id);
      if (!pending) return;
      this.pending.delete(record.id);
      clearTimeout(pending.timer);
      if (record.error !== undefined) {
        const errorRecord =
          typeof record.error === 'object' && record.error !== null
            ? (record.error as Record<string, unknown>)
            : {};
        const rawCode = errorRecord.code;
        const code =
          typeof rawCode === 'string' || typeof rawCode === 'number'
            ? rawCode
            : undefined;
        const messageText =
          typeof errorRecord.message === 'string' && errorRecord.message.length > 0
            ? errorRecord.message
            : `Parser3 debugger request "${pending.method}" failed`;
        pending.reject(new EngineRequestError(code, messageText));
      } else {
        pending.resolve(record.result ?? {});
      }
      return;
    }
    this.reportProtocolError(
      new EngineProtocolError('Parser3 debugger sent an unrecognized message'),
    );
  }
}
