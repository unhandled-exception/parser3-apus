import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import {
  DebuggerClient,
  launchConsole,
  launchHttpd,
  repoRoot,
  fixturesDir,
  runtimePath,
  freePort,
} from './driver.mjs';

const runtime = runtimePath();

function timedFetch(url, timeoutMs = 5000) {
  return fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
}
const consoleFile = path.join(fixturesDir, 'console.p');

async function withConsole(fn, options = {}) {
  const session = await launchConsole(runtime, consoleFile, options);
  try {
    return await fn(session);
  } finally {
    await session.close();
  }
}

async function withHttpd(fn, options = {}) {
  const session = await launchHttpd(runtime, options);
  try {
    return await fn(session);
  } finally {
    await session.close();
  }
}

test('handshake rejects bad token and version, allows reconnect', async () => {
  const port = await freePort();
  const token = 'handshake-token';
  const child = spawn(runtime, [consoleFile], {
    env: {
      ...process.env,
      PARSER3_DEBUG_PORT: String(port),
      PARSER3_DEBUG_TOKEN: token,
      PARSER3_DEBUG_WAIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    {
      const bad = await DebuggerClient.connect(port);
      await assert.rejects(bad.hello('wrong-token'), (err) => err.code === 'unauthorized');
      bad.close();
    }
    {
      const bad = await DebuggerClient.connect(port);
      await assert.rejects(bad.hello(token, 2), (err) => err.code === 'incompatible_version');
      bad.close();
    }
    const good = await DebuggerClient.connect(port);
    await good.hello(token);
    {
      const second = await DebuggerClient.connect(port);
      await assert.rejects(second.hello(token), (err) => err.code === 'session_busy');
      second.close();
    }
    await good.request('disconnect', {});
    good.close();

    // The port remains available after disconnect; the program is still
    // waiting for configurationDone before running.
    const reconnected = await DebuggerClient.connect(port);
    const hello = await reconnected.hello(token);
    assert.equal(hello.protocolVersion, 1);
    await reconnected.request('configurationDone', {});
    await reconnected.request('disconnect', {});
    reconnected.close();
  } finally {
    child.kill('SIGKILL');
    await new Promise((r) => {
      if (child.exitCode !== null) return r();
      child.once('exit', () => r());
    });
  }
});

test('protocol rejects messages over 1 MiB and unknown methods', async () => {
  const port = await freePort();
  const token = 'limit-token';
  const child = spawn(runtime, [consoleFile], {
    env: {
      ...process.env,
      PARSER3_DEBUG_PORT: String(port),
      PARSER3_DEBUG_TOKEN: token,
      PARSER3_DEBUG_WAIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const client = await DebuggerClient.connect(port);
    await client.hello(token);
    await assert.rejects(
      client.request('noSuchMethod', {}),
      (err) => err.code === 'unknown_method',
    );
    client.socket.write(`${'x'.repeat(1024 * 1024 + 10)}\n`);
    const error = await new Promise((resolve, reject) => {
      let buf = '';
      client.socket.setEncoding('utf8');
      const onData = (chunk) => {
        buf += chunk;
        const line = buf.split('\n')[0];
        if (buf.includes('\n')) {
          client.socket.off('data', onData);
          resolve(JSON.parse(line));
        }
      };
      client.socket.on('data', onData);
      setTimeout(() => reject(new Error('no message_too_large response')), 3000);
    });
    assert.equal(error.error.code, 'message_too_large');
    client.close();
  } finally {
    child.kill('SIGKILL');
    await new Promise((r) => {
      if (child.exitCode !== null) return r();
      child.once('exit', () => r());
    });
  }
});

test('console: breakpoints, verified lines, stack, scopes and values', async () => {
  await withConsole(async ({ client }) => {
    const bps = await client.request('setBreakpoints', {
      source: { path: consoleFile },
      breakpoints: [{ line: 7 }, { line: 3 }, { line: 5 }],
    });
    assert.deepEqual(
      bps.breakpoints.map((b) => [b.line, b.verified]),
      [[7, false], [3, true], [5, true]],
    );
    await client.request('configurationDone', { stopOnEntry: false });
    const stopped = await client.waitForEvent((e) => e.event === 'stopped');
    assert.equal(stopped.body.reason, 'breakpoint');
    const threadId = stopped.body.threadId;

    const threads = await client.request('threads');
    assert.equal(threads.threads.length, 1);
    assert.match(threads.threads[0].name, /^console: /);

    const stack = await client.request('stackTrace', { threadId });
    assert.equal(stack.stackFrames[0].line, 3);
    assert.equal(stack.stackFrames[0].source.path, consoleFile);
    const frameId = stack.stackFrames[0].id;

    const scopes = await client.request('scopes', { frameId });
    assert.deepEqual(
      scopes.scopes.map((s) => s.name),
      ['Locals', 'Self', 'Globals'],
    );
    const locals = await client.request('variables', {
      variablesReference: scopes.scopes[0].variablesReference,
    });
    const byName = new Map(locals.variables.map((v) => [v.name, v]));
    assert.ok(byName.has('aArg'), 'argument is listed even when empty');
    assert.ok(byName.has('x'));
    assert.equal(byName.get('x').value, '"10"');
    assert.equal(byName.get('x').type, 'string');

    await client.request('continue', { threadId });
    const nextStop = await client.waitForEvent((e) => e.event === 'stopped');
    assert.equal(nextStop.body.reason, 'breakpoint');
    const stack2 = await client.request('stackTrace', { threadId });
    assert.equal(stack2.stackFrames[0].line, 5);
    const scopes2 = await client.request('scopes', { frameId: stack2.stackFrames[0].id });
    const locals2 = await client.request('variables', {
      variablesReference: scopes2.scopes[0].variablesReference,
    });
    const vars2 = new Map(locals2.variables.map((v) => [v.name, v]));
    assert.equal(vars2.get('y').value, '"20"');
    assert.equal(vars2.get('h').value, '{2}');
    assert.ok(vars2.get('h').variablesReference > 0);
    const hashChildren = await client.request('variables', {
      variablesReference: vars2.get('h').variablesReference,
    });
    assert.deepEqual(
      hashChildren.variables.map((v) => v.name),
      ['count', 'title'],
    );
    assert.equal(hashChildren.variables.find((v) => v.name === 'title').value, '"hello"');

    const array = vars2.get('a');
    // `$a` is assigned after line 5; it is not present yet.
    assert.equal(array, undefined);
    await client.request('continue', { threadId });
  });
});

test('console: stopOnEntry, stepIn, stepOut and frames', async () => {
  await withConsole(async ({ client }) => {
    await client.request('configurationDone', { stopOnEntry: true });
    const entry = await client.waitForEvent((e) => e.event === 'stopped');
    assert.equal(entry.body.reason, 'entry');
    const threadId = entry.body.threadId;
    const stack0 = await client.request('stackTrace', { threadId });
    assert.equal(stack0.stackFrames[0].line, 2);

    await client.request('next', { threadId });
    const step = await client.waitForEvent((e) => e.event === 'stopped');
    assert.equal(step.body.reason, 'step');
    const stack1 = await client.request('stackTrace', { threadId });
    assert.equal(stack1.stackFrames[0].line, 3);

    await client.request('stepIn', { threadId });
    const into = await client.waitForEvent((e) => e.event === 'stopped');
    assert.equal(into.body.reason, 'step');
    const stack2 = await client.request('stackTrace', { threadId });
    assert.equal(stack2.stackFrames.length, 2);
    assert.equal(stack2.stackFrames[0].name, 'double');
    assert.equal(stack2.stackFrames[0].line, 9);
    assert.equal(stack2.stackFrames[1].line, 3);

    const scope2 = await client.request('scopes', { frameId: stack2.stackFrames[0].id });
    const locals2 = await client.request('variables', {
      variablesReference: scope2.scopes[0].variablesReference,
    });
    assert.ok(locals2.variables.some((v) => v.name === 'aValue' && v.value === '"10"'));

    await client.request('stepOut', { threadId });
    const out = await client.waitForEvent((e) => e.event === 'stopped');
    assert.equal(out.body.reason, 'step');
    const stack3 = await client.request('stackTrace', { threadId });
    assert.equal(stack3.stackFrames.length, 1);
    assert.equal(stack3.stackFrames[0].name, 'main');
    await client.request('continue', { threadId });
  });
});

test('httpd sequential: thread names, breakpoints, pause in idle error', async () => {
  await withHttpd(async ({ client, httpPort }) => {
    await client.request('setBreakpoints', {
      source: { path: path.join(fixturesDir, 'httpdoc', 'slow.p') },
      breakpoints: [{ line: 3 }],
    });
    await client.request('configurationDone', { stopOnEntry: false });
    const responsePromise = timedFetch(`http://127.0.0.1:${httpPort}/slow.p`);
    const stopped = await client.waitForEvent((e) => e.event === 'stopped');
    assert.equal(stopped.body.reason, 'breakpoint');
    const threadId = stopped.body.threadId;
    const threads = await client.request('threads');
    assert.ok(threads.threads.some((t) => t.id === threadId && t.name === 'HTTP GET /slow.p'));
    const stack = await client.request('stackTrace', { threadId });
    assert.equal(stack.stackFrames[0].line, 3);
    await client.request('continue', { threadId });
    const response = await responsePromise;
    assert.equal(response.status, 200);
    await response.text();
    const after = await client.request('threads');
    assert.equal(after.threads.length, 0);
    await assert.rejects(client.request('pause', {}), (err) => err.code === 'no_active_request');
  }, { env: { PARSER3_HTTPD_MODE: 'sequential' } });
});

test('httpd sequential: stopOnEntry stops the first request', async () => {
  await withHttpd(async ({ client, httpPort }) => {
    await client.request('configurationDone', { stopOnEntry: true });
    const responsePromise = timedFetch(`http://127.0.0.1:${httpPort}/hello.p`);
    const stopped = await client.waitForEvent((e) => e.event === 'stopped');
    assert.equal(stopped.body.reason, 'entry');
    const threadId = stopped.body.threadId;
    const stack = await client.request('stackTrace', { threadId });
    assert.equal(stack.stackFrames[0].line, 2);
    await client.request('continue', { threadId });
    const response = await responsePromise;
    assert.equal(response.status, 200);
    await response.text();
    // stopOnEntry is not inherited by the next request.
    const second = await timedFetch(`http://127.0.0.1:${httpPort}/hello.p`);
    assert.equal(second.status, 200);
    await second.text();
  }, { env: { PARSER3_HTTPD_MODE: 'sequential' } });
});

test('httpd threaded: second request completes while first is paused', async () => {
  await withHttpd(async ({ client, httpPort }) => {
    await client.request('setBreakpoints', {
      source: { path: path.join(fixturesDir, 'httpdoc', 'slow.p') },
      breakpoints: [{ line: 3 }],
    });
    await client.request('configurationDone', { stopOnEntry: false });
    const slowPromise = timedFetch(`http://127.0.0.1:${httpPort}/slow.p`);
    const stopped = await client.waitForEvent((e) => e.event === 'stopped');
    const pausedThread = stopped.body.threadId;
    const fast = await timedFetch(`http://127.0.0.1:${httpPort}/hello.p`);
    assert.equal(fast.status, 200);
    await fast.text();
    const threads = await client.request('threads');
    assert.ok(threads.threads.some((t) => t.id === pausedThread && t.name === 'HTTP GET /slow.p'));
    await client.request('continue', { threadId: pausedThread });
    const slow = await slowPromise;
    assert.equal(slow.status, 200);
    await slow.text();
  }, { env: { PARSER3_HTTPD_MODE: 'threaded' } });
});

test('httpd attach-style reconnect works after disconnect', async () => {
  const session = await launchHttpd(runtime, { env: { PARSER3_HTTPD_MODE: 'sequential' } });
  try {
    await session.client.request('configurationDone', { stopOnEntry: false });
    await session.client.request('disconnect', {});
    session.client.close();
    const client = await DebuggerClient.connect(session.port);
    await client.hello(session.token);
    await client.request('setBreakpoints', {
      source: { path: path.join(fixturesDir, 'httpdoc', 'hello.p') },
      breakpoints: [{ line: 3 }],
    });
    await client.request('configurationDone', { stopOnEntry: false });
    const responsePromise = timedFetch(`http://127.0.0.1:${session.httpPort}/hello.p`);
    const stopped = await client.waitForEvent((e) => e.event === 'stopped');
    await client.request('continue', { threadId: stopped.body.threadId });
    const response = await responsePromise;
    assert.equal(response.status, 200);
    await response.text();
    await client.request('disconnect', {});
    client.close();
  } finally {
    if (session.child.exitCode === null) session.child.kill('SIGKILL');
    await new Promise((r) => {
      if (session.child.exitCode !== null) return r();
      session.child.once('exit', () => r());
    });
  }
});
