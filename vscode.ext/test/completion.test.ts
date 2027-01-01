import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pathToFileURL } from 'url';
import { CompletionItemKind } from 'vscode-languageserver/node';
import { offsetToPosition, parse } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import { WorkspaceManager, getCompletions } from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-completion-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function write(root: string, relative: string, content: string): string {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function setup(): {
  dir: string;
  ws: WorkspaceManager;
  item: string;
  main: string;
  mainOps: string;
  union: string;
  page: string;
  callArgs: string;
  htmlComment: string;
} {
  const dir = tmpDir();
  const cfg = tmpDir();
  write(
    dir,
    'module.p',
    `@CLASS\nItemModule\n@OPTIONS\nlocals\n\n@moduleMethod[]\n  $result[ok]\n`,
  );
  write(
    dir,
    'mixin.p',
    `@CLASS\npfChainMixin\n@OPTIONS\nlocals\n\n@mixinMethod[]\n  $result[mixin]\n`,
  );
  write(
    dir,
    'base.p',
    `@CLASS\nBaseThing\n@OPTIONS\nlocals\n\n@create[]\n  $self.baseField[1]\n\n@baseMethod[]\n  $result[ok]\n\n@GET_label[]\n  $result[label]\n\n@static:make[]\n  $result[ok]\n`,
  );
  write(
    dir,
    'item.p',
    `@USE\nbase.p\n@USE\nmodule.p\n@USE\nmixin.p\n@CLASS\nItem\n@BASE\nBaseThing\n@OPTIONS\nlocals\n\n@create[aName]\n  ^BASE:create[]\n  ^self.assignModule[mod;module.p@ItemModule]\n  ^pfChainMixin:mixin[$self]\n  $self.name[$aName]\n\n@itemMethod[aParam]\n## Item method docs.\n  $lLocal[1]\n  $result[$lLocal]\n\n@static:build[]\n  $result[ok]\n`,
  );
  const main = write(
    dir,
    'main.p',
    `@USE\nitem.p\n@CLASS\nMainApp\n@BASE\nBaseThing\n@OPTIONS\nlocals\n\n@run[aParam]\n  $lItem[^Item::create[one]]\n  $lLocal[1]\n  ^lItem.foreach[k;v]{\n    $k\n    $v\n    $lLocal\n  }\n  ^lItem.\n  ^self.\n  ^lItem.itemMethod[$aParam]\n  ^Item:\n  ^Item::\n  ^unknown.\n  $\n  ^\n  $lItem.\n  ^lItem.mod.\n  $self.\n  $.\n  $unknown.\n  ^process{$self.}\n  ^if(true){1}{2}\n  ^include[views/page.pt][$.ti]\n  ^self.router.assign[path.tpl;$.ti]\n  # comment $\n  # comment ^\n  # comment @\n  "$"\n  "# ^"\n  "# @"\n@\n  @\n  ^render[views/page.pt][$.ti]\n`,
  );
  write(
    dir,
    'controller.p',
    `@USE\nitem.p\n@CLASS\nPageController\n@renderPage[]\n  ^render[views/page.pt][$.title[Hello] $.count(1)]\n`,
  );
  const page = write(
    dir,
    'views/page.pt',
    `#@base\n#@\n@pageMethod[]\n  $result[ok]\n@main[]\n  $title\n  $count\n  $tit\n  ^page\n  ^page[]\n  ^render[views/page.pt][$ti]\n  "#@"\n  #@\n`,
  );
  const mainOps = write(
    dir,
    'main_ops.p',
    `@main[]\n  ^\n  ^if\n  ^apus/crypto:\n  ^apus/legacy:\n  ^file:\n`,
  );
  const htmlComment = write(
    dir,
    'views/comment.pt',
    `<!--\n#@\n-->\n`,
  );
  const union = write(
    dir,
    'union.p',
    `@USE\nitem.p\n@USE\nbase.p\n@CLASS\nUnionHolder\n@OPTIONS\nlocals\n\n@first[]\n  $self.any[^Item::create[x]]\n\n@second[]\n  $self.any[^BaseThing::create[]]\n\n@check[]\n  $self.any.\n  ^self.any.\n  $self.ghostField.\n\n@CLASS\nGhostOwner\n@OPTIONS\nlocals\n\n@other[]\n  $self.ghostField[^Item::create[]]\n`,
  );
  const callArgs = write(
    dir,
    'call_args.p',
    `@USE
item.p
@CLASS
CallArgs
@BASE
BaseThing
@OPTIONS
locals

@consume[aValue;aOptions]
## aOptions.mode — режим.
  $result[$aOptions.mode]
  ^self.consume[1][$aOptions.]

@run[aParam]
  $lLocal[1]
  $lList[^Item::create[one]]
  ^self.consume[]
  ^self.consume[ ]
  ^self.consume[first;]
  ^self.consume[first;second]
  ^self.consume()
  ^self.consume(first;)
  ^self.consume(first;second)
  ^self.consume[^self.consume[]]
  ^self.consume[lLo]
  ^self.consume[$lLo]
  ^self.consume[^self.]
  ^self.consume[first;^self.]
  ^self.consume[first][]
  ^self.consume[first][$.]
  ^self.consume[first][$.mode[]]
  ^self.$lMethod[]
  ^self.[$lMethod][]
  ^self.$lObj.method[]
  ^render[views/page.pt][]
  ^include[views/page.pt][]
  ^self.router.assign[views/page.pt;]
  ^Item::create[]
  ^process{^self.consume[]}
  ^eval(^self.consume[])
  ^if(true){}
  # ^self.consume[]
  ^self.consume["hello"]
  ^lList.foreach[k;v]{
    ^self.consume[]
  }
`,
  );
  const result = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(result.errors).toEqual([]);
  return {
    dir,
    ws: new WorkspaceManager([dir], result.snapshot),
    item: path.join(dir, 'item.p'),
    main,
    mainOps,
    union,
    page,
    callArgs,
    htmlComment,
  };
}

function uriOf(file: string): string {
  return pathToFileURL(fs.realpathSync(file)).href;
}

function endOf(ws: WorkspaceManager, file: string, needle: string, occurrence = 0) {
  const text = fs.readFileSync(file, 'utf8');
  let index = -1;
  for (let i = 0; i <= occurrence; i++) {
    index = text.indexOf(needle, index + 1);
    if (index < 0) throw new Error(`needle not found: ${needle}`);
  }
  return getCompletions(ws, uriOf(file), offsetToPosition(text, index + needle.length));
}

function atLineEnd(ws: WorkspaceManager, file: string, line: string, delta = 0) {
  return atTextLineEnd(ws, file, fs.readFileSync(file, 'utf8'), line, delta);
}

function atTextLineEnd(
  ws: WorkspaceManager,
  file: string,
  text: string,
  line: string,
  delta = 0,
) {
  const lines = text.split('\n');
  const index = lines.indexOf(line);
  if (index < 0) throw new Error(`line not found: ${line}`);
  const start = lines.slice(0, index).reduce((sum, part) => sum + part.length + 1, 0);
  return getCompletions(
    ws,
    uriOf(file),
    offsetToPosition(text, start + line.length + delta),
  );
}

describe('completion', () => {
  it('completes variables, fields, modules and template context', () => {
    const { ws, item, main, page, union } = setup();
    const variables = atLineEnd(ws, main, '  $', 0);
    expect(variables.map((c) => c.label)).toEqual(
      expect.arrayContaining(['aParam', 'lItem', 'lLocal', 'self', 'baseField']),
    );
    expect(variables.find((c) => c.label === 'lLocal')?.kind).toBe(CompletionItemKind.Variable);

    const foreachVars = atLineEnd(ws, main, '    $k', 0);
    expect(foreachVars.map((c) => c.label)).toEqual(
      expect.arrayContaining(['k', 'v', 'lItem', 'aParam']),
    );

    const itemFields = endOf(ws, item, '$self.');
    expect(itemFields.map((c) => c.label)).toEqual(
      expect.arrayContaining(['name', 'baseField', 'label', 'mod']),
    );
    expect(itemFields.find((c) => c.label === 'label')?.kind).toBe(CompletionItemKind.Property);
    expect(itemFields.find((c) => c.label === 'mod')?.kind).toBe(CompletionItemKind.Module);

    const localFields = atLineEnd(ws, main, '  $lItem.', 0);
    expect(localFields.map((c) => c.label)).toEqual(
      expect.arrayContaining(['name', 'baseField', 'mod']),
    );
    expect(localFields.find((c) => c.label === 'mod')?.kind).toBe(CompletionItemKind.Module);
    const dollarDotFields = atLineEnd(ws, main, '  $.', 0);
    expect(dollarDotFields.map((c) => c.label)).toEqual(
      expect.arrayContaining(['baseField', 'label']),
    );
    expect(atLineEnd(ws, main, '  ^process{$self.}', -1)).toEqual([]);

    const context = atLineEnd(ws, page, '  $tit', 0);
    expect(context.map((c) => c.label)).toEqual(expect.arrayContaining(['title', 'count']));
    expect(context.find((c) => c.label === 'title')?.detail).toContain('контекстная');
    const templateMethods = atLineEnd(ws, page, '  ^page', 0);
    expect(templateMethods.map((c) => c.label)).toContain('pageMethod');
    const renderHashContext = atLineEnd(ws, page, '  ^render[views/page.pt][$ti]', -1);
    expect(renderHashContext.map((c) => c.label)).not.toContain('title');

    const unknownFields = atLineEnd(ws, main, '  $unknown.', 0);
    expect(unknownFields).toEqual([]);

    const unionFields = atLineEnd(ws, union, '  $self.any.', 0);
    const unionFieldLabels = unionFields.map((c) => c.label);
    expect(unionFieldLabels).toEqual(
      expect.arrayContaining(['name', 'baseField']),
    );
    expect(new Set(unionFieldLabels).size).toBe(unionFieldLabels.length);
    const unionMethods = atLineEnd(ws, union, '  ^self.any.', 0);
    const unionMethodLabels = unionMethods.map((c) => c.label);
    expect(unionMethodLabels).toEqual(
      expect.arrayContaining(['itemMethod', 'baseMethod']),
    );
    expect(new Set(unionMethodLabels).size).toBe(unionMethodLabels.length);
    expect(atLineEnd(ws, union, '  $self.ghostField.', 0)).toEqual([]);
  });

  it('completes methods for ^, receivers, static and constructor calls, and MAIN operators', () => {
    const { ws, main, mainOps } = setup();
    const selfMethods = atLineEnd(ws, main, '  ^self.', 0);
    expect(selfMethods.map((c) => c.label)).toEqual(
      expect.arrayContaining(['run', 'baseMethod']),
    );
    expect(selfMethods.map((c) => c.label)).not.toContain('GET_label');

    const receiverMethods = atLineEnd(ws, main, '  ^lItem.', 0);
    expect(receiverMethods.map((c) => c.label)).toEqual(
      expect.arrayContaining(['itemMethod', 'baseMethod', 'mixinMethod']),
    );
    const itemMethod = receiverMethods.find((c) => c.label === 'itemMethod');
    expect(itemMethod?.kind).toBe(CompletionItemKind.Method);
    expect(itemMethod?.detail).toBe('@itemMethod[aParam]');
    expect(itemMethod?.documentation).toContain('Item method docs');

    const moduleMethods = atLineEnd(ws, main, '  ^lItem.mod.', 0);
    expect(moduleMethods.map((c) => c.label)).toContain('moduleMethod');

    const unknown = atLineEnd(ws, main, '  ^unknown.', 0);
    expect(unknown).toEqual([]);

    const staticMethods = atLineEnd(ws, main, '  ^Item:', 0);
    expect(staticMethods.map((c) => c.label)).toContain('build');
    expect(staticMethods.map((c) => c.label)).not.toContain('itemMethod');

    const constructors = atLineEnd(ws, main, '  ^Item::', 0);
    expect(constructors.map((c) => c.label)).toContain('create');

    const mainOperators = atLineEnd(ws, mainOps, '  ^', 0);
    expect(mainOperators.map((c) => c.label)).toEqual(
      expect.arrayContaining(['if', 'use', 'eval']),
    );
    const ifItem = mainOperators.find((c) => c.label === 'if');
    expect(ifItem?.detail).toContain('^if(condition){then}{else}');

    const catalogItem = endOf(ws, mainOps, '  ^if');
    const catalogIf = catalogItem.find((c) => c.label === 'if');
    expect(catalogIf?.detail).toBe('^if(condition){then}{else}');
    expect(catalogIf?.documentation).toContain('unlimited number of additional conditions');

    const apusStatic = atLineEnd(ws, mainOps, '  ^apus/crypto:', 0);
    const aesEncrypt = apusStatic.find((c) => c.label === 'aesEncrypt');
    expect(aesEncrypt?.detail).toBe('^apus/crypto:aesEncrypt[data;secret[;options]]');
    expect(aesEncrypt?.documentation).toContain('encrypts string');

    const legacyStatic = atLineEnd(ws, mainOps, '  ^apus/legacy:', 0);
    const legacyFallback = legacyStatic.find((c) => c.label === 'pg-aes-encrypt');
    expect(legacyFallback?.detail).toContain('аргументы: 2');
    expect(legacyFallback?.documentation).toContain('Класс: apus/legacy');

    const fileStatic = atLineEnd(ws, mainOps, '  ^file:', 0);
    expect(fileStatic.map((c) => c.label)).toEqual(
      expect.arrayContaining(['md5', 'base64', 'crc32']),
    );
  });

  it('completes directives, template directives and filters comments and strings', () => {
    const { ws, item, main, page, htmlComment } = setup();
    const directives = atLineEnd(ws, main, '@', 0);
    expect(directives.map((c) => c.label)).toEqual(
      expect.arrayContaining(['CLASS', 'USE', 'BASE', 'OPTIONS']),
    );
    const templateDirectives = atLineEnd(ws, page, '#@', 0);
    expect(templateDirectives.map((c) => c.label)).toEqual(['base', 'import']);
    expect(atLineEnd(ws, htmlComment, '#@', 0)).toEqual([]);
    expect(atLineEnd(ws, page, '  #@', 0)).toEqual([]);
    expect(atLineEnd(ws, main, '  @', 0)).toEqual([]);

    const comment = atLineEnd(ws, main, '  # comment $', 0);
    expect(comment).toEqual([]);
    expect(atLineEnd(ws, main, '  # comment ^', 0)).toEqual([]);
    expect(atLineEnd(ws, main, '  # comment @', 0)).toEqual([]);
    const string = atLineEnd(ws, main, '  "$"', -1);
    expect(string).toEqual([]);
    expect(atLineEnd(ws, main, '  "# ^"', -2)).toEqual([]);
    expect(atLineEnd(ws, main, '  "# @"', -2)).toEqual([]);
    expect(atLineEnd(ws, page, '  "#@"', -2)).toEqual([]);

    const field = endOf(ws, item, '$self.');
    expect(field.length).toBeGreaterThan(0);
    const renderedField = atLineEnd(ws, main, '  ^render[views/page.pt][$.ti]', -1);
    expect(renderedField).toEqual([]);
    expect(atLineEnd(ws, main, '  ^include[views/page.pt][$.ti]', -1)).toEqual([]);
    expect(atLineEnd(ws, main, '  ^self.router.assign[path.tpl;$.ti]', -1)).toEqual([]);
  });

  it('completes shorthand $. chains like $self chains with parser name modes', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(dir, 'another.p', '@CLASS\nAnother\n@OPTIONS\nlocals\n@deep[]\n  $result[ok]\n');
    write(
      dir,
      'other.p',
      [
        '@USE',
        'another.p',
        '@CLASS',
        'Other',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  $self.a[^Another::create[]]',
        '  $self.3[^Another::create[]]',
        '  $self.foo-bar[^Another::create[]]',
        '  $self.café[^Another::create[]]',
        '@om[]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const main = write(
      dir,
      'main.p',
      [
        '@USE',
        'other.p',
        '@CLASS',
        'Main',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  $self.child[^Other::create[]]',
        '  $self.layout[^Other::create[]]',
        '  $self.foo-bar[^Other::create[]]',
        '  $self.café[^Other::create[]]',
        '  $self.hashValue[^hash::create[]]',
        '  $self.count[1]',
        '@consume[aValue;aOptions]',
        '## aOptions.mode — режим.',
        '  $result[$aOptions.mode]',
        '@run[]',
        '  $.child.',
        '  $self.child.',
        '  $.child.a.',
        '  $self.child.a.',
        '  $.child.ghost.',
        '  $self.child.ghost.',
        '  $.layout.3.',
        '  $self.layout.3.',
        '  $.hashValue.3.',
        '  $self.hashValue.3.',
        '  $.count.3.',
        '  $self.count.3.',
        '  $.foo-bar.',
        '  $self.foo-bar.',
        '  $.café.',
        '  $self.café.',
        '  ^self.consume($.foo-bar.)',
        '  $h[$.foo-bar.',
        '  ^self.consume($h[$.foo-bar.',
        '  $h[^self.consume($.foo-bar.',
        '  ^self.consume[1][$.]',
        '@CLASS',
        'Second',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  $self.child[^Another::create[]]',
        '@run[]',
        '$.child.',
        '',
      ].join('\n'),
    );
    const linesFile = write(
      dir,
      'lines.p',
      [
        '@USE',
        'other.p',
        '@CLASS',
        'Lines',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  $self.child[^Other::create[]]',
        '  $self.layout[^Other::create[]]',
        '  $self.foo-bar[^Other::create[]]',
        '@consume[aValue;aOptions]',
        '## aOptions.mode — режим.',
        '  $result[$aOptions.mode]',
        '@run[]',
        '  $h[$.',
        '  $.',
        '  ^self.consume[1][$.]',
        '  $.foo-bar.($key)',
        '  $self.foo-bar.($key)',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const text = fs.readFileSync(main, 'utf8');
    const uri = uriOf(main);
    const complete = (needle: string, occurrence = 0): string[] => {
      let index = -1;
      for (let i = 0; i <= occurrence; i++) {
        index = text.indexOf(needle, index + 1);
        if (index < 0) throw new Error(`needle not found: ${needle}`);
      }
      return getCompletions(
        ws,
        uri,
        offsetToPosition(text, index + needle.length),
      ).map((item) => item.label);
    };

    expect(complete('  $.child.')).toEqual(complete('  $self.child.'));
    expect(complete('  $.child.')).toEqual(expect.arrayContaining(['3', 'a', 'om']));
    expect(complete('  $.child.a.')).toEqual(complete('  $self.child.a.'));
    expect(complete('  $.child.a.')).toEqual(expect.arrayContaining(['deep']));
    expect(complete('  $.child.ghost.')).toEqual([]);
    expect(complete('  $self.child.ghost.')).toEqual([]);
    expect(complete('  $.layout.3.')).toEqual(complete('  $self.layout.3.'));
    expect(complete('  $.layout.3.')).toEqual(expect.arrayContaining(['deep']));
    expect(complete('  $.hashValue.3.')).toEqual(complete('  $self.hashValue.3.'));
    expect(complete('  $.hashValue.3.')).toEqual([]);
    expect(complete('  $.count.3.')).toEqual(complete('  $self.count.3.'));
    expect(complete('  $.count.3.')).toEqual([]);
    expect(complete('  $.foo-bar.')).toEqual(complete('  $self.foo-bar.'));
    expect(complete('  $.foo-bar.')).toEqual(expect.arrayContaining(['om']));
    expect(complete('  $.café.')).toEqual(complete('  $self.café.'));
    expect(complete('  $.café.')).toEqual(expect.arrayContaining(['om']));
    expect(complete('  ^self.consume($.foo-bar.')).toEqual([]);
    expect(complete('  $h[$.foo-bar.')).toEqual(complete('  $self.foo-bar.'));
    expect(complete('  ^self.consume($h[$.foo-bar.')).toEqual(
      complete('  $self.foo-bar.'),
    );
    expect(complete('  $h[^self.consume($.foo-bar.')).toEqual([]);
    expect(complete('  ^self.consume[1][$.')).toEqual(expect.arrayContaining(['mode']));
    const lineText = fs.readFileSync(linesFile, 'utf8');
    const lineEnd = (line: string): string[] => {
      const marker = `\n${line}\n`;
      const start = lineText.indexOf(marker);
      if (start < 0) throw new Error(`line not found: ${line}`);
      return getCompletions(
        ws,
        uriOf(linesFile),
        offsetToPosition(lineText, start + 1 + line.length),
      ).map((item) => item.label);
    };
    expect(lineEnd('  $h[$.')).toEqual(expect.arrayContaining(['child', 'layout']));
    expect(lineEnd('  $.')).toEqual(expect.arrayContaining(['child', 'layout']));
    expect(complete('\n$.child.')).toEqual(['deep']);
    const beforeOpen = (line: string, prefix: string): string[] => {
      const index = lineText.indexOf(`\n${line}\n`);
      if (index < 0) throw new Error(`line not found: ${line}`);
      return getCompletions(
        ws,
        uriOf(linesFile),
        offsetToPosition(lineText, index + 1 + prefix.length),
      ).map((item) => item.label);
    };
    const otherMembers = complete('  $self.foo-bar.');
    expect(beforeOpen('  $.foo-bar.($key)', '  $.foo-bar.')).toEqual(otherMembers);
    expect(beforeOpen('  $self.foo-bar.($key)', '  $self.foo-bar.')).toEqual(
      otherMembers,
    );
    const project = ws.getProjects()[0]!;
    const resolveSpy = vi.spyOn(project, 'resolveVariablePropertySegment');
    try {
      expect(complete('  $.child.a.')).toEqual(expect.arrayContaining(['deep']));
      const lineStart = text.indexOf('  $.child.a.');
      const occurrence = resolveSpy.mock.calls
        .map((call) => call[1] as { rawName: string; range: { start: number } })
        .find((candidate) => candidate.rawName === 'self' && candidate.range.start === lineStart + 2);
      expect(occurrence).toBeDefined();
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it('completes PF2 core chains and methods from the model fixture', async () => {
    const fixture = path.resolve(__dirname, '..', 'fixtures', 'navigation', 'f20');
    const cfg = tmpDir();
    const loaded = validateCatalog({ projectRoots: [fixture], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([fixture], loaded.snapshot);
    const accounts = path.join(fixture, 'models', 'profile', 'accounts.p');
    const text = fs.readFileSync(accounts, 'utf8');
    const needle = '$aOptions.core.';
    const items = getCompletions(
      ws,
      uriOf(accounts),
      offsetToPosition(text, text.indexOf(needle) + needle.length),
    );
    expect(items.map((c) => c.label)).toEqual(
      expect.arrayContaining(['tables', 'accounts', 'mc']),
    );
    const updated = `${text}\n@chainCheck[]\n  ^self.core.\n`;
    await ws.updateOpenDocumentAsync(
      uriOf(accounts),
      updated,
      parse(updated, { file: accounts }),
    );
    const methodNeedle = '  ^self.core.';
    const methodItems = getCompletions(
      ws,
      uriOf(accounts),
      offsetToPosition(updated, updated.indexOf(methodNeedle) + methodNeedle.length),
    );
    expect(methodItems.map((c) => c.label)).toContain('setupTables');
  });

  it('completes core chains through constructor options of a pfModelChainMixin consumer', async () => {
    const fixture = path.resolve(__dirname, '..', 'fixtures', 'navigation', 'f35');
    const cfg = tmpDir();
    const loaded = validateCatalog({ projectRoots: [fixture], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([fixture], loaded.snapshot);
    const command = path.join(fixture, 'commands', 'report.p');
    const text = fs.readFileSync(command, 'utf8');
    const updated = `${text}\n@chainCheck[]\n  ^self.core.\n  ^core.\n  $lX[$core.];\n  $lY[$self.core.];\n`;
    await ws.updateOpenDocumentAsync(
      uriOf(command),
      updated,
      parse(updated, { file: command }),
    );
    const complete = (needle: string) =>
      getCompletions(
        ws,
        uriOf(command),
        offsetToPosition(updated, updated.indexOf(needle) + needle.length),
      ).map((c) => c.label);
    expect(complete('  ^self.core.')).toEqual(expect.arrayContaining(['ping']));
    expect(complete('  ^core.')).toEqual(expect.arrayContaining(['ping']));
    expect(complete('  $lX[$core.')).toEqual(
      expect.arrayContaining(['reportService', 'items']),
    );
    expect(complete('  $lY[$self.core.')).toEqual(
      expect.arrayContaining(['reportService', 'items']),
    );
  });

  it('completes methods of a field initialized by a constructor inside a condition', async () => {
    const fixture = path.resolve(__dirname, '..', 'fixtures', 'navigation', 'f37');
    const cfg = tmpDir();
    const loaded = validateCatalog({ projectRoots: [fixture], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([fixture], loaded.snapshot);
    const demo = path.join(fixture, 'models', 'demo.p');
    const text = fs.readFileSync(demo, 'utf8');
    const updated = `${text}\n@complete[]\n  ^self.worker.\n  $self.worker.\n  ^worker.\n  $self.stamp.\n`;
    await ws.updateOpenDocumentAsync(
      uriOf(demo),
      updated,
      parse(updated, { file: demo }),
    );
    const complete = (needle: string) =>
      getCompletions(
        ws,
        uriOf(demo),
        offsetToPosition(updated, updated.indexOf(needle) + needle.length),
      ).map((item) => item.label);
    expect(complete('  ^self.worker.')).toEqual(
      expect.arrayContaining(['work', 'baseRun']),
    );
    expect(complete('  $self.worker.')).toEqual(
      expect.arrayContaining(['work', 'baseRun']),
    );
    expect(complete('  ^worker.')).toEqual(expect.arrayContaining(['work', 'baseRun']));
    expect(complete('  $self.stamp.')).toEqual(
      expect.arrayContaining(['iso-string', 'sql-string']),
    );
  });

  it('completes variables in empty call arguments with dollar insertion', () => {
    const { ws, callArgs, page } = setup();
    const callText = fs.readFileSync(callArgs, 'utf8');
    const parsedCallArgs = parse(callText, { file: callArgs });
    expect(parsedCallArgs.errors.map((error) => error.code)).toEqual([
      'empty-call-argument',
      'empty-call-argument',
      'missing-call-arguments',
      'missing-call-arguments',
    ]);
    const expectVariables = (items: ReturnType<typeof getCompletions>) => {
      const labels = items.map((item) => item.label);
      expect(labels).toEqual(
        expect.arrayContaining(['aParam', 'lLocal', 'self', 'baseField']),
      );
      expect(items.find((item) => item.label === 'lLocal')?.insertText).toBe('$lLocal');
      expect(items.find((item) => item.label === 'self')?.insertText).toBe('$self');
      expect(items.find((item) => item.label === 'baseField')?.insertText).toBe('$baseField');
      expect(items.find((item) => item.label === 'aParam')?.detail).toBe('параметр');
      expect(items.find((item) => item.label === 'lLocal')?.kind).toBe(CompletionItemKind.Variable);
      expect(items.find((item) => item.label === 'baseField')?.kind).toBe(CompletionItemKind.Field);
      return items;
    };

    expectVariables(atLineEnd(ws, callArgs, '  ^self.consume[]', -1));
    expectVariables(atLineEnd(ws, callArgs, '  ^self.consume[ ]', -1));
    expectVariables(atLineEnd(ws, callArgs, '  ^self.consume[first;]', -1));
    expectVariables(atLineEnd(ws, callArgs, '  ^self.consume[first;second]', -7));
    expectVariables(atLineEnd(ws, callArgs, '  ^self.consume()', -1));
    expectVariables(atLineEnd(ws, callArgs, '  ^self.consume(first;)', -1));
    expectVariables(atLineEnd(ws, callArgs, '  ^self.consume(first;second)', -7));
    expectVariables(atLineEnd(ws, callArgs, '  ^self.consume[^self.consume[]]', -2));
    expectVariables(atLineEnd(ws, callArgs, '  ^Item::create[]', -1));
    const foreach = atLineEnd(ws, callArgs, '    ^self.consume[]', -1);
    expect(foreach.map((item) => item.label)).toEqual(expect.arrayContaining(['k', 'v']));
    expect(foreach.find((item) => item.label === 'k')?.insertText).toBe('$k');

    const template = atLineEnd(ws, page, '  ^page[]', -1);
    expect(template.map((item) => item.label)).toEqual(
      expect.arrayContaining(['title', 'count']),
    );
    expect(template.find((item) => item.label === 'title')?.insertText).toBe('$title');

    const optionEmpty = atLineEnd(ws, callArgs, '  ^self.consume[first][]', -1);
    expect(optionEmpty.map((item) => item.label)).toEqual(
      expect.arrayContaining(['lLocal', 'self']),
    );
    expect(optionEmpty.map((item) => item.label)).not.toContain('mode');
    const optionDot = atLineEnd(ws, callArgs, '  ^self.consume[first][$.]', -1);
    expect(optionDot.map((item) => item.label)).toContain('mode');
    const optionReceiver = atLineEnd(ws, callArgs, '  ^self.consume[1][$aOptions.]', -1);
    expect(optionReceiver.map((item) => item.label)).toContain('mode');

    const typedDollar = atLineEnd(ws, callArgs, '  ^self.consume[$lLo]', -1);
    expect(typedDollar.map((item) => item.label)).toContain('lLocal');
    expect(typedDollar.find((item) => item.label === 'lLocal')?.insertText).toBeUndefined();

    const typedCaret = atLineEnd(ws, callArgs, '  ^self.consume[^self.]', -1);
    expect(typedCaret.map((item) => item.label)).toEqual(
      expect.arrayContaining(['consume', 'run', 'baseMethod']),
    );
    expect(typedCaret.find((item) => item.label === 'consume')?.insertText).toBeUndefined();
    const caretReceiver = atLineEnd(ws, callArgs, '  ^self.consume[first;^self.]', -1);
    expect(caretReceiver.map((item) => item.label)).toEqual(
      expect.arrayContaining(['consume', 'baseMethod']),
    );

    expect(atLineEnd(ws, callArgs, '  ^self.consume[lLo]', -1)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^self.consume[first;second]', -1)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^self.consume[first][$.mode[]]', -2)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^self.$lMethod[]', -1)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^self.[$lMethod][]', -1)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^self.$lObj.method[]', -1)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^render[views/page.pt][]', -1)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^include[views/page.pt][]', -1)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^self.router.assign[views/page.pt;]', -1)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^process{^self.consume[]}', -2)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^eval(^self.consume[])', -2)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^if(true){}', -1)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  # ^self.consume[]', 0)).toEqual([]);
    expect(atLineEnd(ws, callArgs, '  ^self.consume["hello"]', -2)).toEqual([]);

    const text = fs.readFileSync(callArgs, 'utf8');
    const offset = text.indexOf('  ^self.consume[]\n') + '  ^self.consume['.length;
    expect(
      getCompletions(ws, uriOf(callArgs), offsetToPosition(text, offset), () => true),
    ).toEqual([]);
  });

  it('invalidates template completion caches after document edits', async () => {
    const { ws, page } = setup();
    const text = fs.readFileSync(page, 'utf8');
    const updated = text
      .replace('@pageMethod[]', '@pageMethod[]\n@extraMethod[]\n  $result[ok]')
      .replace('  $title', '  $title\n  $extra\n  $lNew[1]\n  ^lList.foreach[fk;fv]{\n    $fk\n  }');
    await ws.updateOpenDocumentAsync(
      uriOf(page),
      updated,
      parse(updated, { file: page }),
    );
    const textAfter = fs.readFileSync(page, 'utf8');
    expect(textAfter).toBe(text);
    const methodNeedle = '  ^page';
    const methods = getCompletions(
      ws,
      uriOf(page),
      offsetToPosition(updated, updated.indexOf(methodNeedle) + methodNeedle.length),
    );
    expect(methods.map((c) => c.label)).toContain('extraMethod');
    const contextNeedle = '  $tit';
    const context = getCompletions(
      ws,
      uriOf(page),
      offsetToPosition(updated, updated.indexOf(contextNeedle) + contextNeedle.length),
    );
    expect(context.map((c) => c.label)).toEqual(expect.arrayContaining(['extra', 'lNew']));
    const foreachAfterEdit = atTextLineEnd(ws, page, updated, '    $fk', 0);
    expect(foreachAfterEdit.map((c) => c.label)).toEqual(
      expect.arrayContaining(['fk', 'fv']),
    );
  });
  it('allows template directives only outside script and style tag boundaries', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const cases: Array<[string, string, boolean]> = [
      ['script_boundary', '<script>\n</scripture>\n</script-x>\n#@\n', false],
      ['script_no_gt', '<script>\n</script\n#@\n', false],
      ['script_space', '<script>\n</script >\n#@\n', true],
      ['script_slash', '<script>\n</script/>\n#@\n', true],
      ['style_boundary', '<style>\n</styles>\n</style-x>\n#@\n', false],
      ['style_slash', '<style>\n</style/>\n#@\n', true],
      ['scripture_open', '<scripture>\n#@\n', true],
      ['script_dash_open', '<script-foo>\n#@\n', true],
      ['stylesheet_open', '<stylesheet>\n#@\n', true],
      ['style_dash_open', '<style-foo>\n#@\n', true],
    ];
    for (const [name, content] of cases) {
      write(dir, `views/${name}.pt`, content);
    }
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    for (const [name, content, allowed] of cases) {
      const file = path.join(dir, 'views', `${name}.pt`);
      const items = getCompletions(
        ws,
        pathToFileURL(file).href,
        offsetToPosition(content, content.indexOf('#@') + 2),
      );
      const labels = items.map((item) => item.label);
      if (allowed) {
        expect(labels, name).toEqual(expect.arrayContaining(['base', 'import']));
      } else {
        expect(labels, name).not.toContain('base');
        expect(labels, name).not.toContain('import');
      }
    }
  });
});
