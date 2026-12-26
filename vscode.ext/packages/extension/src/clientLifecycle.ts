export interface ClientLifecycleOptions<T> {
  create(): T;
  start(client: T): Promise<void>;
  stop(client: T): Promise<void>;
  onStarted?(client: T): void;
  onStopped?(client: T): void;
  onStartError?(error: unknown): void;
  onStopError?(error: unknown): void;
}

export class ClientLifecycle<T> {
  private active: T | undefined;
  private startPromise: Promise<void> | undefined;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: ClientLifecycleOptions<T>) {}

  get client(): T | undefined {
    return this.active;
  }

  start(): Promise<void> {
    if (this.active) return Promise.resolve();
    if (!this.startPromise) {
      this.startPromise = this.enqueue(() => this.startNow()).finally(() => {
        this.startPromise = undefined;
      });
    }
    return this.startPromise;
  }

  stop(): Promise<void> {
    return this.enqueue(() => this.stopNow());
  }

  restart(): Promise<void> {
    return this.enqueue(async () => {
      await this.stopNow();
      await this.startNow();
    });
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const run = this.queue.then(operation, operation);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async startNow(): Promise<void> {
    if (this.active) return;
    let client: T | undefined;
    try {
      client = this.options.create();
      await this.options.start(client);
      this.options.onStarted?.(client);
      this.active = client;
    } catch (error) {
      if (client !== undefined) {
        try {
          await this.options.stop(client);
        } catch (stopError) {
          this.options.onStopError?.(stopError);
        }
      }
      this.options.onStartError?.(error);
    }
  }

  private async stopNow(): Promise<void> {
    const client = this.active;
    if (!client) return;
    this.active = undefined;
    try {
      await this.options.stop(client);
    } catch (error) {
      this.options.onStopError?.(error);
    } finally {
      this.options.onStopped?.(client);
    }
  }
}
