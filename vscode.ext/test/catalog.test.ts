import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CatalogManager,
  generateBuiltinSource,
  loadCatalog,
  mergeLayers,
  validateCatalog,
  validateLayer,
} from '@parser3-apus/catalog';

const root = path.resolve(__dirname, '..');
const tmpDirs: string[] = [];
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-catalog-'));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const userCatalogDir = (): string => path.join(root, 'packages', 'catalog', 'src');

describe('catalog schema and validation', () => {
  it('generates a valid builtin catalog with expected classes and presets', () => {
    const builtin = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin.json'), 'utf8'));
    expect(validateLayer(builtin).ok).toBe(true);
    const crypto = builtin.classes.find((c: { name: string }) => c.name === 'apus/crypto');
    const cryptoMethodNames = crypto.methods.map((m: { name: string }) => m.name);
    for (const oldName of [
      'aes-encrypt',
      'aes-decrypt',
      'aes-genkey',
      'genpassword',
      'argon2id-crypt',
      'argon2id-verify',
      'openssl-version',
      'p3c-info',
    ]) {
      expect(cryptoMethodNames).not.toContain(oldName);
    }
    expect(crypto.methods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'aesEncrypt', callSyntax: 'static', arity: { min: 2, max: 3 } }),
        expect.objectContaining({ name: 'aesGenKey', callSyntax: 'static', arity: { min: 0, max: 1 } }),
        expect.objectContaining({ name: 'p3cInfo', callSyntax: 'static', arity: { min: 1, max: 1 } }),
      ]),
    );
    const legacy = builtin.classes.find((c: { name: string }) => c.name === 'apus/legacy');
    expect(legacy.methods.map((m: { name: string }) => m.name)).toEqual(
      expect.arrayContaining(['pgAESEncrypt', 'pgAESDecrypt', 'pg-aes-encrypt', 'pg-aes-decrypt']),
    );
    expect(legacy.methods.length).toBe(4);
    const intClass = builtin.classes.find((c: { name: string }) => c.name === 'int');
    expect(intClass.methods.find((m: { name: string }) => m.name === '++')).toMatchObject({
      callSyntax: 'dynamic',
      arity: { min: 0, max: 0 },
    });
    expect(intClass.methods.find((m: { name: string }) => m.name === 'inc')).toMatchObject({
      arity: { min: 0, max: 1 },
    });
    const table = builtin.classes.find((c: { name: string }) => c.name === 'table');
    expect(table.methods.find((m: { name: string }) => m.name === 'set')).toMatchObject({
      aliasOf: 'create',
    });
    expect(builtin.classes.find((c: { name: string }) => c.name === 'MAIN').methods.find(
      (m: { name: string }) => m.name === 'rem',
    )).toMatchObject({ flags: ['withoutFrame'] });
    expect(builtin.classes.find((c: { name: string }) => c.name === 'void')).toMatchObject({ base: 'string' });
    expect(builtin.classes.find((c: { name: string }) => c.name === 'form')).toMatchObject({
      id: 'class.form',
      methods: [],
    });
    expect(builtin.sqlRules.map((r: { id: string }) => r.id)).toEqual(
      expect.arrayContaining([
        'parser3.builtin.sql',
        'parser-ru.sql-library',
        'pf2.sql-connection',
        'pf2.sql-orm-options',
        'pf2.sql-orm-options-string',
        'pf2.sql-orm-aggregate',
        'pf2.sql-orm-select',
        'pf2.sql-as-context',
        'parser3.apply-taint-sql',
        'pf2.sql-method-bodies',
      ]),
    );
    expect(builtin.settings.sql).toMatchObject({
      defaultDialect: 'any',
      heuristic: { enabled: true },
    });
    const meta = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin-meta.json'), 'utf8'));
    expect(meta.parser3Version).toBeTruthy();
    expect(meta.apusVersion).toBeTruthy();
  });

  it('generator is deterministic', () => {
    expect(generateBuiltinSource(path.resolve(root, '..'))).toBe(
      generateBuiltinSource(path.resolve(root, '..')),
    );
  });

  it('reports schema errors with JSON pointers and rejects unknown fields, duplicates and bad regex', () => {
    const unknown = validateLayer(
      { schemaVersion: 1, classes: [{ id: 'a', name: 'A', methods: [], extra: 1 }] },
      'file.json',
    );
    expect(unknown.ok).toBe(false);
    expect(unknown.errors[0].file).toBe('file.json');
    expect(unknown.errors[0].pointer).toBe('/classes/0/extra');

    const duplicate = validateLayer(
      {
        schemaVersion: 1,
        classes: [
          { id: 'same', name: 'A', methods: [] },
          { id: 'same', name: 'B', methods: [] },
        ],
      },
      'dup.json',
    );
    expect(duplicate.ok).toBe(false);
    expect(duplicate.errors[0].pointer).toBe('/classes/1/id');

    const badRegex = validateLayer(
      {
        schemaVersion: 1,
        sqlRules: [
          {
            id: 'r',
            match: {
              kind: 'call',
              receiver: { kind: 'object', pattern: '(' },
              methods: ['x'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3' },
          },
        ],
      },
      'regex.json',
    );
    expect(badRegex.ok).toBe(false);
    expect(badRegex.errors[0].pointer).toBe('/sqlRules/0/match/receiver/pattern');
    expect(badRegex.errors[0].message).toContain('invalid regex');

    const enabledRule = validateLayer(
      {
        schemaVersion: 1,
        sqlRules: [
          {
            id: 'r',
            enabled: true,
            match: {
              kind: 'call',
              receiver: { kind: 'any' },
              methods: ['x'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3' },
          },
        ],
      },
    );
    expect(enabledRule.ok).toBe(false);
  });

  it('supports main receivers, argument literal guards and SQL-like body guards', () => {
    const valid = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'r.main',
          match: {
            kind: 'call',
            receiver: { kind: 'main' },
            methods: ['apply-taint'],
            callSyntax: ['main'],
            body: {
              argumentIndex: 1,
              syntax: 'string',
              guard: { argumentIndex: 0, values: ['sql'] },
            },
          },
          sql: { mode: 'statement', interpolation: 'parser3' },
        },
        {
          id: 'r.select',
          match: {
            kind: 'call',
            receiver: { kind: 'any' },
            methods: ['select'],
            body: { argumentIndex: 0, syntax: 'square', requireSqlLike: true },
          },
          sql: { mode: 'expression', interpolation: 'parser3' },
        },
      ],
    });
    expect(valid.ok).toBe(true);

    const emptyGuard = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'r.bad',
          match: {
            kind: 'call',
            receiver: { kind: 'main' },
            methods: ['apply-taint'],
            body: {
              argumentIndex: 0,
              syntax: 'string',
              guard: { argumentIndex: 0, values: [] },
            },
          },
          sql: { mode: 'statement', interpolation: 'parser3' },
        },
      ],
    });
    expect(emptyGuard.ok).toBe(false);
    expect(emptyGuard.errors[0].pointer).toContain('/match/body/guard/values');

    const unknownGuardField = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'r.bad-extra',
          match: {
            kind: 'call',
            receiver: { kind: 'any' },
            methods: ['x'],
            body: {
              argumentIndex: 0,
              syntax: 'code-block',
              guard: { argumentIndex: 0, values: ['x'], extra: true },
            },
          },
          sql: { mode: 'statement', interpolation: 'parser3' },
        },
      ],
    });
    expect(unknownGuardField.ok).toBe(false);
    expect(unknownGuardField.errors[0].pointer).toContain('/match/body/guard');
  });

  it('supports method-body rules with methods/namePattern validation', () => {
    const valid = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'mb.methods',
          match: { kind: 'method-body', methods: ['_allJoin'] },
          sql: { mode: 'expression', interpolation: 'parser3' },
        },
        {
          id: 'mb.pattern',
          match: { kind: 'method-body', namePattern: '^_all[A-Z]\\w*$' },
          sql: { mode: 'expression', interpolation: 'parser3' },
        },
      ],
    });
    expect(valid.ok).toBe(true);

    const missingMatcher = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'mb.empty',
          match: { kind: 'method-body' },
          sql: { mode: 'expression', interpolation: 'parser3' },
        },
      ],
    });
    expect(missingMatcher.ok).toBe(false);
    expect(missingMatcher.errors[0].pointer).toBe('/sqlRules/0/match');

    const badRegex = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'mb.bad-regex',
          match: { kind: 'method-body', namePattern: '(' },
          sql: { mode: 'expression', interpolation: 'parser3' },
        },
      ],
    });
    expect(badRegex.ok).toBe(false);
    expect(badRegex.errors[0].pointer).toBe('/sqlRules/0/match/namePattern');
    expect(badRegex.errors[0].message).toContain('invalid regex');
  });

  it('builtin presets include square PF2 ORM options and guarded apply-taint/asContext rules', () => {
    const builtin = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin.json'), 'utf8'));
    const byId = new Map<string, any>(builtin.sqlRules.map((r: any) => [r.id, r]));
    expect(byId.get('pf2.sql-orm-options').match.valueSyntax).toEqual([
      'code-block',
      'string',
    ]);
    expect(byId.get('pf2.sql-orm-options').match.callMethods).toEqual(
      expect.arrayContaining(['aggregateSQL', 'allSQL']),
    );
    expect(byId.get('pf2.sql-orm-aggregate').match).toMatchObject({
      kind: 'call',
      methods: ['aggregate', 'aggregateSQL'],
      body: { argumentIndex: 0, syntax: 'square' },
    });
    expect(byId.get('pf2.sql-orm-select').match).toMatchObject({
      kind: 'call',
      methods: ['select'],
      body: { argumentIndex: 0, syntax: 'square', requireSqlLike: true },
    });
    expect(byId.get('pf2.sql-as-context').match).toMatchObject({
      kind: 'call',
      receiver: { kind: 'object', identifiers: ['self'] },
      methods: ['asContext'],
      body: {
        argumentIndex: 1,
        syntax: 'code-block',
        guard: { argumentIndex: 0, values: ['where', 'update', 'group', 'select'] },
      },
    });
    expect(byId.get('parser3.apply-taint-sql').match).toMatchObject({
      kind: 'call',
      receiver: { kind: 'main' },
      methods: ['apply-taint'],
      body: {
        argumentIndex: 1,
        syntax: 'square',
        guard: { argumentIndex: 0, values: ['sql'] },
      },
    });
    const methodBodies = byId.get('pf2.sql-method-bodies').match;
    expect(methodBodies.kind).toBe('method-body');
    const pattern = new RegExp(methodBodies.namePattern);
    expect(pattern.test('_allJoin')).toBe(true);
    expect(pattern.test('_allWhere')).toBe(true);
    expect(pattern.test('joinHousesModel')).toBe(true);
    expect(pattern.test('_selectExpression')).toBe(true);
    expect(pattern.test('updateStatement')).toBe(true);
    expect(pattern.test('create')).toBe(false);
    expect(methodBodies.resultVariables).toEqual(['result', 'lQuery']);
  });
});

describe('catalog merging', () => {
  it('merges builtin < user < project with origins, replacements, tombstones and field overrides', () => {
    const snapshot = mergeLayers([
      {
        origin: 'builtin',
        layer: {
          schemaVersion: 1,
          classes: [
            { id: 'class.apus/crypto', name: 'apus/crypto', methods: [{ name: 'aesGenKey', callSyntax: 'static' }] },
            { id: 'class.hash', name: 'hash', base: 'base', methods: [{ name: 'create', callSyntax: 'dynamic' }] },
          ],
          sqlRules: [
            {
              id: 'parser3.builtin.sql',
              match: {
                kind: 'call',
                receiver: { kind: 'class', classes: ['void'] },
                methods: ['sql'],
                body: { argumentIndex: 0, syntax: 'code-block' },
              },
              sql: { mode: 'statement', interpolation: 'parser3' },
            },
            {
              id: 'pf2.sql-connection',
              match: {
                kind: 'call',
                receiver: { kind: 'any' },
                methods: ['void'],
                body: { argumentIndex: 0, syntax: 'code-block' },
              },
              sql: { mode: 'statement', interpolation: 'parser3' },
            },
          ],
          settings: { sql: { defaultDialect: 'any', heuristic: { enabled: true }, include: [], exclude: [] } },
          project: { classPathRoots: [], include: [], exclude: [] },
        },
      },
      {
        origin: 'user',
        layer: {
          schemaVersion: 1,
          classes: [
            { id: 'class.hash', name: 'hash', methods: [{ name: 'my', callSyntax: 'any' }] },
            { id: 'user.other', name: 'Other', methods: [] },
            { id: 'class.apus/crypto', name: 'apus/crypto', disabled: true, methods: [] },
          ],
          sqlRules: [
            {
              id: 'pf2.sql-connection',
              disabled: true,
              match: {
                kind: 'call',
                receiver: { kind: 'any' },
                methods: ['void'],
                body: { argumentIndex: 0, syntax: 'code-block' },
              },
              sql: { mode: 'statement', interpolation: 'parser3' },
            },
          ],
          settings: { sql: { heuristic: { enabled: false } } },
        },
      },
      {
        origin: 'project',
        layer: {
          schemaVersion: 1,
          sqlRules: [
            {
              id: 'project.csl',
              match: {
                kind: 'call',
                receiver: { kind: 'object', identifiers: ['CSL'] },
                methods: ['query'],
                body: { argumentIndex: 0, syntax: 'code-block' },
              },
              sql: { mode: 'statement', interpolation: 'parser3' },
            },
          ],
          settings: { sql: { defaultDialect: 'postgres', include: ['*.p'] } },
          project: { documentRoot: 'site', classPathRoots: ['/../vendor'], include: ['**/*.p'], exclude: ['vendor/**'] },
        },
      },
    ]);
    // Запись класса с disabled действует как tombstone и убирается из активных поисков.
    expect(snapshot.classByName.get('apus/crypto')).toBeUndefined();
    expect(snapshot.classById.get('class.apus/crypto')).toMatchObject({ disabled: true, origin: 'user' });
    const hash = snapshot.classByName.get('hash')!;
    expect(hash.origin).toBe('user');
    // Замена полная, без глубокого слияния.
    expect(hash.methods.map((m) => m.name)).toEqual(['my']);
    expect(snapshot.sqlRuleById.get('parser3.builtin.sql')!.origin).toBe('builtin');
    expect(snapshot.sqlRuleById.get('pf2.sql-connection')).toMatchObject({ disabled: true, origin: 'user' });
    expect(snapshot.settings.sql.defaultDialect).toBe('postgres');
    expect(snapshot.settings.sql.heuristic.enabled).toBe(false);
    expect(snapshot.settings.sql.include).toEqual(['*.p']);
    expect(snapshot.project.documentRoot).toBe('site');
    expect(snapshot.project.classPathRoots).toEqual(['/../vendor']);
    expect(snapshot.project.include).toEqual(['**/*.p']);
  });

  it('accepts project.useGitignore with default true and overrides per layer', () => {
    const valid = validateLayer({ schemaVersion: 1, project: { useGitignore: false } });
    expect(valid.ok).toBe(true);
    expect(valid.value?.project?.useGitignore).toBe(false);
    const invalid = validateLayer({ schemaVersion: 1, project: { useGitignore: 'no' } });
    expect(invalid.ok).toBe(false);
    expect(invalid.errors[0].pointer).toBe('/project/useGitignore');
    const defaults = mergeLayers([{ origin: 'builtin', layer: { schemaVersion: 1 } }]);
    expect(defaults.project.useGitignore).toBe(true);
    const overridden = mergeLayers([
      { origin: 'builtin', layer: { schemaVersion: 1, project: { useGitignore: true } } },
      { origin: 'user', layer: { schemaVersion: 1, project: { useGitignore: false } } },
    ]);
    expect(overridden.project.useGitignore).toBe(false);
  });

  it('treats disabled as a per-id tombstone without prefix cascading', () => {
    const rule = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      match: {
        kind: 'call' as const,
        receiver: { kind: 'any' as const },
        methods: ['sql'],
        body: { argumentIndex: 0, syntax: 'code-block' as const },
      },
      sql: { mode: 'statement' as const, interpolation: 'parser3' as const },
      ...extra,
    });
    const snapshot = mergeLayers([
      {
        origin: 'builtin',
        layer: {
          schemaVersion: 1,
          sqlRules: [
            rule('preset.base'),
            rule('preset.base-aux'),
            rule('preset.keep'),
            rule('preset.keep-aux'),
          ],
        },
      },
      {
        origin: 'user',
        layer: {
          schemaVersion: 1,
          sqlRules: [rule('preset.base', { disabled: true })],
        },
      },
      {
        origin: 'project',
        layer: {
          schemaVersion: 1,
          sqlRules: [
            rule('project.foo', { disabled: true }),
            rule('project.foo-extra'),
            rule('preset.keep', { disabled: true }),
            rule('preset.keep-aux', { disabled: false }),
          ],
        },
      },
    ]);
    expect(snapshot.sqlRuleById.get('preset.base')?.disabled).toBe(true);
    // Отдельные id никогда не меняются при отключении другого id.
    expect(snapshot.sqlRuleById.get('preset.base-aux')?.disabled).toBeUndefined();
    expect(snapshot.sqlRuleById.get('preset.keep')?.disabled).toBe(true);
    expect(snapshot.sqlRuleById.get('preset.keep-aux')?.disabled).toBe(false);
    expect(snapshot.sqlRuleById.get('preset.keep-aux')?.origin).toBe('project');
    expect(snapshot.sqlRuleById.get('project.foo')?.disabled).toBe(true);
    expect(snapshot.sqlRuleById.get('project.foo-extra')?.disabled).toBeUndefined();
  });

  it('preserves and freezes call guards and requireSqlLike during merge', () => {
    const snapshot = mergeLayers([
      {
        origin: 'builtin',
        layer: {
          schemaVersion: 1,
          sqlRules: [
            {
              id: 'r.guard',
              match: {
                kind: 'call',
                receiver: { kind: 'main' },
                methods: ['apply-taint'],
                body: {
                  argumentIndex: 1,
                  syntax: 'square',
                  guard: { argumentIndex: 0, values: ['sql'] },
                },
              },
              sql: { mode: 'statement', interpolation: 'parser3' },
            },
            {
              id: 'r.select',
              match: {
                kind: 'call',
                receiver: { kind: 'any' },
                methods: ['select'],
                body: { argumentIndex: 0, syntax: 'square', requireSqlLike: true },
              },
              sql: { mode: 'expression', interpolation: 'parser3' },
            },
            {
              id: 'r.method-body',
              match: {
                kind: 'method-body',
                methods: ['_allJoin'],
                resultVariables: ['result'],
              },
              sql: { mode: 'expression', interpolation: 'parser3' },
            },
          ],
        },
      },
    ]);
    const guardRule = snapshot.sqlRuleById.get('r.guard')!;
    expect(guardRule.match.kind).toBe('call');
    if (guardRule.match.kind !== 'call') throw new Error('unexpected match kind');
    expect(guardRule.match.body.guard?.values).toEqual(['sql']);
    expect(Object.isFrozen(guardRule.match.body.guard)).toBe(true);
    expect(Object.isFrozen(guardRule.match.body.guard?.values)).toBe(true);
    expect(guardRule.match.body.syntax).toBe('square');
    const selectRule = snapshot.sqlRuleById.get('r.select')!;
    expect(selectRule.match.kind).toBe('call');
    if (selectRule.match.kind !== 'call') throw new Error('unexpected match kind');
    expect(selectRule.match.body.requireSqlLike).toBe(true);
    const methodBodyRule = snapshot.sqlRuleById.get('r.method-body')!;
    expect(methodBodyRule.match.kind).toBe('method-body');
    if (methodBodyRule.match.kind !== 'method-body') throw new Error('unexpected match kind');
    expect(methodBodyRule.match.methods).toEqual(['_allJoin']);
    expect(methodBodyRule.match.resultVariables).toEqual(['result']);
    expect(Object.isFrozen(methodBodyRule.match.methods)).toBe(true);
    expect(Object.isFrozen(methodBodyRule.match.resultVariables)).toBe(true);
  });

  it('rejects invalid overlay layer as a whole and keeps the last valid snapshot', async () => {
    const dir = tmpDir();
    const cfg = path.join(dir, 'cfg');
    const project = path.join(dir, 'project');
    fs.mkdirSync(cfg, { recursive: true });
    fs.mkdirSync(path.join(project, '.parser3-apus'), { recursive: true });
    const userFile = path.join(cfg, 'catalog.json');
    fs.writeFileSync(
      userFile,
      JSON.stringify({
        schemaVersion: 1,
        classes: [{ id: 'user.good', name: 'Good', methods: [] }],
      }),
    );
    const manager = new CatalogManager({
      configDir: cfg,
      projectRoots: [project],
      watch: true,
      debounceMs: 20,
    });
    await new Promise((r) => setTimeout(r, 50));
    try {
      expect(manager.getSnapshot().classByName.get('Good')?.origin).toBe('user');
      const projectFile = path.join(project, '.parser3-apus', 'catalog.json');
      fs.writeFileSync(
        projectFile,
        JSON.stringify({
          schemaVersion: 1,
          classes: [{ id: 'project.bad', name: 'Bad', methods: [], unknown: true }],
        }),
      );
      await new Promise((r) => setTimeout(r, 100));
      manager.reload();
      expect(manager.getSnapshot().classByName.get('Bad')).toBeUndefined();
      expect(manager.getSnapshot().classByName.get('Good')).toBeDefined();
      expect(manager.getErrors().length).toBeGreaterThan(0);
      expect(manager.getErrors()[0].file).toBe(projectFile);
      expect(manager.getErrors()[0].pointer).toContain('/classes/0');
    } finally {
      manager.dispose();
    }
  });

  it('reloads catalog reactively through watcher and keeps old snapshot on invalid write', async () => {
    const dir = tmpDir();
    const cfg = path.join(dir, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    const userFile = path.join(cfg, 'catalog.json');
    fs.writeFileSync(userFile, JSON.stringify({ schemaVersion: 1, classes: [] }));
    const manager = new CatalogManager({ configDir: cfg, projectRoots: [], watch: true, debounceMs: 20 });
    await new Promise((r) => setTimeout(r, 50));
    try {
      const notifications: number[] = [];
      manager.subscribe((snapshot) => notifications.push(snapshot.classes.length));
      fs.writeFileSync(
        userFile,
        JSON.stringify({
          schemaVersion: 1,
          classes: [{ id: 'user.added', name: 'Added', methods: [] }],
        }),
      );
      for (let i = 0; i < 120 && !manager.getSnapshot().classByName.get('Added'); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(manager.getSnapshot().classByName.get('Added')).toBeDefined();
      expect(notifications.length).toBeGreaterThan(0);
      const before = manager.getSnapshot();
      fs.writeFileSync(userFile, '{ not json');
      await new Promise((r) => setTimeout(r, 250));
      expect(manager.getSnapshot()).toBe(before);
      expect(manager.getErrors().length).toBeGreaterThan(0);
    } finally {
      manager.dispose();
    }
  });

  it('isolates project catalog layers per workspace root in multi-root mode', () => {
    const parent = tmpDir();
    const rootA = path.join(parent, 'rootA');
    const rootB = path.join(parent, 'rootB');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(rootA, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(path.join(rootB, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(
      path.join(rootA, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        classes: [{ id: 'project.a', name: 'OnlyA', methods: [] }],
        settings: { sql: { defaultDialect: 'postgres', heuristic: { enabled: true }, include: [], exclude: [] } },
        project: { documentRoot: 'a-site', classPathRoots: [], include: [], exclude: [] },
      }),
    );
    fs.writeFileSync(
      path.join(rootB, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        classes: [{ id: 'project.b', name: 'OnlyB', methods: [] }],
        settings: { sql: { defaultDialect: 'mysql', heuristic: { enabled: false }, include: [], exclude: [] } },
        project: { documentRoot: 'b-site', classPathRoots: [], include: [], exclude: [] },
      }),
    );
    const manager = new CatalogManager({ configDir: cfg, projectRoots: [rootA, rootB], watch: false });
    try {
      const snapA = manager.getSnapshotForRoot(rootA);
      const snapB = manager.getSnapshotForRoot(rootB);
      expect(snapA.classByName.get('OnlyA')?.origin).toBe('project');
      expect(snapA.classByName.get('OnlyB')).toBeUndefined();
      expect(snapB.classByName.get('OnlyB')?.origin).toBe('project');
      expect(snapB.classByName.get('OnlyA')).toBeUndefined();
      expect(snapA.settings.sql.defaultDialect).toBe('postgres');
      expect(snapB.settings.sql.defaultDialect).toBe('mysql');
      expect(snapA.settings.sql.heuristic.enabled).toBe(true);
      expect(snapB.settings.sql.heuristic.enabled).toBe(false);
      expect(snapA.project.documentRoot).toBe('a-site');
      expect(snapB.project.documentRoot).toBe('b-site');
    } finally {
      manager.dispose();
    }
  });

  it('loads user and project layers from real paths and reports validateCatalog output', () => {
    const dir = tmpDir();
    const cfg = path.join(dir, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(
      path.join(cfg, 'catalog.json'),
      JSON.stringify({ schemaVersion: 1, classes: [{ id: 'u', name: 'UserClass', methods: [] }] }),
    );
    const project = path.join(dir, 'proj');
    fs.mkdirSync(path.join(project, '.parser3-apus'), { recursive: true });
    fs.writeFileSync(
      path.join(project, '.parser3-apus', 'catalog.json'),
      JSON.stringify({ schemaVersion: 1, classes: [{ id: 'p', name: 'ProjectClass', methods: [] }] }),
    );
    const loaded = loadCatalog({ configDir: cfg, projectRoots: [project] });
    expect(loaded.errors).toEqual([]);
    expect(loaded.snapshot.classByName.get('UserClass')?.origin).toBe('user');
    expect(loaded.snapshot.classByName.get('ProjectClass')?.origin).toBe('project');
    const ok = validateCatalog({ configDir: cfg, projectRoots: [project] });
    expect(ok.ok).toBe(true);
    expect(ok.text).toContain('Catalog OK');
  });
});

describe('CLI', () => {
  it('validate-catalog reports success and failure with exit codes', () => {
    const cli = path.join(root, 'packages', 'server', 'dist', 'parser3-apus-lsp.js');
    const version = cp.spawnSync(process.execPath, [cli, '--version'], { encoding: 'utf8' });
    expect(version.status).toBe(0);
    const serverPkg = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'server', 'package.json'), 'utf8'),
    ) as { version: string };
    expect(version.stdout.trim()).toBe(serverPkg.version);

    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    const good = cp.spawnSync(
      process.execPath,
      [cli, 'validate-catalog', '--workspace', dir],
      { encoding: 'utf8' },
    );
    expect(good.status).toBe(0);
    expect(good.stdout).toContain('Catalog OK');
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({ schemaVersion: 1, classes: [{ id: 'x', name: 'X', methods: [], extra: true }] }),
    );
    const bad = cp.spawnSync(
      process.execPath,
      [cli, 'validate-catalog', '--workspace', dir],
      { encoding: 'utf8' },
    );
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain('catalog.json');
    expect(bad.stdout).toContain('/classes/0/extra');
  });
});
