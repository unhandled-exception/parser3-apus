import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { validateCatalog } from '@parser3-apus/catalog';
import { offsetToPosition, parse } from '@parser3-apus/parser';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  WorkspaceManager,
  collectDiagnostics,
  getDefinition,
  getHover,
  getReferences,
  getWorkspaceSymbols,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-external-close-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function uriOf(file: string): string {
  return pathToFileURL(fs.realpathSync(file)).href;
}

function positionAt(file: string, needle: string, delta = 0) {
  const text = fs.readFileSync(file, 'utf8');
  const index = text.indexOf(needle);
  if (index < 0) throw new Error(`needle not found: ${needle}`);
  return offsetToPosition(text, index + delta);
}

function hoverText(ws: WorkspaceManager, uri: string, position: { line: number; character: number }) {
  const hover = getHover(ws, uri, position);
  if (!hover) return undefined;
  return typeof hover.contents === 'string' ? hover.contents : hover.contents.value;
}

function createExternalWorkspace() {
  const parent = tmpDir();
  const dir = path.join(parent, 'project');
  const cfg = tmpDir();
  const site = path.join(dir, 'site');
  const vendor = path.join(parent, 'vendor', 'lib');
  fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
  fs.mkdirSync(site, { recursive: true });
  fs.mkdirSync(vendor, { recursive: true });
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
  const page = path.join(site, 'page.p');
  fs.writeFileSync(
    page,
    '@USE\nlib/vendor_foo.p\n@main[]\n^VendorFoo:diskMethod[]\n',
  );
  const external = path.join(vendor, 'vendor_foo.p');
  const diskText = '@CLASS\nVendorFoo\n@diskMethod[]\n  $result[disk]\n';
  fs.writeFileSync(external, diskText);
  return { parent, dir, cfg, page, external, diskText };
}

describe('external document close', () => {
  it('restores disk content and clears unsaved state from navigation, symbols and diagnostics', async () => {
    const { dir, cfg, page, external, diskText } = createExternalWorkspace();
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const extUri = uriOf(external);
    const pageUri = uriOf(page);
    const initial = project.getFile(external);
    expect(initial?.external).toBe(true);

    const unsavedText = [
      '@CLASS',
      'VendorUnsaved',
      '@OPTIONS',
      'locals',
      '@unsavedMethod[]',
      '  $result[$missing]',
      '',
    ].join('\n');
    const initializations = project.getStats().fullInitializations;
    await ws.updateOpenDocumentAsync(
      extUri,
      unsavedText,
      parse(unsavedText, { file: external }),
    );
    const opened = project.getFile(external);
    expect(opened?.text).toBe(unsavedText);
    expect(opened?.external).toBe(true);
    expect(getWorkspaceSymbols(ws, 'unsavedMethod')).not.toEqual([]);
    expect(
      collectDiagnostics({
        file: opened!,
        project,
        rules: DEFAULT_DIAGNOSTIC_RULES,
      }).some((diagnostic) => diagnostic.code === 'undefined-local'),
    ).toBe(true);

    const rebuildsBeforeClose = project.getStats().metadataRebuilds;
    await ws.closeDocumentAsync(extUri);

    const closed = project.getFile(external);
    expect(closed?.text).toBe(diskText);
    expect(closed?.external).toBe(true);
    expect(project.getStats().fullInitializations).toBe(initializations);
    expect(project.getStats().metadataRebuilds).toBe(rebuildsBeforeClose + 1);
    expect(getWorkspaceSymbols(ws, 'unsavedMethod')).toEqual([]);
    expect(getWorkspaceSymbols(ws, 'VendorUnsaved')).toEqual([]);
    expect(
      getWorkspaceSymbols(ws, 'diskMethod').some(
        (symbol) => symbol.location.uri === extUri,
      ),
    ).toBe(true);
    expect(
      collectDiagnostics({
        file: closed!,
        project,
        rules: DEFAULT_DIAGNOSTIC_RULES,
      }),
    ).toEqual([]);
    expect(
      getDefinition(ws, pageUri, positionAt(page, 'diskMethod', 1)).map((loc) => loc.uri),
    ).toEqual([extUri]);
    expect(
      getReferences(
        ws,
        extUri,
        offsetToPosition(diskText, diskText.indexOf('diskMethod') + 1),
        true,
      ).some((loc) => loc.uri === pageUri),
    ).toBe(true);
    const hover = hoverText(ws, pageUri, positionAt(page, 'diskMethod', 1));
    expect(hover).toBeDefined();
    expect(hover).not.toContain('unsaved');
  });

  it('clears overrides in every project containing the URI and ignores unknown files', async () => {
    const parent = tmpDir();
    const rootA = path.join(parent, 'a');
    const rootB = path.join(parent, 'b');
    const cfg = tmpDir();
    fs.mkdirSync(rootA, { recursive: true });
    fs.mkdirSync(rootB, { recursive: true });
    fs.writeFileSync(path.join(rootA, 'a.p'), '@CLASS\nAlpha\n@run[]\n');
    fs.writeFileSync(path.join(rootB, 'b.p'), '@CLASS\nBeta\n@run[]\n');
    const loaded = validateCatalog({ projectRoots: [rootA, rootB], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = await WorkspaceManager.create([rootA, rootB], loaded.snapshot);
    const [projectA, projectB] = ws.getProjects();
    const external = path.join(parent, 'vendor', 'shared.p');
    fs.mkdirSync(path.dirname(external), { recursive: true });
    const diskText = '@CLASS\nShared\n@disk[]\n';
    fs.writeFileSync(external, diskText);
    const uri = uriOf(external);
    const unsavedText = '@CLASS\nSharedUnsaved\n@unsaved[]\n';
    const parsed = parse(unsavedText, { file: external });
    await projectA!.updateOpenDocumentAsync(uri, unsavedText, parsed, undefined, false);
    await projectB!.updateOpenDocumentAsync(uri, unsavedText, parsed, undefined, false);
    expect(projectA!.getFile(external)?.text).toBe(unsavedText);
    expect(projectB!.getFile(external)?.text).toBe(unsavedText);
    const initializationsA = projectA!.getStats().fullInitializations;
    const initializationsB = projectB!.getStats().fullInitializations;

    await ws.closeDocumentAsync(uri);

    expect(projectA!.getFile(external)?.text).toBe(diskText);
    expect(projectB!.getFile(external)?.text).toBe(diskText);
    expect(projectA!.getStats().fullInitializations).toBe(initializationsA);
    expect(projectB!.getStats().fullInitializations).toBe(initializationsB);
    await expect(
      ws.closeDocumentAsync(pathToFileURL(path.join(parent, 'missing.p')).href),
    ).resolves.toBeUndefined();
  });

  it('drops an ignored document overlay on close without indexing the file', async () => {
    const parent = tmpDir();
    const dir = path.join(parent, 'project');
    const cfg = tmpDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.p\n');
    const ignored = path.join(dir, 'ignored.p');
    fs.writeFileSync(ignored, '@CLASS\nIgnored\n@run[]\n');
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const uri = uriOf(ignored);
    const unsavedText = '@CLASS\nIgnoredUnsaved\n@run[]\n';
    await ws.updateOpenDocumentAsync(
      uri,
      unsavedText,
      parse(unsavedText, { file: ignored }),
    );
    expect(project.hasOpenDocumentOverride(uri)).toBe(true);
    expect(project.getFile(ignored)).toBeUndefined();

    await ws.closeDocumentAsync(uri);

    expect(project.hasOpenDocumentOverride(uri)).toBe(false);
    expect(project.getFile(ignored)).toBeUndefined();
  });

  it('drops an unreadable external document from the index on close', async () => {
    const { dir, cfg, external } = createExternalWorkspace();
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = await WorkspaceManager.create([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const extUri = uriOf(external);
    const unsavedText = '@CLASS\nVendorFoo\n@unsaved[]\n';
    await ws.updateOpenDocumentAsync(
      extUri,
      unsavedText,
      parse(unsavedText, { file: external }),
    );
    fs.unlinkSync(external);

    await ws.closeDocumentAsync(extUri);

    expect(project.getFile(external)).toBeUndefined();
    expect(project.getFiles().some((file) => file.path === external)).toBe(false);
  });
});
