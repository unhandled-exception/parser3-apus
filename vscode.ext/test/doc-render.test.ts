import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { offsetToPosition } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import {
  getCompletionsForFile,
  getHoverForFile,
  getSignatureHelpForFile,
  WorkspaceManager,
  type IndexedFile,
  type ProjectIndex,
} from '../packages/server/src';
import { renderDocMarkdown } from '../packages/server/src/doc-render';

const tmpDirs: string[] = [];

function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface Fixture {
  project: ProjectIndex;
  files: Map<string, IndexedFile>;
}

function createFixture(contents: Record<string, string>): Fixture {
  const root = tmpDir('p3-doc-render-ws-');
  const cfg = tmpDir('p3-doc-render-cfg-');
  for (const [relative, content] of Object.entries(contents)) {
    const full = path.join(root, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  const loaded = validateCatalog({ projectRoots: [root], configDir: cfg });
  const workspace = new WorkspaceManager([root], loaded.snapshot);
  const project = workspace.findProjectForPath(root)!;
  const files = new Map<string, IndexedFile>();
  for (const relative of Object.keys(contents)) {
    if (!/\.(p|pt)$/i.test(relative)) continue;
    const file = project.getFile(path.join(root, relative));
    if (file) files.set(relative, file);
  }
  return { project, files };
}

function posOf(text: string, needle: string, delta = 0) {
  const index = text.indexOf(needle);
  if (index < 0) throw new Error(`needle not found: ${needle}`);
  return offsetToPosition(text, index + delta);
}

describe('safe documentation rendering', () => {
  it('wraps docs in a fence long enough for embedded backticks and strips invisible chars', () => {
    const rendered = renderDocMarkdown('a ``` b ```` c \u202e\u0007');
    expect(rendered.startsWith('`````text\n')).toBe(true);
    expect(rendered).toContain('a ``` b ```` c');
    expect(rendered).not.toContain('\u202e');
    expect(rendered).not.toContain('\u0007');
    expect(rendered.endsWith('\n`````')).toBe(true);
  });

  it('renders dangerous docs as fenced plain text in hover, completion and signature help', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '## <img src=x onerror=alert(1)>',
      '## [click](command:workbench.action.terminal.new)',
      '## ![](https://evil.example/pixel.png)',
      '## https://evil.example',
      '## a — param.',
      '  $result[1]',
      '@run[a]',
      '## <b>init</b> `tick`',
      '  $result[$a]',
      '',
    ].join('\n');
    const fixture = createFixture({ 'a.p': text });
    const file = fixture.files.get('a.p')!;

    const hover = getHoverForFile(fixture.project, file, posOf(text, 'Demo', 1));
    const hoverValue =
      hover && typeof hover.contents === 'object' ? hover.contents.value : '';
    expect(hoverValue).toContain('```text');
    expect(hoverValue).toContain('<img src=x onerror=alert(1)>');
    expect(hoverValue).toContain('[click](command:workbench.action.terminal.new)');

    const callText = `${text}  ^self.run[`;
    const callFixture = createFixture({ 'b.p': callText });
    const callFile = callFixture.files.get('b.p')!;
    const help = getSignatureHelpForFile(
      callFixture.project,
      callFile,
      posOf(callText, '^self.run[', '^self.run['.length),
    );
    expect(help?.signatures[0]?.documentation).toContain('```text');
    expect(help?.signatures[0]?.documentation).toContain('`tick`');

    const completionText = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '@run[a]',
      '## <b>init</b> `tick`',
      '  $result[$a]',
      '@caller[]',
      '  $self.run',
      '',
    ].join('\n');
    const completionFixture = createFixture({ 'c.p': completionText });
    const completionFile = completionFixture.files.get('c.p')!;
    const items = getCompletionsForFile(
      completionFixture.project,
      completionFile,
      posOf(completionText, '  $self.run', '  $self.run'.length),
    );
    const runItem = items.find((item) => item.label === 'run');
    const docs =
      typeof runItem?.documentation === 'string'
        ? runItem.documentation
        : runItem?.documentation?.value;
    expect(docs).toContain('```text');
    expect(docs).toContain('<b>init</b> `tick`');
  });

  it('renders option documentation as fenced plain text', () => {
    const text = [
      '@CLASS',
      'Demo',
      '@OPTIONS',
      'locals',
      '',
      '@run[aOptions]',
      '## aOptions.foo — <b>x</b> [link](command:workbench.action.terminal.new)',
      '  $aOptions.foo',
      '  $aOptions.',
      '',
    ].join('\n');
    const fixture = createFixture({ 'a.p': text });
    const file = fixture.files.get('a.p')!;
    const items = getCompletionsForFile(
      fixture.project,
      file,
      posOf(text, '  $aOptions.', '  $aOptions.'.length),
    );
    const foo = items.find((item) => item.label === 'foo');
    const docs =
      typeof foo?.documentation === 'string' ? foo.documentation : foo?.documentation?.value;
    expect(foo?.detail).toBe('<b>x</b> [link](command:workbench.action.terminal.new)');
    expect(docs).toContain('```text');
    expect(docs).toContain('<b>x</b> [link](command:workbench.action.terminal.new)');
  });
});
