import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateCatalog } from '@parser3-apus/catalog';
import { offsetToPosition, parse } from '@parser3-apus/parser';
import { pathToFileURL } from 'url';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  DocumentManager,
  PendingDocumentWork,
  ProjectIndex,
  WorkspaceManager,
  collectDiagnostics,
  getCodeActionsForFile,
  getCompletions,
  getDefinition,
  getDocumentLinks,
  getHover,
  getReferences,
  getRefactorCodeActionsForFile,
  getRenameEdits,
  getSignatureHelp,
  localDiagnosticRuleSettings,
} from '../packages/server/src';
import * as variables from '../packages/server/src/variables';
import * as diagnosticsModule from '../packages/server/src/diagnostics';
import * as optionsModule from '../packages/server/src/options';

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

describe('hot path caches', () => {
  it('serves getFiles and ORM fields from cache and refreshes them after reindexing', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.p\n');
    fs.writeFileSync(
      path.join(dir, 'main.p'),
      '@CLASS\nBase\n@create[]\n  ^self.addFields[$.fieldA[]]\n@run[]\n  $result[ok]\n',
    );
    fs.writeFileSync(
      path.join(dir, 'ignored.p'),
      '@CLASS\nIgnored\n@create[]\n  ^self.addFields[$.fieldB[]]\n@run[]\n  $result[ok]\n',
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const project = new ProjectIndex(dir, loaded.snapshot);
    project.initialize();
    const ignored = vi.spyOn(project, 'isIgnoredPath');

    expect(project.getFiles().map((file) => path.basename(file.path))).toEqual(['main.p']);
    expect(project.getOrmFieldDeclarations().map((field) => field.name)).toEqual(['fieldA']);

    ignored.mockClear();
    expect(project.getFiles().map((file) => path.basename(file.path))).toEqual(['main.p']);
    expect(project.getOrmFieldDeclarations().map((field) => field.name)).toEqual(['fieldA']);
    expect(ignored).not.toHaveBeenCalled();

    fs.writeFileSync(path.join(dir, '.gitignore'), '');
    await project.initializeAsync();
    expect(
      project
        .getFiles()
        .map((file) => path.basename(file.path))
        .sort(),
    ).toEqual(['ignored.p', 'main.p']);
    expect(
      project
        .getOrmFieldDeclarations()
        .map((field) => field.name)
        .sort(),
    ).toEqual(['fieldA', 'fieldB']);

    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sub', '.gitignore'), 'deep.p\n');
    fs.writeFileSync(path.join(dir, 'sub', 'deep.p'), '@CLASS\nDeep\n');
    await project.initializeAsync();
    expect(
      project
        .getFiles()
        .map((file) => path.relative(dir, file.path).split(path.sep).join('/'))
        .sort(),
    ).toEqual(['ignored.p', 'main.p']);

    fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.p\n!ignored.p\n');
    await project.initializeAsync();
    expect(project.isIgnoredPath(path.join(dir, 'ignored.p'))).toBe(false);
    expect(project.isIgnoredPath(path.join(dir, 'ignored.p'))).toBe(false);
    expect(
      project
        .getFiles()
        .map((file) => path.relative(dir, file.path).split(path.sep).join('/'))
        .sort(),
    ).toEqual(['ignored.p', 'main.p']);

    const openedPath = path.join(dir, 'opened.p');
    const openedText = '@CLASS\nOpened\n';
    const openedUri = pathToFileURL(openedPath).href;
    await project.updateOpenDocumentAsync(
      openedUri,
      openedText,
      parse(openedText, { file: openedPath }),
      undefined,
      false,
    );
    expect(project.getFiles().some((file) => file.path === openedPath)).toBe(true);
    await project.removeOpenDocumentOverrideAsync(openedUri);
    expect(project.getFiles().some((file) => file.path === openedPath)).toBe(false);
  });

  it('refreshes cached files and ORM fields after a snapshot change', () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.p\n');
    fs.writeFileSync(
      path.join(dir, 'main.p'),
      '@CLASS\nBase\n@create[]\n  ^self.addFields[$.fieldA[]]\n@run[]\n  $result[ok]\n',
    );
    fs.writeFileSync(
      path.join(dir, 'ignored.p'),
      '@CLASS\nIgnored\n@create[]\n  ^self.addFields[$.fieldB[]]\n@run[]\n  $result[ok]\n',
    );
    const initial = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(initial.errors).toEqual([]);
    const project = new ProjectIndex(dir, initial.snapshot);
    project.initialize();
    expect(project.getFiles().map((file) => path.basename(file.path))).toEqual(['main.p']);
    expect(project.getOrmFieldDeclarations().map((field) => field.name)).toEqual(['fieldA']);

    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({ schemaVersion: 1, project: { useGitignore: false } }),
    );
    const updated = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(updated.errors).toEqual([]);
    const initializationsBefore = project.getStats().fullInitializations;
    project.updateSnapshot(updated.snapshot);
    expect(project.getStats().fullInitializations).toBe(initializationsBefore + 1);
    expect(
      project
        .getFiles()
        .map((file) => path.basename(file.path))
        .sort(),
    ).toEqual(['ignored.p', 'main.p']);
    expect(
      project
        .getOrmFieldDeclarations()
        .map((field) => field.name)
        .sort(),
    ).toEqual(['fieldA', 'fieldB']);
  });

  it('uses an explicit local-only rule set for local diagnostics', () => {
    const local = localDiagnosticRuleSettings(DEFAULT_DIAGNOSTIC_RULES);
    expect(local['undefined-local']).toBe('off');
    expect(local['commented-assignment']).toBe('off');
    expect(local['commented-code']).toBe('information');
    expect(local['unreachable-code']).toBe('warning');
    expect(local['unused-local']).toBe('information');
    expect(local['implicit-self-field']).toBe('off');
    expect(local['call-vs-construct']).toBe('off');
    expect(local['option-key']).toBe('warning');
    expect(local['method-doc-marker']).toBe('warning');
    expect(local['method-doc-args']).toBe('warning');
  });

  it('invalidates cached ORM fields when metadata rebuild removes them', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const filePath = path.join(dir, 'main.p');
    const text = '@CLASS\nBase\n@create[]\n  ^self.addFields[$.fieldA[]]\n@run[]\n  $result[ok]\n';
    fs.writeFileSync(filePath, text);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const project = new ProjectIndex(dir, loaded.snapshot);
    project.initialize();
    expect(project.getOrmFieldDeclarations().map((field) => field.name)).toEqual(['fieldA']);
    expect(project.getDirectFieldNames('Base').has('fieldA')).toBe(true);

    const newText = '@CLASS\nBase\n@run[]\n  $result[ok]\n';
    await project.updateOpenDocumentAsync(
      pathToFileURL(filePath).href,
      newText,
      parse(newText, { file: filePath }),
      undefined,
      false,
    );
    await project.refreshMetadataAsync();
    expect(project.getOrmFieldDeclarations()).toEqual([]);
    expect(project.getDirectFieldNames('Base').has('fieldA')).toBe(false);
  });

  it('does not run disabled diagnostics rules', () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const filePath = path.join(dir, 'main.p');
    const text = [
      '@CLASS',
      'Model',
      '@create[]',
      '  ^self.addFields[$.isAdmin[]]',
      '@run[aOptions]',
      '  $self.sut[^Model::create[]]',
      '  ^self.sut.new[$.IsAdmin(true)]',
      '  $value[$unknown]',
      '',
    ].join('\n');
    fs.writeFileSync(filePath, text);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const project = new ProjectIndex(dir, loaded.snapshot);
    project.initialize();
    const file = project.getFile(filePath)!;
    const methods = [
      'getKnownMemberNames',
      'getKnownFieldNames',
      'getKnownStorageFieldNames',
      'getOrmFieldDeclarations',
    ] as const;
    const spies = methods.map((method) => vi.spyOn(project, method));
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    expect(collectDiagnostics({ file, project, rules })).toEqual([]);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('checks commented assignments without project scans or ORM lookups', () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    for (let i = 0; i < 20; i++) {
      fs.writeFileSync(
        path.join(dir, `file${i}.p`),
        `@CLASS\nCase${i}\n@run[]\n  $result[ok]\n`,
      );
    }
    const commentLines = Array.from({ length: 2000 }, (_, i) => `# $lVar${i}[1]`);
    const targetPath = path.join(dir, 'target.p');
    fs.writeFileSync(
      targetPath,
      [
        '@CLASS',
        'LocalVars',
        '@OPTIONS',
        'locals',
        '@run[]',
        ...commentLines,
        '  $result[$lVar0]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const project = new ProjectIndex(dir, loaded.snapshot);
    project.initialize();
    const file = project.getFile(targetPath)!;
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    rules['commented-assignment'] = 'warning';
    const getFiles = vi.spyOn(project, 'getFiles');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    try {
      const diagnostics = collectDiagnostics({ file, project, rules });
      expect(diagnostics.map((item) => item.code)).toEqual(['commented-assignment']);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
    } finally {
      getFiles.mockRestore();
      getOrm.mockRestore();
    }
  });

});

describe('document links hot path', () => {
  it('resolves open-document links without metadata rebuilds or project scans', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const targetPath = path.join(dir, 'lib', 'target.p');
    fs.writeFileSync(targetPath, '@CLASS\nTarget\n');
    const filePath = path.join(dir, 'sub', 'main.p');
    const text = [
      '@CLASS',
      'Main',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  ^use[lib/target.p]',
      '  ^use( "lib/target.p" )',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(filePath, text);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const uri = pathToFileURL(filePath).href;
    const edited = text.replace('$result[ok]', '$result[ok ]');
    await workspace.updateOpenDocumentAsync(
      uri,
      edited,
      parse(edited, { file: filePath }),
      undefined,
      false,
    );
    const before = project.getStats();
    const getFiles = vi.spyOn(project, 'getFiles');
    const file = project.getFile(filePath)!;
    const expectedTarget = pathToFileURL(fs.realpathSync(targetPath)).href;
    for (let i = 0; i < 3; i++) {
      const links = getDocumentLinks(file, project);
      expect(links).toHaveLength(2);
      for (const link of links) expect(link.target).toBe(expectedTarget);
    }
    expect(project.getStats()).toEqual(before);
    expect(getFiles).not.toHaveBeenCalled();
  });
});

describe('incremental metadata updates', () => {
  it('updates metadata ranges for a body-only edit without a full metadata rebuild', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const filePath = path.join(dir, 'model.p');
    const text = [
      '@CLASS',
      'Model',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  ^self.addFields[$.field[]]',
      '@run[]',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(filePath, text);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const before = project.getStats();
    const oldField = project.getOrmFieldDeclarations().find((field) => field.name === 'field')!;
    const edited = text
      .replace('@OPTIONS\nlocals\n@create[]', '@OPTIONS\nlocals\n\n@create[]')
      .replace('$result[ok]', '$result[changed]');
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(filePath).href,
      edited,
      parse(edited, { file: filePath }),
      undefined,
      false,
    );
    expect(project.getStats().metadataRebuilds).toBe(before.metadataRebuilds);
    const newField = project
      .getOrmFieldDeclarations()
      .find((candidate) => candidate.name === 'field')!;
    expect(newField.range.start).toBeGreaterThan(oldField.range.start);
    expect(edited.slice(newField.range.start, newField.range.end)).toBe('field');
  });

  it('updates declared properties and hash ranges after a body-only edit', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const filePath = path.join(dir, 'model.p');
    const text = [
      '@CLASS',
      'Model',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  ^self.defProperty[foo]',
      '  $self.data[^hash::create[$.alpha[1]]]',
      '@run[]',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(filePath, text);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    expect(project.getKnownMemberNames('Model').has('foo')).toBe(true);
    const entryBefore = project
      .getFieldStaticTypes('Model', 'data')
      .find((value) => value.kind === 'hash')
      ?.entries?.find((entry) => entry.name === 'alpha');
    expect(entryBefore).toBeDefined();
    expect(text.slice(entryBefore!.range.start, entryBefore!.range.end)).toBe('alpha');

    const shifted = text.replace('@OPTIONS\nlocals\n@create[]', '@OPTIONS\nlocals\n\n@create[]');
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(filePath).href,
      shifted,
      parse(shifted, { file: filePath }),
      undefined,
      false,
    );
    const entryAfter = project
      .getFieldStaticTypes('Model', 'data')
      .find((value) => value.kind === 'hash')
      ?.entries?.find((entry) => entry.name === 'alpha');
    expect(shifted.slice(entryAfter!.range.start, entryAfter!.range.end)).toBe('alpha');

    const renamed = shifted.replace('defProperty[foo]', 'defProperty[bar]');
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(filePath).href,
      renamed,
      parse(renamed, { file: filePath }),
      undefined,
      false,
    );
    expect(project.getKnownMemberNames('Model').has('bar')).toBe(true);
    expect(project.getKnownMemberNames('Model').has('foo')).toBe(false);
  });

  it('updates class fields on a structural edit like a full rebuild', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const filePath = path.join(dir, 'model.p');
    const text = [
      '@CLASS',
      'Model',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  $self.fieldA[1]',
      '@run[]',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(filePath, text);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const before = project.getStats();
    expect(project.getKnownStorageFieldNames('Model').has('fieldA')).toBe(true);

    const edited = text.replace('$self.fieldA[1]', '$self.fieldB[1]');
    const uri = pathToFileURL(filePath).href;
    const positionOf = (needle: string, delta = 0) => {
      const offset = edited.indexOf(needle) + delta;
      const before = edited.slice(0, offset).split('\n');
      return { line: before.length - 1, character: before[before.length - 1]!.length };
    };
    const queries = () => ({
      diagnostics: collectDiagnostics({
        file: project.getFile(filePath)!,
        project,
        rules: DEFAULT_DIAGNOSTIC_RULES,
      }),
      hover: getHover(workspace, uri, positionOf('fieldB', 1)),
      definition: getDefinition(workspace, uri, positionOf('fieldB', 1)),
      rename: getRenameEdits(workspace, uri, positionOf('@run', 1), 'work'),
    });
    await workspace.updateOpenDocumentAsync(uri, edited, parse(edited, { file: filePath }), undefined, false);
    expect(project.getStats().metadataRebuilds).toBe(before.metadataRebuilds + 1);
    const fieldsAfterIncremental = [...project.getKnownStorageFieldNames('Model')].sort();
    expect(fieldsAfterIncremental).toContain('fieldB');
    expect(fieldsAfterIncremental).not.toContain('fieldA');
    const queriesAfterIncremental = queries();
    await workspace.refreshMetadataAsync();
    expect([...project.getKnownStorageFieldNames('Model')].sort()).toEqual(
      fieldsAfterIncremental,
    );
    expect(queries()).toEqual(queriesAfterIncremental);
  });

  it('updates exported mixin fields on a structural edit like a full rebuild', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const mixinPath = path.join(dir, 'mixin.p');
    const userPath = path.join(dir, 'user.p');
    const mixinText = [
      '@CLASS',
      'Host',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  ^pfChainMixin:mixin[$self;$.exportFields[$.exported[secret]]]',
      '',
    ].join('\n');
    const userText = [
      '@USE',
      'mixin.p',
      '@CLASS',
      'User',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  $self.host[^Host::create[]]',
      '@run[]',
      '  $result[$self.host.exported]',
      '',
    ].join('\n');
    fs.writeFileSync(mixinPath, mixinText);
    fs.writeFileSync(userPath, userText);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    expect(project.getExportedFields('Host')).toEqual(['exported']);
    const edited = mixinText.replace('$.exported', '$.tenant');
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(mixinPath).href,
      edited,
      parse(edited, { file: mixinPath }),
      undefined,
      false,
    );
    const fieldsAfterIncremental = project.getExportedFields('Host');
    expect(fieldsAfterIncremental).toEqual(['tenant']);
    const userUri = pathToFileURL(userPath).href;
    const offset = userText.indexOf('exported');
    const before = userText.slice(0, offset).split('\n');
    const position = { line: before.length - 1, character: before[before.length - 1]!.length };
    const queries = () => ({
      diagnostics: collectDiagnostics({
        file: project.getFile(userPath)!,
        project,
        rules: DEFAULT_DIAGNOSTIC_RULES,
      }),
      hover: getHover(workspace, userUri, position),
      definition: getDefinition(workspace, userUri, position),
      references: getReferences(workspace, userUri, position, true),
      rename: getRenameEdits(workspace, userUri, position, 'renamed'),
    });
    const queriesAfterIncremental = queries();
    await workspace.refreshMetadataAsync();
    expect(project.getExportedFields('Host')).toEqual(fieldsAfterIncremental);
    expect(queries()).toEqual(queriesAfterIncremental);
  });

  it('keeps untouched projects metadata fresh after an edit in another project', async () => {
    const parent = tmpDir();
    const rootA = path.join(parent, 'rootA');
    const rootB = path.join(parent, 'rootB');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(rootA, { recursive: true });
    fs.mkdirSync(rootB, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const fileA = path.join(rootA, 'a.p');
    const fileB = path.join(rootB, 'b.p');
    const textA = '@CLASS\nA\n@OPTIONS\nlocals\n@run[]\n  $result[ok]\n';
    const textB = '@CLASS\nB\n@OPTIONS\nlocals\n@run[]\n  $result[ok]\n';
    fs.writeFileSync(fileA, textA);
    fs.writeFileSync(fileB, textB);
    const loaded = validateCatalog({ projectRoots: [rootA, rootB], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([rootA, rootB], loaded.snapshot);
    const projectA = workspace.getProjects()[0]!;
    const projectB = workspace.getProjects()[1]!;
    const rebuildsA = projectA.getStats().metadataRebuilds;
    const rebuildsB = projectB.getStats().metadataRebuilds;
    const edited = textA.replace('$result[ok]', '$result[changed]');
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(fileA).href,
      edited,
      parse(edited, { file: fileA }),
      undefined,
      false,
    );
    expect(projectA.getStats().metadataRebuilds).toBe(rebuildsA);
    expect(projectB.getStats().metadataRebuilds).toBe(rebuildsB);

    const structural = edited.replace('@OPTIONS\nlocals\n@run[]', '@run[]');
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(fileA).href,
      structural,
      parse(structural, { file: fileA }),
      undefined,
      false,
    );
    expect(projectA.getStats().metadataRebuilds).toBe(rebuildsA + 1);
    expect(projectB.getStats().metadataRebuilds).toBe(rebuildsB);
  });

  it('updates dependent ORM diagnostics after a model edit like a full rebuild', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const modelPath = path.join(dir, 'model.p');
    const userPath = path.join(dir, 'user.p');
    const modelText = [
      '@CLASS',
      'Model',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  ^self.addFields[$.isAdmn[]]',
      '',
    ].join('\n');
    const userText = [
      '@USE',
      'model.p',
      '@CLASS',
      'User',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  $self.model[^Model::create[]]',
      '@run[]',
      '  ^self.model.new[$.isAdmin[true]]',
      '',
    ].join('\n');
    fs.writeFileSync(modelPath, modelText);
    fs.writeFileSync(userPath, userText);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const before = project.getStats();
    const collectUser = () => {
      const file = project.getFile(userPath)!;
      return collectDiagnostics({ file, project, rules: DEFAULT_DIAGNOSTIC_RULES });
    };
    const userUri = pathToFileURL(userPath).href;
    const offsetOf = (needle: string, delta = 0) => {
      const offset = userText.indexOf(needle) + delta;
      const before = userText.slice(0, offset).split('\n');
      return { line: before.length - 1, character: before[before.length - 1]!.length };
    };
    const collectQueries = () => ({
      diagnostics: collectUser(),
      hover: getHover(workspace, userUri, offsetOf('.new', 1)),
      definition: getDefinition(workspace, userUri, offsetOf('Model::create', 1)),
      references: getReferences(workspace, userUri, offsetOf('@run', 1), true),
      rename: getRenameEdits(workspace, userUri, offsetOf('@run', 1), 'execute'),
    });
    expect(
      collectUser().some((diagnostic) => diagnostic.code === 'option-key'),
    ).toBe(true);

    const edited = modelText.replace('$.isAdmn[]', '$.isAdmin[]');
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(modelPath).href,
      edited,
      parse(edited, { file: modelPath }),
      undefined,
      false,
    );
    expect(project.getStats().metadataRebuilds).toBe(before.metadataRebuilds);
    const afterIncremental = collectQueries();
    const fieldOrderAfterIncremental = project
      .getOrmFieldDeclarations()
      .map((field) => `${field.className}.${field.name}`);
    expect(
      afterIncremental.diagnostics.some((diagnostic) => diagnostic.code === 'option-key'),
    ).toBe(false);
    await workspace.refreshMetadataAsync();
    expect(collectQueries()).toEqual(afterIncremental);
    expect(
      project
        .getOrmFieldDeclarations()
        .map((field) => `${field.className}.${field.name}`),
    ).toEqual(fieldOrderAfterIncremental);
  });
});

describe('core option resolution hot path', () => {
  it('resolves core chain from assignCommand without project scans or metadata rebuilds', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(dir, 'commands'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'models', 'core.p'),
      ['@CLASS', 'ProfileCore', '@ping[]', '  $result[ok]', ''].join('\n'),
    );
    const commandCount = 30;
    for (let i = 0; i < commandCount; i++) {
      fs.writeFileSync(
        path.join(dir, 'commands', `cmd${i}.p`),
        [
          '@CLASS',
          `Cmd${i}`,
          '@OPTIONS',
          'locals',
          '@create[aOptions]',
          '  ^pfModelChainMixin:mixin[$self;$aOptions]',
          '@run[]',
          '  $result[^self.core.ping[]]',
          '',
        ].join('\n'),
      );
    }
    const appPath = path.join(dir, 'commands', 'app.p');
    const appText = [
      '@CLASS',
      'App',
      '@OPTIONS',
      'locals',
      '@init[]',
      '  $self.core[^ProfileCore::create[]]',
      ...Array.from(
        { length: commandCount },
        (_, i) =>
          `  ^self.assignCommand[cmd${i};commands/cmd${i}.p@Cmd${i}][\n    $.core[$self.core]\n  ]`,
      ),
      '',
    ].join('\n');
    fs.writeFileSync(appPath, appText);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const commandPath = path.join(dir, 'commands', 'cmd15.p');
    const commandUri = pathToFileURL(commandPath).href;
    const commandText = fs.readFileSync(commandPath, 'utf8');
    const before = project.getStats();
    const definitions = getDefinition(
      workspace,
      commandUri,
      offsetToPosition(commandText, commandText.indexOf('^self.core.') + '^self.core.'.length),
    );
    expect(definitions.map((d) => path.basename(d.uri))).toEqual(['core.p']);
    expect(project.getStats()).toEqual(before);
    const bodyEdited = commandText.replace('$result[ok]', '$result[ok ]');
    await workspace.updateOpenDocumentAsync(
      commandUri,
      bodyEdited,
      parse(bodyEdited, { file: commandPath }),
      undefined,
      false,
    );
    expect(project.getStats().metadataRebuilds).toBe(before.metadataRebuilds);
    const appUri = pathToFileURL(appPath).href;
    const appEdited = appText.replace(
      '^self.assignCommand[cmd0;commands/cmd0.p@Cmd0][\n    $.core[$self.core]\n  ]',
      '^self.assignCommand[cmd0;commands/cmd0.p@Cmd0][\n    $.core[$self.core]\n    $.extra[1]\n  ]',
    );
    await workspace.updateOpenDocumentAsync(
      appUri,
      appEdited,
      parse(appEdited, { file: appPath }),
      undefined,
      false,
    );
    expect(project.getStats().metadataRebuilds).toBe(before.metadataRebuilds + 1);
  });
});

describe('assignModule and exported fields hot path', () => {
  it('resolves assignModule references and exported field rename without extra scans', () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'models', 'mod.p'),
      ['@CLASS', 'ModImpl', '', '@run[]', '  $result[ok]', ''].join('\n'),
    );
    const fillerFields = Array.from(
      { length: 100 },
      (_, index) => `    $.field${index}[]`,
    ).join('\n');
    for (let i = 0; i < 21; i++) {
      fs.writeFileSync(
        path.join(dir, `filler${i}.p`),
        [
          '@CLASS',
          `Filler${i}`,
          '',
          '@OPTIONS',
          'locals',
          '',
          '@create[]',
          '  ^self.addFields[',
          fillerFields,
          '  ]',
          '',
        ].join('\n'),
      );
    }
    const hostPath = path.join(dir, 'host.p');
    const hostText = [
      '@USE',
      'models/mod.p',
      '',
      '@CLASS',
      'Host',
      '',
      '@OPTIONS',
      'locals',
      '',
      '@create[]',
      '  ^pfChainMixin:mixin[$self;$.exportFields[$.tenant[secret]]]',
      '  ^self.assignModule[first;models/mod.p@ModImpl]',
      '  ^sink[models/mod.p@ModImpl]',
      '',
      '@run[]',
      '  $result[$self.tenant]',
      '  $result2[^self.first.run[]]',
      '  $result3[$Host:tenant]',
      '',
    ].join('\n');
    fs.writeFileSync(hostPath, hostText);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = new WorkspaceManager([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    expect(project.getOrmFieldDeclarations().length).toBeGreaterThan(2000);
    const hostFile = project.getFile(hostPath)!;
    const uri = pathToFileURL(hostPath).href;
    const positionOf = (needle: string, delta = 0) =>
      offsetToPosition(hostFile.text, hostFile.text.indexOf(needle) + delta);
    const before = project.getStats();
    const getFiles = vi.spyOn(project, 'getFiles');
    const getModuleBindings = vi.spyOn(project, 'getModuleBindings');
    const getClassDefLiterals = vi.spyOn(project, 'getClassDefLiterals');
    try {
      const pathRefs = getReferences(
        workspace,
        uri,
        positionOf('first;models/mod.p', 'first;'.length + 2),
        true,
      );
      expect(pathRefs).toHaveLength(2);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getModuleBindings).toHaveBeenCalled();
      expect(getClassDefLiterals).toHaveBeenCalledTimes(1);

      getFiles.mockClear();
      const nameRefs = getReferences(
        workspace,
        uri,
        positionOf('first;'),
        true,
      );
      expect(nameRefs.length).toBeGreaterThanOrEqual(2);
      expect(getFiles).toHaveBeenCalledTimes(1);

      getFiles.mockClear();
      const exportedRefs = getReferences(
        workspace,
        uri,
        positionOf('$self.tenant', '$self.'.length),
        true,
      );
      expect(exportedRefs).toHaveLength(3);
      expect(getFiles).toHaveBeenCalledTimes(2);
      expect(project.getStats()).toEqual(before);

      getFiles.mockClear();
      const renamePosition = positionOf('$self.tenant', '$self.'.length);
      const rename = getRenameEdits(
        workspace,
        uri,
        renamePosition,
        'newTenant',
      );
      expect('edit' in rename).toBe(true);
      expect(getFiles).toHaveBeenCalledTimes(3);
      expect(project.getStats()).toEqual(before);

      getFiles.mockClear();
      const repeatedRename = getRenameEdits(
        workspace,
        uri,
        renamePosition,
        'newTenantAgain',
      );
      expect('edit' in repeatedRename).toBe(true);
      expect(getFiles).toHaveBeenCalledTimes(3);
      expect(project.getStats()).toEqual(before);
    } finally {
      getFiles.mockRestore();
      getModuleBindings.mockRestore();
      getClassDefLiterals.mockRestore();
    }
  });
});

describe('conditional constructor field hot path', () => {
  it('completes field methods without metadata rebuilds or project scans', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'models', 'worker_base.p'),
      [
        '@CLASS',
        'WorkerBase',
        '@baseRun[]',
        '  $result[ok]',
        '@CLASS',
        'DemoWorker',
        '@BASE',
        'WorkerBase',
        '@work[]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const demoPath = path.join(dir, 'models', 'demo.p');
    const demoText = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@create[aOptions]',
      '  $self.worker[^if($aOptions.worker){^DemoWorker::create[$self]}]',
      '@complete[]',
      '  ^self.worker.',
      '  $self.worker.',
      '',
    ].join('\n');
    fs.writeFileSync(demoPath, demoText);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const demoUri = pathToFileURL(demoPath).href;
    const before = project.getStats();
    const getFiles = vi.spyOn(project, 'getFiles');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    try {
      for (const needle of ['  ^self.worker.', '  $self.worker.']) {
        const items = getCompletions(
          workspace,
          demoUri,
          offsetToPosition(demoText, demoText.indexOf(needle) + needle.length),
        ).map((item) => item.label);
        expect(items).toEqual(expect.arrayContaining(['work', 'baseRun']));
      }
      expect(project.getStats()).toEqual(before);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
    } finally {
      getFiles.mockRestore();
      getOrm.mockRestore();
    }
  });
});

describe('representative workspace quick fixes', () => {
  it('serves quick fixes, completions and signature help without project scans', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(dir, 'src', 'models'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    for (let i = 0; i < 40; i++) {
      fs.writeFileSync(
        path.join(dir, 'src', `file${i}.p`),
        `@CLASS\nCase${i}\n@run[]\n  $result[ok]\n`,
      );
    }
    const fieldLines = Array.from(
      { length: 2100 },
      (_, i) => `    $.field${i}[$.label[Field ${i}]]`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'models', 'orm.p'),
      [
        '@CLASS',
        'BaseModel',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  ^self.addFields[',
        ...fieldLines,
        '  ]',
        '',
      ].join('\n'),
    );
    const optionCalls = Array.from(
      { length: 20 },
      (_, i) =>
        `  ^self.sut.new[$.field${i}[1] $.field${i + 1}[2] $.field${i + 2}[3] $.field${i + 3}[4] $.field${i + 4}[5]]`,
    );
    const implicitReads = Array.from({ length: 30 }, (_, i) =>
      i % 2 === 0 ? '  $bulkField' : '  ${bulkField}',
    );
    const missingReads = Array.from({ length: 20 }, (_, i) => `  $lMissing${i}`);
    const fieldTargetPath = path.join(dir, 'src', 'models', 'field_target.p');
    fs.writeFileSync(
      fieldTargetPath,
      [
        '@USE',
        'orm.p',
        '@CLASS',
        'FieldTarget',
        '@BASE',
        'BaseModel',
        '@OPTIONS',
        'locals',
        '@run[]',
        '  $self.',
        '',
      ].join('\n'),
    );
    const targetPath = path.join(dir, 'src', 'models', 'target.p');
    fs.writeFileSync(
      targetPath,
      [
        '@USE',
        'orm.p',
        '@CLASS',
        'TargetModel',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  $self.sut[^BaseModel::create[]]',
        '  $self.child[^TargetModel::create[]]',
        '  $self.a[^BaseModel::create[]]',
        '@collect[aKey;aValue]',
        '## Собирает значения.',
        '  $result[]',
        '@run[aOptions]',
        '## aOptions.knownOption — известная опция.',
        '  $self.bulkField[1]',
        '  ^self.collect[first;second]',
        ...implicitReads,
        ...optionCalls,
        ...missingReads,
        '  $aOptions.',
        '  $.child.',
        '  $.child.a.',
        '  ^string.base64[$.pad]',
        '  $TargetModel:staticValue[1]',
        '  $result2[$TargetModel:staticValue]',
        '  $gost[${apus/crypto:versions.gostAvailable}]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const file = project.getFile(targetPath)!;
    const fieldTarget = project.getFile(fieldTargetPath)!;
    const diagnostics = collectDiagnostics({
      file,
      project,
      rules: DEFAULT_DIAGNOSTIC_RULES,
    });
    expect(project.getOrmFieldDeclarations().length).toBe(2100);
    expect(diagnostics.length).toBeGreaterThanOrEqual(50);
    const implicit = diagnostics.filter((item) => item.code === 'implicit-self-field');
    expect(implicit).toHaveLength(30);
    const before = project.getStats();
    const getFiles = vi.spyOn(project, 'getFiles');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    const getFields = vi.spyOn(project, 'getKnownStorageFieldNames');
    try {
      const actions = getCodeActionsForFile(
        project,
        file,
        implicit[0]!.range.start,
        diagnostics,
      );
      const bulk = actions.find((action) => action.title.startsWith('Заменить все «'));
      expect(bulk).toBeDefined();
      expect(bulk!.edit!.changes![pathToFileURL(targetPath).href]).toHaveLength(30);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();

      const text = file.text;
      const offset = text.indexOf('$lMissing0');
      const completion = getCompletions(
        workspace,
        pathToFileURL(targetPath).href,
        offsetToPosition(text, offset + 1),
      );
      expect(completion.length).toBeGreaterThan(0);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();

      const optionOffset = text.indexOf('$aOptions.');
      const optionCompletion = getCompletions(
        workspace,
        pathToFileURL(targetPath).href,
        offsetToPosition(text, optionOffset + '$aOptions.'.length),
      );
      expect(optionCompletion.map((item) => item.label)).toEqual(['knownOption']);
      const optionCallOffset = text.indexOf('^string.base64[$.pad]') + '^string.base64[$.'.length;
      const optionCallCompletion = getCompletions(
        workspace,
        pathToFileURL(targetPath).href,
        offsetToPosition(text, optionCallOffset),
      );
      expect(optionCallCompletion.map((item) => item.label)).toContain('pad');
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();

      const shortFieldOffset = text.indexOf('$.child.') + '$.child.'.length;
      const shortFieldCompletion = getCompletions(
        workspace,
        pathToFileURL(targetPath).href,
        offsetToPosition(text, shortFieldOffset),
      );
      expect(shortFieldCompletion.map((item) => item.label)).toEqual(
        expect.arrayContaining(['child', 'a', 'sut']),
      );
      const shortChainOffset = text.indexOf('$.child.a.') + '$.child.a.'.length;
      const shortChainCompletion = getCompletions(
        workspace,
        pathToFileURL(targetPath).href,
        offsetToPosition(text, shortChainOffset),
      );
      expect(shortChainCompletion.length).toBeGreaterThan(2100);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();

      const fieldOffset = fieldTarget.text.indexOf('$self.') + '$self.'.length;
      const fieldCompletion = getCompletions(
        workspace,
        pathToFileURL(fieldTargetPath).href,
        offsetToPosition(fieldTarget.text, fieldOffset),
      );
      expect(fieldCompletion.length).toBeGreaterThan(2100);
      expect(
        fieldCompletion.find((item) => item.label === 'field0')?.labelDetails?.description,
      ).toBe('BaseModel');
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();

      const signatureOffset =
        text.indexOf('^self.collect[first;') + '^self.collect[first;'.length;
      const callArgumentCompletion = getCompletions(
        workspace,
        pathToFileURL(targetPath).href,
        offsetToPosition(text, signatureOffset),
      );
      expect(
        callArgumentCompletion.find((item) => item.label === 'aOptions')?.insertText,
      ).toBe('$aOptions');
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();

      const refactorStart = text.indexOf('^self.collect[first;second]');
      const refactorActions = getRefactorCodeActionsForFile(project, file, {
        start: offsetToPosition(text, refactorStart),
        end: offsetToPosition(text, refactorStart + '^self.collect[first;second]'.length),
      });
      expect(refactorActions.map((action) => action.title)).toEqual([
        'Extract Method',
        'Introduce Variable',
      ]);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();

      const signatureHelp = getSignatureHelp(
        workspace,
        pathToFileURL(targetPath).href,
        offsetToPosition(text, signatureOffset),
      );
      expect(signatureHelp?.signatures[0]?.label).toBe('@collect[aKey;aValue]');
      expect(signatureHelp?.activeParameter).toBe(1);

      const staticFieldOffset =
        text.indexOf('$TargetModel:staticValue', text.indexOf('$result2[$TargetModel')) +
        '$TargetModel:'.length;
      const staticFieldPosition = offsetToPosition(text, staticFieldOffset);
      expect(getHover(workspace, pathToFileURL(targetPath).href, staticFieldPosition)).toBeTruthy();
      expect(getDefinition(workspace, pathToFileURL(targetPath).href, staticFieldPosition)).toHaveLength(1);
      const staticCompletionOffset =
        text.indexOf('${apus/crypto:', text.indexOf('$gost')) + '${apus/crypto:'.length;
      const staticCompletion = getCompletions(
        workspace,
        pathToFileURL(targetPath).href,
        offsetToPosition(text, staticCompletionOffset),
      );
      expect(staticCompletion.map((item) => item.label)).toContain('versions');
      expect(project.getStats()).toEqual(before);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();
    } finally {
      getFiles.mockRestore();
      getOrm.mockRestore();
      getFields.mockRestore();
    }
  });
});

describe('method-doc-args hot path', () => {
  it('checks documented options without scanning project files or ORM declarations', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const targetPath = path.join(dir, 'doc_args.p');
    const text = [
      '@CLASS',
      'DocArgs',
      '@OPTIONS',
      'locals',
      '@run[aOptions]',
      '## aOptions.used — читается.',
      '## aOptions.unused — не используется.',
      '## aMissing — отсутствует.',
      '  $aOptions.used',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(targetPath, text);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const file = project.getFile(targetPath)!;
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    rules['method-doc-args'] = 'warning';
    const getFiles = vi.spyOn(project, 'getFiles');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    try {
      const diagnostics = collectDiagnostics({ file, project, rules });
      const messages = diagnostics
        .filter((diagnostic) => diagnostic.code === 'method-doc-args')
        .map((diagnostic) => diagnostic.message);
      expect(messages).toHaveLength(2);
      expect(messages.some((message) => message.includes('aMissing'))).toBe(true);
      expect(messages.some((message) => message.includes('aOptions.unused'))).toBe(true);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
    } finally {
      getFiles.mockRestore();
      getOrm.mockRestore();
    }
  });

  it('suppresses lowercase prose without option resolution or project scans', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const targetPath = path.join(dir, 'doc_args_prose.p');
    const text = [
      '@CLASS',
      'DocArgsProse',
      '@OPTIONS',
      'locals',
      '@run[aKnown]',
      '## storeTrue: флаг.',
      '## store-опция',
      '## dest-правило',
      '## create[] без опций',
      '## aKnown: известный параметр.',
      '## aKnwn: опечатка параметра.',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(targetPath, text);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const file = project.getFile(targetPath)!;
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    rules['method-doc-args'] = 'warning';
    const getFiles = vi.spyOn(project, 'getFiles');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    const resolveOption = vi.spyOn(optionsModule, 'resolveOptionUsage');
    try {
      const diagnostics = collectDiagnostics({ file, project, rules }).filter(
        (diagnostic) => diagnostic.code === 'method-doc-args',
      );
      expect(diagnostics.map((diagnostic) => diagnostic.range.start.line)).toEqual([10]);
      expect(diagnostics[0]?.data).toEqual({ suggestion: 'aKnown' });
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(resolveOption).not.toHaveBeenCalled();
    } finally {
      getFiles.mockRestore();
      getOrm.mockRestore();
      resolveOption.mockRestore();
    }
  });

  it('serves typo suggestions and quick fixes without project scans', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const targetPath = path.join(dir, 'doc_args_typos.p');
    const text = [
      '@CLASS',
      'DocArgsHot',
      '@OPTIONS',
      'locals',
      '@run[aConds;aOptions;aOP;aKnown]',
      '## aOp[AND|OR|NOT]',
      '## aOptions.used — читается.',
      '## aOptions.ussd — опечатка.',
      '## aConds — существующий.',
      '## aKno — префиксная опечатка.',
      '  $aOptions.used',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(targetPath, text);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const file = project.getFile(targetPath)!;
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    rules['method-doc-args'] = 'warning';
    const getFiles = vi.spyOn(project, 'getFiles');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    const getFields = vi.spyOn(project, 'getKnownStorageFieldNames');
    try {
      const diagnostics = collectDiagnostics({ file, project, rules }).filter(
        (diagnostic) => diagnostic.code === 'method-doc-args',
      );
      expect(diagnostics).toHaveLength(3);
      expect(diagnostics[0]?.data).toEqual({ suggestion: 'aOP' });
      expect(diagnostics[1]?.data).toEqual({ suggestion: 'used' });
      expect(diagnostics[1]?.message).toContain(
        '; возможно, имелось в\u00a0виду «used»',
      );
      expect(diagnostics[2]?.data).toEqual({ suggestion: 'aKnown' });
      expect(diagnostics[2]?.message).toContain(
        '; возможно, имелось в\u00a0виду «aKnown»',
      );
      const prefixSuggestions = diagnostics.filter(
        (diagnostic) =>
          diagnostic.message.includes('«aKno»') &&
          diagnostic.data?.suggestion === 'aKnown',
      ).length;
      expect(prefixSuggestions).toBe(1);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();
      const collectSpy = vi.spyOn(diagnosticsModule, 'collectDiagnostics');
      const buildVariableIndex = vi.spyOn(variables, 'buildVariableIndex');
      try {
        const actions = getCodeActionsForFile(
          project,
          file,
          diagnostics[0]!.range.start,
          diagnostics,
        );
        expect(actions.some((action) => action.title === 'Заменить на «aOP»')).toBe(true);
        expect(
          actions.some((action) => action.title === 'Удалить строку комментария'),
        ).toBe(true);
        const optionActions = getCodeActionsForFile(
          project,
          file,
          diagnostics[1]!.range.start,
          diagnostics,
        );
        expect(optionActions.some((action) => action.title === 'Заменить на «used»')).toBe(true);
        expect(
          optionActions.some((action) => action.title === 'Удалить строку комментария'),
        ).toBe(true);
        const prefixActions = getCodeActionsForFile(
          project,
          file,
          diagnostics[2]!.range.start,
          diagnostics,
        );
        expect(
          prefixActions.some((action) => action.title === 'Заменить на «aKnown»'),
        ).toBe(true);
        expect(collectSpy).not.toHaveBeenCalled();
        expect(buildVariableIndex).not.toHaveBeenCalled();
        expect(getFiles).not.toHaveBeenCalled();
        expect(getOrm).not.toHaveBeenCalled();
        expect(getFields).not.toHaveBeenCalled();
      } finally {
        collectSpy.mockRestore();
        buildVariableIndex.mockRestore();
      }
    } finally {
      getFiles.mockRestore();
      getOrm.mockRestore();
      getFields.mockRestore();
    }
  });
});

describe('option-key call hot path', () => {
  it('checks call option keys on a representative workspace without project scans', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    for (let i = 0; i < 40; i++) {
      fs.writeFileSync(
        path.join(dir, `file${i}.p`),
        `@CLASS\nCase${i}\n@run[]\n  $result[ok]\n`,
      );
    }
    const fieldLines = Array.from(
      { length: 2100 },
      (_, i) => `    $.field${i}[$.label[Field ${i}]]`,
    );
    fs.writeFileSync(
      path.join(dir, 'orm.p'),
      [
        '@CLASS',
        'BaseModel',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  ^self.addFields[',
        ...fieldLines,
        '  ]',
        '',
      ].join('\n'),
    );
    const repeatedLocalCalls = Array.from(
      { length: 20 },
      () => '  ^self.consume[$lBenchOpts]',
    );
    const repeatedLiteralCalls = Array.from(
      { length: 20 },
      () => '  ^self.consume[$.opt0(1) $.opt1(2) $.opt2(3)]',
    );
    const targetPath = path.join(dir, 'target.p');
    fs.writeFileSync(
      targetPath,
      [
        '@CLASS',
        'TargetOptions',
        '@OPTIONS',
        'locals',
        '@consume[aOptions]',
        '## aOptions.opt0 — опция 0.',
        '## aOptions.opt1 — опция 1.',
        '## aOptions.opt2 — опция 2.',
        '## aOptions.timeout_ms — таймаут.',
        '  $aOptions.opt0',
        '  $aOptions.opt1',
        '  $aOptions.opt2',
        '  $aOptions.timeout_ms',
        '  $result[ok]',
        '@acceptExtra[aOptions]',
        '## aOptions.opt0 — опция 0.',
        '## aOptions.localExtra — дополнительная опция.',
        '  $aOptions.opt0',
        '  $aOptions.localExtra',
        '  $result[ok]',
        '@commented[aOptions]',
        '## aOptions.skipHeader — закомментированный обработчик.',
        '# $aOptions.skipHeader',
        '  $result[ok]',
        '@run[]',
        '  $lBenchOpts[$.opt0(1) $.opt1(2) $.opt2(3)]',
        ...repeatedLocalCalls,
        ...repeatedLiteralCalls,
        '  ^self.consume[$.unknownBench(1)]',
        '  ^self.consume[$.otp0(1)]',
        '  ^self.commented[$.skipHeader(1)]',
        '  ^self.linkTo[page;$.page[1] $.query[x]]',
        '  $lBenchComment[$.opt0(1)',
        '# $.benchCommentBogus(2)',
        '  ]',
        '  ^self.consume[$lBenchComment]',
        '  ^self.consume[',
        '# $.benchLiteralBogus(1)',
        '    $.opt0(1)',
        '  ]',
        '  $lBenchOrder[$.opt0(1)]',
        '  ^self.consume[$lBenchOrder]',
        '  $lBenchOrder.opt2[2]',
        '  ^self.consume[$lBenchOrder]',
        '  $lBenchOrder.badOrder[3]',
        '  ^self.consume[$lBenchOrder]',
        '  ^self.consume[$.timeout(1)]',
        '  $result[ok]',
        '@linkTo[aAction;aOptions]',
        '  $lArgs[^hash::create[$aOptions.fields]]',
        '  $result[ok]',
        '@forward[]',
        '  $lForward[$.opt0(1) $.localExtra(2)]',
        ...Array.from({ length: 10 }, () => '  ^self.consume[$lForward]'),
        ...Array.from({ length: 10 }, () => '  ^self.acceptExtra[$lForward]'),
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    expect(project.getOrmFieldDeclarations().length).toBe(2100);
    const file = project.getFile(targetPath)!;
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    rules['option-key'] = 'warning';
    const getFiles = vi.spyOn(project, 'getFiles');
    const getFields = vi.spyOn(project, 'getKnownStorageFieldNames');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    const resolveCall = vi.spyOn(project, 'resolveCall');
    const callSites = (fs.readFileSync(targetPath, 'utf8').match(/\^self\./g) ?? []).length;
    try {
      const diagnostics = collectDiagnostics({ file, project, rules });
      const optionDiagnostics = diagnostics.filter(
        (diagnostic) => diagnostic.code === 'option-key',
      );
      const messages = optionDiagnostics.map((diagnostic) => diagnostic.message);
      expect(messages).toHaveLength(5);
      expect(messages[0]).toContain('Метод @consume не принимает опцию «aOptions.unknownBench»');
      expect(messages[0]).toContain(
        'допустимые опции: aOptions.opt0, aOptions.opt1, aOptions.opt2, aOptions.timeout_ms',
      );
      expect(messages[1]).toContain('«aOptions.otp0»');
      expect(messages[1]).toContain('; возможно, имелось в виду «aOptions.opt0»');
      expect(optionDiagnostics[1]?.data).toMatchObject({ suggestion: 'opt0' });
      expect(messages[2]).toContain('«aOptions.skipHeader»');
      expect(messages[2]).toContain('код обработки опции в методе закомментирован');
      expect(messages[3]).toContain('«aOptions.badOrder»');
      expect(messages[4]).toContain('«aOptions.timeout»');
      expect(messages[4]).toContain('; возможно, имелось в виду «aOptions.timeout_ms»');
      expect(optionDiagnostics[4]?.data).toMatchObject({ suggestion: 'timeout_ms' });
      const prefixSuggestions = optionDiagnostics.filter(
        (diagnostic) =>
          diagnostic.message.includes('«aOptions.timeout»') &&
          diagnostic.data?.suggestion === 'timeout_ms',
      ).length;
      expect(prefixSuggestions).toBe(1);
      const collectSpy = vi.spyOn(diagnosticsModule, 'collectDiagnostics');
      const buildVariableIndex = vi.spyOn(variables, 'buildVariableIndex');
      try {
        const prefixActions = getCodeActionsForFile(
          project,
          file,
          optionDiagnostics[4]!.range.start,
          diagnostics,
        );
        expect(
          prefixActions.some((action) => action.title === 'Заменить на «timeout_ms»'),
        ).toBe(true);
        expect(collectSpy).not.toHaveBeenCalled();
        expect(buildVariableIndex).not.toHaveBeenCalled();
      } finally {
        collectSpy.mockRestore();
        buildVariableIndex.mockRestore();
      }
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();
      expect(resolveCall.mock.calls.length).toBeLessThanOrEqual(callSites);
    } finally {
      getFiles.mockRestore();
      getFields.mockRestore();
      getOrm.mockRestore();
      resolveCall.mockRestore();
    }
  });
});

describe('commented-code hot path', () => {
  it('checks representative blocks without project scans and quick-fixes without rebuilds', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    for (let i = 0; i < 30; i++) {
      fs.writeFileSync(
        path.join(dir, `file${i}.p`),
        `@CLASS\nCase${i}\n@run[]\n  $result[ok]\n`,
      );
    }
    const commentedLines: string[] = [];
    for (let i = 0; i < 80; i++) {
      commentedLines.push(
        '# ^self.consume[value]',
        `# $lValue${i}[${i}]`,
        '# Комментарий с прозой.',
        '',
      );
    }
    for (let i = 0; i < 20; i++) {
      commentedLines.push('# Прозаический комментарий.', '# Ещё одна строка без кода.', '');
    }
    for (let i = 0; i < 10; i++) {
      commentedLines.push(
        '# nolint: commented-code',
        '# ^self.consume[value]',
        `# $lMarker${i}[${i}]`,
        '',
      );
    }
    const targetPath = path.join(dir, 'commented_bench.p');
    fs.writeFileSync(
      targetPath,
      [
        '@CLASS',
        'CommentedCodeBench',
        '@OPTIONS',
        'locals',
        '@run[]',
        ...commentedLines,
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const file = project.getFile(targetPath)!;
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    rules['commented-code'] = 'information';
    const getFiles = vi.spyOn(project, 'getFiles');
    const getFields = vi.spyOn(project, 'getKnownStorageFieldNames');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    try {
      const diagnostics = collectDiagnostics({ file, project, rules });
      const commentedDiagnostics = diagnostics.filter(
        (diagnostic) => diagnostic.code === 'commented-code',
      );
      expect(commentedDiagnostics).toHaveLength(80);
      expect(commentedDiagnostics.every((diagnostic) => diagnostic.severity === 3)).toBe(true);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      const collectSpy = vi.spyOn(diagnosticsModule, 'collectDiagnostics');
      const buildVariableIndex = vi.spyOn(variables, 'buildVariableIndex');
      try {
        const actions = getCodeActionsForFile(
          project,
          file,
          commentedDiagnostics[0]!.range.start,
          diagnostics,
        );
        expect(actions.map((action) => action.title)).toEqual([
          'Пометить как намеренный комментарий',
        ]);
        expect(collectSpy).not.toHaveBeenCalled();
        expect(buildVariableIndex).not.toHaveBeenCalled();
        expect(getFiles).not.toHaveBeenCalled();
        expect(getFields).not.toHaveBeenCalled();
        expect(getOrm).not.toHaveBeenCalled();
      } finally {
        collectSpy.mockRestore();
        buildVariableIndex.mockRestore();
      }
    } finally {
      getFiles.mockRestore();
      getFields.mockRestore();
      getOrm.mockRestore();
    }
  });
});

describe('dead-code hot path', () => {
  it('checks representative unreachable code and unused locals without project scans', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    for (let i = 0; i < 30; i++) {
      fs.writeFileSync(
        path.join(dir, `file${i}.p`),
        `@CLASS\nCase${i}\n@run[]\n  $result[ok]\n`,
      );
    }
    const deadCodeLines = ['@CLASS', 'DeadCodeBench', '@OPTIONS', 'locals'];
    for (let i = 0; i < 120; i++) {
      deadCodeLines.push(
        `@m${i}[]`,
        `  $lUnused${i}[${i}]`,
        `  ^rem{ $lRemoved${i}[1] }`,
        '  $result[ok]',
        '  ^return[$result]',
        '  $result[after]',
        '',
      );
    }
    deadCodeLines.push('@big[]');
    for (let i = 0; i < 300; i++) deadCodeLines.push(`  $lBig${i}[${i}]`);
    for (let i = 0; i < 300; i++) deadCodeLines.push('  ^self.ping[]');
    const targetPath = path.join(dir, 'dead_code_bench.p');
    fs.writeFileSync(targetPath, [...deadCodeLines, ''].join('\n'));
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    const file = project.getFile(targetPath)!;
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    rules['unreachable-code'] = 'warning';
    rules['unused-local'] = 'information';
    const getFiles = vi.spyOn(project, 'getFiles');
    const getFields = vi.spyOn(project, 'getKnownStorageFieldNames');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    const resolveCall = vi.spyOn(project, 'resolveCall');
    const buildVariableIndex = vi.spyOn(variables, 'buildVariableIndex');
    try {
      const diagnostics = collectDiagnostics({ file, project, rules });
      const unreachable = diagnostics.filter(
        (diagnostic) => diagnostic.code === 'unreachable-code',
      );
      const unused = diagnostics.filter((diagnostic) => diagnostic.code === 'unused-local');
      expect(unreachable).toHaveLength(120);
      expect(unused).toHaveLength(420);
      expect(unreachable.every((diagnostic) => diagnostic.severity === 2)).toBe(true);
      expect(unused.every((diagnostic) => diagnostic.severity === 3)).toBe(true);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(resolveCall).not.toHaveBeenCalled();
      expect(buildVariableIndex).not.toHaveBeenCalled();
    } finally {
      getFiles.mockRestore();
      getFields.mockRestore();
      getOrm.mockRestore();
      resolveCall.mockRestore();
      buildVariableIndex.mockRestore();
    }
  });
});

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

  it('closes a document without full workspace reinitialization and refreshes metadata', async () => {
    const { dir, snapshot } = createLargeWorkspace();
    const workspace = await WorkspaceManager.create([dir], snapshot);
    const project = workspace.getProjects()[0];
    const filePath = path.join(dir, 'file0.p');
    const before = project.getStats();
    const text = '@CLASS\nCase0\n@run[]\n  $result[changed]\n';
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(filePath).href,
      text,
      parse(text, { file: filePath }),
      undefined,
      false,
    );
    expect(project.getStats().metadataRebuilds).toBe(before.metadataRebuilds);
    expect(project.getStats().fileSymbolUpdates).toBeGreaterThan(before.fileSymbolUpdates);
    await workspace.closeDocumentAsync(pathToFileURL(filePath).href);
    expect(project.getStats().fullInitializations).toBe(before.fullInitializations);
    expect(project.getFile(filePath)?.text).toContain('$result[ok]');
    await workspace.refreshMetadataAsync();
    expect(project.getStats().metadataRebuilds).toBe(before.metadataRebuilds + 1);
  });

  it('closes an external document without full workspace reinitialization or metadata rebuild for a body edit', async () => {
    const { dir, snapshot } = createLargeWorkspace();
    const workspace = await WorkspaceManager.create([dir], snapshot);
    const project = workspace.getProjects()[0];
    const externalDir = path.join(path.dirname(dir), 'vendor');
    fs.mkdirSync(externalDir, { recursive: true });
    const externalPath = path.join(externalDir, 'external.p');
    const diskText = '@CLASS\nExternal\n@run[]\n  $result[disk]\n';
    fs.writeFileSync(externalPath, diskText);
    const edited = diskText.replace('$result[disk]', '$result[unsaved]');
    const before = project.getStats();
    await workspace.updateOpenDocumentAsync(
      pathToFileURL(externalPath).href,
      edited,
      parse(edited, { file: externalPath }),
      undefined,
      false,
    );
    expect(project.getStats().fullInitializations).toBe(before.fullInitializations);
    const opened = project.getStats();
    await workspace.closeDocumentAsync(pathToFileURL(externalPath).href);
    expect(project.getStats().fullInitializations).toBe(before.fullInitializations);
    expect(project.getStats().metadataRebuilds).toBe(opened.metadataRebuilds);
    expect(project.getFile(externalPath)?.text).toBe(diskText);
  });

  it('syncs a changed file from disk without full reload and rebuilds metadata on refresh', async () => {
    const { dir, snapshot } = createLargeWorkspace();
    const workspace = await WorkspaceManager.create([dir], snapshot);
    const project = workspace.getProjects()[0];
    const filePath = path.join(dir, 'file0.p');
    const before = project.getStats();
    fs.writeFileSync(
      filePath,
      '@CLASS\nCase0\n@run[]\n  $result[changed]\n',
    );
    expect(await workspace.syncPathsFromDiskAsync([filePath])).toBe(true);
    expect(project.getFile(filePath)?.text).toContain('$result[changed]');
    expect(project.getStats().fullInitializations).toBe(before.fullInitializations);
    expect(project.getStats().metadataRebuilds).toBe(before.metadataRebuilds);
    expect(project.getStats().fileSymbolUpdates).toBeGreaterThan(before.fileSymbolUpdates);
    await workspace.refreshMetadataAsync();
    expect(project.getStats().metadataRebuilds).toBe(before.metadataRebuilds + 1);
  });

  it('prunes edges when a watcher removes a target file', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'target.p');
    fs.writeFileSync(target, '@CLASS\nTarget\n');
    fs.writeFileSync(path.join(dir, 'main.p'), '@USE\ntarget.p\n@main[]\n');
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0];
    expect(project.getEdges().some((edge) => edge.targetPath === target)).toBe(true);
    const source = path.join(dir, 'main.p');
    fs.writeFileSync(target, '@CLASS\nTarget\n@changed[]\n');
    await workspace.syncPathsFromDiskAsync([target]);
    expect(
      project.getEdges().some((edge) => edge.fromPath === source && edge.targetPath === target),
    ).toBe(true);
    fs.rmSync(target);
    await workspace.syncPathsFromDiskAsync([target]);
    expect(project.getFile(target)).toBeUndefined();
    expect(
      project.getEdges().some((edge) => edge.targetPath === target || edge.fromPath === target),
    ).toBe(false);
  });

  it('resolves previously missing include targets after an incremental add', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    fs.mkdirSync(dir, { recursive: true });
    const main = path.join(dir, 'main.p');
    fs.writeFileSync(main, '@USE\ntarget.p\n@main[]\n');
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0];
    expect(project.getEdges()).toHaveLength(0);
    const target = path.join(dir, 'target.p');
    fs.writeFileSync(target, '@CLASS\nTarget\n');
    await workspace.syncPathsFromDiskAsync([target]);
    expect(
      project.getEdges().some((edge) => edge.fromPath === main && edge.targetPath === target),
    ).toBe(true);
  });

  it('marks auto.p and CLASS_PATH config files for a full reload', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    const externalDir = path.join(parent, 'external');
    fs.mkdirSync(cfg, { recursive: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(externalDir, { recursive: true });
    const externalConfig = path.join(externalDir, 'config.p');
    fs.writeFileSync(externalConfig, '@conf\n$CLASS_PATH[lib]\n$CLASS_PATH[lib2]\n');
    fs.writeFileSync(
      path.join(dir, 'auto.p'),
      '@USE\n../external/config.p\n',
    );
    const manage = path.join(dir, 'manage.p');
    fs.writeFileSync(manage, '@main[]\n  ^CLASS_PATH.append{./lib3}\n');
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    expect(workspace.requiresFullReloadForPath(path.join(dir, 'auto.p'))).toBe(true);
    expect(workspace.requiresFullReloadForPath(externalConfig)).toBe(true);
    expect(workspace.requiresFullReloadForPath(manage)).toBe(true);
    expect(workspace.requiresFullReloadForPath(path.join(dir, 'other.p'))).toBe(false);
  });

  it('reloads CLASS_PATH sources edited on disk without stale edges', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(dir, 'cp1'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'cp2'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    const manage = path.join(dir, 'manage.p');
    fs.writeFileSync(manage, '@main[]\n  ^CLASS_PATH.append{./cp1}\n');
    const cp1 = path.join(dir, 'cp1', 'foo.p');
    const cp2 = path.join(dir, 'cp2', 'foo.p');
    fs.writeFileSync(cp1, '@CLASS\nFooCp1\n');
    fs.writeFileSync(cp2, '@CLASS\nFooCp2\n');
    const page = path.join(dir, 'pages', 'page.p');
    fs.writeFileSync(page, '@USE\nfoo.p\n@main[]\n');
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0];
    const before = project.getStats();
    expect(project.getEdges().map((edge) => edge.targetPath)).toContain(fs.realpathSync(cp1));
    fs.writeFileSync(manage, '@main[]\n  ^CLASS_PATH.append{./cp2}\n');
    await workspace.syncPathsFromDiskAsync([manage]);
    expect(project.getStats().fullInitializations).toBe(before.fullInitializations + 1);
    const edgeTargets = project.getEdges().map((edge) => edge.targetPath);
    expect(edgeTargets).toContain(fs.realpathSync(cp2));
    expect(edgeTargets).not.toContain(fs.realpathSync(cp1));
  });

  it('ignores incremental watcher events under skipped directories', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    const skipped = path.join(dir, 'node_modules', 'dep.p');
    fs.writeFileSync(skipped, '@CLASS\nDep\n');
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0];
    expect(project.getFile(skipped)).toBeUndefined();
    expect(await workspace.syncPathsFromDiskAsync([skipped])).toBe(false);
    expect(project.getFile(skipped)).toBeUndefined();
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

describe('untainted-html hot path', () => {
  it('checks untainted-html and wraps with ^taint[…] on a representative workspace', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(dir, 'src', 'models'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    for (let i = 0; i < 40; i++) {
      fs.writeFileSync(
        path.join(dir, 'src', `file${i}.p`),
        `@CLASS\nCase${i}\n@run[]\n  $result[ok]\n`,
      );
    }
    const fieldLines = Array.from(
      { length: 2100 },
      (_, i) => `    $.field${i}[$.label[Field ${i}]]`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'models', 'orm.p'),
      [
        '@CLASS',
        'BaseModel',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  ^self.addFields[',
        ...fieldLines,
        '  ]',
        '',
      ].join('\n'),
    );
    const plainJsonLines = Array.from(
      { length: 20 },
      (_, i) => `  <pre>^json:string[$aData] ${i}</pre>`,
    );
    const targetPath = path.join(dir, 'page.pt');
    fs.writeFileSync(
      targetPath,
      [
        '@main[aData]',
        '  $lStr[^taint[^json:string[$aData;$.indent(true)]]]',
        '<div>$lStr</div>',
        '  <div>^taint[html;$lData]</div>',
        '  <div>^taint[html][^json:string[$aData]]</div>',
        '  <div>^taint[$lData]</div>',
        ...plainJsonLines,
        '  <div>^apply-taint[html][^json:string[$aData]]</div>',
        '  <div>^untaint[html]{^json:string[$aData]}</div>',
        '  <div>^taint[html]{^json:string[$aData]}</div>',
        '  $lSwitch[^json:string[$aData]]',
        '  ^switch[$lSwitch]{^case[1]{one}}',
        '  ^switch[^json:string[$aData]]{^case[1]{one}}',
        '  ^case[^json:string[$aData]]{one}',
        '  ^case[1]{^json:string[$aData]}',
        '  ^switch[1]{^json:string[$aData]}',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    expect(project.getOrmFieldDeclarations().length).toBe(2100);
    const file = project.getFile(targetPath)!;
    const rules = { ...DEFAULT_DIAGNOSTIC_RULES };
    for (const key of Object.keys(rules) as Array<keyof typeof rules>) rules[key] = 'off';
    rules['untainted-html'] = 'warning';
    const getFiles = vi.spyOn(project, 'getFiles');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    const getFields = vi.spyOn(project, 'getKnownStorageFieldNames');
    try {
      const diagnostics = collectDiagnostics({ file, project, rules });
      expect(diagnostics.map((item) => item.code)).toEqual(
        Array.from({ length: diagnostics.length }, () => 'untainted-html'),
      );
      expect(diagnostics).toHaveLength(25);
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
      expect(getFields).not.toHaveBeenCalled();
      const collectSpy = vi.spyOn(diagnosticsModule, 'collectDiagnostics');
      const buildVariableIndex = vi.spyOn(variables, 'buildVariableIndex');
      try {
        const actions = getCodeActionsForFile(
          project,
          file,
          diagnostics[0]!.range.start,
          diagnostics,
        );
        const wrap = actions.find(
          (action) => action.title === 'Обернуть в\u00a0^taint[…]',
        );
        expect(wrap).toBeDefined();
        const edits = Object.values(wrap?.edit?.changes ?? {})[0] ?? [];
        expect(edits[0]?.newText).toBe('^taint[^json:string[$aData]]');
        expect(collectSpy).not.toHaveBeenCalled();
        expect(buildVariableIndex).not.toHaveBeenCalled();
        expect(getFiles).not.toHaveBeenCalled();
        expect(getOrm).not.toHaveBeenCalled();
        expect(getFields).not.toHaveBeenCalled();
      } finally {
        collectSpy.mockRestore();
        buildVariableIndex.mockRestore();
      }
    } finally {
      getFiles.mockRestore();
      getOrm.mockRestore();
      getFields.mockRestore();
    }
  });
});
describe('dynamic path parser hot path', () => {
  it('parses a representative fixture of dynamic properties and static fields', () => {
    const text = [
      '@CLASS',
      'DynamicPaths',
      '@OPTIONS',
      'locals',
      '@run[]',
      ...Array.from({ length: 500 }, (_, i) => `  $hash.$key${i}[value${i}]`),
      ...Array.from({ length: 500 }, (_, i) => `  $DynamicPaths:$field${i}[value${i}]`),
      '  $result[ok]',
      '',
    ].join('\n');
    const result = parse(text, { file: 'dynamic_paths.p' });
    expect(result.errors).toEqual([]);
    expect(result.symbols.staticFields).toHaveLength(500);
    expect(
      result.symbols.staticFields.every((field) => field.dynamic && field.kind === 'write'),
    ).toBe(true);
    expect(result.symbols.variables.filter((variable) => variable.dynamicSegment)).toHaveLength(
      1000,
    );
    expect(
      result.symbols.variables.filter(
        (variable) => variable.dynamicSegment && variable.kind === 'write',
      ),
    ).toEqual([]);
    expect(
      result.symbols.variables.filter(
        (variable) => variable.rawName === 'hash' && variable.kind === 'write',
      ),
    ).toHaveLength(500);
    let pos = 0;
    for (const token of result.tokens) {
      expect(token.start).toBe(pos);
      pos = token.end;
    }
    expect(pos).toBe(text.length);
  });
});

describe('parser edge hot path', () => {
  it('parses a representative edge fixture with balanced square } and tag boundaries', () => {
    const edgeLines = Array.from({ length: 1000 }, (_, i) => `  ^self.collect[value}${i}]`);
    const text = [
      '@CLASS',
      'ParserEdges',
      '@OPTIONS',
      'locals',
      '@collect[aValue]',
      '  $result[$aValue]',
      '@run[]',
      ...edgeLines,
      '  <script>var s = "</scripture>";</script >',
      '  <style>.a { content: "</styles>"; }</style/>',
      '  $result[ok]',
      '',
    ].join('\n');
    const result = parse(text, { file: 'parser_edges.p' });
    expect(result.errors).toEqual([]);
    expect(result.symbols.calls.filter((call) => call.methodName === 'collect')).toHaveLength(1000);
    expect(result.tokens.filter((token) => token.kind === 'html-script')).toHaveLength(1);
    expect(result.tokens.filter((token) => token.kind === 'html-style')).toHaveLength(1);
    let pos = 0;
    for (const token of result.tokens) {
      expect(token.start).toBe(pos);
      pos = token.end;
    }
    expect(pos).toBe(text.length);
  });
});

describe('workspace folder lifecycle hot path', () => {
  it('reuses unchanged projects and initializes an added root once', async () => {
    const parent = tmpDir();
    const dirA = path.join(parent, 'a');
    const dirB = path.join(parent, 'b');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.mkdirSync(path.join(dirB, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(dirA, 'a.p'), '@CLASS\nAlpha\n@run[]\n  $result[ok]\n');
    fs.writeFileSync(path.join(dirB, 'b.p'), '@CLASS\nBeta\n@run[]\n  $result[ok]\n');
    fs.writeFileSync(
      path.join(dirB, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        project: { documentRoot: '.', classPathRoots: [], include: ['**/*.p'], exclude: [] },
      }),
    );
    const snapshotA = validateCatalog({ projectRoots: [dirA], configDir: cfg });
    const snapshotB = validateCatalog({ projectRoots: [dirB], configDir: cfg });
    expect(snapshotA.errors).toEqual([]);
    expect(snapshotB.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dirA], snapshotA.snapshot);
    const projectA = workspace.getProjects()[0]!;
    const rebuildsA = projectA.getStats().metadataRebuilds;
    const initializationsA = projectA.getStats().fullInitializations;
    const getSnapshot = (root: string): typeof snapshotA.snapshot =>
      root === dirB ? snapshotB.snapshot : snapshotA.snapshot;
    await workspace.setRootsAsync([dirA, dirB], undefined, getSnapshot);
    await workspace.updateSnapshotsAsync(getSnapshot);
    expect(workspace.getProjects().map((project) => project.root)).toEqual([dirA, dirB]);
    expect(workspace.getProjects()[0]).toBe(projectA);
    expect(projectA.getStats().metadataRebuilds).toBe(rebuildsA);
    expect(projectA.getStats().fullInitializations).toBe(initializationsA);
    const projectB = workspace.getProjects()[1]!;
    const rebuildsB = projectB.getStats().metadataRebuilds;
    expect(projectB.getStats().fullInitializations).toBe(1);
    expect(rebuildsB).toBe(1);
    await workspace.updateSnapshotsAsync(getSnapshot);
    expect(projectB.getStats().metadataRebuilds).toBe(rebuildsB);
    expect(projectB.getStats().fullInitializations).toBe(1);
    await workspace.setRootsAsync([dirA], undefined, getSnapshot);
    await workspace.updateSnapshotsAsync(getSnapshot);
    expect(workspace.getProjects()).toEqual([projectA]);
    expect(projectA.getStats().metadataRebuilds).toBe(rebuildsA);
    expect(projectA.getStats().fullInitializations).toBe(initializationsA);
  });
});

describe('lintFile after didChange hot path', () => {
  it('updates the open document once and lints fresh text without metadata rebuilds', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(dir, 'src', 'models'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    for (let i = 0; i < 40; i++) {
      fs.writeFileSync(
        path.join(dir, 'src', `file${i}.p`),
        `@CLASS\nCase${i}\n@run[]\n  $result[ok]\n`,
      );
    }
    const fieldLines = Array.from(
      { length: 2100 },
      (_, i) => `    $.field${i}[$.label[Field ${i}]]`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'models', 'orm.p'),
      [
        '@CLASS',
        'BaseModel',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  ^self.addFields[',
        ...fieldLines,
        '  ]',
        '',
      ].join('\n'),
    );
    const targetPath = path.join(dir, 'src', 'models', 'target.p');
    const cleanText = [
      '@USE',
      'orm.p',
      '@CLASS',
      'TargetModel',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $result[ok]',
      '',
    ].join('\n');
    fs.writeFileSync(targetPath, cleanText);
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const workspace = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = workspace.getProjects()[0]!;
    expect(project.getOrmFieldDeclarations().length).toBe(2100);
    const uri = pathToFileURL(targetPath).href;
    const documentWork = new PendingDocumentWork();
    const updates: Promise<void>[] = [];
    const documents = new DocumentManager((docUri, text, parsed) => {
      const update = workspace.updateOpenDocumentAsync(
        docUri,
        text,
        parsed,
        () => false,
        false,
      );
      updates.push(update);
      documentWork.track(update);
    }, 40);
    try {
      const rebuildsBefore = project.getStats().metadataRebuilds;
      documents.open(uri, cleanText, 1);
      const changedText = cleanText.replace(
        '$result[ok]',
        '$result["unterminated',
      );
      documents.change(uri, [{ text: changedText }], 2);
      const ensureParsed = vi.spyOn(documents, 'ensureParsed');
      const stableReady = Promise.resolve();
      const settled = await documentWork.settleLatest(
        documents,
        uri,
        () => stableReady,
      );
      const state = settled.state!;
      expect(state.document.getText()).toBe(changedText);
      expect(settled.iterations).toBe(1);
      expect(ensureParsed).toHaveBeenCalledTimes(2);
      expect(updates).toHaveLength(1);
      expect(project.getStats().metadataRebuilds).toBe(rebuildsBefore);
      await Promise.all(updates);
      expect(project.getStats().metadataRebuilds).toBe(rebuildsBefore);
      const indexed = workspace.findFileByUri(uri)!;
      expect(indexed.text).toBe(changedText);
      const diagnostics = collectDiagnostics({
        file: indexed,
        project,
        rules: DEFAULT_DIAGNOSTIC_RULES,
      });
      expect(
        diagnostics.some((diagnostic) => diagnostic.code === 'unterminated-group'),
      ).toBe(true);
      const second = await documentWork.settleLatest(
        documents,
        uri,
        () => stableReady,
      );
      expect(second.iterations).toBe(1);
      expect(second.state!.parsed).toBe(state.parsed);
      expect(ensureParsed).toHaveBeenCalledTimes(4);
      expect(updates).toHaveLength(1);
      expect(documentWork.stats.waitCalls).toBe(2);
      expect(documentWork.stats.waitIterations).toBe(2);
      ensureParsed.mockRestore();
    } finally {
      documents.dispose();
    }
  });

  it('drains document work added while waiting', async () => {
    const work = new PendingDocumentWork();
    const stableReady = Promise.resolve();
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const second = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    work.track(first);
    const waiting = work.waitIdle(() => stableReady);
    work.track(second);
    releaseFirst();
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseSecond();
    await waiting;
    expect(work.stats).toEqual({ waitCalls: 1, waitIterations: 2 });
  });
});
