import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'url';
import { offsetToPosition } from '@parser3-apus/parser';
import { validateCatalog } from '@parser3-apus/catalog';
import type { Diagnostic } from 'vscode-languageserver/node';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  getDefinition,
  getDocumentLinks,
  WorkspaceManager,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-call-params-'));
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
  for (const [name, content] of Object.entries(files)) write(dir, name, content);
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return { dir, ws: new WorkspaceManager([dir], loaded.snapshot) };
}

function diagnose(
  ws: WorkspaceManager,
  filePath: string,
  ...rules: string[]
): Diagnostic[] {
  const file = ws.findFileByUri(uriOf(filePath))!;
  const project = ws.getProjects()[0];
  return collectDiagnostics({
    file,
    project,
    rules: onlyRules(...rules),
  });
}

function uriOf(file: string): string {
  return pathToFileURL(fs.realpathSync(file)).href;
}

function positionAt(file: string, needle: string, occurrence = 0, delta = 0) {
  const text = fs.readFileSync(file, 'utf8');
  let index = -1;
  for (let i = 0; i <= occurrence; i++) {
    index = text.indexOf(needle, index + 1);
    if (index < 0) throw new Error(`needle not found: ${needle}`);
  }
  return offsetToPosition(text, index + delta);
}

describe('call parameters integration', () => {
  it('does not treat long square parameter lists before a block as local names', () => {
    const { dir, ws } = openWorkspace({
      'page.p': [
        '@CLASS',
        'Page',
        '@OPTIONS',
        'locals',
        '@run[]',
        '  ^helper[a][b][c]{',
        '    $c',
        '  }',
        '  ^helper[a;b;c]{',
        '    $c',
        '  }',
        '',
        '@helper[aFirst;aSecond;aThird]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    const diagnostics = diagnose(ws, path.join(dir, 'page.p'), 'undefined-local');
    expect(diagnostics).toHaveLength(2);
    for (const diagnostic of diagnostics) {
      expect(diagnostic.message).toContain('$c');
    }
  });

  it('binds foreach, select and method locals for split bracket groups', () => {
    const { ws } = openWorkspace({
      'page.p': [
        '@CLASS',
        'Page',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $lList[^array::create[]]',
        '  ^lList.foreach[k][v]{',
        '    $k',
        '    $v',
        '  }',
        '  ^lList.select[k][v]($v.eq(1))',
        '  ^helper[a][b]{',
        '    $a',
        '    $b',
        '  }',
        '',
        '@helper[aFirst;aSecond]',
        '  $result[ok]',
        '',
      ].join('\n'),
    });
    const file = path.join(ws.getProjects()[0].root, 'page.p');
    expect(diagnose(ws, file, 'undefined-local')).toEqual([]);
  });

  it('does not treat a foreach body as an option argument', () => {
    const target = [
      '@CLASS',
      'Target',
      '@OPTIONS',
      'locals',
      '@consume[aOptions]',
      '## aOptions.limit(10) — лимит.',
      '  $aOptions.limit',
      '  $result[ok]',
      '',
    ].join('\n');
    const caller = [
      '@USE',
      'target.p',
      '@CLASS',
      'Caller',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $lOpts[$.limti(1)]',
      '  $lHash[^hash::create[]]',
      '  ^lHash.foreach[k;v]{$lOpts}',
      '  ^Target:consume[$lOpts]',
      '  $result[ok]',
      '',
    ].join('\n');
    const { dir, ws } = openWorkspace({ 'target.p': target, 'caller.p': caller });
    const diagnostics = diagnose(ws, path.join(dir, 'caller.p'), 'option-key');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('Метод @consume не принимает опцию «aOptions.limti»');
  });

  it('checks ORM option keys equally in [a;b] and [a][b] forms', () => {
    const model = [
      '@CLASS',
      'Item',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  ^self.addFields[',
      '    $.login[$.dbField[login]]',
      '    $.limit[$.dbField[limit]]',
      '    $.status[$.dbField[status]]',
      '  ]',
      '@defaults[]',
      '  $result[ok]',
      '',
    ].join('\n');
    const caller = [
      '@USE',
      'model.p',
      '@CLASS',
      'Caller',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $self.model[^Item::create[]]',
      '  ^self.model.new[$data;$.logn(1)]',
      '  ^self.model.new[$data][$.logn(1)]',
      '  ^self.model.modify[$id;$.limti(1)]',
      '  ^self.model.modify[$id][$.limti(1)]',
      '  $result[ok]',
      '',
    ].join('\n');
    const { dir, ws } = openWorkspace({ 'model.p': model, 'caller.p': caller });
    const diagnostics = diagnose(ws, path.join(dir, 'caller.p'), 'option-key');
    const suggestions = diagnostics
      .map((item) => (item.data as { suggestion?: string } | undefined)?.suggestion)
      .filter(Boolean)
      .sort();
    expect(suggestions).toEqual(['limit', 'limit', 'login', 'login']);
  });

  it('checks documented options equally in [data;$.opt] and [data][$.opt] forms', () => {
    const target = [
      '@CLASS',
      'Target',
      '@OPTIONS',
      'locals',
      '',
      '@consume[aData;aOptions]',
      '## aOptions.limit(10) — лимит.',
      '  $aOptions.limit',
      '  $result[ok]',
      '',
    ].join('\n');
    const caller = [
      '@USE',
      'target.p',
      '@CLASS',
      'Caller',
      '@OPTIONS',
      'locals',
      '@run[$data]',
      '  ^Target:consume[$data;$.limti(1)]',
      '  ^Target:consume[$data][$.limti(1)]',
      '  $result[ok]',
      '',
    ].join('\n');
    const { dir, ws } = openWorkspace({ 'target.p': target, 'caller.p': caller });
    const diagnostics = diagnose(ws, path.join(dir, 'caller.p'), 'option-key');
    expect(diagnostics).toHaveLength(2);
    for (const diagnostic of diagnostics) {
      expect(diagnostic.message).toContain('Метод @consume не принимает опцию «aOptions.limti»');
      expect((diagnostic.data as { suggestion?: string } | undefined)?.suggestion).toBe('limit');
    }
  });

  it('finds route targets in assign[pattern][target] form', () => {
    const controller = [
      '@CLASS',
      'Controller',
      '',
      '@/hello[]',
      '  $result[ok]',
      '',
      '@run[]',
      '  ^self.router.assign[hello;hello]',
      '  ^self.router.assign[hello][hello]',
      '',
    ].join('\n');
    const { dir, ws } = openWorkspace({ 'controller.p': controller });
    const file = path.join(dir, 'controller.p');
    const first = getDefinition(
      ws,
      uriOf(file),
      positionAt(file, ';hello]', 0, 1),
    );
    const second = getDefinition(ws, uriOf(file), positionAt(file, '[hello]\n', 0, 1));
    expect(first.map((item) => item.range.start.line)).toEqual([3]);
    expect(second.map((item) => item.range.start.line)).toEqual([3]);
  });

  it('registers addField from round, square and option parameters', () => {
    const fileText = [
      '@CLASS',
      'Item',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  ^self.addField("login")',
      '  ^self.addField[limit]',
      '  ^self.addField[status;$.dbField[status]]',
      '  $result[ok]',
      '@run[]',
      '  $result[$self.login $self.limit $self.status]',
      '',
    ].join('\n');
    const { dir, ws } = openWorkspace({ 'model.p': fileText });
    const file = path.join(dir, 'model.p');
    for (const [name, line] of [
      ['login', 5],
      ['limit', 6],
      ['status', 7],
    ] as const) {
      const definitions = getDefinition(
        ws,
        uriOf(file),
        positionAt(file, `$self.${name}`, 0, '$self.'.length + 1),
      );
      expect(definitions.map((item) => item.range.start.line), name).toEqual([line]);
    }
  });

  it('resolves assignModule with options after a semicolon-separated class def', () => {
    const files = {
      'module.p': [
        '@CLASS',
        'ModModule',
        '@OPTIONS',
        'locals',
        '@ping[]',
        '  $result[pong]',
        '',
      ].join('\n'),
      'host.p': [
        '@CLASS',
        'Host',
        '@OPTIONS',
        'locals',
        '@create[aOptions]',
        '  ^self.assignModule[mod;module.p@ModModule][$aOptions]',
        '  ^self.assignModule[other][module.p@ModModule][$aOptions]',
        '@run[]',
        '  $result[^self.mod.ping[] ^self.other.ping[]]',
        '',
      ].join('\n'),
    };
    const { dir, ws } = openWorkspace(files);
    const host = path.join(dir, 'host.p');
    const moduleFile = path.join(dir, 'module.p');
    for (const needle of ['self.mod.ping', 'self.other.ping']) {
      const definitions = getDefinition(
        ws,
        uriOf(host),
        positionAt(host, needle, 0, needle.length),
      );
      expect(definitions.map((item) => item.uri), needle).toEqual([uriOf(moduleFile)]);
    }
  });

  it('resolves template paths and context keys for both render/include group forms', () => {
    const files = {
      'part.pt': '@main[]\n<div>part</div>\n',
      'page.pt': [
        '@main[]',
        '<div>',
        '^include[part.pt;$.ti[Hello]]',
        '^render[part.pt][$.ti[Hello]]',
        '</div>',
        '',
      ].join('\n'),
    };
    const { dir, ws } = openWorkspace(files);
    const page = path.join(dir, 'page.pt');
    const file = ws.findFileByUri(uriOf(page))!;
    const project = ws.getProjects()[0];
    const links = getDocumentLinks(file, project);
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.target).toContain('part.pt');
    }
    const text = fs.readFileSync(page, 'utf8');
    let offset = -1;
    while ((offset = text.indexOf('$.ti', offset + 1)) >= 0) {
      const key = project.findTemplateContextKeyByRange(file, {
        start: offset + 2,
        end: offset + 4,
      });
      expect(key?.name).toBe('ti');
    }
  });
});
