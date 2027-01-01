import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'url';
import { CompletionItemKind } from 'vscode-languageserver/node';
import { offsetToPosition, parse } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import { WorkspaceManager, getCompletions, getHover } from '../packages/server/src';
import {
  resolveCallOptionModel,
  resolveLocalVariableHashKeys,
  resolveOptionSet,
  resolveOptionUsage,
} from '../packages/server/src/options';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-options-'));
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
  model: string;
  base: string;
  calls: string;
  multiB: string;
  renderOwner: string;
} {
  const dir = tmpDir();
  const cfg = tmpDir();
  const base = write(
    dir,
    'base_opt.p',
    [
      '@CLASS',
      'OptBase',
      '@OPTIONS',
      'locals',
      '',
      '@fromBase[aOptions]',
      '## aOptions.baseDoc — базовая опция.',
      '  $aOptions.baseRead',
      '  $aOptions.',
      '',
      '@overridden[aOptions]',
      '## aOptions.baseOverride — опция предка.',
      '  $result[ok]',
      '',
    ].join('\n'),
  );
  const model = write(
    dir,
    'model.p',
    [
      '@USE',
      'base_opt.p',
      '@CLASS',
      'OptModel',
      '@BASE',
      'OptBase',
      '@OPTIONS',
      'locals',
      '',
      '@create[aOptions]',
      '## aOptions.created — опция конструктора.',
      '  $result[ok]',
      '',
      '@run[aName;aOptions;lOther]',
      '## aOptions.limit(10) — лимит строк.',
      '## aOptions.where{SQL} — дополнительное условие.',
      '  $aOptions.docRead',
      '  ^if(^aOptions.contains[containedKey]){}',
      '  ^aOptions.contains[otherKey]',
      '  ^aOptions.callRead',
      '  $lOpts[$aOptions]',
      '  $lOpts[$.copyKey(1)]',
      '  $lCopy[^hash::create[$aOptions]]',
      '  $lCopy[$.createKey(2)]',
      '  $lUnion[^hash::union[$aOptions;$.unionKey[3]]]',
      '  $lAdd[^hash::add[$aOptions;$.addKey[4]]]',
      '  $lDot[^hash.union[$aOptions;$.dotKey[5]]]',
      '  ^self.target[$aOptions]',
      '  ^OptHelper:consume[$aOptions]',
      '  ^if(true){ $aOptions.branchA }{$aOptions.branchB }',
      '  ^self.overridden[$aOptions]',
      '  $result[ok]',
      '',
      '@target[pTarget]',
      '## pTarget.targetDoc — опция цели.',
      '  $pTarget.targetRead',
      '',
      '@overridden[aOptions]',
      '## aOptions.overrideDoc — опция перекрытия.',
      '  $aOptions.overrideRead',
      '',
      '@sql[aSQLOptions]',
      '## aSQLOptions.sqlKey — SQL-опция.',
      '  $aSQLOptions.',
      '  ^aSQLOptions.',
      '  $result[ok]',
      '',
      '@suffix[lLocalOptions]',
      '  $lLocalOptions.suffixRead',
      '  $lLocalOptions.',
      '',
      '@docParam[pCustom]',
      '## pCustom.customDoc — документированный параметр.',
      '  $pCustom.customRead',
      '  $pCustom.',
      '  $result[ok]',
      '',
      '@two[a;bOptions]',
      '## bOptions.secondParam — опция второго аргумента.',
      '  $result[ok]',
      '',
      '@opened[aOptions]',
      '## aOptions.knownOpen — известная опция.',
      '  $self._saved[$aOptions]',
      '  $result[ok]',
      '',
      '@openedEmpty[aOptions]',
      '  $self._saved[$aOptions]',
      '  $aOptions.',
      '  $result[ok]',
      '',
      '@foreachOpen[aOptions]',
      '  ^foreach[$aOptions;k;v]{$v}',
      '  $result[ok]',
      '',
      '@dynamicKey[aOptions]',
      '  $key[keyName]',
      '  $aOptions[$key]',
      '  $result[ok]',
      '',
      '@unknownTransfer[aOptions]',
      '  ^unknown:call[$aOptions]',
      '  $result[ok]',
      '',
      '@nestedOpen[aOptions]',
      '  ^unknown[^hash::union[$aOptions;$.x]]',
      '  $result[ok]',
      '',
      '@cycleA[aOptions]',
      '## aOptions.cycleAKey — цикл A.',
      '  ^self.cycleB[$aOptions]',
      '  $result[ok]',
      '',
      '@cycleB[aOptions]',
      '## aOptions.cycleBKey — цикл B.',
      '  ^self.cycleA[$aOptions]',
      '  $result[ok]',
      '',
      '@render[pathText;aOptions]',
      '## aOptions.renderKey — опция render.',
      '  $result[ok]',
      '',
      '@methodCalls[aOptions]',
      '  ^if(^aOptions.boolKey.bool(false)){',
      '    $lAlias[$aOptions]',
      '    ^aOptions.intKey.int(1)',
      '    ^aOptions.upperKey.upper[]',
      '    ^aOptions.foreachKey.foreach[k;v]{$v}',
      '    ^aOptions.addKey.add[$aOptions.addKey]',
      '    ^aOptions.chainKey.deep.tables.get[]',
      '    ^aOptions.containsKey.contains[$k]',
      '    ^if(^lAlias.aliasKey.bool(false)){}',
      '  }',
      '  $result[ok]',
      '',
    ].join('\n'),
  );
  write(
    dir,
    'helper.p',
    [
      '@CLASS',
      'OptHelper',
      '@OPTIONS',
      'locals',
      '',
      '@static:consume[aOptions]',
      '## aOptions.helperDoc — опция помощника.',
      '  $aOptions.helperRead',
      '  $result[ok]',
      '',
    ].join('\n'),
  );
  write(
    dir,
    'multi_a.p',
    [
      '@CLASS',
      'OptMulti',
      '@OPTIONS',
      'partial',
      '',
      '@pick[aOptions]',
      '## aOptions.fromPartA — часть A.',
      '  $aOptions.partARead',
      '  $result[ok]',
      '',
      '@pickOpenBody[aOptions]',
      '## aOptions.siblingClosed — общая опция части A.',
      '  $result[ok]',
      '',
    ].join('\n'),
  );
  const multiB = write(
    dir,
    'multi_b.p',
    [
      '@CLASS',
      'OptMulti',
      '@OPTIONS',
      'partial',
      '',
      '@pick[aOptions]',
      '## aOptions.fromPartB — часть B.',
      '  $aOptions.partBRead',
      '  $result[ok]',
      '',
      '@pickOpenBody[aOptions]',
      '  $self._bOpen[$aOptions]',
      '  $result[ok]',
      '',
      '@pickOpen[aOptions]',
      '## aOptions.closedPart — закрытая часть.',
      '  $aOptions.',
      '  $result[ok]',
      '',
      '@openPart[aOptions]',
      '  $self._unknown[$aOptions]',
      '  $result[ok]',
      '',
    ].join('\n'),
  );
  const renderOwner = write(
    dir,
    'render_owner.p',
    [
      '@CLASS',
      'RenderOwner',
      '@OPTIONS',
      'locals',
      '',
      '@render[pathText;aOptions]',
      '## aOptions.ownerRenderKey — опция своего render.',
      '  $result[ok]',
      '',
    ].join('\n'),
  );
  const calls = write(
    dir,
    'calls.p',
    [
      '@CLASS',
      'OptionCalls',
      '@OPTIONS',
      'locals',
      '',
      '@run[]',
      '  $m[^OptModel::create[]]',
      '  ^OptModel:run[aName;$.]',
      '  ^OptModel:run[aName;$.li]',
      '  ^m.run[aName;$.]',
      '  ^OptBase:fromBase[$.]',
      '  ^OptModel:sql[$.]',
      '  ^OptModel:suffix[$.]',
      '  ^OptModel:docParam[$.]',
      '  ^OptModel:two[first;$.]',
      '  ^OptModel:two[first][$.]',
      '  ^OptModel:two[$.]',
      '  ^OptModel:opened[$.]',
      '  ^OptModel:openedEmpty[$.]',
      '  ^OptModel:foreachOpen[$.]',
      '  ^OptModel:dynamicKey[$.]',
      '  ^OptModel:unknownTransfer[$.]',
      '  ^OptModel:nestedOpen[$.]',
      '  ^OptMulti:pick[$.]',
      '  ^OptMulti:pickOpen[$.]',
      '  ^OptMulti:pickOpenBody[$.]',
      '  ^OptMulti:openPart[$.]',
      '  ^OptModel:cycleA[$.]',
      '  ^OptModel:cycleB[$.]',
      '  ^json:parse[$s;$.]',
      '  ^void:sql{select 1}{$.]',
      '  ^json:parse[$s;$.depth[$.]]',
      '  ^apus/crypto:aesDecrypt[data;secret;$.]',
      '  ^string.base64[$.]',
      '  ^unknown:method[$.]',
      '  ^render[views/page.pt;$.]',
      '  ^render[views/page.pt][$.]',
      '  ^include[views/page.pt;$.]',
      '  ^self.router.assign[path.tpl;$.]',
      '  ^RenderOwner:render[path;$.]',
      '  ^OptModel:methodCalls[$.]',
      '  $result[ok]',
      '',
    ].join('\n'),
  );
  const result = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(result.errors).toEqual([]);
  return {
    dir,
    ws: new WorkspaceManager([dir], result.snapshot),
    model,
    base,
    calls,
    multiB,
    renderOwner,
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

function labels(items: Array<{ label: string }>): string[] {
  return items.map((item) => item.label).sort();
}

describe('option completion', () => {
  it('collects option model from docs, reads, aliases, copies, union/add, recursion and branches', () => {
    const { ws, model, base, calls } = setup();

    const callItems = endOf(ws, calls, '^OptModel:run[aName;$.');
    expect(labels(callItems)).toEqual(
      [
        'addKey',
        'baseOverride',
        'branchA',
        'branchB',
        'callRead',
        'containedKey',
        'copyKey',
        'createKey',
        'docRead',
        'dotKey',
        'helperDoc',
        'helperRead',
        'limit',
        'otherKey',
        'overrideDoc',
        'overrideRead',
        'targetDoc',
        'targetRead',
        'unionKey',
        'where',
      ].sort(),
    );
    const limit = callItems.find((item) => item.label === 'limit');
    expect(limit?.kind).toBe(CompletionItemKind.Property);
    expect(limit?.detail).toBe('лимит строк.');
    expect(limit?.documentation).toContain('По умолчанию: 10');
    expect(limit?.insertText).toBeUndefined();
    const where = callItems.find((item) => item.label === 'where');
    expect(where?.detail).toBe('дополнительное условие.');

    const receiverCallItems = endOf(ws, calls, '^m.run[aName;$.');
    expect(labels(receiverCallItems)).toEqual(labels(callItems));

    const bodyItems = endOf(ws, model, '$aOptions.', 0);
    expect(labels(bodyItems)).toEqual(labels(callItems));
    const caretBodyItems = endOf(ws, model, '^aOptions.');
    expect(labels(caretBodyItems)).toEqual(labels(callItems));

    const baseCallItems = endOf(ws, calls, '^OptBase:fromBase[$.');
    expect(labels(baseCallItems)).toEqual(['baseDoc', 'baseRead']);
    expect(endOf(ws, base, '$aOptions.')[0]?.label).toBe('baseDoc');
  });

  it('supports option parameter names, indices and all body prefixes', () => {
    const { ws, model, calls } = setup();

    const sqlItems = endOf(ws, calls, '^OptModel:sql[$.');
    expect(labels(sqlItems)).toEqual(['sqlKey']);
    const sqlBody = endOf(ws, model, '$aSQLOptions.');
    expect(labels(sqlBody)).toEqual(['sqlKey']);
    const sqlCaret = endOf(ws, model, '^aSQLOptions.');
    expect(labels(sqlCaret)).toEqual(['sqlKey']);

    const suffixBody = endOf(ws, model, '$lLocalOptions.');
    expect(labels(suffixBody)).toEqual(['suffixRead']);
    const suffixCall = endOf(ws, calls, '^OptModel:suffix[$.');
    expect(labels(suffixCall)).toEqual(['suffixRead']);

    const docParamCall = endOf(ws, calls, '^OptModel:docParam[$.');
    expect(labels(docParamCall)).toEqual(['customDoc', 'customRead']);
    const docParamBody = endOf(ws, model, '$pCustom.', 0);
    expect(labels(docParamBody)).toEqual(['customDoc', 'customRead']);

    const secondArgCall = endOf(ws, calls, '^OptModel:two[first;$.');
    expect(labels(secondArgCall)).toEqual(['secondParam']);
    const secondArgGroups = endOf(ws, calls, '^OptModel:two[first][$.');
    expect(labels(secondArgGroups)).toEqual(['secondParam']);
    const firstArgCall = endOf(ws, calls, '^OptModel:two[$.');
    expect(firstArgCall).toEqual([]);
  });

  it('collects options read through method calls on option values and aliases', () => {
    const { ws, calls } = setup();
    expect(labels(endOf(ws, calls, '^OptModel:methodCalls[$.'))).toEqual(
      [
        'addKey',
        'aliasKey',
        'boolKey',
        'chainKey',
        'containsKey',
        'foreachKey',
        'intKey',
        'upperKey',
      ].sort(),
    );
  });

  it('keeps known keys in open sets and returns nothing when nothing is known', () => {
    const { ws, model, calls } = setup();
    expect(labels(endOf(ws, calls, '^OptModel:opened[$.'))).toEqual(['knownOpen']);
    expect(endOf(ws, calls, '^OptModel:openedEmpty[$.')).toEqual([]);
    expect(endOf(ws, calls, '^OptModel:foreachOpen[$.')).toEqual([]);
    expect(endOf(ws, calls, '^OptModel:dynamicKey[$.')).toEqual([]);
    expect(endOf(ws, calls, '^OptModel:unknownTransfer[$.')).toEqual([]);
    expect(endOf(ws, calls, '^OptModel:nestedOpen[$.')).toEqual([]);
    expect(endOf(ws, model, '$aOptions.', 4)).toEqual([]);
  });

  it('merges partial declarations and stops recursive transfers on cycles', () => {
    const { ws, model, calls, multiB } = setup();
    const partialLabels = ['fromPartA', 'fromPartB', 'partARead', 'partBRead'].sort();
    const partialCall = endOf(ws, calls, '^OptMulti:pick[$.');
    expect(labels(partialCall)).toEqual(partialLabels);
    expect(labels(endOf(ws, multiB, '$aOptions.', 0))).toEqual(partialLabels);
    expect(labels(endOf(ws, calls, '^OptMulti:pickOpenBody[$.', 0))).toEqual([
      'siblingClosed',
    ]);
    const { project, file } = ws.locate(uriOf(multiB));
    const pickOpenBody = file!.parse.symbols.methods.find(
      (method) => method.name === 'pickOpenBody',
    )!;
    const siblingModel = resolveOptionSet(project!, { file: file!, method: pickOpenBody }, 0);
    expect(siblingModel.open).toBe(true);
    expect([...siblingModel.keys.keys()]).toEqual(['siblingClosed']);

    const openCall = endOf(ws, calls, '^OptMulti:openPart[$.');
    expect(openCall).toEqual([]);
    expect(labels(endOf(ws, calls, '^OptMulti:pickOpen[$.', 0))).toEqual(['closedPart']);
    expect(labels(endOf(ws, multiB, '$aOptions.', 1))).toEqual(['closedPart']);

    const cycleA = endOf(ws, calls, '^OptModel:cycleA[$.');
    expect(labels(cycleA)).toEqual(['cycleAKey', 'cycleBKey']);
    const cycleB = endOf(ws, calls, '^OptModel:cycleB[$.');
    expect(labels(cycleB)).toEqual(['cycleAKey', 'cycleBKey']);
  });

  it('uses documented catalog options for builtin and apus classes', () => {
    const { ws, calls } = setup();
    const parsed = endOf(ws, calls, '^json:parse[$s;$.');
    expect(labels(parsed)).toEqual(
      expect.arrayContaining(['depth', 'double', 'int', 'distinct', 'object', 'array']),
    );
    const double = parsed.find((item) => item.label === 'double');
    expect(double?.documentation).toContain('disable built-in parsing of floating-point');

    const aes = endOf(ws, calls, '^apus/crypto:aesDecrypt[data;secret;$.');
    expect(labels(aes)).toEqual(['format']);
    expect(aes[0]?.detail).toBe('validates the option');

    const stringBase64 = endOf(ws, calls, '^string.base64[$.');
    expect(labels(stringBase64)).toEqual(['pad', 'strict', 'url-safe', 'wrap']);
    expect(labels(endOf(ws, calls, '^void:sql{select 1}{$.'))).toEqual(['bind']);
    expect(endOf(ws, calls, '^json:parse[$s;$.depth[$.')).toEqual([]);
    expect(labels(endOf(ws, calls, '^OptModel:run[aName;$.li'))).toEqual(
      labels(endOf(ws, calls, '^OptModel:run[aName;$.')),
    );
    expect(endOf(ws, calls, '^unknown:method[$.')).toEqual([]);
  });

  it('completes options for builtin overloads and hovers the method', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const calls = write(
      dir,
      'builtin_overloads.p',
      [
        '@CLASS',
        'BuiltinOverloadCalls',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  ^use[f.p;$.]',
        '  ^file::load[text;file.p;$.]',
        '  ^file::load[text;file.p;name;$.]',
        '  ^file::create[text;file.p;$content;$.]',
        '  ^table::create{data}[$.]',
        '  ^table::create[nameless]{data}[$.]',
        '  ^table::load[f.p;$.]',
        '  ^table::load[nameless;f.p;$.]',
        '  ^table::save[f.p;$.]',
        '  ^table::save[nameless;f.p;$.]',
        '  ^string::save[f.p;$.]',
        '  ^string::save[append;f.p;$.]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);

    const fileCreate = ['charset', 'content-type', 'from-charset', 'mode', 'name', 'to-charset'];
    const fileLoad = [
      'any-status',
      'body',
      'charset',
      'cookies',
      'encloser',
      'enctype',
      'form',
      'headers',
      'limit',
      'method',
      'offset',
      'omit-post-charset',
      'password',
      'response-charset',
      'separator',
      'timeout',
      'user',
    ];
    const tableCreate = ['encloser', 'limit', 'offset', 'reverse', 'separator'];
    const tableLoad = ['encloser', 'separator'];
    const tableSave = ['bom', 'encloser', 'separator'];
    const stringSave = ['append', 'bom', 'charset'];

    expect(labels(endOf(ws, calls, '^use[f.p;$.'))).toEqual(['main', 'origin', 'replace']);
    expect(labels(endOf(ws, calls, '^file::load[text;file.p;$.', 0))).toEqual(fileLoad);
    expect(labels(endOf(ws, calls, '^file::load[text;file.p;name;$.', 0))).toEqual(fileLoad);
    expect(labels(endOf(ws, calls, '^file::create[text;file.p;$content;$.', 0))).toEqual(fileCreate);
    expect(labels(endOf(ws, calls, '^table::create{data}[$.', 0))).toEqual(tableCreate);
    expect(labels(endOf(ws, calls, '^table::create[nameless]{data}[$.', 0))).toEqual(tableCreate);
    expect(labels(endOf(ws, calls, '^table::load[f.p;$.', 0))).toEqual(tableLoad);
    expect(labels(endOf(ws, calls, '^table::load[nameless;f.p;$.', 0))).toEqual(tableLoad);
    expect(labels(endOf(ws, calls, '^table::save[f.p;$.', 0))).toEqual(tableSave);
    expect(labels(endOf(ws, calls, '^table::save[nameless;f.p;$.', 0))).toEqual(tableSave);
    expect(labels(endOf(ws, calls, '^string::save[f.p;$.', 0))).toEqual(stringSave);
    expect(labels(endOf(ws, calls, '^string::save[append;f.p;$.', 0))).toEqual(stringSave);

    const text = fs.readFileSync(calls, 'utf8');
    const hoverLine = '  ^string::save[f.p;$.]';
    const hoverOffset =
      text.indexOf(hoverLine) +
      hoverLine.indexOf('^string::') +
      '^string::'.length;
    const hover = getHover(ws, uriOf(calls), offsetToPosition(text, hoverOffset));
    const hoverText =
      hover && typeof hover.contents === 'object' ? hover.contents.value : '';
    expect(hoverText).toContain('^string.save[[append;]path]');
    expect(hoverText).toContain('saves the string to a file');
    expect(hoverText).toContain('Вид: constructor');
    expect(hoverText).toContain('Происхождение: каталог (builtin)');
  });

  it('tracks open option sets in the model', () => {
    const { ws, model, calls } = setup();
    const modelOpen = (file: string, methodName: string, paramName: string): boolean => {
      const { file: indexed, project } = ws.locate(uriOf(file));
      expect(indexed).toBeDefined();
      expect(project).toBeDefined();
      const method = indexed!.parse.symbols.methods.find((item) => item.name === methodName);
      expect(method).toBeDefined();
      const paramIndex = method!.parameters.findIndex((item) => item.name === paramName);
      expect(paramIndex).toBeGreaterThanOrEqual(0);
      return resolveOptionSet(project!, { file: indexed!, method: method! }, paramIndex).open;
    };
    expect(modelOpen(model, 'run', 'aOptions')).toBe(false);
    expect(modelOpen(model, 'cycleA', 'aOptions')).toBe(false);
    expect(modelOpen(model, 'opened', 'aOptions')).toBe(true);
    expect(modelOpen(model, 'openedEmpty', 'aOptions')).toBe(true);
    expect(modelOpen(model, 'foreachOpen', 'aOptions')).toBe(true);
    expect(modelOpen(model, 'dynamicKey', 'aOptions')).toBe(true);
    expect(modelOpen(model, 'unknownTransfer', 'aOptions')).toBe(true);
    expect(modelOpen(model, 'nestedOpen', 'aOptions')).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('refreshes option model after editing ## documentation', async () => {
    const { ws, model, calls } = setup();
    const original = fs.readFileSync(model, 'utf8');
    const updated = original.replace(
      '## aOptions.limit(10) — лимит строк.',
      '## aOptions.limit(25) — новый лимит.\n## aOptions.addedDoc — добавленная опция.',
    );
    await ws.updateOpenDocumentAsync(uriOf(model), updated, parse(updated, { file: model }));
    const needle = '$aOptions.docRead';
    const items = getCompletions(
      ws,
      uriOf(model),
      offsetToPosition(updated, updated.indexOf(needle) + '$aOptions.'.length),
    );
    expect(labels(items)).toEqual(expect.arrayContaining(['addedDoc', 'limit']));
    const limit = items.find((item) => item.label === 'limit');
    expect(limit?.detail).toBe('новый лимит.');
    expect(limit?.documentation).toContain('По умолчанию: 25');
    expect(labels(endOf(ws, calls, '^OptModel:run[aName;$.', 0))).toEqual(
      expect.arrayContaining(['addedDoc', 'limit']),
    );
  });

  it('keeps documented contracts separate from usage-only option models', () => {
    const { ws, calls } = setup();
    const { file, project } = ws.locate(uriOf(calls));
    expect(file).toBeDefined();
    expect(project).toBeDefined();
    const callByPrefix = (prefix: string) =>
      file!.parse.symbols.calls.find((call) =>
        file!.text.slice(call.range.start, call.range.start + prefix.length) === prefix,
      );
    const documentedCall = callByPrefix('^OptModel:run[');
    expect(documentedCall).toBeDefined();
    const documentedModel = resolveCallOptionModel(project!, file!, documentedCall!, 1);
    expect(documentedModel.applicable).toBe(true);
    expect(documentedModel.explicitContract).toBe(true);
    const documentedKeys = [...documentedModel.options.keys.keys()];
    expect(documentedKeys).toContain('docRead');
    expect(documentedKeys).not.toContain('limit');
    expect(documentedKeys).not.toContain('where');

    const usageCall = callByPrefix('^OptModel:methodCalls[');
    expect(usageCall).toBeDefined();
    const usageModel = resolveCallOptionModel(project!, file!, usageCall!, 0);
    expect(usageModel.applicable).toBe(true);
    expect(usageModel.explicitContract).toBe(false);
    expect([...usageModel.options.keys.keys()]).toEqual(
      expect.arrayContaining(['boolKey', 'intKey', 'aliasKey']),
    );
  });

  it('excludes render/include/router.assign hash context and keeps unknown receivers empty', () => {
    const { ws, calls } = setup();
    expect(endOf(ws, calls, '^render[views/page.pt;$.')).toEqual([]);
    expect(endOf(ws, calls, '^render[views/page.pt][$.')).toEqual([]);
    expect(endOf(ws, calls, '^include[views/page.pt;$.')).toEqual([]);
    expect(endOf(ws, calls, '^self.router.assign[path.tpl;$.')).toEqual([]);
    expect(endOf(ws, calls, '^unknown:method[$.')).toEqual([]);
    expect(labels(endOf(ws, calls, '^RenderOwner:render[path;$.'))).toEqual([
      'ownerRenderKey',
    ]);
  });
});

describe('braced option boundary', () => {
  it('extracts fields only from ${param.fields}, not from ${param}.fields', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const filePath = write(
      dir,
      'model.p',
      [
        '@CLASS',
        'BracedOpt',
        '@OPTIONS',
        'locals',
        '',
        '@inner[aOptions]',
        '  $result[${aOptions.fields}]',
        '',
        '@outer[aOptions]',
        '  $result[${aOptions}.fields]',
        '',
        '@commentedOutside[aOptions]',
        '  $result[ok]',
        '# $result[${aOptions}.fields]',
        '',
        '@commentedInside[aOptions]',
        '  $result[ok]',
        '# $result[${aOptions.fields}]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const file = project.getFile(filePath)!;
    const method = (name: string) => {
      const found = file.parse.symbols.methods.find((m) => m.name === name);
      expect(found).toBeDefined();
      return found!;
    };
    const inner = resolveOptionSet(project, { file, method: method('inner') }, 0);
    expect(inner.open).toBe(false);
    expect([...inner.keys.keys()]).toEqual(['fields']);
    const outer = resolveOptionSet(project, { file, method: method('outer') }, 0);
    expect(outer.open).toBe(true);
    expect([...outer.keys.keys()]).not.toContain('fields');
    const commentedOutside = resolveOptionUsage(
      project,
      { file, method: method('commentedOutside') },
      0,
    );
    expect([...commentedOutside.commentedKeys]).not.toContain('fields');
    const commentedInside = resolveOptionUsage(
      project,
      { file, method: method('commentedInside') },
      0,
    );
    expect([...commentedInside.commentedKeys]).toContain('fields');
  });
});

describe('local hash key ordering by offset', () => {
  it('returns literal keys written before each call offset independently', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const filePath = write(
      dir,
      'order.p',
      [
        '@CLASS',
        'Order',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $l[$.a(1)]',
        '  ^Target:method[$l]',
        '  $l.b[2]',
        '  ^Target:method[$l]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const file = project.getFile(filePath)!;
    const method = file.parse.symbols.methods.find((entry) => entry.name === 'run')!;
    const callStarts: number[] = [];
    for (const call of file.parse.symbols.calls) {
      if (call.methodName === 'method') callStarts.push(call.range.start);
    }
    expect(callStarts).toHaveLength(2);
    const before = resolveLocalVariableHashKeys(project, file, method, callStarts[0]!);
    const after = resolveLocalVariableHashKeys(project, file, method, callStarts[1]!);
    expect([...(before.get('l')?.literalKeys ?? [])].sort()).toEqual(['a']);
    expect([...(after.get('l')?.literalKeys ?? [])].sort()).toEqual(['a', 'b']);
    expect([
      ...(resolveLocalVariableHashKeys(project, file, method, callStarts[0]!)
        .get('l')?.literalKeys ?? []),
    ].sort()).toEqual(['a']);
  });
});

describe('hash.fields pseudo-property guards', () => {
  it('opens only unguarded direct hash::create/union/add with param.fields and honors guard forms', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const filePath = write(
      dir,
      'fields.p',
      [
        '@CLASS',
        'FieldsGuard',
        '@OPTIONS',
        'locals',
        '',
        '@link[aAction;aOptions]',
        '  $lArgs[^hash::create[$aOptions.fields]]',
        '  $result[ok]',
        '',
        '@guardedSquare[aOptions]',
        '  ^if(^aOptions.contains[fields]){',
        '    $l[^hash::create[$aOptions.fields]]',
        '  }',
        '  $result[ok]',
        '',
        '@guardedRound[aOptions]',
        '  ^if(^aOptions.contains("fields")){',
        '    $l[^hash::create[$aOptions.fields]]',
        '  }',
        '  $result[ok]',
        '',
        '@guardedAlias[aOptions]',
        '  $lOpts[$aOptions]',
        '  $l[^hash::create[$aOptions.fields]]',
        '  ^if(^lOpts.contains[fields]){ $result[ok] }',
        '',
        '@guardedAliasReverse[aOptions]',
        '  $lB[$lA]',
        '  $lA[$aOptions]',
        '  $l[^hash::create[$aOptions.fields]]',
        '  ^if(^lB.contains[fields]){ $result[ok] }',
        '',
        '@spaceSquare[aOptions]',
        '  ^if(^aOptions.contains[ fields ]){',
        '    $l[^hash::create[$aOptions.fields]]',
        '  }',
        '  $result[ok]',
        '',
        '@quotedSquare[aOptions]',
        '  ^if(^aOptions.contains["fields"]){',
        '    $l[^hash::create[$aOptions.fields]]',
        '  }',
        '  $result[ok]',
        '',
        '@callForm[aOptions]',
        '  $result[^sink[^hash::create[$aOptions.fields]]]',
        '',
        '@unionForm[aOptions]',
        '  $l[^hash::union[$aOptions.fields]]',
        '  $result[ok]',
        '',
        '@aliasReceiver[aOptions]',
        '  $lOpts[$aOptions]',
        '  $l[^hash::create[$lOpts.fields]]',
        '  $result[ok]',
        '',
        '@plainRead[aOptions]',
        '  $result[$aOptions.fields]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const file = project.getFile(filePath)!;
    const model = (name: string) => {
      const found = file.parse.symbols.methods.find((m) => m.name === name);
      expect(found).toBeDefined();
      return resolveOptionSet(project, { file, method: found! }, name === 'link' ? 1 : 0);
    };
    expect(model('link').open).toBe(true);
    expect(model('callForm').open).toBe(true);
    expect(model('unionForm').open).toBe(true);
    expect(model('spaceSquare').open).toBe(true);
    expect(model('quotedSquare').open).toBe(true);
    expect(model('aliasReceiver').open).toBe(false);
    expect([...model('aliasReceiver').keys.keys()]).toEqual(['fields']);
    expect(model('plainRead').open).toBe(false);
    expect([...model('plainRead').keys.keys()]).toEqual(['fields']);
    for (const name of ['guardedSquare', 'guardedRound', 'guardedAlias', 'guardedAliasReverse']) {
      const set = model(name);
      expect(set.open, name).toBe(false);
      expect([...set.keys.keys()], name).toEqual(['fields']);
    }
  });
});

describe('hash.fields guard edge cases', () => {
  it('covers round/single-quote guards, negatives, other params, aliases and documented fields', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    const filePath = write(
      dir,
      'fields_edges.p',
      [
        '@CLASS',
        'FieldsEdges',
        '@OPTIONS',
        'locals',
        '',
        '@guardedSingle[aOptions]',
        '  ^if(^aOptions.contains(\'fields\')){ $l[^hash::create[$aOptions.fields]] }',
        '  $result[ok]',
        '',
        '@guardedUnion[aOptions]',
        '  ^if(^aOptions.contains(fields)){ $l[^hash::union[$aOptions.fields]] }',
        '  $result[ok]',
        '',
        '@curlyContains[aOptions]',
        '  ^if(^aOptions.contains{fields}){ $l[^hash::create[$aOptions.fields]] }',
        '  $result[ok]',
        '',
        '@parenContains[aOptions]',
        '  ^if(^aOptions.contains[(fields)]){ $l[^hash::create[$aOptions.fields]] }',
        '  $result[ok]',
        '',
        '@multiContains[aOptions]',
        '  ^if(^aOptions.contains[fields;x]){ $l[^hash::create[$aOptions.fields]] }',
        '  $result[ok]',
        '',
        '@two[aOptions;aSQLOptions]',
        '  ^if(^aOptions.contains[fields]){ $result[ok] }',
        '  $l[^hash::create[$aSQLOptions.fields]]',
        '  $result[ok]',
        '',
        '@negated[aOptions]',
        '  ^if(!^aOptions.contains[fields]){ $l[^hash::create[$aOptions.fields]] }',
        '  $result[ok]',
        '',
        '@documented[aOptions]',
        '## aOptions.fields — documented option.',
        '  $l[^hash::create[$aOptions.fields]]',
        '  $result[ok]',
        '',
        '@aliasChain[aOptions]',
        '  $l1[$l2]',
        '  $l2[$l3]',
        '  $l3[$l4]',
        '  $l4[$l5]',
        '  $l5[$l6]',
        '  $l6[$aOptions]',
        '  $l[^hash::create[$l1.fields]]',
        '  ^if(^l1.contains[fields]){ $result[ok] }',
        '',
        '@aliasReceiver[aOptions]',
        '  $lFields[$aOptions.fields]',
        '  $l[^hash::create[$lFields]]',
        '  $result[ok]',
        '',
        '@guardedOtherOpen[aOptions]',
        '  ^if(^aOptions.contains[fields]){ $l[^hash::create[$aOptions.fields;$aOptions]] }',
        '  $result[ok]',
        '',
        '@callOtherOpen[aOptions]',
        '  ^if(^aOptions.contains[fields]){ $result[^sink[^hash::create[$aOptions.fields;$aOptions]]] }',
        '',
        '@guardedAdd[aOptions]',
        '  ^if(^aOptions.contains(fields)){ $l[^hash::add[$aOptions.fields]] }',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const project = ws.getProjects()[0]!;
    const file = project.getFile(filePath)!;
    const method = (name: string) => {
      const found = file.parse.symbols.methods.find((m) => m.name === name);
      expect(found).toBeDefined();
      return found!;
    };
    const set = (name: string, param = 0) =>
      resolveOptionSet(project, { file, method: method(name) }, param);
    for (const name of ['guardedSingle', 'guardedUnion', 'negated']) {
      const result = set(name);
      expect(result.open, name).toBe(false);
      expect([...result.keys.keys()], name).toEqual(['fields']);
    }
    for (const name of ['curlyContains', 'parenContains', 'multiContains', 'documented']) {
      expect(set(name).open, name).toBe(true);
    }
    expect(set('two', 0).open).toBe(false);
    expect(set('two', 1).open).toBe(true);
    expect(set('aliasChain').open).toBe(false);
    expect([...set('aliasChain').keys.keys()]).toEqual(['fields']);
    const aliasReceiver = set('aliasReceiver');
    expect(aliasReceiver.open).toBe(false);
    expect([...aliasReceiver.keys.keys()]).toEqual(['fields']);
    expect(set('guardedOtherOpen').open).toBe(true);
    expect(set('callOtherOpen').open).toBe(true);
    expect(set('guardedAdd').open).toBe(false);
  });
});
