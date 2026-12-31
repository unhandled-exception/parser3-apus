import { describe, expect, it } from 'vitest';
import { configurationChangeEffects } from '../packages/extension/src/configChanges';

function affectsSections(changed: string[]) {
  return (section: string): boolean =>
    changed.some((item) => item === section || item.startsWith(`${section}.`));
}

describe('extension configuration changes', () => {
  it('does not restart the server when trace.server changes', () => {
    expect(configurationChangeEffects(affectsSections(['parser3-apus.trace.server']))).toEqual({
      restartServer: false,
      updateDiagnostics: false,
    });
  });

  it('restarts the server when enabled or server.path changes', () => {
    expect(configurationChangeEffects(affectsSections(['parser3-apus.server.enabled']))).toEqual({
      restartServer: true,
      updateDiagnostics: false,
    });
    expect(configurationChangeEffects(affectsSections(['parser3-apus.server.path']))).toEqual({
      restartServer: true,
      updateDiagnostics: false,
    });
  });

  it('updates diagnostics without restarting the server', () => {
    expect(
      configurationChangeEffects(affectsSections(['parser3-apus.diagnostics.undefined-local'])),
    ).toEqual({
      restartServer: false,
      updateDiagnostics: true,
    });
    expect(
      configurationChangeEffects(
        affectsSections(['parser3-apus.diagnostics.method-doc-marker-class-prefixes']),
      ),
    ).toEqual({
      restartServer: false,
      updateDiagnostics: true,
    });
  });
});
