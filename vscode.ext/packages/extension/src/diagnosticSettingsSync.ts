export interface DiagnosticSettingsClient {
  sendNotification(
    method: 'workspace/didChangeConfiguration',
    params: { settings: { diagnostics: unknown } },
  ): Promise<void>;
}

export interface DiagnosticSettingsSyncOptions<TSettings> {
  read(): TSettings;
  onError?(error: unknown): void;
}

/**
 * Хранит снимок настроек диагностик и отправляет его активному клиенту.
 * Изменения во время старта/рестарта копятся в одном отложенном снимке
 * и отправляются только после успешного запуска клиента.
 */
export class DiagnosticSettingsSync<TSettings> {
  private activeClient: DiagnosticSettingsClient | undefined;
  private deferred: { settings: TSettings } | undefined;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: DiagnosticSettingsSyncOptions<TSettings>) {}

  update(): Promise<void> {
    const settings = this.options.read();
    if (!this.activeClient) {
      this.deferred = { settings };
      return Promise.resolve();
    }
    return this.enqueue(this.activeClient, settings);
  }

  async clientStarted(client: DiagnosticSettingsClient): Promise<void> {
    this.activeClient = client;
    if (!this.deferred) return;
    const { settings } = this.deferred;
    this.deferred = undefined;
    await this.enqueue(client, settings);
  }

  clientStopped(client: DiagnosticSettingsClient): void {
    if (this.activeClient === client) {
      this.activeClient = undefined;
    }
  }

  clearActiveClient(): void {
    this.activeClient = undefined;
  }

  private enqueue(
    client: DiagnosticSettingsClient,
    settings: TSettings,
  ): Promise<void> {
    this.queue = this.queue.then(async () => {
      try {
        await client.sendNotification('workspace/didChangeConfiguration', {
          settings: { diagnostics: settings },
        });
      } catch (error) {
        try {
          this.options.onError?.(error);
        } catch {
          // Ошибка логирования не должна ронять расширение и очередь.
        }
      }
    });
    return this.queue;
  }
}
