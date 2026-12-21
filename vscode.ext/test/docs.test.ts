import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const extensionReadme = path.join(root, 'README.md');
const changelogPath = path.join(root, 'CHANGELOG.md');

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort();
}

describe('documentation policy', () => {
  it('keeps English and Russian README blocks structurally parallel', () => {
    const text = fs.readFileSync(extensionReadme, 'utf8');
    const lines = text.split(/\r?\n/);
    const separatorIndexes = lines
      .map((line, index) => (line.trim() === '---' ? index : -1))
      .filter((index) => index >= 0);
    expect(separatorIndexes).toHaveLength(1);
    const separator = separatorIndexes[0];
    const english = lines.slice(0, separator).join('\n').trim();
    const russian = lines.slice(separator + 1).join('\n').trim();
    expect(english.length).toBeGreaterThan(500);
    expect(russian.length).toBeGreaterThan(500);

    const headingLevels = (block: string): number[] =>
      block
        .split('\n')
        .map((line) => /^(#{1,6})\s+/.exec(line)?.[1].length ?? 0)
        .filter((level) => level > 0);
    const expectedHeadings = [1, 2, 2, 2, 2, 2];
    expect(headingLevels(english)).toEqual(expectedHeadings);
    expect(headingLevels(russian)).toEqual(expectedHeadings);

    const settings = (block: string): string[] =>
      uniqueSorted(block.match(/parser3-apus\.[A-Za-z0-9_.-]+/g) ?? []);
    expect(settings(english)).toEqual(settings(russian));
    expect(settings(english)).toEqual(
      expect.arrayContaining([
        'parser3-apus.server.enabled',
        'parser3-apus.server.path',
        'parser3-apus.trace.server',
        'parser3-apus.indent.commentAware',
        'parser3-apus.restartServer',
        'parser3-apus.validateCatalog',
      ]),
    );

    const links = (block: string): string[] =>
      uniqueSorted([...block.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]));
    expect(links(english)).toEqual(links(russian));
    expect(links(english).length).toBeGreaterThan(0);

    const inlineCodeTokens = (block: string): string[] =>
      uniqueSorted([...block.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]));
    expect(inlineCodeTokens(english)).toEqual(inlineCodeTokens(russian));
    expect(inlineCodeTokens(english)).toEqual(
      expect.arrayContaining([
        'unhandled-exception.parser3-apus-code',
        'parser3-apus-lsp',
        'PARSER3_APUS_CONFIG_DIR',
        'code-vX.Y.Z',
        '<config dir>/parser3-apus/catalog.json',
        '<workspace folder>/.parser3-apus/catalog.json',
        '%APPDATA%\\parser3-apus\\catalog.json',
        '~/.config/parser3-apus/catalog.json',
      ]),
    );

    const fencedBlocks = (block: string): number => (block.match(/^```/gm) ?? []).length;
    expect(fencedBlocks(english)).toBe(fencedBlocks(russian));

    expect(english).toContain('## Features');
    expect(russian).toContain('## Возможности');
    expect(/[А-Яа-яЁё]/.test(english)).toBe(false);
    expect(/[А-Яа-яЁё]/.test(russian)).toBe(true);
  });

  it('states the documentation language policy and keeps user docs free of highlighting engine names', () => {
    const agents = fs.readFileSync(path.join(root, '..', 'AGENTS.md'), 'utf8');
    expect(agents).toContain('### Documentation language');
    const readme = fs.readFileSync(extensionReadme, 'utf8');
    const changelog = fs.readFileSync(changelogPath, 'utf8');
    const pkg = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'extension', 'package.json'), 'utf8'),
    ) as { description: string };
    for (const text of [readme, changelog, pkg.description]) {
      expect(text).not.toContain('TextMate');
    }
    expect(readme.toLowerCase()).not.toContain('replaces the legacy');
    expect(readme.toLowerCase()).not.toContain('migrating from');
    expect(changelog.toLowerCase()).not.toContain('replacing the legacy');
    expect(changelog).toContain('### Добавлено');
  });

  it('keeps one changelog for the extension and its embedded language server', () => {
    expect(fs.existsSync(changelogPath)).toBe(true);
    expect(fs.existsSync(path.join(root, 'packages', 'extension', 'CHANGELOG.md'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'packages', 'server', 'CHANGELOG.md'))).toBe(false);
  });
});
