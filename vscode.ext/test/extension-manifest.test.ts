import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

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
});
