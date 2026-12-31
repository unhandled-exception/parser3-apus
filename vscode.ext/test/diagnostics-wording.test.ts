import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'url';
import { validateCatalog } from '@parser3-apus/catalog';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  WorkspaceManager,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-wording-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function onlyRules(...enabled: string[]): DiagnosticRuleSettings {
  const result = {} as Record<string, string>;
  for (const id of Object.keys(DEFAULT_DIAGNOSTIC_RULES)) {
    result[id] = enabled.includes(id) ? 'warning' : 'off';
  }
  return result as DiagnosticRuleSettings;
}

function openWorkspace(files: Record<string, string>): {
  dir: string;
  ws: WorkspaceManager;
} {
  const dir = tmpDir();
  const cfg = tmpDir();
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return { dir, ws: new WorkspaceManager([dir], loaded.snapshot) };
}

function diagnose(ws: WorkspaceManager, filePath: string, ...rules: string[]) {
  const file = ws.findFileByUri(pathToFileURL(fs.realpathSync(filePath)).href)!;
  const project = ws.getProjects()[0];
  return collectDiagnostics({ file, project, rules: onlyRules(...rules) });
}

describe('diagnostic wording', () => {
  it('uses active voice for local diagnostics and explains call-vs-construct', () => {
    const { dir, ws } = openWorkspace({
      'wording.p': [
        '@CLASS',
        'Wording',
        '@OPTIONS',
        'locals',
        '',
        '@run[aParam]',
        '## aParam — параметр.',
        '## aParamm — опечатка.',
        '# bad marker',
        '  $self.field[1]',
        '  $lOpts[^hash::create[]]',
        '  ^if($lOpts.contains[action]){$result[ok]}',
        '  $result[$field $missing]',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(
      ws,
      path.join(dir, 'wording.p'),
      'undefined-local',
      'implicit-self-field',
      'call-vs-construct',
      'method-doc-args',
      'method-doc-marker',
    );
    const byCode = (code: string) =>
      diagnostics.find((diagnostic) => diagnostic.code === code);
    expect(byCode('undefined-local')?.message).toBe(
      'В\u00a0методе @run нет локальной переменной «$missing»; Parser3 молча подставит void, поле или junction',
    );
    expect(byCode('implicit-self-field')?.message).toBe(
      'Метод читает «$field» из $self: в\u00a0классе с\u00a0@OPTIONS locals нет локального присваивания; укажите «$self.field» явно',
    );
    expect(byCode('call-vs-construct')?.message).toBe(
      'Запись «contains» без «^»\u00a0— это присваивание полю или ключу хеша, а\u00a0не вызов: метод не выполнится. Используйте «^…contains…»',
    );
    expect(byCode('method-doc-args')?.message).toBe(
      'Документация аргумента «aParamm» указывает на несуществующий параметр метода @run; возможно, имелось в\u00a0виду «aParam»',
    );
    expect(byCode('method-doc-marker')?.message).toBe(
      'В документации метода @run используйте «##» вместо одиночного «#»',
    );
  });

  it('validates call options against actual usage instead of documentation', () => {
    const { dir, ws } = openWorkspace({
      'firewall.p': [
        '@CLASS',
        'Firewall',
        '@OPTIONS',
        'locals',
        '',
        '@print_firewall[aFirewall;aOptions]',
        '## aOptions.showNewButton(false) — кнопка.',
        '## aOptions.accentedIP — не читается.',
        '  $lShowNewButton(^aOptions.showNewButton.bool(false))',
        '  $result[ok]',
        '',
        '@noDocs[aOptions]',
        '  $result[ok]',
        '',
        '@custom[aQueryOptions]',
        '  $aQueryOptions.known',
        '  $result[ok]',
        '',
        '@relay[aFirewall;aOptions]',
        '## aOptions.docOnly — не читается и не пробрасывается.',
        '  ^Firewall:print_firewall[$aFirewall;$aOptions]',
        '  $result[ok]',
        '',
        '@open[aOptions]',
        '  $self._saved[$aOptions]',
        '  $result[ok]',
        '',
        '@run[$firewall;$accentedIP]',
        '  ^Firewall:print_firewall[$firewall;$.showNewButton(true) $.accentedIP[$accentedIP]]',
        '  ^Firewall:noDocs[$.anything(1)]',
        '  ^Firewall:custom[$.anything(1)]',
        '  ^Firewall:relay[$firewall;$.docOnly(1)]',
        '  ^Firewall:open[$.anything(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(ws, path.join(dir, 'firewall.p'), 'option-key');
    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
      'Метод @print_firewall не принимает опцию «aOptions.accentedIP»; допустимые опции: aOptions.showNewButton',
      'Метод @noDocs не принимает опцию «aOptions.anything»; допустимые опции: —',
      'Метод @custom не принимает опцию «aQueryOptions.anything»; допустимые опции: aQueryOptions.known',
      'Метод @relay не принимает опцию «aOptions.docOnly»; допустимые опции: aOptions.showNewButton',
    ]);
    expect(diagnostics.map((diagnostic) => diagnostic.range.start.line)).toEqual([28, 29, 30, 31]);
  });

  it('uses active voice for ORM field and option-key messages', () => {
    const { dir, ws } = openWorkspace({
      'model.p': [
        '@CLASS',
        'Model',
        '@OPTIONS',
        'locals',
        '@create[]',
        '  ^self.addFields[$.isAdmin[] $.login[] $.limit[]]',
        '@defaults[]',
        '  $self._defaultOrderBy[$.limti[asc]]',
        '',
      ].join('\n'),
      'caller.p': [
        '@USE',
        'model.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[aOptions]',
        '## aOptions.limit — лимит.',
        '  $self.model[^Model::create[]]',
        '  ^self.model.new[$.IsAdmin(true)]',
        '  ^self.model.all[$filter][$.orderBy[$.limti[asc]] $.groupBy[$.logni[asc]]]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(ws, path.join(dir, 'caller.p'), 'option-key');
    const messages = diagnostics.map((diagnostic) => diagnostic.message);
    expect(messages).toContain(
      'Поле ORM «IsAdmin» отсутствует в\u00a0модели; возможно, имелось в\u00a0виду «isAdmin»',
    );
    expect(messages).toContain(
      'Ключ orderBy «limti» отсутствует в\u00a0полях модели; возможно, имелось в\u00a0виду «limit»',
    );
    expect(messages).toContain(
      'Ключ groupBy «logni» отсутствует в\u00a0полях модели; возможно, имелось в\u00a0виду «login»',
    );
    const defaults = diagnose(ws, path.join(dir, 'model.p'), 'option-key');
    expect(defaults.map((diagnostic) => diagnostic.message)).toContain(
      'Ключ _defaultOrderBy «limti» отсутствует в\u00a0полях модели; возможно, имелось в\u00a0виду «limit»',
    );
  });
});
