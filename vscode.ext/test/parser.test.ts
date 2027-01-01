import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { literalCallParameterValue, parse, tokenAt } from '@parser3-apus/parser';

const fixtures = path.resolve(__dirname, '..', 'fixtures', 'parser');
const read = (name: string): string => fs.readFileSync(path.join(fixtures, name), 'utf8');

function assertLossless(text: string, result: ReturnType<typeof parse>): void {
  let pos = 0;
  for (const token of result.tokens) {
    expect(token.start).toBe(pos);
    expect(token.end).toBeGreaterThan(token.start);
    expect(token.text).toBe(text.slice(token.start, token.end));
    pos = token.end;
  }
  expect(pos).toBe(text.length);
  expect(result.root.start).toBe(0);
  expect(result.root.end).toBe(text.length);
}

describe('parser', () => {
  it('is lossless on every parser fixture', () => {
    for (const name of fs.readdirSync(fixtures)) {
      const text = read(name);
      const result = parse(text);
      assertLossless(text, result);
    }
  });

  it('parses directives, classes, methods, parameters and locals', () => {
    const text = read('directives.p');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    expect(result.symbols.classes.map((c) => c.name)).toEqual(['First', 'Second']);
    expect(result.symbols.classes[0].options).toEqual(['static', 'locals']);
    expect(result.symbols.classes[1].baseName).toBe('First');
    expect(result.symbols.useDirectives.map((u) => u.path)).toEqual([
      '/lib/base.p',
      'relative/child.p',
    ]);
    const foo = result.symbols.methods.find((m) => m.name === 'foo')!;
    expect(foo.className).toBe('First');
    expect(foo.isStatic).toBe(true);
    expect(foo.parameters.map((p) => [p.name, p.kind])).toEqual([
      ['a', 'normal'],
      ['rest', 'variadic'],
      ['named', 'named'],
    ]);
    expect(foo.locals).toEqual([]);
    expect(foo.allVarsLocal).toBe(true);
    expect(foo.explicitResult).toBe(true);
    expect(foo.headerCommentRange).toBeDefined();
    expect(text.slice(foo.headerCommentRange!.start, foo.headerCommentRange!.end)).toContain(
      'comment without hash',
    );
    const bar = result.symbols.methods.find((m) => m.name === 'bar')!;
    expect(bar.className).toBe('Second');
    expect(bar.isStatic).toBe(false);
    expect(text.slice(bar.headerCommentRange!.start, bar.headerCommentRange!.end)).toContain(
      'comment with tab',
    );
  });

  it('models locals markers, explicit result and class-level locals', () => {
    const text = [
      '@CLASS',
      'Plain',
      '@plain[a][lone]',
      '@CLASS',
      'Local',
      '@OPTIONS',
      'locals',
      '@all[a][named]',
      '@marker[a][locals;result;named]',
      '@CLASS',
      'Late',
      '@pre[]',
      '@OPTIONS',
      'locals',
      '@post[]',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    expect(result.symbols.classes.map((c) => [c.name, c.allVarsLocal])).toEqual([
      ['Plain', false],
      ['Local', true],
      ['Late', true],
    ]);
    const plain = result.symbols.methods.find((m) => m.name === 'plain')!;
    expect(plain.allVarsLocal).toBe(false);
    expect(plain.explicitResult).toBe(false);
    expect(plain.locals.map((l) => l.name)).toEqual(['lone']);
    const all = result.symbols.methods.find((m) => m.name === 'all')!;
    expect(all.allVarsLocal).toBe(true);
    expect(all.explicitResult).toBe(false);
    expect(all.locals.map((l) => l.name)).toEqual(['named']);
    const marker = result.symbols.methods.find((m) => m.name === 'marker')!;
    expect(marker.allVarsLocal).toBe(true);
    expect(marker.explicitResult).toBe(true);
    expect(marker.locals.map((l) => l.name)).toEqual(['named']);
    for (const name of ['pre', 'post']) {
      expect(result.symbols.methods.find((m) => m.name === name)!.allVarsLocal).toBe(true);
    }
  });

  it('keeps @OPTIONS partial order for server diagnostics without parser errors', () => {
    const text = [
      '@CLASS',
      'PartialOrder',
      '@early[]',
      '  $result[ok]',
      '@OPTIONS',
      'locals',
      'partial',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    const decl = result.symbols.classes[0];
    expect(decl.options).toEqual(['locals', 'partial']);
    expect(decl.optionRanges).toHaveLength(2);
    expect(decl.events).toEqual([
      expect.objectContaining({ kind: 'barrier' }),
      { kind: 'option', name: 'locals', range: decl.optionRanges[0] },
      { kind: 'option', name: 'partial', range: decl.optionRanges[1] },
    ]);
    expect(decl.isPartial).toBe(true);
    expect(decl.allVarsLocal).toBe(true);
  });

  it('records @BASE, @USE and methods as class barriers in source order', () => {
    const text = [
      '@CLASS',
      'Barriers',
      '@BASE',
      'Parent',
      '@USE',
      'lib/used.p',
      '@run[]',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    const decl = result.symbols.classes[0];
    expect(decl.events.map((event) => event.kind)).toEqual([
      'barrier',
      'barrier',
      'barrier',
    ]);
  });

  it('creates an implicit main method for files without directives or explicit methods', () => {
    const text = '<div>$x[1]</div>\n';
    const result = parse(text);
    expect(result.errors).toEqual([]);
    expect(result.hasExplicitMethods).toBe(false);
    expect(result.symbols.methods).toHaveLength(1);
    const main = result.symbols.methods[0];
    expect(main).toMatchObject({
      name: 'main',
      className: 'MAIN',
      implicitMain: true,
      isStatic: false,
      allVarsLocal: false,
      explicitResult: false,
      range: { start: 0, end: text.length },
    });
    expect(main.parameters).toEqual([]);
    expect(main.locals).toEqual([]);

    const explicit = parse('@main[]\n$y[1]\n');
    expect(explicit.symbols.methods.map((m) => [m.name, m.implicitMain])).toEqual([['main', false]]);
    const withDirective = parse('@CLASS\nFoo\n');
    expect(withDirective.symbols.methods).toHaveLength(1);
    expect(withDirective.symbols.methods[0]).toMatchObject({
      name: 'main',
      className: 'MAIN',
      implicitMain: true,
      range: { start: 0, end: '@CLASS\nFoo\n'.length },
    });
  });

  it('distinguishes put $var(...) from call ^var.method and handles ++/--/apus calls', () => {
    const text = read('basic.p');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    const calls = result.symbols.calls;
    expect(calls.map((c) => c.methodName)).toContain('aesEncrypt');
    const aes = calls.find((c) => c.methodName === 'aesEncrypt')!;
    expect(aes.className).toBe('apus/crypto');
    expect(aes.callSyntax).toBe('static');
    expect(aes.classRange).toBeDefined();
    expect(aes.methodRange).toBeDefined();
    const constructor = calls.find((c) => c.methodName === 'create' && c.className === 'hash')!;
    expect(constructor.callSyntax).toBe('constructor');
    const inc = calls.find((c) => c.methodName === 'inc')!;
    expect(inc.callSyntax).toBe('method');
    expect(inc.receiverName).toBe('i');
    expect(calls.some((c) => c.methodName === '++')).toBe(true);
    expect(calls.some((c) => c.methodName === '--')).toBe(true);
    // $lActionIndex($lActionIndex + 1) — put, а не вызов.
    expect(calls.some((c) => c.receiverName === 'lActionIndex')).toBe(false);
    const variables = result.symbols.variables.filter((v) => v.name === 'lActionIndex');
    expect(variables.some((v) => v.kind === 'write')).toBe(true);
    expect(variables.some((v) => v.kind === 'read')).toBe(true);
    const hasCallNode = (node: import('@parser3-apus/parser').CstNode): boolean =>
      node.children.some((c) => c.node && (c.node.type === 'CallExpression' || hasCallNode(c.node)));
    expect(hasCallNode(result.root)).toBe(true);
    void tokenAt(result, text.indexOf('^if') + 1);
  });

  it('tokenizes minus as operator, negative numbers and file-test operators', () => {
    const text = [
      '@main[]',
      '$a($j - 1)',
      '$b($n - $m)',
      '$c(-1)',
      '$d(.5)',
      '$e(-f)',
      '$f(-d)',
      '$g(-l)',
      '$h(foo-bar)',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    expect(result.tokens.filter((t) => t.text === '-')).toHaveLength(3);
    expect(result.tokens.filter((t) => t.text === '-').every((t) => t.kind === 'operator')).toBe(true);
    for (const op of ['-f', '-d', '-l']) {
      expect(result.tokens.some((t) => t.text === op && t.kind === 'keyword')).toBe(true);
    }
    expect(result.tokens.some((t) => t.text === 'foo-bar' && t.kind === 'text')).toBe(true);
    const negativeStart = text.indexOf('$c(-1)') + '$c('.length;
    const minus = result.tokens.find((t) => t.start === negativeStart)!;
    expect(minus).toMatchObject({ text: '-', kind: 'operator' });
    const one = result.tokens.find((t) => t.start === negativeStart + 1)!;
    expect(one).toMatchObject({ text: '1', kind: 'number' });
    const dotStart = text.indexOf('$d(.5)') + '$d('.length;
    const dotFive = result.tokens.find((t) => t.start === dotStart)!;
    expect(dotFive).toMatchObject({ text: '.5', kind: 'number' });
  });

  it('parses nested calls and expressions inside dynamic variable segments', () => {
    const text = [
      '@main[]',
      '$current_row.[^eval($j - 1)](^if($lTemp < $change){$lTemp}{$change})',
      '$array.($i - 1)',
      '$value.(^eval($n - 1))',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    expect(result.symbols.calls.map((c) => c.methodName)).toEqual(
      expect.arrayContaining(['eval', 'if']),
    );
    const evalCalls = result.symbols.calls.filter((c) => c.methodName === 'eval');
    expect(evalCalls.map((c) => text.slice(c.range.start, c.range.end))).toEqual(
      expect.arrayContaining(['^eval($j - 1)', '^eval($n - 1)']),
    );
    expect(result.tokens.filter((t) => t.text === '-')).toHaveLength(3);
    expect(result.tokens.filter((t) => t.text === '-').every((t) => t.kind === 'operator')).toBe(true);
    expect(result.symbols.variables.some((v) => v.name === 'j' && v.kind === 'read')).toBe(true);
    expect(result.symbols.variables.some((v) => v.name === 'i' && v.kind === 'read')).toBe(true);
    expect(result.symbols.variables.some((v) => v.name === 'n' && v.kind === 'read')).toBe(true);
    expect(result.symbols.variables.some((v) => v.name === 'lTemp')).toBe(true);
  });

  it('parses braced variable names as regular paths', () => {
    const text = [
      '@main[]',
      '${name}',
      '${self.field}',
      '${v.[$key]}',
      '${v.($index + 1)}',
      '${v.$sub}',
      '${self.field}.suffix',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const variables = result.symbols.variables;
    const occurrenceOf = (slice: string, rawName: string) => {
      const found = variables.find(
        (v) =>
          v.rawName === rawName &&
          text.slice(v.range.start, v.range.end) === slice,
      );
      expect(found, `${slice} ${rawName}`).toBeDefined();
      return found!;
    };

    const bracedName = occurrenceOf('${name}', 'name');
    expect(text.slice(bracedName.nameRange.start, bracedName.nameRange.end)).toBe('name');
    expect(bracedName.propertyChain).toEqual([]);

    const bracedSelf = occurrenceOf('${self.field}', 'self');
    expect(bracedSelf.propertyChain).toEqual(['field']);
    expect(text.slice(bracedSelf.nameRange.start, bracedSelf.nameRange.end)).toBe('self');
    expect(text.slice(bracedSelf.propertyNameRanges[0].start, bracedSelf.propertyNameRanges[0].end)).toBe('field');

    const dynamicBase = occurrenceOf('${v.[$key]}', 'v');
    expect(dynamicBase.propertyChain).toEqual([]);
    expect(text.slice(dynamicBase.nameRange.start, dynamicBase.nameRange.end)).toBe('v');
    expect(occurrenceOf('$key', 'key')).toBeDefined();

    const roundBase = occurrenceOf('${v.($index + 1)}', 'v');
    expect(text.slice(roundBase.nameRange.start, roundBase.nameRange.end)).toBe('v');
    expect(occurrenceOf('$index', 'index')).toBeDefined();

    const subBase = occurrenceOf('${v.$sub}', 'v');
    expect(text.slice(subBase.nameRange.start, subBase.nameRange.end)).toBe('v');
    expect(occurrenceOf('$sub', 'sub')).toBeDefined();

    const continued = occurrenceOf('${self.field}', 'self');
    expect(continued.propertyChain).toEqual(['field']);
    expect(text.slice(continued.range.start, continued.range.end)).toBe('${self.field}');

    expect(
      result.tokens.some(
        (t) =>
          t.kind === 'variable' &&
          t.start === dynamicBase.nameRange.start &&
          t.end === dynamicBase.nameRange.end,
      ),
    ).toBe(true);
  });

  it('parses braced names with hyphen and slash in expressions and paths', () => {
    const text = [
      '@main[]',
      '  ^if(!def ${self.some-option}){${self.some-option}}',
      '  ^if(${x:foo-bar}){ok}',
      '  ^if(${self.$sub-name}){ok}',
      '  ${foo-bar}',
      '  ${apus/crypto:versions}',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const occurrences = result.symbols.variables;
    const find = (slice: string, rawName: string) => {
      const found = occurrences.find(
        (v) => v.rawName === rawName && text.slice(v.range.start, v.range.end) === slice,
      );
      expect(found, `${slice} ${rawName}`).toBeDefined();
      return found!;
    };
    const selfSome = find('${self.some-option}', 'self');
    expect(selfSome.propertyChain).toEqual(['some-option']);
    expect(
      text.slice(selfSome.propertyNameRanges[0].start, selfSome.propertyNameRanges[0].end),
    ).toBe('some-option');
    expect(find('${foo-bar}', 'foo-bar').propertyChain).toEqual([]);
    const classField = result.symbols.staticFields.find(
      (v) => text.slice(v.range.start, v.range.end) === '${apus/crypto:versions}',
    );
    expect(classField).toBeDefined();
    expect(classField?.className).toBe('apus/crypto');
    expect(text.slice(classField!.classRange.start, classField!.classRange.end)).toBe('apus/crypto');
    expect(classField?.fieldName).toBe('versions');
    expect(text.slice(classField!.fieldRange.start, classField!.fieldRange.end)).toBe('versions');
    expect(classField?.braced).toBe(true);
    expect(classField?.propertyChain).toEqual([]);
    expect(
      result.symbols.staticFields.find(
        (v) => text.slice(v.range.start, v.range.end) === '${x:foo-bar}',
      ),
    ).toMatchObject({ className: 'x', fieldName: 'foo-bar', braced: true, propertyChain: [] });
    expect(find('$sub-name', 'sub-name').propertyChain).toEqual([]);
  });

  it('models static fields with path inside braces and unbraced write form', () => {
    const text = [
      '@main[]',
      '  ${apus/crypto:versions.gostAvailable}',
      '  $Class:field',
      '  ${Class:field}[value]',
      '  ${Class:field.path}',
      '  $Class:field[value]',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const pathField = result.symbols.staticFields.find(
      (v) => v.className === 'apus/crypto' && v.fieldName === 'versions',
    );
    expect(pathField).toBeDefined();
    expect(pathField?.range.start).toBe(text.indexOf('${apus/crypto:versions.gostAvailable}'));
    expect(pathField?.range.end).toBe(
      text.indexOf('${apus/crypto:versions.gostAvailable}') +
        '${apus/crypto:versions.gostAvailable}'.length,
    );
    expect(pathField?.propertyChain).toEqual(['gostAvailable']);
    expect(
      text.slice(pathField!.propertyNameRanges[0]!.start, pathField!.propertyNameRanges[0]!.end),
    ).toBe('gostAvailable');
    expect(pathField?.kind).toBe('read');
    const outerPathField = result.symbols.staticFields.find(
      (v) => v.className === 'apus/crypto' && v.fieldName === 'versions' && v.range.start !== pathField?.range.start,
    );
    expect(outerPathField).toBeUndefined();
    const bracedRead = result.symbols.staticFields.find(
      (v) => v.braced && text.slice(v.range.start, v.range.end) === '${Class:field.path}',
    );
    expect(bracedRead?.kind).toBe('read');
    expect(bracedRead?.propertyChain).toEqual(['path']);
    const bracedAt = result.symbols.staticFields.find(
      (v) => v.braced && text.slice(v.range.start, v.range.end) === '${Class:field}',
    );
    expect(bracedAt?.kind).toBe('read');
    expect(bracedAt?.propertyChain).toEqual([]);
    const unbraced = result.symbols.staticFields.find(
      (v) => v.className === 'Class' && v.fieldName === 'field' && !v.braced,
    );
    expect(unbraced).toBeDefined();
    expect(unbraced?.kind).toBe('read');
    const writeFields = result.symbols.staticFields.filter(
      (v) => v.kind === 'write' && v.className === 'Class',
    );
    expect(writeFields).toHaveLength(1);
    expect(writeFields[0]?.braced).toBe(false);
    expect(text.slice(writeFields[0]!.range.start, writeFields[0]!.range.end)).toBe('$Class:field[value]');
    expect(result.symbols.staticFields.some((v) => v.braced && v.kind === 'write')).toBe(false);
    expect(result.symbols.variables.some((v) => v.rawName === 'Class')).toBe(false);
  });

  it('attributes writes through dynamic property segments to the outer base variable', () => {
    const text = [
      '@main[]',
      '  $hash.$key[value]',
      '  $caller.$aVarName[]',
      '  $hash.$key.foo',
      '  ${v.$sub}',
      '  ${v.$sub.foo}',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const vars = result.symbols.variables;
    const at = (slice: string, rawName: string) => {
      const found = vars.find(
        (variable) =>
          variable.rawName === rawName && text.slice(variable.range.start, variable.range.end) === slice,
      );
      expect(found, `${slice} ${rawName}`).toBeDefined();
      return found!;
    };

    const key = at('$key', 'key');
    expect(key.kind).toBe('read');
    expect(key.propertyChain).toEqual([]);
    expect(key.node.type).toBe('VariableExpression');
    const hash = at('$hash.$key[value]', 'hash');
    expect(hash.kind).toBe('write');
    expect(hash.propertyChain).toEqual([]);
    expect(hash.node.type).toBe('PutExpression');
    expect(at('$aVarName', 'aVarName').kind).toBe('read');
    const caller = at('$caller.$aVarName[]', 'caller');
    expect(caller.kind).toBe('write');
    expect(caller.node.type).toBe('PutExpression');

    const dynamicKey = vars.find(
      (variable) =>
        variable.rawName === 'key' && variable.range.start > hash.range.end,
    )!;
    expect(dynamicKey.kind).toBe('read');
    expect(dynamicKey.propertyChain).toEqual([]);
    const hashRead = at('$hash.$key.foo', 'hash');
    expect(hashRead.kind).toBe('read');
    expect(hashRead.propertyChain).toEqual(['foo']);
    expect(text.slice(hashRead.propertyNameRanges[0]!.start, hashRead.propertyNameRanges[0]!.end)).toBe('foo');
    expect(dynamicKey.node.type).toBe('VariableExpression');
    expect(at('$sub', 'sub').propertyChain).toEqual([]);
    const braced = at('${v.$sub}', 'v');
    expect(braced.kind).toBe('read');
    expect(braced.propertyChain).toEqual([]);
    const continued = at('${v.$sub.foo}', 'v');
    expect(continued.propertyChain).toEqual(['foo']);
    const continuedSub = vars.find(
      (variable) => variable.rawName === 'sub' && variable.range.start > braced.range.end,
    )!;
    expect(continuedSub.propertyChain).toEqual([]);
  });

  it('models dynamic static field names while keeping the field variable read', () => {
    const text = [
      '@main[]',
      '  $Class:$field',
      '  $MAIN:$f[42]',
      '  $Class:$field.sub',
      '  $Class:$field[x]',
      '  $Class:$field:seg',
      '  $Class:$field.$b',
      '  ${Class:$field.path}',
      '  $Class:field',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const staticAt = (slice: string) => {
      const found = result.symbols.staticFields.find(
        (field) => text.slice(field.range.start, field.range.end) === slice,
      );
      expect(found, slice).toBeDefined();
      return found!;
    };
    const varsIn = (slice: string) => {
      const field = staticAt(slice);
      return result.symbols.variables.filter(
        (variable) => variable.range.start >= field.range.start && variable.range.end <= field.range.end,
      );
    };
    const read = staticAt('$Class:$field');
    expect(read).toMatchObject({ className: 'Class', dynamic: true, kind: 'read', propertyChain: [] });
    expect(read.fieldName).toBeUndefined();
    expect(read.fieldRange).toBeUndefined();
    expect(text.slice(read.classRange.start, read.classRange.end)).toBe('Class');
    expect(varsIn('$Class:$field')).toHaveLength(1);
    expect(varsIn('$Class:$field')[0]).toMatchObject({
      rawName: 'field',
      kind: 'read',
      propertyChain: [],
    });
    expect(text.slice(varsIn('$Class:$field')[0]!.range.start, varsIn('$Class:$field')[0]!.range.end)).toBe(
      '$field',
    );

    const write = staticAt('$MAIN:$f[42]');
    expect(write).toMatchObject({ className: 'MAIN', dynamic: true, kind: 'write' });
    expect(varsIn('$MAIN:$f[42]')).toHaveLength(1);
    expect(varsIn('$MAIN:$f[42]')[0]).toMatchObject({
      rawName: 'f',
      kind: 'read',
      propertyChain: [],
    });

    const path = staticAt('$Class:$field.sub');
    expect(path).toMatchObject({ dynamic: true, kind: 'read', propertyChain: ['sub'] });
    expect(varsIn('$Class:$field.sub')[0]!.propertyChain).toEqual([]);
    expect(staticAt('$Class:$field[x]')).toMatchObject({ dynamic: true, kind: 'write' });
    expect(varsIn('$Class:$field[x]')[0]!.kind).toBe('read');
    expect(staticAt('$Class:$field:seg')).toMatchObject({ dynamic: true, propertyChain: ['seg'] });
    const dynamicProp = staticAt('$Class:$field.$b');
    expect(dynamicProp).toMatchObject({ dynamic: true, propertyChain: [] });
    expect(
      varsIn('$Class:$field.$b').some(
        (variable) => variable.rawName === 'b' && variable.kind === 'read',
      ),
    ).toBe(true);
    const braced = staticAt('${Class:$field.path}');
    expect(braced).toMatchObject({ dynamic: true, braced: true, propertyChain: ['path'] });
    expect(text.slice(braced.range.start, braced.range.end)).toBe('${Class:$field.path}');

    const literal = staticAt('$Class:field');
    expect(literal).toMatchObject({ dynamic: false, fieldName: 'field', kind: 'read' });
    expect(text.slice(literal.fieldRange!.start, literal.fieldRange!.end)).toBe('field');

    const callText = '@main[]\n  ^MAIN:$f.upper[]\n';
    const callResult = parse(callText);
    expect(callResult.errors).toEqual([]);
    assertLossless(callText, callResult);
    const call = callResult.symbols.calls.find((candidate) => candidate.methodName === 'upper')!;
    expect(call.staticField).toMatchObject({ className: 'MAIN', dynamic: false, fieldName: '$f' });
  });

  it('keeps the $f value unchanged by a dynamic static field write', () => {
    const text = [
      '@main[]',
      '  $f[name]',
      '  $MAIN:$f[42]',
      '  $result[$f]',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const f = result.symbols.variables.filter((variable) => variable.rawName === 'f');
    expect(
      f.map((variable) => [variable.kind, text.slice(variable.range.start, variable.range.end)]),
    ).toEqual([
      ['write', '$f[name]'],
      ['read', '$f'],
      ['read', '$f'],
    ]);
    const mainWrite = result.symbols.staticFields.find(
      (field) => text.slice(field.range.start, field.range.end) === '$MAIN:$f[42]',
    )!;
    expect(mainWrite).toMatchObject({ className: 'MAIN', dynamic: true, kind: 'write' });
    expect(f[1]!.range.start).toBeGreaterThan(mainWrite.range.start);
    expect(f[1]!.range.end).toBeLessThan(mainWrite.range.end);
    expect(f[2]!.range.start).toBeGreaterThan(mainWrite.range.end);
  });

  it('stops braced variable and static references at the closing brace', () => {
    const text = [
      '@main[]',
      '${x}.v',
      '${x.v}',
      '$x.v',
      '${x}[new]',
      '${x}(new)',
      '${x}{body}',
      '${a.b}.suffix',
      '${v.[$key]}.extra',
      '${h.($expr)}.extra',
      '${name}.html',
      '${name}-suffix',
      '^${x}.contains[fields]',
      '^if(${x}.v)',
      '^if(${x}[new])',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const vars = result.symbols.variables;
    const at = (slice: string, rawName: string) =>
      vars.find(
        (v) =>
          v.rawName === rawName && text.slice(v.range.start, v.range.end) === slice,
      );

    expect(at('${x}', 'x')?.propertyChain).toEqual([]);
    expect(at('${x.v}', 'x')?.propertyChain).toEqual(['v']);
    expect(at('$x.v', 'x')?.propertyChain).toEqual(['v']);
    expect(vars.find((v) => v.rawName === 'x' && text.slice(v.range.start, v.range.end) === '${x}')?.kind).toBe('read');
    expect(vars.filter((v) => v.rawName === 'x' && v.kind === 'write')).toEqual([]);
    expect(at('${a.b}', 'a')?.propertyChain).toEqual(['b']);
    expect(at('${v.[$key]}', 'v')?.propertyChain).toEqual([]);
    expect(at('$key', 'key')).toBeDefined();
    expect(at('${h.($expr)}', 'h')?.propertyChain).toEqual([]);
    expect(vars.some((v) => v.propertyChain.includes('suffix') || v.propertyChain.includes('extra'))).toBe(false);
    expect(result.symbols.calls.some((c) => c.methodName === 'contains')).toBe(false);
  });

  it('parses method calls on static field values separately from static methods', () => {
    const text = [
      '@main[]',
      '  ^request:post-charset.lower[]',
      '  ^Holder:field.path.method[1]',
      '  ^MAIN:MIME-TYPES.locate[]',
      '  ^Class:method[]',
      '  ^Class:field[]',
      '  ^Class::create[]',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const byMethod = (name: string) =>
      result.symbols.calls.find((call) => call.methodName === name)!;

    const builtin = byMethod('lower');
    expect(builtin).toMatchObject({
      callSyntax: 'method',
      separator: '.',
      className: 'request',
      receiverName: 'request:post-charset',
      receiverSegments: ['post-charset'],
      receiverKind: 'object',
    });
    expect(builtin.staticField).toMatchObject({
      className: 'request',
      fieldName: 'post-charset',
      propertyChain: [],
    });
    expect(text.slice(builtin.methodRange.start, builtin.methodRange.end)).toBe('lower');
    expect(
      text.slice(
        builtin.staticField!.classRange.start,
        builtin.staticField!.classRange.end,
      ),
    ).toBe('request');
    expect(
      text.slice(builtin.staticField!.fieldRange.start, builtin.staticField!.fieldRange.end),
    ).toBe('post-charset');
    expect(
      result.symbols.staticFields.some(
        (field) => field.className === 'request' && field.fieldName === 'post-charset',
      ),
    ).toBe(true);

    const pathCall = byMethod('method');
    expect(pathCall).toMatchObject({
      callSyntax: 'method',
      className: 'Holder',
      receiverSegments: ['field', 'path'],
      receiverKind: 'object',
    });
    expect(pathCall.staticField).toMatchObject({
      className: 'Holder',
      fieldName: 'field',
      propertyChain: ['path'],
    });

    const mainCall = byMethod('locate');
    expect(mainCall).toMatchObject({
      callSyntax: 'method',
      className: 'MAIN',
      receiverSegments: ['MIME-TYPES'],
      receiverKind: 'object',
    });
    expect(mainCall.staticField).toMatchObject({
      className: 'MAIN',
      fieldName: 'MIME-TYPES',
      propertyChain: [],
    });

    const staticCalls = result.symbols.calls.filter(
      (call) => call.className === 'Class' && call.methodName !== 'create',
    );
    expect(staticCalls).toHaveLength(2);
    expect(staticCalls.every((call) => call.callSyntax === 'static')).toBe(true);
    expect(staticCalls.every((call) => call.staticField === undefined)).toBe(true);
    const constructor = result.symbols.calls.find((call) => call.methodName === 'create')!;
    expect(constructor).toMatchObject({ callSyntax: 'constructor', className: 'Class' });
    expect(constructor.staticField).toBeUndefined();
  });

  it('follows Parser3 hyphen rules for unbraced names in expressions, strings and text', () => {
    const text = [
      '@main[]',
      '  ^if($foo-bar){ok}',
      '  ^if("$foo-bar"){ok}',
      '  ^if($x:foo-bar){ok}',
      '  $foo-bar',
      '  $x:foo-bar',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const tokensBetween = (start: number, end: number) =>
      result.tokens
        .filter((t) => t.start >= start && t.end <= end)
        .map((t) => [t.kind, t.text]);
    const expressionFooStart = text.indexOf('$foo-bar');
    expect(tokensBetween(expressionFooStart, expressionFooStart + '$foo-bar'.length)).toEqual([
      ['punctuation', '$'],
      ['variable', 'foo'],
      ['operator', '-'],
      ['text', 'bar'],
    ]);
    const stringVariableStart = text.indexOf('"$foo-bar"') + 1;
    const stringVariable = result.symbols.variables.find(
      (v) => v.range.start === stringVariableStart,
    );
    expect(stringVariable?.rawName).toBe('foo-bar');
    expect(stringVariable?.propertyChain).toEqual([]);
    const expressionColonStart = text.indexOf('$x:foo-bar');
    const expressionColon = result.symbols.staticFields.find(
      (v) => v.range.start === expressionColonStart,
    );
    expect(expressionColon?.className).toBe('x');
    expect(expressionColon?.fieldName).toBe('foo');
    expect(expressionColon?.propertyChain).toEqual([]);
    expect(
      tokensBetween(expressionColonStart, expressionColonStart + '$x:foo-bar'.length),
    ).toEqual([
      ['punctuation', '$'],
      ['variable', 'x'],
      ['punctuation', ':'],
      ['property', 'foo'],
      ['operator', '-'],
      ['text', 'bar'],
    ]);
    const codeFooStart = text.lastIndexOf('$foo-bar');
    const codeFoo = result.symbols.variables.find((v) => v.range.start === codeFooStart);
    expect(codeFoo?.rawName).toBe('foo-bar');
    expect(codeFoo?.propertyChain).toEqual([]);
    const codeColonStart = text.lastIndexOf('$x:foo-bar');
    const codeColon = result.symbols.staticFields.find(
      (v) => v.range.start === codeColonStart,
    );
    expect(codeColon?.className).toBe('x');
    expect(codeColon?.fieldName).toBe('foo-bar');
    expect(codeColon?.braced).toBe(false);
  });

  it('parses braced names fixture without errors', () => {
    const text = read('braced-names.p');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
  });

  it('recovers from an unterminated braced variable at the line end', () => {
    const text = ['@main[]', '  ${foo-bar', '  $ok[1]', ''].join('\n');
    const result = parse(text);
    expect(result.errors).toHaveLength(1);
    const error = result.errors[0]!;
    expect(error.code).toBe('unterminated-variable');
    expect(error.start).toBe(text.indexOf('${'));
    expect(error.end).toBe(text.indexOf('\n', text.indexOf('${')));
    expect(
      result.symbols.variables.some((v) => v.rawName === 'ok' && v.kind === 'write'),
    ).toBe(true);
    assertLossless(text, result);
  });

  it('supports vars, dynamic paths and escape syntax', () => {
    const text = read('basic.p');
    const result = parse(text);
    const vars = result.symbols.variables.map((v) => v.name);
    expect(vars).toContain('foo-bar');
    expect(vars).toContain('hash');
    expect(vars).toContain('key');
    expect(vars).toContain('CLASS');
    expect(
      result.symbols.staticFields.some(
        (field) => field.className === 'request' && field.fieldName === 'uri',
      ),
    ).toBe(true);
    const escapes = result.tokens.filter((t) => t.kind === 'escape');
    expect(escapes.length).toBeGreaterThan(0);
    expect(result.tokens.some((t) => t.kind === 'variable' && t.text === 'foo-bar')).toBe(true);
  });

  it('handles column-1 comments, expression comments and indented # as text', () => {
    const text = read('comments.p');
    const result = parse(text);
    const comments = result.tokens.filter((t) => t.kind === 'comment');
    expect(comments.some((c) => c.text.startsWith('# column 1 comment'))).toBe(true);
    // Строки с # после отступа не являются комментариями.
    expect(comments.some((c) => c.text.includes('indented hash'))).toBe(false);
    expect(comments.some((c) => c.text.includes('tab-prefixed'))).toBe(false);
    const exprComment = comments.find((c) => c.role === 'expression');
    expect(exprComment).toBeDefined();
    expect(exprComment!.text).toContain('comment (nested) continues to end of line');
    expect(comments.some((c) => c.role === 'header')).toBe(false);
  });

  it('parses ^rem as MAIN:rem call and still parses/validates its body', () => {
    const text = read('comments.p');
    const result = parse(text);
    const remCalls = result.symbols.calls.filter((c) => c.isRem);
    expect(remCalls.length).toBeGreaterThanOrEqual(4);
    expect(remCalls[0].receiverKind).toBe('main');
    expect(remCalls[0].methodName).toBe('rem');
    expect(remCalls[0].arguments[0].syntax).toBe('curly');
    // Невалидный код внутри последнего ^rem фиксируется парсером.
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors.some((e) => e.code === 'unterminated-group')).toBe(true);
    // Вложенные скобки и экранирование ^} внутри rem входят в диапазон вызова.
    expect(
      remCalls.some((c) => text.slice(c.range.start, c.range.end).includes('^}')),
    ).toBe(true);
  });

  it('keeps } as ordinary text inside square brackets (JSON arguments)', () => {
    const text = '@main[]\n^json:parse[{"a":1}]\n$data[{"a":1}]\n';
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const call = result.symbols.calls.find((c) => c.methodName === 'parse')!;
    expect(call.className).toBe('json');
    expect(text.slice(call.arguments[0].contentRange.start, call.arguments[0].contentRange.end)).toBe(
      '{"a":1}',
    );
    const data = result.symbols.variables.find((v) => v.name === 'data')!;
    expect(data.kind).toBe('write');
    expect(data.node.end).toBe(text.indexOf('\n', text.indexOf('$data')));
  });

  it('balances nested square brackets inside square arguments (regex character classes)', () => {
    const text = [
      '@main[]',
      '  ^if(^aUUID.match[^^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}^$][n]){',
      '    ^string.match[[a-z]+][n]',
      '  }',
      '  $data[a[b]c]',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const match = result.symbols.calls.find((c) => c.methodName === 'match')!;
    expect(
      match.arguments.map((argument) =>
        text.slice(argument.contentRange.start, argument.contentRange.end),
      ),
    ).toEqual(['^^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}^$', 'n']);
    const stringMatch = result.symbols.calls.find(
      (c) => c.methodName === 'match' && c.receiverName === 'string',
    )!;
    expect(
      text.slice(
        stringMatch.arguments[0].contentRange.start,
        stringMatch.arguments[0].contentRange.end,
      ),
    ).toBe('[a-z]+');
    const data = result.symbols.variables.find((v) => v.name === 'data')!;
    expect(data.node.end).toBe(text.indexOf('\n', text.indexOf('$data')));
  });

  it('treats HTML as transparent literal text with Parser3 insertions', () => {
    const text = read('html.p');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    expect(result.tokens.some((t) => t.kind === 'html-comment')).toBe(true);
    expect(result.tokens.some((t) => t.kind === 'html-tag')).toBe(true);
    expect(result.tokens.some((t) => t.kind === 'html-script')).toBe(true);
    expect(result.tokens.some((t) => t.kind === 'html-style')).toBe(true);
    const calls = result.symbols.calls.map((c) => c.methodName);
    expect(calls).toContain('string');
    expect(calls).toContain('js');
    expect(calls).toContain('if');
    const vars = result.symbols.variables.map((v) => v.name);
    expect(vars).toContain('className');
    expect(vars).toContain('x');
    expect(vars).toContain('c');
  });

  it('does not let a malformed ^rem swallow following code', () => {
    const text = '^rem{ invalid $x[ and ^unclosed }\n^Foo:bar[]\n';
    const result = parse(text);
    const rem = result.symbols.calls.find((c) => c.isRem)!;
    expect(text.slice(rem.range.start, rem.range.end)).toBe('^rem{ invalid $x[ and ^unclosed }');
    const fooCall = result.symbols.calls.find((c) => c.methodName === 'bar');
    expect(fooCall).toBeDefined();
    expect(fooCall!.className).toBe('Foo');
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('recovers after errors at directive/header boundaries', () => {
    const text = read('errors.p');
    const result = parse(text);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.symbols.methods.map((m) => m.name)).toEqual(['first', 'second', 'third']);
    expect(result.symbols.calls.map((c) => c.methodName)).toContain('ok');
    assertLossless(text, result);
  });

  it('parses #@base/#@import directives and template class identity in .pt files', () => {
    const text = [
      '#@BASE ./base.pt  ',
      '#@import\t./mode.pt\n',
      '@helper[]',
      '  $value[1]',
      '  $result[$value]',
      '',
    ].join('\n');
    const result = parse(text, { file: '/site/views/page.pt' });
    expect(result.errors).toEqual([]);
    expect(result.isTemplate).toBe(true);
    expect(result.symbols.templateDirectives.map((d) => [d.kind, d.path])).toEqual([
      ['base', './base.pt'],
      ['import', './mode.pt'],
    ]);
    const base = result.symbols.templateDirectives[0]!;
    expect(text.slice(base.pathRange.start, base.pathRange.end)).toBe('./base.pt');
    expect(result.symbols.methods[0]!.className).toBe('pfTemplate:/site/views/page.pt');
    expect(result.symbols.methods[0]!.allVarsLocal).toBe(true);
    expect(result.tokens.some((t) => t.kind === 'directive' && t.text === '#@BASE')).toBe(true);
    expect(result.tokens.some((t) => t.kind === 'directive-value' && t.text === './mode.pt')).toBe(true);
    assertLossless(text, result);

    const implicit = parse('<div>$x</div>\n', { file: '/site/views/plain.pt' });
    expect(implicit.symbols.methods[0]).toMatchObject({
      name: 'main',
      className: 'pfTemplate:/site/views/plain.pt',
      implicitMain: true,
      allVarsLocal: true,
    });

    const p = parse(text, { file: '/site/page.p' });
    expect(p.isTemplate).toBe(false);
    expect(p.symbols.templateDirectives).toEqual([]);
    expect(p.symbols.methods[0]!.className).toBe('MAIN');
    expect(p.tokens.some((t) => t.kind === 'comment' && t.text.includes('#@BASE'))).toBe(true);
  });

  it('preserves unicode identifiers, whitespace and hex escapes in character scans', () => {
    const text = [
      '@CLASS',
      'Класс_Тест',
      '@run[a]',
      '  $lValue\u00a0[1]',
      '  $result[^#41\u2003^#4g]',
      '  ^Foo:bar[]',
      '',
    ].join('\n');
    const result = parse(text);
    assertLossless(text, result);
    expect(result.symbols.classes[0]?.name).toBe('Класс_Тест');
    const run = result.symbols.methods.find((method) => method.name === 'run')!;
    expect(run.parameters.map((parameter) => parameter.name)).toEqual(['a']);
    expect(result.tokens.filter((token) => token.kind === 'escape').map((token) => token.text)).toEqual([
      '^#41',
      '^#',
    ]);
  });

  it('strips quotes from round literal paths in ^use and ^include', () => {
    const text = [
      '@main[]',
      '  ^use("lib.p")',
      '  ^use( "spaced.p" )',
      '  ^use[mylib.p]',
      '  ^use[ lib.p ]',
      '  ^include("child.pt")',
      '  ^include[child.pt]',
      '  ^include["child.pt"]',
      '  ^include[ lib.pt ]',
      '  ^use($path)',
      '  ^use(^get[])',
      '  ^include($path)',
      '  ^include(^get[])',
      '',
    ].join('\n');
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const uses = result.symbols.useCalls;
    expect(uses[0]).toMatchObject({ literal: true, path: 'lib.p' });
    expect(
      text.slice(uses[0]!.pathRange!.start, uses[0]!.pathRange!.end),
    ).toBe('lib.p');
    expect(uses[1]).toMatchObject({ literal: true, path: 'spaced.p' });
    expect(text.slice(uses[1]!.pathRange!.start, uses[1]!.pathRange!.end)).toBe('spaced.p');
    expect(uses[2]).toMatchObject({ literal: true, path: 'mylib.p' });
    expect(text.slice(uses[2]!.pathRange!.start, uses[2]!.pathRange!.end)).toBe('mylib.p');
    expect(uses[3]).toMatchObject({ literal: true, path: ' lib.p ' });
    expect(text.slice(uses[3]!.pathRange!.start, uses[3]!.pathRange!.end)).toBe(' lib.p ');
    expect(uses[4]).toMatchObject({ literal: false });
    expect(uses[4]!.path).toBeUndefined();
    expect(uses[4]!.pathRange).toBeUndefined();
    expect(uses[5]).toMatchObject({ literal: false });
    expect(uses[5]!.path).toBeUndefined();

    const includes = result.symbols.includeCalls;
    expect(includes[0]).toMatchObject({ literal: true, path: 'child.pt' });
    expect(text.slice(includes[0]!.pathRange!.start, includes[0]!.pathRange!.end)).toBe(
      'child.pt',
    );
    expect(includes[1]).toMatchObject({ literal: true, path: 'child.pt' });
    expect(includes[2]).toMatchObject({ literal: true, path: '"child.pt"' });
    expect(text.slice(includes[2]!.pathRange!.start, includes[2]!.pathRange!.end)).toBe(
      '"child.pt"',
    );
    expect(includes[3]).toMatchObject({ literal: true, path: ' lib.pt ' });
    expect(text.slice(includes[3]!.pathRange!.start, includes[3]!.pathRange!.end)).toBe(
      ' lib.pt ',
    );
    expect(includes[4]).toMatchObject({ literal: false });
    expect(includes[4]!.path).toBeUndefined();
    expect(includes[5]).toMatchObject({ literal: false });
    expect(includes[5]!.path).toBeUndefined();

    const spacedText = '@main[]\n  ^use( "lib.p" )\n';
    const spaced = parse(spacedText);
    const literal = literalCallParameterValue(spaced.symbols.calls[0]!.parameters[0]!);
    expect(literal).toEqual({
      text: 'lib.p',
      range: {
        start: spacedText.indexOf('lib.p'),
        end: spacedText.indexOf('lib.p') + 'lib.p'.length,
      },
    });
    const square = parse('@main[]\n  ^use[ "lib.p" ]\n');
    expect(
      literalCallParameterValue(square.symbols.calls[0]!.parameters[0]!),
    ).toBeUndefined();
    const originText = '@main[]\n  ^use("lib.p"; $.origin("other.p"))\n';
    const origin = parse(originText);
    expect(origin.symbols.useCalls[0]).toMatchObject({
      literal: true,
      path: 'lib.p',
      originLiteral: true,
    });
    expect(origin.symbols.useCalls[0]!.originPath).toBeUndefined();
  });

  it('extracts ^use / ^include literal paths and dynamic markers', () => {
    const text = read('calls.p');
    const result = parse(text);
    // Многострочный путь директивы внутри тела метода — литеральный текст;
    // директивы @USE здесь нет, потому что это не директива.
    const uses = result.symbols.useCalls;
    expect(uses.map((u) => u.path)).toEqual([
      undefined,
      'lib/literal.p',
      'lib/literal.p',
      undefined,
    ]);
    expect(uses[2].originPath).toBe('/other/mod.p');
    expect(uses[0].literal).toBe(false);
    expect(uses[1].literal).toBe(true);
    const include = result.symbols.includeCalls[0];
    expect(include.literal).toBe(true);
    expect(include.path).toBe('lib/inc.p');
  });
});

describe('call parameters', () => {
  const callsOf = (source: string): ReturnType<typeof parse>['symbols']['calls'] =>
    parse(`@main[]\n  ${source}\n`).symbols.calls;

  const paramSummary = (source: string) => {
    const call = callsOf(source).find((c) => c.methodName === 'm')!;
    const text = `@main[]\n  ${source}\n`;
    return call.parameters.map((parameter) => ({
      syntax: parameter.syntax,
      text: text.slice(parameter.range.start, parameter.range.end),
      raw: text.slice(parameter.contentRange.start, parameter.contentRange.end),
      literal: parameter.literalText,
      argumentIndex: parameter.argumentIndex,
      index: parameter.index,
    }));
  };

  it('splits all bracket groups by top-level semicolons', () => {
    expect(paramSummary('^m[a;b][c;d]').map((p) => [p.syntax, p.text])).toEqual([
      ['square', 'a'],
      ['square', 'b'],
      ['square', 'c'],
      ['square', 'd'],
    ]);
    expect(paramSummary('^m[a][b;c]').map((p) => [p.syntax, p.text])).toEqual([
      ['square', 'a'],
      ['square', 'b'],
      ['square', 'c'],
    ]);
    expect(paramSummary('^m(a;b)[c]').map((p) => [p.syntax, p.text])).toEqual([
      ['round', 'a'],
      ['round', 'b'],
      ['square', 'c'],
    ]);
    expect(paramSummary('^m{then;else}').map((p) => [p.syntax, p.text])).toEqual([
      ['curly', 'then'],
      ['curly', 'else'],
    ]);
    expect(paramSummary('^m[a;b;c]')).toHaveLength(3);
    expect(paramSummary('^m[a;b;c]').map((p) => p.argumentIndex)).toEqual([0, 0, 0]);
    expect(paramSummary('^m[a;b][c]').map((p) => p.index)).toEqual([0, 1, 2]);
  });

  it('handles empty groups, lone brackets and trailing parameters', () => {
    expect(paramSummary('^m[]')).toEqual([]);
    expect(paramSummary('^m[;]').map((p) => [p.syntax, p.text])).toEqual([
      ['square', ''],
      ['square', ''],
    ]);
    expect(paramSummary('^m[a;]').map((p) => p.text)).toEqual(['a', '']);
    expect(paramSummary('^m[x][]').map((p) => p.text)).toEqual(['x', '']);
    expect(paramSummary('^m{}').map((p) => [p.syntax, p.text])).toEqual([['curly', '']]);
    expect(paramSummary('^m{;}').map((p) => [p.syntax, p.text])).toEqual([
      ['curly', ''],
      ['curly', ''],
    ]);
  });

  it('derives parameters for mixed empty bracket groups', () => {
    expect(paramSummary('^m[][]').map((p) => [p.syntax, p.text])).toEqual([
      ['square', ''],
      ['square', ''],
    ]);
    expect(paramSummary('^m[]()').map((p) => [p.syntax, p.text])).toEqual([
      ['square', ''],
      ['round', ''],
    ]);
    expect(paramSummary('^m[]{}').map((p) => [p.syntax, p.text])).toEqual([
      ['square', ''],
      ['curly', ''],
    ]);
    expect(paramSummary('^m[;]')).toHaveLength(2);
  });

  it('keeps quotes ordinary in square/curly and protective in round groups', () => {
    expect(paramSummary('^m["a;b";c]').map((p) => p.text)).toEqual(['"a', 'b"', 'c']);
    expect(paramSummary('^m{"a;b"}').map((p) => p.text)).toEqual(['"a', 'b"']);
    expect(paramSummary('^m("a;b";c)').map((p) => p.text)).toEqual(['"a;b"', 'c']);
  });

  it('respects escapes and nested calls when splitting', () => {
    expect(paramSummary('^m[a^;b;c]').map((p) => p.text)).toEqual(['a^;b', 'c']);
    expect(paramSummary('^m(a^;b;c)').map((p) => p.text)).toEqual(['a^;b', 'c']);
    expect(paramSummary('^m[^f[a;b];c]').map((p) => p.text)).toEqual(['^f[a;b]', 'c']);
    expect(paramSummary('^m(^f[a;b];c)').map((p) => p.text)).toEqual(['^f[a;b]', 'c']);
    expect(paramSummary('^m[^regex::create[\\s*;g];;v]').map((p) => p.text)).toEqual([
      '^regex::create[\\s*;g]',
      '',
      'v',
    ]);
  });

  it('keeps spaces inside groups and ends the call at a space between groups', () => {
    const parsed = paramSummary('^m[ html ]');
    expect(parsed[0]?.text).toBe('html');
    expect(parsed[0]?.raw).toBe(' html ');
    expect(parsed[0]?.literal).toBe('html');
    const source = '@main[]\n  ^m[x] [y]\n';
    const result = parse(source);
    const call = result.symbols.calls.find((c) => c.methodName === 'm')!;
    expect(call.parameters.map((p) => source.slice(p.range.start, p.range.end))).toEqual(['x']);
    expect(source.slice(call.range.start, call.range.end)).toBe('^m[x]');
  });

  it('derives literal text and option entries per parameter', () => {
    const text = '@main[]\n  ^m["a";$.b(1)]\n  ^taint[html;$v]\n  ^m("where")\n';
    const result = parse(text);
    const mCalls = result.symbols.calls.filter((c) => c.methodName === 'm');
    const options = mCalls[0]!.parameters[1]!;
    expect(options.optionEntries?.map((entry) => entry.key)).toEqual(['b']);
    expect(mCalls[0]!.parameters[0]!.optionEntries).toBeUndefined();
    const taint = result.symbols.calls.find((c) => c.methodName === 'taint')!;
    expect(taint.parameters.map((p) => [p.syntax, text.slice(p.range.start, p.range.end), p.literalText])).toEqual([
      ['square', 'html', 'html'],
      ['square', '$v', undefined],
    ]);
    const round = mCalls[1]!.parameters;
    expect(round.map((p) => p.literalText)).toEqual(['where']);
  });
  it('keeps unbalanced } as text in square arguments and values', () => {
    const text = '@main[]\n^m[hello}world]\n$text[hello}world]\n';
    const result = parse(text);
    expect(result.errors).toEqual([]);
    assertLossless(text, result);
    const call = result.symbols.calls.find((c) => c.methodName === 'm')!;
    expect(
      text.slice(call.arguments[0]!.contentRange.start, call.arguments[0]!.contentRange.end),
    ).toBe('hello}world');
    const variable = result.symbols.variables.find((v) => v.name === 'text')!;
    expect(variable.kind).toBe('write');
    expect(text.slice(variable.range.start, variable.range.end)).toBe('$text[hello}world]');
  });

  it('recovers inner square } inside an outer block and keeps } in a closed square group', () => {
    const closedText = '@main[]\n^if(true){ $v[abc } ] }\n';
    const closed = parse(closedText);
    expect(closed.errors).toEqual([]);
    assertLossless(closedText, closed);
    const openText = '@main[]\n^if(true){ $x[abc } }\n@next[]\n  $result[ok]\n';
    const open = parse(openText);
    expect(open.errors.map((error) => error.code)).toContain('unterminated-group');
    expect(open.symbols.methods.map((method) => method.name)).toContain('next');
    expect(
      open.symbols.variables.some((variable) => variable.name === 'result' && variable.kind === 'write'),
    ).toBe(true);
    assertLossless(openText, open);

    const escapedBracketText = '@main[]\n^if(true){ $x[abc }^] }\n@next[]\n  $result[ok]\n';
    const escapedBracket = parse(escapedBracketText);
    expect(escapedBracket.errors.map((error) => error.code)).toContain('unterminated-group');
    expect(escapedBracket.symbols.methods.map((method) => method.name)).toContain('next');
    expect(
      escapedBracket.symbols.variables.some(
        (variable) => variable.name === 'result' && variable.kind === 'write',
      ),
    ).toBe(true);
    assertLossless(escapedBracketText, escapedBracket);
  });

  it('closes script/style only on a tag-name boundary', () => {
    const text = [
      '@main[]',
      '  <script>var a = "</scripture>"; var b = "</script-x>";</script >',
      '  <style>.a { content: "</styles>"; }</style/>',
      '  <script>var c = 1;var d = "</scripture>";</script>',
      '  <script>var e = 1;</script',
      '',
    ].join('\n');
    const result = parse(text);
    assertLossless(text, result);
    const scriptTokens = result.tokens.filter((token) => token.kind === 'html-script');
    expect(scriptTokens.some((token) => token.text.includes('</scripture>'))).toBe(true);
    expect(scriptTokens.some((token) => token.text.includes('</script-x>'))).toBe(true);
    expect(scriptTokens.some((token) => token.text.includes('var d = "</scripture>"'))).toBe(true);
    expect(scriptTokens[scriptTokens.length - 1]!.text).toContain('var e = 1;</script');
    const styleTokens = result.tokens.filter((token) => token.kind === 'html-style');
    expect(styleTokens.some((token) => token.text.includes('</styles>'))).toBe(true);
    const htmlTags = result.tokens.filter((token) => token.kind === 'html-tag').map((token) => token.text);
    expect(htmlTags).toEqual(
      expect.arrayContaining(['</script >', '</style/>', '</script>']),
    );
    const unclosedOpen = parse(
      '@main[]\n  <scripture>var x = 1;</scripture>\n  <style-x>.a{}</style-x>\n',
    );
    expect(unclosedOpen.tokens.some((token) => token.kind === 'html-script')).toBe(false);
    expect(unclosedOpen.tokens.some((token) => token.kind === 'html-style')).toBe(false);
  });

  it('reports missing and empty call argument groups while keeping calls and lossless CST', () => {
    const missingText = '@main[]\n^foo\n';
    const missing = parse(missingText);
    expect(missing.errors).toEqual([
      { code: 'missing-call-arguments', message: 'missing call argument group', start: 8, end: 12 },
    ]);
    expect(missing.symbols.calls[0]!.arguments).toEqual([]);
    expect(missing.symbols.calls[0]!.parameters).toEqual([]);
    assertLossless(missingText, missing);

    const emptyText = [
      '@main[]',
      '^foo()',
      '^foo(;)',
      '^m(first;)',
      '^m(first; )',
      '^m( )',
      '^m(# comment',
      ')',
      '^m(;;)',
      '^m(first;second)',
      '^m[x]',
      '^m(x;y)',
      '^m{x}',
      '',
    ].join('\n');
    const empty = parse(emptyText);
    const rangeOf = (start: number, end: number) => ({ start, end });
    const emptyErrors = empty.errors.map((error) => ({
      code: error.code,
      message: error.message,
      start: error.start,
      end: error.end,
    }));
    const lineStart = (needle: string, prefix = '') => emptyText.indexOf(`${prefix}${needle}`) + prefix.length;
    const offsets = [
      lineStart('^foo()'),
      lineStart('^foo(;)'),
      lineStart('^m(first;)'),
      lineStart('^m(first; )'),
      lineStart('^m( )'),
      lineStart('^m(# comment'),
      lineStart('^m(;;)'),
    ];
    expect(emptyErrors).toEqual([
      { code: 'empty-call-argument', message: 'empty call argument', ...rangeOf(offsets[0]! + 5, offsets[0]! + 5) },
      { code: 'empty-call-argument', message: 'empty call argument', ...rangeOf(offsets[1]! + 5, offsets[1]! + 5) },
      { code: 'empty-call-argument', message: 'empty call argument', ...rangeOf(offsets[1]! + 6, offsets[1]! + 6) },
      { code: 'empty-call-argument', message: 'empty call argument', ...rangeOf(offsets[2]! + 9, offsets[2]! + 9) },
      { code: 'empty-call-argument', message: 'empty call argument', ...rangeOf(offsets[3]! + 9, offsets[3]! + 10) },
      { code: 'empty-call-argument', message: 'empty call argument', ...rangeOf(offsets[4]! + 3, offsets[4]! + 4) },
      { code: 'empty-call-argument', message: 'empty call argument', ...rangeOf(offsets[5]! + 3, offsets[5]! + 13) },
      { code: 'empty-call-argument', message: 'empty call argument', ...rangeOf(offsets[6]! + 3, offsets[6]! + 3) },
      { code: 'empty-call-argument', message: 'empty call argument', ...rangeOf(offsets[6]! + 4, offsets[6]! + 4) },
      { code: 'empty-call-argument', message: 'empty call argument', ...rangeOf(offsets[6]! + 5, offsets[6]! + 5) },
    ]);
    const emptyCalls = empty.symbols.calls;
    expect(emptyCalls.find((c) => c.methodName === 'foo' && c.arguments[0]!.syntax === 'round')!.parameters).toHaveLength(1);
    expect(emptyCalls.filter((c) => c.methodName === 'foo')[1]!.parameters).toHaveLength(2);
    expect(emptyCalls.filter((c) => c.methodName === 'm').slice(-3).every((c) => c.arguments.length === 1)).toBe(true);
    assertLossless(emptyText, empty);

    const dynamicText = '@main[]\n^self.[$name]\n';
    const dynamic = parse(dynamicText);
    expect(dynamic.errors.map((error) => error.code)).toEqual(['missing-call-arguments']);
    assertLossless(dynamicText, dynamic);
  });
});
