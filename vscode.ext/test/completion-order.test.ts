import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pathToFileURL } from 'url';
import { offsetToPosition, parse } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import { CompletionItem, CompletionItemKind } from 'vscode-languageserver/node';
import { WorkspaceManager, getCompletions } from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-completion-order-'));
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

function uriOf(file: string): string {
  return pathToFileURL(fs.realpathSync(file)).href;
}

function completionAt(
  ws: WorkspaceManager,
  file: string,
  needle: string,
  endOffset = needle.length,
): CompletionItem[] {
  const text = fs.readFileSync(file, 'utf8');
  const index = text.indexOf(needle);
  if (index < 0) throw new Error(`needle not found: ${needle}`);
  return getCompletions(
    ws,
    uriOf(file),
    offsetToPosition(text, index + endOffset),
  );
}

function owner(item: CompletionItem): string | undefined {
  return item.labelDetails?.description;
}

function documentation(item: CompletionItem): string {
  if (!item.documentation) return '';
  return typeof item.documentation === 'string'
    ? item.documentation
    : item.documentation.value;
}

function byLabel(items: CompletionItem[], label: string): CompletionItem {
  const item = items.find((entry) => entry.label === label);
  if (!item) throw new Error(`completion item not found: ${label}`);
  return item;
}

function setupOrdering(): {
  dir: string;
  ws: WorkspaceManager;
  main: string;
  item: string;
  childTemplate: string;
} {
  const dir = tmpDir();
  const cfg = tmpDir();
  write(
    dir,
    'base.p',
    `@CLASS
OrderBase
@BASE
OrderGrandBase
@OPTIONS
locals

@create[]
  $self.baseField[1]
  ^self.addFields[$.ormField[]]

@baseMethod[]
  $result[ok]

@overriddenMethod[]
  $result[base]

@sharedMethod[]
  $result[base]

@static:baseStatic[]
  $result[ok]

@GET_label[]
  $result[label]

@GET_sharedProp[]
  $result[base]

@SET_sharedProp[aValue]
  $self.label[$aValue]

@CLASS
OrderGrandBase
@OPTIONS
locals

@overriddenMethod[]
  $result[grand]

@CLASS
OrderOther
@OPTIONS
locals

@create[]
  $self.itemMethod[1]

@otherMethod[]
  $result[ok]
`,
  );
  write(
    dir,
    'mixin.p',
    `@CLASS
pfChainMixin
@OPTIONS
locals

@mixinMethod[]
  $result[mixin]

@mixinOverridden[]
  $result[mixin]
`,
  );
  write(
    dir,
    'model_mixin.p',
    `@CLASS
pfModelChainMixin
@BASE
pfChainMixin

@modelMixinMethod[]
  $result[model]
`,
  );
  write(
    dir,
    'module.p',
    `@CLASS
OrderModule
@OPTIONS
locals

@moduleMethod[]
  $result[ok]
`,
  );
  const item = write(
    dir,
    'item.p',
    `@USE
base.p
@USE
mixin.p
@USE
model_mixin.p
@USE
module.p
@CLASS
OrderItem
@BASE
OrderBase
@OPTIONS
locals

@create[aName]
  ^pfModelChainMixin:mixin[$self]
  ^self.assignModule[mod;module.p@OrderModule]
  $self.name[$aName]

@itemMethod[aParam]
## Item method docs.
  $result[ok]

@mixinOverridden[]
  $result[own]

@overriddenMethod[]
  $result[own]

@GET_ownProp[]
  $result[own]

@static:build[]
  $result[ok]

@Alpha[]
  $result[ok]

@zeta[]
  $result[ok]

@_service[]
  $result[ok]

@complete[]
  $self.
`,
  );
  const main = write(
    dir,
    'main.p',
    `@USE
item.p
@CLASS
OrderMain
@BASE
OrderBase
@OPTIONS
locals

@run[aParam]
  $lItem[^OrderItem::create[one]]
  $lItem.
  ^lItem.
  ^OrderItem:
  ^OrderItem::
  ^self.
  ^void:

@first[]
  $self.any[^OrderItem::create[x]]

@second[]
  $self.any[^OrderOther::create[]]

@check[]
  $self.any.

@vars[]
  $lLocal[1]
  $
`,
  );
  const childTemplate = write(
    dir,
    'views/tchild.pt',
    `#@base ./tbase.pt
#@import ./timport.pt
#@import ./timport2.pt
#@
@childTpl[]
  $result[ok]

@sharedTpl[]
  $result[child]

@complete[]
  ^
`,
  );
  write(
    dir,
    'views/tbase.pt',
    `#@
@baseTpl[]
  $result[ok]

@sharedTpl[]
  $result[base]
`,
  );
  write(
    dir,
    'views/timport.pt',
    `#@
@importTpl[]
  $result[import]

@sharedTpl[]
  $result[import]
`,
  );
  write(
    dir,
    'views/timport2.pt',
    `#@
@import2Tpl[]
  $result[import2]

@sharedTpl[]
  $result[import2]
`,
  );
  const result = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(result.errors).toEqual([]);
  return {
    dir,
    ws: new WorkspaceManager([dir], result.snapshot),
    main,
    item,
    childTemplate,
  };
}

describe('completion ordering and owners', () => {
  it('orders project methods by owner depth and labels owners and overrides', () => {
    const { ws, main } = setupOrdering();
    const items = completionAt(ws, main, '  ^lItem.');
    const labels = items.map((entry) => entry.label);

    expect(labels.indexOf('Alpha')).toBeLessThan(labels.indexOf('create'));
    expect(labels.indexOf('itemMethod')).toBeLessThan(labels.indexOf('modelMixinMethod'));
    expect(labels.indexOf('modelMixinMethod')).toBeLessThan(labels.indexOf('mixinMethod'));
    expect(labels.indexOf('mixinMethod')).toBeLessThan(labels.indexOf('baseMethod'));
    expect(labels.indexOf('create')).toBeLessThan(labels.indexOf('itemMethod'));
    expect(labels.indexOf('itemMethod')).toBeLessThan(labels.indexOf('mixinOverridden'));
    expect(labels.indexOf('mixinOverridden')).toBeLessThan(labels.indexOf('overriddenMethod'));
    expect(labels.indexOf('zeta')).toBeLessThan(labels.indexOf('_service'));
    expect(labels.indexOf('_service')).toBeLessThan(labels.indexOf('mixinMethod'));

    expect(owner(byLabel(items, 'itemMethod'))).toBe('OrderItem');
    expect(documentation(byLabel(items, 'itemMethod'))).toContain('Item method docs.');
    expect(owner(byLabel(items, 'modelMixinMethod'))).toBe('pfModelChainMixin');
    expect(owner(byLabel(items, 'mixinMethod'))).toBe('pfChainMixin');
    expect(owner(byLabel(items, 'baseMethod'))).toBe('OrderBase');
    expect(owner(byLabel(items, 'overriddenMethod'))).toBe('OrderItem ← OrderBase');
    expect(owner(byLabel(items, 'mixinOverridden'))).toBe('OrderItem ← pfChainMixin');

    const overridden = byLabel(items, 'overriddenMethod');
    expect(overridden.detail).toBe('@overriddenMethod[]');
    expect(documentation(overridden)).toContain('Класс: OrderItem');
    expect(documentation(overridden)).toContain('Переопределяет: OrderBase');
    expect(overridden.sortText).toBeDefined();
  });

  it('orders fields and methods together and resolves field owners', () => {
    const { ws, item } = setupOrdering();
    const items = completionAt(ws, item, '  $self.');
    const labels = items.map((entry) => entry.label);

    expect(owner(byLabel(items, 'name'))).toBe('OrderItem');
    expect(owner(byLabel(items, 'mod'))).toBe('OrderItem');
    expect(owner(byLabel(items, 'ownProp'))).toBe('OrderItem');
    expect(owner(byLabel(items, 'baseField'))).toBe('OrderBase');
    expect(owner(byLabel(items, 'label'))).toBe('OrderBase');
    expect(owner(byLabel(items, 'ormField'))).toBe('OrderBase');
    expect(owner(byLabel(items, 'sharedProp'))).toBe('OrderBase');

    expect(byLabel(items, 'mod').detail).toBe('модуль: OrderModule');
    expect(byLabel(items, 'label').detail).toBe('свойство');
    expect(byLabel(items, 'baseField').detail).toBe('поле');
    expect(documentation(byLabel(items, 'baseField'))).toContain('Класс: OrderBase');
    expect(labels).not.toContain('GET_sharedProp');
    expect(labels).not.toContain('SET_sharedProp');

    expect(labels.indexOf('name')).toBeLessThan(labels.indexOf('baseField'));
    expect(labels.indexOf('baseField')).toBeLessThan(labels.indexOf('baseMethod'));
    expect(labels.indexOf('baseMethod')).toBeLessThan(labels.indexOf('label'));
    expect(labels.indexOf('label')).toBeLessThan(labels.indexOf('ormField'));
    expect(labels.indexOf('ormField')).toBeLessThan(labels.indexOf('sharedMethod'));
    expect(labels.indexOf('sharedMethod')).toBeLessThan(labels.indexOf('sharedProp'));
  });

  it('orders static, constructor and catalog methods by owner depth', () => {
    const { ws, main } = setupOrdering();
    const staticItems = completionAt(ws, main, '  ^OrderItem:');
    expect(owner(byLabel(staticItems, 'build'))).toBe('OrderItem');
    expect(owner(byLabel(staticItems, 'baseStatic'))).toBe('OrderBase');
    expect(staticItems.map((entry) => entry.label).indexOf('build')).toBeLessThan(
      staticItems.map((entry) => entry.label).indexOf('baseStatic'),
    );

    const constructors = completionAt(ws, main, '  ^OrderItem::');
    expect(owner(byLabel(constructors, 'create'))).toBe('OrderItem ← OrderBase');

    const catalogItems = completionAt(ws, main, '  ^void:');
    expect(owner(byLabel(catalogItems, 'sql'))).toBe('void ← string');
    expect(owner(byLabel(catalogItems, 'js-unescape'))).toBe('string');
    expect(catalogItems[0]?.label).toBe('sql');
    expect(documentation(byLabel(catalogItems, 'js-unescape'))).toContain('Класс: string');
  });

  it('keeps union receiver types deduplicated and variables before fields', () => {
    const { ws, main } = setupOrdering();
    const unionItems = completionAt(ws, main, '  $self.any.');
    const unionLabels = unionItems.map((entry) => entry.label);
    expect(unionLabels).toEqual(expect.arrayContaining(['itemMethod', 'baseMethod']));
    expect(new Set(unionLabels).size).toBe(unionLabels.length);
    expect(owner(byLabel(unionItems, 'itemMethod'))).toBe('OrderItem');
    expect(byLabel(unionItems, 'itemMethod').kind).toBe(CompletionItemKind.Method);
    expect(owner(byLabel(unionItems, 'baseMethod'))).toBe('OrderBase');
    expect(owner(byLabel(unionItems, 'otherMethod'))).toBe('OrderOther');
    expect(owner(byLabel(unionItems, 'name'))).toBe('OrderItem');
    expect(owner(byLabel(unionItems, 'baseField'))).toBe('OrderBase');
    expect(unionLabels.indexOf('itemMethod')).toBeLessThan(unionLabels.indexOf('baseMethod'));
    expect(unionLabels.indexOf('itemMethod')).toBeLessThan(unionLabels.indexOf('otherMethod'));
    expect(unionLabels.indexOf('name')).toBeLessThan(unionLabels.indexOf('baseField'));
    expect(unionLabels).not.toContain('GET_sharedProp');
    expect(unionLabels).not.toContain('SET_sharedProp');

    const inheritedItems = completionAt(ws, main, '  ^self.');
    expect(owner(byLabel(inheritedItems, 'overriddenMethod'))).toBe('OrderBase');
    expect(documentation(byLabel(inheritedItems, 'overriddenMethod'))).not.toContain(
      'Переопределяет',
    );

    const variables = completionAt(ws, main, '  $\n', 3);
    const variableLabels = variables.map((entry) => entry.label);
    expect(variableLabels.indexOf('lLocal')).toBeLessThan(variableLabels.indexOf('baseField'));
    expect(variableLabels.indexOf('self')).toBeLessThan(variableLabels.indexOf('baseField'));
  });

  it('labels template methods with file names and template overrides', () => {
    const { ws, childTemplate } = setupOrdering();
    const items = completionAt(ws, childTemplate, '  ^');
    const labels = items.map((entry) => entry.label);
    expect(owner(byLabel(items, 'childTpl'))).toBe('tchild.pt');
    expect(owner(byLabel(items, 'sharedTpl'))).toBe('tchild.pt ← timport2.pt');
    expect(owner(byLabel(items, 'importTpl'))).toBe('timport.pt');
    expect(owner(byLabel(items, 'import2Tpl'))).toBe('timport2.pt');
    expect(owner(byLabel(items, 'baseTpl'))).toBe('tbase.pt');
    expect(labels.indexOf('childTpl')).toBeLessThan(labels.indexOf('import2Tpl'));
    expect(labels.indexOf('import2Tpl')).toBeLessThan(labels.indexOf('importTpl'));
    expect(labels.indexOf('importTpl')).toBeLessThan(labels.indexOf('baseTpl'));
  });

  it('serves ordered completions without rescanning project files', () => {
    const { ws, main } = setupOrdering();
    const project = ws.getProjects()[0]!;
    const getFiles = vi.spyOn(project, 'getFiles');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    try {
      for (let pass = 0; pass < 2; pass++) {
        const items = completionAt(ws, main, '  ^lItem.');
        expect(owner(byLabel(items, 'itemMethod'))).toBe('OrderItem');
        expect(owner(byLabel(items, 'baseMethod'))).toBe('OrderBase');
      }
      expect(getFiles).not.toHaveBeenCalled();
      expect(getOrm).not.toHaveBeenCalled();
    } finally {
      getFiles.mockRestore();
      getOrm.mockRestore();
    }
  });

  it('updates cached template display names when template files are added and renamed', async () => {
    const { ws, dir } = setupOrdering();
    const added = path.join(dir, 'views', 'added.pt');
    fs.writeFileSync(added, '#@\n@addedTpl[]\n  $result[ok]\n\n@complete[]\n  ^\n');
    await ws.syncPathsFromDiskAsync([added]);
    expect(owner(byLabel(completionAt(ws, added, '  ^'), 'addedTpl'))).toBe('added.pt');

    const renamed = path.join(dir, 'views', 'renamed.pt');
    fs.renameSync(added, renamed);
    await ws.syncPathsFromDiskAsync([added, renamed]);
    expect(owner(byLabel(completionAt(ws, renamed, '  ^'), 'addedTpl'))).toBe('renamed.pt');
  });

  it('omits the owner label when a field owner cannot be resolved', () => {
    const { ws, item } = setupOrdering();
    const project = ws.getProjects()[0]!;
    const known = vi.spyOn(project, 'getKnownFieldNames').mockReturnValue(new Set(['ghost']));
    const direct = vi.spyOn(project, 'getDirectFieldNames').mockReturnValue(new Set());
    try {
      const items = completionAt(ws, item, '  $self.');
      const ghost = byLabel(items, 'ghost');
      expect(ghost.detail).toBe('поле');
      expect(ghost.labelDetails).toBeUndefined();
    } finally {
      known.mockRestore();
      direct.mockRestore();
    }
  });

  it('labels the template parser wrapper in the shared template fixture', async () => {
    const fixture = path.resolve(__dirname, '..', 'fixtures', 'navigation', 'f27');
    const cfg = tmpDir();
    const loaded = validateCatalog({ projectRoots: [fixture], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([fixture], loaded.snapshot);
    const child = path.join(fixture, 'views', 'child.pt');
    const text = fs.readFileSync(child, 'utf8');
    const updated = `${text}\n@completeTpl[]\n  ^\n`;
    await ws.updateOpenDocumentAsync(
      uriOf(child),
      updated,
      parse(updated, { file: child }),
    );
    const offset = updated.lastIndexOf('  ^') + 3;
    const items = getCompletions(ws, uriOf(child), offsetToPosition(updated, offset));
    expect(owner(byLabel(items, 'completeTpl'))).toBe('child.pt');
    expect(owner(byLabel(items, 'fromBase'))).toBe('base.pt');
    expect(owner(byLabel(items, 'shared'))).toBe('imp2.pt');
    expect(owner(byLabel(items, 'PFWrapMethod'))).toBe('обёртка шаблона');
  });
});
