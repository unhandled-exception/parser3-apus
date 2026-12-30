import { describe, expect, it } from 'vitest';
import { parse } from '@parser3-apus/parser';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  IndexedFile,
} from '../packages/server/src';

function fileOf(text: string): IndexedFile {
  return {
    path: 'snippet.p',
    uri: 'file:///snippet.p',
    text,
    parse: parse(text, { file: 'snippet.p' }),
    external: false,
  };
}

describe('parser diagnostics', () => {
  it('does not publish unterminated-* diagnostics for braced hyphenated names in expressions', () => {
    const text = [
      '@main[]',
      '  ^if(!def ${self.some-option}){${self.some-option}}',
      '  ^if(${x:foo-bar}){ok}',
      '  $result[${apus/crypto:versions}]',
      '',
    ].join('\n');
    const diagnostics = collectDiagnostics({
      file: fileOf(text),
      rules: DEFAULT_DIAGNOSTIC_RULES,
    });
    expect(diagnostics).toEqual([]);
  });
});
