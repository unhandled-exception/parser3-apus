import { describe, expect, it } from 'vitest';
import {
  buildLaunchEnv,
  buildParser3Args,
  DebugConfigError,
  expandDebugVariables,
  resolveAttachConfiguration,
  resolveDebugConfiguration,
  resolveLaunchConfiguration,
} from '../packages/extension/src/debug/config';

describe('debugger configuration resolution', () => {
  it('expands variables, resolves paths against cwd and applies defaults', () => {
    const config = resolveLaunchConfiguration(
      {
        type: 'parser3-apus',
        request: 'launch',
        name: 'Debug main',
        mode: 'console',
        program: './scripts/main.p',
        documentRoot: 'web',
        configFile: 'conf/auto.p',
        logFile: 'logs/p3.log',
        args: ['--foo', '${env:ARG}'],
        env: {
          FROM_CONFIG: '${env:ARG}',
          OVERRIDE: '${workspaceFolder}',
        },
        cwd: 'sub',
        stopOnEntry: true,
      },
      {
        workspaceFolder: '/ws',
        activeFile: '/ws/active.p',
        env: { ARG: 'bar', OVERRIDE: 'parent', KEEP: 'yes' },
      },
    );
    expect(config).toMatchObject({
      type: 'parser3-apus',
      request: 'launch',
      mode: 'console',
      cwd: '/ws/sub',
      program: '/ws/sub/scripts/main.p',
      documentRoot: '/ws/sub/web',
      configFile: '/ws/sub/conf/auto.p',
      logFile: '/ws/sub/logs/p3.log',
      args: ['--foo', 'bar'],
      stopOnEntry: true,
      env: {
        ARG: 'bar',
        OVERRIDE: '/ws',
        KEEP: 'yes',
        FROM_CONFIG: 'bar',
      },
    });
  });

  it('uses workspace/cwd and active Parser3 file defaults', () => {
    const fromWorkspace = resolveLaunchConfiguration(
      { type: 'parser3-apus', request: 'launch', name: 'x' },
      { workspaceFolder: '/ws', activeFile: '/ws/main.p', env: {} },
    );
    expect(fromWorkspace).toMatchObject({
      mode: 'console',
      cwd: '/ws',
      documentRoot: '/ws',
      program: '/ws/main.p',
      args: [],
      stopOnEntry: false,
      env: {},
    });

    const noWorkspace = resolveLaunchConfiguration(
      { type: 'parser3-apus', request: 'launch', name: 'x', mode: 'console' },
      { activeFile: '/tmp/main.p', env: {}, defaultCwd: '/tmp' },
    );
    expect(noWorkspace).toMatchObject({
      cwd: '/tmp',
      documentRoot: '/tmp',
      program: '/tmp/main.p',
    });

    expect(() =>
      resolveLaunchConfiguration(
        { type: 'parser3-apus', request: 'launch', name: 'x' },
        { env: {}, defaultCwd: '/tmp' },
      ),
    ).toThrow(DebugConfigError);
    expect(() =>
      resolveLaunchConfiguration(
        { type: 'parser3-apus', request: 'launch', name: 'x' },
        { env: {}, defaultCwd: '/tmp' },
      ),
    ).toThrow(/program/);
  });

  it('expands supported variables and leaves unknown variables intact', () => {
    expect(
      expandDebugVariables('${workspaceFolder}/a/${file}/${env:NAME}/${unknown}', {
        workspaceFolder: '/ws',
        activeFile: '/ws/main.p',
        env: { NAME: 'value' },
      }),
    ).toBe('/ws/a//ws/main.p/value/${unknown}');
  });

  it('builds console and httpd command lines', () => {
    const consoleConfig = resolveLaunchConfiguration(
      {
        request: 'launch',
        mode: 'console',
        program: 'main.p',
        documentRoot: '/srv',
        configFile: '/srv/auto.p',
        logFile: '-',
        args: ['one', 'two'],
      },
      { workspaceFolder: '/ws', env: {} },
    );
    expect(buildParser3Args(consoleConfig)).toEqual([
      '-d',
      '/srv',
      '-f',
      '/srv/auto.p',
      '-l',
      '-',
      '/ws/main.p',
      'one',
      'two',
    ]);

    const httpdConfig = resolveLaunchConfiguration(
      {
        request: 'launch',
        mode: 'httpd',
        program: 'ignored.p',
        httpdPort: 8080,
        httpdMode: 'threaded',
        documentRoot: '/srv',
        configFile: '/srv/auto.p',
      },
      { workspaceFolder: '/ws', env: {} },
    );
    expect(buildParser3Args(httpdConfig)).toEqual([
      '-d',
      '/srv',
      '-f',
      '/srv/auto.p',
      '-p',
      '8080',
    ]);
    expect(httpdConfig).toMatchObject({
      mode: 'httpd',
      httpdPort: 8080,
      httpdMode: 'threaded',
      stopOnEntry: false,
    });
  });

  it('validates httpd port, mode and args', () => {
    const base = {
      request: 'launch',
      mode: 'httpd',
      documentRoot: '/srv',
    };
    const ctx = { workspaceFolder: '/ws', env: {} };
    expect(() => resolveLaunchConfiguration(base, ctx)).toThrow(/httpdPort/);
    for (const httpdPort of [0, 65536, 8080.5, 'abc', -1]) {
      expect(() =>
        resolveLaunchConfiguration({ ...base, httpdPort }, ctx),
      ).toThrow(/httpdPort/);
    }
    expect(() =>
      resolveLaunchConfiguration({ ...base, httpdPort: 8080, httpdMode: 'parallel' }, ctx),
    ).toThrow(/httpdMode/);
    expect(() =>
      resolveLaunchConfiguration(
        { ...base, httpdPort: 8080, args: ['x'] },
        ctx,
      ),
    ).toThrow(/args/);
    expect(
      resolveLaunchConfiguration({ ...base, httpdPort: '8080' }, ctx).httpdPort,
    ).toBe(8080);
  });

  it('rejects invalid modes, args and env', () => {
    const ctx = { workspaceFolder: '/ws', activeFile: '/ws/main.p', env: {} };
    expect(() =>
      resolveLaunchConfiguration({ request: 'launch', mode: 'cgi' }, ctx),
    ).toThrow(/mode/);
    expect(() =>
      resolveLaunchConfiguration({ request: 'launch', args: 'x' }, ctx),
    ).toThrow(/args/);
    expect(() =>
      resolveLaunchConfiguration({ request: 'launch', args: [1] }, ctx),
    ).toThrow(/args/);
    expect(() =>
      resolveLaunchConfiguration({ request: 'launch', env: { A: 1 } }, ctx),
    ).toThrow(/env/);
    expect(() =>
      resolveLaunchConfiguration({ request: 'launch', stopOnEntry: 'yes' }, ctx),
    ).toThrow(/stopOnEntry/);
  });

  it('merges env and adds non-overridable debug variables without CGI mode', () => {
    const config = resolveLaunchConfiguration(
      {
        request: 'launch',
        mode: 'httpd',
        httpdPort: 8080,
        env: {
          PARSER3_DEBUG_PORT: '1',
          PARSER3_DEBUG_TOKEN: 'user-token',
          PARSER3_DEBUG_WAIT: '0',
          PARSER3_HTTPD_MODE: 'threaded',
          GATEWAY_INTERFACE: 'CGI/1.1',
          SERVER_SOFTWARE: 'apache',
          SERVER_NAME: 'localhost',
          REQUEST_METHOD: 'GET',
          KEEP: 'yes',
        },
      },
      { workspaceFolder: '/ws', env: { PARENT: 'value' } },
    );
    const env = buildLaunchEnv(config, 43210, 'engine-token');
    expect(env).toMatchObject({
      PARENT: 'value',
      KEEP: 'yes',
      PARSER3_DEBUG_PORT: '43210',
      PARSER3_DEBUG_TOKEN: 'engine-token',
      PARSER3_DEBUG_WAIT: '1',
    });
    expect(env.PARSER3_HTTPD_MODE).toBeUndefined();
    expect(env.GATEWAY_INTERFACE).toBeUndefined();
    expect(env.SERVER_SOFTWARE).toBeUndefined();
    expect(env.SERVER_NAME).toBeUndefined();
    expect(env.REQUEST_METHOD).toBeUndefined();

    const sequential = resolveLaunchConfiguration(
      {
        request: 'launch',
        mode: 'httpd',
        httpdPort: 8080,
        httpdMode: 'sequential',
      },
      { workspaceFolder: '/ws', env: {} },
    );
    expect(buildLaunchEnv(sequential, 1, 't').PARSER3_HTTPD_MODE).toBe('sequential');
  });

  it('resolves and validates attach configurations', () => {
    const config = resolveAttachConfiguration(
      {
        type: 'parser3-apus',
        request: 'attach',
        name: 'Attach',
        debugPort: 9229,
        debugToken: '${env:TOKEN}',
        runtime: 'bin/parser3',
        program: 'ignored.p',
        stopOnEntry: true,
      },
      {
        workspaceFolder: '/ws',
        env: { TOKEN: 'secret-token' },
        activeFile: '/ws/main.p',
      },
    );
    expect(config).toEqual({
      type: 'parser3-apus',
      request: 'attach',
      name: 'Attach',
      debugPort: 9229,
      debugToken: 'secret-token',
      runtime: '/ws/bin/parser3',
    });

    expect(() =>
      resolveAttachConfiguration({ request: 'attach', debugToken: 't' }, { env: {} }),
    ).toThrow(/debugPort/);
    expect(() =>
      resolveAttachConfiguration(
        { request: 'attach', debugPort: 9229, debugToken: '' },
        { env: {} },
      ),
    ).toThrow(/debugToken/);
    expect(() =>
      resolveAttachConfiguration(
        { request: 'attach', debugPort: 70000, debugToken: 't' },
        { env: {} },
      ),
    ).toThrow(/debugPort/);
    expect(() =>
      resolveAttachConfiguration(
        { request: 'attach', debugPort: 9229, debugToken: '${env:MISSING}' },
        { env: {} },
      ),
    ).toThrow(/debugToken/);
  });

  it('dispatches launch/attach and rejects unknown requests', () => {
    const launch = resolveDebugConfiguration(
      { request: 'launch', mode: 'console', program: '/ws/main.p' },
      { workspaceFolder: '/ws', env: {} },
    );
    expect(launch.request).toBe('launch');
    const attach = resolveDebugConfiguration(
      { request: 'attach', debugPort: 9229, debugToken: 'token' },
      { env: {} },
    );
    expect(attach.request).toBe('attach');
    expect(() => resolveDebugConfiguration({ request: 'other' }, { env: {} })).toThrow(
      /request/,
    );
  });
});
