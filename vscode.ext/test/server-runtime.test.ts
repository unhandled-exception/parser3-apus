import { describe, expect, it } from 'vitest';
import {
  buildServerInvocation,
  spawnServerProcess,
  terminateServerProcess,
  waitForProcessExit,
} from '../packages/extension/src/serverRuntime';

describe('server runtime', () => {
  it('does not force ELECTRON_RUN_AS_NODE for a plain Node runtime', () => {
    const invocation = buildServerInvocation(['--stdio'], {
      serverPath: null,
      bundledServerPath: '/ext/dist/server.js',
      execPath: '/opt/vscode-server/node',
      env: { PATH: '/usr/bin' },
    });
    expect(invocation.command).toBe('/opt/vscode-server/node');
    expect(invocation.args).toEqual(['/ext/dist/server.js', '--stdio']);
    expect(invocation.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(invocation.env.PATH).toBe('/usr/bin');
    expect(invocation.displayCommand).toBe(
      '/opt/vscode-server/node /ext/dist/server.js --stdio',
    );
  });

  it('keeps ELECTRON_RUN_AS_NODE when the extension host runs under Electron', () => {
    const invocation = buildServerInvocation(['--stdio'], {
      serverPath: null,
      bundledServerPath: '/ext/dist/server.js',
      execPath: '/Applications/Code.app/Contents/MacOS/Electron',
      env: { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(invocation.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('sets ELECTRON_RUN_AS_NODE for an Electron runtime', () => {
    const invocation = buildServerInvocation(['--stdio'], {
      serverPath: null,
      bundledServerPath: '/ext/dist/server.js',
      execPath: '/Applications/Code.app/Contents/MacOS/Electron',
      env: { PATH: '/usr/bin' },
      electronVersion: '34.0.0',
    });
    expect(invocation.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('uses an explicit server path without rewriting the environment', () => {
    const invocation = buildServerInvocation(['validate-catalog'], {
      serverPath: '  /usr/local/bin/parser3-apus-lsp  ',
      bundledServerPath: '/ext/dist/server.js',
      execPath: '/opt/vscode-server/node',
      env: { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(invocation.command).toBe('/usr/local/bin/parser3-apus-lsp');
    expect(invocation.args).toEqual(['validate-catalog']);
    expect(invocation.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('spawns a server process and forcefully terminates it when it does not exit', async () => {
    const { child, ready } = spawnServerProcess({
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      env: process.env,
      label: 'test',
      displayCommand: 'node -e setInterval',
    });
    try {
      const processReady = await ready;
      expect(processReady.pid).toBeTypeOf('number');
      expect(await waitForProcessExit(child, 50)).toBe(false);
      expect(terminateServerProcess(child)).toBe(true);
      expect(await waitForProcessExit(child, 2000)).toBe(true);
      expect(terminateServerProcess(child)).toBe(false);
    } finally {
      terminateServerProcess(child);
    }
  });
});
