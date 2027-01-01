import { describe, expect, it } from 'vitest';
import { ClientLifecycle } from '../packages/extension/src/clientLifecycle';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('client lifecycle', () => {
  it('coalesces concurrent starts into one client', async () => {
    const gate = deferred();
    const created: number[] = [];
    const events: string[] = [];
    let next = 0;
    const lifecycle = new ClientLifecycle({
      create: () => {
        const id = ++next;
        created.push(id);
        return id;
      },
      start: async (id) => {
        events.push(`start:${id}`);
        await gate.promise;
      },
      stop: async (id) => {
        events.push(`stop:${id}`);
      },
    });

    const first = lifecycle.start();
    const second = lifecycle.start();
    const third = lifecycle.start();
    gate.resolve();
    await Promise.all([first, second, third]);

    expect(created).toEqual([1]);
    expect(events).toEqual(['start:1']);
    expect(lifecycle.client).toBe(1);
  });

  it('waits for a pending start before stopping on stop()', async () => {
    const gate = deferred();
    const events: string[] = [];
    let next = 0;
    const lifecycle = new ClientLifecycle({
      create: () => ++next,
      start: async (id) => {
        events.push(`start:${id}`);
        await gate.promise;
      },
      stop: async (id) => {
        events.push(`stop:${id}`);
      },
    });

    const starting = lifecycle.start();
    const stopping = lifecycle.stop();
    gate.resolve();
    await Promise.all([starting, stopping]);

    expect(events).toEqual(['start:1', 'stop:1']);
    expect(lifecycle.client).toBeUndefined();
  });

  it('restarts after a pending start completes', async () => {
    const gate = deferred();
    const events: string[] = [];
    let next = 0;
    const lifecycle = new ClientLifecycle({
      create: () => ++next,
      start: async (id) => {
        events.push(`start:${id}`);
        if (id === 1) await gate.promise;
      },
      stop: async (id) => {
        events.push(`stop:${id}`);
      },
    });

    const starting = lifecycle.start();
    const restarting = lifecycle.restart();
    gate.resolve();
    await Promise.all([starting, restarting]);

    expect(events).toEqual(['start:1', 'stop:1', 'start:2']);
    expect(lifecycle.client).toBe(2);
  });

  it('awaits async onStarted before exposing the active client', async () => {
    const gate = deferred();
    const events: string[] = [];
    const lifecycle = new ClientLifecycle({
      create: () => 1,
      start: async (id) => {
        events.push(`start:${id}`);
      },
      stop: async (id) => {
        events.push(`stop:${id}`);
      },
      onStarted: async (id) => {
        events.push(`onStarted:${id}`);
        await gate.promise;
      },
    });
    const starting = lifecycle.start();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual(['start:1', 'onStarted:1']);
    expect(lifecycle.client).toBeUndefined();
    gate.resolve();
    await starting;
    expect(lifecycle.client).toBe(1);
  });

  it('cleans up a failed start and can start again', async () => {
    const events: string[] = [];
    const errors: unknown[] = [];
    const started: number[] = [];
    let next = 0;
    const lifecycle = new ClientLifecycle({
      create: () => ++next,
      start: async (id) => {
        events.push(`start:${id}`);
        if (id === 1) throw new Error('boom');
      },
      stop: async (id) => {
        events.push(`stop:${id}`);
      },
      onStarted: (id) => {
        started.push(id);
      },
      onStartError: (error) => {
        errors.push(error);
      },
    });

    await lifecycle.start();
    expect(events).toEqual(['start:1', 'stop:1']);
    expect(errors).toHaveLength(1);
    expect(started).toEqual([]);
    expect(lifecycle.client).toBeUndefined();

    await lifecycle.start();
    expect(events).toEqual(['start:1', 'stop:1', 'start:2']);
    expect(errors).toHaveLength(1);
    expect(started).toEqual([2]);
    expect(lifecycle.client).toBe(2);
  });

  it('does not retry concurrent starts when the shared start fails', async () => {
    const events: string[] = [];
    const errors: unknown[] = [];
    let next = 0;
    const lifecycle = new ClientLifecycle({
      create: () => ++next,
      start: async (id) => {
        events.push(`start:${id}`);
        throw new Error('boom');
      },
      stop: async (id) => {
        events.push(`stop:${id}`);
      },
      onStartError: (error) => {
        errors.push(error);
      },
    });

    await Promise.all([lifecycle.start(), lifecycle.start(), lifecycle.start()]);

    expect(events).toEqual(['start:1', 'stop:1']);
    expect(errors).toHaveLength(1);
    expect(lifecycle.client).toBeUndefined();
  });

  it('reports stop errors and allows a later start', async () => {
    const events: string[] = [];
    const errors: unknown[] = [];
    let next = 0;
    const lifecycle = new ClientLifecycle({
      create: () => ++next,
      start: async (id) => {
        events.push(`start:${id}`);
      },
      stop: async (id) => {
        events.push(`stop:${id}`);
        throw new Error(`stop:${id}`);
      },
      onStopError: (error) => {
        errors.push(error);
      },
    });

    await lifecycle.start();
    await lifecycle.stop();
    expect(errors).toHaveLength(1);
    expect(lifecycle.client).toBeUndefined();

    await lifecycle.restart();
    expect(events).toEqual(['start:1', 'stop:1', 'start:2']);
    expect(lifecycle.client).toBe(2);
  });
});
