export interface ConfigurationChangeEffects {
  restartServer: boolean;
  updateDiagnostics: boolean;
}

export function configurationChangeEffects(
  affects: (section: string) => boolean,
): ConfigurationChangeEffects {
  return {
    restartServer:
      affects('parser3-apus.server.enabled') || affects('parser3-apus.server.path'),
    updateDiagnostics: affects('parser3-apus.diagnostics'),
  };
}
