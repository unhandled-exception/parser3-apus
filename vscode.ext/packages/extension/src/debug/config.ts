import * as path from 'path';

export const DEBUG_TYPE = 'parser3-apus';

export type DebugMode = 'console' | 'httpd';
export type HttpdMode = 'sequential' | 'threaded';

export interface DebugVariableContext {
  workspaceFolder?: string;
  activeFile?: string;
  env?: NodeJS.ProcessEnv;
  defaultCwd?: string;
}

export interface ResolvedLaunchConfig {
  type: typeof DEBUG_TYPE;
  request: 'launch';
  name: string;
  mode: DebugMode;
  program?: string;
  documentRoot: string;
  configFile?: string;
  logFile?: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  stopOnEntry: boolean;
  httpdPort?: number;
  httpdMode?: HttpdMode;
  runtime?: string;
}

export interface ResolvedAttachConfig {
  type: typeof DEBUG_TYPE;
  request: 'attach';
  name: string;
  debugPort: number;
  debugToken: string;
  runtime?: string;
}

export type ResolvedDebugConfig = ResolvedLaunchConfig | ResolvedAttachConfig;

export class DebugConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DebugConfigError';
  }
}

export const CGI_ENV_VARS = [
  'SERVER_SOFTWARE',
  'SERVER_NAME',
  'GATEWAY_INTERFACE',
  'REQUEST_METHOD',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function expandDebugVariables(
  value: string,
  context: DebugVariableContext,
): string {
  return value.replace(/\$\{([^}]+)\}/g, (match, rawExpression: string) => {
    const expression = rawExpression.trim();
    if (expression === 'workspaceFolder') return context.workspaceFolder ?? '';
    if (expression === 'file') return context.activeFile ?? '';
    if (expression.startsWith('env:')) {
      const name = expression.slice('env:'.length);
      return context.env?.[name] ?? '';
    }
    return match;
  });
}

function expandOptionalString(
  raw: Record<string, unknown>,
  field: string,
  context: DebugVariableContext,
): string | undefined {
  const value = raw[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new DebugConfigError(`"${field}" must be a string`);
  }
  const expanded = expandDebugVariables(value, context).trim();
  return expanded.length > 0 ? expanded : undefined;
}

function resolvePathValue(value: string, base: string, allowDash = false): string {
  if (allowDash && value === '-') return value;
  return path.isAbsolute(value) ? path.normalize(value) : path.resolve(base, value);
}

function parsePort(raw: unknown, field: string, required: boolean): number | undefined {
  if (raw === undefined || raw === null || raw === '') {
    if (required) {
      throw new DebugConfigError(`"${field}" is required (integer 1..65535)`);
    }
    return undefined;
  }
  let parsed: number;
  if (typeof raw === 'number') {
    parsed = raw;
  } else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    parsed = Number(raw.trim());
  } else {
    throw new DebugConfigError(`"${field}" must be an integer between 1 and 65535`);
  }
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new DebugConfigError(`"${field}" must be an integer between 1 and 65535`);
  }
  return parsed;
}

function parseBoolean(raw: unknown, field: string, defaultValue: boolean): boolean {
  if (raw === undefined || raw === null) return defaultValue;
  if (typeof raw !== 'boolean') {
    throw new DebugConfigError(`"${field}" must be a boolean`);
  }
  return raw;
}

function mergeEnvironment(
  rawEnv: unknown,
  parentEnv: NodeJS.ProcessEnv,
  context: DebugVariableContext,
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(parentEnv)) {
    if (typeof value === 'string') merged[key] = value;
  }
  if (rawEnv === undefined || rawEnv === null) return merged;
  if (!isRecord(rawEnv)) {
    throw new DebugConfigError('"env" must be an object with string values');
  }
  for (const [key, value] of Object.entries(rawEnv)) {
    if (typeof value !== 'string') {
      throw new DebugConfigError(`env value for "${key}" must be a string`);
    }
    merged[key] = expandDebugVariables(value, context);
  }
  return merged;
}

function resolveBaseCwd(
  raw: Record<string, unknown>,
  context: DebugVariableContext,
): string {
  const workspaceFolder = context.workspaceFolder;
  const fallbackCwd = context.defaultCwd ?? process.cwd();
  const rawCwd = expandOptionalString(raw, 'cwd', context);
  if (!rawCwd) return workspaceFolder ?? fallbackCwd;
  if (path.isAbsolute(rawCwd)) return path.normalize(rawCwd);
  return path.resolve(workspaceFolder ?? fallbackCwd, rawCwd);
}

function resolveLaunchRuntime(
  raw: Record<string, unknown>,
  context: DebugVariableContext,
  cwd: string,
): string | undefined {
  const runtime = expandOptionalString(raw, 'runtime', context);
  if (!runtime) return undefined;
  return resolvePathValue(runtime, cwd);
}

export function resolveLaunchConfiguration(
  rawInput: unknown,
  context: DebugVariableContext = {},
): ResolvedLaunchConfig {
  if (!isRecord(rawInput)) {
    throw new DebugConfigError('launch configuration must be an object');
  }
  const raw = rawInput;
  const parentEnv = context.env ?? process.env;
  const variableContext: DebugVariableContext = {
    workspaceFolder: context.workspaceFolder,
    activeFile: context.activeFile,
    env: parentEnv,
    defaultCwd: context.defaultCwd,
  };
  const cwd = resolveBaseCwd(raw, variableContext);
  variableContext.defaultCwd = cwd;

  const rawMode = raw.mode;
  let mode: DebugMode = 'console';
  if (rawMode !== undefined && rawMode !== null && rawMode !== '') {
    if (rawMode !== 'console' && rawMode !== 'httpd') {
      throw new DebugConfigError('"mode" must be "console" or "httpd"');
    }
    mode = rawMode;
  }

  const name =
    typeof raw.name === 'string' && raw.name.trim().length > 0
      ? raw.name
      : mode === 'httpd'
        ? 'Parser3 APUS: Debug httpd'
        : 'Parser3 APUS: Debug console';

  let rawArgs = raw.args;
  if (rawArgs === undefined || rawArgs === null) rawArgs = [];
  if (!Array.isArray(rawArgs)) {
    throw new DebugConfigError('"args" must be an array of strings');
  }
  const args: string[] = [];
  for (const item of rawArgs) {
    if (typeof item !== 'string') {
      throw new DebugConfigError('"args" must be an array of strings');
    }
    args.push(expandDebugVariables(item, variableContext));
  }

  if (mode === 'httpd' && args.length > 0) {
    throw new DebugConfigError('"args" is only supported in console mode');
  }

  const env = mergeEnvironment(raw.env, parentEnv, variableContext);
  const stopOnEntry = parseBoolean(raw.stopOnEntry, 'stopOnEntry', false);
  const runtime = resolveLaunchRuntime(raw, variableContext, cwd);

  const explicitDocumentRoot = expandOptionalString(raw, 'documentRoot', variableContext);
  const documentRoot = explicitDocumentRoot
    ? resolvePathValue(explicitDocumentRoot, cwd)
    : (context.workspaceFolder ?? cwd);

  const configFileRaw = expandOptionalString(raw, 'configFile', variableContext);
  const configFile = configFileRaw ? resolvePathValue(configFileRaw, cwd) : undefined;
  const logFileRaw = expandOptionalString(raw, 'logFile', variableContext);
  const logFile = logFileRaw ? resolvePathValue(logFileRaw, cwd, true) : undefined;

  if (mode === 'httpd') {
    const httpdPort = parsePort(raw.httpdPort, 'httpdPort', true) as number;
    let httpdMode: HttpdMode | undefined;
    if (raw.httpdMode !== undefined && raw.httpdMode !== null && raw.httpdMode !== '') {
      if (raw.httpdMode !== 'sequential' && raw.httpdMode !== 'threaded') {
        throw new DebugConfigError('"httpdMode" must be "sequential" or "threaded"');
      }
      httpdMode = raw.httpdMode;
    }
    return {
      type: DEBUG_TYPE,
      request: 'launch',
      name,
      mode,
      documentRoot,
      configFile,
      logFile,
      args: [],
      env,
      cwd,
      stopOnEntry,
      httpdPort,
      httpdMode,
      runtime,
    };
  }

  const programRaw = expandOptionalString(raw, 'program', variableContext);
  let programValue = programRaw;
  if (!programValue) {
    if (context.activeFile && context.activeFile.trim().length > 0) {
      programValue = context.activeFile;
    } else {
      throw new DebugConfigError(
        '"program" is required for console debugging (set "program" or open a Parser3 file)',
      );
    }
  }
  const program = resolvePathValue(programValue, cwd);

  return {
    type: DEBUG_TYPE,
    request: 'launch',
    name,
    mode,
    program,
    documentRoot,
    configFile,
    logFile,
    args,
    env,
    cwd,
    stopOnEntry,
    runtime,
  };
}

export function resolveAttachConfiguration(
  rawInput: unknown,
  context: DebugVariableContext = {},
): ResolvedAttachConfig {
  if (!isRecord(rawInput)) {
    throw new DebugConfigError('attach configuration must be an object');
  }
  const raw = rawInput;
  const parentEnv = context.env ?? process.env;
  const baseCwd = context.workspaceFolder ?? context.defaultCwd ?? process.cwd();
  const variableContext: DebugVariableContext = {
    workspaceFolder: context.workspaceFolder,
    activeFile: context.activeFile,
    env: parentEnv,
    defaultCwd: baseCwd,
  };

  const name =
    typeof raw.name === 'string' && raw.name.trim().length > 0
      ? raw.name
      : 'Parser3 APUS: Attach';

  const debugPort = parsePort(raw.debugPort, 'debugPort', true) as number;

  const rawToken = raw.debugToken;
  if (typeof rawToken !== 'string') {
    throw new DebugConfigError('"debugToken" is required for attach');
  }
  const debugToken = expandDebugVariables(rawToken, variableContext);
  if (debugToken.trim().length === 0) {
    throw new DebugConfigError('"debugToken" is required for attach');
  }

  const runtimeRaw = expandOptionalString(raw, 'runtime', variableContext);
  const runtime = runtimeRaw ? resolvePathValue(runtimeRaw, baseCwd) : undefined;

  return {
    type: DEBUG_TYPE,
    request: 'attach',
    name,
    debugPort,
    debugToken,
    runtime,
  };
}

export function resolveDebugConfiguration(
  raw: unknown,
  context: DebugVariableContext = {},
): ResolvedDebugConfig {
  if (!isRecord(raw)) {
    throw new DebugConfigError('debug configuration must be an object');
  }
  const request = raw.request;
  if (request === 'launch') return resolveLaunchConfiguration(raw, context);
  if (request === 'attach') return resolveAttachConfiguration(raw, context);
  throw new DebugConfigError('"request" must be "launch" or "attach"');
}

export function buildParser3Args(config: ResolvedLaunchConfig): string[] {
  const args: string[] = ['-d', config.documentRoot];
  if (config.configFile) args.push('-f', config.configFile);
  if (config.logFile) args.push('-l', config.logFile);
  if (config.mode === 'httpd') {
    args.push('-p', String(config.httpdPort));
  } else {
    args.push(config.program as string, ...config.args);
  }
  return args;
}

export function buildLaunchEnv(
  config: ResolvedLaunchConfig,
  port: number,
  token: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...config.env };
  for (const name of CGI_ENV_VARS) delete env[name];
  delete env.PARSER3_HTTPD_MODE;
  env.PARSER3_DEBUG_PORT = String(port);
  env.PARSER3_DEBUG_TOKEN = token;
  env.PARSER3_DEBUG_WAIT = '1';
  if (config.httpdMode) env.PARSER3_HTTPD_MODE = config.httpdMode;
  return env;
}
