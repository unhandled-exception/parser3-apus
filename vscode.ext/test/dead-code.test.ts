import { describe, expect, it } from 'vitest';
import { parse } from '@parser3-apus/parser';
import type { Diagnostic } from 'vscode-languageserver/node';
import {
  collectDiagnostics,
  DEFAULT_DIAGNOSTIC_RULES,
  DIAGNOSTIC_RULE_IDS,
  DiagnosticRuleSettings,
  IndexedFile,
  LOCAL_DIAGNOSTIC_RULE_IDS,
  SUPPRESSIBLE_RULES,
} from '../packages/server/src';

function fileOf(text: string, filePath = 'snippet.p'): IndexedFile {
  return {
    path: filePath,
    uri: `file:///${filePath}`,
    text,
    parse: parse(text, { file: filePath }),
    external: false,
  };
}

function onlyRules(...enabled: string[]): DiagnosticRuleSettings {
  const result = {} as Record<string, string>;
  for (const id of Object.keys(DEFAULT_DIAGNOSTIC_RULES)) {
    result[id] = enabled.includes(id) ? 'warning' : 'off';
  }
  return result as DiagnosticRuleSettings;
}

function diagnose(
  text: string,
  rules: DiagnosticRuleSettings,
  filePath = 'snippet.p',
): Diagnostic[] {
  return collectDiagnostics({ file: fileOf(text, filePath), rules });
}

function onlyCode(diagnostics: Diagnostic[], code: string): Diagnostic[] {
  return diagnostics.filter((item) => item.code === code);
}

describe('dead-code rule settings', () => {
  it('registers local suppressible rules with warning and information defaults', () => {
    for (const rule of ['unreachable-code', 'unused-local'] as const) {
      expect(DIAGNOSTIC_RULE_IDS).toContain(rule);
      expect(LOCAL_DIAGNOSTIC_RULE_IDS.has(rule)).toBe(true);
      expect(SUPPRESSIBLE_RULES.has(rule)).toBe(true);
    }
    expect(DEFAULT_DIAGNOSTIC_RULES['unreachable-code']).toBe('warning');
    expect(DEFAULT_DIAGNOSTIC_RULES['unused-local']).toBe('information');
    const unreachable = onlyCode(
      diagnose(['^return[]', '$after[1]', ''].join('\n'), DEFAULT_DIAGNOSTIC_RULES),
      'unreachable-code',
    );
    expect(unreachable).toHaveLength(1);
    expect(unreachable[0]).toMatchObject({
      severity: 2,
      source: 'parser3-apus',
      message:
        'Код после ^return не\u00a0выполнится: удалите его или измените ранний выход',
    });
    const unused = onlyCode(
      diagnose(
        ['@CLASS', 'C', '@OPTIONS', 'locals', '@run[]', '  $lVar[1]', ''].join('\n'),
        DEFAULT_DIAGNOSTIC_RULES,
      ),
      'unused-local',
    );
    expect(unused).toHaveLength(1);
    expect(unused[0]).toMatchObject({
      severity: 3,
      source: 'parser3-apus',
      message:
        'Локальная переменная «$lVar» не\u00a0используется: удалите её или используйте значение',
    });
    expect(
      diagnose(
        ['^return[]', '$after[1]', ''].join('\n'),
        { ...DEFAULT_DIAGNOSTIC_RULES, 'unreachable-code': 'off' },
      ).filter((item) => item.code === 'unreachable-code'),
    ).toEqual([]);
    expect(
      diagnose(
        ['@CLASS', 'C', '@OPTIONS', 'locals', '@run[]', '  $lVar[1]', ''].join('\n'),
        { ...DEFAULT_DIAGNOSTIC_RULES, 'unused-local': 'off' },
      ).filter((item) => item.code === 'unused-local'),
    ).toEqual([]);
  });
});

describe('unreachable-code diagnostics', () => {
  it('reports code after unconditional return, throw, break and continue in the same block', () => {
    const text = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@ret[]',
      '  ^return[1]',
      '  $a[1]',
      '@thr[]',
      '  ^throw[x;y]',
      '  $b[1]',
      '@loops[]',
      '  ^foreach[$items;item]{',
      '    ^break[]',
      '    $c[1]',
      '  }',
      '  ^while($flag){',
      '    ^continue',
      '    $d[1]',
      '  }',
      '',
    ].join('\n');
    const diagnostics = onlyCode(diagnose(text, onlyRules('unreachable-code')), 'unreachable-code');
    expect(diagnostics).toHaveLength(4);
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([6, 9, 13, 17]);
    expect(diagnostics.map((item) => item.message)).toEqual([
      'Код после ^return не\u00a0выполнится: удалите его или измените ранний выход',
      'Код после ^throw не\u00a0выполнится: удалите его или измените ранний выход',
      'Код после ^break не\u00a0выполнится: удалите его или измените ранний выход',
      'Код после ^continue не\u00a0выполнится: удалите его или измените ранний выход',
    ]);
  });

  it('ignores conditional exits and exits nested in arguments or conditions', () => {
    const text = [
      '^while($flag){',
      '  ^break[1]',
      '  $a[1]',
      '  ^continue[$cond]',
      '  $b[1]',
      '}',
      '^while($flag){',
      '  ^break[]',
      '  $c[1]',
      '}',
      '^while($flag){',
      '  ^continue',
      '  $d[1]',
      '}',
      '$x[^return[]]',
      '$afterAssign[1]',
      '^foo[^return[]]',
      '$afterCall[1]',
      '^if(^return[]){$branch[1]}',
      '$afterCondition[1]',
      '',
    ].join('\n');
    const diagnostics = onlyCode(diagnose(text, onlyRules('unreachable-code')), 'unreachable-code');
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([8, 12]);
  });

  it('analyzes nested blocks independently and does not mark outer code after nested constructions', () => {
    const text = [
      '^if($flag){',
      '  ^return[]',
      '  $inside[1]',
      '}',
      '$outer[1]',
      '^if($flag){',
      '  $inner[1]',
      '}',
      '$outerAfter[1]',
      '^try{',
      '  ^throw[x;y]',
      '  $inTry[1]',
      '}{',
      '  $catch[1]',
      '  ^return[1]',
      '  $inCatch[1]',
      '}{',
      '  ^continue',
      '  $inFinally[1]',
      '}',
      '',
    ].join('\n');
    const diagnostics = onlyCode(diagnose(text, onlyRules('unreachable-code')), 'unreachable-code');
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([2, 11, 15, 18]);
  });

  it('ignores comments, whitespace and directives after an exit', () => {
    const commentsOnly = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  ^return[]',
      '# comment',
      '  ',
      '',
    ].join('\n');
    expect(onlyCode(diagnose(commentsOnly, onlyRules('unreachable-code')), 'unreachable-code')).toEqual([]);
    const withCode = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  ^return[]',
      '# comment',
      '',
      '  $after[1]',
    ].join('\n');
    const diagnostics = onlyCode(diagnose(withCode, onlyRules('unreachable-code')), 'unreachable-code');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.range).toEqual({
      start: { line: 8, character: 2 },
      end: { line: 8, character: '$after[1]'.length + 2 },
    });
    const semicolon = onlyCode(
      diagnose('^return[]; $after[1]\n', onlyRules('unreachable-code')),
      'unreachable-code',
    );
    expect(semicolon).toHaveLength(1);
    expect(semicolon[0]?.range).toEqual({
      start: { line: 0, character: '^return[]; '.length },
      end: { line: 0, character: '^return[]; $after[1]'.length },
    });
  });

  it('ignores ^rem blocks in unreachable-code', () => {
    const text = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $rem[1]',
      '  ^rem{',
      '    ^return[]',
      '    $after[1]',
      '  }',
      '  $result[ok]',
      '',
    ].join('\n');
    expect(onlyCode(diagnose(text, onlyRules('unreachable-code')), 'unreachable-code')).toEqual([]);
    const afterExit = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  ^return[]',
      '  ^rem{ old }',
      '  $result[after]',
      '',
    ].join('\n');
    const afterDiagnostics = onlyCode(
      diagnose(afterExit, onlyRules('unreachable-code')),
      'unreachable-code',
    );
    expect(afterDiagnostics).toHaveLength(1);
    expect(afterDiagnostics[0]?.range.start.line).toBe(7);
  });

  it('analyzes top-level .pt content when helper methods are declared', () => {
    const template = [
      '$lUnused[1]',
      '^return[]',
      'after',
      '@from[]',
      '  $result[ok]',
      '',
    ].join('\n');
    const diagnostics = diagnose(
      template,
      onlyRules('unreachable-code', 'unused-local'),
      'page.pt',
    );
    expect(diagnostics.filter((item) => item.code === 'unreachable-code')).toHaveLength(1);
    expect(diagnostics.filter((item) => item.code === 'unused-local')).toHaveLength(1);
  });

  it('works in .p implicit main and .pt templates including text output', () => {
    const main = ['^return[]', '$after[1]', ''].join('\n');
    expect(onlyCode(diagnose(main, onlyRules('unreachable-code')), 'unreachable-code')).toHaveLength(1);
    const template = [
      '#@base page.pt',
      '<div>',
      '^if($flag){',
      '  hello',
      '  ^return[1]',
      '  world</div>',
      '}',
      'after',
      '',
    ].join('\n');
    const diagnostics = onlyCode(
      diagnose(template, onlyRules('unreachable-code'), 'page.pt'),
      'unreachable-code',
    );
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.range.start.line).toBe(5);
    expect(diagnostics[0]?.range.end.line).toBe(5);
    const templateTop = ['^return[]', '<div>after</div>', ''].join('\n');
    expect(
      onlyCode(diagnose(templateTop, onlyRules('unreachable-code'), 'page.pt'), 'unreachable-code'),
    ).toHaveLength(1);
  });
});

describe('unused-local diagnostics', () => {
  it('checks .pt main but skips implicit non-local .p main and class fields without locals', () => {
    expect(
      onlyCode(diagnose('$lVar[1]\n', onlyRules('unused-local')), 'unused-local'),
    ).toEqual([]);
    expect(
      onlyCode(diagnose('@main[]\n  $lVar[1]\n', onlyRules('unused-local')), 'unused-local'),
    ).toEqual([]);
    const pt = onlyCode(
      diagnose('$lVar[1]\n', onlyRules('unused-local'), 'page.pt'),
      'unused-local',
    );
    expect(pt).toHaveLength(1);
    expect(pt[0]?.range).toEqual({ start: { line: 0, character: 1 }, end: { line: 0, character: 5 } });
    const fields = [
      '@CLASS',
      'C',
      '@run[]',
      '  $lField[1]',
      '',
    ].join('\n');
    expect(onlyCode(diagnose(fields, onlyRules('unused-local')), 'unused-local')).toEqual([]);
  });

  it('checks declared [locals;…] in non-local classes and unused declarations', () => {
    const declaredWithWrite = [
      '@CLASS',
      'C',
      '@run[][lDeclared]',
      '  $lDeclared[1]',
      '  $lField[1]',
      '',
    ].join('\n');
    const diagnostics = onlyCode(
      diagnose(declaredWithWrite, onlyRules('unused-local')),
      'unused-local',
    );
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('«$lDeclared»');
    const declarationOnly = [
      '@CLASS',
      'C',
      '@run[][lOnly]',
      '  $result[ok]',
      '',
    ].join('\n');
    const unusedDeclared = onlyCode(
      diagnose(declarationOnly, onlyRules('unused-local')),
      'unused-local',
    );
    expect(unusedDeclared).toHaveLength(1);
    expect(unusedDeclared[0]?.message).toContain('«$lOnly»');
    expect(unusedDeclared[0]?.range.start.line).toBe(2);
  });

  it('reports pure writes without reads once per variable at the first write', () => {
    const text = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[aBase]',
      '  $lPure[1]',
      '  $lStr["text"]',
      '  $lStrBraces["a++ {b}"]',
      '  $lStrDyn[".$notdyn"]',
      '  $lExpr[$aBase + 1]',
      '  $lPair(1;2)',
      '  $lMulti[1]',
      '  $lMulti[2]',
      '  $result[ok]',
      '',
    ].join('\n');
    const diagnostics = onlyCode(diagnose(text, onlyRules('unused-local')), 'unused-local');
    expect(diagnostics.map((item) => item.message)).toEqual([
      'Локальная переменная «$lPure» не\u00a0используется: удалите её или используйте значение',
      'Локальная переменная «$lStr» не\u00a0используется: удалите её или используйте значение',
      'Локальная переменная «$lStrBraces» не\u00a0используется: удалите её или используйте значение',
      'Локальная переменная «$lStrDyn» не\u00a0используется: удалите её или используйте значение',
      'Локальная переменная «$lExpr» не\u00a0используется: удалите её или используйте значение',
      'Локальная переменная «$lPair» не\u00a0используется: удалите её или используйте значение',
      'Локальная переменная «$lMulti» не\u00a0используется: удалите её или используйте значение',
    ]);
    expect(diagnostics.map((item) => item.range.start.line)).toEqual([5, 6, 7, 8, 9, 10, 11]);
  });

  it('treats calls, code blocks, nested writes and mutations as dirty RHS or usage', () => {
    const text = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $lCall[^self.method[]]',
      '  $lBlock{1}',
      '  $lNested[$lInner[1]]',
      '  $result[$lInner]',
      '  $lInc[0]',
      '  $lMut[$lInc++]',
      '  $result[$lMut]',
      '  $lStatic[$Demo:field[1]]',
      '',
    ].join('\n');
    const diagnostics = onlyCode(diagnose(text, onlyRules('unused-local')), 'unused-local');
    expect(diagnostics).toEqual([]);
  });

  it('counts reads, call receivers and property writes as usage', () => {
    const text = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $lRead[1]',
      '  $result[$lRead]',
      '  $lHash[1]',
      '  ^lHash.foreach[k;v]{$result[ok]}',
      '  $i[0]',
      '  ^i.inc[]',
      '  $lCallReceiver[1]',
      '  ^lCallReceiver.method[]',
      '  $lProp[1]',
      '  $lProp.key[2]',
      '  $lOtherProp[1]',
      '  $lOtherProp.[$key][2]',
      '',
    ].join('\n');
    expect(onlyCode(diagnose(text, onlyRules('unused-local')), 'unused-local')).toEqual([]);
  });

  it('does not treat receiver path segments after the first as local reads', () => {
    const text = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $lObj[1]',
      '  $sub[2]',
      '  ^lObj.sub.method[]',
      '  $result[$lObj]',
      '',
    ].join('\n');
    const diagnostics = onlyCode(diagnose(text, onlyRules('unused-local')), 'unused-local');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('«$sub»');
  });

  it('skips exempt names, parameters and dynamic access forms', () => {
    const exempt = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[aParam]',
      '  $self.field[1]',
      '  $result[ok]',
      '  $date[1]',
      '  $status[1]',
      '  $form[1]',
      '  $cookie[1]',
      '  $request[1]',
      '  $response[1]',
      '  $env[1]',
      '  $session[1]',
      '  $caller[1]',
      '  $date[2]',
      '  $status[2]',
      '  $form[2]',
      '  $cookie[2]',
      '  $request[2]',
      '  $response[2]',
      '  $env[2]',
      '  $session[2]',
      '  $caller[2]',
      '  $_[1]',
      '  $aParam[2]',
      '',
    ].join('\n');
    expect(onlyCode(diagnose(exempt, onlyRules('unused-local')), 'unused-local')).toEqual([]);
    for (const dynamicLine of [
      '$[expr]',
      '$$name',
      '$(expr)',
      '$lRef.$sub[2]',
      '$lRef.[$key][2]',
      '$lRef.($expr)[2]',
      '^process{}',
      '^eval{}',
      '^reflection:is[lUnused;1]',
      '^caller.[$name]',
    ]) {
      const text = [
        '@CLASS',
        'C',
        '@OPTIONS',
        'locals',
        '@run[]',
        '  $lUnused[1]',
        `  ${dynamicLine}`,
        '',
      ].join('\n');
      expect(
        onlyCode(diagnose(text, onlyRules('unused-local')), 'unused-local'),
        dynamicLine,
      ).toEqual([]);
    }
    const template = ['$lUnused[1]', '$[expr]', ''].join('\n');
    expect(
      onlyCode(diagnose(template, onlyRules('unused-local'), 'page.pt'), 'unused-local'),
    ).toEqual([]);
    for (const dynamicLine of [
      '$lRef.field.[$key][2]',
      '$lRef.field.($key)[2]',
      '$lRef.field.$sub[2]',
      '^self.[$lName][1]',
      '^self.($lName)[1]',
      '^self.$lName[1]',
      '^self.$lObj.method[]',
    ]) {
      const text = [
        '@CLASS',
        'C',
        '@OPTIONS',
        'locals',
        '@run[]',
        '  $lUnused[1]',
        '  $lRef[1]',
        '  $lName[1]',
        '  $lObj[1]',
        `  ${dynamicLine}`,
        '',
      ].join('\n');
      expect(
        onlyCode(diagnose(text, onlyRules('unused-local')), 'unused-local'),
        dynamicLine,
      ).toEqual([]);
    }
  });

  it('ignores ^rem blocks in unused-local', () => {
    const text = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $lX[1]',
      '  ^rem{',
      '    $lX[2]',
      '    $lOld[1]',
      '    ^eval{}',
      '    ^reflection:is[lOld;1]',
      '  }',
      '  $result[$lX]',
      '@other[]',
      '  $lY[1]',
      '  ^rem{$lY}',
      '  $lZ[1]',
      '  $result[ok]',
      '',
    ].join('\n');
    const diagnostics = onlyCode(diagnose(text, onlyRules('unused-local')), 'unused-local');
    expect(diagnostics.map((item) => item.message)).toEqual([
      'Локальная переменная «$lY» не используется: удалите её или используйте значение',
      'Локальная переменная «$lZ» не используется: удалите её или используйте значение',
    ]);
  });

  it('honors nolint zones in headers of file, class and method', () => {
    const methodText = [
      '@CLASS',
      'C',
      '@OPTIONS',
      'locals',
      '@run[]',
      '## Документация.',
      '# nolint: unused-local, unreachable-code',
      '  $lVar[1]',
      '  ^return[]',
      '  $after[1]',
      '',
    ].join('\n');
    expect(diagnose(methodText, onlyRules('unused-local', 'unreachable-code'))).toEqual([]);
    const classText = [
      '@CLASS',
      'C',
      '# nolint: unused-local',
      '@OPTIONS',
      'locals',
      '@run[]',
      '  $lVar[1]',
      '',
    ].join('\n');
    expect(onlyCode(diagnose(classText, onlyRules('unused-local')), 'unused-local')).toEqual([]);
    const fileText = [
      '# nolint: unreachable-code',
      '^return[]',
      '$after[1]',
      '',
    ].join('\n');
    expect(onlyCode(diagnose(fileText, onlyRules('unreachable-code')), 'unreachable-code')).toEqual([]);
    const templateText = [
      '# nolint: unused-local',
      '$lVar[1]',
      '',
    ].join('\n');
    expect(
      onlyCode(diagnose(templateText, onlyRules('unused-local'), 'page.pt'), 'unused-local'),
    ).toEqual([]);
  });
});
