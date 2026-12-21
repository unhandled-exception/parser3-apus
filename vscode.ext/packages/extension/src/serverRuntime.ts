import * as cp from 'child_process';

export interface ServerInvocationOptions {
  serverPath: string | null;
  bundledServerPath: string;
  execPath: string;
  env: NodeJS.ProcessEnv;
  electronVersion?: string;
}

export interface ServerInvocation {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  label: string;
  displayCommand: string;
}

function formatCommand(command: string, args: string[]): string {
  return [command, ...args]
    .map((part) => (/\s/.test(part) ? JSON.stringify(part) : part))
    .join(' ');
}

export function buildServerInvocation(
  args: string[],
  options: ServerInvocationOptions,
): ServerInvocation {
  const serverPath = options.serverPath?.trim();
  if (serverPath) {
    return {
      command: serverPath,
      args,
      env: { ...options.env },
      label: serverPath,
      displayCommand: formatCommand(serverPath, args),
    };
  }
  const env = { ...options.env };
  const isElectron =
    Boolean(options.electronVersion) || options.env.ELECTRON_RUN_AS_NODE === '1';
  if (isElectron) {
    env.ELECTRON_RUN_AS_NODE = '1';
  } else {
    delete env.ELECTRON_RUN_AS_NODE;
  }
  const command = options.execPath;
  const fullArgs = [options.bundledServerPath, ...args];
  return {
    command,
    args: fullArgs,
    env,
    label: options.bundledServerPath,
    displayCommand: formatCommand(command, fullArgs),
  };
}

export function spawnServerProcess(invocation: ServerInvocation): {
  child: cp.ChildProcess;
  ready: Promise<cp.ChildProcess>;
} {
  const child = cp.spawn(invocation.command, invocation.args, {
    env: invocation.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const ready = new Promise<cp.ChildProcess>((resolve, reject) => {
    const onError = (error: Error): void => {
      child.off('spawn', onSpawn);
      reject(error);
    };
    const onSpawn = (): void => {
      child.off('error', onError);
      resolve(child);
    };
    child.once('error', onError);
    child.once('spawn', onSpawn);
  });
  child.on('error', () => {
    // Ошибка старта сообщается через ready; поздние ошибки не должны ронять хост.
  });
  return { child, ready };
}

export function terminateServerProcess(child: cp.ChildProcess | undefined): boolean {
  if (!child || child.exitCode !== null || child.signalCode !== null) return false;
  try {
    return child.kill('SIGKILL');
  } catch {
    return false;
  }
}

export interface StoppableClient {
  stop(): Promise<void>;
  dispose(): Promise<void>;
}

export async function stopServerProcess(options: {
  client: StoppableClient;
  child: cp.ChildProcess | undefined;
  commandLine: string;
  log: (line: string) => void;
}): Promise<void> {
  let stopError: unknown;
  try {
    await options.client.stop();
  } catch (err) {
    stopError = err;
  }
  const exited = await waitForProcessExit(options.child, stopError ? 0 : 1000);
  if (!exited && terminateServerProcess(options.child)) {
    options.log(
      `[warn] language server process killed after stop timeout (${options.commandLine})`,
    );
  }
  try {
    await options.client.dispose();
  } catch {
    // Клиент уже остановлен или недоступен.
  }
  if (stopError) {
    throw new Error(`${(stopError as Error).message} (${options.commandLine})`);
  }
}

export function waitForProcessExit(
  child: cp.ChildProcess | undefined,
  timeoutMs: number,
): Promise<boolean> {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
  });
}
