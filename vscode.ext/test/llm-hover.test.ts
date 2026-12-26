import { afterEach, describe, expect, it } from 'vitest';
import {
  getCompletionsForFile,
  getHoverForFile,
  getSignatureHelpForFile,
  renderDocMarkdown,
} from '../packages/server/src';
import { cleanupTmpDirs, createWorkspace, posOf, requestFor } from './llm-helpers';

afterEach(cleanupTmpDirs);

describe('safe documentation rendering', () => {
  it('wraps docs in a fence long enough for embedded backticks and strips invisible chars', () => {
    const rendered = renderDocMarkdown('a ``` b ```` c \u202e\u0007');
    expect(rendered.startsWith('`````text\n')).toBe(true);
    expect(rendered).toContain('a ``` b ```` c');
    expect(rendered).not.toContain('\u202e');
    expect(rendered).not.toContain('\u0007');
    expect(rendered.endsWith('\n`````')).toBe(true);
  });

  it('renders existing dangerous docs as fenced plain text in hover, completion and signature help', () => {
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
    const fixture = createWorkspace({ 'a.p': text });
    const req = requestFor(fixture, 'a.p');
    const file = fixture.files.get('a.p')!;

    const hover = getHoverForFile(fixture.project, file, posOf(text, 'Demo', 1));
    const hoverValue =
      hover && typeof hover.contents === 'object' ? hover.contents.value : '';
    expect(hoverValue).toContain('```text');
    expect(hoverValue).toContain('<img src=x onerror=alert(1)>');
    expect(hoverValue).toContain('[click](command:workbench.action.terminal.new)');

    const signatureHelp = getSignatureHelpForFile(
      fixture.project,
      file,
      posOf(text, '@run[a]', 1),
    );
    void signatureHelp;
    const callText = `${text}  ^self.run[`;
    const callFixture = createWorkspace({ 'b.p': callText });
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
    const completionFixture = createWorkspace({ 'c.p': completionText });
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
    void req;
  });
});
