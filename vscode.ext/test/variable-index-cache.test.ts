import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import { WorkspaceManager } from '../packages/server/src';
import { buildVariableIndex } from '../packages/server/src/variables';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-varindex-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function createWorkspace(): {
  workspace: WorkspaceManager;
  project: ReturnType<WorkspaceManager['getProjects']>[number];
  aPath: string;
  bPath: string;
} {
  const parent = tmpDir();
  const dir = path.join(parent, 'project');
  const cfg = path.join(parent, 'cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(cfg, { recursive: true });
  const aPath = path.join(dir, 'a.p');
  const bPath = path.join(dir, 'b.p');
  fs.writeFileSync(
    aPath,
    '@CLASS\nA\n@run[]\n  $localA[1]\n  $result[$localA]\n',
  );
  fs.writeFileSync(
    bPath,
    '@CLASS\nB\n@run[]\n  $localB[1]\n  $result[$localB]\n',
  );
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  const workspace = new WorkspaceManager([dir], loaded.snapshot);
  return { workspace, project: workspace.getProjects()[0]!, aPath, bPath };
}

describe('incremental variable index cache', () => {
  it('reuses unchanged file contributions on repeated requests', () => {
    const { project, bPath } = createWorkspace();
    const first = buildVariableIndex(project);
    expect(first).toBeDefined();
    const firstB = first!.hitsByFile.get(bPath);
    expect(firstB).toBeDefined();

    const second = buildVariableIndex(project);
    expect(second).toBe(first);
    expect(second!.hitsByFile.get(bPath)).toBe(firstB);
  });

  it('updates only the changed file and keeps untouched file entries', async () => {
    const { workspace, project, aPath, bPath } = createWorkspace();
    const first = buildVariableIndex(project)!;
    const firstB = first.hitsByFile.get(bPath);

    const text = '@CLASS\nA\n@run[]\n  $renamedA[1]\n  $result[$renamedA]\n';
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(aPath).href,
      text,
      parse(text, { file: aPath }),
      undefined,
      false,
    );

    const second = buildVariableIndex(project)!;
    expect(second.hitsByFile.get(bPath)).toBe(firstB);
    const hitsA = second.hitsByFile.get(aPath) ?? [];
    expect(hitsA.length).toBeGreaterThan(0);
    expect(hitsA.some((hit) => hit.key.includes('renamedA'))).toBe(true);
    expect(hitsA.some((hit) => hit.key.includes('localA'))).toBe(false);

    await workspace.refreshMetadataAsync();
    const third = buildVariableIndex(project)!;
    expect(third.hitsByFile.get(bPath)).toBe(firstB);
    expect(third.hitsByFile.get(aPath)?.some((hit) => hit.key.includes('renamedA'))).toBe(true);
  });

  it('keeps foreach locals of untouched files with the same scope offset', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const aPath = path.join(dir, 'a.p');
    const bPath = path.join(dir, 'b.p');
    const body = '@run[]\n  $h[^hash::create[]]\n  ^h.foreach[k;v]{$result[$v]}\n';
    fs.writeFileSync(aPath, `@CLASS\nA\n${body}`);
    fs.writeFileSync(bPath, `@CLASS\nB\n${body}`);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = new WorkspaceManager([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    buildVariableIndex(project);

    const changedText = `@CLASS\nA\n@run[]\n  $h[^hash::create[]]\n  $extra[1]\n  ^h.foreach[k;v]{$result[$v]}\n`;
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(aPath).href,
      changedText,
      parse(changedText, { file: aPath }),
      undefined,
      false,
    );
    const index = buildVariableIndex(project)!;
    const bForeachHit = index.hitsByFile
      .get(bPath)
      ?.find((hit) => hit.key.startsWith('foreach:'));
    expect(bForeachHit).toBeDefined();
    expect(
      index.locals
        .get(bForeachHit!.key)
        ?.some((site) => site.file.path === bPath),
    ).toBe(true);
  });

  it('stops building when cancelled', () => {
    const { project } = createWorkspace();
    let checks = 0;
    const result = buildVariableIndex(project, () => {
      checks++;
      return checks > 2;
    });
    expect(result).toBeUndefined();
    expect(checks).toBeGreaterThan(2);
  });
});
