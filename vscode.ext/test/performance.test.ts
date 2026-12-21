import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateCatalog } from '@parser3-apus/catalog';
import { parse } from '@parser3-apus/parser';
import { pathToFileURL } from 'url';
import { ProjectIndex, WorkspaceManager } from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-perf-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function createLargeWorkspace(): {
  dir: string;
  snapshot: ReturnType<typeof validateCatalog>['snapshot'];
  fileCount: number;
} {
  const parent = tmpDir();
  const dir = path.join(parent, 'project');
  const cfg = path.join(parent, 'cfg');
  fs.mkdirSync(cfg, { recursive: true });
  fs.mkdirSync(path.join(dir, 'ignored'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored/\n');
  const fileCount = 30;
  for (let i = 0; i < fileCount; i++) {
    fs.writeFileSync(
      path.join(dir, `file${i}.p`),
      `@CLASS\nCase${i}\n@run[]\n  $result[ok]\n`,
    );
  }
  for (let i = 0; i < 10; i++) {
    fs.writeFileSync(
      path.join(dir, 'ignored', `hidden${i}.p`),
      `@CLASS\nHidden${i}\n@run[]\n  $result[ok]\n`,
    );
  }
  fs.writeFileSync(
    path.join(dir, 'main.p'),
    '@USE\nmissing.p\n@USE\nhidden0.p\n@CLASS\nMain\n@run[]\n  ^render[missing.pt]\n',
  );
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return { dir, snapshot: loaded.snapshot, fileCount: fileCount + 1 };
}

describe('cooperative workspace indexing', () => {
  it('yields the event loop during asynchronous initialization', async () => {
    const { dir, snapshot, fileCount } = createLargeWorkspace();
    const project = new ProjectIndex(dir, snapshot);
    let yielded = false;
    const pending = project.initializeAsync();
    setImmediate(() => {
      yielded = true;
    });
    await pending;
    expect(yielded).toBe(true);
    expect(project.getFiles()).toHaveLength(fileCount);
  });

  it('stops asynchronous initialization when cancelled during indexing', async () => {
    const { dir, snapshot, fileCount } = createLargeWorkspace();
    const project = new ProjectIndex(dir, snapshot);
    let cancelled = false;
    const pending = project.initializeAsync(() => cancelled);
    setImmediate(() => {
      cancelled = true;
    });
    await pending;
    expect(project.getFiles().length).toBeLessThan(fileCount);
    await project.updateSnapshotAsync(snapshot);
    expect(project.getFiles()).toHaveLength(fileCount);
  });

  it('yields and stops asynchronously during reload', async () => {
    const { dir, snapshot, fileCount } = createLargeWorkspace();
    const workspace = await WorkspaceManager.create([dir], snapshot);
    let cancelled = false;
    const pending = workspace.reloadAsync(() => cancelled);
    setImmediate(() => {
      cancelled = true;
    });
    await pending;
    expect(workspace.getProjects()[0].getFiles().length).toBeLessThan(fileCount);
  });

  it('yields during asynchronous open-document updates', async () => {
    const { dir, snapshot } = createLargeWorkspace();
    const workspace = await WorkspaceManager.create([dir], snapshot);
    const filePath = path.join(dir, 'file0.p');
    const text = '@CLASS\nCase0\n@run[]\n  $result[changed]\n';
    let yielded = false;
    const pending = workspace.updateOpenDocumentAsync(
      pathToFileURL(filePath).href,
      text,
      parse(text, { file: filePath }),
    );
    setImmediate(() => {
      yielded = true;
    });
    await pending;
    expect(yielded).toBe(true);
    expect(workspace.getProjects()[0].getFile(filePath)?.text).toBe(text);
  });

  it('cancels initial workspace creation when requested', async () => {
    const { dir, snapshot, fileCount } = createLargeWorkspace();
    let cancelled = false;
    const pending = WorkspaceManager.create([dir], snapshot, () => cancelled);
    setImmediate(() => {
      cancelled = true;
    });
    const workspace = await pending;
    expect(workspace.getProjects()[0].getFiles().length).toBeLessThan(fileCount);
  });

  it('recovers after a cancelled open-document update', async () => {
    const { dir, snapshot, fileCount } = createLargeWorkspace();
    const workspace = await WorkspaceManager.create([dir], snapshot);
    const project = workspace.getProjects()[0];
    const filePath = path.join(dir, 'file0.p');
    const text = '@CLASS\nCase0\n@run[]\n  $result[changed]\n';
    let cancelled = false;
    const pending = workspace.updateOpenDocumentAsync(
      pathToFileURL(filePath).href,
      text,
      parse(text, { file: filePath }),
      () => cancelled,
    );
    setImmediate(() => {
      cancelled = true;
    });
    await pending;
    const markerPath = path.join(dir, 'after-cancel.p');
    fs.writeFileSync(markerPath, '@main[]\n');
    await workspace.updateSnapshotAsync(snapshot);
    expect(project.getFile(markerPath)).toBeDefined();
    expect(project.getFiles()).toHaveLength(fileCount + 1);
  });

  it('recovers after a cancelled close-document reindex', async () => {
    const { dir, snapshot, fileCount } = createLargeWorkspace();
    const workspace = await WorkspaceManager.create([dir], snapshot);
    const project = workspace.getProjects()[0];
    const filePath = path.join(dir, 'file0.p');
    let cancelled = false;
    const pending = workspace.closeDocumentAsync(pathToFileURL(filePath).href, () => cancelled);
    setImmediate(() => {
      cancelled = true;
    });
    await pending;
    const markerPath = path.join(dir, 'after-close-cancel.p');
    fs.writeFileSync(markerPath, '@main[]\n');
    await workspace.updateSnapshotAsync(snapshot);
    expect(project.getFile(markerPath)).toBeDefined();
    expect(project.getFiles()).toHaveLength(fileCount + 1);
  });

  it('yields while descending through nested directories with few entries', async () => {
    const dir = tmpDir();
    let current = dir;
    let deepest = dir;
    for (let depth = 0; depth < 20; depth++) {
      const next = path.join(current, 'next');
      fs.mkdirSync(next, { recursive: true });
      fs.writeFileSync(path.join(current, `file${depth}.p`), '@main[]\n');
      current = next;
      deepest = next;
    }
    fs.writeFileSync(path.join(deepest, 'leaf.p'), '@main[]\n');
    const parent = path.dirname(dir);
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const project = new ProjectIndex(dir, loaded.snapshot);
    const pending = project.initializeAsync();
    setImmediate(() => {
      fs.writeFileSync(path.join(deepest, 'late.p'), '@main[]\n');
    });
    await pending;
    expect(project.getFile(path.join(deepest, 'late.p'))).toBeDefined();
  });

  it('creates an asynchronously initialized workspace manager', async () => {
    const { dir, snapshot, fileCount } = createLargeWorkspace();
    const workspace = await WorkspaceManager.create([dir], snapshot);
    expect(workspace.getProjects()[0].getFiles()).toHaveLength(fileCount);
  });
});
