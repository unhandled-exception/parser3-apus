import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { DIAGNOSTIC_RULE_IDS } from '../packages/server/src/diagnostics';

const root = path.resolve(__dirname, '..');
const extensionReadme = path.join(root, 'README.md');
const serverReadme = path.join(root, 'packages', 'server', 'README.md');
const changelogPath = path.join(root, 'CHANGELOG.md');

const diagnosticRules = [...DIAGNOSTIC_RULE_IDS];
const RUSSIAN_COUNTS = [
  'ноль',
  'один',
  'два',
  'три',
  'четыре',
  'пять',
  'шесть',
  'семь',
  'восемь',
  'девять',
  'десять',
  'одиннадцать',
  'двенадцать',
  'тринадцать',
  'четырнадцать',
];
const ENGLISH_COUNTS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
];
const builtinCatalog = JSON.parse(
  fs.readFileSync(path.join(root, 'packages', 'catalog', 'src', 'builtin.json'), 'utf8'),
) as { sqlRules?: Array<{ id: string }> };
const builtinSqlRuleIds = uniqueSorted(
  (builtinCatalog.sqlRules ?? []).map((rule) => rule.id),
);

const README_MIN_LINES = 180;
const README_MAX_LINES = 330;

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort();
}

function expectReadmeLineBounds(block: string): void {
  const lineCount = block.split('\n').length;
  expect(lineCount).toBeGreaterThanOrEqual(README_MIN_LINES);
  expect(lineCount).toBeLessThanOrEqual(README_MAX_LINES);
}

describe('documentation policy', () => {
  it('keeps the Russian source and English translation README blocks structurally parallel', () => {
    const text = fs.readFileSync(extensionReadme, 'utf8');
    const lines = text.split(/\r?\n/);
    const separatorIndexes = lines
      .map((line, index) => (line.trim() === '---' ? index : -1))
      .filter((index) => index >= 0);
    expect(separatorIndexes).toHaveLength(1);
    const separator = separatorIndexes[0];
    const russian = lines.slice(0, separator).join('\n').trim();
    const english = lines.slice(separator + 1).join('\n').trim();
    expect(russian.startsWith('# Parser3 APUS для VS Code')).toBe(true);
    expect(english.startsWith('# Parser3 APUS for VS Code')).toBe(true);
    expect(russian.length).toBeGreaterThan(500);
    expect(english.length).toBeGreaterThan(500);
    expectReadmeLineBounds(russian);
    expectReadmeLineBounds(english);

    const headingLevels = (block: string): number[] =>
      block
        .split('\n')
        .map((line) => /^(#{1,6})\s+/.exec(line)?.[1].length ?? 0)
        .filter((level) => level > 0);
    expect(headingLevels(russian)).toEqual(headingLevels(english));

    const h2Headings = (block: string): string[] =>
      block
        .split('\n')
        .filter((line) => line.startsWith('## '))
        .map((line) => line.replace(/\u00a0/g, ' '));
    expect(h2Headings(russian)).toEqual([
      '## Установка',
      '## Проверки и быстрые исправления',
      '## Возможности',
      '## Настройки',
      '## Каталог и SQL',
      '## Команды',
      '## Ограничения',
    ]);
    expect(h2Headings(english)).toEqual([
      '## Installing',
      '## Diagnostics and quick fixes',
      '## Features',
      '## Settings',
      '## Catalog and SQL',
      '## Commands',
      '## Limitations',
    ]);

    const settings = (block: string): string[] =>
      uniqueSorted(block.match(/parser3-apus\.[A-Za-z0-9_.-]+/g) ?? []);
    const russianSettings = settings(russian);
    const englishSettings = settings(english);
    expect(englishSettings).toEqual(russianSettings);
    expect(englishSettings).toEqual(
      expect.arrayContaining([
        'parser3-apus.server.enabled',
        'parser3-apus.server.path',
        'parser3-apus.trace.server',
        'parser3-apus.indent.commentAware',
        'parser3-apus.restartServer',
        'parser3-apus.validateCatalog',
      ]),
    );
    for (const rule of diagnosticRules) {
      expect(russianSettings).toContain(`parser3-apus.diagnostics.${rule}`);
    }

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

    expect(russian).toContain('| Правило | Что сообщает | Исключения | Быстрое исправление |');
    expect(english).toContain('| Rule | What it reports | Exceptions | Quick fix |');
    for (const rule of diagnosticRules) {
      expect(russian).toContain(`| \`${rule}\` |`);
      expect(english).toContain(`| \`${rule}\` |`);
    }
    const documentedRuleSettings = (block: string): string[] =>
      uniqueSorted(
        [...block.matchAll(/^\| `parser3-apus\.diagnostics\.([^`]+)` \|/gm)]
          .map((match) => match[1]!)
          .filter((id) => id !== 'method-doc-marker-class-prefixes'),
      );
    expect(documentedRuleSettings(russian)).toEqual(uniqueSorted(diagnosticRules));
    expect(documentedRuleSettings(english)).toEqual(uniqueSorted(diagnosticRules));
    expect(russian).toContain(`${RUSSIAN_COUNTS[diagnosticRules.length]} правил настраиваются`);
    expect(english).toContain(`${ENGLISH_COUNTS[diagnosticRules.length]} rules are configured`);
    const documentedSqlIds = (block: string): string[] =>
      uniqueSorted(
        [...block.matchAll(/`((?:parser3|parser-ru|pf2)\.[a-z0-9.-]+)`/g)].map(
          (match) => match[1]!,
        ),
      );
    expect(documentedSqlIds(russian)).toEqual(builtinSqlRuleIds);
    expect(documentedSqlIds(english)).toEqual(builtinSqlRuleIds);
    expect(russian).toContain('| Зона | Где ставить |');
    expect(english).toContain('| Zone | Where to place |');
    expect(russian).toContain('`# nolint: undefined-local, option-key`');
    expect(english).toContain('`# nolint: undefined-local, option-key`');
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

  it('keeps the detailed diagnostics table in the extension README only', () => {
    const server = fs.readFileSync(serverReadme, 'utf8');
    expect(server).toContain('../../README.md#проверки-и-быстрые-исправления');
    for (const rule of diagnosticRules) {
      expect(server).not.toContain(`\`${rule}\``);
    }
  });

  it('keeps the server README diagnostic rule count in sync with the code', () => {
    const server = fs.readFileSync(serverReadme, 'utf8');
    const countWord = RUSSIAN_COUNTS[diagnosticRules.length];
    expect(countWord).toBeDefined();
    expect(server).toContain(`все ${countWord} настраиваемых`);
    expect(server).not.toContain('все девять настраиваемых');
  });

  it('keeps one changelog for the extension and its embedded language server', () => {
    expect(fs.existsSync(changelogPath)).toBe(true);
    expect(fs.existsSync(path.join(root, 'packages', 'extension', 'CHANGELOG.md'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'packages', 'server', 'CHANGELOG.md'))).toBe(false);
  });
});
