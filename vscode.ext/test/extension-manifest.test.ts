import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES as EXTENSION_CLASS_PREFIXES } from '../packages/extension/src/classPrefixes';
import {
  DEFAULT_DIAGNOSTIC_RULE_LEVELS as EXTENSION_DIAGNOSTIC_DEFAULTS,
  DIAGNOSTIC_RULE_IDS as EXTENSION_DIAGNOSTIC_RULE_IDS,
} from '../packages/extension/src/diagnosticRules';
import {
  DEFAULT_DIAGNOSTIC_RULES as SERVER_DIAGNOSTIC_DEFAULTS,
  DEFAULT_METHOD_DOC_MARKER_CLASS_PREFIXES as SERVER_CLASS_PREFIXES,
  DIAGNOSTIC_RULE_IDS as SERVER_DIAGNOSTIC_RULE_IDS,
} from '../packages/server/src';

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

  it('keeps diagnostic rule defaults in sync across extension, server and manifest', () => {
    expect(EXTENSION_DIAGNOSTIC_DEFAULTS).toEqual(SERVER_DIAGNOSTIC_DEFAULTS);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'extension', 'package.json'), 'utf8'),
    ) as {
      contributes?: {
        configuration?: { properties?: Record<string, { default?: unknown }> };
      };
    };
    const properties = manifest.contributes?.configuration?.properties ?? {};
    for (const [rule, level] of Object.entries(SERVER_DIAGNOSTIC_DEFAULTS)) {
      expect(properties[`parser3-apus.diagnostics.${rule}`]?.default).toBe(level);
    }
  });

  it('keeps class prefix defaults in sync across extension, server and manifest', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'extension', 'package.json'), 'utf8'),
    ) as {
      contributes?: {
        configuration?: { properties?: Record<string, { default?: unknown }> };
      };
    };
    const settingDefault =
      manifest.contributes?.configuration?.properties?.[
        'parser3-apus.diagnostics.method-doc-marker-class-prefixes'
      ]?.default;
    expect([...EXTENSION_CLASS_PREFIXES]).toEqual(['pf', 'aql', 'apus']);
    expect([...SERVER_CLASS_PREFIXES]).toEqual([...EXTENSION_CLASS_PREFIXES]);
    expect(settingDefault).toEqual([...EXTENSION_CLASS_PREFIXES]);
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
