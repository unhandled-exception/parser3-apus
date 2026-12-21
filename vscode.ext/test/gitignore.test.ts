import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { validateCatalog } from '@parser3-apus/catalog';
import { offsetToPosition, parse } from '@parser3-apus/parser';
import {
  ProjectIndex,
  WorkspaceManager,
  getReferences,
  getRenameEdits,
  getWorkspaceSymbols,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-gitignore-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup(
  files: Record<string, string>,
  projectCatalog?: Record<string, unknown>,
): { dir: string; ws: WorkspaceManager; files: string[]; project: ProjectIndex } {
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
  if (projectCatalog !== undefined) {
    const full = path.join(dir, '.parser3-apus', 'catalog.json');
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, JSON.stringify({ schemaVersion: 1, ...projectCatalog }));
  }
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  const ws = new WorkspaceManager([dir], loaded.snapshot);
  const project = ws.getProjects()[0];
  const indexed = project
    .getFiles()
    .map((file) => path.relative(dir, file.path).split(path.sep).join('/'))
    .sort();
  return { dir, ws, files: indexed, project };
}

describe('gitignore filtering', () => {
  it('applies root, nested and negated .gitignore rules while indexing and querying paths', () => {
    const { dir, files, project } = setup({
      '.gitignore': [
        '# comment',
        '/root-only.p',
        'anchored.p',
        'sub/slashed.p',
        '*.tmp.p',
        'dir-only/',
        'ignored-dir/',
        '!ignored-dir/keep.p',
        '',
      ].join('\n'),
      'root-only.p': '@main[]\n',
      'sub/root-only.p': '@main[]\n',
      'anchored.p': '@main[]\n',
      'sub/anchored.p': '@main[]\n',
      'sub/other/anchored.p': '@main[]\n',
      'sub/slashed.p': '@main[]\n',
      'sub/other/slashed.p': '@main[]\n',
      'tmp.tmp.p': '@main[]\n',
      'sub/x.tmp.p': '@main[]\n',
      'kept.p': '@main[]\n',
      'dir-only/inside.p': '@main[]\n',
      'sub/dir-only': '@main[]\n',
      'ignored-dir/keep.p': '@main[]\n',
      'nested/.gitignore': ['*.local.p', '!keep.local.p', 'own.p', ''].join('\n'),
      'nested/a.local.p': '@main[]\n',
      'nested/keep.local.p': '@main[]\n',
      'nested/own.p': '@main[]\n',
      'nested/deep/own.p': '@main[]\n',
      'other/own.p': '@main[]\n',
    });

    expect(files).toEqual([
      'kept.p',
      'nested/keep.local.p',
      'other/own.p',
      'sub/other/slashed.p',
      'sub/root-only.p',
    ]);
    expect(project.isIgnoredPath(path.join(dir, 'root-only.p'))).toBe(true);
    expect(project.isIgnoredPath(path.join(dir, 'sub/root-only.p'))).toBe(false);
    expect(project.isIgnoredPath(path.join(dir, 'sub/anchored.p'))).toBe(true);
    expect(project.isIgnoredPath(path.join(dir, 'sub/other/slashed.p'))).toBe(false);
    expect(project.isIgnoredPath(path.join(dir, 'ignored-dir'), true)).toBe(true);
    expect(project.isIgnoredPath(path.join(dir, 'ignored-dir/keep.p'))).toBe(true);
    expect(project.isIgnoredPath(path.join(dir, 'nested/keep.local.p'))).toBe(false);
    expect(project.isIgnoredPath(path.join(dir, 'sub/dir-only'))).toBe(false);
  });

  it('supports double-star, wildcard and character-class patterns', () => {
    const { dir, files, project } = setup({
      '.gitignore': [
        'build/**',
        '**/generated/*.p',
        'a/**/target.p',
        '\\#hash.p',
        '\\!bang.p',
        'space\\ name.p',
        '[ab].p',
        'q?.p',
        '',
      ].join('\n'),
      'build/out.p': '@main[]\n',
      'build/deep/out.p': '@main[]\n',
      'generated/x.p': '@main[]\n',
      'nested/generated/y.p': '@main[]\n',
      'generated/nested/z.p': '@main[]\n',
      'a/target.p': '@main[]\n',
      'a/x/target.p': '@main[]\n',
      'a/x/y/target.p': '@main[]\n',
      'z/a/target.p': '@main[]\n',
      '#hash.p': '@main[]\n',
      '!bang.p': '@main[]\n',
      'space name.p': '@main[]\n',
      'a.p': '@main[]\n',
      'b.p': '@main[]\n',
      'c.p': '@main[]\n',
      'q1.p': '@main[]\n',
      'q12.p': '@main[]\n',
      'kept.p': '@main[]\n',
    });

    expect(files).toEqual([
      'c.p',
      'generated/nested/z.p',
      'kept.p',
      'q12.p',
      'z/a/target.p',
    ]);
    expect(project.isIgnoredPath(path.join(dir, 'build/deep/out.p'))).toBe(true);
    expect(project.isIgnoredPath(path.join(dir, 'nested/generated/y.p'))).toBe(true);
    expect(project.isIgnoredPath(path.join(dir, 'space name.p'))).toBe(true);
  });

  it('does not re-include a file from an excluded directory', () => {
    const { dir, files, project } = setup({
      '.gitignore': ['excluded/', '!excluded/keep.p', ''].join('\n'),
      'excluded/keep.p': '@main[]\n',
      'excluded/other.p': '@main[]\n',
      'kept.p': '@main[]\n',
    });
    expect(files).toEqual(['kept.p']);
    expect(project.isIgnoredPath(path.join(dir, 'excluded/keep.p'))).toBe(true);
  });

  it('keeps ignored files out when project.include lists them explicitly', () => {
    const { files } = setup(
      {
        '.gitignore': 'ignored.p\n',
        'ignored.p': '@main[]\n',
        'kept.p': '@main[]\n',
      },
      { project: { include: ['ignored.p', 'kept.p'], exclude: [], useGitignore: true } },
    );
    expect(files).toEqual(['kept.p']);
  });

  it('loads ignored files on demand for explicit classDef and template references', () => {
    const { dir, ws, files, project } = setup({
      '.gitignore': 'models/secret.p\nviews/tpl.pt\n',
      'models/secret.p': '@CLASS\nSecret\n@run[]\n  $result[ok]\n',
      'views/tpl.pt': '@CLASS\nTpl\n@main[]\n  $result[ok]\n',
      'page.p': [
        '@CLASS',
        'Page',
        '@config[]',
        '  $.module[models/secret.p@Secret]',
        '@main[]',
        '  ^render[views/tpl.pt]',
        '',
      ].join('\n'),
    });
    const pagePath = path.join(dir, 'page.p');
    const secretPath = path.join(dir, 'models', 'secret.p');
    const tplPath = path.join(dir, 'views', 'tpl.pt');
    expect(files).toEqual(['page.p']);
    expect(project.isIgnoredPath(secretPath)).toBe(true);
    const literal = project
      .getClassDefLiterals()
      .find((entry) => entry.classDef.className === 'Secret');
    expect(literal?.targetFile.path).toBe(secretPath);
    expect(literal?.declarations).toHaveLength(1);
    expect(ws.findFileByUri(pathToFileURL(secretPath).href)?.path).toBe(secretPath);
    expect(getWorkspaceSymbols(ws, 'Secret')).toEqual([]);
    const pageFile = project.getFile(pagePath)!;
    expect(
      project.getTemplatePathRefs(pageFile).some((ref) => ref.targetPath === tplPath),
    ).toBe(true);
    expect(ws.findFileByUri(pathToFileURL(tplPath).href)?.path).toBe(tplPath);
    expect(project.getFiles().map((file) => path.relative(dir, file.path))).toEqual(['page.p']);
  });

  it('resolves explicit references by unique suffix into ignored files without leaking occurrences', () => {
    const { dir, ws, files, project } = setup({
      '.gitignore': 'lib/util.p\nviews/tpl.pt\n',
      'lib/util.p': '@CLASS\nUtil\n@BASE Foo\n@run[]\n  ^Foo:bar[]\n',
      'views/tpl.pt': '@CLASS\nTpl\n@main[]\n  $result[ok]\n',
      'main.p': [
        '@USE',
        'util.p',
        '@CLASS',
        'Foo',
        '@bar[]',
        '  $result[ok]',
        '@main[]',
        '  ^render[tpl.pt]',
        '',
      ].join('\n'),
    });
    const mainPath = path.join(dir, 'main.p');
    const utilPath = path.join(dir, 'lib', 'util.p');
    const tplPath = path.join(dir, 'views', 'tpl.pt');
    expect(files).toEqual(['main.p']);
    expect(project.resolvePathCandidates(mainPath, 'util.p')).toEqual([utilPath]);
    expect(project.getFile(utilPath)).toBeDefined();
    expect(ws.findFileByUri(pathToFileURL(utilPath).href)?.path).toBe(utilPath);
    expect(project.getAllClassReferences('Foo')).toEqual([]);
    expect(project.getAllCalls().some(({ file }) => file.path === utilPath)).toBe(false);
    const mainFile = project.getFile(mainPath)!;
    expect(
      project.getTemplatePathRefs(mainFile).some((ref) => ref.targetPath === tplPath),
    ).toBe(true);
    expect(project.getFile(tplPath)).toBeDefined();
    expect(project.getFiles().map((file) => path.relative(dir, file.path))).toEqual(['main.p']);
  });

  it('excludes ignored declarations from references and rename edits', () => {
    const { dir, ws, files } = setup({
      '.gitignore': 'lib/util.p\n',
      'lib/util.p': '@CLASS\nSecret\n@run[]\n  $result[ok]\n',
      'main.p': [
        '@USE',
        'lib/util.p',
        '@CLASS',
        'Foo',
        '@BASE Secret',
        '@run[]',
        '  ^Secret:run[]',
        '',
      ].join('\n'),
    });
    const mainPath = path.join(dir, 'main.p');
    const utilPath = path.join(dir, 'lib', 'util.p');
    const mainUri = pathToFileURL(mainPath).href;
    const utilUri = pathToFileURL(utilPath).href;
    const mainText = fs.readFileSync(mainPath, 'utf8');
    const position = offsetToPosition(mainText, mainText.indexOf('@BASE Secret') + '@BASE '.length);
    expect(files).toEqual(['main.p']);
    expect(ws.findFileByUri(utilUri)?.path).toBe(utilPath);
    const refs = getReferences(ws, mainUri, position, true);
    expect(refs.length).toBeGreaterThan(0);
    expect(refs.every((location) => location.uri === mainUri)).toBe(true);
    const renamed = getRenameEdits(ws, mainUri, position, 'Hidden');
    expect('error' in renamed).toBe(false);
    if ('error' in renamed) throw new Error(renamed.error);
    expect(Object.keys(renamed.edit.changes)).toEqual([mainUri]);
  });

  it('excludes ignored source files from use-path references', () => {
    const { dir, ws, files } = setup({
      '.gitignore': 'lib/util.p\n',
      'common.p': '@CLASS\nCommon\n@run[]\n  $result[ok]\n',
      'lib/util.p': '@USE\ncommon.p\n@CLASS\nUtil\n@run[]\n  $result[ok]\n',
      'main.p': '@USE\ncommon.p\n@CLASS\nMain\n@run[]\n  $result[ok]\n',
      'second.p': '@USE\nlib/util.p\n@CLASS\nSecond\n@run[]\n  $result[ok]\n',
    });
    const mainPath = path.join(dir, 'main.p');
    const utilPath = path.join(dir, 'lib', 'util.p');
    const mainUri = pathToFileURL(mainPath).href;
    const mainText = fs.readFileSync(mainPath, 'utf8');
    const position = offsetToPosition(mainText, mainText.indexOf('common.p'));
    expect(files).toEqual(['common.p', 'main.p', 'second.p']);
    expect(ws.findFileByUri(pathToFileURL(utilPath).href)?.path).toBe(utilPath);
    const refs = getReferences(ws, mainUri, position, true);
    expect(refs.length).toBeGreaterThan(0);
    expect(refs.every((location) => location.uri === mainUri)).toBe(true);
  });

  it('resolves ignored suffixes from the in-memory index without rescanning the tree', () => {
    const { dir, project } = setup({
      '.gitignore': 'lib/\n',
      'lib/other.p': '@main[]\n',
      'main.p': '@main[]\n',
    });
    const mainPath = path.join(dir, 'main.p');
    const otherPath = path.join(dir, 'lib', 'other.p');
    expect(project.resolvePathCandidates(mainPath, 'other.p')).toEqual([otherPath]);
    fs.rmSync(path.join(dir, 'lib'), { recursive: true, force: true });
    expect(project.resolvePathCandidates(mainPath, 'other.p')).toEqual([otherPath]);
    expect(project.resolvePathCandidates(mainPath, 'missing.p')).toEqual([]);
  });

  it('adds a newly opened document to the suffix index', () => {
    const { dir, project } = setup({ 'main.p': '@main[]\n' });
    const mainPath = path.join(dir, 'main.p');
    const unsavedPath = path.join(dir, 'unsaved.p');
    const text = '@main[]\n';
    project.updateOpenDocument(pathToFileURL(unsavedPath).href, text, parse(text, { file: unsavedPath }));
    expect(project.resolvePathCandidates(mainPath, 'unsaved.p')).toEqual([unsavedPath]);
  });

  it('reindexes when project.useGitignore changes', () => {
    const { dir, ws } = setup(
      {
        '.gitignore': 'ignored.p\n',
        'ignored.p': '@main[]\n',
        'kept.p': '@main[]\n',
      },
      { project: { useGitignore: true } },
    );
    const project = ws.getProjects()[0];
    expect(project.getFile(path.join(dir, 'ignored.p'))).toBeUndefined();
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({ schemaVersion: 1, project: { useGitignore: false } }),
    );
    const loaded = validateCatalog({
      projectRoots: [dir],
      configDir: path.join(path.dirname(dir), 'cfg'),
    });
    expect(loaded.errors).toEqual([]);
    ws.updateSnapshot(loaded.snapshot);
    expect(project.getFile(path.join(dir, 'ignored.p'))).toBeDefined();
  });

  it('indexes ignored files when project.useGitignore is false', () => {
    const { dir, files, project } = setup(
      {
        '.gitignore': 'ignored.p\n',
        'ignored.p': '@main[]\n',
        'kept.p': '@main[]\n',
      },
      { project: { useGitignore: false } },
    );
    expect(files).toEqual(['ignored.p', 'kept.p']);
    expect(project.isIgnoredPath(path.join(dir, 'ignored.p'))).toBe(false);
  });
});
