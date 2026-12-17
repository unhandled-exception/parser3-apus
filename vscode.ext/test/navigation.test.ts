import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { offsetToPosition, parse } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import {
  WorkspaceManager,
  getDefinition,
  getReferences,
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

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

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
    expect(def(ws, page, '$name', 0, 1)).toEqual([]);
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
      '@main[]\n^apus/crypto:aes-genkey[]\n^table:create[]\n^void:sql{select 1}\n',
    );
    fs.writeFileSync(path.join(dir, 'two.p'), '@main[]\n^apus/crypto:aes-genkey[$.bits(256)]\n');
    const ws = openWorkspace(dir, cfg);
    const one = path.join(dir, 'one.p');
    const two = path.join(dir, 'two.p');
    expect(def(ws, one, 'aes-genkey', 0, 1)).toEqual([]);
    expect(def(ws, one, 'apus/crypto', 0, 1)).toEqual([]);
    const refsMethod = refs(ws, one, 'aes-genkey', 0, 1);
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

  it('returns empty answers for dynamic calls, ^process/^eval and never navigates variables', () => {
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
    expect(def(ws, page, '$v', 0, 0)).toEqual([]);
    expect(refs(ws, page, '$v', 0, 0)).toEqual([]);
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
});

function uriTarget(file: string): string {
  return fs.realpathSync(file);
}
