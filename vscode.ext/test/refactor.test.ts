import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { offsetToPosition, positionToOffset } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import { CodeActionKind, type WorkspaceEdit } from 'vscode-languageserver/node';
import {
  WorkspaceManager,
  getCodeActions,
  getExtractMethodEdits,
  getIntroduceVariableEdits,
  getPrepareRename,
  getRefactorCodeActionsForFile,
  getRenameEdits,
} from '../packages/server/src';

const root = path.resolve(__dirname, '..');
const fixtureRoot = path.join(root, 'fixtures', 'navigation');
const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-refactor-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function copyDir(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function setup(name: string): { dir: string; cfg: string } {
  const dir = tmpDir();
  copyDir(path.join(fixtureRoot, name), dir);
  const cfg = tmpDir();
  return { dir, cfg };
}

function openWorkspace(dir: string, cfg: string): WorkspaceManager {
  const result = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(result.errors).toEqual([]);
  return new WorkspaceManager([dir], result.snapshot);
}

function uriOf(file: string): string {
  return pathToFileURL(fs.realpathSync(file)).href;
}

function posOf(file: string, needle: string, occurrence = 0, delta = 0) {
  const text = fs.readFileSync(file, 'utf8');
  let index = -1;
  for (let i = 0; i <= occurrence; i++) {
    index = text.indexOf(needle, index + 1);
    if (index < 0) throw new Error(`needle not found: ${needle}`);
  }
  return offsetToPosition(text, index + delta);
}

function applyWorkspaceEdit(
  ws: WorkspaceManager,
  edit: WorkspaceEdit,
): Map<string, string> {
  const result = new Map<string, string>();
  for (const [uri, edits] of Object.entries(edit.changes ?? {})) {
    const file = ws.findFileByUri(uri);
    if (!file) throw new Error(`unknown uri ${uri}`);
    let text = file.text;
    const sorted = edits
      .map((item) => ({
        start: positionToOffset(text, item.range.start),
        end: positionToOffset(text, item.range.end),
        newText: item.newText,
      }))
      .sort((a, b) => b.start - a.start);
    for (const item of sorted) {
      text = text.slice(0, item.start) + item.newText + text.slice(item.end);
    }
    result.set(file.path, text);
  }
  return result;
}

function rename(
  ws: WorkspaceManager,
  file: string,
  newName: string,
  needle: string,
  occurrence = 0,
  delta = 0,
): { error?: string; files: Map<string, string> } {
  const result = getRenameEdits(
    ws,
    uriOf(file),
    posOf(file, needle, occurrence, delta),
    newName,
  );
  if ('error' in result) return { error: result.error, files: new Map() };
  return { files: applyWorkspaceEdit(ws, result.edit) };
}

function prepare(
  ws: WorkspaceManager,
  file: string,
  needle: string,
  occurrence = 0,
  delta = 0,
) {
  return getPrepareRename(ws, uriOf(file), posOf(file, needle, occurrence, delta));
}

function actionsAt(
  ws: WorkspaceManager,
  file: string,
  needle: string,
  occurrence = 0,
  delta = 0,
) {
  return getCodeActions(ws, uriOf(file), posOf(file, needle, occurrence, delta));
}

function applyAction(
  ws: WorkspaceManager,
  action: { edit?: WorkspaceEdit } | undefined,
): Map<string, string> {
  expect(action?.edit).toBeDefined();
  return applyWorkspaceEdit(ws, action!.edit!);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('rename', () => {
  it('renames method locals, parameters and foreach callback variables with validation', () => {
    const { dir, cfg } = setup('f25');
    const ws = openWorkspace(dir, cfg);
    const base = path.join(dir, 'models', 'profile', 'base.p');
    const child = path.join(dir, 'models', 'profile', 'child.p');

    const localPrepared = prepare(ws, base, '$localVar', 0, 1)!;
    expect(localPrepared.placeholder).toBe('localVar');
    const baseText = fs.readFileSync(base, 'utf8');
    expect(
      baseText.slice(
        positionToOffset(baseText, localPrepared.range.start),
        positionToOffset(baseText, localPrepared.range.end),
      ),
    ).toBe('localVar');

    const localRenamed = rename(ws, base, 'counter', '$localVar', 0, 1);
    expect(localRenamed.error).toBeUndefined();
    const baseText2 = localRenamed.files.get(fs.realpathSync(base))!;
    expect(baseText2).toContain('$counter[1]');
    expect(baseText2).toContain('$result[$counter + $oldParam');
    expect(baseText2).not.toContain('$localVar');

    const paramRenamed = rename(ws, base, 'newParam', '$oldParam', 0, 1);
    expect(paramRenamed.files.get(fs.realpathSync(base))).toContain('@run[newParam]');
    expect(paramRenamed.files.get(fs.realpathSync(base))).toContain('+ $newParam +');

    const foreachRenamed = rename(ws, child, 'item', '$v.val', 0, 1);
    const childText = foreachRenamed.files.get(fs.realpathSync(child))!;
    expect(childText).toContain('^h.foreach[k;item]{');
    expect(childText).toContain('$item.val');
    expect(childText).toContain('$k');
    expect(rename(ws, child, 'idx', '$k', 0, 1).files.get(fs.realpathSync(child))).toContain(
      '^h.foreach[idx;v]{',
    );

    const badName = rename(ws, base, 'bad name', '$localVar', 0, 1);
    expect(badName.error).toContain('Недопустимое имя');
    const conflict = rename(ws, base, 'oldParam', '$localVar', 0, 1);
    expect(conflict.error).toContain('Имя уже занято');

    expect(prepare(ws, base, '@run[oldParam]', 0, 0)).toBeNull();

    const aliasRenamed = rename(ws, child, 'renamedAlias', '$alias', 1, 1);
    const aliasText = aliasRenamed.files.get(fs.realpathSync(child))!;
    expect(aliasText).toContain('$renamedAlias[^hash::create');
    expect(aliasText).toContain('  $renamedAlias\n');
  });

  it('renames fields, ORM keys, GET/SET properties, modules, methods and classes', () => {
    const { dir, cfg } = setup('f25');
    const ws = openWorkspace(dir, cfg);
    const base = path.join(dir, 'models', 'profile', 'base.p');
    const child = path.join(dir, 'models', 'profile', 'child.p');
    const core = path.join(dir, 'models', 'profile', 'core.p');
    const other = path.join(dir, 'models', 'profile', 'other.p');
    const useUser = path.join(dir, 'use_user.p');
    const renameMe = path.join(dir, 'models', 'profile', 'rename_me.p');
    const basePath = fs.realpathSync(base);
    const childPath = fs.realpathSync(child);
    const corePath = fs.realpathSync(core);
    const useUserPath = fs.realpathSync(useUser);
    const renameMePath = fs.realpathSync(renameMe);

    const fieldRenamed = rename(ws, child, 'accountCode', '$self.accountID', 0, '$self.'.length);
    expect(fieldRenamed.error).toBeUndefined();
    const baseFieldText = fieldRenamed.files.get(basePath)!;
    expect(baseFieldText).toContain('$.accountCode[$.dbField[account_id]]');
    expect(baseFieldText).toContain('$self.accountCode + $self.status');
    const childFieldText = fieldRenamed.files.get(childPath)!;
    expect(childFieldText).toContain('$self.accountCode + $self.status');
    expect(childFieldText).toContain('$result[$self.accountCode]');
    expect(fieldRenamed.files.get(corePath)).toBeUndefined();

    const fieldConflict = rename(ws, base, 'isOutdated', '$self.accountID', 0, '$self.'.length);
    expect(fieldConflict.error).toContain('Имя уже занято');

    const statusPrepared = prepare(ws, base, '@GET_status[]', 0, 5)!;
    expect(statusPrepared.placeholder).toBe('status');
    const propertyRenamed = rename(ws, child, 'state', '$self.status', 0, '$self.'.length);
    expect(propertyRenamed.error).toBeUndefined();
    const basePropText = propertyRenamed.files.get(basePath)!;
    expect(basePropText).toContain('@GET_state[]');
    expect(basePropText).toContain('@SET_state[aValue]');
    expect(basePropText).toContain('$self.state');
    expect(propertyRenamed.files.get(childPath)).toContain('$self.state');
    const propertyConflict = rename(ws, base, 'onlyGet', '$self.status', 0, '$self.'.length);
    expect(propertyConflict.error).toContain('Имя уже занято');

    const moduleRenamed = rename(ws, core, 'dataModule', '^self.mc.work', 0, '^self.'.length);
    expect(moduleRenamed.error).toBeUndefined();
    const coreModuleText = moduleRenamed.files.get(corePath)!;
    expect(coreModuleText).toContain('assignModule[dataModule;models/profile/child.p@ChildModel]');
    expect(coreModuleText).toContain('^self.dataModule.work[]');
    expect(coreModuleText).toContain('$mod[$self.dataModule]');
    const moduleConflict = rename(ws, core, 'pathOnly', '^self.mc.work', 0, '^self.'.length);
    expect(moduleConflict.error).toContain('Имя уже занято');

    const methodRenamed = rename(ws, core, 'perform', '^self.mc.work', 0, '^self.mc.'.length);
    expect(methodRenamed.error).toBeUndefined();
    expect(methodRenamed.files.get(basePath)).toContain('@perform[]');
    expect(methodRenamed.files.get(childPath)).toContain('@perform[]');
    expect(methodRenamed.files.get(corePath)).toContain('^self.mc.perform[]');
    const userMethodText = methodRenamed.files.get(useUserPath)!;
    expect(userMethodText).toContain('^ChildModel:perform[]');
    expect(userMethodText).toContain('^BaseModel:perform[]');
    expect(methodRenamed.files.get(corePath)).toContain('^OtherClass:work[]');
    expect(methodRenamed.files.get(fs.realpathSync(other))).toBeUndefined();
    const methodConflict = rename(ws, base, 'run', '@work[]', 0, 1);
    expect(methodConflict.error).toContain('Имя уже занято');

    const classPrepared = prepare(ws, useUser, '^RenameMe:ping', 0, 1)!;
    expect(classPrepared.placeholder).toBe('RenameMe');
    const classRenamed = rename(ws, useUser, 'RenamedModel', '^RenameMe:ping', 0, 1);
    expect(classRenamed.error).toBeUndefined();
    expect(classRenamed.files.get(renameMePath)).toContain('@CLASS\nRenamedModel\n');
    const userClassText = classRenamed.files.get(useUserPath)!;
    expect(userClassText).toContain('@BASE\nRenamedModel\n');
    expect(userClassText).toContain('^RenamedModel:ping[]');
    const coreClassText = classRenamed.files.get(corePath)!;
    expect(coreClassText).toContain(
      '^self.assignModule[pathOnly;models/profile/rename_me.p@RenamedModel]',
    );
    expect(coreClassText).toContain(
      '^self.assignModule[explicit;models/profile/rename_me.p@RenamedModel]',
    );
    expect(coreClassText).toContain('@USE\nrename_me.p');
    const classConflict = rename(ws, renameMe, 'BaseModel', 'RenameMe', 0, 1);
    expect(classConflict.error).toContain('Имя уже занято');
  });

  it('F29c: rename $obj.method меняет метод и чтения, но не ключи и записи', () => {
    const { dir, cfg } = setup('f29');
    const ws = openWorkspace(dir, cfg);
    const core = path.join(dir, 'models', 'core.p');
    const profile = path.join(dir, 'models', 'profile', 'profile.p');
    const corePath = fs.realpathSync(core);
    const profilePath = fs.realpathSync(profile);

    const prepared = prepare(ws, core, 'buildSummary]', 0, 0)!;
    expect(prepared.placeholder).toBe('buildSummary');
    const renamed = rename(ws, profile, 'showSummary', '@buildSummary', 0, 1);
    expect(renamed.error).toBeUndefined();
    const profileText = renamed.files.get(profilePath)!;
    expect(profileText).toContain('@showSummary[aOptions]');
    expect(profileText).toContain('$self.showSummary');
    expect(profileText).toContain('$.showSummary');
    const coreText = renamed.files.get(corePath)!;
    expect(coreText).toContain('$buildSummary[$core.example.forms.profile.showSummary]');
    expect(coreText).toContain('$aliasSummary[$aliasProfile.showSummary]');
    expect(coreText).toContain(
      '$.buildSummary[$core.example.forms.profile.showSummary]',
    );
    expect(coreText).toContain('$lProfile.buildSummary[1]');
    expect(coreText).not.toContain('aliasProfile.buildSummary');

    const fromOccurrence = rename(ws, core, 'renderSummary', 'buildSummary]', 0, 0);
    expect(fromOccurrence.error).toBeUndefined();
    expect(fromOccurrence.files.get(profilePath)).toContain('@renderSummary[aOptions]');
    expect(fromOccurrence.files.get(corePath)).toContain(
      '$lProfile.buildSummary[1]',
    );
    expect(fromOccurrence.files.get(corePath)).toContain(
      '$.buildSummary[$core.example.forms.profile.renderSummary]',
    );

    const fieldRenamed = rename(ws, profile, 'storedField', '$self.withField', 0, '$self.'.length);
    expect(fieldRenamed.error).toBeUndefined();
    const fieldProfile = fieldRenamed.files.get(profilePath)!;
    expect(fieldProfile).toContain('@withField[]');
    expect(fieldProfile).toContain('$self.storedField[initial]');
    expect(fieldProfile).toContain('$self.storedField[$aValue]');
    expect(fieldProfile).not.toContain('$self.withField');

    const pendingActions = actionsAt(ws, profile, '$self.pendingField', 0, '$self.'.length);
    expect(
      pendingActions.some((action) => action.title === 'Создать @GET_pendingField[]'),
    ).toBe(false);
    const dollarActions = actionsAt(ws, profile, '$.buildSummary', 0, '$.'.length);
    expect(
      dollarActions.some((action) => action.title === 'Создать @GET_buildSummary[]'),
    ).toBe(false);
    const pendingRenamed = rename(ws, profile, 'stillPending', '$self.pendingField', 0, '$self.'.length);
    expect(pendingRenamed.error).toBeUndefined();
    const pendingText = pendingRenamed.files.get(profilePath)!;
    expect(pendingText).toContain('@stillPending[]');
    expect(pendingText).toContain('$self.stillPending');
    expect(pendingText).not.toContain('pendingField');
    expect(prepare(ws, core, '$lDate.now', 0, '$lDate.'.length)).toBeNull();

    const childProfile = path.join(dir, 'models', 'profile', 'child_profile.p');
    const baseProfile = path.join(dir, 'models', 'profile', 'base_profile.p');
    const sharedRenamed = rename(ws, core, 'childField', '$lChild.sharedField', 0, '$lChild.'.length);
    expect(sharedRenamed.error).toBeUndefined();
    const renamedCore = sharedRenamed.files.get(corePath)!;
    expect(renamedCore).toContain('$lChild.childField');
    expect(renamedCore).toContain('$lBase.sharedField');
    expect(renamedCore).not.toContain('$lBase.childField');
    expect(sharedRenamed.files.get(fs.realpathSync(childProfile))).toContain(
      '$self.childField[child value]',
    );
    expect(sharedRenamed.files.get(fs.realpathSync(baseProfile))).toBeUndefined();
  });

  it('offers GET/SET property and @USE quick fixes by cursor', () => {
    const { dir, cfg } = setup('f25');
    const ws = openWorkspace(dir, cfg);
    const base = path.join(dir, 'models', 'profile', 'base.p');
    const child = path.join(dir, 'models', 'profile', 'child.p');
    const useUser = path.join(dir, 'use_user.p');
    const basePath = fs.realpathSync(base);
    const childPath = fs.realpathSync(child);
    const useUserPath = fs.realpathSync(useUser);

    const missingActions = actionsAt(ws, child, '$self.missingProp', 0, '$self.'.length);
    const getAction = missingActions.find((a) => a.title === 'Создать @GET_missingProp[]');
    expect(getAction).toBeDefined();
    expect(missingActions.some((a) => a.title === 'Создать @SET_missingProp')).toBe(false);
    const childGetText = applyAction(ws, getAction).get(childPath)!;
    expect(childGetText).toContain('@GET_missingProp[]\n  $result[]');

    const writeActions = actionsAt(ws, child, '$self.newField[1]', 0, '$self.'.length);
    const setAction = writeActions.find((a) => a.title === 'Создать @SET_newField[aValue]');
    expect(setAction).toBeDefined();
    expect(writeActions.some((a) => a.title === 'Создать @GET_newField[]')).toBe(false);
    const childSetText = applyAction(ws, setAction).get(childPath)!;
    expect(childSetText).toContain('@SET_newField[aValue]\n  $self.newField[$aValue]');

    const onlyGetActions = actionsAt(ws, child, '$self.onlyGet', 0, '$self.'.length);
    const missingSetter = onlyGetActions.find(
      (a) => a.title === 'Создать @SET_onlyGet[aValue]',
    );
    expect(missingSetter).toBeDefined();
    const baseText = applyAction(ws, missingSetter).get(basePath)!;
    expect(baseText).toContain('@SET_onlyGet[aValue]');
    expect(baseText.indexOf('@GET_onlyGet[]')).toBeLessThan(
      baseText.indexOf('@SET_onlyGet[aValue]'),
    );
    expect(baseText.indexOf('@SET_onlyGet[aValue]')).toBeLessThan(baseText.indexOf('@run'));

    const useActions = actionsAt(ws, useUser, '^ChildModel:work', 0, 1);
    const useAction = useActions.find((a) =>
      a.title.startsWith('Добавить @USE (models/profile/child.p)'),
    );
    expect(useAction).toBeDefined();
    const useText = applyAction(ws, useAction).get(useUserPath)!;
    expect(useText).toContain(
      '@USE\nmodels/profile/base.p\n@USE\nmodels/profile/child.p\n',
    );
    expect(useActions.map((a) => a.title)).not.toContain(
      'Добавить @USE (models/profile/base.p)',
    );

    const reachableActions = actionsAt(ws, useUser, '^BaseModel:work', 0, 1);
    expect(reachableActions.some((a) => a.title.startsWith('Добавить @USE'))).toBe(false);

    const declarationActions = actionsAt(ws, child, 'ChildModel', 0, 2);
    expect(declarationActions).toEqual([]);

    const pathOnlyCore = path.join(dir, 'models', 'profile', 'core_path_only.p');
    fs.writeFileSync(
      pathOnlyCore,
      '@CLASS\nCorePathOnly\n@BASE\npfModelTable\n@create[]\n  ^self.assignModule[x;models/profile/rename_me.p]\n',
    );
    const eofFile = path.join(dir, 'eof_user.p');
    fs.writeFileSync(
      eofFile,
      '@CLASS\nEofUser\n@OPTIONS\nlocals\n@useIt[]\n  $result[^ChildModel:work[]]\n@USE\nmodels/profile/base.p',
    );
    const ws2 = openWorkspace(dir, cfg);
    const pathOnlyActions = actionsAt(ws2, pathOnlyCore, 'rename_me.p', 0, 1);
    expect(
      pathOnlyActions.some((a) => a.title === 'Добавить @USE (rename_me.p)'),
    ).toBe(true);
    const eofActions = actionsAt(ws2, eofFile, '^ChildModel:work', 0, 1);
    const eofUse = eofActions.find((a) =>
      a.title.startsWith('Добавить @USE (models/profile/child.p)'),
    );
    expect(applyAction(ws2, eofUse).get(fs.realpathSync(eofFile))).toContain(
      'models/profile/base.p\n@USE\nmodels/profile/child.p',
    );
  });

  it('F33c: bare-получатель участвует в rename и code actions как свойство $self', () => {
    const { dir, cfg } = setup('f33');
    const ws = openWorkspace(dir, cfg);
    const host = path.join(dir, 'models', 'host.p');
    const connection = path.join(dir, 'models', 'sql', 'connection.p');
    const hostPath = fs.realpathSync(host);
    const connectionPath = fs.realpathSync(connection);

    const bareActions = actionsAt(ws, host, '^CSQL.transaction', 0, 1);
    const selfActions = actionsAt(ws, host, '^self.CSQL.transaction', 0, '^self.'.length);
    expect(bareActions.map((a) => a.title).sort()).toEqual(
      selfActions.map((a) => a.title).sort(),
    );
    expect(bareActions.some((a) => a.title === 'Создать @SET_CSQL[aValue]')).toBe(true);
    const bareMethodActions = actionsAt(ws, host, '^CSQL.transaction', 0, '^CSQL.'.length);
    const selfMethodActions = actionsAt(
      ws,
      host,
      '^self.CSQL.transaction',
      0,
      '^self.CSQL.'.length,
    );
    expect(bareMethodActions.map((a) => a.title).sort()).toEqual(
      selfMethodActions.map((a) => a.title).sort(),
    );
    const writeOnlyBareActions = actionsAt(ws, host, '^writeOnly.transaction', 0, 1);
    const writeOnlySelfActions = actionsAt(
      ws,
      host,
      '^self.writeOnly.transaction',
      0,
      '^self.'.length,
    );
    expect(writeOnlyBareActions.map((a) => a.title).sort()).toEqual(
      writeOnlySelfActions.map((a) => a.title).sort(),
    );
    expect(
      writeOnlyBareActions.some((a) => a.title === 'Создать @GET_writeOnly[]'),
    ).toBe(true);

    const missingActions = actionsAt(ws, host, '^missing.transaction', 0, 1);
    expect(missingActions.some((a) => a.title === 'Создать @GET_missing[]')).toBe(true);
    const shadowActions = actionsAt(ws, host, '^CSQL.transaction', 2, 1);
    expect(shadowActions.some((a) => a.title.includes('CSQL'))).toBe(false);

    const propertyRenamed = rename(ws, host, 'DB', '@GET_CSQL[]', 0, '@GET_'.length);
    expect(propertyRenamed.error).toBeUndefined();
    const hostAfterProperty = propertyRenamed.files.get(hostPath)!;
    expect(hostAfterProperty).toContain('@GET_DB[]');
    expect(hostAfterProperty).toContain('^DB.transaction[]');
    expect(hostAfterProperty).toContain('^self.DB.transaction[]');
    expect(hostAfterProperty).toContain('$result[^DB.transaction[]]');
    expect(hostAfterProperty).toContain('$result[^CSQL.transaction[]]');
    expect(hostAfterProperty).toContain('$CSQL[^hash::create[]]');
    expect(hostAfterProperty).not.toContain('$DB');

    const receiverRenamed = rename(ws, host, 'STORED', '^CSQL.transaction', 0, 1);
    expect(receiverRenamed.error).toBeUndefined();
    const hostAfterReceiver = receiverRenamed.files.get(hostPath)!;
    expect(hostAfterReceiver).toContain('@GET_STORED[]');
    expect(hostAfterReceiver).toContain('^STORED.transaction[]');
    expect(hostAfterReceiver).toContain('^self.STORED.transaction[]');

    const methodRenamed = rename(ws, connection, 'exec', '@transaction', 0, 1);
    expect(methodRenamed.error).toBeUndefined();
    expect(methodRenamed.files.get(connectionPath)).toContain('@exec[aBody]');
    const hostAfterMethod = methodRenamed.files.get(hostPath)!;
    expect(hostAfterMethod).toContain('^CSQL.exec[]');
    expect(hostAfterMethod).toContain('^self.CSQL.exec[]');
    expect(hostAfterMethod).toContain('$result[^CSQL.exec[]]');
    expect(hostAfterMethod).toContain('$result[^CSQL.transaction[]]');

    const moduleRenamed = rename(ws, host, 'forms', '^mod.ping', 0, 1);
    expect(moduleRenamed.error).toBeUndefined();
    const hostAfterModule = moduleRenamed.files.get(hostPath)!;
    expect(hostAfterModule).toContain('assignModule[forms;models/module_impl.p@ModuleImpl]');
    expect(hostAfterModule).toContain('^forms.ping[]');
    expect(hostAfterModule).toContain('^self.forms.ping[]');

    const exportedPrepared = prepare(ws, host, '^exported.transaction', 0, 1);
    expect(exportedPrepared?.placeholder).toBe('exported');
    const selfExportedPrepared = prepare(
      ws,
      host,
      '^self.exported.transaction',
      0,
      '^self.'.length,
    );
    expect(selfExportedPrepared?.placeholder).toBe('exported');
    const hostText = fs.readFileSync(host, 'utf8');
    for (const prepared of [exportedPrepared, selfExportedPrepared]) {
      expect(prepared).not.toBeNull();
      if (!prepared) continue;
      expect(
        hostText.slice(
          positionToOffset(hostText, prepared.range.start),
          positionToOffset(hostText, prepared.range.end),
        ),
      ).toBe('exported');
    }
  });

  it('F34: rename класса обновляет classDef-литералы вне assignModule', () => {
    const { dir, cfg } = setup('f34');
    const ws = openWorkspace(dir, cfg);
    const page = path.join(dir, 'page.p');
    const pagePath = fs.realpathSync(page);
    const accounts = path.join(dir, 'models', 'profile', 'accounts.p');
    const accountsPath = fs.realpathSync(accounts);
    const assignUser = path.join(dir, 'assign_user.p');
    const assignUserPath = fs.realpathSync(assignUser);
    const snippet = path.join(dir, 'views', 'snippet.pt');
    const snippetPath = fs.realpathSync(snippet);
    const literal = 'models/profile/accounts.p@aqlProfileCompanyAccounts';
    const classDelta = literal.indexOf('@') + 1;

    const prepared = prepare(ws, page, literal, 0, classDelta)!;
    expect(prepared.placeholder).toBe('aqlProfileCompanyAccounts');
    const pageText = fs.readFileSync(page, 'utf8');
    expect(
      pageText.slice(
        positionToOffset(pageText, prepared.range.start),
        positionToOffset(pageText, prepared.range.end),
      ),
    ).toBe('aqlProfileCompanyAccounts');
    expect(prepare(ws, page, literal, 0, 1)).toBeNull();
    expect(
      prepare(
        ws,
        page,
        'models/profile/accounts.p@aqlProfileCompanyAccounts::create',
        0,
        'models/profile/accounts.p@aqlProfileCompanyAccounts::'.length + 1,
      ),
    ).toBeNull();

    const renamed = rename(ws, page, 'AqlProfileRenamed', literal, 0, classDelta);
    expect(renamed.error).toBeUndefined();
    const pageAfter = renamed.files.get(pagePath)!;
    expect(pageAfter).toContain('$.module[models/profile/accounts.p@AqlProfileRenamed]');
    expect(pageAfter).toContain(
      '$.withCtor[models/profile/accounts.p@AqlProfileRenamed::create]',
    );
    expect(pageAfter).toContain(
      '^roundCall(models/profile/accounts.p@AqlProfileRenamed)',
    );
    expect(pageAfter).toContain(
      '^nestedRound((models/profile/accounts.p@AqlProfileRenamed))',
    );
    expect(pageAfter).not.toContain(
      '\n    $.module[models/profile/accounts.p@aqlProfileCompanyAccounts]\n',
    );
    expect(pageAfter).toContain(
      '## models/profile/accounts.p@aqlProfileCompanyAccounts docs',
    );
    expect(pageAfter).toContain(
      '^if($ok){ models/profile/accounts.p@aqlProfileCompanyAccounts }',
    );
    expect(pageAfter).toContain(
      '^if($ok){ ^noop[] models/profile/accounts.p@aqlProfileCompanyAccounts }',
    );
    expect(pageAfter).toContain(
      '^block[]{\n    models/profile/accounts.p@aqlProfileCompanyAccounts\n  }',
    );
    expect(pageAfter).toContain(
      '^process{ $.module[models/profile/accounts.p@aqlProfileCompanyAccounts] }',
    );
    expect(pageAfter).toContain(
      '$self.dynSuffix[models/profile/accounts.p@aqlProfileCompanyAccounts$suffix]',
    );
    expect(pageAfter).toContain(
      '$self.dynCall[models/profile/accounts.p@aqlProfileCompanyAccounts^string:upper[]]',
    );
    expect(pageAfter).toContain(
      '$self.missingFile[nofile/missing.p@aqlProfileCompanyAccounts]',
    );
    expect(renamed.files.get(accountsPath)).toContain('@CLASS\nAqlProfileRenamed\n');
    const assignAfter = renamed.files.get(assignUserPath)!;
    expect(assignAfter).toContain(
      'accountsModule;models/profile/accounts.p@AqlProfileRenamed]',
    );
    expect(assignAfter).toContain(
      'accountsPathOnly;models/profile/accounts.p@AqlProfileRenamed]',
    );
    const snippetAfter = renamed.files.get(snippetPath)!;
    expect(snippetAfter).toContain(
      '$.module[models/profile/accounts.p@AqlProfileRenamed]',
    );
    expect(snippetAfter).toContain(
      '<div data-path="models/profile/accounts.p@aqlProfileCompanyAccounts">models/profile/accounts.p@aqlProfileCompanyAccounts</div>',
    );
  });
});

function writeRefactorFile(root: string, relative: string, content: string): string {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function rangeFromOffsets(text: string, start: number, end: number) {
  return {
    start: offsetToPosition(text, start),
    end: offsetToPosition(text, end),
  };
}

function rangeOfSnippet(text: string, snippet: string, occurrence = 0) {
  let index = -1;
  for (let i = 0; i <= occurrence; i++) {
    index = text.indexOf(snippet, index + 1);
    if (index < 0) throw new Error(`snippet not found: ${snippet}`);
  }
  return rangeFromOffsets(text, index, index + snippet.length);
}

function openRefactorWorkspace(files: Record<string, string>): {
  dir: string;
  ws: WorkspaceManager;
} {
  const dir = tmpDir();
  const cfg = tmpDir();
  for (const [relative, content] of Object.entries(files)) {
    writeRefactorFile(dir, relative, content);
  }
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return { dir, ws: new WorkspaceManager([dir], loaded.snapshot) };
}

function applyRefactorResult(
  ws: WorkspaceManager,
  result:
    | { edit: WorkspaceEdit; notice?: string }
    | { error: string },
): { text: string; notice?: string; error?: string } {
  if ('error' in result) return { text: '', error: result.error };
  const files = applyWorkspaceEdit(ws, result.edit);
  return {
    text: [...files.values()].join('\n'),
    ...(result.notice ? { notice: result.notice } : {}),
  };
}

describe('refactorings', () => {
  it('extracts instance method into the same class with parameters in first-use order', () => {
    const source = `@CLASS
OrderOps
@OPTIONS
locals

@run[aParam]
  $lLocal[1]
  $lOther[2]
  $result[$lLocal]
  ^self.send[$aParam;$lLocal;$lOther]

@after[]
  $result[ok]
`;
    const { ws } = openRefactorWorkspace({ 'order_ops.p': source });
    const realFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('order_ops.p'))!.path;
    const range = rangeOfSnippet(source, '^self.send[$aParam;$lLocal;$lOther]');
    const result = getExtractMethodEdits(ws, uriOf(realFile), range, 'sendPart');
    const applied = applyRefactorResult(ws, result);
    expect(applied.error).toBeUndefined();
    expect(applied.notice).toBeUndefined();
    expect(applied.text).toContain('@sendPart[aParam;lLocal;lOther]\n  ^self.send[$aParam;$lLocal;$lOther]');
    expect(applied.text).toContain('  ^self.sendPart[$aParam;$lLocal;$lOther]\n');
    expect(applied.text.indexOf('@run[')).toBeLessThan(applied.text.indexOf('@sendPart['));
    expect(applied.text.indexOf('@sendPart[')).toBeLessThan(applied.text.indexOf('@after[]'));
  });

  it('creates a returning method for a single external local assignment and handles static methods', () => {
    const source = `@CLASS
MathOps
@OPTIONS
locals

@run[aParam]
  $lLocal[$aParam + 1]
  $result[$lLocal]

@static:make[aParam]
  $result[^MathOps:run[$aParam]]
`;
    const { ws } = openRefactorWorkspace({ 'math_ops.p': source });
    const realFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('math_ops.p'))!.path;
    const returnRange = rangeOfSnippet(source, '$lLocal[$aParam + 1]');
    const returned = applyRefactorResult(
      ws,
      getExtractMethodEdits(ws, uriOf(realFile), returnRange, 'calc'),
    );
    expect(returned.error).toBeUndefined();
    expect(returned.text).toContain('  $lLocal[^self.calc[$aParam]]');
    expect(returned.text).toContain('@calc[aParam]\n  $result[$aParam + 1]');

    const staticRange = rangeOfSnippet(source, '$result[^MathOps:run[$aParam]]');
    const staticResult = applyRefactorResult(
      ws,
      getExtractMethodEdits(ws, uriOf(realFile), staticRange, 'makeHelper'),
    );
    expect(staticResult.error).toBeUndefined();
    expect(staticResult.text).toContain('@static:makeHelper[aParam]');
    expect(staticResult.text).toContain('$result[^MathOps:makeHelper[$aParam]]');
    expect(staticResult.text).not.toContain('MathOps::makeHelper');
  });

  it('declares internal locals in the new method and expands imprecise selection', () => {
    const source = `@CLASS
LocalOps
@OPTIONS
locals

@run[aParam]
  ^self.first[$aParam]
  $lTemp[$aParam + 1]
  ^self.consume[$lTemp]
`;
    const plainSource = `@CLASS
PlainLocalOps

@plain[aParam]
  ^self.first[$aParam]
  $lTemp[$aParam + 1]
  ^self.consume[$lTemp]
`;
    const { ws } = openRefactorWorkspace({
      'local_ops.p': source,
      'plain_local_ops.p': plainSource,
    });
    const realFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('local_ops.p'))!.path;
    const plainFile = ws
      .getProjects()[0]!
      .getFiles()
      .find((f) => f.path.endsWith('plain_local_ops.p'))!.path;
    const blockStart = source.indexOf('^self.first[$aParam]');
    const blockEnd = source.indexOf('^self.consume[$lTemp]') + '^self.consume[$lTemp]'.length;
    const impreciseRange = rangeFromOffsets(source, blockStart - 2, blockEnd);
    const result = applyRefactorResult(
      ws,
      getExtractMethodEdits(ws, uriOf(realFile), impreciseRange, 'doPart'),
    );
    expect(result.error).toBeUndefined();
    expect(result.notice).toContain('расширено');
    expect(result.text).toContain('@doPart[aParam]\n  ^self.first[$aParam]\n  $lTemp[$aParam + 1]\n  ^self.consume[$lTemp]');
    expect(result.text).not.toContain('@doPart[aParam][lTemp]');

    const plainBlockStart = plainSource.indexOf('^self.first[$aParam]');
    const plainBlockEnd =
      plainSource.indexOf('^self.consume[$lTemp]') + '^self.consume[$lTemp]'.length;
    const plainResult = applyRefactorResult(
      ws,
      getExtractMethodEdits(
        ws,
        uriOf(plainFile),
        rangeFromOffsets(plainSource, plainBlockStart, plainBlockEnd),
        'plainPart',
      ),
    );
    expect(plainResult.error).toBeUndefined();
    expect(plainResult.text).toContain(
      '@plainPart[aParam]\n  ^self.first[$aParam]\n  $lTemp[$aParam + 1]\n  ^self.consume[$lTemp]',
    );
    expect(plainResult.text).toContain('  ^self.plainPart[$aParam]\n');
    expect(plainResult.text).not.toContain('@plain[aParam][lTemp]');
    expect(plainResult.text).not.toContain('@plainPart[aParam][lTemp]');
  });

  it('passes call receivers as parameters and keeps loop variables inside extracted foreach', () => {
    const source = `@CLASS
LoopOps
@OPTIONS
locals

@run[aParam]
  $lList[1]
  ^lList.foreach[k;v]{
    ^self.consume[$lList;$v]
  }
`;
    const { ws } = openRefactorWorkspace({ 'loop_ops.p': source });
    const realFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('loop_ops.p'))!.path;
    const start = source.indexOf('^lList.foreach');
    const end = source.indexOf('}') + 1;
    const result = applyRefactorResult(
      ws,
      getExtractMethodEdits(
        ws,
        uriOf(realFile),
        rangeFromOffsets(source, start, end),
        'loopPart',
      ),
    );
    expect(result.error).toBeUndefined();
    expect(result.text).toContain('@loopPart[lList]\n  ^lList.foreach[k;v]{\n    ^self.consume[$lList;$v]\n  }');
    expect(result.text).toContain('  ^self.loopPart[$lList]\n');
    expect(result.text).not.toContain('@loopPart[lList;k;v]');
  });

  it('passes local property paths as parameters and keeps bare class members as-is', () => {
    const source = `@CLASS
PathOps
@OPTIONS
locals

@GET_CSQL[]
  $result[1]

@run[]
  $local[$self.make[]]
  ^self.consume[$local.field]
  $local.field[2]

@member[]
  ^CSQL.ping[]
`;
    const { ws } = openRefactorWorkspace({ 'path_ops.p': source });
    const realFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('path_ops.p'))!.path;
    const uri = uriOf(realFile);
    const readResult = applyRefactorResult(
      ws,
      getExtractMethodEdits(
        ws,
        uri,
        rangeOfSnippet(source, '^self.consume[$local.field]'),
        'readPart',
      ),
    );
    expect(readResult.error).toBeUndefined();
    expect(readResult.text).toContain('@readPart[local]\n  ^self.consume[$local.field]');
    expect(readResult.text).toContain('^self.readPart[$local]');

    const writeResult = applyRefactorResult(
      ws,
      getExtractMethodEdits(ws, uri, rangeOfSnippet(source, '$local.field[2]'), 'writePart'),
    );
    expect(writeResult.error).toContain('внешние локальные');

    const memberResult = applyRefactorResult(
      ws,
      getExtractMethodEdits(ws, uri, rangeOfSnippet(source, '^CSQL.ping[]'), 'memberPart'),
    );
    expect(memberResult.error).toBeUndefined();
    expect(memberResult.text).toContain('@memberPart[]\n  ^CSQL.ping[]');
    expect(memberResult.text).toContain('  ^self.memberPart[]\n');
  });

  it('passes a bare receiver as parameter when a local shadows the class property', () => {
    const source = `@CLASS
ShadowOps
@OPTIONS
locals

@GET_CSQL[]
  $result[1]

@run[]
  $CSQL[^hash::create[]]
  ^CSQL.ping[]
`;
    const { ws } = openRefactorWorkspace({ 'shadow_ops.p': source });
    const realFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('shadow_ops.p'))!.path;
    const result = applyRefactorResult(
      ws,
      getExtractMethodEdits(
        ws,
        uriOf(realFile),
        rangeOfSnippet(source, '^CSQL.ping[]'),
        'shadowPart',
      ),
    );
    expect(result.error).toBeUndefined();
    expect(result.text).toContain('@shadowPart[CSQL]\n  ^CSQL.ping[]');
    expect(result.text).toContain('  ^self.shadowPart[$CSQL]\n');
  });

  it('keeps bare class fields and builtin context out of parameters and declares per-method locals', () => {
    const fieldSource = `@CLASS
FieldOps
@OPTIONS
locals

@init[]
  $self.field[1]

@run[aParam]
  ^self.consume[$field;$env;$form:name;$status:rusage;$aParam]

@globalRun[aParam]
  ^self.consume[$globalField;$aParam]
`;
    const localsSource = `@CLASS
MethodLocalsOps

@run[aParam][locals]
  ^self.first[$aParam]
  $lTemp[$aParam + 1]
  ^self.consume[$lTemp]
`;
    const mainSource = `@main[]
  $globalField[1]
`;
    const { ws } = openRefactorWorkspace({
      'field_ops.p': fieldSource,
      'method_locals_ops.p': localsSource,
      'main.p': mainSource,
    });
    const fieldFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('field_ops.p'))!.path;
    const fieldResult = applyRefactorResult(
      ws,
      getExtractMethodEdits(
        ws,
        uriOf(fieldFile),
        rangeOfSnippet(
          fieldSource,
          '^self.consume[$field;$env;$form:name;$status:rusage;$aParam]',
        ),
        'consumePart',
      ),
    );
    expect(fieldResult.error).toBeUndefined();
    expect(fieldResult.text).toContain(
      '@consumePart[aParam]\n  ^self.consume[$field;$env;$form:name;$status:rusage;$aParam]',
    );
    expect(fieldResult.text).toContain('  ^self.consumePart[$aParam]\n');

    const globalResult = applyRefactorResult(
      ws,
      getExtractMethodEdits(
        ws,
        uriOf(fieldFile),
        rangeOfSnippet(fieldSource, '^self.consume[$globalField;$aParam]'),
        'globalPart',
      ),
    );
    expect(globalResult.error).toBeUndefined();
    expect(globalResult.text).toContain(
      '@globalPart[aParam]\n  ^self.consume[$globalField;$aParam]',
    );
    expect(globalResult.text).toContain('  ^self.globalPart[$aParam]\n');

    const localsFile = ws
      .getProjects()[0]!
      .getFiles()
      .find((f) => f.path.endsWith('method_locals_ops.p'))!.path;
    const localsResult = applyRefactorResult(
      ws,
      getExtractMethodEdits(
        ws,
        uriOf(localsFile),
        rangeFromOffsets(
          localsSource,
          localsSource.indexOf('^self.first'),
          localsSource.indexOf('^self.consume[$lTemp]') + '^self.consume[$lTemp]'.length,
        ),
        'localsPart',
      ),
    );
    expect(localsResult.error).toBeUndefined();
    expect(localsResult.text).toContain(
      '@localsPart[aParam][lTemp]\n  ^self.first[$aParam]\n  $lTemp[$aParam + 1]\n  ^self.consume[$lTemp]',
    );
  });

  it('rejects unsafe Extract Method selections and name conflicts', () => {
    const source = `@USE
base_ops.p
@CLASS
ChildOps
@BASE
BaseOps
@OPTIONS
locals

@run[aParam][lA;lB]
  $lA[1]
  $lB[2]
  ^self.send[$aParam]
  # ^self.send[$aParam]
`;
    const base = `@CLASS
BaseOps
@OPTIONS
locals

@existing[]
  $result[ok]
`;
    const { ws } = openRefactorWorkspace({ 'child_ops.p': source, 'base_ops.p': base });
    const realFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('child_ops.p'))!.path;
    const uri = uriOf(realFile);

    const multipleWrites = applyRefactorResult(
      ws,
      getExtractMethodEdits(
        ws,
        uri,
        rangeFromOffsets(
          source,
          source.indexOf('$lA[1]'),
          source.indexOf('$lB[2]') + '$lB[2]'.length,
        ),
        'part',
      ),
    );
    expect(multipleWrites.error).toContain('несколькими выходящими значениями');

    const earlyReturn = `@CLASS
ReturnOps
@run[]
  ^return[1]
  $result[2]
`;
    const { ws: ws2 } = openRefactorWorkspace({ 'return_ops.p': earlyReturn });
    const returnFile = ws2
      .getProjects()[0]!
      .getFiles()
      .find((f) => f.path.endsWith('return_ops.p'))!.path;
    const returned = applyRefactorResult(
      ws2,
      getExtractMethodEdits(
        ws2,
        uriOf(returnFile),
        rangeOfSnippet(earlyReturn, '^return[1]'),
        'part',
      ),
    );
    expect(returned.error).toContain('^return');

    expect(
      applyRefactorResult(
        ws,
        getExtractMethodEdits(
          ws,
          uri,
          rangeOfSnippet(source, '^self.send[$aParam]'),
          'existing',
        ),
      ).error,
    ).toContain('Имя уже занято');
    expect(
      applyRefactorResult(
        ws,
        getExtractMethodEdits(
          ws,
          uri,
          rangeOfSnippet(source, '^self.send[$aParam]'),
          'bad name',
        ),
      ).error,
    ).toContain('Недопустимое имя');
  });

  it('introduces a variable before the containing statement and in the selected branch only', () => {
    const source = `@CLASS
VarOps
@OPTIONS
locals

@run[aParam]
  $lLocal[1]
  $result[$lLocal + $aParam]
  $result[$lLocal + $aParam]

@branch[$ok]
  ^if($ok){
    $result[$self.a + $self.b]
  }{
    $result[0]
  }
`;
    const { ws } = openRefactorWorkspace({ 'var_ops.p': source });
    const realFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('var_ops.p'))!.path;
    const uri = uriOf(realFile);
    const exprRange = rangeOfSnippet(source, '$lLocal + $aParam');
    const result = applyRefactorResult(
      ws,
      getIntroduceVariableEdits(ws, uri, exprRange, 'lSum'),
    );
    expect(result.error).toBeUndefined();
    expect(result.text).toContain(
      '  $lSum[$lLocal + $aParam]\n  $result[$lSum]\n  $result[$lLocal + $aParam]',
    );
    expect(result.text).not.toContain('@run[aParam][lSum]');

    const branchRange = rangeOfSnippet(source, '$self.a + $self.b');
    const branchResult = applyRefactorResult(
      ws,
      getIntroduceVariableEdits(ws, uri, branchRange, 'lBranch'),
    );
    expect(branchResult.error).toBeUndefined();
    expect(branchResult.text).toContain(
      '  ^if($ok){\n    $lBranch[$self.a + $self.b]\n    $result[$lBranch]\n  }',
    );
  });

  it('expands an imprecise variable expression and adds a local header without @OPTIONS locals', () => {
    const source = `@CLASS
HeaderOps
@run[aParam]
  $lLocal[1]
  $result[$lLocal + $aParam]

@other[aParam][lFirst]
  $result[$lFirst + $aParam]
`;
    const { ws } = openRefactorWorkspace({ 'header_ops.p': source });
    const realFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('header_ops.p'))!.path;
    const uri = uriOf(realFile);
    const exprStart = source.indexOf('$lLocal + $aParam');
    const partial = rangeFromOffsets(
      source,
      exprStart + 1,
      source.indexOf('$aParam', exprStart) + 3,
    );
    const result = applyRefactorResult(
      ws,
      getIntroduceVariableEdits(ws, uri, partial, 'lSum'),
    );
    expect(result.error).toBeUndefined();
    expect(result.notice).toContain('расширено');
    expect(result.text).toContain('@run[aParam][lSum]');
    expect(result.text).toContain('  $lSum[$lLocal + $aParam]\n  $result[$lSum]');

    const range2 = rangeOfSnippet(source, '$lFirst + $aParam');
    const result2 = applyRefactorResult(
      ws,
      getIntroduceVariableEdits(ws, uri, range2, 'lSecond'),
    );
    expect(result2.error).toBeUndefined();
    expect(result2.text).toContain('@other[aParam][lFirst;lSecond]');
    expect(result2.text).toContain('  $lSecond[$lFirst + $aParam]\n  $result[$lSecond]');
  });

  it('uses call parameter boundaries for Introduce Variable', () => {
    const source = `@CLASS
ArgExtract
@OPTIONS
locals

@helper[aFirst;aSecond]
  $result[$aFirst $aSecond]

@run[aParam]
  $lOne[1]
  $result[^self.helper[$lOne + $aParam;$aParam]]
`;
    for (const call of [
      '^self.helper[$lOne + $aParam;$aParam]',
      '^self.helper[$lOne + $aParam][$aParam]',
    ]) {
      const text = source.replace('^self.helper[$lOne + $aParam;$aParam]', call);
      const { ws } = openRefactorWorkspace({ 'arg_extract.p': text });
      const file = ws.getProjects()[0]!.getFiles().find((candidate) =>
        candidate.path.endsWith('arg_extract.p'),
      )!.path;
      const result = applyRefactorResult(
        ws,
        getIntroduceVariableEdits(ws, uriOf(file), rangeOfSnippet(text, '$lOne + $aParam'), 'lSum'),
      );
      expect(result.error).toBeUndefined();
      expect(result.text).toContain('$lSum[$lOne + $aParam]');
      expect(result.text).toContain(call.replace('[$lOne + $aParam', '[$lSum'));
    }
    const quoted = source.replace(
      '^self.helper[$lOne + $aParam;$aParam]',
      '^self.helper["a;b";$aParam]',
    );
    const { ws } = openRefactorWorkspace({ 'arg_quotes.p': quoted });
    const file = ws.getProjects()[0]!.getFiles().find((candidate) =>
      candidate.path.endsWith('arg_quotes.p'),
    )!.path;
    const failed = getIntroduceVariableEdits(
      ws,
      uriOf(file),
      rangeOfSnippet(quoted, '"a;b"'),
      'lStr',
    );
    expect('error' in failed && failed.error).toContain('Выделите одно выражение');
    const round = source.replace(
      '^self.helper[$lOne + $aParam;$aParam]',
      '^self.helper("a;b";$aParam)',
    );
    const roundWs = openRefactorWorkspace({ 'arg_round.p': round });
    const roundFile = roundWs.ws.getProjects()[0]!.getFiles().find((candidate) =>
      candidate.path.endsWith('arg_round.p'),
    )!.path;
    const roundResult = applyRefactorResult(
      roundWs.ws,
      getIntroduceVariableEdits(roundWs.ws, uriOf(roundFile), rangeOfSnippet(round, '"a;b"'), 'lStr'),
    );
    expect(roundResult.error).toBeUndefined();
    expect(roundResult.text).toContain('$lStr["a;b"]');
  });

  it('rejects bad Introduce Variable selections and names', () => {
    const source = `@CLASS
BadVar
@OPTIONS
locals

@run[aParam]
  $lLocal[1]
  $result[$lLocal + $aParam]
`;
    const { ws } = openRefactorWorkspace({ 'bad_var.p': source });
    const realFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('bad_var.p'))!.path;
    const uri = uriOf(realFile);
    expect(
      applyRefactorResult(
        ws,
        getIntroduceVariableEdits(ws, uri, rangeOfSnippet(source, '$lLocal[1]'), 'lNew'),
      ).error,
    ).toContain('правую часть');
    expect(
      applyRefactorResult(
        ws,
        getIntroduceVariableEdits(
          ws,
          uri,
          rangeOfSnippet(source, '$lLocal + $aParam'),
          'aParam',
        ),
      ).error,
    ).toContain('Имя уже занято');
    expect(
      applyRefactorResult(
        ws,
        getIntroduceVariableEdits(
          ws,
          uri,
          rangeOfSnippet(source, '$lLocal + $aParam'),
          'lLocal',
        ),
      ).error,
    ).toContain('Имя уже занято');
    expect(
      applyRefactorResult(
        ws,
        getIntroduceVariableEdits(
          ws,
          uri,
          rangeOfSnippet(source, '$lLocal + $aParam'),
          '1bad',
        ),
      ).error,
    ).toContain('Недопустимое имя');
  });

  it('offers RefactorExtract code actions only for non-empty .p method selections', () => {
    const source = `@CLASS
ActionOps
@OPTIONS
locals

@run[aParam]
  $result[$aParam]
`;
    const template = `@main[]
  $result[ok]
`;
    const { ws } = openRefactorWorkspace({
      'action_ops.p': source,
      'views/page.pt': template,
    });
    const pFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('action_ops.p'))!.path;
    const ptFile = ws.getProjects()[0]!.getFiles().find((f) => f.path.endsWith('page.pt'))!.path;
    const project = ws.getProjects()[0]!;
    const pIndexed = project.getFiles().find((f) => f.path.endsWith('action_ops.p'))!;
    const getFiles = vi.spyOn(project, 'getFiles');
    const getOrm = vi.spyOn(project, 'getOrmFieldDeclarations');
    const actions = getRefactorCodeActionsForFile(
      project,
      pIndexed,
      rangeOfSnippet(source, '$aParam'),
    );
    expect(getFiles).not.toHaveBeenCalled();
    expect(getOrm).not.toHaveBeenCalled();
    getFiles.mockRestore();
    getOrm.mockRestore();
    expect(actions.map((action) => action.title)).toEqual([
      'Extract Method',
      'Introduce Variable',
    ]);
    expect(actions.every((action) => action.kind === CodeActionKind.RefactorExtract)).toBe(true);
    expect(actions[0]?.command?.command).toBe('parser3-apus.extractMethod');
    expect(actions[1]?.command?.command).toBe('parser3-apus.introduceVariable');
    expect(
      getRefactorCodeActionsForFile(project, pIndexed, rangeFromOffsets(source, 5, 5)),
    ).toEqual([]);
    const ptIndexed = project.getFiles().find((f) => f.path.endsWith('page.pt'))!;
    expect(
      getRefactorCodeActionsForFile(
        project,
        ptIndexed,
        rangeOfSnippet(template, '$result'),
      ),
    ).toEqual([]);
  });
});
