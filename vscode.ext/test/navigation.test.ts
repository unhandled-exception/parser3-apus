import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { offsetToPosition, parse, positionToOffset } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import { SymbolKind, type Location } from 'vscode-languageserver/node';
import {
  WorkspaceManager,
  getDefinition,
  getDocumentLinks,
  getHover,
  getReferences,
  getRenameEdits,
  getWorkspaceSymbols,
} from '../packages/server/src';

const root = path.resolve(__dirname, '..');
const fixtureRoot = path.join(root, 'fixtures', 'navigation');
const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-nav-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function copyDir(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function setup(name: string): { dir: string; cfg: string } {
  const dir = tmpDir();
  copyDir(path.join(fixtureRoot, name), dir);
  const cfg = tmpDir();
  return { dir, cfg };
}

function openWorkspace(dir: string, cfg: string): WorkspaceManager {
  const result = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(result.errors).toEqual([]);
  return new WorkspaceManager([dir], result.snapshot);
}

function workspaceRequiresReload(ws: WorkspaceManager, file: string): boolean {
  return ws.requiresFullReloadForPath(file);
}

function uriOf(file: string): string {
  return pathToFileURL(fs.realpathSync(file)).href;
}

function posOf(file: string, needle: string, occurrence = 0, delta = 0) {
  const text = fs.readFileSync(file, 'utf8');
  let index = -1;
  for (let i = 0; i <= occurrence; i++) {
    index = text.indexOf(needle, index + 1);
    if (index < 0) throw new Error(`needle not found: ${needle}`);
  }
  return offsetToPosition(text, index + delta);
}

function def(ws: WorkspaceManager, file: string, needle: string, occurrence = 0, delta = 0) {
  return getDefinition(ws, uriOf(file), posOf(file, needle, occurrence, delta));
}

function refs(ws: WorkspaceManager, file: string, needle: string, occurrence = 0, delta = 0) {
  return getReferences(ws, uriOf(file), posOf(file, needle, occurrence, delta), true);
}

function hoverText(ws: WorkspaceManager, file: string, needle: string, occurrence = 0, delta = 0) {
  const hover = getHover(ws, uriOf(file), posOf(file, needle, occurrence, delta));
  if (!hover) return undefined;
  return typeof hover.contents === 'string' ? hover.contents : hover.contents.value;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const UNSUPPORTED_ROUTE_TARGETS = [
  ';call::someHandler',
  ';call->someHandler',
  ';render::views/base.pt',
  ';redirect::/elsewhere',
  ';render->views/base.pt',
  ';redirect->/elsewhere',
  ';$.call[handler]',
  ';$.render[views/base.pt]',
  ';$.redirect[/elsewhere]',
  ';docs/$name',
  ';$(docs/notifications)',
  ';$[docs/notifications]',
  ';parts/*rest',
  ';parts/:period',
  ';"docs/notifications"',
  ';docs/notifications + extra',
];

describe('navigation', () => {
  it('F1: @USE resolves relative to the directive file and classes/methods are global', () => {
    const { dir, cfg } = setup('f1');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'page.p');
    const used = path.join(dir, 'sub', 'used.p');
    const child = path.join(dir, 'sub', 'deep', 'child.p');

    expect(def(ws, page, 'sub/used.p', 0, 2)[0].uri).toBe(uriOf(used));
    expect(def(ws, used, 'deep/child.p', 0, 2)[0].uri).toBe(uriOf(child));
    const classDefs = def(ws, page, 'Child', 0, 1);
    expect(classDefs).toHaveLength(1);
    expect(classDefs[0].uri).toBe(uriOf(child));
    expect(classDefs[0].range.start).toEqual({ line: 1, character: 0 });
    const methodDef = def(ws, page, 'show', 0, 1);
    expect(methodDef[0].uri).toBe(uriOf(child));
    expect(methodDef[0].range.start.line).toBe(2);
  });

  it('F2: CLASS_PATH is searched bottom-up from auto.p literals', () => {
    const { dir, cfg } = setup('f2');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'page.p');
    const cp2foo = path.join(dir, 'cp2', 'foo.p');
    expect(ws.getProjects()[0].getEdges().map((e) => e.targetPath)).toEqual([cp2foo]);
    expect(def(ws, page, 'foo.p', 0, 1)[0].uri).toBe(uriOf(cp2foo));
    const classDef = def(ws, page, 'foo', 1, 1);
    expect(classDef.map((d) => d.uri)).toEqual(
      expect.arrayContaining([uriOf(cp2foo), uriOf(path.join(dir, 'cp1', 'foo.p'))]),
    );
    // Перестановка строк CLASS_PATH меняет порядок разрешения.
    const auto = path.join(dir, 'auto.p');
    fs.writeFileSync(
      auto,
      '@auto[]\n$CLASS_PATH[^table::create{path\n/cp2\n/cp1}]\n',
    );
    const ws2 = openWorkspace(dir, cfg);
    const cp1foo = path.join(dir, 'cp1', 'foo.p');
    expect(ws2.getProjects()[0].getEdges().map((e) => e.targetPath)).toEqual([cp1foo]);
  });

  it('extracts CLASS_PATH from auto.p @USE config files and nested auto.p chain', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'cp1'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'cp2'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'auto.p'),
      '@auto[]\n^use[config/classpath.p]\n',
    );
    fs.writeFileSync(
      path.join(dir, 'config', 'classpath.p'),
      '@conf[filespec]\n$CLASS_PATH[/cp1]\n',
    );
    fs.writeFileSync(
      path.join(dir, 'sub', 'auto.p'),
      '@auto[filespec]\n$CLASS_PATH[^table::create{path\n/cp1\n/cp2}]\n',
    );
    fs.writeFileSync(path.join(dir, 'cp1', 'foo.p'), '@CLASS\nfoo\n@fromCp1[]\n');
    fs.writeFileSync(path.join(dir, 'cp2', 'foo.p'), '@CLASS\nfoo\n@fromCp2[]\n');
    fs.writeFileSync(
      path.join(dir, 'sub', 'page.p'),
      '@USE\nfoo.p\n@main[]\n^foo:fromCp2[]\n',
    );
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'sub', 'page.p');
    const cp2 = path.join(dir, 'cp2', 'foo.p');
    expect(ws.getProjects()[0].getEdges().map((e) => e.targetPath)).toContain(cp2);
    expect(def(ws, page, 'foo.p', 0, 1)[0].uri).toBe(uriOf(cp2));
  });

  it('collects literal CLASS_PATH mutations from any project file and resolves relative bases', () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        project: { documentRoot: 'site', include: [], exclude: [] },
      }),
    );
    for (const sub of ['admin', 'pages', 'other', 'cond', 'method', 'square']) {
      fs.mkdirSync(path.join(dir, 'site', sub), { recursive: true });
    }
    for (const sub of ['local', 'pf2/lib']) {
      fs.mkdirSync(path.join(dir, 'vendor', sub), { recursive: true });
    }
    const manage = path.join(dir, 'site', 'admin', 'manage.p');
    fs.writeFileSync(
      manage,
      [
        '@main[]',
        '  ^CLASS_PATH.append{./}',
        '  ^CLASS_PATH.append{/../vendor/}',
        '  ^if(true){',
        '    ^CLASS_PATH.append{../cond}',
        '  }',
        '  ^CLASS_PATH.append[../square]',
        '@attach[]',
        '  $CLASS_PATH[../method]',
        '',
      ].join('\n'),
    );
    const targets = {
      foo: path.join(dir, 'site', 'admin', 'foo.p'),
      bar: path.join(dir, 'vendor', 'pf2', 'lib', 'bar.p'),
      cond: path.join(dir, 'site', 'cond', 'cond.p'),
      method: path.join(dir, 'site', 'method', 'method.p'),
      square: path.join(dir, 'site', 'square', 'square.p'),
    };
    fs.writeFileSync(targets.foo, '@CLASS\nFooAdmin\n@show[]\n');
    fs.writeFileSync(targets.bar, '@CLASS\nBarVendor\n@show[]\n');
    fs.writeFileSync(targets.cond, '@CLASS\nCondMod\n@show[]\n');
    fs.writeFileSync(targets.method, '@CLASS\nMethodMod\n@show[]\n');
    fs.writeFileSync(targets.square, '@CLASS\nSquareMod\n@show[]\n');
    for (const [name, sub] of [
      ['foo', 'other'],
      ['cond', 'other'],
      ['method', 'other'],
      ['square', 'other'],
      ['bar', 'other'],
    ] as const) {
      fs.writeFileSync(
        path.join(dir, 'site', sub, `${name}.p`),
        `@CLASS\nOther${name}\n`,
      );
    }
    const page = path.join(dir, 'site', 'pages', 'page.p');
    fs.writeFileSync(
      page,
      [
        '@USE',
        'foo.p',
        '@USE',
        'pf2/lib/bar.p',
        '@USE',
        'cond.p',
        '@USE',
        'method.p',
        '@USE',
        'square.p',
        '@main[]',
        '^use[foo.p]',
        '^FooAdmin:show[]',
        '',
      ].join('\n'),
    );
    const ws = openWorkspace(dir, cfg);
    const project = ws.getProjects()[0];
    const expectedTargets = Object.values(targets).map((file) => fs.realpathSync(file));
    const edgeTargets = project.getEdges().map((edge) => edge.targetPath);
    expect(edgeTargets).toEqual(expect.arrayContaining(expectedTargets));
    const file = ws.findFileByUri(uriOf(page))!;
    const links = getDocumentLinks(file, project);
    for (const target of Object.values(targets)) {
      expect(links.some((link) => link.target === uriOf(target))).toBe(true);
    }
    expect(def(ws, page, 'foo.p', 0, 1)[0]?.uri).toBe(uriOf(targets.foo));
    expect(def(ws, page, 'pf2/lib/bar.p', 0, 1)[0]?.uri).toBe(uriOf(targets.bar));
    expect(def(ws, page, 'FooAdmin', 0, 1)[0]?.uri).toBe(uriOf(targets.foo));
  });

  it('collects $CLASS_PATH table and string literals from files in subdirectories', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'table'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'single'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'other'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'config', 'classpath.p'),
      [
        '@conf[filespec]',
        '$CLASS_PATH[^table::create{path',
        '../table',
        '}]',
        '$CLASS_PATH[../single]',
        '',
      ].join('\n'),
    );
    const tableTarget = path.join(dir, 'table', 'tbl.p');
    const singleTarget = path.join(dir, 'single', 'single.p');
    fs.writeFileSync(tableTarget, '@CLASS\nTableMod\n');
    fs.writeFileSync(singleTarget, '@CLASS\nSingleMod\n');
    fs.writeFileSync(path.join(dir, 'other', 'tbl.p'), '@CLASS\nOtherTable\n');
    fs.writeFileSync(path.join(dir, 'other', 'single.p'), '@CLASS\nOtherSingle\n');
    const page = path.join(dir, 'pages', 'page.p');
    fs.writeFileSync(page, '@USE\ntbl.p\n@USE\nsingle.p\n@main[]\n');
    const ws = openWorkspace(dir, cfg);
    const project = ws.getProjects()[0];
    const edgeTargets = project.getEdges().map((edge) => edge.targetPath);
    expect(edgeTargets).toEqual(
      expect.arrayContaining([fs.realpathSync(tableTarget), fs.realpathSync(singleTarget)]),
    );
    expect(def(ws, page, 'tbl.p', 0, 1)[0]?.uri).toBe(uriOf(tableTarget));
    expect(def(ws, page, 'single.p', 0, 1)[0]?.uri).toBe(uriOf(singleTarget));
  });

  it('keeps known literal paths while skipping suffix fallback for dynamic CLASS_PATH', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, 'known'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'other'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    const manage = path.join(dir, 'manage.p');
    fs.writeFileSync(
      manage,
      [
        '@main[]',
        '  ^CLASS_PATH.append{/known}',
        '  ^CLASS_PATH.append[$dyn]',
        '  $CLASS_PATH[^table::create{path',
        '/lib',
        '$dyn2}]',
        '',
      ].join('\n'),
    );
    const known = path.join(dir, 'known', 'known.p');
    const lib = path.join(dir, 'lib', 'libmod.p');
    const dynamicFile = path.join(dir, 'other', 'dynamic_only.p');
    fs.writeFileSync(known, '@CLASS\nKnownMod\n');
    fs.writeFileSync(lib, '@CLASS\nLibMod\n');
    fs.writeFileSync(dynamicFile, '@CLASS\nDynamicOnly\n');
    const page = path.join(dir, 'pages', 'page.p');
    fs.writeFileSync(
      page,
      '@USE\nknown.p\n@USE\nlibmod.p\n@USE\ndynamic_only.p\n@main[]\n',
    );
    const ws = openWorkspace(dir, cfg);
    const project = ws.getProjects()[0];
    const edgeTargets = project.getEdges().map((edge) => edge.targetPath);
    expect(edgeTargets).toEqual(
      expect.arrayContaining([fs.realpathSync(known), fs.realpathSync(lib)]),
    );
    expect(edgeTargets).not.toContain(fs.realpathSync(dynamicFile));
    const file = ws.findFileByUri(uriOf(page))!;
    const links = getDocumentLinks(file, project);
    expect(links.some((link) => link.target === uriOf(known))).toBe(true);
    expect(links.some((link) => link.target === uriOf(lib))).toBe(true);
    expect(links.some((link) => link.target === uriOf(dynamicFile))).toBe(false);
    expect(def(ws, page, 'dynamic_only.p', 0, 1)).toEqual([]);
    expect(workspaceRequiresReload(ws, manage)).toBe(true);
  });

  it('lets explicit classPathRoots replace automatically extracted CLASS_PATH paths', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'explicit'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'auto'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'other'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        project: {
          classPathRoots: ['/explicit'],
          include: [],
          exclude: [],
        },
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'manage.p'),
      '@main[]\n  ^CLASS_PATH.append{./auto}\n',
    );
    const explicit = path.join(dir, 'explicit', 'foo.p');
    fs.writeFileSync(explicit, '@CLASS\nExplicitFoo\n');
    fs.writeFileSync(path.join(dir, 'auto', 'bar.p'), '@CLASS\nAutoBar\n');
    fs.writeFileSync(path.join(dir, 'other', 'bar.p'), '@CLASS\nOtherBar\n');
    const page = path.join(dir, 'page.p');
    fs.writeFileSync(page, '@USE\nfoo.p\n@USE\nbar.p\n@main[]\n');
    const ws = openWorkspace(dir, cfg);
    const project = ws.getProjects()[0];
    const edgeTargets = project.getEdges().map((edge) => edge.targetPath);
    expect(edgeTargets).toEqual([fs.realpathSync(explicit)]);
    expect(edgeTargets).not.toContain(fs.realpathSync(path.join(dir, 'auto', 'bar.p')));
    expect(def(ws, page, 'foo.p', 0, 1)[0]?.uri).toBe(uriOf(explicit));
  });

  it('reindexes CLASS_PATH targets when a source literal mutation is edited', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, 'cp1'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'cp2'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    const manage = path.join(dir, 'manage.p');
    fs.writeFileSync(manage, '@main[]\n  ^CLASS_PATH.append{./cp1}\n');
    const cp1 = path.join(dir, 'cp1', 'foo.p');
    const cp2 = path.join(dir, 'cp2', 'foo.p');
    fs.writeFileSync(cp1, '@CLASS\nFooCp1\n');
    fs.writeFileSync(cp2, '@CLASS\nFooCp2\n');
    const page = path.join(dir, 'pages', 'page.p');
    fs.writeFileSync(page, '@USE\nfoo.p\n@main[]\n');
    const ws = openWorkspace(dir, cfg);
    const project = ws.getProjects()[0];
    expect(project.getEdges().map((edge) => edge.targetPath)).toContain(fs.realpathSync(cp1));
    expect(def(ws, page, 'foo.p', 0, 1)[0]?.uri).toBe(uriOf(cp1));
    expect(workspaceRequiresReload(ws, manage)).toBe(true);
    const edited = '@main[]\n  ^CLASS_PATH.append{./cp2}\n';
    ws.updateOpenDocument(uriOf(manage), edited, parse(edited, { file: manage }));
    expect(project.getEdges().map((edge) => edge.targetPath)).toContain(fs.realpathSync(cp2));
    expect(project.getEdges().map((edge) => edge.targetPath)).not.toContain(
      fs.realpathSync(cp1),
    );
    expect(def(ws, page, 'foo.p', 0, 1)[0]?.uri).toBe(uriOf(cp2));
  });

  it('F3: leading / resolves from documentRoot and file:// maps to a local file', () => {
    const { dir, cfg } = setup('f3');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'page.p');
    const bar = path.join(dir, 'lib', 'bar.p');
    expect(def(ws, page, '/lib/bar.p', 0, 2)[0].uri).toBe(uriOf(bar));

    const extra = path.join(dir, 'extra.p');
    fs.writeFileSync(extra, '@CLASS\nExtra\n');
    const filePage = path.join(dir, 'fileurl.p');
    const uri = pathToFileURL(extra).href;
    fs.writeFileSync(filePage, `@main[]\n^use[${uri}]\n`);
    const ws2 = openWorkspace(dir, cfg);
    const target = def(ws2, filePage, uri, 0, 2);
    expect(target[0]?.uri).toBe(uriOf(extra));
  });

  it('F4: auto.p chain methods are indexed deterministically', () => {
    const { dir, cfg } = setup('f4');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'sub', 'deep', 'page.p');
    const defs = def(ws, page, '^m', 0, 2);
    expect(defs.map((d) => d.uri)).toEqual([
      uriOf(path.join(dir, 'auto.p')),
      uriOf(path.join(dir, 'sub', 'auto.p')),
      uriOf(path.join(dir, 'sub', 'deep', 'auto.p')),
    ]);
  });

  it('F5: ^use uses the defining method file as origin or literal $.origin', () => {
    const { dir, cfg } = setup('f5');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'page.p');
    const mod = path.join(dir, 'sub', 'mod.p');
    const child = path.join(dir, 'sub', 'deep', 'child.p');
    const otherChild = path.join(dir, 'other', 'deep', 'child.p');

    expect(def(ws, page, 'moduse', 0, 1)[0].uri).toBe(uriOf(mod));
    expect(def(ws, mod, 'deep/child.p', 0, 1)[0].uri).toBe(uriOf(child));
    expect(def(ws, mod, 'deep/child.p', 1, 1)[0].uri).toBe(uriOf(otherChild));
  });

  it('F6: resolves literal/conditional ^use, ignores dynamic ^use, resolves ^include to @include', () => {
    const { dir, cfg } = setup('f6');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'page.p');
    const lit = path.join(dir, 'lib', 'literal.p');
    const cond = path.join(dir, 'lib', 'conditional.p');
    const helper = path.join(dir, 'helper.p');
    const edges = ws.getProjects()[0].getEdges().map((e) => e.targetPath);
    expect(edges).toEqual(expect.arrayContaining([uriTarget(lit), uriTarget(cond)]));
    expect(edges.some((e) => e.endsWith('dynamic.p'))).toBe(false);
    expect(def(ws, page, 'lib/literal.p', 0, 1)[0].uri).toBe(uriOf(lit));
    expect(def(ws, page, 'lib/conditional.p', 0, 1)[0].uri).toBe(uriOf(cond));
    const nameDef = def(ws, page, '$name', 0, 1);
    expect(nameDef).toHaveLength(1);
    expect(nameDef[0].range.start.line).toBe(4);
    const includeDef = def(ws, page, 'include', 0, 1);
    expect(includeDef.length).toBeGreaterThan(0);
    expect(includeDef[0].uri).toBe(uriOf(helper));
    // Сам путь ^include по умолчанию не является переходом к файлу.
    expect(def(ws, page, 'lib/inc.p', 0, 1)).toEqual([]);
  });

  it('F7: classes, methods, @BASE, partial/reopen and deterministic references', () => {
    const { dir, cfg } = setup('f7');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'page.p');
    const parent = path.join(dir, 'parent.p');
    const child = path.join(dir, 'child.p');
    const reopen = path.join(dir, 'reopen.p');
    const reopenChild = path.join(dir, 'reopen_child.p');
    const bare = path.join(dir, 'bare.p');

    expect(def(ws, page, 'Parent', 0, 1)[0].uri).toBe(uriOf(parent));
    expect(def(ws, page, 'val', 0, 1)[0].uri).toBe(uriOf(parent));
    expect(def(ws, page, 'val', 1, 1)[0].uri).toBe(uriOf(child));
    expect(def(ws, page, 'extra', 0, 1)[0].uri).toBe(uriOf(reopenChild));
    expect(def(ws, page, 'extra2', 0, 1)[0].uri).toBe(uriOf(reopen));
    expect(def(ws, parent, 'Child', 0, 1)[0].uri).toBe(uriOf(child));

    const childClassRefs = refs(ws, page, 'Child', 0, 1);
    expect(childClassRefs.map((l) => l.uri)).toEqual(
      expect.arrayContaining([uriOf(child), uriOf(reopenChild), uriOf(parent), uriOf(page)]),
    );
    const fooClassRefs = refs(ws, bare, 'Foo', 0, 2);
    expect(fooClassRefs.map((l) => l.uri)).toEqual(
      expect.arrayContaining([uriOf(bare), uriOf(reopen)]),
    );
    const valRefs = refs(ws, page, 'val', 1, 1);
    expect(valRefs.map((l) => l.uri)).toEqual(expect.arrayContaining([uriOf(child), uriOf(page)]));
  });

  it('F8/F9: html targets only indexed on literal reference; cycles are safe', () => {
    const { dir, cfg } = setup('f8');
    const unused = path.join(dir, 'unused.html');
    fs.writeFileSync(unused, '<b>unused</b>');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'page.p');
    const raw = path.join(dir, 'raw.html');
    expect(ws.findFileByUri(uriOf(raw))).toBeDefined();
    expect(ws.findFileByUri(uriOf(unused))).toBeUndefined();
    expect(def(ws, page, 'raw.html', 0, 1)[0].uri).toBe(uriOf(raw));

    const f9 = setup('f9');
    const ws9 = openWorkspace(f9.dir, f9.cfg);
    const p9 = path.join(f9.dir, 'page.p');
    const a = path.join(f9.dir, 'a.p');
    const b = path.join(f9.dir, 'b.p');
    expect(def(ws9, p9, 'a.p', 0, 1)[0].uri).toBe(uriOf(a));
    expect(def(ws9, b, 'a.p', 0, 1)[0].uri).toBe(uriOf(a));
    const refsA = refs(ws9, p9, 'a.p', 0, 1);
    expect(refsA).toHaveLength(3);
    expect(refsA.map((r) => r.uri)).toEqual([uriOf(b), uriOf(p9), uriOf(p9)]);
  });

  it('F10: external targets reachable through project CLASS_PATH are read-only and navigable', () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'site'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        project: {
          documentRoot: 'site',
          classPathRoots: ['/../../vendor'],
          include: [],
          exclude: [],
        },
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'site', 'page.p'),
      '@USE\npf2/lib/web/controllers.p\n@main[]\n^Controllers:show[]\n',
    );
    const vendor = path.join(parent, 'vendor', 'pf2', 'lib', 'web');
    fs.mkdirSync(vendor, { recursive: true });
    const controllers = path.join(vendor, 'controllers.p');
    fs.writeFileSync(controllers, '@CLASS\nControllers\n@show[]\n');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'site', 'page.p');
    const edge = ws.getProjects()[0].getEdges()[0];
    expect(edge?.targetPath).toBe(fs.realpathSync(controllers));
    expect(def(ws, page, 'pf2/lib/web/controllers.p', 0, 1)[0].uri).toBe(uriOf(controllers));
    expect(def(ws, page, 'Controllers', 0, 1)[0].uri).toBe(uriOf(controllers));
    expect(def(ws, page, 'show', 0, 1)[0].uri).toBe(uriOf(controllers));
  });

  it('does not resolve dynamic or overridden includes', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.writeFileSync(path.join(dir, 'target.p'), '@CLASS\nTarget\n@run[]\n');
    fs.writeFileSync(path.join(dir, 'auto.p'), '@use[filename]\n');
    fs.writeFileSync(
      path.join(dir, 'page.p'),
      '@USE\ntarget.p\n@main[]\n^use[target.p]\n^target:run[]\n',
    );
    const ws = openWorkspace(dir, cfg);
    expect(ws.getProjects()[0].getEdges()).toEqual([]);
    const page = path.join(dir, 'page.p');
    expect(def(ws, page, 'target.p', 0, 1)).toEqual([]);
    // Вызов по-прежнему ведёт к объявлению пользовательского метода @use.
    expect(def(ws, page, '^use', 0, 1)[0].uri).toBe(uriOf(path.join(dir, 'auto.p')));
  });

  it('tracks local variable types for constructors, literals and the options idiom', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.copyFileSync(path.join(fixtureRoot, 'types.p'), path.join(dir, 'types.p'));
    const ws = openWorkspace(dir, cfg);
    const project = ws.getProjects()[0];
    const file = ws.findFileByUri(uriOf(path.join(dir, 'types.p')))!;
    const expected: Record<string, [string | undefined, string | undefined, boolean]> = {
      contains: ['hash', 'contains', true],
      count: ['table', 'count', true],
      inc: ['int', 'inc', true],
      length: ['string', 'length', true],
      mul: [undefined, undefined, false],
    };
    for (const call of file.parse.symbols.calls) {
      const exp = expected[call.methodName];
      if (!exp) continue;
      const resolved = project.resolveCall(file, call);
      expect([resolved.catalogClass, resolved.catalogMethod, !!resolved.catalogDefaultLibrary]).toEqual(exp);
      if (exp[0]) {
        expect(
          getDefinition(ws, file.uri, offsetToPosition(file.text, call.methodRange.start + 1)),
        ).toEqual([]);
      }
    }
  });

  it('returns catalog symbol usages across the workspace without definitions', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.writeFileSync(
      path.join(dir, 'one.p'),
      '@main[]\n^apus/crypto:genKey[]\n^table:create[]\n^void:sql{select 1}\n',
    );
    fs.writeFileSync(path.join(dir, 'two.p'), '@main[]\n^apus/crypto:genKey[$.bits(256)]\n');
    const ws = openWorkspace(dir, cfg);
    const one = path.join(dir, 'one.p');
    const two = path.join(dir, 'two.p');
    expect(def(ws, one, 'genKey', 0, 1)).toEqual([]);
    expect(def(ws, one, 'apus/crypto', 0, 1)).toEqual([]);
    const refsMethod = refs(ws, one, 'genKey', 0, 1);
    expect(refsMethod.map((r) => r.uri)).toEqual([uriOf(one), uriOf(two)]);
    const refsClass = refs(ws, one, 'apus/crypto', 0, 1);
    expect(refsClass.map((r) => r.uri)).toEqual([uriOf(one), uriOf(two)]);
  });

  it('keeps multi-root projects isolated and supports workspace folder changes', () => {
    const parent = tmpDir();
    const r1 = path.join(parent, 'r1');
    const r2 = path.join(parent, 'r2');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(r1);
    fs.mkdirSync(r2);
    fs.writeFileSync(path.join(r1, 'same.p'), '@CLASS\nSame\n@run[]\n');
    fs.writeFileSync(path.join(r1, 'page.p'), '@USE\nsame.p\n@main[]\n^Same:run[]\n');
    fs.writeFileSync(path.join(r2, 'same.p'), '@CLASS\nSame\n@run[]\n');
    fs.writeFileSync(path.join(r2, 'page.p'), '@USE\nsame.p\n@main[]\n^Same:run[]\n');
    const catalog = validateCatalog({ projectRoots: [r1], configDir: cfg });
    const ws = new WorkspaceManager([r1], catalog.snapshot);
    const page1 = path.join(r1, 'page.p');
    expect(def(ws, page1, 'Same', 0, 1).map((l) => l.uri)).toEqual([uriOf(path.join(r1, 'same.p'))]);
    ws.setRoots([r1, r2]);
    expect(def(ws, page1, 'run', 0, 1).map((l) => l.uri)).toEqual([uriOf(path.join(r1, 'same.p'))]);
    const page2 = path.join(r2, 'page.p');
    expect(getDefinition(ws, uriOf(page2), posOf(page2, 'Same', 0, 1)).map((l) => l.uri)).toEqual([
      uriOf(path.join(r2, 'same.p')),
    ]);
    expect(ws.getProjects()).toHaveLength(2);
  });

  it('normalizes paths to canonical file URIs (.., repeated slashes, symlinks)', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    const used = path.join(dir, 'sub', 'used.p');
    fs.writeFileSync(used, '@CLASS\nUsed\n');
    fs.symlinkSync(used, path.join(dir, 'link.p'));
    const page = path.join(dir, 'page.p');
    fs.writeFileSync(
      page,
      '@USE\n./sub/../sub//used.p\n@USE\nlink.p\n@main[]\n',
    );
    const ws = openWorkspace(dir, cfg);
    const canonical = uriOf(used);
    const defs = def(ws, page, './sub/../sub//used.p', 0, 2);
    expect(defs[0].uri).toBe(canonical);
    const defLink = def(ws, page, 'link.p', 0, 1);
    expect(defLink[0].uri).toBe(canonical);
    const refsUsed = refs(ws, page, './sub/../sub//used.p', 0, 2);
    expect(refsUsed).toHaveLength(2);
    expect(refsUsed.every((r) => r.uri === uriOf(page))).toBe(true);
  });

  it('uses unsaved auto.p CLASS_PATH edits from open documents', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, 'cp1'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'cp2'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'auto.p'), '@auto[]\n$CLASS_PATH[/cp1]\n');
    fs.writeFileSync(path.join(dir, 'cp1', 'foo.p'), '@CLASS\nfoo\n');
    fs.writeFileSync(path.join(dir, 'cp2', 'foo.p'), '@CLASS\nfoo\n');
    fs.writeFileSync(path.join(dir, 'page.p'), '@USE\nfoo.p\n@main[]\n');
    const ws = openWorkspace(dir, cfg);
    const project = ws.getProjects()[0];
    const cp2 = fs.realpathSync(path.join(dir, 'cp2', 'foo.p'));
    expect(project.getEdges().some((e) => e.targetPath === cp2)).toBe(false);
    const auto = path.join(dir, 'auto.p');
    const edited = '@auto[]\n$CLASS_PATH[/cp2]\n';
    ws.updateOpenDocument(uriOf(auto), edited, parse(edited));
    expect(project.getEdges().some((e) => e.targetPath === cp2)).toBe(true);
  });

  it('recomputes custom @use/@autouse suppression when open documents change', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.writeFileSync(path.join(dir, 'target.p'), '@CLASS\nTarget\n');
    fs.writeFileSync(path.join(dir, 'auto.p'), '@main[]\n');
    fs.writeFileSync(path.join(dir, 'page.p'), '@USE\ntarget.p\n@main[]\n');
    const ws = openWorkspace(dir, cfg);
    const project = ws.getProjects()[0];
    const target = path.join(dir, 'target.p');
    expect(project.getEdges().some((e) => e.targetPath === fs.realpathSync(target))).toBe(true);
    const auto = path.join(dir, 'auto.p');
    const customText = '@use[filename]\n';
    ws.updateOpenDocument(uriOf(auto), customText, parse(customText));
    expect(project.getEdges()).toEqual([]);
    const restoredText = '@main[]\n';
    ws.updateOpenDocument(uriOf(auto), restoredText, parse(restoredText));
    expect(project.getEdges().some((e) => e.targetPath === fs.realpathSync(target))).toBe(true);
  });

  it('F11: resolves PF2 pfChainMixin/pfModelChainMixin modules and lazy module properties', () => {
    const { dir, cfg } = setup('f11');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'page.p');
    const attrs = path.join(dir, 'attrs.p');
    const sub = path.join(dir, 'sub.p');

    const fetchDefs = def(ws, page, 'fetch', 0, 1);
    expect(fetchDefs).toHaveLength(1);
    expect(fetchDefs[0].uri).toBe(uriOf(attrs));
    expect(fetchDefs[0].range.start.line).toBe(2);

    const attrsDefs = def(ws, page, 'core.accounts.attrs', 0, 'core.accounts.'.length + 1);
    expect(attrsDefs.map((d) => d.uri)).toEqual(
      expect.arrayContaining([uriOf(attrs), uriOf(path.join(dir, 'accounts.p'))]),
    );
    expect(attrsDefs.find((d) => d.uri === uriOf(attrs))?.range.start.line).toBe(1);

    const workDefs = def(ws, page, 'host.sub.work', 0, 'host.sub.'.length + 1);
    expect(workDefs).toHaveLength(1);
    expect(workDefs[0].uri).toBe(uriOf(sub));

    const legacyDefs = def(ws, page, 'legacy.sub.work', 0, 'legacy.sub.'.length + 1);
    expect(legacyDefs).toHaveLength(1);
    expect(legacyDefs[0].uri).toBe(uriOf(sub));

    const extDefs = def(ws, page, 'core.ext.run', 0, 'core.ext.'.length + 1);
    expect(extDefs).toHaveLength(1);
    expect(extDefs[0].uri).toBe(uriOf(path.join(dir, 'lib', 'ext_file.p')));

    const modelHostDefs = def(
      ws,
      page,
      'modelHost.sub.work',
      0,
      'modelHost.sub.'.length + 1,
    );
    expect(modelHostDefs).toHaveLength(1);
    expect(modelHostDefs[0].uri).toBe(uriOf(sub));

    const exportedDefs = def(
      ws,
      page,
      'host.exported',
      0,
      'host.'.length + 1,
    );
    expect(exportedDefs).toHaveLength(1);
    expect(exportedDefs[0].uri).toBe(uriOf(path.join(dir, 'host.p')));
    expect(exportedDefs[0].range.start.line).toBe(3);

    const getterDefs = def(
      ws,
      page,
      'host.virtualObject',
      0,
      'host.'.length + 1,
    );
    expect(getterDefs).toHaveLength(1);
    expect(getterDefs[0].uri).toBe(uriOf(path.join(dir, 'host.p')));
    expect(getterDefs[0].range.start.line).toBe(6);

    const subDefs = def(ws, page, 'host.sub', 0, 'host.'.length + 1);
    expect(subDefs.map((d) => d.uri)).toEqual(
      expect.arrayContaining([uriOf(sub), uriOf(path.join(dir, 'host.p'))]),
    );

    const refsFetch = refs(ws, attrs, 'fetch', 0, 1);
    expect(refsFetch.map((r) => r.uri)).toEqual(expect.arrayContaining([uriOf(attrs), uriOf(page)]));

    const refsAttrs = refs(ws, page, 'core.accounts.attrs', 0, 'core.accounts.'.length + 1);
    expect(refsAttrs.map((r) => r.uri)).toEqual(
      expect.arrayContaining([uriOf(page), uriOf(path.join(dir, 'accounts.p'))]),
    );

    expect(ws.getProjects()[0].getExportedFields('Host')).toEqual(['exported']);
    expect(ws.getProjects()[0].getExportedFields('ModelHost')).toEqual(['tenant']);
    expect(def(ws, page, 'plain.accounts.run', 0, 'plain.accounts.'.length + 1)).toEqual([]);
  });

  it('F12: resolves ^self, ^BASE, inherited methods and PF2 mixins', () => {
    const { dir, cfg } = setup('f12');
    const ws = openWorkspace(dir, cfg);
    const files = path.join(dir, 'files.p');
    const model = path.join(dir, 'model.p');
    const chain = path.join(dir, 'pf_chain.p');
    const page = path.join(dir, 'page.p');

    const baseCreate = def(ws, files, 'create', 1, 1);
    expect(baseCreate).toHaveLength(1);
    expect(baseCreate[0].uri).toBe(uriOf(model));
    expect(baseCreate[0].range.start.line).toBe(3);

    const baseClass = def(ws, files, 'BASE:create', 0, 1);
    expect(baseClass.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(model), 1],
    ]);
    const baseClassRefs = refs(ws, files, 'BASE:create', 0, 1);
    expect(baseClassRefs.map((r) => r.uri)).toEqual(
      expect.arrayContaining([
        uriOf(model),
        uriOf(files),
        uriOf(path.join(dir, 'child.p')),
      ]),
    );

    const assignModule = def(ws, files, 'assignModule', 0, 1);
    expect(assignModule).toHaveLength(1);
    expect(assignModule[0].uri).toBe(uriOf(chain));
    expect(assignModule[0].range.start.line).toBe(3);

    const own = def(ws, files, 'own', 0, 1);
    expect(own).toHaveLength(1);
    expect(own[0].uri).toBe(uriOf(files));
    expect(own[0].range.start.line).toBe(11);

    const helper = def(ws, files, 'helper', 0, 1);
    expect(helper).toHaveLength(1);
    expect(helper[0].uri).toBe(uriOf(model));
    expect(helper[0].range.start.line).toBe(7);

    const childInherited = def(ws, page, 'helper', 0, 1);
    expect(childInherited.map((d) => d.uri)).toEqual([uriOf(model)]);

    const refsHelper = refs(ws, model, 'helper', 0, 1);
    expect(refsHelper.map((r) => r.uri)).toEqual(
      expect.arrayContaining([
        uriOf(model),
        uriOf(files),
        uriOf(path.join(dir, 'child.p')),
        uriOf(page),
      ]),
    );

    const refsAssignModule = refs(ws, chain, 'assignModule', 0, 1);
    expect(refsAssignModule.map((r) => r.uri)).toEqual(
      expect.arrayContaining([uriOf(chain), uriOf(files)]),
    );

    const chainHost = path.join(dir, 'chain_host.p');
    expect(def(ws, chainHost, 'modelOnly', 0, 1)).toEqual([]);
  });

  it('F13: navigates variables, fields, inheritance and receiver variables', () => {
    const { dir, cfg } = setup('f13');
    const ws = openWorkspace(dir, cfg);
    const locals = path.join(dir, 'locals_main.p');
    const base = path.join(dir, 'model_base.p');
    const child = path.join(dir, 'model_child.p');
    const other = path.join(dir, 'model_other.p');
    const splitA = path.join(dir, 'split_a.p');
    const splitB = path.join(dir, 'split_b.p');

    const paramA = def(ws, locals, '$a', 0, 0);
    expect(paramA).toHaveLength(1);
    expect([paramA[0].uri, paramA[0].range.start.line]).toEqual([uriOf(locals), 3]);
    expect(refs(ws, locals, '$a', 0, 0).map((r) => r.range.start.line)).toEqual([3, 4]);

    const localC = def(ws, locals, '$c', 0, 0);
    expect(localC).toHaveLength(1);
    expect([localC[0].uri, localC[0].range.start.line]).toEqual([uriOf(locals), 3]);

    const sumDef = def(ws, locals, '$sum', 0, 0);
    expect(sumDef.map((r) => r.range.start.line)).toEqual([6, 7]);
    expect(def(ws, locals, 'sum.inc', 0, 0).map((r) => r.range.start.line)).toEqual([6, 7]);
    const sumRefs = refs(ws, locals, '$sum', 0, 0);
    expect(sumRefs.map((r) => r.range.start.line)).toEqual([6, 7, 7, 8]);
    expect(sumRefs.every((r) => r.uri === uriOf(locals))).toBe(true);

    const plainSumDef = def(ws, locals, '$sum', 3, 0);
    expect(plainSumDef).toHaveLength(1);
    expect(plainSumDef[0].range.start.line).toBe(13);
    expect(refs(ws, locals, '$sum', 3, 0).map((r) => r.range.start.line)).toEqual([13]);

    const resultDef = def(ws, locals, '$result', 0, 0);
    expect(resultDef.map((r) => r.range.start.line)).toEqual([4]);
    expect(refs(ws, locals, '$result', 0, 0).map((r) => r.range.start.line)).toEqual([4, 5]);
    expect(refs(ws, locals, '$result', 2, 0).map((r) => r.range.start.line)).toEqual([12]);

    expect(def(ws, locals, 'field.run', 0, 0)).toEqual([]);
    expect(refs(ws, locals, 'field.run', 0, 0).map((r) => r.range.start.line)).toEqual([9]);

    const nameDef = def(ws, base, '$self.name', 1, '$self.'.length);
    expect(nameDef.map((r) => r.uri)).toEqual([uriOf(base)]);
    expect(nameDef.map((r) => r.range.start.line)).toEqual([4]);

    const childNameDef = def(ws, child, '$self.name', 1, '$self.'.length);
    expect(childNameDef.map((r) => [r.uri, r.range.start.line])).toEqual([
      [uriOf(base), 4],
      [uriOf(child), 7],
    ]);
    const childNameRefs = refs(ws, child, '$self.name', 1, '$self.'.length);
    expect(childNameRefs.map((r) => [r.uri, r.range.start.line])).toEqual([
      [uriOf(base), 4],
      [uriOf(base), 8],
      [uriOf(child), 7],
      [uriOf(child), 11],
    ]);

    const baseFieldDef = def(ws, child, '$self.baseField', 0, '$self.'.length);
    expect(baseFieldDef).toHaveLength(1);
    expect([baseFieldDef[0].uri, baseFieldDef[0].range.start.line]).toEqual([uriOf(base), 5]);
    expect(refs(ws, base, '$baseField', 0, 0).map((r) => r.uri)).toEqual([uriOf(base)]);
    expect(refs(ws, child, '$self.baseField', 0, '$self.'.length).map((r) => r.uri)).toEqual(
      expect.arrayContaining([uriOf(base), uriOf(child)]),
    );

    const childOnlyDef = def(ws, child, '$childOnly', 1, 0);
    expect(childOnlyDef).toHaveLength(1);
    expect([childOnlyDef[0].uri, childOnlyDef[0].range.start.line]).toEqual([uriOf(child), 8]);
    const childOnlyRefs = refs(ws, child, '$childOnly', 1, 0);
    expect(childOnlyRefs.map((r) => [r.uri, r.range.start.line])).toEqual([
      [uriOf(child), 8],
      [uriOf(child), 11],
    ]);

    const otherOnlyRefs = refs(ws, other, '$self.childOnly', 0, '$self.'.length);
    expect(otherOnlyRefs.map((r) => r.uri)).toEqual([uriOf(other)]);

    const splitDef = def(ws, splitB, '$self.value', 0, '$self.'.length);
    expect(splitDef).toHaveLength(1);
    expect([splitDef[0].uri, splitDef[0].range.start.line]).toEqual([uriOf(splitA), 6]);
    const splitRefs = refs(ws, splitB, '$self.value', 0, '$self.'.length);
    expect(splitRefs.map((r) => r.uri)).toEqual(expect.arrayContaining([uriOf(splitA), uriOf(splitB)]));
    expect(splitRefs).toHaveLength(2);

    const unrelated = path.join(dir, 'unrelated.p');
    const unrelatedDef = def(ws, unrelated, '$shared', 0, 0);
    expect(unrelatedDef).toHaveLength(1);
    expect([unrelatedDef[0].uri, unrelatedDef[0].range.start.line]).toEqual([uriOf(unrelated), 4]);
    expect(refs(ws, unrelated, '$shared', 0, 0).map((r) => r.uri)).toEqual([uriOf(unrelated)]);

    const explicit = path.join(dir, 'explicit.p');
    const explicitResultDef = def(ws, explicit, '$result', 0, 0);
    expect([explicitResultDef[0].uri, explicitResultDef[0].range.start.line]).toEqual([
      uriOf(explicit),
      3,
    ]);
    expect(refs(ws, explicit, '$result', 0, 0).map((r) => r.range.start.line)).toEqual([3, 4]);
    expect(def(ws, explicit, '$result', 1, 0).map((r) => r.range.start.line)).toEqual([8]);
    expect(refs(ws, explicit, '$result', 1, 0).map((r) => r.range.start.line)).toEqual([8]);
    expect(def(ws, explicit, '$result', 2, 0).map((r) => r.range.start.line)).toEqual([16]);

    const createdDef = def(ws, explicit, '$created', 0, 0);
    expect([createdDef[0].uri, createdDef[0].range.start.line]).toEqual([uriOf(explicit), 17]);
    expect(refs(ws, explicit, '$created', 0, 0).map((r) => r.range.start.line)).toEqual([17, 18]);

    const receiverDollar = path.join(dir, 'receiver_dollar.p');
    expect(def(ws, receiverDollar, 'sum.dec', 0, 0).map((r) => r.range.start.line)).toEqual([4]);
    expect(refs(ws, receiverDollar, '$sum', 0, 0).map((r) => r.range.start.line)).toEqual([4, 5]);
  });

  it('F14: returns project workspace symbols for classes, methods and class fields', () => {
    const { dir, cfg } = setup('f13');
    const ws = openWorkspace(dir, cfg);

    const childOnly = getWorkspaceSymbols(ws, 'childOnly');
    expect(
      childOnly.map((s) => [s.name, s.kind, s.containerName, path.basename(new URL(s.location.uri).pathname)]),
    ).toEqual([
      ['childOnly', SymbolKind.Field, 'ChildModel', 'model_child.p'],
      ['childOnly', SymbolKind.Field, 'OtherModel', 'model_other.p'],
    ]);

    const methods = getWorkspaceSymbols(ws, 'init');
    expect(methods.map((s) => [s.kind, s.containerName])).toEqual(
      expect.arrayContaining([
        [SymbolKind.Method, 'BaseModel'],
        [SymbolKind.Method, 'ChildModel'],
        [SymbolKind.Method, 'OtherModel'],
      ]),
    );

    const fields = getWorkspaceSymbols(ws, 'name');
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({
      name: 'name',
      kind: SymbolKind.Field,
      containerName: 'BaseModel',
    });

    const childModelSymbols = getWorkspaceSymbols(ws, 'ChildModel');
    expect(childModelSymbols).toEqual([
      expect.objectContaining({ name: 'ChildModel', kind: SymbolKind.Class }),
    ]);

    const classes = getWorkspaceSymbols(ws, 'loc');
    expect(classes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Locals', kind: SymbolKind.Class }),
      ]),
    );

    const sumSymbols = getWorkspaceSymbols(ws, 'sum');
    expect(sumSymbols.map((s) => [s.name, s.kind, s.containerName])).toEqual([
      ['sum', SymbolKind.Field, 'Locals'],
      ['sum', SymbolKind.Field, 'DollarLocals'],
    ]);

    expect(getWorkspaceSymbols(ws, 'field').some((s) => s.name === 'field')).toBe(false);
    expect(getWorkspaceSymbols(ws, 'scriptVar')).toEqual([]);
    expect(getWorkspaceSymbols(ws, 'mainField')).toEqual([
      expect.objectContaining({
        name: 'mainField',
        kind: SymbolKind.Field,
        containerName: 'MainClass',
      }),
    ]);
    expect(getWorkspaceSymbols(ws, '')).not.toEqual([]);
  });

  it('F15: resolves literal @USE/^use paths by project suffix when classPath is not configured', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, 'vendor', 'pf2', 'lib', 'sql', 'models'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'vendor', 'lib', 'models'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'a', 'common'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'b', 'common'), { recursive: true });
    const structs = path.join(dir, 'vendor', 'pf2', 'lib', 'sql', 'models', 'structs.p');
    const user = path.join(dir, 'vendor', 'lib', 'models', 'user.p');
    const utilA = path.join(dir, 'a', 'common', 'util.p');
    const utilB = path.join(dir, 'b', 'common', 'util.p');
    fs.writeFileSync(structs, '@CLASS\nStruct\n');
    fs.writeFileSync(user, '@CLASS\nUser\n');
    fs.writeFileSync(utilA, '@CLASS\nUtilA\n');
    fs.writeFileSync(utilB, '@CLASS\nUtilB\n');
    const page = path.join(dir, 'page.p');
    fs.writeFileSync(
      page,
      [
        '@USE',
        'pf2/lib/sql/models/structs.p',
        '@USE',
        'common/util.p',
        '@main[]',
        '^use[lib/models/user.p]',
        '^use[missing/nope.p]',
      ].join('\n') + '\n',
    );
    const ws = openWorkspace(dir, cfg);

    expect(def(ws, page, 'pf2/lib/sql/models/structs.p', 0, 1).map((d) => d.uri)).toEqual([
      uriOf(structs),
    ]);
    expect(def(ws, page, 'common/util.p', 0, 1).map((d) => d.uri)).toEqual([
      uriOf(utilA),
      uriOf(utilB),
    ]);
    expect(def(ws, page, 'lib/models/user.p', 0, 1).map((d) => d.uri)).toEqual([uriOf(user)]);
    expect(def(ws, page, 'missing/nope.p', 0, 1)).toEqual([]);

    const edges = ws.getProjects()[0].getEdges();
    expect(edges.some((e) => e.targetPath === fs.realpathSync(structs))).toBe(true);
    expect(edges.some((e) => e.targetPath === fs.realpathSync(user))).toBe(true);
    expect(edges.some((e) => e.rawPath === 'common/util.p')).toBe(false);
  });

  it('F16: returns document links covering the whole literal @USE/^use path', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.mkdirSync(path.join(dir, 'vendor', 'pf2', 'lib', 'sql', 'models'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'vendor', 'lib', 'models'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'a', 'common'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'b', 'common'), { recursive: true });
    const structs = path.join(dir, 'vendor', 'pf2', 'lib', 'sql', 'models', 'structs.p');
    const user = path.join(dir, 'vendor', 'lib', 'models', 'user.p');
    fs.writeFileSync(structs, '@CLASS\nStruct\n');
    fs.writeFileSync(user, '@CLASS\nUser\n');
    fs.writeFileSync(path.join(dir, 'a', 'common', 'util.p'), '@CLASS\nUtilA\n');
    fs.writeFileSync(path.join(dir, 'b', 'common', 'util.p'), '@CLASS\nUtilB\n');
    const page = path.join(dir, 'page.p');
    const usePath = 'pf2/lib/sql/models/structs.p';
    const callPath = 'lib/models/user.p';
    fs.writeFileSync(
      page,
      [
        '@USE',
        usePath,
        '@USE',
        'common/util.p',
        '@main[]',
        `^use[${callPath}]`,
      ].join('\n') + '\n',
    );
    const ws = openWorkspace(dir, cfg);
    const file = ws.findFileByUri(uriOf(page))!;
    const links = getDocumentLinks(file, ws.getProjects()[0]);
    expect(links).toHaveLength(2);
    const useLink = links.find((link) => link.target === uriOf(structs))!;
    expect(useLink.range).toEqual({
      start: { line: 1, character: 0 },
      end: { line: 1, character: usePath.length },
    });
    const callLink = links.find((link) => link.target === uriOf(user))!;
    expect(callLink.range).toEqual({
      start: { line: 5, character: 5 },
      end: { line: 5, character: 5 + callPath.length },
    });
  });

  it('F17: document links skip dynamic, origin-expression and overridden includes', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.writeFileSync(path.join(dir, 'target.p'), '@CLASS\nTarget\n');
    const page = path.join(dir, 'page.p');
    fs.writeFileSync(
      page,
      [
        '@main[]',
        '$originPath[.]',
        '^use[target.p]',
        '^process{ ^use[target.p] }',
        '^use[target.p; $.origin[$originPath]]',
      ].join('\n') + '\n',
    );
    const ws = openWorkspace(dir, cfg);
    const file = ws.findFileByUri(uriOf(page))!;
    expect(getDocumentLinks(file, ws.getProjects()[0])).toHaveLength(1);

    const overriddenDir = tmpDir();
    const overriddenCfg = tmpDir();
    fs.writeFileSync(path.join(overriddenDir, 'target.p'), '@CLASS\nTarget\n');
    fs.writeFileSync(path.join(overriddenDir, 'auto.p'), '@use[filename]\n');
    const overriddenPage = path.join(overriddenDir, 'page.p');
    fs.writeFileSync(
      overriddenPage,
      '@USE\ntarget.p\n@main[]\n^use[target.p]\n',
    );
    const overriddenWs = openWorkspace(overriddenDir, overriddenCfg);
    const overriddenFile = overriddenWs.findFileByUri(uriOf(overriddenPage))!;
    expect(getDocumentLinks(overriddenFile, overriddenWs.getProjects()[0])).toEqual([]);
  });

  it('F18: resolves assignModule classDef, module references and classDef document links', () => {
    const { dir, cfg } = setup('f18');
    const ws = openWorkspace(dir, cfg);
    const core = path.join(dir, 'core.p');
    const project = ws.getProjects()[0];

    const manComps = path.join(dir, 'models', 'profile', 'man_comps.p');
    const accounts = path.join(dir, 'models', 'profile', 'accounts.p');
    const pathOnly = path.join(dir, 'models', 'profile', 'path_only.p');
    const classOnly = path.join(dir, 'models', 'class_only.p');

    const mcDefs = def(ws, core, '^self.mc.get', 0, '^self.'.length);
    expect(mcDefs.map((d) => d.uri)).toEqual(
      expect.arrayContaining([uriOf(core), uriOf(manComps)]),
    );
    expect(mcDefs.find((d) => d.uri === uriOf(core))?.range.start.line).toBe(8);
    expect(mcDefs.find((d) => d.uri === uriOf(manComps))?.range.start.line).toBe(3);
    expect(mcDefs.some((d) => d.uri === uriOf(path.join(dir, 'other', 'man_comps.p')))).toBe(false);

    const selfMcDefs = def(ws, core, '$self.mc.name', 0, '$self.'.length);
    expect(selfMcDefs.map((d) => d.uri)).toEqual(
      expect.arrayContaining([uriOf(core), uriOf(manComps)]),
    );

    const pathDef = def(ws, core, 'models/profile/man_comps.p@', 0, 2);
    expect(pathDef[0].uri).toBe(uriOf(manComps));

    const classDef = def(
      ws,
      core,
      'man_comps.p@aqlProfileCoreManComps',
      0,
      'man_comps.p@'.length + 1,
    );
    expect(classDef.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(manComps), 3]]);

    const ctorDef = def(
      ws,
      core,
      'accounts.p@aqlProfileCoreAccounts::create',
      0,
      'accounts.p@'.length + 1,
    );
    expect(ctorDef.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(accounts), 3]]);

    const pathOnlyDef = def(ws, core, '^self.pathOnly.ping', 0, '^self.'.length);
    expect(pathOnlyDef.map((d) => d.uri)).toEqual(
      expect.arrayContaining([uriOf(core), uriOf(pathOnly)]),
    );
    const classOnlyDef = def(ws, core, '^self.classOnly.ping', 0, '^self.'.length);
    expect(classOnlyDef.map((d) => d.uri)).toEqual(
      expect.arrayContaining([uriOf(core), uriOf(classOnly)]),
    );

    const mcRefs = refs(ws, core, '^self.mc.get', 0, '^self.'.length);
    expect(mcRefs.map((r) => r.range.start.line)).toEqual(
      expect.arrayContaining([8, 14, 15]),
    );

    const wrongClass = def(
      ws,
      core,
      'man_comps.p@WrongClassName',
      0,
      'man_comps.p@'.length + 1,
    );
    expect(wrongClass).toEqual([]);
    const wrongPathClass = def(
      ws,
      core,
      'nofile/missing.p@aqlProfileCoreManComps',
      0,
      'nofile/missing.p@'.length + 1,
    );
    expect(wrongPathClass).toEqual([]);
    expect(def(ws, core, 'nofile/missing.p@', 0, 1)).toEqual([]);

    const text = fs.readFileSync(core, 'utf8');
    const classDefText = 'models/profile/man_comps.p@aqlProfileCoreManComps';
    const start = text.indexOf(classDefText);
    const links = getDocumentLinks(ws.findFileByUri(uriOf(core))!, project);
    const link = links.find((l) => l.target === uriOf(manComps));
    expect(link).toBeDefined();
    expect(link!.range).toEqual({
      start: offsetToPosition(text, start),
      end: offsetToPosition(text, start + classDefText.length),
    });
    expect(links.some((l) => l.target === uriOf(pathOnly))).toBe(true);
    expect(links.some((l) => l.target === uriOf(classOnly))).toBe(true);
  });

  it('F18b: resolves references on assignModule classDef, path and module name', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const write = (relative: string, text: string): string => {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const moduleImpl = write(
      'models/alpha_target.p',
      ['@CLASS', 'ModImpl', '', '@run[]', '  $result[ok]', ''].join('\n'),
    );
    const otherImpl = write(
      'other/alpha_target.p',
      ['@CLASS', 'OtherImpl', '', '@run[]', '  $result[ok]', ''].join('\n'),
    );
    const host = write(
      'host.p',
      [
        '@USE',
        'models/alpha_target.p',
        '',
        '@CLASS',
        'Host',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@create[]',
        '  ^self.assignModule[first;models/alpha_target.p@ModImpl]',
        '  ^self.assignModule[second;models/alpha_target.p]',
        '  ^sink[models/alpha_target.p@ModImpl]',
        '  ^otherSink[other/alpha_target.p@OtherImpl]',
        '',
        '@run[]',
        '  $result[^self.first.run[]]',
        '  $result2[$self.first.name]',
        '',
      ].join('\n'),
    );
    const ws = openWorkspace(dir, cfg);
    const hostText = fs.readFileSync(host, 'utf8');
    const moduleText = fs.readFileSync(moduleImpl, 'utf8');
    const offsetOfOccurrence = (text: string, needle: string, occurrence: number): number => {
      let index = -1;
      for (let i = 0; i <= occurrence; i++) {
        index = text.indexOf(needle, index + 1);
        if (index < 0) throw new Error(`needle not found: ${needle}`);
      }
      return index;
    };
    const locationKey = (
      file: string,
      text: string,
      offset: number,
      length: number,
    ): string => {
      const start = offsetToPosition(text, offset);
      const end = offsetToPosition(text, offset + length);
      const target = ws.findFileByUri(uriOf(file))!;
      return `${path.basename(target.path)}:${start.line}:${start.character}-${end.line}:${end.character}`;
    };
    const refKeys = (locations: Location[]): string[] =>
      locations
        .map((location) => {
          const target = ws.findFileByUri(location.uri)!;
          return `${path.basename(target.path)}:${location.range.start.line}:${location.range.start.character}-${location.range.end.line}:${location.range.end.character}`;
        })
        .sort();
    const uniqueCount = (locations: Location[]): number =>
      new Set(refKeys(locations)).size;

    const modulePath = 'models/alpha_target.p';
    const expectedPathKeys = [1, 2, 3]
      .map((occurrence) =>
        locationKey(
          host,
          hostText,
          offsetOfOccurrence(hostText, modulePath, occurrence),
          modulePath.length,
        ),
      )
      .sort();
    const pathRefs = refs(ws, host, modulePath, 1, 2);
    expect(refKeys(pathRefs)).toEqual(expectedPathKeys);
    expect(uniqueCount(pathRefs)).toBe(pathRefs.length);
    const literalPathRefs = refs(ws, host, modulePath, 3, 2);
    expect(refKeys(literalPathRefs)).toEqual(expectedPathKeys);
    expect(
      refKeys(
        getReferences(
          ws,
          uriOf(host),
          posOf(host, modulePath, 1, 2),
          false,
        ),
      ),
    ).toEqual(expectedPathKeys);
    expect(pathRefs.some((location) => location.uri === uriOf(otherImpl))).toBe(false);

    const expectedClassKeys = [
      locationKey(moduleImpl, moduleText, moduleText.indexOf('ModImpl'), 'ModImpl'.length),
      ...[0, 1].map((occurrence) =>
        locationKey(
          host,
          hostText,
          offsetOfOccurrence(hostText, '@ModImpl', occurrence) + 1,
          'ModImpl'.length,
        ),
      ),
    ].sort();
    const classRefs = refs(ws, host, '@ModImpl', 0, 2);
    expect(refKeys(classRefs)).toEqual(expectedClassKeys);
    expect(uniqueCount(classRefs)).toBe(classRefs.length);
    expect(refKeys(refs(ws, host, '@ModImpl', 1, 2))).toEqual(expectedClassKeys);

    const expectedNameKeys = [0, 1, 2]
      .map((occurrence) =>
        locationKey(
          host,
          hostText,
          offsetOfOccurrence(hostText, 'first', occurrence),
          'first'.length,
        ),
      )
      .sort();
    const nameRefs = refs(ws, host, 'first;', 0, 0);
    expect(refKeys(nameRefs)).toEqual(expectedNameKeys);
    expect(uniqueCount(nameRefs)).toBe(nameRefs.length);
    expect(
      refKeys(
        getReferences(
          ws,
          uriOf(host),
          offsetToPosition(
            hostText,
            offsetOfOccurrence(hostText, 'first', 1) + 1,
          ),
          true,
        ),
      ),
    ).toEqual(expectedNameKeys);
    const declarationKey = locationKey(
      host,
      hostText,
      offsetOfOccurrence(hostText, 'first', 0),
      'first'.length,
    );
    const withoutDecl = getReferences(ws, uriOf(host), posOf(host, 'first;', 0, 0), false);
    expect(refKeys(withoutDecl)).toEqual(
      expectedNameKeys.filter((key) => key !== declarationKey),
    );
  });

  it('F19: resolves core via pfModelChainMixin and builds root models from assignModule', () => {
    const { dir, cfg } = setup('f19');
    const ws = openWorkspace(dir, cfg);
    const accounts = path.join(dir, 'models', 'profile', 'accounts.p');
    const structs = path.join(dir, 'models', 'profile', 'structs.p');
    const manComps = path.join(dir, 'models', 'profile', 'man_comps.p');
    const core = path.join(dir, 'models', 'profile', 'core.p');

    const checkCoreDefs = (defs: ReturnType<typeof def>) => {
      expect(defs.map((d) => [d.uri, d.range.start.line])).toEqual([
        [uriOf(core), posOf(core, 'aqlProfileCore', 0, 1).line],
      ]);
    };

    checkCoreDefs(def(ws, accounts, 'core.mc.get', 0, 1));
    checkCoreDefs(def(ws, accounts, '$a[$core]', 0, 4));
    checkCoreDefs(def(ws, accounts, '$b[$self.core]', 0, '$b[$self.'.length));
    checkCoreDefs(def(ws, accounts, '$aOptions.core', 0, '$aOptions.'.length));
    checkCoreDefs(def(ws, accounts, '$self.core.tables', 0, '$self.'.length));

    const getDefs = def(ws, accounts, 'core.mc.get', 0, 'core.mc.'.length);
    expect(getDefs.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(manComps), 7]]);

    const coreRefs = refs(ws, accounts, 'core.mc.get', 0, 1);
    expect(coreRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(core), posOf(core, 'aqlProfileCore', 0, 1).line],
        [uriOf(accounts), 8],
        [uriOf(accounts), 9],
        [uriOf(accounts), 10],
        [uriOf(accounts), 11],
        [uriOf(accounts), 12],
      ]),
    );
    expect(coreRefs.some((r) => r.uri === uriOf(structs))).toBe(false);
    expect(coreRefs.some((r) => r.uri === uriOf(path.join(dir, 'page.p')))).toBe(false);

    const classCoreRefs = getReferences(
      ws,
      uriOf(core),
      posOf(core, 'aqlProfileCore', 0, 1),
      true,
    );
    expect(classCoreRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(core), posOf(core, 'aqlProfileCore', 0, 1).line],
        [uriOf(accounts), 8],
        [uriOf(accounts), 9],
        [uriOf(accounts), 10],
        [uriOf(accounts), 11],
        [uriOf(accounts), 12],
      ]),
    );
    expect(classCoreRefs.some((r) => r.uri === uriOf(path.join(dir, 'page.p')))).toBe(false);
    expect(ws.getProjects()[0].getCoreRootClasses('aqlProfileCoreAccounts')).toEqual([
      'aqlProfileCore',
    ]);
    expect(ws.getProjects()[0].findModuleBinding('aqlProfileCore', 'mc')).toBeDefined();
    expect(core).toBeTruthy();
  });

  it('F20: resolves property chains, hash keys and static value types', () => {
    const { dir, cfg } = setup('f20');
    const ws = openWorkspace(dir, cfg);
    const accounts = path.join(dir, 'models', 'profile', 'accounts.p');
    const core = path.join(dir, 'models', 'profile', 'core.p');
    const manComps = path.join(dir, 'models', 'profile', 'man_comps.p');
    const structs = path.join(dir, 'models', 'profile', 'structs.p');

    const chain = '$aOptions.core.tables.services_accounts';
    const coreDefs = def(ws, accounts, chain, 0, '$aOptions.'.length);
    expect(coreDefs.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(core), posOf(core, 'aqlProfileCore', 0, 1).line],
    ]);

    const tablesDefs = def(ws, accounts, chain, 0, '$aOptions.core.'.length);
    expect(tablesDefs.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(core), 14]]);

    const keyDefs = def(ws, accounts, chain, 0, '$aOptions.core.tables.'.length);
    expect(keyDefs).toHaveLength(1);
    expect(keyDefs[0].uri).toBe(uriOf(core));
    expect(keyDefs[0].range.start).toEqual({ line: 15, character: 6 });

    const tablesRefs = refs(ws, accounts, chain, 0, '$aOptions.core.'.length);
    expect(tablesRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(accounts), 10],
        [uriOf(core), 14],
      ]),
    );

    const keyRefs = refs(ws, accounts, chain, 0, '$aOptions.core.tables.'.length);
    expect(keyRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(accounts), 10],
        [uriOf(core), 15],
      ]),
    );

    expect(
      def(ws, accounts, '$lName[$lObj.name]', 0, '$lName[$lObj.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(manComps), 8]]);
    expect(
      def(ws, accounts, '$lAlpha[$lHash.alpha]', 0, '$lAlpha[$lHash.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(accounts), 13]]);
    expect(
      def(ws, accounts, '$lGamma[$lLit.gamma]', 0, '$lGamma[$lLit.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(accounts), 15]]);
    expect(
      def(ws, accounts, '$lMode[$self.config.mode]', 0, '$lMode[$self.config.'.length).map(
        (d) => [d.uri, d.range.start.line],
      ),
    ).toEqual([[uriOf(accounts), 17]]);
    expect(
      def(ws, accounts, '$lObjName[$self.obj.name]', 0, '$lObjName[$self.obj.'.length).map(
        (d) => [d.uri, d.range.start.line],
      ),
    ).toEqual([[uriOf(manComps), 8]]);

    const unknown = '$aOptions.unknown.deep';
    expect(def(ws, accounts, unknown, 0, '$aOptions.'.length)).toEqual([]);
    expect(def(ws, accounts, unknown, 0, '$aOptions.unknown.'.length)).toEqual([]);
  });

  it('F21: resolves GET_/SET_ properties and ORM addFields/addField definitions', () => {
    const { dir, cfg } = setup('f21');
    const ws = openWorkspace(dir, cfg);
    const accounts = path.join(dir, 'models', 'profile', 'accounts.p');
    const structs = path.join(dir, 'models', 'profile', 'structs.p');

    const teRead = def(ws, accounts, '$self.TE', 0, '$self.'.length);
    expect(teRead.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(structs), 3]]);

    const teSql = def(ws, accounts, 'update $self.TE', 0, 'update $self.'.length);
    expect(teSql.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(structs), 3]]);

    const teWrite = def(ws, accounts, '$self.TE[1]', 0, '$self.'.length);
    expect(teWrite.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(structs), 6]]);

    const plainRead = def(ws, accounts, '$result[$TE]', 0, '$result[$'.length);
    expect(plainRead.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(structs), 3]]);

    const plainWrite = def(ws, accounts, '$TE[1]', 0, 1);
    expect(plainWrite.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(structs), 6]]);

    const teRefs = refs(ws, accounts, '$self.TE', 0, '$self.'.length);
    expect(teRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(structs), 3],
        [uriOf(structs), 6],
        [uriOf(accounts), 18],
        [uriOf(accounts), 23],
        [uriOf(accounts), 27],
        [uriOf(accounts), 34],
        [uriOf(accounts), 42],
        [uriOf(accounts), 50],
        [uriOf(accounts), 53],
      ]),
    );

    const getterRefs = getReferences(ws, uriOf(structs), posOf(structs, '@GET_TE[]', 0, 2), true);
    expect(getterRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(structs), 3],
        [uriOf(structs), 6],
        [uriOf(accounts), 18],
        [uriOf(accounts), 42],
      ]),
    );

    const accountKeyDef = def(ws, accounts, '$self.accountID', 0, '$self.'.length);
    expect(accountKeyDef.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(accounts), 11]]);
    expect(accountKeyDef[0].range.start.character).toBe(6);

    const isOutdatedRead = def(ws, accounts, '$self.isOutdated', 0, '$self.'.length);
    expect(isOutdatedRead.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(accounts), 12]]);

    const isOutdatedSql = def(ws, accounts, '$self.isOutdated', 1, '$self.'.length);
    expect(isOutdatedSql.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(accounts), 12]]);

    const forceSql = def(ws, accounts, '$self.forceClosedAt', 1, '$self.'.length);
    expect(forceSql.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(accounts), 13]]);

    const customDef = def(ws, accounts, '$self.customField', 0, '$self.'.length);
    expect(customDef.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(accounts), 15]]);

    const keyUsageDef = def(ws, accounts, '$.isOutdated[$.dbField', 0, '$.'.length + 1);
    expect(keyUsageDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(accounts), 20],
      [uriOf(accounts), 28],
    ]);

    const keyRefs = refs(ws, accounts, '$.isOutdated[$.dbField', 0, '$.'.length + 1);
    expect(keyRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(accounts), 12],
        [uriOf(accounts), 20],
        [uriOf(accounts), 28],
      ]),
    );

    const fieldRefs = refs(ws, accounts, '$self.isOutdated', 0, '$self.'.length);
    expect(fieldRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(accounts), 12],
        [uriOf(accounts), 20],
        [uriOf(accounts), 28],
      ]),
    );

    const customKeyDef = def(
      ws,
      accounts,
      '^self.addField[customField;',
      0,
      '^self.addField['.length + 1,
    );
    expect(customKeyDef.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(accounts), 22]]);
  });

  it('F22: resolves model aliases through variables and orders module definitions', () => {
    const { dir, cfg } = setup('f22');
    const ws = openWorkspace(dir, cfg);
    const docs = path.join(dir, 'models', 'profile', 'docs.p');
    const bills = path.join(dir, 'models', 'profile', 'bills.p');
    const accounts = path.join(dir, 'models', 'profile', 'accounts.p');
    const structs = path.join(dir, 'models', 'profile', 'structs.p');

    const periodDef = def(
      ws,
      docs,
      'select $cb.period',
      0,
      'select $cb.'.length,
    );
    expect(periodDef.map((d) => [d.uri, d.range.start.line, d.range.start.character])).toEqual([
      [uriOf(bills), 23, 6],
    ]);

    const accountDef = def(ws, docs, '$cb.accountID, $cb.balanceIn', 0, '$cb.'.length);
    expect(accountDef.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(bills), 21]]);

    const balanceDef = def(ws, docs, '$cb.balanceIn, $cb.TE', 0, '$cb.'.length);
    expect(balanceDef.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(bills), 22]]);

    const teSqlDef = def(ws, docs, 'from $cb.TE', 0, 'from $cb.'.length);
    expect(teSqlDef.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(structs), 3]]);

    const tePlainDef = def(ws, docs, '$plainTE[$cb.TE]', 0, '$plainTE[$cb.'.length);
    expect(tePlainDef.map((d) => [d.uri, d.range.start.line])).toEqual([[uriOf(structs), 3]]);

    const chainedAliasDef = def(
      ws,
      docs,
      '$plainName[$x.accountID]',
      0,
      '$plainName[$x.'.length,
    );
    expect(chainedAliasDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(bills), 21],
    ]);

    const aliasClassDef = def(ws, docs, 'select $cb.period', 0, 'select $'.length);
    expect(aliasClassDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(bills), 12],
    ]);

    const aliasDeclarationClassDef = def(
      ws,
      docs,
      '$cb[$core.accounts.charges.balances]',
      0,
      1,
    );
    expect(aliasDeclarationClassDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(bills), 12],
    ]);

    const balancesModuleDef = def(
      ws,
      docs,
      '$b[$core.accounts.balances]',
      0,
      '$b[$core.accounts.'.length,
    );
    expect(balancesModuleDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(accounts), 9],
      [uriOf(bills), 12],
    ]);

    const chargesModuleDef = def(
      ws,
      docs,
      '$cb[$core.accounts.charges.balances]',
      0,
      '$cb[$core.accounts.'.length,
    );
    expect(chargesModuleDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(accounts), 10],
      [uriOf(bills), 3],
    ]);

    const nestedBalancesDef = def(
      ws,
      docs,
      '$cb[$core.accounts.charges.balances]',
      0,
      '$cb[$core.accounts.charges.'.length,
    );
    expect(nestedBalancesDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(bills), 9],
      [uriOf(bills), 12],
    ]);

    const keyUsages = def(ws, bills, '$.accountID[$.dbField', 0, '$.'.length + 1);
    expect(keyUsages.map((d) => [d.uri, d.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(docs), 14],
        [uriOf(docs), 16],
        [uriOf(docs), 19],
      ]),
    );

    const aliasFieldRefs = refs(ws, docs, '$cb.accountID, $cb.balanceIn', 0, '$cb.'.length);
    expect(aliasFieldRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(bills), 21],
        [uriOf(docs), 14],
        [uriOf(docs), 16],
        [uriOf(docs), 19],
      ]),
    );

    const getterRefs = getReferences(ws, uriOf(structs), posOf(structs, '@GET_TE[]', 0, 2), true);
    expect(getterRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(structs), 3],
        [uriOf(docs), 14],
        [uriOf(docs), 15],
        [uriOf(docs), 18],
      ]),
    );

    expect(def(ws, docs, '$unknown.accountID', 0, '$unknown.'.length)).toEqual([]);
    expect(def(ws, docs, '$same.accountID', 0, '$same.'.length)).toEqual([]);
    expect(
      def(ws, docs, '$ifField[$cb.accountID]', 0, '$ifField[$cb.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(bills), 21]]);
  });

  it('F23: resolves bare field receivers such as CSQL and methods like int', () => {
    const { dir, cfg } = setup('f23');
    const ws = openWorkspace(dir, cfg);
    const exempts = path.join(dir, 'models', 'profile', 'exempts.p');
    const connection = path.join(dir, 'models', 'sql', 'connection.p');

    const receiverDef = def(ws, exempts, '^CSQL.int', 0, 1);
    expect(receiverDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(connection), 1],
    ]);

    const intDef = def(ws, exempts, '^CSQL.int', 0, '^CSQL.'.length);
    expect(intDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(connection), 3],
    ]);

    const selfReceiverDef = def(ws, exempts, '^self.CSQL.int', 0, '^self.'.length);
    expect(selfReceiverDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(connection), 1],
    ]);

    const selfIntDef = def(ws, exempts, '^self.CSQL.int', 0, '^self.CSQL.'.length);
    expect(selfIntDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(connection), 3],
    ]);

    const intRefs = getReferences(ws, uriOf(connection), posOf(connection, '@int[aQuery', 0, 1), true);
    expect(intRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(connection), 3],
        [uriOf(exempts), 12],
        [uriOf(exempts), 17],
      ]),
    );

    expect(def(ws, exempts, '^unknown.int', 0, '^unknown.'.length)).toEqual([]);
  });

  it('F24: resolves foreach hash callback variables and nested hash value types', () => {
    const { dir, cfg } = setup('f24');
    const ws = openWorkspace(dir, cfg);
    const file = path.join(dir, 'hash_service.p');

    const vDefs = def(ws, file, '$v.post', 0, 1);
    expect(vDefs).toHaveLength(1);
    expect(vDefs[0].range.start).toEqual(posOf(file, '[k;v]', 0, '[k;'.length));

    const postDefs = def(ws, file, '$v.post', 0, '$v.'.length);
    expect(postDefs.map((d) => d.range.start.line)).toEqual([9, 10]);

    const shortDefs = def(ws, file, '$v.shortName', 0, '$v.'.length);
    expect(shortDefs.map((d) => d.range.start.line)).toEqual([9, 10]);

    const nestedDefs = def(ws, file, '$v.nested.deep', 0, '$v.'.length);
    expect(nestedDefs.map((d) => d.range.start.line)).toEqual([9, 10]);
    const deepDefs = def(ws, file, '$v.nested.deep', 0, '$v.nested.'.length);
    expect(deepDefs.map((d) => d.range.start.line)).toEqual([9, 10]);
    expect(deepDefs[0].range.start.character).toBeGreaterThan(
      nestedDefs[0]!.range.start.character,
    );

    const kDefs = def(ws, file, '$k', 0, 1);
    expect(kDefs[0].range.start).toEqual(posOf(file, '[k;v]', 0, 1));
    const innerKDefs = def(ws, file, '$k', 1, 1);
    expect(innerKDefs[0].range.start).toEqual(posOf(file, '[k;inner]', 0, 1));

    const vRefs = refs(ws, file, '$v.post', 0, 1);
    expect(vRefs.map((r) => r.range.start.line)).toEqual(
      expect.arrayContaining([16, 17, 18, 19, 23]),
    );
    expect(vRefs.some((r) => r.range.start.line === 31)).toBe(false);
    const hashRunVDefs = def(ws, file, '$v.x', 0, 1);
    expect(hashRunVDefs[0].range.start).toEqual(posOf(file, '[k;v]', 1, '[k;'.length));
    const outerKRefs = refs(ws, file, '$k', 0, 1);
    expect(outerKRefs.map((r) => r.range.start.line)).toEqual([16, 20]);
    const innerKRefs = refs(ws, file, '$k', 1, 1);
    expect(innerKRefs.map((r) => r.range.start.line)).toEqual([21, 24]);

    const innerFieldDefs = def(ws, file, '$inner.name', 0, '$inner.'.length);
    expect(innerFieldDefs.map((d) => d.range.start.line)).toEqual([9, 10]);

    const hashRunDefs = def(ws, file, '$v.x', 0, '$v.'.length);
    expect(hashRunDefs).toHaveLength(2);
    expect(hashRunDefs.every((d) => d.range.start.line === 29)).toBe(true);

    const objectFieldDefs = def(ws, file, '$v.value', 0, '$v.'.length);
    expect(objectFieldDefs.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(path.join(dir, 'hash_item.p')), 6],
    ]);
    expect(def(ws, file, '$v.field', 0, '$v.'.length)).toEqual([]);

    const classHover = hoverText(ws, file, 'HashServices', 0, 2)!;
    expect(classHover).toContain('@CLASS HashServices');
    expect(classHover).toContain('Сервисный класс');
    expect(classHover).toContain('Вторая строка класса');
    expect(classHover).toContain('Происхождение: проект');

    const methodHover = hoverText(ws, file, '@documented[aParam]', 0, 2)!;
    expect(methodHover).toContain('@documented[aParam]');
    expect(methodHover).toContain('Документированный метод');
    expect(methodHover).toContain('Вторая строка documented');
    expect(methodHover).toContain('хвост метода');
    expect(methodHover).toContain('Класс: HashServices');

    const callHover = hoverText(ws, file, '^self.documented', 0, '^self.'.length)!;
    expect(callHover).toContain('@documented[aParam]');
    expect(callHover).toContain('Документированный метод');

    const paramHover = hoverText(ws, file, '$aParam', 0, 1)!;
    expect(paramHover).toContain('$aParam');
    expect(paramHover).toContain('Область: параметр');
    expect(paramHover).toContain('Владелец: HashServices');

    const foreachValueHover = hoverText(ws, file, '$v.post', 0, 1)!;
    expect(foreachValueHover).toContain('$v');
    expect(foreachValueHover).toContain('Тип: hash (вариантов: 2)');
    expect(foreachValueHover).toContain('Область: переменная foreach');

    const foreachKeyHover = hoverText(ws, file, '$k', 0, 1)!;
    expect(foreachKeyHover).toContain('Тип: string');
    expect(foreachKeyHover).toContain('Область: переменная foreach');

    const foreachFieldHover = hoverText(ws, file, '$v.post', 0, '$v.'.length)!;
    expect(foreachFieldHover).toContain('$.post');
    expect(foreachFieldHover).toContain('Тип: string');
    expect(foreachFieldHover).toContain('Область: ключ hash');
    expect(foreachFieldHover).toContain('Определений: 2');

    const fieldHover = hoverText(ws, file, '$self.baseFields', 0, '$self.'.length)!;
    expect(fieldHover).toContain('$self.baseFields');
    expect(fieldHover).toContain('Тип: hash');
    expect(fieldHover).toContain('Владелец: HashServices');

    const catalogHover = hoverText(ws, file, 'genKey', 0, 1)!;
    expect(catalogHover).toContain('^apus/crypto:genKey[[bits]]');
    expect(catalogHover).toContain('returns clean base64url secret');
    expect(catalogHover).toContain('Вид: static');
    expect(catalogHover).toContain('Происхождение: каталог (apus)');

    const constructorHover = hoverText(ws, file, '^hash::create', 0, '^hash::'.length)!;
    expect(constructorHover).toContain('hash::create');
    expect(constructorHover).toContain('Вид: constructor');
    expect(constructorHover).toContain('Происхождение: каталог (builtin)');

    const operatorHover = hoverText(ws, file, '^if(', 0, '^if'.length)!;
    expect(operatorHover).toContain('^if(condition){then}{else}');
    expect(operatorHover).toContain('Класс: MAIN');

    const hashKeyDeclHover = hoverText(ws, file, '$.post[hvs]', 0, '$.'.length)!;
    expect(hashKeyDeclHover).toContain('$.post');
    expect(hashKeyDeclHover).toContain('Тип: string');

    const hashRunFieldHover = hoverText(ws, file, '$v.x', 0, '$v.'.length)!;
    expect(hashRunFieldHover).toContain('$.x');
    expect(hashRunFieldHover).toContain('Тип: int');

    expect(hoverText(ws, file, '$v.field', 0, '$v.'.length)).toBeUndefined();
    expect(hoverText(ws, file, '$v.field', 0, 1)).toBeUndefined();
    expect(def(ws, file, '$v.col', 0, '$v.'.length)).toEqual([]);
    expect(hoverText(ws, file, '$v.col', 0, '$v.'.length)).toBeUndefined();
  });

  it('F25: hover показывает ##-документацию после сигнатуры метода и в заголовке класса', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const file = path.join(dir, 'doc.p');
    fs.writeFileSync(
      file,
      [
        '@CLASS',
        'DocClass',
        '@OPTIONS',
        'locals',
        '',
        '## Документация класса.',
        '',
        '@run[aParam]',
        '## Документация метода.',
        '## aParam — параметр.',
        '  $result[$aParam]',
        '@legacy[] ## хвост метода',
        '  $result[]',
        '',
      ].join('\n'),
    );
    const ws = openWorkspace(dir, cfg);
    const classHover = hoverText(ws, file, 'DocClass', 0, 2)!;
    expect(classHover).toContain('Документация класса.');
    const methodHover = hoverText(ws, file, '@run[aParam]', 0, 2)!;
    expect(methodHover).toContain('Документация метода.');
    expect(methodHover).toContain('aParam — параметр.');
    const legacyHover = hoverText(ws, file, '@legacy[]', 0, 2)!;
    expect(legacyHover).toContain('хвост метода');
  });

  it('F26: выводит тип поля из опций конструктора (цепочка apus-blog)', () => {
    const { dir, cfg } = setup('f26');
    const ws = openWorkspace(dir, cfg);
    const controller = path.join(dir, 'controllers', 'blog.p');
    const hashController = path.join(dir, 'controllers', 'hash_manager.p');
    const blog = path.join(dir, 'models', 'blog.p');
    const core = path.join(dir, 'models', 'core.p');
    const pair = path.join(dir, 'models', 'pair.p');

    const listDef = def(ws, controller, '^self.blog.listPublished', 0, '^self.blog.'.length);
    expect(listDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(blog), posOf(blog, '@listPublished', 0, 1).line],
    ]);
    const blogHover = hoverText(ws, controller, '^self.blog', 0, '^self.'.length)!;
    expect(blogHover).toContain('$self.blog');
    expect(blogHover).toContain('Тип: Blog');
    expect(blogHover).toContain('Владелец: BlogManager');
    const blogRefs = refs(ws, blog, '@listPublished', 0, 1);
    expect(blogRefs.map((r) => [r.uri, r.range.start.line])).toEqual(
      expect.arrayContaining([
        [uriOf(blog), posOf(blog, '@listPublished', 0, 1).line],
        [uriOf(controller), posOf(controller, '^self.blog.listPublished', 0, 0).line],
        [uriOf(hashController), posOf(hashController, '^self.blog.listPublished', 0, 0).line],
      ]),
    );

    const coreDef = def(ws, controller, '^self.core.ping', 0, '^self.core.'.length);
    expect(coreDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(core), posOf(core, '@ping', 0, 1).line],
    ]);

    const hashDef = def(ws, hashController, '^self.blog.listPublished', 0, '^self.blog.'.length);
    expect(hashDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(blog), posOf(blog, '@listPublished', 0, 1).line],
    ]);

    expect(
      def(ws, pair, '^self.first.ping', 0, '^self.first.'.length).map((d) => d.range.start.line),
    ).toEqual([posOf(pair, '@ping', 0, 1).line]);
    expect(
      def(ws, pair, '^self.second.ping', 0, '^self.second.'.length).map(
        (d) => d.range.start.line,
      ),
    ).toEqual([posOf(pair, '@ping', 1, 1).line]);

    const namedController = path.join(dir, 'controllers', 'named_manager.p');
    expect(
      def(ws, namedController, '^self.blog.listPublished', 0, '^self.blog.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(blog), posOf(blog, '@listPublished', 0, 1).line]]);

    const aliasController = path.join(dir, 'controllers', 'alias_manager.p');
    expect(
      def(ws, aliasController, '^self.item.listPublished', 0, '^self.item.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(blog), posOf(blog, '@listPublished', 0, 1).line]]);

    const conflictController = path.join(dir, 'controllers', 'conflict_manager.p');
    expect(
      def(ws, conflictController, '^self.item.listPublished', 0, '^self.item.'.length),
    ).toEqual([]);
    expect(
      hoverText(ws, conflictController, '^self.item', 0, '^self.'.length),
    ).toBeUndefined();

    const mixedController = path.join(dir, 'controllers', 'mixed_manager.p');
    expect(
      def(ws, mixedController, '^self.blog.listPublished', 0, '^self.blog.'.length),
    ).toEqual([]);
    expect(
      hoverText(ws, mixedController, '^self.blog.listPublished', 0, '^self.blog.'.length),
    ).toBeUndefined();
    expect(
      def(ws, mixedController, '^self.blog.listPublished', 1, '^self.blog.'.length),
    ).toEqual([]);
    expect(
      def(ws, mixedController, '^self.blog.listPublished', 2, '^self.blog.'.length),
    ).toEqual([]);
    expect(
      def(ws, mixedController, '^self.blog.listPublished', 3, '^self.blog.'.length),
    ).toEqual([]);
    expect(
      def(ws, mixedController, '^self.blog.listPublished', 4, '^self.blog.'.length),
    ).toEqual([]);
    expect(
      def(ws, mixedController, '^self.blog.ping', 0, '^self.blog.'.length),
    ).toEqual([]);
    expect(
      def(ws, mixedController, '^self.blog.listPublished', 5, '^self.blog.listPublished'.length - 1),
    ).toEqual([]);
    expect(
      def(ws, mixedController, '^self.nested.listPublished', 0, '^self.nested.'.length),
    ).toEqual([]);
    expect(
      hoverText(ws, mixedController, '^self.nested', 0, '^self.'.length),
    ).toBeUndefined();
    expect(
      def(ws, mixedController, '^self.blog.listPublished', 6, '^self.blog.'.length),
    ).toEqual([]);
    expect(
      def(ws, mixedController, '^self.blog.listPublished', 7, '^self.blog.'.length),
    ).toEqual([]);
    for (const occurrence of [8, 9, 10, 11]) {
      expect(
        def(ws, mixedController, '^self.blog.listPublished', occurrence, '^self.blog.'.length),
      ).toEqual([]);
    }
    expect(
      hoverText(ws, mixedController, '^self.blog.listPublished', 11, '^self.blog.'.length),
    ).toBeUndefined();
    for (const occurrence of [12, 13]) {
      expect(
        def(ws, mixedController, '^self.blog.listPublished', occurrence, '^self.blog.'.length).map(
          (d) => [d.uri, d.range.start.line],
        ),
      ).toEqual([[uriOf(blog), posOf(blog, '@listPublished', 0, 1).line]]);
    }
    for (const occurrence of [14, 15, 16, 17]) {
      expect(
        def(ws, mixedController, '^self.blog.listPublished', occurrence, '^self.blog.'.length),
      ).toEqual([]);
    }

    const config = path.join(dir, 'app', 'config.p');
    const returnDef = def(ws, config, '^lManager.list', 0, '^lManager.'.length);
    expect(returnDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(controller), posOf(controller, '@list[]', 0, 1).line],
    ]);

    expect(def(ws, controller, '^self.blog.ping', 0, '^self.blog.'.length)).toEqual([]);
    expect(
      hoverText(ws, controller, '^self.blog.ping', 0, '^self.'.length),
    ).toBeUndefined();
  });

  it('F24b: hover показывает алиасы, свойства, ORM-поля и CSQL', () => {
    {
      const { dir, cfg } = setup('f22');
      const ws = openWorkspace(dir, cfg);
      const docs = path.join(dir, 'models', 'profile', 'docs.p');
      const aliasHover = hoverText(ws, docs, 'select $cb.period', 0, 'select $'.length)!;
      expect(aliasHover).toContain('$cb');
      expect(aliasHover).toContain('Тип: aqlProfileCoreAccountsBalances');
      expect(aliasHover).toContain('Вид: алиас модели');
      const propertyHover = hoverText(ws, docs, 'select $cb.period', 0, 'select $cb.'.length)!;
      expect(propertyHover).toContain('$self.period');
      expect(propertyHover).toContain('Владелец: aqlProfileCoreAccountsBalances');
      const teHover = hoverText(ws, docs, '$cb.TE', 0, '$cb.'.length)!;
      expect(teHover).toContain('@GET_TE[]');
      expect(teHover).toContain('Владелец: pfSQLTable');
      expect(teHover).toContain('Вид: свойство');
      const ormHover = hoverText(ws, docs, '$cb.accountID,', 0, '$cb.'.length)!;
      expect(ormHover).toContain('$self.accountID');
      expect(ormHover).toContain('Владелец: aqlProfileCoreAccountsBalances');
      expect(ormHover).toContain('Вид: ORM-поле');
      const moduleHover = hoverText(
        ws,
        docs,
        '$b[$core.accounts.balances]',
        0,
        '$b[$core.accounts.'.length,
      )!;
      expect(moduleHover).toContain('assignModule[balances;');
      expect(moduleHover).toContain('Тип: aqlProfileCoreAccountsBalances');
      expect(moduleHover).toContain('Владелец: aqlProfileCoreAccounts');
      expect(moduleHover).toContain('Вид: свойство модуля');
    }
    {
      const { dir, cfg } = setup('f23');
      const ws = openWorkspace(dir, cfg);
      const exempts = path.join(dir, 'models', 'profile', 'exempts.p');
      const csqlHover = hoverText(ws, exempts, '^CSQL.int', 0, 1)!;
      expect(csqlHover).toContain('CSQL');
      expect(csqlHover).toContain('Тип: pfSQLConnection');
      const intHover = hoverText(ws, exempts, '^CSQL.int', 0, '^CSQL.'.length)!;
      expect(intHover).toContain('@int[aQuery;aSQLOptions;aOptions]');
      expect(intHover).toContain('Класс: pfSQLConnection');
    }
  });

  it('F28: ведёт с target в ^router.assign к методу-маршруту контроллера', () => {
    const { dir, cfg } = setup('f28');
    const ws = openWorkspace(dir, cfg);
    const controller = path.join(dir, 'controllers', 'notifications.p');

    const docsTarget = def(ws, controller, ';docs/notifications', 0, 1);
    expect(docsTarget.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(controller), posOf(controller, '@/docs/notifications', 0, 1).line],
    ]);
    // Переход работает в любой позиции строки target.
    expect(def(ws, controller, ';docs/notifications', 0, ';docs/notifications'.length - 1)).toEqual(
      docsTarget,
    );
    // За закрывающим `]` перехода нет: правый конец диапазона не включается.
    expect(def(ws, controller, ';docs/notifications', 0, ';docs/notifications'.length)).toEqual(
      [],
    );
    // Ведущий слэш и регистр пути нормализуются как в PF2.
    expect(
      def(ws, controller, ';/download/mass-notification-pdf', 0, 2).map((d) => d.range.start.line),
    ).toEqual([posOf(controller, '@/download/mass-notification-pdf<get>', 0, 1).line]);
    expect(
      def(ws, controller, ';Parts/Balance/Year-Services', 0, 1).map(
        (d) => d.range.start.line,
      ),
    ).toEqual([posOf(controller, '@/parts/balance/year-services', 0, 1).line]);
    // ^self.router.assign тоже поддерживается.
    expect(
      def(ws, controller, ';self-route]', 0, 1).map((d) => d.range.start.line),
    ).toEqual([posOf(controller, '@/self-route', 0, 1).line]);
    // Чужой .assign не считается router.assign.
    expect(def(ws, controller, ';other-class-target', 0, 1)).toEqual([]);
  });

  it('F28b: методы-маршруты — HTTP-суффиксы, @BASE, корень, @/DEFAULT и пропуски', () => {
    const { dir, cfg } = setup('f28');
    const ws = openWorkspace(dir, cfg);
    const controller = path.join(dir, 'controllers', 'notifications.p');
    const base = path.join(dir, 'controllers', 'base.p');
    const line = (file: string, needle: string) => posOf(file, needle, 0, 1).line;

    const monthly = def(ws, controller, ';parts/balance/month-services', 0, 1);
    expect(monthly.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(controller), line(controller, '@/parts/balance/month-services<get>')],
      [uriOf(controller), line(controller, '@/parts/balance/month-services<post>')],
    ]);

    expect(
      def(ws, controller, ';base-only', 0, 1).map((d) => [d.uri, d.range.start.line]),
    ).toEqual([[uriOf(base), line(base, '@/base-only')]]);
    expect(
      def(ws, controller, ';base-override', 0, 1).map((d) => [d.uri, d.range.start.line]),
    ).toEqual([[uriOf(controller), line(controller, '@/base-override')]]);

    const split = def(ws, controller, ';split-path', 0, 1);
    expect(split.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(base), line(base, '@/split-path<post>')],
      [uriOf(controller), line(controller, '@/split-path<get>')],
    ]);

    const root = def(ws, controller, 'root; /', 0, 'root; '.length);
    expect(root.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(controller), line(controller, '@/INDEX')],
      [uriOf(controller), line(controller, '@/INDEX<get>')],
      [uriOf(controller), line(controller, '@/<get>')],
      [uriOf(controller), line(controller, '@/[]')],
    ]);

    expect(
      def(ws, controller, ';missing/target', 0, 1).map((d) => d.range.start.line),
    ).toEqual([line(controller, '@/DEFAULT')]);

    // Апостроф в URL-шаблоне не мешает найти разделитель аргументов.
    expect(
      def(ws, controller, ';docs/notifications]', 0, 1).map((d) => d.range.start.line),
    ).toEqual([line(controller, '@/docs/notifications')]);

    for (const needle of UNSUPPORTED_ROUTE_TARGETS) {
      expect(def(ws, controller, needle, 0, 1), needle).toEqual([]);
    }
    // URL-шаблон (первый аргумент) не ведёт к методу-маршруту.
    expect(def(ws, controller, 'docs/notifications/:template', 0, 1)).toEqual([]);
  });

  it('F28c: document links подчёркивают однозначный target и пропускают split-path', () => {
    const { dir, cfg } = setup('f28');
    const ws = openWorkspace(dir, cfg);
    const controller = path.join(dir, 'controllers', 'notifications.p');
    const base = path.join(dir, 'controllers', 'base.p');
    const file = ws.findFileByUri(uriOf(controller))!;
    const project = ws.getProjects()[0];
    const text = fs.readFileSync(controller, 'utf8');
    const links = getDocumentLinks(file, project);
    const rangeOf = (needle: string, length: number) => {
      const start = text.indexOf(needle) + 1;
      return {
        start: offsetToPosition(text, start),
        end: offsetToPosition(text, start + length),
      };
    };

    expect(links).toHaveLength(11);
    expect(links).toContainEqual({
      range: rangeOf(';docs/notifications', 'docs/notifications'.length),
      target: uriOf(controller),
    });
    expect(links).toContainEqual({
      range: rangeOf(';base-only', 'base-only'.length),
      target: uriOf(base),
    });
    expect(links).toContainEqual({
      range: rangeOf(';base-override', 'base-override'.length),
      target: uriOf(controller),
    });
    expect(links).toContainEqual({
      range: rangeOf(';self-route', 'self-route'.length),
      target: uriOf(controller),
    });
    expect(links.some((link) => link.target === uriOf(controller))).toBe(true);
    expect(links.filter((link) => link.target === uriOf(base))).toHaveLength(1);

    const splitLine = offsetToPosition(text, text.indexOf(';split-path') + 1).line;
    expect(links.some((link) => link.range.start.line === splitLine)).toBe(false);
    for (const needle of [...UNSUPPORTED_ROUTE_TARGETS, ';other-class-target']) {
      const line = offsetToPosition(text, text.indexOf(needle) + 1).line;
      expect(links.some((link) => link.range.start.line === line), needle).toBe(false);
    }
  });

  it('F28d: hover на target показывает метод-маршрут, документацию и кандидаты', () => {
    const { dir, cfg } = setup('f28');
    const ws = openWorkspace(dir, cfg);
    const controller = path.join(dir, 'controllers', 'notifications.p');

    const docsHover = hoverText(ws, controller, ';docs/notifications', 0, 1)!;
    expect(docsHover).toContain('@/docs/notifications[]');
    expect(docsHover).toContain('Показывает документацию уведомлений');
    expect(docsHover).toContain('Класс: NotificationsController');
    expect(docsHover).toContain('Происхождение: проект');

    const baseHover = hoverText(ws, controller, ';base-only', 0, 1)!;
    expect(baseHover).toContain('@/base-only[]');
    expect(baseHover).toContain('Базовый метод-маршрут');
    expect(baseHover).toContain('Класс: BaseController');

    const monthlyHover = hoverText(ws, controller, ';parts/balance/month-services', 0, 1)!;
    expect(monthlyHover).toContain('@/parts/balance/month-services<get>[aRequest]');
    expect(monthlyHover).toContain('@/parts/balance/month-services<post>[aRequest]');
    expect(monthlyHover).toContain('Класс: NotificationsController');

    const splitHover = hoverText(ws, controller, ';split-path', 0, 1)!;
    expect(splitHover).toContain('@/split-path<get>[aRequest]');
    expect(splitHover).toContain('@/split-path<post>[aRequest]');
    expect(splitHover).toContain('Класс: NotificationsController');
    expect(splitHover).toContain('Класс: BaseController');

    expect(hoverText(ws, controller, ';missing/target', 0, 1)).toContain('@/DEFAULT[]');
    expect(hoverText(ws, controller, ';self-route', 0, 1)).toContain('@/self-route[]');
    const commentedHover = hoverText(ws, controller, ';commented', 0, 1)!;
    expect(commentedHover).toContain('@/commented[]');
    expect(commentedHover).toContain('Комментарий заголовка');
    for (const needle of UNSUPPORTED_ROUTE_TARGETS) {
      expect(hoverText(ws, controller, needle, 0, 1), needle).toBeUndefined();
    }
    expect(hoverText(ws, controller, 'docs/notifications/:template', 0, 1)).toBeUndefined();
    expect(hoverText(ws, controller, ';docs/notifications', 0, ';docs/notifications'.length)).toBeUndefined();
  });

  it('F28e: без @/DEFAULT пустой target не ведёт, не подчёркивается и не даёт hover', () => {
    const { dir, cfg } = setup('f28');
    const ws = openWorkspace(dir, cfg);
    const controller = path.join(dir, 'controllers', 'no_default.p');
    const file = ws.findFileByUri(uriOf(controller))!;
    const project = ws.getProjects()[0];
    const text = fs.readFileSync(controller, 'utf8');
    const links = getDocumentLinks(file, project);

    expect(
      def(ws, controller, ';present', 0, 1).map((d) => [d.uri, d.range.start.line]),
    ).toEqual([[uriOf(controller), posOf(controller, '@/present', 0, 1).line]]);
    expect(hoverText(ws, controller, ';present', 0, 1)).toContain('@/present[]');
    expect(links).toHaveLength(1);
    expect(links[0]).toEqual({
      range: {
        start: offsetToPosition(text, text.indexOf(';present') + 1),
        end: offsetToPosition(text, text.indexOf(';present') + 1 + 'present'.length),
      },
      target: uriOf(controller),
    });

    expect(def(ws, controller, ';missing', 0, 1)).toEqual([]);
    expect(hoverText(ws, controller, ';missing', 0, 1)).toBeUndefined();
    const missingLine = offsetToPosition(text, text.indexOf(';missing') + 1).line;
    expect(links.some((link) => link.range.start.line === missingLine)).toBe(false);
  });

  it('F29: $obj.method ведёт к методу через PF2-цепочку и не перекрывает поле', () => {
    const { dir, cfg } = setup('f29');
    const ws = openWorkspace(dir, cfg);
    const core = path.join(dir, 'models', 'core.p');
    const profile = path.join(dir, 'models', 'profile', 'profile.p');
    const baseProfile = path.join(dir, 'models', 'profile', 'base_profile.p');
    const structs = path.join(dir, 'models', 'profile', 'structs.p');

    const methodLine = posOf(profile, '@buildSummary', 0, 1).line;
    expect(
      def(ws, core, 'buildSummary]', 0, 0).map((d) => [d.uri, d.range.start.line]),
    ).toEqual([[uriOf(profile), methodLine]]);
    expect(
      def(ws, core, 'aliasProfile.buildSummary', 0, 'aliasProfile.'.length).map(
        (d) => [d.uri, d.range.start.line],
      ),
    ).toEqual([[uriOf(profile), methodLine]]);
    expect(
      def(ws, core, 'profile.baseMethod', 0, 'profile.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(baseProfile), posOf(baseProfile, '@baseMethod', 0, 1).line]]);
    expect(
      def(ws, core, 'profile.mixinMethod', 0, 'profile.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(structs), posOf(structs, '@mixinMethod', 0, 1).line]]);

    expect(
      def(ws, profile, '$self.pendingField', 0, '$self.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(profile), posOf(profile, '@pendingField', 0, 1).line]]);
    expect(
      def(ws, profile, '$self.withField', 0, '$self.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([
      [uriOf(profile), posOf(profile, '$self.withField[', 0, '$self.'.length).line],
      [uriOf(profile), posOf(profile, '$self.withField[', 1, '$self.'.length).line],
    ]);
    expect(
      def(ws, profile, '$self.buildSummary', 0, '$self.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(profile), methodLine]]);
    expect(
      def(ws, profile, '$.buildSummary', 0, '$.'.length).map((d) => [d.uri, d.range.start.line]),
    ).toEqual([[uriOf(profile), methodLine]]);

    const hover = hoverText(ws, core, 'buildSummary]', 0, 0)!;
    expect(hover).toContain('@buildSummary[aOptions]');
    expect(hover).toContain('Сводка профиля');
    expect(hover).toContain('Хвост buildSummary');
    expect(hover).toContain('Класс: Profile');

    const fieldHover = hoverText(ws, profile, '$self.withField', 0, '$self.'.length)!;
    expect(fieldHover).toContain('$self.withField');
    expect(fieldHover).toContain('Владелец: Profile');
    expect(fieldHover).not.toContain('@withField[]');

    // У каталожного метода definition пустой, references ищут вхождения, а hover использует каталог.
    expect(
      def(ws, core, '$lDate.now', 0, '$lDate.'.length),
    ).toEqual([]);
    expect(
      getReferences(ws, uriOf(core), posOf(core, '$lDate.now', 0, '$lDate.'.length), true).map(
        (ref) => [ref.uri, ref.range.start],
      ),
    ).toEqual([[uriOf(core), posOf(core, '$lDate.now', 0, '$lDate.'.length)]]);
    const catalogHover = hoverText(ws, core, '$lDate.now', 0, '$lDate.'.length)!;
    expect(catalogHover).toContain('^date::now[]');
    expect(catalogHover).toContain('Класс: date');
    expect(catalogHover).toContain('каталог');

    // Поле в наследнике не перехватывает чтение метода у базового класса.
    expect(
      def(ws, core, '$lBase.sharedField', 0, '$lBase.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(baseProfile), posOf(baseProfile, '@sharedField', 0, 1).line]]);
    const childProfile = path.join(dir, 'models', 'profile', 'child_profile.p');
    expect(
      def(ws, core, '$lChild.sharedField', 0, '$lChild.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([
      [uriOf(childProfile), posOf(childProfile, '$self.sharedField[', 0, '$self.'.length).line],
    ]);
  });

  it('F29b: references и запись $obj.method — метод отдельно от ключей и записей полей', () => {
    const { dir, cfg } = setup('f29');
    const ws = openWorkspace(dir, cfg);
    const core = path.join(dir, 'models', 'core.p');
    const profile = path.join(dir, 'models', 'profile', 'profile.p');
    const profilePath = fs.realpathSync(profile);
    const corePath = fs.realpathSync(core);
    const methodLine = posOf(profile, '@buildSummary', 0, 1).line;

    const methodRefs = getReferences(
      ws,
      uriOf(profile),
      posOf(profile, '@buildSummary', 0, 1),
      true,
    );
    const refKeys = methodRefs.map(
      (ref) => `${new URL(ref.uri).pathname}|${ref.range.start.line}|${ref.range.start.character}`,
    );
    const expectedCoreRead = (needle: string, delta: number) => {
      const pos = posOf(core, needle, 0, delta);
      return `${corePath}|${pos.line}|${pos.character}`;
    };
    expect(refKeys).toContain(`${profilePath}|${methodLine}|${posOf(profile, '@buildSummary', 0, 1).character}`);
    expect(refKeys).toContain(
      expectedCoreRead('buildSummary]', 0),
    );
    expect(refKeys).toContain(
      expectedCoreRead('aliasProfile.buildSummary', 'aliasProfile.'.length),
    );
    expect(refKeys).toContain(
      expectedCoreRead(
        '$.buildSummary[$core.example.forms.profile.buildSummary]',
        '$.buildSummary[$core.example.forms.profile.'.length,
      ),
    );
    // Запись $lProfile.buildSummary[...] и ключ $.buildSummary[...] — не метод.
    expect(refKeys).not.toContain(
      expectedCoreRead('$lProfile.buildSummary[1]', '$lProfile.'.length),
    );
    expect(refKeys).not.toContain(
      expectedCoreRead('$.buildSummary[$core.example.forms.profile.buildSummary]', 2),
    );
    const callPos = posOf(profile, '^self.buildSummary[]', 0, '^self.'.length);
    const readRefs = getReferences(
      ws,
      uriOf(core),
      posOf(core, 'buildSummary]', 0, 0),
      true,
    );
    expect(
      readRefs.some(
        (ref) =>
          ref.uri === uriOf(profile) &&
          ref.range.start.line === callPos.line &&
          ref.range.start.character === callPos.character,
      ),
    ).toBe(true);
    expect(
      def(ws, core, '$lProfile.buildSummary[1]', 0, '$lProfile.'.length),
    ).toEqual([]);
    const writeDef = def(ws, profile, '$self.withField[', 0, '$self.'.length);
    expect(writeDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(profile), posOf(profile, '$self.withField[', 0, '$self.'.length).line],
      [uriOf(profile), posOf(profile, '$self.withField[', 1, '$self.'.length).line],
    ]);
    expect(writeDef.some((d) => d.range.start.line === posOf(profile, '@withField', 0, 1).line)).toBe(false);
  });

  it('F30: core в цепочке ведёт к @CLASS корня, references фильтруют по корню', () => {
    const { dir, cfg } = setup('f30');
    const ws = openWorkspace(dir, cfg);
    const aMod = path.join(dir, 'models', 'a_mod.p');
    const bMod = path.join(dir, 'models', 'b_mod.p');
    const rootA = path.join(dir, 'models', 'root_a.p');
    const rootB = path.join(dir, 'models', 'root_b.p');
    const holder = path.join(dir, 'models', 'holder.p');
    const line = (file: string, needle: string, occurrence = 0, delta = 1) =>
      posOf(file, needle, occurrence, delta).line;

    const rootALine = line(rootA, 'RootA');
    const rootBLine = line(rootB, 'RootB');
    const checkA = (defs: ReturnType<typeof def>) =>
      expect(defs.map((d) => [d.uri, d.range.start.line])).toEqual([
        [uriOf(rootA), rootALine],
      ]);
    const checkB = (defs: ReturnType<typeof def>) =>
      expect(defs.map((d) => [d.uri, d.range.start.line])).toEqual([
        [uriOf(rootB), rootBLine],
      ]);

    checkA(def(ws, aMod, '^core.amod.get', 0, 1));
    checkA(def(ws, aMod, '$x1[$core.amod.get]', 0, '$x1[$'.length + 1));
    checkA(def(ws, aMod, '$x2[$self.core.amod.get]', 0, '$x2[$self.'.length));
    checkA(def(ws, aMod, '$x3[$.core.amod.get]', 0, '$x3[$.' .length));
    checkA(def(ws, aMod, '$x4[$aOptions.core.amod.get]', 0, '$x4[$aOptions.'.length));
    checkA(def(ws, aMod, '$x5[^self.core.amod.get', 0, '$x5[^self.'.length));
    checkA(def(ws, holder, '$value[$core.amod.get]', 0, '$value[$'.length + 1));
    checkB(def(ws, bMod, '^core.bmod.get', 0, 1));
    checkB(def(ws, bMod, '$b1[$core.bmod.get]', 0, '$b1[$'.length + 1));
    checkB(def(ws, bMod, '$b2[$self.core.bmod.get]', 0, '$b2[$self.'.length));

    const refLines = (locs: Array<{ uri: string; range: { start: { line: number } } }>) =>
      locs.map((loc) => [loc.uri, loc.range.start.line]);
    const expectedA = [
      [uriOf(rootA), rootALine],
      [uriOf(aMod), line(aMod, '^core.amod.get', 0, 1)],
      [uriOf(aMod), line(aMod, '$x1[$core.amod.get]', 0, '$x1[$'.length + 1)],
      [uriOf(aMod), line(aMod, '$x2[$self.core.amod.get]', 0, '$x2[$self.'.length)],
      [uriOf(aMod), line(aMod, '$x3[$.core.amod.get]', 0, '$x3[$.' .length)],
      [uriOf(aMod), line(aMod, '$x4[$aOptions.core.amod.get]', 0, '$x4[$aOptions.'.length)],
      [uriOf(aMod), line(aMod, '$x5[^self.core.amod.get', 0, '$x5[^self.'.length)],
      [uriOf(holder), line(holder, '$value[$core.amod.get]', 0, '$value[$'.length + 1)],
    ];
    const aRefs = refs(ws, aMod, '^core.amod.get', 0, 1);
    expect(refLines(aRefs)).toEqual(expect.arrayContaining(expectedA));
    expect(aRefs.every((loc) => loc.uri !== uriOf(bMod) && loc.uri !== uriOf(rootB))).toBe(true);

    const bRefs = refs(ws, bMod, '^core.bmod.get', 0, 1);
    expect(refLines(bRefs)).toEqual(
      expect.arrayContaining([
        [uriOf(rootB), rootBLine],
        [uriOf(bMod), line(bMod, '^core.bmod.get', 0, 1)],
        [uriOf(bMod), line(bMod, '$b1[$core.bmod.get]', 0, '$b1[$'.length + 1)],
        [uriOf(bMod), line(bMod, '$b2[$self.core.bmod.get]', 0, '$b2[$self.'.length)],
      ]),
    );
    expect(bRefs.every((loc) => loc.uri !== uriOf(aMod) && loc.uri !== uriOf(rootA))).toBe(true);

    const rootARefs = getReferences(ws, uriOf(rootA), posOf(rootA, 'RootA', 0, 1), true);
    expect(refLines(rootARefs)).toEqual(expect.arrayContaining(expectedA));
    expect(rootARefs.every((loc) => loc.uri !== uriOf(bMod) && loc.uri !== uriOf(rootB))).toBe(true);
    const rootBRefs = getReferences(ws, uriOf(rootB), posOf(rootB, 'RootB', 0, 1), true);
    expect(refLines(rootBRefs)).toEqual(
      expect.arrayContaining([
        [uriOf(rootB), rootBLine],
        [uriOf(bMod), line(bMod, '^core.bmod.get', 0, 1)],
        [uriOf(bMod), line(bMod, '$b1[$core.bmod.get]', 0, '$b1[$'.length + 1)],
        [uriOf(bMod), line(bMod, '$b2[$self.core.bmod.get]', 0, '$b2[$self.'.length)],
      ]),
    );
    expect(rootBRefs.every((loc) => loc.uri !== uriOf(aMod) && loc.uri !== uriOf(rootA))).toBe(true);

    // Без корня сохраняется прежнее разрешение поля core.
    const plainHolder = path.join(dir, 'models', 'plain_holder.p');
    expect(
      def(ws, plainHolder, '$value[$self.core', 0, '$value[$self.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([
      [uriOf(plainHolder), posOf(plainHolder, '$self.core[1]', 0, '$self.'.length).line],
    ]);
  });

  it('F31: общий модуль с двумя корнями ведёт к обоим @CLASS и фильтрует references', () => {
    const { dir, cfg } = setup('f31');
    const ws = openWorkspace(dir, cfg);
    const shared = path.join(dir, 'models', 'shared.p');
    const rootOne = path.join(dir, 'models', 'root_one.p');
    const rootTwo = path.join(dir, 'models', 'root_two.p');
    const rootOneLine = posOf(rootOne, 'RootOne', 0, 1).line;
    const rootTwoLine = posOf(rootTwo, 'RootTwo', 0, 1).line;
    const coreLine = posOf(shared, '$value[$core.shared.get]', 0, '$value[$'.length + 1).line;

    expect(
      def(ws, shared, '$value[$core.shared.get]', 0, '$value[$'.length + 1).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([
      [uriOf(rootOne), rootOneLine],
      [uriOf(rootTwo), rootTwoLine],
    ]);

    const coreRefs = refs(ws, shared, '$value[$core.shared.get]', 0, '$value[$'.length + 1);
    expect(coreRefs.map((r) => [r.uri, r.range.start.line])).toEqual([
      [uriOf(rootOne), rootOneLine],
      [uriOf(rootTwo), rootTwoLine],
      [uriOf(shared), coreLine],
    ]);

    const rootOneRefs = getReferences(ws, uriOf(rootOne), posOf(rootOne, 'RootOne', 0, 1), true);
    expect(rootOneRefs.map((r) => [r.uri, r.range.start.line])).toEqual([
      [uriOf(rootOne), rootOneLine],
      [uriOf(shared), coreLine],
    ]);
    const rootTwoRefs = getReferences(ws, uriOf(rootTwo), posOf(rootTwo, 'RootTwo', 0, 1), true);
    expect(rootTwoRefs.map((r) => [r.uri, r.range.start.line])).toEqual([
      [uriOf(rootTwo), rootTwoLine],
      [uriOf(shared), coreLine],
    ]);
  });

  it('F32: core во всех формах даёт одинаковые типы, hover и определения корней', () => {
    const { dir, cfg } = setup('f32');
    const ws = openWorkspace(dir, cfg);
    const ctrl = path.join(dir, 'models', 'unknown_ctrl.p');
    const rootA = path.join(dir, 'models', 'root_a.p');
    const rootB = path.join(dir, 'models', 'root_b.p');
    const rootALine = posOf(rootA, 'RootA', 0, 1).line;
    const rootBLine = posOf(rootB, 'RootB', 0, 1).line;

    const checkCore = (needle: string, delta: number) => {
      const defs = def(ws, ctrl, needle, 0, delta);
      expect(defs.map((d) => [d.uri, d.range.start.line]), needle).toEqual([
        [uriOf(rootA), rootALine],
        [uriOf(rootB), rootBLine],
      ]);
      const hover = hoverText(ws, ctrl, needle, 0, delta) ?? '';
      expect(hover, needle).toContain('Тип: RootA | RootB');
    };

    checkCore('$.parseCBCList[$core.amod.get]', '$.parseCBCList[$'.length + 1);
    checkCore('$a[$core.amod.get]', '$a[$'.length + 1);
    checkCore('$b[$self.core.amod.get]', '$b[$self.'.length);
    checkCore('$c[$.core.amod.get]', '$c[$.' .length);
    checkCore('$d[$aOptions.core.amod.get]', '$d[$aOptions.'.length);
    checkCore('$e[^core.amod.get', '$e[^'.length);
    checkCore('$f[^self.core.amod.get', '$f[^self.'.length);
  });

  it('returns empty answers for dynamic calls, ^process/^eval, but navigates ordinary variables', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    fs.writeFileSync(path.join(dir, 'target.p'), '@CLASS\nTarget\n');
    fs.writeFileSync(
      path.join(dir, 'page.p'),
      [
        '@CLASS',
        'X',
        '@y[]',
        'body',
        '@main[]',
        '$v[x]',
        '$v',
        '^process{ ^X:y[] }',
        '^eval(^X:y[])',
        '^process{ ^use[target.p] }',
        '^unknown:missing[]',
      ].join('\n') + '\n',
    );
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'page.p');
    expect(ws.getProjects()[0].getEdges().some((e) => e.targetPath.endsWith('target.p'))).toBe(false);
    const vDef = def(ws, page, '$v', 0, 0);
    expect(vDef).toHaveLength(1);
    expect(vDef[0].range.start.line).toBe(5);
    expect(refs(ws, page, '$v', 0, 0).map((r) => r.range.start.line)).toEqual([5, 6]);
    expect(def(ws, page, 'missing', 0, 1)).toEqual([]);
    expect(refs(ws, page, 'unknown', 0, 1)).toEqual([]);
    // Внутренние вызовы ^process / ^eval — динамический код: без переходов и ссылок.
    const yCalls = ws
      .findFileByUri(uriOf(page))!
      .parse.symbols.calls.filter((c) => c.methodName === 'y');
    expect(yCalls).toHaveLength(2);
    for (const call of yCalls) {
      const methodPos = offsetToPosition(
        fs.readFileSync(page, 'utf8'),
        call.methodRange.start + 1,
      );
      const classPos = offsetToPosition(
        fs.readFileSync(page, 'utf8'),
        call.classRange!.start + 1,
      );
      expect(getDefinition(ws, uriOf(page), methodPos)).toEqual([]);
      expect(getReferences(ws, uriOf(page), methodPos, true)).toEqual([]);
      expect(getDefinition(ws, uriOf(page), classPos)).toEqual([]);
      expect(getReferences(ws, uriOf(page), classPos, true)).toEqual([]);
    }
  });

  it('F33: bare-получатель разрешается как свойство $self для @GET_ и модулей PF2', () => {
    const { dir, cfg } = setup('f33');
    const ws = openWorkspace(dir, cfg);
    const host = path.join(dir, 'models', 'host.p');
    const connection = path.join(dir, 'models', 'sql', 'connection.p');
    const moduleImpl = path.join(dir, 'models', 'module_impl.p');
    const getterLine = posOf(host, '@GET_CSQL[]', 0, 2).line;
    const transactionLine = posOf(connection, '@transaction', 0, 1).line;
    const pingLine = posOf(moduleImpl, '@ping[]', 0, 1).line;
    const bareCallLine = posOf(host, '^CSQL.transaction', 0, 1).line;
    const selfCallLine = posOf(host, '^self.CSQL.transaction', 0, 1).line;
    const beforeWriteCallLine = posOf(host, '^CSQL.transaction', 1, 1).line;
    const bareModuleLine = posOf(host, '^mod.ping', 0, 1).line;
    const selfModuleLine = posOf(host, '^self.mod.ping', 0, 1).line;
    const shadowCallLines = [2, 3, 4].map(
      (occurrence) => posOf(host, '^CSQL.transaction', occurrence, 1).line,
    );

    const bareReceiverDef = def(ws, host, '^CSQL.transaction', 0, 1);
    expect(bareReceiverDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(host), getterLine],
    ]);
    const selfReceiverDef = def(ws, host, '^self.CSQL.transaction', 0, '^self.'.length);
    expect(selfReceiverDef).toEqual(bareReceiverDef);

    const bareMethodDef = def(ws, host, '^CSQL.transaction', 0, '^CSQL.'.length);
    expect(bareMethodDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(connection), transactionLine],
    ]);
    const selfMethodDef = def(ws, host, '^self.CSQL.transaction', 0, '^self.CSQL.'.length);
    expect(selfMethodDef).toEqual(bareMethodDef);

    const bareReceiverHover = hoverText(ws, host, '^CSQL.transaction', 0, 1)!;
    expect(bareReceiverHover).toContain('@GET_CSQL[]');
    expect(bareReceiverHover).toContain('Вид: свойство');
    expect(bareReceiverHover).toBe(
      hoverText(ws, host, '^self.CSQL.transaction', 0, '^self.'.length),
    );
    const bareMethodHover = hoverText(ws, host, '^CSQL.transaction', 0, '^CSQL.'.length)!;
    expect(bareMethodHover).toContain('@transaction[aBody]');
    expect(bareMethodHover).toContain('Класс: pfSQLConnection');
    expect(bareMethodHover).toBe(
      hoverText(ws, host, '^self.CSQL.transaction', 0, '^self.CSQL.'.length),
    );

    const getterRefs = getReferences(
      ws,
      uriOf(host),
      posOf(host, '@GET_CSQL[]', 0, 2),
      true,
    );
    const getterRefLines = getterRefs.map((r) => r.range.start.line);
    expect(getterRefLines).toEqual(
      expect.arrayContaining([getterLine, bareCallLine, selfCallLine, beforeWriteCallLine]),
    );
    for (const line of shadowCallLines) {
      expect(getterRefLines).not.toContain(line);
    }
    const shadowWriteLines = [
      posOf(host, '$CSQL[^hash::create[]]', 0, 1).line,
      posOf(host, '$CSQL[^hash::create[]]', 1, 1).line,
      posOf(host, '$CSQL[$undefinedValue]', 0, 1).line,
    ];
    for (const line of shadowWriteLines) {
      expect(getterRefLines).not.toContain(line);
    }
    const bareGetterRefs = getReferences(
      ws,
      uriOf(host),
      posOf(host, '^CSQL.transaction', 0, 1),
      true,
    );
    expect(bareGetterRefs).toEqual(getterRefs);

    const transactionRefs = getReferences(
      ws,
      uriOf(connection),
      posOf(connection, '@transaction', 0, 1),
      true,
    );
    const transactionRefLines = transactionRefs
      .filter((r) => r.uri === uriOf(host))
      .map((r) => r.range.start.line);
    expect(transactionRefLines).toEqual(
      expect.arrayContaining([bareCallLine, selfCallLine, beforeWriteCallLine]),
    );
    for (const line of shadowCallLines) {
      expect(transactionRefLines).not.toContain(line);
    }

    // PF2-модуль как bare-получатель совпадает с ^self.mod.
    const bareModuleDef = def(ws, host, '^mod.ping', 0, 1);
    const selfModuleDef = def(ws, host, '^self.mod.ping', 0, '^self.'.length);
    expect(bareModuleDef).toEqual(selfModuleDef);
    expect(bareModuleDef.map((d) => d.uri)).toEqual(
      expect.arrayContaining([uriOf(host), uriOf(moduleImpl)]),
    );
    expect(
      def(ws, host, '^mod.ping', 0, '^mod.'.length).map((d) => [d.uri, d.range.start.line]),
    ).toEqual([[uriOf(moduleImpl), pingLine]]);
    expect(
      def(ws, host, '^self.mod.ping', 0, '^self.mod.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(moduleImpl), pingLine]]);
    expect(hoverText(ws, host, '^mod.ping', 0, 1)).toContain(
      'assignModule[mod;models/module_impl.p@ModuleImpl]',
    );
    expect(hoverText(ws, host, '^mod.ping', 0, '^mod.'.length)).toContain('@ping[]');
    expect(hoverText(ws, host, '^self.mod.ping', 0, '^self.'.length)).toContain(
      'assignModule[mod;models/module_impl.p@ModuleImpl]',
    );
    const moduleRefs = refs(ws, host, '^self.mod.ping', 0, '^self.'.length);
    const moduleRefLines = moduleRefs
      .filter((r) => r.uri === uriOf(host))
      .map((r) => r.range.start.line);
    expect(moduleRefLines).toEqual(
      expect.arrayContaining([bareModuleLine, selfModuleLine]),
    );

    // До записи переменной при @OPTIONS locals вызов ещё не перекрыт свойством.
    expect(
      def(ws, host, '^CSQL.transaction', 1, '^CSQL.'.length).map((d) => d.range.start.line),
    ).toEqual([transactionLine]);
    expect(
      def(ws, host, '^CSQL.transaction', 1, 1).map((d) => [d.uri, d.range.start.line]),
    ).toEqual([[uriOf(host), getterLine]]);
    // Реальная локальная переменная с тем же именем перекрывает свойство.
    expect(def(ws, host, '^CSQL.transaction', 2, '^CSQL.'.length)).toEqual([]);
    expect(def(ws, host, '^CSQL.transaction', 2, 1).map((d) => d.range.start.line)).toEqual([
      posOf(host, '$CSQL[^hash::create[]]', 1, 1).line,
    ]);
    expect(def(ws, host, '^CSQL.transaction', 3, '^CSQL.'.length)).toEqual([]);
    expect(def(ws, host, '^CSQL.transaction', 4, '^CSQL.'.length)).toEqual([]);
    expect(
      def(ws, host, '^CSQL.transaction', 4, 1).some((d) => d.range.start.line === getterLine),
    ).toBe(false);

    // Неявный $result — локальная переменная, а не свойство @GET_result.
    expect(def(ws, host, '^result.transaction', 0, '^result.'.length)).toEqual([]);

    // @SET_-свойство без метода-геттера: hover и code actions совпадают с $self-формой.
    const writeOnlyHover = hoverText(ws, host, '^writeOnly.transaction', 0, 1)!;
    expect(writeOnlyHover).toContain('@SET_writeOnly[aValue]');
    expect(writeOnlyHover).toBe(
      hoverText(ws, host, '^self.writeOnly.transaction', 0, '^self.'.length),
    );

    // Экспортированное поле берёт тип из исходного поля и ведёт к своему объявлению.
    const exportedBindingLine = posOf(host, '$.exported[', 0, 2).line;
    const exportedReceiverDef = def(ws, host, '^exported.transaction', 0, 1);
    const selfExportedReceiverDef = def(
      ws,
      host,
      '^self.exported.transaction',
      0,
      '^self.'.length,
    );
    expect(exportedReceiverDef).toEqual(selfExportedReceiverDef);
    expect(exportedReceiverDef.map((d) => [d.uri, d.range.start.line])).toEqual([
      [uriOf(host), exportedBindingLine],
    ]);
    expect(
      def(ws, host, '^exported.transaction', 0, '^exported.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(connection), transactionLine]]);
    expect(
      def(ws, host, '^self.exported.transaction', 0, '^self.exported.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(connection), transactionLine]]);
    expect(
      refs(ws, host, '^exported.transaction', 0, 1).map((r) => [r.uri, r.range.start.line]),
    ).toEqual(
      refs(ws, host, '^self.exported.transaction', 0, '^self.'.length).map((r) => [
        r.uri,
        r.range.start.line,
      ]),
    );

    // Тип из метода-геттера важнее записи одноимённого поля: обе формы без типа не разрешаются.
    expect(def(ws, host, '^CSQL.transaction', 5, '^CSQL.'.length)).toEqual([]);
    expect(def(ws, host, '^self.CSQL.transaction', 1, '^self.CSQL.'.length)).toEqual([]);
  });

  it('F34: resolves classDef literals outside assignModule in hashes and calls', () => {
    const { dir, cfg } = setup('f34');
    const ws = openWorkspace(dir, cfg);
    const project = ws.getProjects()[0];
    const page = path.join(dir, 'page.p');
    const pageUri = uriOf(page);
    const pageFile = ws.findFileByUri(pageUri)!;
    const pageText = fs.readFileSync(page, 'utf8');
    const accounts = path.join(dir, 'models', 'profile', 'accounts.p');
    const accountsUri = uriOf(accounts);
    const accountsText = fs.readFileSync(accounts, 'utf8');
    const assignUser = path.join(dir, 'assign_user.p');
    const assignUserUri = uriOf(assignUser);
    const assignUserText = fs.readFileSync(assignUser, 'utf8');

    const validLiterals: Array<{ text: string; target: string; className: string }> = [
      {
        text: 'models/profile/accounts.p@aqlProfileCompanyAccounts',
        target: accounts,
        className: 'aqlProfileCompanyAccounts',
      },
      {
        text: 'models/profile/cao_profile.p@aqlCAOProfile',
        target: path.join(dir, 'models', 'profile', 'cao_profile.p'),
        className: 'aqlCAOProfile',
      },
      {
        text: 'models/profile/msk_metaprofile.p@aqlMSKMetaprofile',
        target: path.join(dir, 'models', 'profile', 'msk_metaprofile.p'),
        className: 'aqlMSKMetaprofile',
      },
      {
        text: 'pf2/lib/web/middleware.p@pfCommonMiddleware',
        target: path.join(dir, 'pf2', 'lib', 'web', 'middleware.p'),
        className: 'pfCommonMiddleware',
      },
      {
        text: 'controllers/profile/api.p@aqlProfileAPI',
        target: path.join(dir, 'controllers', 'profile', 'api.p'),
        className: 'aqlProfileAPI',
      },
      {
        text: 'models/profile/service.p@ServiceModule',
        target: path.join(dir, 'models', 'profile', 'service.p'),
        className: 'ServiceModule',
      },
      {
        text: 'models/profile/utils.p@UtilsModule',
        target: path.join(dir, 'models', 'profile', 'utils.p'),
        className: 'UtilsModule',
      },
      {
        text: 'controllers/command.p@AppCommand',
        target: path.join(dir, 'controllers', 'command.p'),
        className: 'AppCommand',
      },
      {
        text: 'profile/cp_accounts.p@aqlCPAccounts',
        target: path.join(dir, 'cp', 'profile', 'cp_accounts.p'),
        className: 'aqlCPAccounts',
      },
      {
        text: '/models/profile/cao_profile.p@aqlCAOProfile',
        target: path.join(dir, 'models', 'profile', 'cao_profile.p'),
        className: 'aqlCAOProfile',
      },
    ];

    for (const literal of validLiterals) {
      const pathDef = def(ws, page, literal.text, 0, 1);
      expect(pathDef.map((d) => [d.uri, d.range.start])).toEqual([
        [uriOf(literal.target), { line: 0, character: 0 }],
      ]);
      const classDef = def(
        ws,
        page,
        literal.text,
        0,
        literal.text.indexOf('@') + 1,
      );
      expect(classDef.map((d) => [d.uri, d.range.start])).toEqual([
        [uriOf(literal.target), posOf(literal.target, literal.className)],
      ]);
    }

    const ctorLiteral = 'models/profile/accounts.p@aqlProfileCompanyAccounts::create';
    const ctorStart = pageText.indexOf(ctorLiteral);
    const ctorLinkStart = offsetToPosition(pageText, ctorStart);
    const links = getDocumentLinks(pageFile, project);
    expect(links).toHaveLength(14);
    expect(
      links.find(
        (link) =>
          link.range.start.line === ctorLinkStart.line &&
          link.range.start.character === ctorLinkStart.character,
      ),
    ).toEqual({
      range: {
        start: ctorLinkStart,
        end: offsetToPosition(pageText, ctorStart + ctorLiteral.length),
      },
      target: accountsUri,
    });
    expect(
      def(ws, page, ctorLiteral, 0, ctorLiteral.indexOf('@') + 1).map((d) => [
        d.uri,
        d.range.start,
      ]),
    ).toEqual([[accountsUri, posOf(accounts, 'aqlProfileCompanyAccounts')]]);
    expect(def(ws, page, ctorLiteral, 0, ctorLiteral.indexOf('create'))).toEqual([]);
    expect(def(ws, page, ctorLiteral, 0, ctorLiteral.indexOf('::'))).toEqual([]);
    expect(def(ws, page, ctorLiteral, 0, ctorLiteral.indexOf('::') + 1)).toEqual([]);

    const accountsLiteral = 'models/profile/accounts.p@aqlProfileCompanyAccounts';
    const snippet = path.join(dir, 'views', 'snippet.pt');
    const snippetUri = uriOf(snippet);
    const snippetText = fs.readFileSync(snippet, 'utf8');
    const snippetFile = ws.findFileByUri(snippetUri)!;
    const snippetLinks = getDocumentLinks(snippetFile, project);
    expect(snippetLinks).toHaveLength(1);
    expect(snippetLinks[0]!.target).toBe(accountsUri);
    const snippetLiteralStart = snippetText.indexOf(accountsLiteral);
    expect(snippetLinks[0]!.range).toEqual({
      start: offsetToPosition(snippetText, snippetLiteralStart),
      end: offsetToPosition(snippetText, snippetLiteralStart + accountsLiteral.length),
    });
    expect(
      def(ws, snippet, accountsLiteral, 0, 'models/profile/accounts.p@'.length + 1).map(
        (d) => [d.uri, d.range.start],
      ),
    ).toEqual([[accountsUri, posOf(accounts, 'aqlProfileCompanyAccounts')]]);
    const classHover = hoverText(
      ws,
      page,
      accountsLiteral,
      0,
      accountsLiteral.indexOf('@') + 1,
    )!;
    expect(classHover).toContain('@CLASS aqlProfileCompanyAccounts');
    expect(classHover).toContain('Класс: aqlProfileCompanyAccounts');
    expect(classHover).toContain(`Файл: ${fs.realpathSync(accounts)}`);
    expect(classHover).toContain('Класс профиля компании');
    const pathHover = hoverText(ws, page, accountsLiteral, 0, 1)!;
    expect(pathHover).toContain(`Файл: ${fs.realpathSync(accounts)}`);

    const excludedLines = [
      posOf(page, '# models/profile/accounts.p@aqlProfileCompanyAccounts', 0, 1).line,
      posOf(page, '## models/profile/accounts.p@aqlProfileCompanyAccounts', 0, 1).line,
      posOf(page, '^rem{ models/profile/accounts.p@aqlProfileCompanyAccounts', 0, 1).line,
      posOf(page, '<div data-path="models/profile/accounts.p@aqlProfileCompanyAccounts">', 0, 1).line,
      posOf(page, 'prefix$models/profile/accounts.p@aqlProfileCompanyAccounts', 0, 1).line,
      posOf(page, 'accounts.p@aqlProfileCompanyAccounts$suffix', 0, 1).line,
      posOf(page, 'accounts.p@aqlProfileCompanyAccounts^string:upper', 0, 1).line,
      posOf(page, '^process{ $.module[models/profile/accounts.p@aqlProfileCompanyAccounts]', 0, 1).line,
      posOf(page, '^eval{ $.module[models/profile/accounts.p@aqlProfileCompanyAccounts]', 0, 1).line,
      posOf(page, '^if($ok){ models/profile/accounts.p@aqlProfileCompanyAccounts }', 0, 1).line,
      posOf(page, '^if($ok){ ^noop[] models/profile/accounts.p@aqlProfileCompanyAccounts }', 0, 1).line,
      posOf(page, '^block[]{', 0, 1).line + 1,
      posOf(page, '$self.dynSpacePrefix[$var models/profile/accounts.p@aqlProfileCompanyAccounts]', 0, 1).line,
      posOf(page, '$self.dynSpaceSuffix[models/profile/accounts.p@aqlProfileCompanyAccounts $suffix]', 0, 1).line,
      posOf(page, 'see models/profile/accounts.p@aqlProfileCompanyAccounts', 0, 1).line,
      posOf(page, 'sub/dup.p@DupAlpha', 0, 1).line,
      posOf(page, 'nofile/missing.p@aqlProfileCompanyAccounts', 0, 1).line,
      posOf(page, 'models/profile/accounts.p@AbsentClass', 0, 1).line,
      posOf(page, '$self.pathOnly[models/profile/accounts.p]', 0, 1).line,
      posOf(page, '$self.classOnly[ServiceModule]', 0, 1).line,
    ];
    const linkStartLines = new Set(links.map((link) => link.range.start.line));
    for (const line of excludedLines) {
      expect(linkStartLines.has(line)).toBe(false);
    }

    expect(def(ws, page, 'sub/dup.p@DupAlpha', 0, 1)).toEqual([]);
    expect(def(ws, page, 'sub/dup.p@DupAlpha', 0, 'sub/dup.p@'.length + 1)).toEqual([]);
    expect(hoverText(ws, page, 'sub/dup.p@DupAlpha', 0, 'sub/dup.p@'.length + 1)).toBeUndefined();
    expect(def(ws, page, 'nofile/missing.p@aqlProfileCompanyAccounts', 0, 1)).toEqual([]);
    expect(def(ws, page, 'nofile/missing.p@aqlProfileCompanyAccounts', 0, 'nofile/missing.p@'.length + 1)).toEqual([]);
    expect(hoverText(ws, page, 'nofile/missing.p@aqlProfileCompanyAccounts', 0, 1)).toBeUndefined();
    expect(def(ws, page, 'models/profile/accounts.p@AbsentClass', 0, 1)).toEqual([]);
    expect(def(ws, page, 'models/profile/accounts.p@AbsentClass', 0, 'models/profile/accounts.p@'.length + 1)).toEqual([]);
    expect(hoverText(ws, page, 'models/profile/accounts.p@AbsentClass', 0, 1)).toBeUndefined();
    expect(def(ws, page, 'models/profile/accounts.p]', 0, 1)).toEqual([]);
    expect(def(ws, page, 'classOnly[ServiceModule]', 0, 'classOnly['.length + 1)).toEqual([]);

    const assignFile = ws.findFileByUri(assignUserUri)!;
    const assignLinks = getDocumentLinks(assignFile, project);
    const assignClassDefText = 'models/profile/accounts.p@aqlProfileCompanyAccounts';
    const assignStart = assignUserText.indexOf(assignClassDefText);
    const assignRange = offsetToPosition(assignUserText, assignStart);
    const explicitLinks = assignLinks.filter(
      (link) =>
        link.target === accountsUri &&
        link.range.start.line === assignRange.line &&
        link.range.start.character === assignRange.character,
    );
    expect(explicitLinks).toHaveLength(1);
    expect(explicitLinks[0]!.range).toEqual({
      start: assignRange,
      end: offsetToPosition(assignUserText, assignStart + assignClassDefText.length),
    });
    expect(
      assignLinks.some(
        (link) =>
          link.target === accountsUri &&
          link.range.start.line ===
            posOf(
              assignUser,
              '^self.assignModule[accountsPathOnly;models/profile/accounts.p]',
              0,
              1,
            ).line,
      ),
    ).toBe(true);
    expect(
      def(ws, assignUser, assignClassDefText, 0, assignClassDefText.indexOf('@') + 1).map(
        (d) => [d.uri, d.range.start],
      ),
    ).toEqual([[accountsUri, posOf(accounts, 'aqlProfileCompanyAccounts')]]);

    const classRefs = refs(ws, accounts, 'aqlProfileCompanyAccounts', 0, 1);
    expect(
      classRefs.map((ref) => [ref.uri, ref.range.start.line]),
    ).toEqual(
      expect.arrayContaining([
        [accountsUri, posOf(accounts, 'aqlProfileCompanyAccounts', 0, 1).line],
        [
          pageUri,
          posOf(page, '$.module[models/profile/accounts.p@aqlProfileCompanyAccounts]', 0, 1).line,
        ],
        [
          pageUri,
          posOf(
            page,
            '$.withCtor[models/profile/accounts.p@aqlProfileCompanyAccounts::create]',
            0,
            1,
          ).line,
        ],
        [
          assignUserUri,
          posOf(
            assignUser,
            'accountsModule;models/profile/accounts.p@aqlProfileCompanyAccounts',
            0,
            1,
          ).line,
        ],
        [
          snippetUri,
          posOf(snippet, '$.module[models/profile/accounts.p@aqlProfileCompanyAccounts]', 0, 1).line,
        ],
        [
          pageUri,
          posOf(page, '^roundCall(models/profile/accounts.p@aqlProfileCompanyAccounts)', 0, 1).line,
        ],
        [
          pageUri,
          posOf(page, '^nestedRound((models/profile/accounts.p@aqlProfileCompanyAccounts))', 0, 1).line,
        ],
      ]),
    );
    expect(classRefs).toHaveLength(7);
    expect(
      getReferences(
        ws,
        pageUri,
        posOf(page, accountsLiteral, 0, accountsLiteral.indexOf('@') + 1),
        true,
      ),
    ).toEqual(classRefs);
    expect(accountsText).toContain('## Класс профиля компании');
  });
  it('F35: resolves core through constructor options of a pfModelChainMixin consumer', () => {
    const { dir, cfg } = setup('f35');
    const ws = openWorkspace(dir, cfg);
    const command = path.join(dir, 'commands', 'report.p');
    const metaCommand = path.join(dir, 'commands', 'meta_only.p');
    const orphan = path.join(dir, 'commands', 'orphan.p');
    const missingCore = path.join(dir, 'commands', 'missing_core.p');
    const untypedCore = path.join(dir, 'commands', 'untyped_core.p');
    const core = path.join(dir, 'models', 'core.p');
    const reportModule = path.join(dir, 'models', 'report_module.p');
    const metaCore = path.join(dir, 'models', 'meta_core.p');

    const profileCoreDef = [uriOf(core), posOf(core, 'ProfileCore', 0, 0)];
    const metaCoreDef = [uriOf(metaCore), posOf(metaCore, 'MetaCore', 0, 0)];

    const checkCoreDef = (
      file: string,
      needle: string,
      delta: number,
      expected: [string, { line: number; character: number }],
    ) => {
      expect(def(ws, file, needle, 0, delta).map((d) => [d.uri, d.range.start])).toEqual([
        expected,
      ]);
    };

    checkCoreDef(command, '$lMC[^core.items.one', '$lMC[^'.length, profileCoreDef);
    checkCoreDef(command, '$a[$core]', 4, profileCoreDef);
    checkCoreDef(command, '$b[$self.core]', '$b[$self.'.length, profileCoreDef);
    checkCoreDef(command, '^self.core.reportService.postAggregate', '^self.'.length, profileCoreDef);
    checkCoreDef(command, '^core.reportService.aggregate', 1, profileCoreDef);
    checkCoreDef(metaCommand, '$lCore[$core]', '$lCore[$'.length, metaCoreDef);

    const checkReportServiceDef = (file: string, needle: string, delta: number) => {
      const locations = def(ws, file, needle, 0, delta);
      expect(locations.map((d) => [d.uri, d.range.start.line])).toEqual(
        expect.arrayContaining([
          [uriOf(core), posOf(core, 'reportService', 0, 1).line],
          [uriOf(reportModule), posOf(reportModule, 'ReportServiceModule', 0, 1).line],
        ]),
      );
    };
    const serviceForms: Array<[string, number]> = [
      ['^self.core.reportService.postAggregate', '^self.core.'.length],
      ['^core.reportService.aggregate', '^core.'.length],
      ['$lRawServices[$core.reportService]', '$lRawServices[$core.'.length],
      ['$lSelfServices[$self.core.reportService]', '$lSelfServices[$self.core.'.length],
    ];
    for (const [needle, delta] of serviceForms) {
      checkReportServiceDef(command, needle, delta);
    }

    for (const [needle, delta] of [
      ['$a[$core]', '$a[$'.length],
      ['$b[$self.core]', '$b[$self.'.length],
      ['^self.core.reportService.postAggregate', '^self.'.length],
      ['^core.reportService.aggregate', 1],
    ] as Array<[string, number]>) {
      expect(hoverText(ws, command, needle, 0, delta)).toContain('ProfileCore');
    }
    expect(
      hoverText(ws, command, '^core.reportService.aggregate', 0, '^core.'.length),
    ).toContain('assignModule[reportService;models/report_module.p@ReportServiceModule]');

    const serviceLines = [0, 1, 2, 3].map(
      (occurrence) => posOf(command, 'reportService', occurrence, 1).line,
    );
    const reportRefs = refs(
      ws,
      command,
      '^core.reportService.aggregate',
      0,
      '^core.'.length,
    ).map((r) => [r.uri, r.range.start.line]);
    expect(reportRefs).toEqual(
      expect.arrayContaining([
        [uriOf(core), posOf(core, 'reportService', 0, 1).line],
        ...serviceLines.map((line) => [uriOf(command), line]),
      ]),
    );
    expect(
      refs(ws, command, '$lSelfServices[$self.core.reportService]', 0, '$lSelfServices[$self.core.'.length).map(
        (r) => [r.uri, r.range.start.line],
      ),
    ).toEqual(reportRefs);

    for (const [needle, delta] of serviceForms) {
      const renamed = getRenameEdits(
        ws,
        uriOf(command),
        posOf(command, needle, 0, delta),
        'billing',
      );
      expect('error' in renamed).toBe(false);
      if (!('error' in renamed)) {
        expect(
          renamed.edit.changes[uriOf(command)]?.map((e) => e.range.start.line),
        ).toEqual(expect.arrayContaining(serviceLines));
        expect(
          renamed.edit.changes[uriOf(core)]?.map((e) => e.range.start.line),
        ).toContain(posOf(core, 'reportService', 0, 1).line);
      }
    }

    for (const file of [orphan, missingCore, untypedCore]) {
      expect(def(ws, file, '$lCore[$core]', 0, '$lCore[$'.length)).toEqual([]);
    }
    expect(
      def(ws, orphan, '$lSelfCore[$self.core]', 0, '$lSelfCore[$self.'.length),
    ).toEqual([]);
    expect(
      def(ws, missingCore, '$lSelfCore[$self.core]', 0, '$lSelfCore[$self.'.length),
    ).toEqual([]);
    expect(def(ws, orphan, '^core.reportService.aggregate', 0, '^core.'.length)).toEqual([]);
    expect(
      def(ws, orphan, '^self.core.reportService.aggregate', 0, '^self.core.'.length),
    ).toEqual([]);
  });

  it('F36: переносит контракт pfModelChainMixin и опции из литеральных assignCommand/assignModule', () => {
    const { dir, cfg } = setup('f35');
    const ws = openWorkspace(dir, cfg);
    const contract = path.join(dir, 'commands', 'contract.p');
    const ignored = path.join(dir, 'commands', 'ignored_sql.p');
    const worker = path.join(dir, 'models', 'worker.p');
    const extras = path.join(dir, 'models', 'extra_types.p');
    const core = path.join(dir, 'models', 'core.p');
    const transactionLine = posOf(extras, '@transaction', 0, 1).line;
    const tableLine = posOf(extras, '@table', 0, 1).line;
    const runLine = posOf(extras, '@run', 0, 1).line;
    const pingLine = posOf(core, '@ping', 0, 1).line;

    expect(
      def(ws, contract, '^self.CSQL.transaction', 0, '^self.CSQL.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(extras), transactionLine]]);
    expect(
      def(ws, contract, '^self.SCHEMA.table', 0, '^self.SCHEMA.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(extras), tableLine]]);
    expect(
      def(ws, contract, '^self.core.ping', 0, '^self.core.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(core), pingLine]]);

    for (const occurrence of [0, 1]) {
      expect(
        def(ws, ignored, '^self.CSQL.transaction', occurrence, '^self.CSQL.transaction'.length),
      ).toEqual([]);
      expect(
        def(ws, ignored, '^self.core.ping', occurrence, '^self.core.ping'.length).map(
          (d) => [d.uri, d.range.start.line],
        ),
      ).toEqual([[uriOf(core), pingLine]]);
    }

    expect(
      def(ws, worker, '^self.backend.run', 0, '^self.backend.'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(extras), runLine]]);

    const fallback = path.join(dir, 'commands', 'fallback.p');
    expect(
      def(ws, fallback, '$lCore[$core]', 0, '$lCore[$'.length).map((d) => [
        d.uri,
        d.range.start.line,
      ]),
    ).toEqual([[uriOf(core), posOf(core, 'ProfileCore', 0, 0).line]]);
  });

  it('F37: типизирует поля из конструктора внутри условия и находит методы', () => {
    const { dir, cfg } = setup('f37');
    const ws = openWorkspace(dir, cfg);
    const demo = path.join(dir, 'models', 'demo.p');
    const worker = path.join(dir, 'models', 'worker_base.p');
    const workLine = posOf(worker, '@work', 0, 1).line;
    const baseRunLine = posOf(worker, '@baseRun', 0, 1).line;
    const project = ws.getProjects()[0];
    expect(project.getFieldStaticTypes('Demo', 'worker')).toEqual([
      { kind: 'class', className: 'DemoWorker' },
    ]);
    expect(project.getFieldStaticTypes('Demo', 'stamp')).toEqual([
      { kind: 'class', className: 'date' },
    ]);

    const checkMethod = (needle: string, delta: number, line: number) => {
      expect(def(ws, demo, needle, 0, delta).map((d) => [d.uri, d.range.start.line])).toEqual([
        [uriOf(worker), line],
      ]);
    };
    checkMethod('$result[^self.worker.work[]]', '$result[^self.worker.'.length, workLine);
    checkMethod('$result[^worker.work[]]', '$result[^worker.'.length, workLine);
    checkMethod('$result[^lWorker.work[]]', '$result[^lWorker.'.length, workLine);
    checkMethod('$result[^self.worker.baseRun[]]', '$result[^self.worker.'.length, baseRunLine);

    expect(
      hoverText(ws, demo, '$result[^self.worker.work[]]', 0, '$result[^self.'.length),
    ).toContain('DemoWorker');
    expect(
      hoverText(ws, demo, '^lStamp.iso-string[]', 0, '^lStamp.iso-string'.length),
    ).toContain('date');
  });
});

function uriTarget(file: string): string {
  return fs.realpathSync(file);
}
