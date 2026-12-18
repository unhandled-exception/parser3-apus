import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as path from 'path';
import {
  DebugSession,
  InitializedEvent,
  OutputEvent,
  Scope,
  Source,
  StackFrame,
  StoppedEvent,
  TerminatedEvent,
  Thread,
} from '@vscode/debugadapter';
import { DebugProtocol } from '@vscode/debugprotocol';
import {
  DebugConfigError,
  DebugVariableContext,
  ResolvedAttachConfig,
  ResolvedLaunchConfig,
  buildLaunchEnv,
  buildParser3Args,
  resolveAttachConfiguration,
  resolveLaunchConfiguration,
} from './config';
import {
  RuntimeError,
  checkDebuggerSupport,
  resolveExplicitRuntime,
  resolveRuntime,
} from './binary';
import {
  EngineClient,
  EngineRequestError,
  EngineStoppedBody,
  getFreeLoopbackPort,
} from './engineClient';

export interface Parser3DebugAdapterOptions {
  settingPath?: string | null;
  workspaceFolder?: string;
  activeFile?: string;
  parentEnv?: NodeJS.ProcessEnv;
  defaultCwd?: string;
  platform?: NodeJS.Platform;
  retryTimeoutMs?: number;
  preflightTimeoutMs?: number;
}

interface EngineBreakpointsResult {
  breakpoints?: Array<{
    verified?: boolean;
    line?: number;
    message?: string;
  }>;
}

interface EngineThreadsResult {
  threads?: Array<{ id: number; name: string }>;
}

interface EngineStackFrame {
  id: number;
  name: string;
  source?: { path?: string };
  line: number;
}

interface EngineStackTraceResult {
  stackFrames?: EngineStackFrame[];
  totalFrames?: number;
  truncated?: boolean;
}

interface EngineScopesResult {
  scopes?: Array<{
    name: string;
    variablesReference: number;
    expensive?: boolean;
  }>;
}

interface EngineVariable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
}

interface EngineVariablesResult {
  variables?: EngineVariable[];
  truncated?: boolean;
}

interface EngineContinueResult {
  allThreadsContinued?: boolean;
}

type LaunchOrAttach = 'launch' | 'attach';

export class Parser3DebugAdapter extends DebugSession {
  private engine: EngineClient | undefined;
  private child: cp.ChildProcess | undefined;
  private childExited = false;
  private sessionKind: LaunchOrAttach | undefined;
  private launchConfig: ResolvedLaunchConfig | undefined;
  private attachConfig: ResolvedAttachConfig | undefined;
  private disconnected = false;
  private terminatedSent = false;

  constructor(private readonly options: Parser3DebugAdapterOptions = {}) {
    super(true);
  }

  protected override initializeRequest(
    response: DebugProtocol.InitializeResponse,
  ): void {
    response.body = {
      supportsConfigurationDoneRequest: true,
    };
    this.sendResponse(response);
  }

  protected override launchRequest(
    response: DebugProtocol.LaunchResponse,
    args: DebugProtocol.LaunchRequestArguments,
  ): void {
    void this.handleLaunch(response, args);
  }

  protected override attachRequest(
    response: DebugProtocol.AttachResponse,
    args: DebugProtocol.AttachRequestArguments,
  ): void {
    void this.handleAttach(response, args);
  }

  protected override setBreakPointsRequest(
    response: DebugProtocol.SetBreakpointsResponse,
    args: DebugProtocol.SetBreakpointsArguments,
  ): void {
    void this.handleSetBreakpoints(response, args);
  }

  protected override configurationDoneRequest(
    response: DebugProtocol.ConfigurationDoneResponse,
  ): void {
    void this.handleConfigurationDone(response);
  }

  protected override threadsRequest(response: DebugProtocol.ThreadsResponse): void {
    void this.handleThreads(response);
  }

  protected override stackTraceRequest(
    response: DebugProtocol.StackTraceResponse,
    args: DebugProtocol.StackTraceArguments,
  ): void {
    void this.handleStackTrace(response, args);
  }

  protected override scopesRequest(
    response: DebugProtocol.ScopesResponse,
    args: DebugProtocol.ScopesArguments,
  ): void {
    void this.handleScopes(response, args);
  }

  protected override variablesRequest(
    response: DebugProtocol.VariablesResponse,
    args: DebugProtocol.VariablesArguments,
  ): void {
    void this.handleVariables(response, args);
  }

  protected override continueRequest(
    response: DebugProtocol.ContinueResponse,
    args: DebugProtocol.ContinueArguments,
  ): void {
    void this.handleContinue(response, args);
  }

  protected override pauseRequest(
    response: DebugProtocol.PauseResponse,
    args: DebugProtocol.PauseArguments,
  ): void {
    void this.handlePause(response, args);
  }

  protected override nextRequest(
    response: DebugProtocol.NextResponse,
    args: DebugProtocol.NextArguments,
  ): void {
    void this.handleStep(response, 'next', args.threadId);
  }

  protected override stepInRequest(
    response: DebugProtocol.StepInResponse,
    args: DebugProtocol.StepInArguments,
  ): void {
    void this.handleStep(response, 'stepIn', args.threadId);
  }

  protected override stepOutRequest(
    response: DebugProtocol.StepOutResponse,
    args: DebugProtocol.StepOutArguments,
  ): void {
    void this.handleStep(response, 'stepOut', args.threadId);
  }

  protected override disconnectRequest(
    response: DebugProtocol.DisconnectResponse,
  ): void {
    void this.handleDisconnect(response);
  }

  protected override terminateRequest(
    response: DebugProtocol.TerminateResponse,
  ): void {
    this.sendFailure(response, 'terminate is not supported');
  }

  private variableContext(): DebugVariableContext {
    return {
      workspaceFolder: this.options.workspaceFolder,
      activeFile: this.options.activeFile,
      env: this.options.parentEnv ?? process.env,
      defaultCwd:
        this.options.defaultCwd ??
        this.options.workspaceFolder ??
        process.cwd(),
    };
  }

  private sendFailure(response: DebugProtocol.Response, message: string): void {
    this.sendErrorResponse(response, 2000, '{_message}', { _message: message });
  }

  private formatError(error: unknown): string {
    if (error instanceof DebugConfigError || error instanceof RuntimeError) {
      return `Parser3 APUS: ${error.message}`;
    }
    if (error instanceof EngineRequestError) {
      const code = error.code !== undefined ? String(error.code) : '';
      const suffix =
        code && !error.message.includes(code) ? ` (${code})` : '';
      return `Parser3 APUS: Parser3 debugger error: ${error.message}${suffix}`;
    }
    if (error instanceof Error) {
      return `Parser3 APUS: ${error.message}`;
    }
    return `Parser3 APUS: ${String(error)}`;
  }

  private async handleLaunch(
    response: DebugProtocol.LaunchResponse,
    args: DebugProtocol.LaunchRequestArguments,
  ): Promise<void> {
    let child: cp.ChildProcess | undefined;
    let engine: EngineClient | undefined;
    let abort: AbortController | undefined;
    let exitedBeforeReady = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let spawnError: Error | undefined;
    let bufferedOutput = '';

    try {
      const context = this.variableContext();
      const config = resolveLaunchConfiguration(args, context);
      const runtime = resolveRuntime({
        runtime: config.runtime,
        settingPath: this.options.settingPath,
        workspaceFolder: this.options.workspaceFolder,
        cwd: config.cwd,
        env: config.env,
        platform: this.options.platform,
      });
      await checkDebuggerSupport(runtime.command, {
        env: config.env,
        timeoutMs: this.options.preflightTimeoutMs ?? 5000,
      });

      const port = await getFreeLoopbackPort();
      const token = crypto.randomBytes(24).toString('hex');
      const spawnEnv = buildLaunchEnv(config, port, token);
      const spawnArgs = buildParser3Args(config);

      abort = new AbortController();
      child = cp.spawn(runtime.command, spawnArgs, {
        cwd: config.cwd,
        env: spawnEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const launchChild = child;
      this.child = launchChild;
      launchChild.stdout?.setEncoding('utf8');
      launchChild.stderr?.setEncoding('utf8');
      launchChild.stdout?.on('data', (data: string) => {
        if (this.disconnected) return;
        bufferedOutput = this.appendBounded(bufferedOutput, data);
        this.sendOutput(data, 'stdout');
      });
      launchChild.stderr?.on('data', (data: string) => {
        if (this.disconnected) return;
        bufferedOutput = this.appendBounded(bufferedOutput, data);
        this.sendOutput(data, 'stderr');
      });
      launchChild.once('error', (error) => {
        spawnError = error;
        abort?.abort();
      });
      launchChild.once('close', (code, signal) => {
        if (this.child === launchChild) {
          this.childExited = true;
        }
        exitedBeforeReady = this.sessionKind !== 'launch' || this.engine === undefined;
        exitCode = code;
        exitSignal = signal;
        abort?.abort();
        if (
          this.sessionKind === 'launch' &&
          this.engine !== undefined &&
          this.child === launchChild &&
          !this.disconnected &&
          !this.terminatedSent
        ) {
          const activeEngine = this.engine;
          this.engine = undefined;
          activeEngine.close();
          this.sessionKind = undefined;
          this.finishWithTerminated();
        }
      });

      try {
        engine = await EngineClient.connectWithRetry(port, {
          signal: abort.signal,
          timeoutMs: 1000,
          retryTimeoutMs: this.options.retryTimeoutMs ?? 3000,
        });
      } catch (error) {
        if (spawnError) {
          throw new Error(
            `Failed to start Parser3 runtime "${runtime.command}": ${spawnError.message}`,
          );
        }
        if (exitedBeforeReady || launchChild.exitCode !== null || launchChild.signalCode !== null) {
          throw new Error(this.earlyExitMessage(exitCode, exitSignal, bufferedOutput));
        }
        throw new Error(
          `Failed to connect to Parser3 debugger at 127.0.0.1:${port}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      try {
        await engine.hello(token);
      } catch (error) {
        if (spawnError) {
          throw new Error(
            `Failed to start Parser3 runtime "${runtime.command}": ${spawnError.message}`,
          );
        }
        if (
          exitedBeforeReady ||
          launchChild.exitCode !== null ||
          launchChild.signalCode !== null
        ) {
          throw new Error(
            this.earlyExitMessage(
              launchChild.exitCode ?? exitCode,
              launchChild.signalCode ?? exitSignal,
              bufferedOutput,
            ),
          );
        }
        throw error;
      }

      if (launchChild.exitCode !== null || launchChild.signalCode !== null) {
        throw new Error(
          this.earlyExitMessage(
            launchChild.exitCode,
            launchChild.signalCode,
            bufferedOutput,
          ),
        );
      }

      this.launchConfig = config;
      this.attachConfig = undefined;
      this.child = launchChild;
      this.childExited = false;
      this.sessionKind = 'launch';
      this.terminatedSent = false;
      this.engine = engine;
      this.attachEngineListeners(engine);
      this.sendResponse(response);
      this.sendEvent(new InitializedEvent());
    } catch (error) {
      if (engine) engine.close();
      if (child && child.exitCode === null && child.signalCode === null) {
        terminateChild(child);
      }
      if (this.child === child) this.child = undefined;
      this.engine = undefined;
      this.sessionKind = undefined;
      this.launchConfig = undefined;
      this.sendFailure(response, this.formatError(error));
    }
  }

  private async handleAttach(
    response: DebugProtocol.AttachResponse,
    args: DebugProtocol.AttachRequestArguments,
  ): Promise<void> {
    let engine: EngineClient | undefined;
    try {
      const context = this.variableContext();
      const config = resolveAttachConfiguration(args, context);
      const baseCwd =
        this.options.workspaceFolder ??
        this.options.defaultCwd ??
        process.cwd();
      if (
        (typeof config.runtime === 'string' && config.runtime.length > 0) ||
        (typeof this.options.settingPath === 'string' &&
          this.options.settingPath.trim().length > 0)
      ) {
        const explicit = resolveExplicitRuntime({
          runtime: config.runtime,
          settingPath: this.options.settingPath,
          workspaceFolder: this.options.workspaceFolder,
          cwd: baseCwd,
          env: context.env,
          platform: this.options.platform,
        });
        if (explicit) {
          await checkDebuggerSupport(explicit.command, {
            env: context.env,
            timeoutMs: this.options.preflightTimeoutMs ?? 5000,
          });
        }
      }

      try {
        engine = await EngineClient.connect(config.debugPort, { timeoutMs: 5000 });
      } catch (error) {
        throw new Error(
          `Cannot connect to Parser3 debugger at 127.0.0.1:${config.debugPort}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      await engine.hello(config.debugToken);

      this.engine = engine;
      this.attachConfig = config;
      this.launchConfig = undefined;
      this.child = undefined;
      this.sessionKind = 'attach';
      this.terminatedSent = false;
      this.attachEngineListeners(engine);
      this.sendResponse(response);
      this.sendEvent(new InitializedEvent());
    } catch (error) {
      if (engine) engine.close();
      this.engine = undefined;
      this.sessionKind = undefined;
      this.attachConfig = undefined;
      this.sendFailure(response, this.formatError(error));
    }
  }

  private attachEngineListeners(engine: EngineClient): void {
    engine.on('stopped', (body: EngineStoppedBody) => {
      if (this.engine !== engine || this.disconnected) return;
      const reason = mapStoppedReason(body?.reason);
      const threadId = typeof body?.threadId === 'number' ? body.threadId : 1;
      this.sendEvent(new StoppedEvent(reason, threadId));
    });
    engine.on('terminated', () => {
      if (this.engine !== engine || this.disconnected) return;
      this.finishWithTerminated();
    });
    engine.on('protocolError', (error: Error) => {
      if (this.engine !== engine || this.disconnected) return;
      this.sendOutput(`Parser3 debugger protocol error: ${error.message}\n`, 'stderr');
    });
    engine.on('close', () => {
      if (this.engine !== engine || this.disconnected || this.terminatedSent) return;
      const child = this.child;
      this.engine = undefined;
      this.sessionKind = undefined;
      if (child && !this.childExited) terminateChild(child);
      this.finishWithTerminated();
    });
  }

  private finishWithTerminated(): void {
    if (this.terminatedSent) return;
    this.terminatedSent = true;
    this.sendEvent(new TerminatedEvent());
  }

  private appendBounded(current: string, chunk: string): string {
    const next = current + chunk;
    const limit = 64 * 1024;
    return next.length > limit ? next.slice(next.length - limit) : next;
  }

  private earlyExitMessage(
    code: number | null,
    signal: NodeJS.Signals | null,
    output: string,
  ): string {
    const status = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`;
    const details = output.trim();
    return `Parser3 exited before the debugger connected (${status})${
      details ? `\n${details}` : ''
    }`;
  }

  private sendOutput(text: string, category: string): void {
    if (!text) return;
    this.sendEvent(new OutputEvent(text, category));
  }

  private requireEngine(): EngineClient {
    if (!this.engine) {
      throw new Error('Parser3 debugger is not connected');
    }
    return this.engine;
  }

  private async handleSetBreakpoints(
    response: DebugProtocol.SetBreakpointsResponse,
    args: DebugProtocol.SetBreakpointsArguments,
  ): Promise<void> {
    try {
      const engine = this.requireEngine();
      const sourcePath = args.source?.path;
      if (!sourcePath) {
        throw new Error('setBreakpoints requires a source path');
      }
      const requested =
        args.breakpoints ??
        args.lines?.map((line) => ({ line })) ??
        [];
      const result = await engine.request<EngineBreakpointsResult>('setBreakpoints', {
        source: { path: sourcePath },
        breakpoints: requested.map((breakpoint) => ({ line: breakpoint.line })),
      });
      const mapped = (result.breakpoints ?? []).map((breakpoint, index) => {
        const line =
          typeof breakpoint.line === 'number'
            ? breakpoint.line
            : (requested[index]?.line ?? 0);
        const dapBreakpoint: DebugProtocol.Breakpoint = {
          id: index + 1,
          verified: breakpoint.verified === true,
          line,
        };
        if (breakpoint.message) dapBreakpoint.message = breakpoint.message;
        return dapBreakpoint;
      });
      response.body = { breakpoints: mapped };
      this.sendResponse(response);
    } catch (error) {
      this.sendFailure(response, this.formatError(error));
    }
  }

  private async handleConfigurationDone(
    response: DebugProtocol.ConfigurationDoneResponse,
  ): Promise<void> {
    try {
      const engine = this.requireEngine();
      const params: Record<string, unknown> = {};
      if (this.sessionKind === 'launch') {
        params.stopOnEntry = this.launchConfig?.stopOnEntry ?? false;
      }
      await engine.request('configurationDone', params);
      response.body = {};
      this.sendResponse(response);
    } catch (error) {
      this.sendFailure(response, this.formatError(error));
    }
  }

  private async handleThreads(response: DebugProtocol.ThreadsResponse): Promise<void> {
    try {
      const engine = this.requireEngine();
      const result = await engine.request<EngineThreadsResult>('threads');
      response.body = {
        threads: (result.threads ?? []).map(
          (thread) => new Thread(thread.id, thread.name),
        ),
      };
      this.sendResponse(response);
    } catch (error) {
      this.sendFailure(response, this.formatError(error));
    }
  }

  private async handleStackTrace(
    response: DebugProtocol.StackTraceResponse,
    args: DebugProtocol.StackTraceArguments,
  ): Promise<void> {
    try {
      const engine = this.requireEngine();
      const result = await engine.request<EngineStackTraceResult>('stackTrace', {
        threadId: args.threadId,
      });
      const frames = (result.stackFrames ?? []).map((frame) => {
        const sourcePath = frame.source?.path;
        const source = sourcePath
          ? new Source(path.basename(sourcePath), sourcePath)
          : undefined;
        const dapFrame = new StackFrame(frame.id, frame.name, source, frame.line, 1);
        return dapFrame;
      });
      response.body = {
        stackFrames: frames,
        totalFrames: result.totalFrames ?? frames.length,
      };
      this.sendResponse(response);
    } catch (error) {
      this.sendFailure(response, this.formatError(error));
    }
  }

  private async handleScopes(
    response: DebugProtocol.ScopesResponse,
    args: DebugProtocol.ScopesArguments,
  ): Promise<void> {
    try {
      const engine = this.requireEngine();
      const result = await engine.request<EngineScopesResult>('scopes', {
        frameId: args.frameId,
      });
      response.body = {
        scopes: (result.scopes ?? []).map(
          (scope) =>
            new Scope(scope.name, scope.variablesReference, scope.expensive === true),
        ),
      };
      this.sendResponse(response);
    } catch (error) {
      this.sendFailure(response, this.formatError(error));
    }
  }

  private async handleVariables(
    response: DebugProtocol.VariablesResponse,
    args: DebugProtocol.VariablesArguments,
  ): Promise<void> {
    try {
      const engine = this.requireEngine();
      const result = await engine.request<EngineVariablesResult>('variables', {
        variablesReference: args.variablesReference,
        start: args.start ?? 0,
        count: args.count ?? 100,
      });
      response.body = {
        variables: (result.variables ?? []).map((variable) => {
          const mapped: DebugProtocol.Variable = {
            name: variable.name,
            value: variable.value,
            variablesReference: variable.variablesReference,
          };
          if (typeof variable.type === 'string') mapped.type = variable.type;
          return mapped;
        }),
      };
      this.sendResponse(response);
    } catch (error) {
      this.sendFailure(response, this.formatError(error));
    }
  }

  private async handleContinue(
    response: DebugProtocol.ContinueResponse,
    args: DebugProtocol.ContinueArguments,
  ): Promise<void> {
    try {
      const engine = this.requireEngine();
      const result = await engine.request<EngineContinueResult>('continue', {
        threadId: args.threadId,
      });
      response.body = {
        allThreadsContinued: result.allThreadsContinued === true,
      };
      this.sendResponse(response);
    } catch (error) {
      this.sendFailure(response, this.formatError(error));
    }
  }

  private async handlePause(
    response: DebugProtocol.PauseResponse,
    args: DebugProtocol.PauseArguments,
  ): Promise<void> {
    try {
      const engine = this.requireEngine();
      const params: Record<string, unknown> = {};
      if (typeof args.threadId === 'number') params.threadId = args.threadId;
      await engine.request('pause', params);
      response.body = {};
      this.sendResponse(response);
    } catch (error) {
      this.sendFailure(response, this.formatError(error));
    }
  }

  private async handleStep(
    response: DebugProtocol.Response,
    method: 'next' | 'stepIn' | 'stepOut',
    threadId: number,
  ): Promise<void> {
    try {
      const engine = this.requireEngine();
      await engine.request(method, { threadId });
      response.body = {};
      this.sendResponse(response);
    } catch (error) {
      this.sendFailure(response, this.formatError(error));
    }
  }

  private async handleDisconnect(
    response: DebugProtocol.DisconnectResponse,
  ): Promise<void> {
    this.disconnected = true;
    const engine = this.engine;
    const child = this.child;
    const kind = this.sessionKind;
    this.engine = undefined;
    this.sessionKind = undefined;
    if (engine) {
      try {
        await engine.request('disconnect', {}, 2000);
      } catch {
        // The engine may already be gone or the connection may be closed.
      }
      engine.close();
    }
    if (kind === 'launch' && child && !this.childExited) {
      terminateChild(child);
    }
    this.child = undefined;
    response.body = {};
    this.sendResponse(response);
  }
}

function mapStoppedReason(reason: string | undefined): string {
  switch (reason) {
    case 'entry':
    case 'breakpoint':
    case 'step':
    case 'pause':
      return reason;
    default:
      return 'pause';
  }
}

function terminateChild(child: cp.ChildProcess): void {
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }, 2000);
  timer.unref?.();
}

