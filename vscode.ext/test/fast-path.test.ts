import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse, positionToOffset } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  ProjectIndex,
  WorkspaceManager,
  collectDiagnostics,
  getCodeActions,
  getDefinition,
  getHover,
  getPrepareRename,
  getReferences,
  getRenameEdits,
  getWorkspaceSymbols,
} from '../packages/server/src';
import { getHoverForFile } from '../packages/server/src/hover';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-fast-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function positionOf(text: string, needle: string, delta = 0): { line: number; character: number } {
  const index = text.indexOf(needle) + delta;
  const before = text.slice(0, index).split('\n');
  return { line: before.length - 1, character: before[before.length - 1]!.length };
}

function docMarkerRules(): typeof DEFAULT_DIAGNOSTIC_RULES {
  const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
  for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
  rules['method-doc-marker'] = 'warning';
  return rules;
}

function createWorkspace() {
  const parent = tmpDir();
  const dir = path.join(parent, 'project');
  const cfg = path.join(parent, 'cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(cfg, { recursive: true });
  const filePath = path.join(dir, 'doc.p');
  const text = [
    '@CLASS',
    'Doc',
    '@m[]',
    '# old marker',
    '  $result[ok]',
    '@n[]',
    '## documented',
    '  $result[1]',
    '',
  ].join('\n');
  fs.writeFileSync(filePath, text);
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return {
    dir,
    snapshot: loaded.snapshot,
    filePath,
    uri: pathToFileURL(filePath).href,
    text,
  };
}

describe('fast hover and quick fix paths', () => {
  it('offers a diagnostic quick fix without scanning all project files', () => {
    const { snapshot, filePath, uri, text } = createWorkspace();
    const workspace = new WorkspaceManager([path.dirname(filePath)], snapshot);
    const project = workspace.getProjects()[0]!;
    const getFiles = vi.spyOn(project, 'getFiles');
    const getModuleBindings = vi.spyOn(project, 'getModuleBindings');
    const { file } = workspace.locate(uri);
    expect(file).toBeDefined();
    const diagnostics = collectDiagnostics({
      file: file!,
      rules: docMarkerRules(),
    });
    expect(diagnostics.some((item) => item.code === 'method-doc-marker')).toBe(true);
    const position = positionOf(text, '# old marker');
    const actions = getCodeActions(workspace, uri, position, diagnostics);
    expect(actions.some((action) => action.title === 'Заменить «#» на «##»')).toBe(true);
    expect(getFiles).not.toHaveBeenCalled();
    expect(getModuleBindings).not.toHaveBeenCalled();
  });

  it('answers hover from the local file without an initialized project index', () => {
    const { snapshot, filePath, uri, text } = createWorkspace();
    const project = new ProjectIndex(path.dirname(filePath), snapshot);
    const file = {
      path: filePath,
      uri,
      text,
      parse: parse(text, { file: filePath }),
      external: false,
    };
    const hover = getHoverForFile(
      project,
      file,
      positionOf(text, '@m[]', 1),
      { useVariableIndex: false },
    );
    expect(hover?.contents).toMatchObject({
      value: expect.stringContaining('@m[]'),
    });
  });

  it('stops request-specific work when cancelled', () => {
    const { snapshot, filePath, uri, text } = createWorkspace();
    const workspace = new WorkspaceManager([path.dirname(filePath)], snapshot);
    const methodPosition = positionOf(text, '@m[]', 1);
    const cancelled = () => true;

    expect(getHover(workspace, uri, methodPosition, cancelled)).toBeNull();
    expect(getDefinition(workspace, uri, methodPosition, cancelled)).toEqual([]);
    expect(getReferences(workspace, uri, methodPosition, true, cancelled)).toEqual([]);
    expect(getWorkspaceSymbols(workspace, '', cancelled)).toEqual([]);
    expect(getPrepareRename(workspace, uri, methodPosition, cancelled)).toBeNull();
    expect(getRenameEdits(workspace, uri, methodPosition, 'renamed', cancelled)).toEqual({
      error: 'Операция отменена',
    });
    expect(getCodeActions(workspace, uri, methodPosition, [], cancelled)).toEqual([]);
  });

  it('stops variable index building as soon as cancellation is requested', () => {
    const { snapshot, filePath } = createWorkspace();
    const project = new ProjectIndex(path.dirname(filePath), snapshot);
    // Проект не инициализирован: индекс пуст, но сам вызов не должен бросать.
    let calls = 0;
    const result = getWorkspaceSymbols(
      new WorkspaceManager([path.dirname(filePath)], snapshot),
      '',
      () => {
        calls++;
        return calls > 1;
      },
    );
    expect(result).toEqual([]);
    expect(calls).toBeGreaterThan(1);
    expect(project.getFiles()).toEqual([]);
  });
});
