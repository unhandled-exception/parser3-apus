import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { offsetToPosition, parse, positionToOffset } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import type { LlmRequestBase, RequestFile } from '../packages/server/src';
import { IndexedFile, ProjectIndex, WorkspaceManager } from '../packages/server/src';

const tmpDirs: string[] = [];

export function cleanupTmpDirs(): void {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

export function tmpDir(prefix = 'p3-llm-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const real = fs.realpathSync(dir);
  tmpDirs.push(dir);
  return real;
}

export interface WorkspaceFixture {
  root: string;
  cfg: string;
  workspace: WorkspaceManager;
  project: ProjectIndex;
  files: Map<string, IndexedFile>;
}

export function createWorkspace(files: Record<string, string>): WorkspaceFixture {
  const root = tmpDir('p3-llm-ws-');
  const cfg = tmpDir('p3-llm-cfg-');
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(root, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  const loaded = validateCatalog({ projectRoots: [root], configDir: cfg });
  const workspace = new WorkspaceManager([root], loaded.snapshot);
  const project = workspace.findProjectForPath(root)!;
  const indexed = new Map<string, IndexedFile>();
  for (const relative of Object.keys(files)) {
    if (!/\.(p|pt)$/i.test(relative)) continue;
    const full = path.join(root, relative);
    const file = project.getFile(full);
    if (file) indexed.set(relative, file);
  }
  return { root, cfg, workspace, project, files: indexed };
}

export function requestFor(
  fixture: WorkspaceFixture,
  relative: string,
  overrides: Partial<RequestFile> = {},
): LlmRequestBase {
  const file = fixture.files.get(relative);
  if (!file) throw new Error(`fixture file not indexed: ${relative}`);
  const requestFile: RequestFile = {
    uri: file.uri,
    version: 1,
    text: file.text,
    parsed: file.parse,
    source: 'workspace',
    fsPath: file.path,
    displayPath: relative,
    isTemplate: file.parse.isTemplate,
    ...overrides,
  };
  return {
    file: requestFile,
    project: fixture.project,
    catalog: fixture.project.getSnapshot(),
    local: false,
  };
}

export function untitledRequest(
  text: string,
  options: { uri?: string; isTemplate?: boolean } = {},
): LlmRequestBase {
  const uri = options.uri ?? 'untitled:Untitled-1';
  const parsed = parse(text, { file: uri });
  const cfg = tmpDir('p3-llm-cfg-');
  const catalog = validateCatalog({ configDir: cfg }).snapshot;
  return {
    file: {
      uri,
      version: 1,
      text,
      parsed,
      source: 'untitled',
      displayPath: 'untitled',
      isTemplate: options.isTemplate ?? parsed.isTemplate,
    },
    catalog,
    local: true,
  };
}

export function posOf(text: string, needle: string, delta = 0, occurrence = 0) {
  let index = -1;
  for (let i = 0; i <= occurrence; i++) {
    index = text.indexOf(needle, index + 1);
  }
  if (index < 0) throw new Error(`needle not found: ${needle}`);
  return offsetToPosition(text, index + delta);
}

export function applyLspEdit(
  text: string,
  edit: { range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string },
): string {
  const start = positionToOffset(text, edit.range.start);
  const end = positionToOffset(text, edit.range.end);
  return text.slice(0, start) + edit.newText + text.slice(end);
}
