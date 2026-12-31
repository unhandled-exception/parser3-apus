import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { DIAGNOSTIC_RULE_IDS as EXTENSION_DIAGNOSTIC_RULE_IDS } from '../packages/extension/src/diagnosticRules';
import { DIAGNOSTIC_RULE_IDS as SERVER_DIAGNOSTIC_RULE_IDS } from '../packages/server/src';

const root = path.resolve(__dirname, '..');

describe('extension manifest', () => {
  it('disables word-based suggestions for parser3 by default', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'extension', 'package.json'), 'utf8'),
    ) as {
      contributes?: {
        configurationDefaults?: Record<string, Record<string, unknown>>;
      };
    };
    expect(manifest.contributes?.configurationDefaults?.['[parser3]']).toEqual({
      'editor.wordBasedSuggestions': 'off',
      'editor.suggest.showWords': false,
    });
  });

  it('forwards every diagnostic rule setting to the server', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'extension', 'package.json'), 'utf8'),
    ) as {
      contributes?: {
        configuration?: { properties?: Record<string, unknown> };
      };
    };
    const properties = manifest.contributes?.configuration?.properties ?? {};
    const settingRules = Object.keys(properties)
      .filter(
        (key) =>
          key.startsWith('parser3-apus.diagnostics.') &&
          key !== 'parser3-apus.diagnostics.method-doc-marker-class-prefixes',
      )
      .map((key) => key.slice('parser3-apus.diagnostics.'.length))
      .sort();
    expect([...EXTENSION_DIAGNOSTIC_RULE_IDS].sort()).toEqual(settingRules);
    expect([...EXTENSION_DIAGNOSTIC_RULE_IDS].sort()).toEqual(
      [...SERVER_DIAGNOSTIC_RULE_IDS].sort(),
    );
  });

  it('contributes Parser3 refactoring commands', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'extension', 'package.json'), 'utf8'),
    ) as {
      contributes?: {
        commands?: Array<{ command: string; title: string; category?: string }>;
      };
    };
    const commands = manifest.contributes?.commands ?? [];
    expect(commands).toEqual(
      expect.arrayContaining([
        {
          command: 'parser3-apus.extractMethod',
          title: 'Extract Method',
          category: 'Parser3 APUS',
        },
        {
          command: 'parser3-apus.introduceVariable',
          title: 'Introduce Variable',
          category: 'Parser3 APUS',
        },
      ]),
    );
  });
});
