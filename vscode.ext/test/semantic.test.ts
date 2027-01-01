import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CatalogManager, validateCatalog } from '@parser3-apus/catalog';
import {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  WorkspaceManager,
  computeSemanticTokens,
  semanticTokensLegend,
} from '../packages/server/src';
import * as serverUtil from '../packages/server/src/util';

const root = path.resolve(__dirname, '..');
const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-sem-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function setupProject(files: Record<string, string>, catalog?: unknown): {
  dir: string;
  cfg: string;
  ws: WorkspaceManager;
} {
  const parent = tmpDir();
  const dir = path.join(parent, 'project');
  const cfg = path.join(parent, 'cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(cfg, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  if (catalog !== undefined) {
    fs.writeFileSync(path.join(cfg, 'catalog.json'), JSON.stringify(catalog));
  }
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  const ws = new WorkspaceManager([dir], loaded.snapshot);
  return { dir, cfg, ws };
}

interface DecodedToken {
  line: number;
  character: number;
  length: number;
  type: string;
  modifiers: string[];
  text: string;
}

function decodeTokens(fileText: string, data: number[]): DecodedToken[] {
  const lines = fileText.split('\n');
  const result: DecodedToken[] = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i < data.length; i += 5) {
    const deltaLine = data[i];
    const deltaStart = data[i + 1];
    const length = data[i + 2];
    const typeIndex = data[i + 3];
    const mask = data[i + 4];
    line += deltaLine;
    character = deltaLine === 0 ? character + deltaStart : deltaStart;
    const modifiers = SEMANTIC_TOKEN_MODIFIERS.filter((_, idx) => mask & (1 << idx));
    result.push({
      line,
      character,
      length,
      type: SEMANTIC_TOKEN_TYPES[typeIndex],
      modifiers,
      text: lines[line].slice(character, character + length),
    });
  }
  return result;
}

function tokensFor(ws: WorkspaceManager, filePath: string): DecodedToken[] {
  const uri = pathToFileURL(filePath).href;
  const file = ws.findFileByUri(uri);
  if (!file) throw new Error(`file not indexed: ${filePath}`);
  const project = ws.getProjects().find((p) => p.getFile(uri))!;
  const data = computeSemanticTokens(file, project, ws.getSnapshot());
  return decodeTokens(file.text, data);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('semantic tokens', () => {
  it('exposes standard LSP legend without custom types/modifiers', () => {
    expect(semanticTokensLegend.tokenTypes).toEqual([
      'class',
      'method',
      'parameter',
      'variable',
      'property',
      'decorator',
      'string',
      'comment',
      'keyword',
      'number',
      'operator',
    ]);
    expect(semanticTokensLegend.tokenModifiers).toEqual([
      'declaration',
      'static',
      'defaultLibrary',
      'modification',
    ]);
  });

  it('emits Parser3 categories, catalog modifiers and ^rem comment area', () => {
    const code = fs.readFileSync(
      path.join(root, 'fixtures', 'highlight', 'semantic-categories.p'),
      'utf8',
    );
    const { dir, ws } = setupProject({ 'main.p': code });
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));
    const find = (type: string, text: string, modifiers?: string[]) =>
      tokens.find(
        (t) =>
          t.type === type &&
          t.text === text &&
          (!modifiers || modifiers.every((m) => t.modifiers.includes(m))),
      );
    expect(find('decorator', '@USE')).toBeDefined();
    expect(find('decorator', '@CLASS')).toBeDefined();
    expect(find('decorator', '@OPTIONS')).toBeDefined();
    expect(find('string', 'lib/x.p')).toBeDefined();
    expect(find('class', 'MyClass', ['declaration'])).toBeDefined();
    expect(find('method', '@static:foo', ['declaration', 'static'])).toBeDefined();
    expect(find('parameter', 'a', ['declaration'])).toBeDefined();
    expect(find('parameter', '*rest', ['declaration'])).toBeDefined();
    expect(find('variable', 'locals', ['declaration'])).toBeDefined();
    expect(find('variable', 'v', ['modification'])).toBeDefined();
    expect(find('property', 'field')).toBeDefined();
    expect(find('method', '^hash::create', ['defaultLibrary'])).toBeDefined();
    expect(find('method', '^MyClass:foo', ['static'])).toBeDefined();
    expect(find('method', '^apus/crypto:genKey', ['static', 'defaultLibrary'])).toBeDefined();
    expect(find('keyword', '^if')).toBeDefined();
    // Обычные комментарии и базовые лексемы обрабатывает TextMate, их не дублируем.
    expect(tokens.some((t) => t.type === 'comment' && t.text.includes('plain comment'))).toBe(false);
    // ^rem покрывает точный диапазон вызова comment-токеном без внутренних токенов.
    const remToken = tokens.find((t) => t.type === 'comment' && t.text.startsWith('^rem{'));
    expect(remToken).toBeDefined();
    expect(remToken!.text).toBe('^rem{ nested { $x ^if(1){} } }');
    const lineTokens = tokens.filter((t) => t.line === remToken!.line);
    expect(lineTokens).toHaveLength(1);
    expect(lineTokens[0].type).toBe('comment');
  });

  it('groups $. hash keys into single property tokens without changing $self fields', () => {
    const code = [
      '@main[]',
      '$.accountID[1]',
      '$.accountID.field',
      '$.[$key]',
      '$.[$key].field',
      '$self.field',
      '$m.debtPeriod',
    ].join('\n');
    const { dir, ws } = setupProject({ 'main.p': code });
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));
    const lineTokens = (line: number) => tokens.filter((t) => t.line === line);
    expect(lineTokens(1).map((t) => [t.type, t.text])).toEqual([
      ['property', '$.accountID'],
    ]);
    expect(lineTokens(2).map((t) => [t.type, t.text])).toEqual([
      ['property', '$.accountID.field'],
    ]);
    expect(lineTokens(3).map((t) => [t.type, t.text])).toEqual([
      ['property', '$.[$key]'],
    ]);
    expect(lineTokens(4).map((t) => [t.type, t.text])).toEqual([
      ['property', '$.[$key].field'],
    ]);
    expect(lineTokens(5).map((t) => [t.type, t.text])).toEqual([
      ['variable', 'self'],
      ['property', 'field'],
    ]);
    expect(lineTokens(6).map((t) => [t.type, t.text])).toEqual([
      ['variable', 'm'],
      ['property', 'debtPeriod'],
    ]);
  });


  it('keeps ^eval and $j semantic tokens inside dynamic variable segments', () => {
    const code = [
      '@main[]',
      '$delete($current_row.[^eval($j - 1)] + 1)',
    ].join('\n');
    const { dir, ws } = setupProject({ 'main.p': code });
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));
    expect(tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 1, type: 'keyword', text: '^eval' }),
        expect.objectContaining({ line: 1, type: 'variable', text: 'j' }),
        expect.objectContaining({ line: 1, type: 'variable', text: 'current_row' }),
      ]),
    );
    expect(tokens.some((t) => t.line === 1 && t.text.includes('current_row.['))).toBe(false);
  });

  it('emits monochromatic call heads and keyword flow calls', () => {
    const code = [
      '@main[]',
      '^MyClass:foo[1]',
      '^hash::create[]',
      '^apus/crypto:genKey[]',
      '^self.cleanMethodArgument[]',
      '^if($v){x}',
      '^eval($v)',
      '^switch($v){^case[x]}',
      '^MyClass:if[]',
      '^obj.process[]',
      '@/balances/debts/accounts/month/{year}-{month}<post> ~ debts-accounts-month[a]',
      '^for($v){x}',
      '^while($v){x}',
      '^continue[]',
      '^break[]',
      '^return[]',
      '^process($v)',
    ].join('\n');
    const { dir, ws } = setupProject({ 'main.p': code });
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));

    const lineTokens = (line: number) => tokens.filter((t) => t.line === line);
    expect(lineTokens(1).map((t) => [t.type, t.text, t.modifiers])).toEqual([
      ['method', '^MyClass:foo', ['static']],
    ]);
    expect(lineTokens(2).map((t) => [t.type, t.text, t.modifiers])).toEqual([
      ['method', '^hash::create', ['defaultLibrary']],
    ]);
    expect(lineTokens(3).map((t) => [t.type, t.text, t.modifiers])).toEqual([
      ['method', '^apus/crypto:genKey', ['static', 'defaultLibrary']],
    ]);
    expect(lineTokens(4).map((t) => [t.type, t.text, t.modifiers])).toEqual([
      ['method', '^self.cleanMethodArgument', []],
    ]);
    expect(lineTokens(5).map((t) => [t.type, t.text])).toEqual([
      ['keyword', '^if'],
      ['variable', 'v'],
    ]);
    expect(lineTokens(6).map((t) => [t.type, t.text])).toEqual([
      ['keyword', '^eval'],
      ['variable', 'v'],
    ]);
    expect(lineTokens(7).map((t) => [t.type, t.text])).toEqual([
      ['keyword', '^switch'],
      ['variable', 'v'],
      ['keyword', '^case'],
    ]);
    expect(lineTokens(8).map((t) => [t.type, t.text, t.modifiers])).toEqual([
      ['method', '^MyClass:if', ['static']],
    ]);
    expect(lineTokens(9).map((t) => [t.type, t.text, t.modifiers])).toEqual([
      ['method', '^obj.process', []],
    ]);
    expect(lineTokens(10).map((t) => [t.type, t.text])).toEqual([
      ['method', '@/balances/debts/accounts/month/{year}-{month}<post> ~ debts-accounts-month'],
      ['parameter', 'a'],
    ]);
    expect(
      tokens
        .filter((t) => t.type === 'keyword' && t.text.startsWith('^'))
        .map((t) => t.text),
    ).toEqual([
      '^if',
      '^eval',
      '^switch',
      '^case',
      '^for',
      '^while',
      '^continue',
      '^break',
      '^return',
      '^process',
    ]);
  });

  it('styles multi-line ^rem entirely as comment, including nested braces, ^} and invalid code', () => {
    const remFixture = fs.readFileSync(path.join(root, 'fixtures', 'highlight', 'rem.p'), 'utf8');
    const { dir: remDir, ws: remWs } = setupProject({ 'rem.p': remFixture });
    const remTokens = tokensFor(remWs, path.join(remDir, 'rem.p'));
    const fixtureRemLines = remFixture.split('\n');
    fixtureRemLines.forEach((line, index) => {
      if (!line.trim()) return;
      const lineTokens = remTokens.filter((t) => t.line === index);
      expect(lineTokens.length, `line ${index}`).toBeGreaterThan(0);
      if (line.startsWith('^rem{')) {
        expect(lineTokens.every((t) => t.type === 'comment'), `line ${index}`).toBe(true);
      } else {
        expect(lineTokens.some((t) => t.type === 'method' && t.text === '^CodeAfterRem:ok')).toBe(true);
        expect(lineTokens.some((t) => t.type === 'comment')).toBe(false);
      }
    });

    const code = fs.readFileSync(path.join(root, 'fixtures', 'parser', 'comments.p'), 'utf8');
    const { dir, ws } = setupProject({ 'comments.p': code });
    const tokens = tokensFor(ws, path.join(dir, 'comments.p'));
    const remStartLine = code.split('\n').findIndex((l) => l.includes('^rem{'));
    // Первый rem занимает несколько строк; все токены на них — comment.
    const remLines = code.split('\n');
    let inRem = false;
    for (let line = 0; line < remLines.length; line++) {
      const lineTokens = tokens.filter((t) => t.line === line);
      if (remLines[line].startsWith('^rem{')) inRem = true;
      if (inRem) {
        expect(lineTokens.length).toBeGreaterThan(0);
        expect(lineTokens.every((t) => t.type === 'comment')).toBe(true);
      }
      if (inRem && lineTokens.some((t) => t.text.endsWith('}'))) {
        // могут быть вложенные; выходим только на строке, закрывающей вызов rem
        const rem = tokens.find((t) => t.type === 'comment' && t.line === line && t.text.endsWith('}'));
        if (rem && remStartLine >= 0 && line >= 15 && line <= 18) inRem = false;
      }
    }
    // Строка однострочного невалидного ^rem целиком стилизована как comment.
    const invalidLine = remLines.findIndex((l) => l.includes('invalid $x'));
    const invalidTokens = tokens.filter((t) => t.line === invalidLine);
    expect(invalidTokens.length).toBeGreaterThan(0);
    expect(invalidTokens.every((t) => t.type === 'comment')).toBe(true);
  });

  it('does not reparse CST when catalog reload changes project indexing settings', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.p'), '@main[]\n$v[1]\n');
    fs.writeFileSync(
      path.join(dir, 'lib', 'util.p'),
      '@CLASS\nUtil\n',
    );
    const userFile = path.join(cfg, 'catalog.json');
    fs.writeFileSync(userFile, JSON.stringify({ schemaVersion: 1 }));
    const catalogManager = new CatalogManager({
      configDir: cfg,
      projectRoots: [dir],
      watch: true,
      debounceMs: 20,
    });
    await new Promise((r) => setTimeout(r, 50));
    const ws = new WorkspaceManager([dir], catalogManager.getSnapshot());
    catalogManager.subscribe((snapshot) => ws.updateSnapshot(snapshot));
    try {
      const file = path.join(dir, 'main.p');
      const before = ws.findFileByUri(pathToFileURL(file).href)!;
      const parseBefore = before.parse;
      const utilBefore = ws
        .getProjects()[0]
        .getFile(path.join(dir, 'lib', 'util.p'))!;
      const utilParseBefore = utilBefore.parse;
      fs.writeFileSync(
        userFile,
        JSON.stringify({
          schemaVersion: 1,
          project: { documentRoot: '.', classPathRoots: ['/lib'], include: [], exclude: [] },
        }),
      );
      for (let i = 0; i < 120; i++) {
        if (catalogManager.getSnapshot().project.classPathRoots?.length) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(catalogManager.getSnapshot().project.classPathRoots).toEqual(['/lib']);
      const after = ws.findFileByUri(pathToFileURL(file).href)!;
      expect(after.parse).toBe(parseBefore);
      const utilAfter = ws
        .getProjects()[0]
        .getFile(path.join(dir, 'lib', 'util.p'))!;
      expect(utilAfter.parse).toBe(utilParseBefore);
      // Смена project.include/exclude переиндексирует набор файлов без переразбора.
      fs.writeFileSync(
        userFile,
        JSON.stringify({
          schemaVersion: 1,
          project: {
            documentRoot: '.',
            classPathRoots: ['/lib'],
            include: [],
            exclude: ['lib/**'],
          },
        }),
      );
      for (let i = 0; i < 120; i++) {
        if (catalogManager.getSnapshot().project.exclude?.length) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(catalogManager.getSnapshot().project.exclude).toEqual(['lib/**']);
      expect(ws.getProjects()[0].getFile(path.join(dir, 'lib', 'util.p'))).toBeUndefined();
      expect(ws.findFileByUri(pathToFileURL(file).href)!.parse).toBe(parseBefore);
    } finally {
      catalogManager.dispose();
    }
  });

  it('emits no semantic tokens for gitignored files loaded by an explicit reference', () => {
    const { dir, ws } = setupProject({
      '.gitignore': 'lib/**\n',
      'lib/util.p': '@CLASS\nUtil\n@run[]\n  $result[1]\n',
      'main.p': '@USE\nlib/util.p\n@main[]\n^Util:run[]\n',
    });
    const ignoredFile = path.join(dir, 'lib', 'util.p');
    const project = ws.getProjects()[0];
    expect(project.isIgnoredPath(ignoredFile)).toBe(true);
    const file = ws.findFileByUri(pathToFileURL(ignoredFile).href);
    expect(file).toBeDefined();
    expect(computeSemanticTokens(file!, project, ws.getSnapshot())).toEqual([]);
  });

  it('does not emit defaultLibrary for user/project catalog classes', () => {
    const { dir, ws } = setupProject(
      { 'main.p': '@main[]\n^MyTool:ping[]\n^MyTool::create[]\n' },
      {
        schemaVersion: 1,
        classes: [
          {
            id: 'user.mytool',
            name: 'MyTool',
            methods: [
              { name: 'ping', callSyntax: 'static' },
              { name: 'create', callSyntax: 'dynamic' },
            ],
          },
        ],
      },
    );
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));
    const methodTokens = tokens.filter(
      (t) => t.type === 'method' && ['^MyTool:ping', '^MyTool::create'].includes(t.text),
    );
    expect(methodTokens.map((t) => t.text)).toEqual(['^MyTool:ping', '^MyTool::create']);
    expect(methodTokens.every((t) => !t.modifiers.includes('defaultLibrary'))).toBe(true);
  });

  it('uses UTF-16 offsets and does not emit tokens for plain text', () => {
    const code = '@main[]\n😀 $name\nplain text\n';
    const { dir, ws } = setupProject({ 'main.p': code });
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));
    expect(tokens.every((t) => t.line !== 2)).toBe(true);
    const name = tokens.find((t) => t.type === 'variable' && t.text === 'name');
    expect(name).toBeDefined();
    expect(name!.line).toBe(1);
    // "😀 " — 3 UTF-16 единицы, "$" — 1 => имя начинается с позиции 4.
    expect(name!.character).toBe(4);
    expect(code.split('\n')[1].slice(name!.character, name!.character + name!.length)).toBe('name');
    const empty = setupProject({ 'plain.txt': 'just text' });
    const file = empty.ws.findFileByUri(pathToFileURL(path.join(empty.dir, 'plain.txt')).href);
    expect(file).toBeUndefined();
  });

  it('recomputes tokens after catalog reload without reparsing the CST', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const userFile = path.join(cfg, 'catalog.json');
    const sourceText = fs.readFileSync(
      path.join(root, 'fixtures', 'highlight', 'semantic-catalog-reload.p'),
      'utf8',
    );
    fs.writeFileSync(
      userFile,
      fs.readFileSync(path.join(root, 'fixtures', 'highlight', 'catalog-heuristic-disabled.json'), 'utf8'),
    );
    const catalogManager = new CatalogManager({ configDir: cfg, projectRoots: [dir], watch: true, debounceMs: 20 });
    await new Promise((r) => setTimeout(r, 50));
    const ws = new WorkspaceManager([dir], catalogManager.getSnapshot());
    catalogManager.subscribe((snapshot) => ws.updateSnapshot(snapshot));
    try {
      const autoFile = path.join(dir, 'auto.p');
      fs.writeFileSync(autoFile, '@auto[]\n$CLASS_PATH[/lib]\n');
      const file = path.join(dir, 'main.p');
      fs.writeFileSync(file, sourceText);
      ws.reload();
      const indexedBefore = ws.findFileByUri(pathToFileURL(file).href)!;
      const parseBefore = indexedBefore.parse;
      const autoParseBefore = ws.findFileByUri(pathToFileURL(autoFile).href)!.parse;
      const beforeTokens = tokensFor(ws, file);
      expect(beforeTokens.some((t) => t.type === 'keyword')).toBe(false);

      fs.writeFileSync(
        userFile,
        fs.readFileSync(path.join(root, 'fixtures', 'highlight', 'catalog-heuristic-enabled.json'), 'utf8'),
      );
      for (let i = 0; i < 120; i++) {
        if (catalogManager.getSnapshot().settings.sql.heuristic.enabled) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(catalogManager.getSnapshot().settings.sql.heuristic.enabled).toBe(true);
      const indexedAfter = ws.findFileByUri(pathToFileURL(file).href)!;
      expect(indexedAfter.parse).toBe(parseBefore);
      expect(ws.findFileByUri(pathToFileURL(autoFile).href)!.parse).toBe(autoParseBefore);
      const afterTokens = tokensFor(ws, file);
      expect(afterTokens.some((t) => t.type === 'keyword' && t.text.toLowerCase() === 'select')).toBe(true);
    } finally {
      catalogManager.dispose();
    }
  });
});

describe('SQL in PF2 method bodies', () => {
  it('tokenizes SQL in _all* hooks and join helpers, not in regular methods', () => {
    const code = [
      '@CLASS',
      'Model',
      '',
      '@joinHousesModel[aOptions]',
      '## aOptions.skipZones(false)',
      '  LEFT JOIN $core.houses.TE on ($self.houseID = $core.houses.houseID)',
      '  ^if(!^aOptions.skipZones.bool(false)){',
      '    LEFT JOIN $core.houses.zones.TE on ($self.houseID = $core.houses.zones.houseID)',
      '  }',
      '',
      '@_allJoin[aOptions]',
      '  ^if(!^aOptions.skipJoin.bool(false)){',
      '    LEFT JOIN $core.tags.TE on ($self.tagID = $core.tags.tagID)',
      '  }',
      '  ^return[]',
      '  ^self.joinHousesModel[]',
      '',
      '@renderList[]',
      '  Join us and select a dish',
      '',
      '@renderResult[]',
      '  $result[',
      '    select id from users',
      '  ]',
      '',
    ].join('\n');
    const { dir, ws } = setupProject({ 'model.p': code });
    const tokens = tokensFor(ws, path.join(dir, 'model.p'));
    const lines = code.split('\n');
    const lineOf = (needle: string) => lines.findIndex((line) => line.includes(needle));
    const sqlKeywordsOnLine = (line: number) =>
      tokens
        .filter((t) => t.line === line && t.type === 'keyword' && !t.text.startsWith('^'))
        .map((t) => t.text.toLowerCase());
    expect(sqlKeywordsOnLine(lineOf('houses.TE on'))).toEqual(
      expect.arrayContaining(['left', 'join', 'on']),
    );
    expect(sqlKeywordsOnLine(lineOf('zones.TE on'))).toEqual(
      expect.arrayContaining(['left', 'join', 'on']),
    );
    expect(sqlKeywordsOnLine(lineOf('tags.TE on'))).toEqual(
      expect.arrayContaining(['left', 'join', 'on']),
    );
    expect(sqlKeywordsOnLine(lineOf('^return[]'))).toEqual([]);
    expect(sqlKeywordsOnLine(lineOf('Join us and select'))).toEqual([]);
    expect(sqlKeywordsOnLine(lineOf('select id from users'))).toEqual([]);
  });

  it('projects SQL strings inside $result[...] and $lQuery[...] in method bodies', () => {
    const code = [
      '@_selectExpression[aOptions]',
      '  $result[',
      '    SELECT $self.id',
      '      FROM users',
      '     WHERE active = 1',
      '  ]',
      '',
      '@updateStatement[aTableName]',
      '  $lQuery[',
      '    UPDATE users',
      '       SET active = 0',
      '     WHERE id = 1',
      '  ]',
      '',
    ].join('\n');
    const { dir, ws } = setupProject({ 'builder.p': code });
    const tokens = tokensFor(ws, path.join(dir, 'builder.p'));
    const lines = code.split('\n');
    const keywordsOn = (needle: string) => {
      const line = lines.findIndex((textLine) => textLine.includes(needle));
      return tokens
        .filter((t) => t.line === line && t.type === 'keyword')
        .map((t) => t.text.toLowerCase());
    };
    expect(keywordsOn('SELECT $self.id')).toEqual(expect.arrayContaining(['select']));
    expect(keywordsOn('FROM users')).toEqual(expect.arrayContaining(['from']));
    expect(keywordsOn('UPDATE users')).toEqual(expect.arrayContaining(['update']));
    expect(keywordsOn('SET active')).toEqual(expect.arrayContaining(['set']));
    expect(keywordsOn('WHERE id = 1')).toEqual(expect.arrayContaining(['where']));
  });

  it('reuses cached regexp for method-body namePattern and handles unicode SQL whitespace', () => {
    const code = '@runName[]\n  $result[SELECT\u00a00xFF, 1.5e2, FROM t]\n';
    const { dir, ws } = setupProject(
      { 'helper.p': code },
      {
        schemaVersion: 1,
        sqlRules: [
          {
            id: 'project.named-method',
            match: {
              kind: 'method-body',
              namePattern: '^runName$',
              resultVariables: ['result'],
            },
            sql: { mode: 'expression', interpolation: 'parser3' },
          },
        ],
        settings: { sql: { defaultDialect: 'any', heuristic: { enabled: false } } },
      },
    );
    const spy = vi.spyOn(serverUtil, 'cachedRegExp');
    try {
      const tokens = tokensFor(ws, path.join(dir, 'helper.p'));
      expect(spy).toHaveBeenCalledWith('^runName$');
      expect(tokens.some((token) => token.type === 'keyword' && token.text === 'SELECT')).toBe(true);
      expect(tokens.some((token) => token.type === 'number' && token.text === '0xFF')).toBe(true);
      expect(tokens.some((token) => token.type === 'number' && token.text === '1.5e2')).toBe(true);
      tokensFor(ws, path.join(dir, 'helper.p'));
      expect(spy.mock.calls.filter(([pattern]) => pattern === '^runName$')).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('supports files-scoped custom method-body rules from the catalog', () => {
    const code = '@helper[]\n  $result[\n    select id from users where active = 1\n  ]\n';
    const { dir, ws } = setupProject(
      { 'helper.p': code, 'other.p': code },
      {
        schemaVersion: 1,
        sqlRules: [
          {
            id: 'project.method-body',
            files: ['helper.p'],
            match: { kind: 'method-body', methods: ['helper'], resultVariables: ['result'] },
            sql: { mode: 'expression', interpolation: 'parser3' },
          },
        ],
        settings: { sql: { defaultDialect: 'any', heuristic: { enabled: false } } },
      },
    );
    const helperTokens = tokensFor(ws, path.join(dir, 'helper.p'));
    const helperKeywords = helperTokens
      .filter((t) => t.line >= 1 && t.line <= 3 && t.type === 'keyword')
      .map((t) => t.text.toLowerCase());
    expect(helperKeywords).toEqual(expect.arrayContaining(['select', 'from', 'where']));
    const otherTokens = tokensFor(ws, path.join(dir, 'other.p'));
    expect(
      otherTokens.some((t) => ['select', 'from', 'where'].includes(t.text.toLowerCase())),
    ).toBe(false);
  });
});

describe('SQL semantic tokens fixtures', () => {
  const cases = JSON.parse(
    fs.readFileSync(path.join(root, 'fixtures', 'sql', 'cases.json'), 'utf8'),
  ) as Array<{
    id: string;
    code: string;
    sql: boolean;
    keywords?: string[];
    forbidKeywords?: string[];
    tokens?: Array<{ type: string; text: string }>;
  }>;

  it('covers 30+ SQL context cases from sql-contexts', () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    const files: Record<string, string> = {};
    cases.forEach((c, i) => {
      files[`c${String(i).padStart(2, '0')}.p`] = `@main[]\n${c.code}\n`;
    });
    const { dir, ws } = setupProject(files);
    cases.forEach((c, i) => {
      const filePath = path.join(dir, `c${String(i).padStart(2, '0')}.p`);
      const tokens = tokensFor(ws, filePath);
      const sqlTypes = new Set(['keyword', 'string', 'number', 'comment', 'operator']);
      const sqlTokens = tokens.filter(
        (t) => sqlTypes.has(t.type) && !(t.type === 'keyword' && t.text.startsWith('^')),
      );
      if (!c.sql) {
        expect(sqlTokens, `${c.id}: unexpected SQL tokens ${JSON.stringify(sqlTokens)}`).toEqual([]);
        return;
      }
      const keywords = sqlTokens
        .filter((t) => t.type === 'keyword')
        .map((t) => t.text.toLowerCase());
      for (const kw of c.keywords ?? []) {
        expect(keywords, `${c.id}: missing keyword ${kw}`).toContain(kw.toLowerCase());
      }
      for (const kw of c.forbidKeywords ?? []) {
        expect(keywords, `${c.id}: forbidden keyword ${kw}`).not.toContain(kw.toLowerCase());
      }
      for (const expected of c.tokens ?? []) {
        const found = tokens.find(
          (t) => t.type === expected.type && t.text === expected.text,
        );
        expect(found, `${c.id}: missing token ${JSON.stringify(expected)}`).toBeDefined();
      }
    });
  });

  it('respects settings.sql.heuristic.enabled = false while catalog rules keep working', () => {
    const { dir, ws } = setupProject(
      {
        'main.p': '@main[]\n^Db.query{SELECT id FROM users}\n^void:sql{select 1}\n',
      },
      {
        schemaVersion: 1,
        settings: { sql: { defaultDialect: 'any', heuristic: { enabled: false } } },
      },
    );
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));
    const line1 = tokens.filter((t) => t.line === 1 && t.type === 'keyword');
    const line2 = tokens.filter((t) => t.line === 2 && t.type === 'keyword');
    expect(line1).toEqual([]);
    expect(line2.map((t) => t.text.toLowerCase())).toContain('select');
  });

  it('keeps selectFieldsGroups out of SQL options and preserves the select guard with heuristic disabled', () => {
    const code = [
      '@main[]',
      '^ct.all[$.selectFieldsGroups[services]]',
      '^ct.all[$.selectFields[distinct $self.id]]',
      '^x.select[k;from]($v)[$.selectFieldsGroups[services]]',
    ].join('\n');
    const { dir, ws } = setupProject(
      { 'main.p': code },
      {
        schemaVersion: 1,
        settings: { sql: { defaultDialect: 'any', heuristic: { enabled: false } } },
      },
    );
    const snapshot = ws.getProjects()[0].getSnapshot();
    const ormOptions = snapshot.sqlRuleById.get('pf2.sql-orm-options');
    expect(ormOptions?.match.kind).toBe('option');
    if (ormOptions?.match.kind === 'option') {
      expect(ormOptions.match.optionKeys).toContain('selectFields');
    }
    for (const rule of snapshot.sqlRules) {
      if (rule.match.kind === 'option' && rule.match.callMethods.includes('select')) {
        expect(rule.match.optionKeys).not.toContain('selectFieldsGroups');
      }
    }
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));
    const sqlTypes = new Set(['keyword', 'string', 'number', 'comment', 'operator']);
    const lineTokens = (line: number) => tokens.filter((token) => token.line === line);
    expect(
      tokens.filter(
        (token) =>
          token.line === 1 && token.text.includes('services') && sqlTypes.has(token.type),
      ),
    ).toEqual([]);
    expect(lineTokens(1).filter((token) => sqlTypes.has(token.type))).toEqual([]);
    expect(
      lineTokens(2).some(
        (token) => token.type === 'keyword' && token.text.toLowerCase() === 'distinct',
      ),
    ).toBe(true);
    expect(
      lineTokens(3).some(
        (token) => token.type === 'keyword' && token.text.toLowerCase() === 'from',
      ),
    ).toBe(false);
    expect(lineTokens(3).filter((token) => sqlTypes.has(token.type))).toEqual([]);
  });

  it('applies project rules with files/dialect/disable and settings.sql include/exclude', () => {
    const { dir, ws } = setupProject(
      {
        'main.p': '@main[]\n^CSL.query{INSERT IGNORE INTO t VALUES (1)}\n',
        'mysql.p': '@main[]\n^CSL.exec{INSERT IGNORE INTO t VALUES (1)}\n',
        'ignored.p': '@main[]\n^CSL.query{INSERT IGNORE INTO t}\n',
      },
      {
        schemaVersion: 1,
        sqlRules: [
          {
            id: 'project.csl',
            files: ['main.p'],
            match: {
              kind: 'call',
              receiver: { kind: 'object', identifiers: ['CSL'] },
              methods: ['query'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3', dialect: 'ansi' },
            confidence: 'exact',
          },
          {
            id: 'project.csl-mysql',
            files: ['mysql.p'],
            match: {
              kind: 'call',
              receiver: { kind: 'object', identifiers: ['CSL'] },
              methods: ['exec'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3', dialect: 'mysql' },
            confidence: 'exact',
          },
        ],
        settings: {
          sql: { defaultDialect: 'any', heuristic: { enabled: false }, include: [], exclude: ['ignored.p'] },
        },
      },
    );
    const mainTokens = tokensFor(ws, path.join(dir, 'main.p'));
    const mainKeywords = mainTokens.filter((t) => t.type === 'keyword').map((t) => t.text.toLowerCase());
    expect(mainKeywords).toEqual(expect.arrayContaining(['insert', 'into', 'values']));
    expect(mainKeywords).not.toContain('ignore');
    const mysqlTokens = tokensFor(ws, path.join(dir, 'mysql.p'));
    const mysqlKeywords = mysqlTokens.filter((t) => t.type === 'keyword').map((t) => t.text.toLowerCase());
    expect(mysqlKeywords).toContain('ignore');
    const ignoredTokens = tokensFor(ws, path.join(dir, 'ignored.p'));
    expect(ignoredTokens.some((t) => t.type === 'keyword')).toBe(false);
  });

  it('matches SQL receiver kind class/object distinctly and applies identifiers/pattern to classes', () => {
    const { dir, ws } = setupProject(
      {
        'object.p':
          '@main[]\n^CSL:exec{SELECT 1}\n^obj.exec{SELECT 2}\n',
        'class.p':
          '@main[]\n^CSL:query{SELECT 1}\n^Other:query{SELECT 2}\n',
      },
      {
        schemaVersion: 1,
        sqlRules: [
          {
            id: 'project.obj',
            match: {
              kind: 'call',
              receiver: { kind: 'object' },
              methods: ['exec'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3' },
          },
          {
            id: 'project.class',
            match: {
              kind: 'call',
              receiver: { kind: 'class', identifiers: ['CSL'], pattern: '^CSL$', excludePattern: '^Other$' },
              methods: ['query'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3' },
          },
        ],
        settings: { sql: { defaultDialect: 'any', heuristic: { enabled: false } } },
      },
    );
    const objectTokens = tokensFor(ws, path.join(dir, 'object.p'));
    expect(objectTokens.filter((t) => t.line === 1 && t.type === 'keyword')).toEqual([]);
    expect(objectTokens.filter((t) => t.line === 2 && t.type === 'keyword').map((t) => t.text.toLowerCase())).toContain('select');
    const classTokens = tokensFor(ws, path.join(dir, 'class.p'));
    expect(classTokens.filter((t) => t.line === 1 && t.type === 'keyword').map((t) => t.text.toLowerCase())).toContain('select');
    expect(classTokens.filter((t) => t.line === 2 && t.type === 'keyword')).toEqual([]);
  });

  it('does not tokenize quoted SQL identifiers including MSSQL brackets', () => {
    const { dir, ws } = setupProject({
      'main.p':
        '@main[]\n^void:sql{SELECT [select], "update", `delete` FROM [from_table]}\n',
    });
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));
    const keywords = tokens
      .filter((t) => t.type === 'keyword')
      .map((t) => t.text.toLowerCase());
    expect(keywords).toEqual(['select', 'from']);
    expect(tokens.some((t) => t.text === '[select]')).toBe(false);
    expect(tokens.some((t) => t.text === '[from_table]')).toBe(false);
  });

  it('applies disabled tombstones per rule id only', () => {
    const { dir, ws } = setupProject(
      {
        'main.p':
          '@main[]\n^oSql.sql[table]{SELECT 2}\n^ct.all[$.orderBy{title asc}]\n',
      },
      {
        schemaVersion: 1,
        sqlRules: [
          {
            id: 'parser-ru.sql-library',
            disabled: true,
            match: {
              kind: 'call',
              receiver: { kind: 'any' },
              methods: ['void', 'int', 'double', 'string', 'table', 'hash', 'file'],
              callSyntax: ['method'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3' },
          },
          {
            id: 'pf2.sql-orm-options',
            disabled: true,
            match: {
              kind: 'call',
              receiver: { kind: 'any' },
              methods: ['void'],
              callSyntax: ['method'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3' },
          },
        ],
        settings: { sql: { defaultDialect: 'any', heuristic: { enabled: false } } },
      },
    );
    const snapshot = ws.getProjects()[0].getSnapshot();
    expect(snapshot.sqlRuleById.get('parser-ru.sql-library')?.disabled).toBe(true);
    expect(snapshot.sqlRuleById.get('parser-ru.sql-library-legacy')?.disabled).toBeUndefined();
    expect(snapshot.sqlRuleById.get('pf2.sql-orm-options')?.disabled).toBe(true);
    expect(snapshot.sqlRuleById.get('pf2.sql-orm-options-string')?.disabled).toBeUndefined();
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));
    const keywords = tokens.filter((t) => t.type === 'keyword').map((t) => t.text.toLowerCase());
    // Отдельный id остаётся активным; отключённое базовое ORM-правило неактивно.
    expect(keywords).toContain('select');
    expect(keywords).not.toContain('asc');
  });

  it('supports disabling builtin rules via tombstones in overlays', () => {
    const { dir, ws } = setupProject(
      { 'main.p': '@main[]\n^void:sql{SELECT 1}\n' },
      {
        schemaVersion: 1,
        sqlRules: [
          {
            id: 'parser3.builtin.sql',
            disabled: true,
            match: {
              kind: 'call',
              receiver: {
                kind: 'class',
                classes: ['void', 'int', 'double', 'string', 'hash', 'array', 'table', 'file'],
              },
              methods: ['sql'],
              callSyntax: ['static', 'constructor'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3', multiStatement: true },
          },
        ],
        settings: { sql: { defaultDialect: 'any', heuristic: { enabled: false } } },
      },
    );
    const tokens = tokensFor(ws, path.join(dir, 'main.p'));
    const line1 = tokens.filter((t) => t.line === 1 && t.type === 'keyword');
    expect(line1).toEqual([]);
  });
});
