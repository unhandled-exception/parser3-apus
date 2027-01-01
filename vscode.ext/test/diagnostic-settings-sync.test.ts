import { describe, expect, it } from 'vitest';
import { ClientLifecycle } from '../packages/extension/src/clientLifecycle';
import {
  DiagnosticSettingsClient,
  DiagnosticSettingsSync,
} from '../packages/extension/src/diagnosticSettingsSync';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

interface RecordedClient extends DiagnosticSettingsClient {
  sent: Array<{ method: string; settings: unknown }>;
}

function fakeClient(
  behavior: (
    method: string,
    params: { settings: { diagnostics: unknown } },
  ) => Promise<void> = async () => {},
): RecordedClient {
  const sent: Array<{ method: string; settings: unknown }> = [];
  return {
    sent,
    sendNotification: async (method, params) => {
      sent.push({ method, settings: params.settings.diagnostics });
      await behavior(method, params);
    },
  };
}

function createSync(initial: string) {
  let current = initial;
  const errors: unknown[] = [];
  const sync = new DiagnosticSettingsSync<string>({
    read: () => current,
    send: (client, settings) =>
      client.sendNotification('workspace/didChangeConfiguration', {
        settings: { diagnostics: settings },
      }),
    onError: (error) => errors.push(error),
  });
  return {
    sync,
    errors,
    set(value: string) {
      current = value;
    },
  };
}

describe('diagnostic settings sync', () => {
  it('sends a snapshot immediately to an active client', async () => {
    const state = createSync('information');
    const client = fakeClient();
    await state.sync.clientStarted(client);
    state.set('off');
    await state.sync.update();
    expect(client.sent).toEqual([
      {
        method: 'workspace/didChangeConfiguration',
        settings: 'off',
      },
    ]);
  });

  it('keeps only the latest deferred snapshot without an active client', async () => {
    const state = createSync('first');
    const client = fakeClient();
    await state.sync.update();
    state.set('second');
    await state.sync.update();
    expect(client.sent).toEqual([]);
    await state.sync.clientStarted(client);
    expect(client.sent).toHaveLength(1);
    expect(client.sent[0]?.settings).toBe('second');
  });

  it('queues changes made while the post-start notification is still being sent', async () => {
    const gate = deferred();
    const state = createSync('startup');
    const events: string[] = [];
    const client = fakeClient(async (_method, params) => {
      const value = params.settings.diagnostics as string;
      if (value === 'startup') await gate.promise;
      events.push(value);
    });
    await state.sync.update();
    const started = state.sync.clientStarted(client);
    state.set('during-start');
    const updated = state.sync.update();
    gate.resolve();
    await Promise.all([started, updated]);
    expect(events).toEqual(['startup', 'during-start']);
    expect(client.sent.map((entry) => entry.settings)).toEqual([
      'startup',
      'during-start',
    ]);
  });

  it('logs a deferred startup send error without rejecting clientStarted', async () => {
    const state = createSync('off');
    const client = fakeClient(async () => {
      throw new Error('startup notification failed');
    });
    await state.sync.update();
    await expect(state.sync.clientStarted(client)).resolves.toBeUndefined();
    expect(state.errors).toHaveLength(1);
    expect((state.errors[0] as Error).message).toBe('startup notification failed');
    expect(client.sent).toHaveLength(1);
  });

  it('logs sendNotification errors without rejecting or breaking the queue', async () => {
    const state = createSync('off');
    let attempts = 0;
    const client = fakeClient(async () => {
      attempts++;
      if (attempts === 1) throw new Error('notification failed');
    });
    await state.sync.clientStarted(client);
    await expect(state.sync.update()).resolves.toBeUndefined();
    await expect(state.sync.update()).resolves.toBeUndefined();
    expect(state.errors).toHaveLength(1);
    expect((state.errors[0] as Error).message).toBe('notification failed');
    expect(client.sent).toHaveLength(2);
  });

  it('clears the active client on stop and defers changes until the next start', async () => {
    const state = createSync('one');
    const first = fakeClient();
    const second = fakeClient();
    await state.sync.clientStarted(first);
    await state.sync.update();
    expect(first.sent.map((entry) => entry.settings)).toEqual(['one']);
    state.sync.clientStopped(first);
    state.set('two');
    await state.sync.update();
    expect(first.sent.map((entry) => entry.settings)).toEqual(['one']);
    await state.sync.clientStarted(second);
    expect(second.sent.map((entry) => entry.settings)).toEqual(['two']);
  });

  it('awaits async onStarted inside the lifecycle queue before activating the client', async () => {
    const gate = deferred();
    const events: string[] = [];
    const state = createSync('old');
    const client = fakeClient(async (_method, params) => {
      const value = params.settings.diagnostics as string;
      if (value === 'old') await gate.promise;
      events.push(`send:${value}`);
    });
    await state.sync.update();
    let next = 0;
    const lifecycle = new ClientLifecycle<DiagnosticSettingsClient>({
      create: () => {
        next++;
        return next === 1 ? client : fakeClient();
      },
      start: async () => {
        events.push('start');
      },
      stop: async () => {
        events.push('stop');
      },
      onStarted: async (startedClient) => {
        events.push('onStarted');
        await state.sync.clientStarted(startedClient);
        events.push('onStarted-done');
      },
    });
    const starting = lifecycle.start();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual(['start', 'onStarted']);
    expect(lifecycle.client).toBeUndefined();
    state.set('changed-during-start');
    const pendingUpdate = state.sync.update();
    gate.resolve();
    await Promise.all([starting, pendingUpdate]);
    expect(events).toEqual([
      'start',
      'onStarted',
      'send:old',
      'send:changed-during-start',
      'onStarted-done',
    ]);
    expect(lifecycle.client).toBe(client);
  });

  it('keeps deferred settings when a start fails and sends them after the next successful start', async () => {
    const events: string[] = [];
    const state = createSync('initial');
    let next = 0;
    const clients: RecordedClient[] = [];
    const lifecycle = new ClientLifecycle<DiagnosticSettingsClient>({
      create: () => {
        const id = ++next;
        const client = fakeClient(async (_method, params) => {
          events.push(`delivered:${id}:${String(params.settings.diagnostics)}`);
        });
        clients.push(client);
        return client;
      },
      start: async () => {
        events.push(`start:${next}`);
        if (next === 1) throw new Error('boom');
      },
      stop: async () => {},
      onStarted: async (client) => {
        await state.sync.clientStarted(client);
      },
      onStartError: () => {
        state.sync.clientStopped();
      },
    });
    const starting = lifecycle.start();
    await Promise.resolve();
    state.set('during-failed-start');
    await state.sync.update();
    await starting;
    expect(state.errors).toEqual([]);
    expect(events).toEqual(['start:1']);
    expect(clients[0]?.sent).toEqual([]);
    await lifecycle.start();
    expect(events).toEqual([
      'start:1',
      'start:2',
      'delivered:2:during-failed-start',
    ]);
    expect(lifecycle.client).toBeDefined();
  });

  it('applies settings changed during a slow restart to the new client', async () => {
    const gate = deferred();
    const events: string[] = [];
    const state = createSync('initial');
    let next = 0;
    const clients: RecordedClient[] = [];
    const lifecycle = new ClientLifecycle<DiagnosticSettingsClient>({
      create: () => {
        const id = ++next;
        const client = fakeClient(async (_method, params) => {
          events.push(`deliver:${id}:${String(params.settings.diagnostics)}`);
        });
        clients.push(client);
        return client;
      },
      start: async () => {
        events.push(`start:${next}`);
        if (next === 2) await gate.promise;
      },
      stop: async () => {
        state.sync.clientStopped();
        events.push(`stop:${next}`);
      },
      onStarted: async (client) => {
        await state.sync.clientStarted(client);
      },
    });
    await lifecycle.start();
    state.set('before-restart');
    await state.sync.update();
    expect(clients[0]?.sent.map((entry) => entry.settings)).toEqual(['before-restart']);
    const restarting = lifecycle.restart();
    await Promise.resolve();
    state.set('during-restart');
    await state.sync.update();
    gate.resolve();
    await restarting;
    expect(events).toEqual([
      'start:1',
      'deliver:1:before-restart',
      'stop:1',
      'start:2',
      'deliver:2:during-restart',
    ]);
    expect(clients[1]?.sent.map((entry) => entry.settings)).toEqual(['during-restart']);
    expect(lifecycle.client).toBe(clients[1]);
  });
});
