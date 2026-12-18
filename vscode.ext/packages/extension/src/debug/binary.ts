import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { DebugVariableContext, expandDebugVariables } from './config';

export class RuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuntimeError';
  }
}

export interface RuntimeResolutionOptions {
  runtime?: string;
  settingPath?: string | null;
  workspaceFolder?: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export interface RuntimeSelection {
  command: string;
  explicit: boolean;
}

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function pathExists(filePath: string): boolean {
  try {
    fs.statSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function isExecutable(filePath: string, platform: NodeJS.Platform): boolean {
  if (!isFile(filePath)) return false;
  if (platform === 'win32') return true;
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function expandCandidate(
  candidate: string,
  cwd: string,
  context: DebugVariableContext,
): string {
  const expanded = expandDebugVariables(candidate.trim(), context);
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(cwd, expanded);
}

function validateExplicit(
  candidate: string,
  label: string,
  cwd: string,
  context: DebugVariableContext,
  platform: NodeJS.Platform,
): RuntimeSelection {
  const resolved = expandCandidate(candidate, cwd, context);
  if (!pathExists(resolved)) {
    throw new RuntimeError(
      `Parser3 runtime from ${label} does not exist: ${resolved}`,
    );
  }
  if (!isExecutable(resolved, platform)) {
    throw new RuntimeError(
      `Parser3 runtime from ${label} is not executable: ${resolved}`,
    );
  }
  return { command: resolved, explicit: true };
}

function pathCandidates(command: string, platform: NodeJS.Platform): string[] {
  if (platform === 'win32') {
    const extensions = (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
      .split(';')
      .filter(Boolean);
    const hasExtension = path.extname(command).length > 0;
    return hasExtension
      ? [command]
      : [command, ...extensions.map((ext) => `${command}${ext}`)];
  }
  return [command];
}

function findOnPath(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string,
): string | undefined {
  const pathValue = env.PATH ?? env.Path ?? env.path;
  if (!pathValue) return undefined;
  for (const directory of pathValue.split(path.delimiter)) {
    if (!directory) continue;
    for (const candidateName of pathCandidates(command, platform)) {
      const candidate = path.resolve(cwd, directory, candidateName);
      if (isExecutable(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

function baseContext(
  options: RuntimeResolutionOptions,
  cwd: string,
): DebugVariableContext {
  return {
    workspaceFolder: options.workspaceFolder,
    env: options.env ?? process.env,
    defaultCwd: cwd,
  };
}

export function resolveExplicitRuntime(
  options: RuntimeResolutionOptions,
): RuntimeSelection | undefined {
  const platform = options.platform ?? process.platform;
  const context = baseContext(options, options.cwd);
  if (typeof options.runtime === 'string' && options.runtime.trim().length > 0) {
    return validateExplicit(options.runtime, '"runtime"', options.cwd, context, platform);
  }
  if (typeof options.settingPath === 'string' && options.settingPath.trim().length > 0) {
    return validateExplicit(
      options.settingPath,
      'parser3-apus.debugger.path',
      options.cwd,
      context,
      platform,
    );
  }
  return undefined;
}

export function resolveRuntime(options: RuntimeResolutionOptions): RuntimeSelection {
  const explicit = resolveExplicitRuntime(options);
  if (explicit) return explicit;

  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  if (options.workspaceFolder) {
    const workspaceCandidates =
      platform === 'win32'
        ? [
            path.join(options.workspaceFolder, 'bin', 'parser3.exe'),
            path.join(options.workspaceFolder, 'bin', 'parser3'),
          ]
        : [path.join(options.workspaceFolder, 'bin', 'parser3')];
    for (const candidate of workspaceCandidates) {
      if (!pathExists(candidate)) continue;
      if (!isExecutable(candidate, platform)) {
        throw new RuntimeError(`Parser3 runtime is not executable: ${candidate}`);
      }
      return { command: candidate, explicit: false };
    }
  }

  const fromPath = findOnPath('parser3', env, platform, options.cwd);
  if (fromPath) return { command: fromPath, explicit: false };

  throw new RuntimeError(
    'Parser3 runtime not found: set "runtime", configure parser3-apus.debugger.path, ' +
      'build <workspace>/bin/parser3, or install parser3 in PATH',
  );
}

export interface PreflightOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export function versionHasDebugger(output: string): boolean {
  const lines = output.split(/\r?\n/);
  const versionLine = lines.find((line) => line.trimStart().startsWith('Parser/'));
  return versionLine !== undefined && /\bdebugger\b/.test(versionLine);
}

export function checkDebuggerSupport(
  command: string,
  options: PreflightOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5000;
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let spawnError: Error | undefined;
    const child = cp.spawn(command, ['-h'], {
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
        return;
      }
      if (spawnError) {
        reject(
          new RuntimeError(
            `Failed to run Parser3 runtime "${command}": ${spawnError.message}`,
          ),
        );
        return;
      }
      const output = `${stdout}${stderr}`;
      if (!versionHasDebugger(output)) {
        reject(
          new RuntimeError(
            `Parser3 runtime "${command}" does not include debugger support ` +
              '(built with --without-debugger); use a debugger-enabled build or set runtime/parser3-apus.debugger.path',
          ),
        );
        return;
      }
      resolve();
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish(new RuntimeError(`Timed out checking Parser3 runtime "${command}"`));
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (data: string) => {
      stdout += data;
    });
    child.stderr?.on('data', (data: string) => {
      stderr += data;
    });
    child.once('error', (error) => {
      spawnError = error;
      finish();
    });
    child.once('close', () => {
      // `parser3 -h` exits with a non-zero status; only the version line matters.
      finish();
    });
  });
}

