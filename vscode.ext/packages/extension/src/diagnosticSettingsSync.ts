export interface DiagnosticSettingsClient {
  sendNotification(
    method: 'workspace/didChangeConfiguration',
    params: { settings: { diagnostics: unknown } },
  ): Promise<void>;
}

export interface DiagnosticSettingsSyncOptions<TSettings> {
  read(): TSettings;
  send(client: DiagnosticSettingsClient, settings: TSettings): Promise<void>;
  onError?(error: unknown): void;
}

/**
 * Хранит снимок настроек диагностик и отправляет его активному клиенту.
 * Изменения во время старта/рестарта копятся в одном отложенном снимке и
 * отправляются только после успешного запуска клиента.
 */
export class DiagnosticSettingsSync<TSettings> {
  private activeClient: DiagnosticSettingsClient | undefined;
  private deferred: TSettings | undefined;
  private hasDeferred = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: DiagnosticSettingsSyncOptions<TSettings>) {}

  get hasDeferredSettings(): boolean {
    return this.hasDeferred;
  }

  get client(): DiagnosticSettingsClient | undefined {
    return this.activeClient;
  }

  update(): Promise<void> {
    const snapshot = this.options.read();
    if (!this.activeClient) {
      this.deferred = snapshot;
      this.hasDeferred = true;
      return Promise.resolve();
    }
    return this.enqueue(this.activeClient, snapshot);
  }

  async clientStarted(client: DiagnosticSettingsClient): Promise<void> {
    this.activeClient = client;
    if (!this.hasDeferred) return;
    const snapshot = this.deferred as TSettings;
    this.deferred = undefined;
    this.hasDeferred = false;
    await this.enqueue(client, snapshot);
  }

  clientStopped(client?: DiagnosticSettingsClient): void {
    if (!client || this.activeClient === client) {
      this.activeClient = undefined;
    }
  }

  private enqueue(
    client: DiagnosticSettingsClient,
    settings: TSettings,
  ): Promise<void> {
    const send = async (): Promise<void> => {
      try {
        await this.options.send(client, settings);
      } catch (error) {
        try {
          this.options.onError?.(error);
        } catch {
          // Ошибка логирования не должна ронять расширение и очередь.
        }
      }
    };
    const run = this.queue.then(send, send);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
