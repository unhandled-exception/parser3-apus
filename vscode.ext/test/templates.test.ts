import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { offsetToPosition, parse } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  WorkspaceManager,
  computeSemanticTokens,
  getDefinition,
  getDocumentLinks,
  getHover,
  getPrepareRename,
  getReferences,
  getRenameEdits,
} from '../packages/server/src';

const root = path.resolve(__dirname, '..');
const fixtureRoot = path.join(root, 'fixtures', 'navigation');
const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-pt-'));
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

function setup(name: string): { dir: string; cfg: string; ws: WorkspaceManager } {
  const dir = tmpDir();
  copyDir(path.join(fixtureRoot, name), dir);
  const cfg = tmpDir();
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return { dir, cfg, ws: new WorkspaceManager([dir], loaded.snapshot) };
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

function locations(locs: Array<{ uri: string; range: { start: { line: number } } }>) {
  return locs.map((loc) => [
    path.basename(new URL(loc.uri).pathname),
    loc.range.start.line,
  ]);
}

function applyWorkspaceEdit(
  ws: WorkspaceManager,
  edit: { changes?: Record<string, Array<{ range: any; newText: string }>> },
): Map<string, string> {
  const result = new Map<string, string>();
  for (const [uri, edits] of Object.entries(edit.changes ?? {})) {
    const file = ws.findFileByUri(uri);
    if (!file) throw new Error(`unknown uri ${uri}`);
    let text = file.text;
    const sorted = edits
      .map((item) => ({
        start: parseOffset(text, item.range.start),
        end: parseOffset(text, item.range.end),
        newText: item.newText,
      }))
      .sort((a, b) => b.start - a.start);
    for (const item of sorted) {
      text = text.slice(0, item.start) + item.newText + text.slice(item.end);
    }
    result.set(file.path, text);
  }
  return result;
}

function parseOffset(text: string, position: { line: number; character: number }): number {
  const lines = text.split('\n');
  let offset = 0;
  for (let line = 0; line < position.line; line++) offset += lines[line]!.length + 1;
  return offset + position.character;
}

function decodeSemanticTokens(text: string, data: number[]) {
  const lines = text.split('\n');
  const result: Array<{ line: number; text: string; type: string; modifiers: string[] }> = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i < data.length; i += 5) {
    const deltaLine = data[i]!;
    const deltaStart = data[i + 1]!;
    const length = data[i + 2]!;
    const typeIndex = data[i + 3]!;
    const mask = data[i + 4]!;
    line += deltaLine;
    character = deltaLine === 0 ? character + deltaStart : deltaStart;
    result.push({
      line,
      text: lines[line]!.slice(character, character + length),
      type: SEMANTIC_TOKEN_TYPES[typeIndex]!,
      modifiers: SEMANTIC_TOKEN_MODIFIERS.filter((_, idx) => mask & (1 << idx)),
    });
  }
  return result;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('PF2 templates', () => {
  it('parses #@base/#@import directives, tokens and template class identity only for .pt', () => {
    const text = [
      '#@BASE ./base.pt  ',
      '#@import  ./mode.pt',
      '@helper[]',
      '  $value[1]',
      '  $result[$value]',
      '',
    ].join('\n');
    const result = parse(text, { file: '/site/views/page.pt' });
    expect(result.errors).toEqual([]);
    expect(result.isTemplate).toBe(true);
    expect(result.symbols.templateDirectives.map((d) => [d.kind, d.path])).toEqual([
      ['base', './base.pt'],
      ['import', './mode.pt'],
    ]);
    expect(text.slice(result.symbols.templateDirectives[0]!.pathRange.start, result.symbols.templateDirectives[0]!.pathRange.end)).toBe('./base.pt');
    expect(result.symbols.methods[0]!.className).toMatch(/\.pt$/);
    expect(result.symbols.methods[0]!.className).not.toBe('MAIN');
    expect(result.symbols.methods[0]!.allVarsLocal).toBe(true);
    expect(result.tokens.some((t) => t.kind === 'directive' && t.text === '#@BASE')).toBe(true);
    expect(result.tokens.some((t) => t.kind === 'directive-value' && t.text === './base.pt')).toBe(true);
    let offset = 0;
    for (const token of result.tokens) {
      expect(token.start).toBe(offset);
      offset = token.end;
    }
    expect(offset).toBe(text.length);

    const plain = parse(text, { file: '/site/page.p' });
    expect(plain.isTemplate).toBe(false);
    expect(plain.symbols.templateDirectives).toEqual([]);
    expect(plain.symbols.methods[0]!.className).toBe('MAIN');
    expect(plain.tokens.some((t) => t.kind === 'comment' && t.text.includes('#@BASE'))).toBe(true);

    const other = parse('@helper[]\n  $result[1]\n', { file: '/site/views/other.pt' });
    expect(other.symbols.methods[0]!.className).not.toBe(result.symbols.methods[0]!.className);
  });

  it('resolves template methods with own/import/base priority and workspace-only wrapper', () => {
    const { dir, ws } = setup('f27');
    const child = path.join(dir, 'views', 'child.pt');
    const own = path.join(dir, 'views', 'own.pt');
    const runtime = path.join(dir, 'views', 'runtime.pt');

    expect(locations(def(ws, child, '^fromBase', 0, 1))).toEqual([['base.pt', 4]]);
    expect(locations(def(ws, child, '^fromRoot', 0, 1))).toEqual([['root.pt', 0]]);
    expect(locations(def(ws, child, '^fromImp1', 0, 1))).toEqual([['imp1.pt', 0]]);
    expect(locations(def(ws, child, '^fromImp2', 0, 1))).toEqual([['imp2.pt', 0]]);
    // Поздний #@import перекрывает ранний, base и импорты — ниже локальных.
    expect(locations(def(ws, child, '^shared', 0, 1))).toEqual([['imp2.pt', 2]]);
    expect(locations(def(ws, child, '^self.shared', 0, 6))).toEqual([['imp2.pt', 2]]);
    expect(locations(def(ws, child, '^local', 0, 1))).toEqual([['child.pt', 1]]);
    expect(locations(def(ws, child, '^self.local', 0, 6))).toEqual([['child.pt', 1]]);
    expect(locations(def(ws, child, '^PFWrapMethod', 0, 1))).toEqual([['pf_wrapper.p', 3]]);
    expect(locations(def(ws, own, '^shared', 0, 1))).toEqual([['own.pt', 1]]);
    expect(locations(def(ws, runtime, '^fromImp1', 0, 1))).toEqual([['imp1.pt', 0]]);
    const importBaseUser = path.join(dir, 'views', 'import_base_user.pt');
    expect(locations(def(ws, importBaseUser, '^fromImportedOwn', 0, 1))).toEqual([
      ['imported_with_base.pt', 1],
    ]);
    expect(locations(def(ws, importBaseUser, '^fromImportedBase', 0, 1))).toEqual([
      ['imported_ancestor.pt', 0],
    ]);

    const sharedRefs = refs(ws, child, '^shared', 0, 1);
    expect(locations(sharedRefs)).toEqual(
      expect.arrayContaining([
        ['imp1.pt', 2],
        ['imp2.pt', 2],
        ['child.pt', 9],
        ['child.pt', 10],
      ]),
    );
    expect(locations(sharedRefs)).toEqual(
      expect.arrayContaining([
        ['own.pt', 1],
        ['own.pt', 4],
      ]),
    );

    const hover = hoverText(ws, child, '^fromBase', 0, 1)!;
    expect(hover).toContain('@fromBase[]');
    expect(hover).toContain('Происхождение: проект');

    // Без исходников pfTemplateParserWrapper в workspace методы обёртки не подмешиваются.
    const noWrapper = tmpDir();
    const cfg = tmpDir();
    const viewDir = path.join(noWrapper, 'views');
    fs.mkdirSync(viewDir, { recursive: true });
    fs.writeFileSync(path.join(viewDir, 't.pt'), '@main[]\n  ^PFWrapMethod[]\n  ^include[view.pt]\n');
    const loaded = validateCatalog({ projectRoots: [noWrapper], configDir: cfg });
    const wsNoWrapper = new WorkspaceManager([noWrapper], loaded.snapshot);
    const t = path.join(viewDir, 't.pt');
    expect(def(wsNoWrapper, t, '^PFWrapMethod', 0, 1)).toEqual([]);
    expect(def(wsNoWrapper, t, '^include', 0, 1)).toEqual([]);
  });

  it('resolves template paths, links and edges with PF2 search rules', () => {
    const { dir, ws } = setup('f27');
    const child = path.join(dir, 'views', 'child.pt');
    const base = path.join(dir, 'views', 'base.pt');
    const rootPt = path.join(dir, 'views', 'root.pt');
    const imp1 = path.join(dir, 'views', 'imp1.pt');
    const imp2 = path.join(dir, 'views', 'imp2.pt');
    const page = path.join(dir, 'page.p');

    expect(def(ws, child, 'base.pt', 0, 1)[0]?.uri).toBe(uriOf(base));
    expect(def(ws, base, '/views/root.pt', 0, 1)[0]?.uri).toBe(uriOf(rootPt));
    expect(def(ws, base, './imp1.pt', 0, 1)[0]?.uri).toBe(uriOf(imp1));
    expect(def(ws, page, 'imp2.pt', 0, 0)[0]?.uri).toBe(uriOf(imp2));
    expect(def(ws, page, 'copy.pt', 0, 0)).toEqual([]);
    expect(def(ws, page, '@main', 1, 1)[0]?.uri).toBe(uriOf(child));

    const project = ws.getProjects()[0];
    const childFile = ws.findFileByUri(uriOf(child))!;
    const childLinks = getDocumentLinks(childFile, project);
    expect(childLinks.map((l) => [path.basename(new URL(l.target!).pathname)])).toEqual([
      ['base.pt'],
    ]);
    const baseLinks = getDocumentLinks(ws.findFileByUri(uriOf(base))!, project);
    expect(baseLinks.map((l) => path.basename(new URL(l.target!).pathname))).toEqual(
      expect.arrayContaining(['root.pt', 'imp1.pt', 'imp2.pt']),
    );
    const pageLinks = getDocumentLinks(ws.findFileByUri(uriOf(page))!, project);
    const targets = pageLinks.map((l) => path.basename(new URL(l.target!).pathname));
    expect(targets).toEqual(
      expect.arrayContaining(['child.pt', 'base.pt', 'own.pt', 'runtime.pt', 'imp2.pt']),
    );
    expect(pageLinks.some((l) => l.range.start.line === 10 && l.range.start.character === 18 &&
      l.range.end.character === 37 && l.target === uriOf(child))).toBe(true);
    expect(targets).not.toContain('copy.pt');

    const edges = project.getEdges();
    expect(
      edges.some(
        (e) =>
          e.kind === 'template-base' &&
          path.basename(e.fromPath) === 'child.pt' &&
          path.basename(e.targetPath) === 'base.pt',
      ),
    ).toBe(true);
    expect(edges.some((e) => e.kind === 'template-import' && path.basename(e.targetPath) === 'imp1.pt')).toBe(true);
    expect(edges.some((e) => e.kind === 'template-import-call' && path.basename(e.targetPath) === 'imp1.pt')).toBe(true);
    expect(edges.some((e) => e.kind === 'template-render' && path.basename(e.targetPath) === 'child.pt')).toBe(true);
    expect(edges.some((e) => e.kind === 'template-include' && path.basename(e.targetPath) === 'runtime.pt')).toBe(true);
    expect(edges.some((e) => e.kind === 'template-template' && path.basename(e.targetPath) === 'base.pt')).toBe(true);
  });

  it('resolves round literal paths in template include/render/import and use links', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const write = (relative: string, text: string): string => {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const lib = write('lib.p', '@CLASS\nLib\n');
    const part = write('part.pt', '@main[]\n<div>part</div>\n');
    const base = write('base.pt', '@main[]\n');
    const main = write(
      'main.p',
      [
        '@main[]',
        '  ^use("lib.p")',
        '  ^use( "lib.p" )',
        '  ^use[lib.p]',
        '',
      ].join('\n'),
    );
    const page = write(
      'page.pt',
      [
        '@main[]',
        '^include("part.pt")',
        '^render("part.pt@fn")',
        '^render[part.pt]',
        '^include["part.pt"]',
        '^include("missing.pt")',
        '$self.template[part.pt]',
        '$self.template("part.pt")',
        '^m($.template("part.pt"))',
        '^import("base.pt")',
        '^render($path)',
        '^include($path)',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const mainFile = ws.findFileByUri(uriOf(main))!;
    const pageFile = ws.findFileByUri(uriOf(page))!;

    const mainText = fs.readFileSync(main, 'utf8');
    expect(mainFile.parse.symbols.useCalls.map((call) => call.path)).toEqual([
      'lib.p',
      'lib.p',
      'lib.p',
    ]);
    const mainLinks = getDocumentLinks(mainFile, project);
    expect(mainLinks).toHaveLength(3);
    for (const link of mainLinks) expect(link.target).toBe(uriOf(lib));
    expect(mainLinks[0]!.range).toEqual({
      start: { line: 1, character: 8 },
      end: { line: 1, character: 13 },
    });
    expect(mainLinks[1]!.range).toEqual({
      start: { line: 2, character: 9 },
      end: { line: 2, character: 14 },
    });
    const squareUse = mainFile.parse.symbols.useCalls[2]!;
    expect(mainText.slice(squareUse.pathRange!.start, squareUse.pathRange!.end)).toBe('lib.p');

    const pageText = fs.readFileSync(page, 'utf8');
    const refs = project.getTemplatePathRefs(pageFile);
    expect(refs.map((ref) => [ref.kind, ref.path, ref.rawPath, ref.functionName])).toEqual([
      ['include', 'part.pt', 'part.pt', undefined],
      ['render', 'part.pt', 'part.pt@fn', 'fn'],
      ['render', 'part.pt', 'part.pt', undefined],
      ['include', 'missing.pt', 'missing.pt', undefined],
      ['import-call', 'base.pt', 'base.pt', undefined],
      ['template', 'part.pt', 'part.pt', undefined],
    ]);
    const includeRef = refs[0]!;
    expect(pageText.slice(includeRef.pathRange.start, includeRef.pathRange.end)).toBe('part.pt');
    const renderRef = refs[1]!;
    expect(pageText.slice(renderRef.pathRange.start, renderRef.pathRange.end)).toBe('part.pt@fn');

    const pageLinks = getDocumentLinks(pageFile, project);
    const targets = pageLinks.map((link) => path.basename(new URL(link.target!).pathname));
    expect(targets).toEqual(expect.arrayContaining(['part.pt', 'base.pt']));
    expect(
      pageLinks.some(
        (link) =>
          link.target === uriOf(part) &&
          link.range.start.line === 1 &&
          link.range.start.character === 10 &&
          link.range.end.character === 17,
      ),
    ).toBe(true);
    expect(
      pageLinks.some(
        (link) =>
          link.target === uriOf(part) &&
          link.range.start.line === 2 &&
          link.range.start.character === 9 &&
          link.range.end.character === 19,
      ),
    ).toBe(true);

    const edges = project.getEdges();
    expect(
      edges.some(
        (edge) =>
          edge.kind === 'template-include' &&
          edge.fromPath === page &&
          edge.targetPath === part,
      ),
    ).toBe(true);
    expect(
      edges.some(
        (edge) =>
          edge.kind === 'template-render' &&
          edge.fromPath === page &&
          edge.targetPath === part,
      ),
    ).toBe(true);
    expect(
      edges.some(
        (edge) =>
          edge.kind === 'template-import-call' &&
          edge.fromPath === page &&
          edge.targetPath === base,
      ),
    ).toBe(true);

    const beforeStats = project.getStats();
    const getFiles = vi.spyOn(project, 'getFiles');
    try {
      expect(project.getTemplatePathRefs(pageFile)).toEqual(refs);
      expect(getDocumentLinks(pageFile, project)).toEqual(pageLinks);
      expect(project.getEdges()).toEqual(edges);
      expect(project.getStats()).toEqual(beforeStats);
      expect(getFiles).not.toHaveBeenCalled();
    } finally {
      getFiles.mockRestore();
    }
  });

  it('resolves template paths through ancestor template roots (Aquila-style layouts)', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const write = (relative: string, text: string): string => {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const html = write('app/views/_html.pt', '@__main__[]\n');
    const htmx = write('app/views/blocks/htmx.pt', '@main[]\n');
    const log = write('app/views/profile/_blocks/operations_log.pt', '@main[]\n');
    const payform = write('app/views/profile/account/parts/_mc_payform.pt', '@main[]\n');
    const blocks = write('app/views/profile/account/_account_blocks.pt', '@main[]\n');
    const layout = write(
      'app/views/profile/account/account_layout.pt',
      [
        '#@base ../_html.pt',
        '#@import ../blocks/htmx.pt',
        '#@import /_blocks/operations_log.pt',
        '#@import parts/_mc_payform.pt',
        '@__init__[]',
        '  ^import[./_account_blocks.pt]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const project = ws.getProjects()[0];

    expect(def(ws, layout, '../_html.pt', 0, 0)[0]?.uri).toBe(uriOf(html));
    expect(def(ws, layout, '../blocks/htmx.pt', 0, 0)[0]?.uri).toBe(uriOf(htmx));
    expect(def(ws, layout, '/_blocks/operations_log.pt', 0, 0)[0]?.uri).toBe(uriOf(log));
    expect(def(ws, layout, 'parts/_mc_payform.pt', 0, 0)[0]?.uri).toBe(uriOf(payform));
    expect(def(ws, layout, './_account_blocks.pt', 0, 0)[0]?.uri).toBe(uriOf(blocks));
    const links = getDocumentLinks(ws.findFileByUri(uriOf(layout))!, project);
    expect(links.map((link) => link.target)).toEqual(
      expect.arrayContaining([
        uriOf(html),
        uriOf(htmx),
        uriOf(log),
        uriOf(payform),
        uriOf(blocks),
      ]),
    );
  });

  it('links template context variables to controller assignVar and assignVars in the class hierarchy', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const write = (relative: string, text: string): string => {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    write(
      'app/controllers/root.p',
      [
        '@CLASS',
        'RootCtrl',
        '@create[]',
        '  ^self.assignVars[',
        '    $.title[Title]',
        '    $.searchQuery[$q]',
        '  ]',
        '',
      ].join('\n'),
    );
    const baseCtrl = write(
      'app/controllers/base.p',
      [
        '@CLASS',
        'BaseCtrl',
        '@BASE',
        'RootCtrl',
        '@fetchAccount[]',
        '  ^self.assignVar[account;$result]',
        '',
      ].join('\n'),
    );
    write(
      'app/controllers/account.p',
      [
        '@USE',
        'controllers/base.p',
        '@USE',
        'controllers/root.p',
        '@CLASS',
        'AccountCtrl',
        '@BASE',
        'BaseCtrl',
        '@action[]',
        '  $lOptions[$.activeTab[main]]',
        '  ^render[account_layout.pt;$lOptions]',
        '',
      ].join('\n'),
    );
    const layout = write(
      'app/views/profile/account/account_layout.pt',
      '@body[]\n  $result[$account + $title + $searchQuery]\n',
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);

    expect(locations(def(ws, layout, '$account', 0, 0))).toEqual([['base.p', 5]]);
    expect(locations(def(ws, layout, '$title', 0, 0))).toEqual([['root.p', 4]]);
    expect(locations(def(ws, layout, '$searchQuery', 0, 0))).toEqual([['root.p', 5]]);
    const keyRefs = refs(ws, baseCtrl, 'account', 0, 0);
    expect(locations(keyRefs)).toEqual(
      expect.arrayContaining([
        ['base.p', 5],
        ['account_layout.pt', 1],
      ]),
    );
  });

  it('updates template controller key ranges incrementally on whitespace shifts', async () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const write = (relative: string, text: string): string => {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const rootCtrl = write(
      'app/controllers/root.p',
      [
        '@CLASS',
        'RootCtrl',
        '@create[]',
        '  ^self.assignVars[',
        '    $.title[Title]',
        '  ]',
        '@templateDefaults[]',
        '  $result[',
        '    $.defaultTitle[Default]',
        '  ]',
        '',
      ].join('\n'),
    );
    write(
      'app/controllers/child.p',
      [
        '@USE',
        'controllers/root.p',
        '@CLASS',
        'ChildCtrl',
        '@BASE',
        'RootCtrl',
        '@action[]',
        '  ^render[views/child.pt]',
        '@routerAction[]',
        '  ^router.assign[/route;$.render[$.template[views/router.pt]]]',
        '',
      ].join('\n'),
    );
    const childTemplate = write(
      'app/views/child.pt',
      '@main[]\n  $result[$title + $defaultTitle]\n',
    );
    const routerTemplate = write(
      'app/views/router.pt',
      '@main[]\n  $result[$title]\n',
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const rootUri = uriOf(rootCtrl);
    const currentRootText = () => ws.locate(rootUri).file?.text ?? fs.readFileSync(rootCtrl, 'utf8');
    const titleRefs = () => {
      const text = currentRootText();
      const offset = text.indexOf('$.title') + '$.'.length;
      return locations(getReferences(ws, rootUri, offsetToPosition(text, offset), true));
    };
    const initialTitle = locations(def(ws, childTemplate, '$title', 0, 0));
    const initialDefault = locations(def(ws, childTemplate, '$defaultTitle', 0, 0));
    expect(initialTitle).toEqual([['root.p', 4]]);
    expect(initialDefault).toEqual([['root.p', 8]]);
    expect(locations(def(ws, routerTemplate, '$title', 0, 0))).toEqual([['root.p', 4]]);
    const initialRefs = titleRefs();
    expect(initialRefs).toEqual(
      expect.arrayContaining([
        ['root.p', 4],
        ['child.pt', 1],
        ['router.pt', 1],
      ]),
    );

    const original = fs.readFileSync(rootCtrl, 'utf8');
    const shifted = `# shifted\n${original}`;
    const rebuildsBefore = project.getStats().metadataRebuilds;
    await ws.updateOpenDocumentAsync(
      rootUri,
      shifted,
      parse(shifted, { file: rootCtrl }),
      undefined,
      false,
    );
    expect(project.getStats().metadataRebuilds).toBe(rebuildsBefore);
    const incremental = {
      title: locations(def(ws, childTemplate, '$title', 0, 0)),
      defaultTitle: locations(def(ws, childTemplate, '$defaultTitle', 0, 0)),
      routerTitle: locations(def(ws, routerTemplate, '$title', 0, 0)),
      refs: titleRefs(),
    };
    expect(incremental.title).toEqual([['root.p', 5]]);
    expect(incremental.defaultTitle).toEqual([['root.p', 9]]);
    expect(incremental.routerTitle).toEqual([['root.p', 5]]);
    expect(incremental.refs).toEqual(
      expect.arrayContaining([
        ['root.p', 5],
        ['child.pt', 1],
        ['router.pt', 1],
      ]),
    );
    expect(incremental.refs).not.toContainEqual(['root.p', 4]);
    await ws.refreshMetadataAsync();
    expect({
      title: locations(def(ws, childTemplate, '$title', 0, 0)),
      defaultTitle: locations(def(ws, childTemplate, '$defaultTitle', 0, 0)),
      routerTitle: locations(def(ws, routerTemplate, '$title', 0, 0)),
      refs: titleRefs(),
    }).toEqual(incremental);
  });

  it('updates descendant render sites when a base controller gains its first assignVars', async () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const write = (relative: string, text: string): string => {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const rootCtrl = write(
      'app/controllers/root.p',
      ['@CLASS', 'RootCtrl', '@action[]', '  $result[ok]', ''].join('\n'),
    );
    write(
      'app/controllers/child.p',
      [
        '@USE',
        'controllers/root.p',
        '@CLASS',
        'ChildCtrl',
        '@BASE',
        'RootCtrl',
        '@action[]',
        '  ^render[views/child.pt]',
        '',
      ].join('\n'),
    );
    const childTemplate = write('app/views/child.pt', '@main[]\n  $result[$title]\n');
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const rootUri = uriOf(rootCtrl);
    expect(locations(def(ws, childTemplate, '$title', 0, 0))).toEqual([]);

    const edited = [
      '@CLASS',
      'RootCtrl',
      '@action[]',
      '  ^self.assignVars[',
      '    $.title[Title]',
      '  ]',
      '  $result[ok]',
      '',
    ].join('\n');
    await ws.updateOpenDocumentAsync(
      rootUri,
      edited,
      parse(edited, { file: rootCtrl }),
      undefined,
      false,
    );
    const incremental = {
      title: locations(def(ws, childTemplate, '$title', 0, 0)),
    };
    expect(incremental.title).toEqual([['root.p', 4]]);
    await ws.refreshMetadataAsync();
    expect({
      title: locations(def(ws, childTemplate, '$title', 0, 0)),
    }).toEqual(incremental);
  });

  it('moves assignVar between controllers incrementally with descendants', async () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const write = (relative: string, text: string): string => {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const separator = '#'.padEnd(99, '-');
    const controller = write(
      'app/controllers/main.p',
      [
        '@CLASS',
        'CtrlA',
        '@action[]',
        '  ^self.assignVar[title;Title]',
        '  $result[ok]',
        '',
        separator,
        '',
        '@CLASS',
        'CtrlB',
        '@action[]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    write(
      'app/controllers/child_a.p',
      [
        '@USE',
        'controllers/main.p',
        '@CLASS',
        'ChildA',
        '@BASE',
        'CtrlA',
        '@action[]',
        '  ^render[views/a.pt]',
        '',
      ].join('\n'),
    );
    write(
      'app/controllers/child_b.p',
      [
        '@USE',
        'controllers/main.p',
        '@CLASS',
        'ChildB',
        '@BASE',
        'CtrlB',
        '@action[]',
        '  ^render[views/b.pt]',
        '',
      ].join('\n'),
    );
    const templateA = write('app/views/a.pt', '@main[]\n  $result[$title]\n');
    const templateB = write('app/views/b.pt', '@main[]\n  $result[$title]\n');
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    expect(locations(def(ws, templateA, '$title', 0, 0))).toEqual([['main.p', 3]]);
    expect(locations(def(ws, templateB, '$title', 0, 0))).toEqual([]);

    const edited = [
      '@CLASS',
      'CtrlA',
      '@action[]',
      '  $result[ok]',
      '',
      separator,
      '',
      '@CLASS',
      'CtrlB',
      '@action[]',
      '  ^self.assignVar[title;Title]',
      '  $result[ok]',
      '',
    ].join('\n');
    const rebuildsBefore = project.getStats().metadataRebuilds;
    await ws.updateOpenDocumentAsync(
      uriOf(controller),
      edited,
      parse(edited, { file: controller }),
      undefined,
      false,
    );
    expect(project.getStats().metadataRebuilds).toBe(rebuildsBefore);
    const incremental = {
      a: locations(def(ws, templateA, '$title', 0, 0)),
      b: locations(def(ws, templateB, '$title', 0, 0)),
    };
    expect(incremental.a).toEqual([]);
    expect(incremental.b).toEqual([['main.p', 10]]);
    await ws.refreshMetadataAsync();
    expect({
      a: locations(def(ws, templateA, '$title', 0, 0)),
      b: locations(def(ws, templateB, '$title', 0, 0)),
    }).toEqual(incremental);
  });

  it('resolves PF2 templateDefaults, CONTROLLER/ROOT chains and link helpers per concrete controller', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const write = (relative: string, text: string): string => {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    write(
      'pf2/controllers.p',
      [
        '@CLASS',
        'pfController',
        '@templateDefaults[]',
        '  $result[',
        '    $.CONTROLLER[$self]',
        '    $.ROOT[$self.ROOT]',
        '    $.PARENT[$self.PARENT]',
        '    $.linkTo[$self.linkTo]',
        '    $.linkFor[$self.linkFor]',
        '  ]',
        '@linkTo[aAction;aOptions]',
        '  $result[linkTo]',
        '@linkFor[aAction;aObject;aOptions]',
        '  $result[linkFor]',
        '',
      ].join('\n'),
    );
    write(
      'controllers/manager.p',
      [
        '@CLASS',
        'Manager',
        '@BASE',
        'pfController',
        '@run[]',
        '  ^assignModule[account;controllers/account.p@Account]',
        '  ^assignModule[other;controllers/other.p@Other]',
        '',
      ].join('\n'),
    );
    write(
      'controllers/account.p',
      [
        '@CLASS',
        'Account',
        '@BASE',
        'pfController',
        '@create[]',
        '  ^self.assignModule[crm;controllers/crm.p@CRM]',
        '@restAgreementsEnabled[]',
        '  $result[true]',
        '@action[]',
        '  ^render[account_layout.pt]',
        '@shared[]',
        '  ^render[shared.pt]',
        '',
      ].join('\n'),
    );
    write(
      'controllers/crm.p',
      [
        '@CLASS',
        'CRM',
        '@BASE',
        'pfController',
        '@linkFor[aAction;aObject;aOptions]',
        '  $result[crmLinkFor]',
        '',
      ].join('\n'),
    );
    write(
      'controllers/other.p',
      [
        '@CLASS',
        'Other',
        '@BASE',
        'pfController',
        '@linkFor[aAction;aObject;aOptions]',
        '  $result[otherLinkFor]',
        '@action[]',
        '  ^render[shared.pt]',
        '',
      ].join('\n'),
    );
    write(
      'controllers/common_base.p',
      [
        '@CLASS',
        'CommonBase',
        '@BASE',
        'pfController',
        '@linkTo[aAction;aOptions]',
        '  $result[commonLinkTo]',
        '',
      ].join('\n'),
    );
    write(
      'controllers/a.p',
      ['@CLASS', 'A', '@BASE', 'CommonBase', '@action[]', '  ^render[shared_base.pt]', ''].join('\n'),
    );
    write(
      'controllers/b.p',
      ['@CLASS', 'B', '@BASE', 'CommonBase', '@action[]', '  ^render[shared_base.pt]', ''].join('\n'),
    );
    write('views/base.pt', '@helper[]\n  $result[$CONTROLLER + $ROOT + $linkFor]\n');
    const layout = write(
      'views/account_layout.pt',
      [
        '#@base ./base.pt',
        '@main[]',
        '  $result[^CONTROLLER.restAgreementsEnabled[]]',
        '  ^ROOT.account.crm.linkFor[a;b]',
        '  ^CONTROLLER.linkFor[a;b]',
        '  ^self.linkTo[a]',
        '  ^linkFor[a;b]',
        '  ^linkTo[a]',
        '',
      ].join('\n'),
    );
    const base = path.join(dir, 'views', 'base.pt');
    const shared = write('views/shared.pt', '@main[]\n  ^linkFor[a;b]\n');
    const sharedBase = write('views/shared_base.pt', '@main[]\n  ^linkTo[a]\n');

    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);

    // Встроенные переменные шаблона ведут в pfController::templateDefaults.
    expect(locations(def(ws, base, '$CONTROLLER', 0, 0))).toEqual([['controllers.p', 4]]);
    expect(locations(def(ws, base, '$ROOT', 0, 0))).toEqual([['controllers.p', 5]]);
    expect(locations(def(ws, base, '$linkFor', 0, 0))).toEqual([['controllers.p', 8]]);

    // CONTROLLER резолвится в конкретный контроллер, а методы — в его иерархии.
    expect(locations(def(ws, layout, '^CONTROLLER.restAgreementsEnabled', 0, 6))).toEqual([
      ['account.p', 1],
    ]);
    expect(locations(def(ws, layout, '^CONTROLLER.restAgreementsEnabled', 0, 18))).toEqual([
      ['account.p', 6],
    ]);

    // Цепочка ROOT.account.crm.linkFor идёт через assignModule к конкретному CRM.
    expect(locations(def(ws, layout, '^ROOT.account.crm.linkFor', 0, 3))).toEqual([
      ['manager.p', 1],
    ]);
    expect(def(ws, layout, '^ROOT.account.crm.linkFor', 0, 10).map((loc) => [
      path.basename(new URL(loc.uri).pathname),
      loc.range.start.line,
    ])).toEqual(
      expect.arrayContaining([
        ['manager.p', 5],
        ['account.p', 1],
      ]),
    );
    expect(locations(def(ws, layout, '^ROOT.account.crm.linkFor', 0, 14))).toEqual(
      expect.arrayContaining([
        ['account.p', 5],
        ['crm.p', 1],
      ]),
    );
    // Метод link-хелпера в цепи ведёт к @CLASS конечного получателя вызова.
    expect(locations(def(ws, layout, '^ROOT.account.crm.linkFor', 0, 18))).toEqual([
      ['crm.p', 1],
    ]);
    // ^CONTROLLER.linkFor — тот же принцип для ресивера CONTROLLER.
    expect(locations(def(ws, layout, '^CONTROLLER.linkFor', 0, 12))).toEqual([
      ['account.p', 1],
    ]);
    // ^self.linkTo — вызов на самом шаблоне, класс рендерера не подставляется.
    expect(def(ws, layout, '^self.linkTo', 0, 7)).toEqual([]);

    // Прямые linkFor/linkTo в шаблоне ведут к @CLASS контроллера-рендерера.
    expect(locations(def(ws, layout, '^linkFor', 0, 2))).toEqual([['account.p', 1]]);
    expect(locations(def(ws, layout, '^linkTo', 0, 2))).toEqual([['account.p', 1]]);

    // Один шаблон у двух контроллеров: definition перечисляет оба класса.
    const sharedDefs = def(ws, shared, '^linkFor', 0, 2);
    expect(locations(sharedDefs)).toEqual(
      expect.arrayContaining([
        ['account.p', 1],
        ['other.p', 1],
      ]),
    );
    expect(sharedDefs).toHaveLength(2);

    // Общий базовый контроллер не схлопывает цели: перечисляются оба рендерера.
    const sharedBaseDefs = def(ws, sharedBase, '^linkTo', 0, 2);
    expect(locations(sharedBaseDefs)).toEqual(
      expect.arrayContaining([
        ['a.p', 1],
        ['b.p', 1],
      ]),
    );
    expect(sharedBaseDefs).toHaveLength(2);
  });

  it('links render/include/router context keys to template variables across base and imports', () => {
    const { dir, ws } = setup('f27');
    const page = path.join(dir, 'page.p');
    const child = path.join(dir, 'views', 'child.pt');
    const base = path.join(dir, 'views', 'base.pt');
    const imp1 = path.join(dir, 'views', 'imp1.pt');
    const runtime = path.join(dir, 'views', 'runtime.pt');

    expect(locations(def(ws, child, '$title', 0, 0))).toEqual(
      expect.arrayContaining([
        ['page.p', 4],
        ['page.p', 5],
        ['page.p', 7],
      ]),
    );
    expect(locations(def(ws, child, '$title', 0, 0)).some(([name, line]) => name === 'page.p' && line === 6)).toBe(false);

    expect(locations(def(ws, base, '$title', 0, 0))).toEqual(
      expect.arrayContaining([
        ['page.p', 4],
        ['page.p', 5],
        ['page.p', 6],
        ['page.p', 7],
      ]),
    );
    expect(locations(def(ws, imp1, '$title', 0, 0))).toEqual(
      expect.arrayContaining([
        ['page.p', 4],
        ['page.p', 5],
        ['page.p', 6],
        ['page.p', 7],
        ['page.p', 9],
      ]),
    );
    expect(locations(def(ws, runtime, '$title', 0, 0))).toEqual([['page.p', 9]]);

    expect(locations(def(ws, base, 'subtitle', 0, 0))).toEqual([['page.p', 4]]);
    expect(locations(def(ws, child, 'subtitle', 0, 0))).toEqual([['page.p', 4]]);

    const keyRefs = refs(ws, page, '$.title', 0, 3);
    expect(locations(keyRefs)).toEqual(
      expect.arrayContaining([
        ['page.p', 4],
        ['child.pt', 2],
        ['child.pt', 4],
        ['base.pt', 3],
        ['imp1.pt', 1],
      ]),
    );
    expect(locations(keyRefs).some(([name]) => name === 'own.pt' || name === 'runtime.pt')).toBe(false);
    const subtitleRefs = refs(ws, page, '$.subtitle', 0, 3);
    expect(locations(subtitleRefs)).toEqual(
      expect.arrayContaining([
        ['page.p', 4],
        ['base.pt', 3],
        ['child.pt', 13],
      ]),
    );

    expect(hoverText(ws, base, '$title', 0, 0)).toContain('контекстная переменная шаблона');
    expect(hoverText(ws, page, '$.title', 0, 3)).toContain('контекстная переменная шаблона');

    // Запись $var[...] в шаблоне считается локальной и не уходит в контекст render.
    const localWrittenDef = def(ws, child, '$localWritten', 0, 0);
    expect(locations(localWrittenDef)).toEqual([['child.pt', 14]]);
    expect(locations(refs(ws, child, '$localWritten', 0, 0))).toEqual([
      ['child.pt', 14],
      ['child.pt', 15],
    ]);
    const localWrite = path.join(dir, 'views', 'local_write.pt');
    expect(locations(def(ws, localWrite, 'foo', 1, 0))).not.toContainEqual(['page.p', 13]);
    expect(locations(def(ws, localWrite, 'foo', 2, 0))).not.toContainEqual(['page.p', 13]);
    expect(locations(def(ws, localWrite, 'aParam', 1, 0))).not.toContainEqual(['page.p', 13]);
    expect(locations(def(ws, localWrite, 'lLocal', 1, 0))).not.toContainEqual(['page.p', 13]);
  });

  it('renames template methods but refuses context variables and keys', () => {
    const { dir, ws } = setup('f27');
    const page = path.join(dir, 'page.p');
    const child = path.join(dir, 'views', 'child.pt');
    const base = path.join(dir, 'views', 'base.pt');
    const imp1 = path.join(dir, 'views', 'imp1.pt');
    const imp2 = path.join(dir, 'views', 'imp2.pt');
    const own = path.join(dir, 'views', 'own.pt');

    expect(getPrepareRename(ws, uriOf(child), posOf(child, '$title', 0, 0))).toBeNull();
    expect('error' in getRenameEdits(ws, uriOf(child), posOf(child, '$title', 0, 0), 'newTitle')).toBe(true);
    expect(getPrepareRename(ws, uriOf(page), posOf(page, '$.title', 0, 3))).toBeNull();
    expect('error' in getRenameEdits(ws, uriOf(page), posOf(page, '$.title', 0, 3), 'newTitle')).toBe(true);

    const baseRename = getRenameEdits(ws, uriOf(child), posOf(child, '^fromBase', 0, 1), 'fromBase2');
    expect('error' in baseRename).toBe(false);
    if (!('error' in baseRename)) {
      const files = applyWorkspaceEdit(ws, baseRename.edit);
      expect(files.get(fs.realpathSync(base))).toContain('@fromBase2[]');
      expect(files.get(fs.realpathSync(child))).toContain('^fromBase2[]');
    }

    const sharedRename = getRenameEdits(ws, uriOf(child), posOf(child, '^shared', 0, 1), 'shared2');
    expect('error' in sharedRename).toBe(false);
    if (!('error' in sharedRename)) {
      const files = applyWorkspaceEdit(ws, sharedRename.edit);
      expect(files.get(fs.realpathSync(imp2))).toContain('@shared2[]');
      expect(files.get(fs.realpathSync(child))).toContain('^shared2[]');
      expect(files.get(fs.realpathSync(child))).toContain('^self.shared2[]');
      expect(files.get(fs.realpathSync(imp1))).toContain('@shared2[]');
      expect(files.get(fs.realpathSync(own))).toContain('@shared2[]');
      expect(files.get(fs.realpathSync(own))).toContain('^shared2[]');
    }
  });

  it('emits semantic tokens for template directives, paths and context variables', () => {
    const { dir, ws } = setup('f27');
    const child = path.join(dir, 'views', 'child.pt');
    const file = ws.findFileByUri(uriOf(child))!;
    const project = ws.getProjects()[0];
    const tokens = decodeSemanticTokens(
      file.text,
      computeSemanticTokens(file, project, ws.getSnapshot()),
    );
    expect(tokens.some((t) => t.line === 0 && t.type === 'decorator' && t.text === '#@base')).toBe(true);
    expect(tokens.some((t) => t.line === 0 && t.type === 'string' && t.text === './base.pt')).toBe(true);
    expect(tokens.some((t) => t.line === 4 && t.type === 'variable' && t.text === 'title')).toBe(true);
    expect(tokens.some((t) => t.line === 13 && t.type === 'variable' && t.text === 'subtitle')).toBe(true);
  });
});
