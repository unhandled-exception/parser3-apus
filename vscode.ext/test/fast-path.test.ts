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
  resolveCodeActionDiagnostics,
} from '../packages/server/src';
import { getHoverForFile } from '../packages/server/src/hover';
import { cachedRegExp, globToRegExp } from '../packages/server/src/util';
import * as variables from '../packages/server/src/variables';
import * as diagnosticsModule from '../packages/server/src/diagnostics';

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

function createSingleFileWorkspace(fileName: string, text: string) {
  const parent = tmpDir();
  const dir = path.join(parent, 'project');
  const cfg = path.join(parent, 'cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(cfg, { recursive: true });
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, text);
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  const workspace = new WorkspaceManager([dir], loaded.snapshot);
  const project = workspace.getProjects()[0]!;
  const uri = pathToFileURL(filePath).href;
  const { file } = workspace.locate(uri);
  return { workspace, project, uri, file: file! };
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
    'pfDoc',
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

  it('answers a diagnostic quick fix before building the semantic variable index', () => {
    const text = [
      '@CLASS',
      'Typo',
      '@OPTIONS',
      'locals',
      '@run[aParam]',
      '  $result[$aParamm]',
      '',
    ].join('\n');
    const { workspace, project, uri, file } = createSingleFileWorkspace('typo.p', text);
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    rules['undefined-local'] = 'warning';
    const diagnostics = collectDiagnostics({ file, project, rules });
    expect(diagnostics.map((item) => item.code)).toEqual(['undefined-local']);
    const getFiles = vi.spyOn(project, 'getFiles');
    const buildVariableIndex = vi.spyOn(variables, 'buildVariableIndex');
    const actions = getCodeActions(
      workspace,
      uri,
      positionOf(text, '$aParamm', 1),
      diagnostics,
    );
    expect(actions.map((action) => action.title)).toContain('Заменить на $aParam');
    expect(actions.map((action) => action.title)).toEqual(
      expect.arrayContaining([
        'Подавить правило «undefined-local» в методе',
        'Подавить правило «undefined-local» в классе',
      ]),
    );
    expect(getFiles).not.toHaveBeenCalled();
    expect(buildVariableIndex).not.toHaveBeenCalled();
  });

  it('offers implicit-self-field bulk quick fix without project scans', () => {
    const text = [
      '@CLASS',
      'ImplicitBulk',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $self.field[1]',
      '  $field',
      '  ${field}',
      '@other[]',
      '  $field',
      '',
    ].join('\n');
    const { workspace, project, uri, file } = createSingleFileWorkspace('self.p', text);
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    rules['implicit-self-field'] = 'warning';
    const diagnostics = collectDiagnostics({ file, project, rules });
    expect(diagnostics).toHaveLength(3);
    const collectSpy = vi.spyOn(diagnosticsModule, 'collectDiagnostics');
    const buildVariableIndex = vi.spyOn(variables, 'buildVariableIndex');
    const getFiles = vi.spyOn(project, 'getFiles');
    try {
      const actions = getCodeActions(
        workspace,
        uri,
        positionOf(text, '$field', 1),
        diagnostics,
      );
      expect(actions.map((action) => action.title)).toEqual(
        expect.arrayContaining([
          'Заменить на $self.field',
          'Заменить все «$field» на «$self.field» в\u00a0методе',
          'Заменить все «$field» на «$self.field» в\u00a0классе ImplicitBulk',
        ]),
      );
      const classAction = actions.find(
        (action) =>
          action.title ===
          'Заменить все «$field» на «$self.field» в\u00a0классе ImplicitBulk',
      )!;
      expect(classAction.edit!.changes![uri]).toHaveLength(3);
      expect(collectSpy).not.toHaveBeenCalled();
      expect(buildVariableIndex).not.toHaveBeenCalled();
      expect(getFiles).not.toHaveBeenCalled();
    } finally {
      collectSpy.mockRestore();
      buildVariableIndex.mockRestore();
      getFiles.mockRestore();
    }
  });

  it('resolves codeAction diagnostics from context without full collectDiagnostics', () => {
    const { filePath, uri, text } = createWorkspace();
    const file = {
      path: filePath,
      uri,
      text,
      parse: parse(text, { file: filePath }),
      external: false,
    };
    const diagnostic = {
      range: { start: { line: 3, character: 0 }, end: { line: 3, character: 1 } },
      severity: 2,
      code: 'method-doc-marker',
      source: 'parser3-apus',
      message: 'В документации метода @m используйте «##» вместо одиночного «#»',
    };
    const collectSpy = vi.spyOn(diagnosticsModule, 'collectDiagnostics');
    try {
      expect(
        resolveCodeActionDiagnostics(file, [diagnostic], undefined, DEFAULT_DIAGNOSTIC_RULES),
      ).toEqual([diagnostic]);
      expect(collectSpy).not.toHaveBeenCalled();

      expect(
        resolveCodeActionDiagnostics(
          file,
          [],
          { diagnostics: [], text: file.text },
          DEFAULT_DIAGNOSTIC_RULES,
        ),
      ).toEqual([]);
      expect(collectSpy).not.toHaveBeenCalled();

      resolveCodeActionDiagnostics(file, [], undefined, DEFAULT_DIAGNOSTIC_RULES);
      expect(collectSpy).toHaveBeenCalledTimes(1);
    } finally {
      collectSpy.mockRestore();
    }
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

  it('answers variable hover locally without project-wide alias scan', () => {
    const { snapshot, filePath, uri, text } = createWorkspace();
    const project = new ProjectIndex(path.dirname(filePath), snapshot);
    const getFiles = vi.spyOn(project, 'getFiles');
    const getAliasTargetClasses = vi.spyOn(project, 'getAliasTargetClasses');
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
      positionOf(text, '$result[ok]', 1),
      { useVariableIndex: false },
    );
    expect(hover).not.toBeNull();
    expect(getFiles).not.toHaveBeenCalled();
    expect(getAliasTargetClasses).not.toHaveBeenCalled();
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

  it('stops hover, code actions and references mid-flight without partial results', () => {
    const { snapshot, filePath, uri, text } = createWorkspace();
    const workspace = new WorkspaceManager([path.dirname(filePath)], snapshot);
    const { file } = workspace.locate(uri);
    const diagnostics = collectDiagnostics({
      file: file!,
      rules: docMarkerRules(),
    });

    let hoverCalls = 0;
    const hover = getHover(
      workspace,
      uri,
      positionOf(text, '$result[ok]', 1),
      () => ++hoverCalls > 2,
    );
    expect(hover).toBeNull();
    expect(hoverCalls).toBeGreaterThan(2);

    let actionCalls = 0;
    const actions = getCodeActions(
      workspace,
      uri,
      positionOf(text, '# old marker'),
      diagnostics,
      () => ++actionCalls > 2,
    );
    expect(actions).toEqual([]);
    expect(actionCalls).toBeGreaterThan(2);

    let referenceCalls = 0;
    const references = getReferences(
      workspace,
      uri,
      positionOf(text, '@m[]', 1),
      true,
      () => ++referenceCalls > 2,
    );
    expect(references).toEqual([]);
    expect(referenceCalls).toBeGreaterThan(2);
  });

  it('caches compiled glob and dynamic regexp patterns', () => {
    expect(globToRegExp('src/**/*.p')).toBe(globToRegExp('src/**/*.p'));
    expect(globToRegExp('*.tmp.p').test('file.tmp.p')).toBe(true);
    expect(cachedRegExp('^Model(?:s)?$')).toBe(cachedRegExp('^Model(?:s)?$'));
    expect(cachedRegExp('^Model(?:s)?$')?.test('Models')).toBe(true);
    expect(cachedRegExp('[')).toBeUndefined();
    const stateful = cachedRegExp('Model', 'g');
    expect(stateful).not.toBe(cachedRegExp('Model', 'g'));
    stateful!.lastIndex = 3;
    expect(cachedRegExp('Model', 'g')?.lastIndex).toBe(0);
  });

  it('stops local rename edits mid-flight without returning a partial edit', () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const filePath = path.join(dir, 'rename.p');
    const uses = Array.from({ length: 60 }, (_, i) => `  $x[${i}]`).join('\n');
    const text = `@CLASS\nLocalRename\n@OPTIONS\nlocals\n@run[]\n${uses}\n`;
    fs.writeFileSync(filePath, text);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = new WorkspaceManager([dir], loaded.snapshot);
    const uri = pathToFileURL(filePath).href;
    let calls = 0;
    const result = getRenameEdits(
      workspace,
      uri,
      positionOf(text, '$x[0]', 1),
      'renamed',
      () => ++calls > 10,
    );
    expect(result).toEqual({ error: 'Операция отменена' });
    expect(calls).toBeGreaterThan(10);
  });

  it('stops workspace symbols when cancelled', () => {
    const { snapshot, filePath } = createWorkspace();
    let calls = 0;
    const result = getWorkspaceSymbols(
      new WorkspaceManager([path.dirname(filePath)], snapshot),
      '',
      () => ++calls > 1,
    );
    expect(result).toEqual([]);
    expect(calls).toBeGreaterThan(1);
  });
});
