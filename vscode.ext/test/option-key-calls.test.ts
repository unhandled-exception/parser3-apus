import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'url';
import { validateCatalog } from '@parser3-apus/catalog';
import { parse } from '@parser3-apus/parser';
import type { CodeAction, Diagnostic } from 'vscode-languageserver/node';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  getCodeActionsForFile,
  WorkspaceManager,
} from '../packages/server/src';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-option-calls-'));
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

function write(root: string, relative: string, content: string): string {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function setup(): {
  ws: WorkspaceManager;
  target: string;
  wrapper: string;
  calls: string;
  bodyChecks: string;
} {
  const dir = tmpDir();
  const cfg = tmpDir();
  const target = write(
    dir,
    'target.p',
    [
      '@CLASS',
      'Target',
      '@OPTIONS',
      'locals',
      '',
      '@method[aOptions]',
      '## aOptions.limit(10) — лимит.',
      '## aOptions.where{SQL} — условие.',
      '  $aOptions.limit',
      '  $aOptions.where',
      '  $result[ok]',
      '',
      '@open[aOptions]',
      '## aOptions.known — известная опция.',
      '  $self._saved[$aOptions]',
      '  $result[ok]',
      '',
      '@emptyClosed[aOptions]',
      '  $result[ok]',
      '',
      '@CLASS',
      'Router',
      '@OPTIONS',
      'locals',
      '',
      '@create[]',
      '  $result[ok]',
      '',
      '@assign[path;aOptions]',
      '## aOptions.allowedKey — ключ маршрута.',
      '  $result[ok]',
      '',
      '',
    ].join('\n'),
  );
  const wrapper = write(
    dir,
    'wrapper.p',
    [
      '@USE',
      'target.p',
      '@CLASS',
      'Wrapper',
      '@OPTIONS',
      'locals',
      '',
      '@viaParam[aOptions]',
      '  $aOptions.otherKey',
      '  ^Target:method[$aOptions]',
      '',
      '@viaLocal[]',
      '  $lOpts[$.limit(1) $.badKey(2)]',
      '  ^Target:method[$lOpts]',
      '  ^Target:method[$lOpts]',
      '',
      '@viaAlias[aOptions]',
      '  $lOpts[$aOptions]',
      '  $lOpts[$.limit(1)]',
      '  $lOpts[$.badAlias(2)]',
      '  ^Target:method[$lOpts]',
      '',
      '@literalCalls[]',
      '  ^Target:method[$.limit(1)]',
      '  ^Target:method[$.bogus(1)]',
      '  ^Target:method[$.limti(1)]',
      '',
      '@openCall[]',
      '  ^Target:open[$.anything(1)]',
      '',
      '@emptyClosedCall[]',
      '  ^Target:emptyClosed[$.anything(1)]',
      '',
      '@render[path;aOptions]',
      '## aOptions.allowedKey — ключ render.',
      '  $result[ok]',
      '',
      '@include[path;aOptions]',
      '## aOptions.allowedKey — ключ include.',
      '  $result[ok]',
      '',
      '@exceptions[]',
      '  $router[^Router::create[]]',
      '  ^self.render[path][$.bogus(1)]',
      '  ^self.include[path][$.bogus(1)]',
      '  ^router.assign[path;$.bogus(1)]',
      '',
      '',
    ].join('\n'),
  );
  write(
    dir,
    'multi_a.p',
    [
      '@CLASS',
      'Multi',
      '@OPTIONS',
      'partial',
      '',
      '@pick[aOptions]',
      '## aOptions.alpha — часть A.',
      '  $result[ok]',
      '',
      '@pickOpen[aOptions]',
      '## aOptions.gamma — часть A.',
      '  $result[ok]',
      '',
    ].join('\n'),
  );
  const calls = write(
    dir,
    'multi_b.p',
    [
      '@CLASS',
      'Multi',
      '@OPTIONS',
      'partial',
      '',
      '@pick[aOptions]',
      '## aOptions.beta — часть B.',
      '  $result[ok]',
      '',
      '@pickOpen[aOptions]',
      '  $self._save[$aOptions]',
      '  $result[ok]',
      '',
      '@CLASS',
      'CallMulti',
      '@OPTIONS',
      'locals',
      '',
      '@run[]',
      '  ^Multi:pick[$.bogus(1)]',
      '  ^Multi:pickOpen[$.bogus(1)]',
      '',
    ].join('\n'),
  );
  const bodyChecks = write(
    dir,
    'body_checks.p',
    [
      '@CLASS',
      'BodyChecks',
      '@OPTIONS',
      'locals',
      '',
      '@run[aOptions]',
      '## aOptions.limit — лимит.',
      '  $aOptions.lmit[1]',
      '  $self.model[^Model::create[]]',
      '  ^self.model.new[$.IsAdmin(true)]',
      '',
      '@CLASS',
      'Model',
      '@OPTIONS',
      'locals',
      '@create[]',
      '  ^self.addFields[$.isAdmin[]]',
      '',
    ].join('\n'),
  );
  const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
  expect(loaded.errors).toEqual([]);
  return {
    ws: new WorkspaceManager([dir], loaded.snapshot),
    target,
    wrapper,
    calls,
    bodyChecks,
  };
}

function diagnose(ws: WorkspaceManager, filePath: string): Diagnostic[] {
  const { file, project } = ws.locate(pathToFileURL(fs.realpathSync(filePath)).href);
  expect(file).toBeDefined();
  expect(project).toBeDefined();
  return collectDiagnostics({
    file: file!,
    project,
    rules: onlyRules('option-key'),
  }).filter((item) => item.code === 'option-key');
}

function actionsAt(
  ws: WorkspaceManager,
  filePath: string,
  diagnostic: Diagnostic,
  diagnostics: Diagnostic[],
): CodeAction[] {
  const { file, project } = ws.locate(pathToFileURL(fs.realpathSync(filePath)).href);
  return getCodeActionsForFile(
    project,
    file!,
    diagnostic.range.start,
    diagnostics,
  );
}

describe('option-key diagnostics for call option arguments', () => {
  it('reports unknown literal keys with sorted allowed options and offers a typo quick fix', () => {
    const { ws, wrapper } = setup();
    const diagnostics = diagnose(ws, wrapper);
    const callDiagnostics = diagnostics.filter(
      (item) => item.message.includes('не принимается методом'),
    );
    expect(callDiagnostics).toHaveLength(7);
    const byLine = (line: number) =>
      callDiagnostics.find((item) => item.range.start.line === line)!;
    expect(byLine(24).message).toBe(
      'Ключ «bogus» не принимается методом @method; допустимые: limit, where',
    );
    expect(byLine(25).message).toContain('Ключ «limti» не принимается методом @method');
    const actions = actionsAt(ws, wrapper, byLine(25), diagnostics);
    const replace = actions.find((action) => action.title === 'Заменить на «limit»');
    expect(replace).toBeDefined();
    expect(
      replace?.edit?.changes?.[pathToFileURL(fs.realpathSync(wrapper)).href]?.[0],
    ).toMatchObject({ newText: 'limit' });
    expect(byLine(31).message).toBe(
      'Ключ «anything» не принимается методом @emptyClosed; допустимые: —',
    );
    expect(diagnostics.some((item) => item.range.start.line === 28)).toBe(false);
  });

  it('checks tracked locals and parameters at every call site', () => {
    const { ws, wrapper } = setup();
    const text = fs.readFileSync(wrapper, 'utf8');
    const diagnostics = diagnose(ws, wrapper).filter(
      (item) => item.message.includes('не принимается методом'),
    );
    const lines = diagnostics.map((item) => item.range.start.line);
    expect(lines).toEqual([9, 13, 14, 20, 24, 25, 31]);
    expect(diagnostics[0]?.message).toBe(
      'Ключ «otherKey» не принимается методом @method; допустимые: limit, where',
    );
    expect(diagnostics[1]?.message).toBe(
      'Ключ «badKey» не принимается методом @method; допустимые: limit, where',
    );
    expect(diagnostics[2]?.message).toBe(diagnostics[1]?.message);
    const bodyLine = text.split('\n')[13]!;
    expect(
      bodyLine.slice(
        diagnostics[1]!.range.start.character,
        diagnostics[1]!.range.end.character,
      ),
    ).toBe('$lOpts');
    expect(diagnostics[3]?.message).toBe(
      'Ключ «badAlias» не принимается методом @method; допустимые: limit, where',
    );
    expect(diagnostics[4]?.message).toContain('Ключ «bogus»');
    expect(diagnostics[5]?.message).toContain('Ключ «limti»');
    expect(diagnostics[6]?.message).toContain('Ключ «anything»');
    expect(diagnostics[6]?.message).toContain('допустимые: —');
  });

  it('accepts keys read through method calls on option values in the target method', () => {
    const dir = tmpDir();
    const cfg = tmpDir();
    write(
      dir,
      'chunks.p',
      [
        '@CLASS',
        'Chunks',
        '@OPTIONS',
        'locals',
        '',
        '@parallelChunks[aOptions]',
        '  ^if(^aOptions.all.bool(false)){$result[all]}',
        '  ^if(^aOptions.contains[monthes]){$result[monthes]}',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const caller = write(
      dir,
      'caller.p',
      [
        '@USE',
        'chunks.p',
        '@CLASS',
        'Caller',
        '@OPTIONS',
        'locals',
        '',
        '@run[bAll]',
        '  ^Chunks:parallelChunks[$.all($bAll) $.monthes[1]]',
        '  ^Chunks:parallelChunks[$.all($bAll) $.bogus(1)]',
        '  $result[ok]',
        '',
      ].join('\n'),
    );
    const loaded = validateCatalog({ projectRoots: [dir], configDir: cfg });
    expect(loaded.errors).toEqual([]);
    const ws = new WorkspaceManager([dir], loaded.snapshot);
    const diagnostics = diagnose(ws, caller);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toBe(
      'Ключ «bogus» не принимается методом @parallelChunks; допустимые: all, monthes',
    );
  });

  it('unions partial receiver candidates and skips open candidate sets', () => {
    const { ws, calls } = setup();
    const diagnostics = diagnose(ws, calls);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toBe(
      'Ключ «bogus» не принимается методом @pick; допустимые: alpha, beta',
    );
  });

  it('keeps render/include/router.assign hash context excluded', () => {
    const { ws, wrapper } = setup();
    const diagnostics = diagnose(ws, wrapper);
    expect(
      diagnostics.filter((item) => item.range.start.line >= 40),
    ).toEqual([]);
  });

  it('keeps existing documented-option and ORM checks', () => {
    const { ws, bodyChecks } = setup();
    const diagnostics = diagnose(ws, bodyChecks);
    expect(diagnostics.some((item) => item.message.includes('документированной опцией'))).toBe(true);
    expect(diagnostics.some((item) => item.message.includes('данных ORM'))).toBe(true);
  });

  it('supports nolint and suppression quick fixes', async () => {
    const { ws, wrapper } = setup();
    const text = fs.readFileSync(wrapper, 'utf8');
    const diagnostics = diagnose(ws, wrapper);
    const target = diagnostics.find((item) => item.message.includes('Ключ «bogus»'))!;
    const actions = actionsAt(ws, wrapper, target, diagnostics);
    expect(actions.map((action) => action.title)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Подавить правило «option-key»'),
      ]),
    );
    const suppressed = text.replace(
      '@CLASS\nWrapper',
      '@CLASS\nWrapper\n# nolint: option-key',
    );
    await ws.updateOpenDocumentAsync(
      pathToFileURL(fs.realpathSync(wrapper)).href,
      suppressed,
      parse(suppressed, { file: wrapper }),
    );
    expect(diagnose(ws, wrapper)).toEqual([]);
  });
});
