import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');

function readNotices(relativePath: string): string {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

describe('third-party notices', () => {
  it('lists every dependency bundled into the VS Code extension and server', () => {
    const extension = readNotices('packages/extension/THIRD_PARTY_NOTICES.md');
    const server = readNotices('packages/server/THIRD_PARTY_NOTICES.md');

    for (const pkg of [
      'ajv',
      'balanced-match',
      'brace-expansion',
      'fast-deep-equal',
      'fast-uri',
      'json-schema-traverse',
      'minimatch',
      'semver',
      'vscode-jsonrpc',
      'vscode-languageclient',
      'vscode-languageserver',
      'vscode-languageserver-protocol',
      'vscode-languageserver-textdocument',
      'vscode-languageserver-types',
    ]) {
      expect(extension).toContain(`\`${pkg}\``);
    }
    for (const pkg of [
      'ajv',
      'fast-deep-equal',
      'fast-uri',
      'json-schema-traverse',
      'vscode-jsonrpc',
      'vscode-languageserver',
      'vscode-languageserver-protocol',
      'vscode-languageserver-textdocument',
      'vscode-languageserver-types',
    ]) {
      expect(server).toContain(`\`${pkg}\``);
    }

    expect(extension).toContain('Permission is hereby granted');
    expect(extension).toContain('Permission to use, copy, modify, and/or distribute');
    expect(server).toContain('Redistribution and use in source and binary forms');
    expect(extension).not.toContain('GNU GENERAL PUBLIC LICENSE');
    expect(server).not.toContain('GNU GENERAL PUBLIC LICENSE');
  });
});
