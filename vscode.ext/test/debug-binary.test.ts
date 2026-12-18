import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkDebuggerSupport,
  resolveExplicitRuntime,
  resolveRuntime,
  RuntimeError,
  versionHasDebugger,
} from '../packages/extension/src/debug/binary';

const tmpDirs: string[] = [];

function tempDir(prefix = 'p3-debug-bin-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function writeStub(filePath: string, content: string, mode = 0o755): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  fs.chmodSync(filePath, mode);
}

const DEBUGGER_STUB = '#!/bin/sh\nprintf \'Parser/3.5.2 debugger openssl\\n\'\nexit 22\n';
const NO_DEBUGGER_STUB = '#!/bin/sh\nprintf \'Parser/3.5.2 openssl\\n\'\nexit 22\n';

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe.skipIf(process.platform === 'win32')('debugger runtime discovery and preflight', () => {
  it('prefers runtime, then setting, then workspace bin, then PATH', () => {
    const root = tempDir();
    const ws = path.join(root, 'ws');
    const runtimeDir = path.join(root, 'runtime');
    const settingDir = path.join(root, 'setting');
    const pathDir = path.join(root, 'path');
    const runtime = path.join(runtimeDir, 'parser3');
    const setting = path.join(settingDir, 'parser3');
    const workspaceRuntime = path.join(ws, 'bin', 'parser3');
    const pathRuntime = path.join(pathDir, 'parser3');
    for (const file of [runtime, setting, workspaceRuntime, pathRuntime]) {
      writeStub(file, DEBUGGER_STUB);
    }

    expect(
      resolveRuntime({
        runtime,
        settingPath: setting,
        workspaceFolder: ws,
        cwd: ws,
        env: { PATH: pathDir },
      }),
    ).toEqual({ command: runtime, explicit: true });

    expect(
      resolveRuntime({
        settingPath: setting,
        workspaceFolder: ws,
        cwd: ws,
        env: { PATH: pathDir },
      }),
    ).toEqual({ command: setting, explicit: true });

    expect(
      resolveRuntime({
        workspaceFolder: ws,
        cwd: ws,
        env: { PATH: pathDir },
      }),
    ).toEqual({ command: workspaceRuntime, explicit: false });

    fs.rmSync(workspaceRuntime);
    expect(
      resolveRuntime({
        workspaceFolder: ws,
        cwd: ws,
        env: { PATH: pathDir },
      }),
    ).toEqual({ command: pathRuntime, explicit: false });
  });

  it('resolves relative explicit paths against cwd', () => {
    const root = tempDir();
    const cwd = path.join(root, 'project');
    const runtime = path.join(cwd, 'tools', 'parser3');
    writeStub(runtime, DEBUGGER_STUB);
    expect(
      resolveRuntime({
        runtime: './tools/parser3',
        cwd,
        env: {},
      }),
    ).toEqual({ command: runtime, explicit: true });
  });

  it('validates explicit runtime/setting paths and reports clear errors', () => {
    const root = tempDir();
    const missing = path.join(root, 'missing-parser3');
    expect(() =>
      resolveRuntime({ runtime: missing, cwd: root, env: {} }),
    ).toThrow(/does not exist/);
    expect(() => resolveRuntime({ runtime: missing, cwd: root, env: {} })).toThrow(
      RuntimeError,
    );

    const notExecutable = path.join(root, 'parser3');
    writeStub(notExecutable, DEBUGGER_STUB, 0o644);
    expect(() =>
      resolveRuntime({ settingPath: notExecutable, cwd: root, env: {} }),
    ).toThrow(/not executable/);
    expect(() =>
      resolveRuntime({ workspaceFolder: root, cwd: root, env: { PATH: '' } }),
    ).toThrow(/not found/);

    const ws = path.join(root, 'ws');
    const workspaceRuntime = path.join(ws, 'bin', 'parser3');
    writeStub(workspaceRuntime, DEBUGGER_STUB, 0o644);
    expect(() =>
      resolveRuntime({ workspaceFolder: ws, cwd: ws, env: { PATH: '' } }),
    ).toThrow(/not executable/);

    expect(resolveExplicitRuntime({ cwd: root, env: {} })).toBeUndefined();
  });

  it('detects the debugger token in the version line from -h', async () => {
    expect(versionHasDebugger('Parser/3.5.2 debugger openssl\nUsage: parser3 [options]\n')).toBe(
      true,
    );
    expect(versionHasDebugger('Parser/3.5.2 openssl\n')).toBe(false);
    expect(versionHasDebugger('debugger\nParser/3.5.2 openssl\n')).toBe(false);

    const root = tempDir();
    const good = path.join(root, 'parser3-debug');
    const bad = path.join(root, 'parser3-nodebug');
    writeStub(good, DEBUGGER_STUB);
    writeStub(bad, NO_DEBUGGER_STUB);
    await expect(checkDebuggerSupport(good, { env: {}, timeoutMs: 3000 })).resolves.toBeUndefined();
    await expect(checkDebuggerSupport(bad, { env: {}, timeoutMs: 3000 })).rejects.toThrow(
      /does not include debugger support \(build with --with-debugger\)/,
    );
    await expect(
      checkDebuggerSupport(path.join(root, 'missing'), { env: {}, timeoutMs: 3000 }),
    ).rejects.toThrow(/Failed to run Parser3 runtime/);
  });
});
