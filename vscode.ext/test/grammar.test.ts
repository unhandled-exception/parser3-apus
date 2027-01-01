import * as fs from 'fs';
import * as path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as oniguruma from 'vscode-oniguruma';
import * as textmate from 'vscode-textmate';

const root = path.resolve(__dirname, '..');
const grammarPath = path.join(root, 'packages', 'extension', 'syntaxes', 'parser3.json');
const fixtures = path.join(root, 'fixtures', 'highlight');

interface Token {
  text: string;
  scopes: string[];
}

let grammar: textmate.IGrammar;

beforeAll(async () => {
  const wasmBin = fs.readFileSync(
    path.join(root, 'node_modules', 'vscode-oniguruma', 'release', 'onig.wasm'),
  ).buffer;
  await oniguruma.loadWASM(wasmBin);
  const raw = JSON.parse(fs.readFileSync(grammarPath, 'utf8'));
  const registry = new textmate.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (sources) => new oniguruma.OnigScanner(sources),
      createOnigString: (str) => new oniguruma.OnigString(str),
    }),
    loadGrammar: async (scopeName) => {
      if (scopeName === 'source.parser3') return textmate.parseRawGrammar(JSON.stringify(raw), grammarPath);
      return null;
    },
  });
  grammar = (await registry.loadGrammar('source.parser3'))!;
});

function tokenizeLines(text: string): Token[][] {
  const result: Token[][] = [];
  let state = textmate.INITIAL;
  for (const line of text.split(/\r?\n/)) {
    const lineTokens = grammar.tokenizeLine(line, state);
    const tokens: Token[] = [];
    for (const token of lineTokens.tokens) {
      const scopes = token.scopes.slice();
      const textSlice = line.slice(token.startIndex, token.endIndex);
      // vscode-textmate может выдавать соседние токены с одинаковыми scopes; объединяем.
      const prev = tokens[tokens.length - 1];
      if (prev && prev.scopes.join(' ') === scopes.join(' ')) {
        prev.text += textSlice;
      } else {
        tokens.push({ text: textSlice, scopes });
      }
    }
    result.push(tokens);
    state = lineTokens.ruleStack;
  }
  return result;
}

function scopesOf(lines: Token[][], needle: string): string[] {
  const candidates = needle.startsWith('@') ? [needle, needle.slice(1)] : [needle];
  for (const tokens of lines) {
    for (const token of tokens) {
      if (candidates.some((c) => token.text.includes(c))) return token.scopes;
    }
  }
  throw new Error(`token not found: ${needle}`);
}

function hasScope(scopes: string[], fragment: string): boolean {
  return scopes.some((s) => s.includes(fragment));
}

function getLine(lines: Token[][], text: string): Token[] {
  const found = lines.find((tokens) => tokens.map((t) => t.text).join('') === text);
  if (!found) throw new Error(`line not found: ${text}`);
  return found;
}

function tokenExact(line: Token[], text: string): Token {
  const found = line.find((token) => token.text === text);
  if (!found) {
    throw new Error(`token not found: ${text} in ${line.map((token) => token.text).join('')}`);
  }
  return found;
}

function lineHasScope(line: Token[], fragment: string): boolean {
  return line.some((token) => hasScope(token.scopes, fragment));
}

function findLine(lines: Token[][], needle: string): Token[] {
  const found = lines.find((tokens) => tokens.map((t) => t.text).join('').includes(needle));
  if (!found) throw new Error(`line not found: ${needle}`);
  return found;
}

describe('TextMate grammar', () => {
  it('highlights nolint directives as directives, including inside class headers', () => {
    const lines = tokenizeLines(
      [
        '# nolint',
        '#\tnolint: undefined-local, option-key',
        '# nolint: bogus',
        '@CLASS',
        'Demo',
        '# nolint',
        '@BASE',
        'Base',
        '# nolint: option-key',
        '@OPTIONS',
        'locals',
        '# nolint: undefined-local',
        '@run[]',
        '# nolint',
        '#   nolint',
        '  $result[ok]',
        '# обычный комментарий',
      ].join('\n'),
    );
    const directiveLines = lines.filter((tokens) =>
      /^#[ \t]*nolint/.test(tokens.map((token) => token.text).join('')),
    );
    expect(directiveLines).toHaveLength(8);
    for (const line of directiveLines) {
      const lineText = line.map((token) => token.text).join('');
      expect(line.length).toBeGreaterThan(0);
      for (const token of line) {
        expect(
          hasScope(token.scopes, 'keyword.control.directive.parser3'),
          `${lineText}: ${JSON.stringify(token)}`,
        ).toBe(true);
        expect(hasScope(token.scopes, 'comment.line')).toBe(false);
      }
    }
    expect(
      hasScope(getLine(lines, '# обычный комментарий')[0]!.scopes, 'comment.line'),
    ).toBe(true);
  });

  it('highlights $. hash keys together with the $ prefix', () => {
    const lines = tokenizeLines(
      ['$.accountID', '$.accountID.field', '$.[$key]', '$.[$key].field'].join('\n'),
    );
    for (const expected of ['$.accountID', '$.accountID.field', '$.[$key]', '$.[$key].field']) {
      const line = findLine(lines, expected);
      expect(line.map((t) => t.text).join('')).toBe(expected);
      for (const token of line) {
        expect(
          hasScope(token.scopes, 'variable.other.parser3'),
          `${expected}: ${JSON.stringify(token)}`,
        ).toBe(true);
      }
    }
  });

  it('keeps nested square brackets balanced for numeric hash keys', () => {
    const lines = tokenizeLines(
      [
        '@CLASS',
        'Demo',
        '',
        '@OPTIONS',
        'locals',
        '',
        '@run[]',
        '  $result[^helper:build[$lItems;',
        '    $.layout[',
        '      $.3[$self.linkFormat]',
        '    ]',
        '    $.layout.3[$self.linkFormat]',
        '    $.3.nested[$.4[value]]',
        '    $.3{value}',
        '    $.3(value)',
        '    $.3.field',
        '    $.layout[$.[$key]]',
        '    ^file::list[./;$.3[.*]]',
        '    $.note[^helper:wrap{${demo.title}. ^helper:stamp[$self._now]}]',
        '  ]]',
        '',
        '@CLASS',
        'After',
        '',
        '@run[]',
        '  $tail[ok]',
      ].join('\n'),
    );
    const expectTokenScope = (line: Token[], text: string, scope: string) => {
      expect(hasScope(tokenExact(line, text).scopes, scope), text).toBe(true);
    };
    const expectSquareClosings = (line: Token[], expected = ']]') => {
      const closings = line.filter((token) => token.text.includes(']'));
      expect(closings.map((token) => token.text).join('')).toBe(expected);
      expect(
        closings.every((token) =>
          hasScope(token.scopes, 'punctuation.section.square.end.parser3'),
        ),
      ).toBe(true);
    };

    const numericPut = findLine(lines, '$.3[$self.linkFormat]');
    expectTokenScope(numericPut, '$.3', 'variable.other.parser3');
    expectTokenScope(numericPut, '[', 'punctuation.section.square.begin.parser3');
    expectTokenScope(numericPut, ']', 'punctuation.section.square.end.parser3');

    const nestedKey = getLine(lines, '    $.layout.3[$self.linkFormat]');
    expectTokenScope(nestedKey, '$.layout.3', 'variable.other.parser3');
    expectTokenScope(nestedKey, '[', 'punctuation.section.square.begin.parser3');

    const nestedKeys = findLine(lines, '$.3.nested[$.4[value]]');
    expectTokenScope(nestedKeys, '$.3.nested', 'variable.other.parser3');
    expectSquareClosings(nestedKeys);

    const curly = findLine(lines, '$.3{value}');
    expectTokenScope(curly, '$.3', 'variable.other.parser3');
    expectTokenScope(curly, '{', 'punctuation.section.curly.begin.parser3');
    expectTokenScope(curly, '}', 'punctuation.section.curly.end.parser3');

    const constructor = findLine(lines, '$.3(value)');
    expectTokenScope(constructor, '$.3', 'variable.other.parser3');
    expectTokenScope(constructor, '(', 'punctuation.section.expression.begin.parser3');
    expectTokenScope(constructor, ')', 'punctuation.section.expression.end.parser3');

    const variable = findLine(lines, '$.3.field');
    expectTokenScope(variable, '$.3.field', 'variable.other.parser3');

    const dynamic = findLine(lines, '$.layout[$.[$key]]');
    expectTokenScope(dynamic, '$.layout', 'variable.other.parser3');
    expectTokenScope(dynamic, '$.[$key]', 'variable.other.parser3');
    expectTokenScope(dynamic, ']', 'punctuation.section.square.end.parser3');

    const fileList = findLine(lines, '^file::list[./;$.3[.*]]');
    expectTokenScope(fileList, '$.3', 'variable.other.parser3');
    const fileListOpens = fileList.filter((token) => token.text === '[');
    expect(fileListOpens).toHaveLength(2);
    expect(
      fileListOpens.every((token) =>
        hasScope(token.scopes, 'punctuation.section.square.begin.parser3'),
      ),
    ).toBe(true);
    expectSquareClosings(fileList);

    expectSquareClosings(getLine(lines, '  ]]'));

    const afterIndex = lines.findIndex((tokens) => tokens.map((t) => t.text).join('') === '  ]]');
    const afterClass = lines
      .slice(afterIndex + 1)
      .find((tokens) => tokens.map((token) => token.text).join('') === '@CLASS')!;
    expect(
      afterClass.every((token) => hasScope(token.scopes, 'keyword.control.directive')),
    ).toBe(true);
    expectTokenScope(getLine(lines, 'After'), 'After', 'entity.name.type.class.parser3');
    const afterMethods = lines.filter(
      (tokens) => tokens.map((token) => token.text).join('') === '@run[]',
    );
    expect(afterMethods.length).toBeGreaterThan(1);
    expectTokenScope(
      afterMethods[afterMethods.length - 1]!,
      '@run',
      'entity.name.function.parser3',
    );
    const tail = getLine(lines, '  $tail[ok]');
    expectTokenScope(tail, '$tail', 'variable.other.parser3');
    expectTokenScope(tail, '[', 'punctuation.section.square.begin.parser3');
    expectTokenScope(tail, ']', 'punctuation.section.square.end.parser3');
  });

  it('highlights Parser3 syntax across files', () => {
    const text = fs.readFileSync(path.join(fixtures, 'syntax.p'), 'utf8');
    const lines = tokenizeLines(text);

    expect(hasScope(scopesOf(lines, '# column one comment'), 'comment.line')).toBe(true);
    // # с отступом — литеральный текст, а не комментарий.
    expect(hasScope(scopesOf(lines, '# indented hash is text'), 'comment.line')).toBe(false);
    expect(hasScope(scopesOf(lines, '@USE'), 'keyword.control.directive')).toBe(true);
    expect(hasScope(scopesOf(lines, '/lib/base.p'), 'string.unquoted.path')).toBe(true);
    expect(hasScope(scopesOf(lines, '@CLASS'), 'keyword.control.directive')).toBe(true);
    expect(hasScope(scopesOf(lines, 'apus/example'), 'entity.name.type.class')).toBe(true);
    expect(hasScope(scopesOf(lines, 'partial'), 'entity.name.type.class')).toBe(true);
    expect(hasScope(scopesOf(lines, 'Parent'), 'entity.name.type.class')).toBe(true);
    expect(hasScope(scopesOf(lines, 'oneOf'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'list'), 'variable.parameter')).toBe(true);
    expect(hasScope(scopesOf(lines, 'trailing comment'), 'comment.line.trailing')).toBe(true);

    // Parser3 внутри HTML-атрибутов, комментариев, script и style.
    const classLine = lines.find((tokens) => tokens.some((t) => t.text === '$className'))!;
    const classAttr = classLine.filter((t) => t.text.includes('$className'));
    expect(classAttr.length).toBeGreaterThan(0);
    expect(hasScope(classAttr[0].scopes, 'variable.other.parser3')).toBe(true);
    expect(
      classLine.some((t) => t.text.includes('js') && hasScope(t.scopes, 'meta.function-call')),
    ).toBe(true);
    expect(hasScope(scopesOf(lines, '$x'), 'variable.other.parser3')).toBe(true);
    expect(hasScope(classLine.find((t) => t.text === '$className')!.scopes, 'string.quoted.double.html')).toBe(true);
    // HTML-комментарий с Parser3
    const commentLine = findLine(lines, 'comment $x');
    expect(hasScope(commentLine.flatMap((t) => t.scopes), 'comment.block.html')).toBe(true);
    expect(hasScope(commentLine.flatMap((t) => t.scopes), 'variable.other.parser3')).toBe(true);
    // Встроенные scopes script и style
    const scriptLine = findLine(lines, 'var x');
    expect(hasScope(scriptLine.flatMap((t) => t.scopes), 'source.js')).toBe(true);
    expect(hasScope(scriptLine.flatMap((t) => t.scopes), 'meta.function-call')).toBe(true);
    const styleLine = findLine(lines, 'color:');
    expect(hasScope(styleLine.flatMap((t) => t.scopes), 'source.css')).toBe(true);
    expect(hasScope(styleLine.flatMap((t) => t.scopes), 'variable.other.parser3')).toBe(true);

    // Вызовы: namespace apus, конструктор, переменные inc/dec/++/--
    expect(hasScope(scopesOf(lines, 'apus/crypto'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'aesEncrypt'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'table'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'sql'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'sql'), 'entity.name.function.constructor')).toBe(false);
    expect(hasScope(scopesOf(lines, 'var.inc'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'var.++'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'var.--'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'var.inc'), 'meta.function-call')).toBe(true);

    // Переменные и присваивание конструктором; $a(...) — не вызов функции.
    expect(hasScope(scopesOf(lines, 'foo-bar'), 'variable.other.parser3')).toBe(true);
    const dynamicPathLine = findLine(lines, 'hash.[$key].x');
    expect(
      dynamicPathLine.some(
        (t) => t.text.includes('$hash') && hasScope(t.scopes, 'variable.other.parser3'),
      ),
    ).toBe(true);
    expect(
      dynamicPathLine.some(
        (t) => t.text.includes('$key') && hasScope(t.scopes, 'variable.other.parser3'),
      ),
    ).toBe(true);
    expect(
      dynamicPathLine.some(
        (t) => t.text === '.x' && hasScope(t.scopes, 'variable.other.parser3'),
      ),
    ).toBe(true);
    const assignLine = findLine(lines, 'lActionIndex + 1');
    expect(assignLine.some((t) => hasScope(t.scopes, 'meta.expression'))).toBe(true);

    // Литеральные скобки в тексте не становятся конструкциями Parser3.
    const literalLine = findLine(lines, 'literal ()');
    for (const token of literalLine) {
      expect(hasScope(token.scopes, 'meta.expression')).toBe(false);
      expect(hasScope(token.scopes, 'meta.code')).toBe(false);
      expect(hasScope(token.scopes, 'meta.string')).toBe(false);
      expect(hasScope(token.scopes, 'meta.function-call')).toBe(false);
    }
  });

  it('keeps Parser3 directives, method names and calls monochromatic', () => {
    const text = [
      '@USE',
      'lib/x.p',
      '@CLASS',
      'MyClass',
      '@OPTIONS',
      'partial',
      '@BASE',
      'Parent',
      '@static:foo[a][b] trailing comment',
      '@/balances/debts/accounts/month/{year}-{month}<post> ~ debts-accounts-month[aRequest]',
      '^apus/crypto:aesEncrypt[$data]',
      '^table::sql{select 1}',
      '^self.cleanMethodArgument[]',
      '^var.inc[]',
      '^if($a){x}',
      '^for($a){x}',
      '^while($a){x}',
      '^continue[]',
      '^break[]',
      '^return[]',
      '^eval($a)',
      '^process($a)',
      '^if-foo[]',
    ].join('\n');
    const lines = tokenizeLines(text);

    for (const directive of ['@USE', '@CLASS', '@OPTIONS', '@BASE']) {
      const line = lines.find((tokens) => tokens.map((t) => t.text).join('') === directive)!;
      expect(line.map((t) => t.text)).toEqual([directive]);
      expect(line.every((t) => hasScope(t.scopes, 'keyword.control.directive'))).toBe(true);
    }
    expect(hasScope(scopesOf(lines, 'lib/x.p'), 'string.unquoted.path')).toBe(true);
    expect(hasScope(scopesOf(lines, 'partial'), 'entity.name.type.class')).toBe(true);
    expect(hasScope(scopesOf(lines, 'MyClass'), 'entity.name.type.class')).toBe(true);
    expect(hasScope(scopesOf(lines, 'Parent'), 'entity.name.type.class')).toBe(true);

    const staticMethod = findLine(lines, '@static:foo');
    const staticHead = [];
    let acc = '';
    for (const token of staticMethod) {
      if (acc.length >= '@static:foo'.length) break;
      staticHead.push(token);
      acc += token.text;
    }
    expect(acc).toBe('@static:foo');
    expect(staticHead.every((t) => hasScope(t.scopes, 'entity.name.function'))).toBe(true);
    expect(staticMethod.some((t) => hasScope(t.scopes, 'punctuation.definition.method'))).toBe(false);

    const complexMethod = findLine(lines, '{year}');
    expect(complexMethod.some((t) => t.text.includes('{year}') && hasScope(t.scopes, 'entity.name.function'))).toBe(true);
    expect(complexMethod.some((t) => hasScope(t.scopes, 'punctuation.definition.method'))).toBe(false);

    for (const call of [
      '^apus/crypto:aesEncrypt',
      '^table::sql',
      '^self.cleanMethodArgument',
      '^var.inc',
    ]) {
      const line = lines.find((tokens) => tokens.map((t) => t.text).join('').startsWith(call))!;
      const head: Token[] = [];
      let headText = '';
      for (const token of line) {
        if (headText.length >= call.length) break;
        head.push(token);
        headText += token.text;
      }
      expect(headText).toBe(call);
      expect(head.every((t) => hasScope(t.scopes, 'entity.name.function'))).toBe(true);
      expect(head.some((t) => hasScope(t.scopes, 'entity.name.type.class'))).toBe(false);
      expect(head.some((t) => hasScope(t.scopes, 'punctuation.separator.namespace'))).toBe(false);
    }

    const ifLine = findLine(lines, '^if($a)');
    expect(hasScope(ifLine.find((t) => t.text === '^if')!.scopes, 'keyword.control.flow')).toBe(true);
    expect(hasScope(ifLine.flatMap((t) => t.scopes), 'variable.other.parser3')).toBe(true);
    for (const keyword of ['for', 'while', 'continue', 'break', 'return']) {
      const line = lines.find((tokens) => tokens.map((t) => t.text).join('').startsWith(`^${keyword}`))!;
      expect(hasScope(line[0].scopes, 'keyword.control.flow')).toBe(true);
    }
    for (const keyword of ['eval', 'process']) {
      const line = lines.find((tokens) => tokens.map((t) => t.text).join('').startsWith(`^${keyword}`))!;
      expect(hasScope(line[0].scopes, 'keyword.parser3')).toBe(true);
    }
    const keywordLikeCall = lines.find(
      (tokens) => tokens.map((t) => t.text).join('') === '^if-foo[]',
    )!;
    expect(hasScope(keywordLikeCall[0].scopes, 'entity.name.function')).toBe(true);
    expect(hasScope(keywordLikeCall[0].scopes, 'keyword')).toBe(false);
  });

  it('recognizes Parser3 escapes before calls in every context', () => {
    const text = [
      '^A.filespec.match[^"^(?:^taint[regex][$request:document-root])(.+?)(?:/common.p^$)]{^$MAIN:[__PF_ROOT__][$match.1]}',
      '@CLASS',
      'pfClass',
      '@OPTIONS',
      'locals',
      '@auto[]',
    ].join('\n');
    const lines = tokenizeLines(text);
    const regexLine = lines[0];
    expect(
      regexLine.some((t) => t.text === '^$' && hasScope(t.scopes, 'constant.character.escape')),
    ).toBe(true);
    expect(
      regexLine.some((t) => t.text === '^$' && hasScope(t.scopes, 'meta.function-call')),
    ).toBe(false);

    const classLine = lines.find((tokens) => tokens.map((t) => t.text).join('') === '@CLASS')!;
    expect(classLine.every((t) => hasScope(t.scopes, 'keyword.control.directive'))).toBe(true);
    expect(hasScope(scopesOf(lines, 'pfClass'), 'entity.name.type.class')).toBe(true);
    const optionsLine = lines.find((tokens) => tokens.map((t) => t.text).join('') === '@OPTIONS')!;
    expect(optionsLine.every((t) => hasScope(t.scopes, 'keyword.control.directive'))).toBe(true);
    expect(hasScope(scopesOf(lines, 'locals'), 'entity.name.type.class')).toBe(true);
    expect(hasScope(scopesOf(lines, '@auto'), 'entity.name.function')).toBe(true);

    const contexts = [
      '<div data-x="^$">',
      '<!-- ^$ -->',
      '<script>var x = ^$;</script>',
      '<style>.a { color: ^$; }</style>',
      '^if(^$){x}',
    ].join('\n');
    for (const line of tokenizeLines(contexts)) {
      expect(
        line.some((t) => t.text === '^$' && hasScope(t.scopes, 'constant.character.escape')),
      ).toBe(true);
    }
  });

  it('closes calls before enclosing closing brackets', () => {
    const nestedCall = tokenizeLines('$result[^array::copy[$aValues]]\n@CLASS\n');
    const afterNested = nestedCall.find((tokens) => tokens.map((t) => t.text).join('') === '@CLASS')!;
    expect(afterNested.every((t) => hasScope(t.scopes, 'keyword.control.directive'))).toBe(true);
  });

  it('styles ^rem as a comment including nested braces and ^} escapes', () => {
    const text = fs.readFileSync(path.join(fixtures, 'rem.p'), 'utf8');
    const lines = tokenizeLines(text);
    const firstLine = lines[0].filter((t) => t.text.trim().length > 0);
    expect(firstLine.every((t) => hasScope(t.scopes, 'comment.block.parser3'))).toBe(true);
    const nested = lines[1].filter((t) => t.text.trim().length > 0);
    expect(nested.some((t) => hasScope(t.scopes, 'comment.block.parser3'))).toBe(true);
    expect(nested.every((t) => hasScope(t.scopes, 'comment.block.parser3'))).toBe(true);
    expect(nested.map((t) => t.text).join('')).toContain('nested { braces } and ^} escape');
  });


  it('highlights regexp arguments only in known call contexts', () => {
    const source = [
      String.raw`^regex::create[^^[a-z]+^$][gi]`,
      String.raw`^string.match[^^(foo|bar)\d+^$][g]{$0}`,
      String.raw`^file:list[./;.*\.p]`,
      String.raw`^file::list[./][$.filter[^^[a-z0-9]+^$]]`,
      String.raw`^file:list[./][.*\.p]`,
      String.raw`^file::list[./;$.filter[def]]`,
      String.raw`^string.match[^regex::create[x][gi]]`,
      String.raw`^plain[pattern]`,
      String.raw`^taint[regex][$x]`,
      String.raw`$s[pattern]`,
    ].join('\n');
    const lines = tokenizeLines(source);

    const createLine = getLine(lines, String.raw`^regex::create[^^[a-z]+^$][gi]`);
    expect(hasScope(tokenExact(createLine, '^^').scopes, 'keyword.control.anchor.regexp')).toBe(true);
    expect(hasScope(tokenExact(createLine, '^$').scopes, 'keyword.control.anchor.regexp')).toBe(true);
    expect(lineHasScope(createLine, 'string.regexp.parser3')).toBe(true);
    expect(lineHasScope(createLine, 'constant.other.character-class.set.regexp')).toBe(true);
    expect(lineHasScope(createLine, 'constant.other.character-class.range.regexp')).toBe(true);
    expect(hasScope(tokenExact(createLine, '+').scopes, 'keyword.operator.quantifier.regexp')).toBe(true);
    expect(hasScope(tokenExact(createLine, 'gi').scopes, 'string.regexp.parser3')).toBe(false);

    const matchLine = getLine(lines, String.raw`^string.match[^^(foo|bar)\d+^$][g]{$0}`);
    expect(hasScope(tokenExact(matchLine, '^^').scopes, 'keyword.control.anchor.regexp')).toBe(true);
    expect(hasScope(tokenExact(matchLine, '^$').scopes, 'keyword.control.anchor.regexp')).toBe(true);
    expect(hasScope(tokenExact(matchLine, '|').scopes, 'keyword.operator.or.regexp')).toBe(true);
    expect(hasScope(tokenExact(matchLine, '+').scopes, 'keyword.operator.quantifier.regexp')).toBe(true);
    expect(hasScope(tokenExact(matchLine, '\\d').scopes, 'constant.character')).toBe(true);
    expect(hasScope(tokenExact(matchLine, 'foo').scopes, 'meta.group.regexp')).toBe(true);
    expect(hasScope(tokenExact(matchLine, 'g').scopes, 'string.regexp.parser3')).toBe(false);

    const listLine = getLine(lines, String.raw`^file:list[./;.*\.p]`);
    expect(hasScope(tokenExact(listLine, './').scopes, 'string.regexp.parser3')).toBe(false);
    expect(hasScope(tokenExact(listLine, '*').scopes, 'keyword.operator.quantifier.regexp')).toBe(true);
    expect(hasScope(tokenExact(listLine, '\\.').scopes, 'constant.character')).toBe(true);

    const filterLine = getLine(lines, String.raw`^file::list[./][$.filter[^^[a-z0-9]+^$]]`);
    expect(hasScope(tokenExact(filterLine, './').scopes, 'string.regexp.parser3')).toBe(false);
    expect(hasScope(tokenExact(filterLine, '$.filter').scopes, 'variable.other.parser3')).toBe(true);
    expect(lineHasScope(filterLine, 'constant.other.character-class.range.regexp')).toBe(true);
    expect(hasScope(tokenExact(filterLine, '+').scopes, 'keyword.operator.quantifier.regexp')).toBe(true);
    expect(lineHasScope(filterLine, 'keyword.control.anchor.regexp')).toBe(true);

    const secondListLine = getLine(lines, String.raw`^file:list[./][.*\.p]`);
    expect(hasScope(tokenExact(secondListLine, './').scopes, 'string.regexp.parser3')).toBe(false);
    expect(hasScope(tokenExact(secondListLine, '*').scopes, 'keyword.operator.quantifier.regexp')).toBe(true);

    const semicolonFilterLine = getLine(lines, String.raw`^file::list[./;$.filter[def]]`);
    expect(hasScope(tokenExact(semicolonFilterLine, './').scopes, 'string.regexp.parser3')).toBe(false);
    expect(hasScope(tokenExact(semicolonFilterLine, 'def').scopes, 'string.regexp.parser3')).toBe(true);

    const nestedMatchLine = getLine(lines, String.raw`^string.match[^regex::create[x][gi]]`);
    expect(hasScope(tokenExact(nestedMatchLine, 'x').scopes, 'string.regexp.parser3')).toBe(true);

    for (const ordinary of [String.raw`^plain[pattern]`, String.raw`^taint[regex][$x]`, String.raw`$s[pattern]`]) {
      const line = getLine(lines, ordinary);
      expect(lineHasScope(line, 'string.regexp.parser3')).toBe(false);
    }
  });

  it('handles Parser3 escaping and boundaries inside regexp arguments', () => {
    const source = [
      String.raw`^string.match[^^\pL+^$][g]`,
      String.raw`^string.match[[^^\pL]+]`,
      String.raw`^string.match[[^$a]+]`,
      String.raw`^string.match[a^;b;gi]`,
      String.raw`^string.match[^@^"^:^#41]`,
      String.raw`^string.match[a^(b^)c]`,
      String.raw`^string.match[^^($prefix|^lower.mid($i;1))+^$]`,
      String.raw`^string.match[^[a^]b^]]`,
      String.raw`^string.match[a^{2,3^}]`,
      String.raw`^string.split[^regex::create[\s*,\s*;g];;v]`,
      String.raw`^file:list[.; $.stat(true) $.filter[.*] $.no-such-options[] ]`,
      String.raw`^file:list[.; $.filter[ $.hash[] ] ]`,
      '@CLASS',
      'EscapedOnly',
    ].join('\n');
    const lines = tokenizeLines(source);

    const pLine = getLine(lines, String.raw`^string.match[^^\pL+^$][g]`);
    expect(hasScope(tokenExact(pLine, '\\pL').scopes, 'constant.character')).toBe(true);
    expect(hasScope(tokenExact(pLine, '^$').scopes, 'keyword.control.anchor.regexp')).toBe(true);
    expect(hasScope(tokenExact(pLine, 'g').scopes, 'string.regexp.parser3')).toBe(false);

    const negatedClass = getLine(lines, String.raw`^string.match[[^^\pL]+]`);
    const negation = tokenExact(negatedClass, '^^');
    expect(hasScope(negation.scopes, 'keyword.operator.negation.regexp')).toBe(true);
    expect(hasScope(negation.scopes, 'keyword.control.anchor.regexp')).toBe(false);
    expect(hasScope(tokenExact(negatedClass, '\\pL').scopes, 'constant.other.character-class.set.regexp')).toBe(true);

    const dollarClass = getLine(lines, String.raw`^string.match[[^$a]+]`);
    expect(hasScope(tokenExact(dollarClass, '^$').scopes, 'keyword.control.anchor.regexp')).toBe(false);
    expect(hasScope(tokenExact(dollarClass, '^$').scopes, 'string.regexp.parser3')).toBe(true);

    const semicolon = getLine(lines, String.raw`^string.match[a^;b;gi]`);
    expect(tokenExact(semicolon, '^;').scopes.some((s) => s.includes('escape'))).toBe(true);
    expect(hasScope(tokenExact(semicolon, '^;').scopes, 'punctuation.separator.parameters')).toBe(false);
    expect(hasScope(tokenExact(semicolon, 'gi').scopes, 'string.regexp.parser3')).toBe(false);

    const escapes = getLine(lines, String.raw`^string.match[^@^"^:^#41]`);
    for (const escape of ['^@', '^"', '^:', '^#41']) {
      expect(
        escapes.some(
          (token) => token.text.includes(escape) && token.scopes.some((s) => s.includes('escape')),
        ),
      ).toBe(true);
    }

    const escapedGroup = getLine(lines, String.raw`^string.match[a^(b^)c]`);
    expect(hasScope(tokenExact(escapedGroup, '^(').scopes, 'constant.character.escape.parser3')).toBe(true);
    expect(hasScope(tokenExact(escapedGroup, '^(').scopes, 'punctuation.definition.group')).toBe(false);
    expect(hasScope(tokenExact(escapedGroup, 'b').scopes, 'string.regexp.parser3')).toBe(true);
    expect(hasScope(tokenExact(escapedGroup, '^)').scopes, 'constant.character.escape.parser3')).toBe(true);

    const interpolation = getLine(
      lines,
      String.raw`^string.match[^^($prefix|^lower.mid($i;1))+^$]`,
    );
    expect(hasScope(tokenExact(interpolation, '$prefix').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(interpolation, '^lower.mid').scopes, 'entity.name.function')).toBe(true);
    expect(hasScope(tokenExact(interpolation, '$i').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(interpolation, '+').scopes, 'keyword.operator.quantifier.regexp')).toBe(true);

    const escapedClass = getLine(lines, String.raw`^string.match[^[a^]b^]]`);
    expect(lineHasScope(escapedClass, 'constant.other.character-class.set.regexp')).toBe(false);
    for (const escape of ['^[', '^]']) {
      expect(
        escapedClass.some(
          (token) => token.text.includes(escape) && token.scopes.some((s) => s.includes('escape')),
        ),
      ).toBe(true);
    }

    const escapedQuantifier = getLine(lines, String.raw`^string.match[a^{2,3^}]`);
    expect(lineHasScope(escapedQuantifier, 'keyword.operator.quantifier.regexp')).toBe(false);
    for (const escape of ['^{', '^}']) {
      expect(
        escapedQuantifier.some(
          (token) => token.text.includes(escape) && token.scopes.some((s) => s.includes('escape')),
        ),
      ).toBe(true);
    }

    const nested = getLine(lines, String.raw`^string.split[^regex::create[\s*,\s*;g];;v]`);
    expect(hasScope(tokenExact(nested, '\\s').scopes, 'constant.character')).toBe(true);
    expect(hasScope(tokenExact(nested, '*').scopes, 'keyword.operator.quantifier.regexp')).toBe(true);
    expect(hasScope(tokenExact(nested, 'g').scopes, 'string.regexp.parser3')).toBe(false);
    expect(
      nested.some(
        (token) => token.text.includes('v') && !hasScope(token.scopes, 'string.regexp.parser3'),
      ),
    ).toBe(true);

    for (const complexList of [
      String.raw`^file:list[.; $.stat(true) $.filter[.*] $.no-such-options[] ]`,
      String.raw`^file:list[.; $.filter[ $.hash[] ] ]`,
    ]) {
      const line = getLine(lines, complexList);
      const last = line[line.length - 1];
      expect(last.text).toBe(']');
      expect(hasScope(last.scopes, 'punctuation.section.square.end.parser3')).toBe(true);
    }
    const complexFilterLine = getLine(
      lines,
      String.raw`^file:list[.; $.stat(true) $.filter[.*] $.no-such-options[] ]`,
    );
    expect(hasScope(tokenExact(complexFilterLine, '*').scopes, 'keyword.operator.quantifier.regexp')).toBe(true);

    const nextLine = getLine(lines, '@CLASS');
    expect(nextLine.every((t) => hasScope(t.scopes, 'keyword.control.directive'))).toBe(true);
    expect(lineHasScope(nextLine, 'string.regexp.parser3')).toBe(false);
    const plainNext = getLine(lines, 'EscapedOnly');
    expect(lineHasScope(plainNext, 'string.regexp.parser3')).toBe(false);
  });

  it('treats backslash before a Parser3 escape as one regexp escape', () => {
    const pf2Line = String.raw`    ^if($lStatic && ^lTempl.text.match[^^@^taint[$lInit]\^[][nm]){`;
    const combinedEscapes = [
      [String.raw`^string.match[\^[]`, String.raw`\^[`],
      [String.raw`^string.match[\^]]`, String.raw`\^]`],
      [String.raw`^string.match[\^#41]`, String.raw`\^#41`],
      [String.raw`^string.match[\^^]`, String.raw`\^^`],
      [String.raw`^string.match[\^$]`, String.raw`\^$`],
      [String.raw`^string.match[\^;]`, String.raw`\^;`],
    ] as const;
    const source = [
      '@main[]',
      pf2Line,
      String.raw`  ^throw[template.import.static.init;]`,
      '}',
      '# comment',
      ...combinedEscapes.map(([lineText]) => lineText),
      String.raw`^string.match[[\^]]]`,
      String.raw`^string.match[\\^[]`,
      String.raw`^string.match[^[]`,
      String.raw`^string.match[^^@]`,
      String.raw`^string.match[^$]`,
      '@CLASS',
      'EscapedRegex',
    ].join('\n');
    const lines = tokenizeLines(source);
    const expectRegexpEscape = (token: Token) => {
      expect(hasScope(token.scopes, 'constant.character.escape.regexp')).toBe(true);
      expect(hasScope(token.scopes, 'constant.character.escape.parser3')).toBe(false);
    };

    const matchLine = getLine(lines, pf2Line);
    const combined = tokenExact(matchLine, String.raw`\^[`);
    expectRegexpEscape(combined);
    expect(hasScope(combined.scopes, 'constant.character.escape.backslash.regexp')).toBe(true);
    const optionsToken = tokenExact(matchLine, 'nm');
    expect(hasScope(optionsToken.scopes, 'meta.parameter.string.parser3')).toBe(true);
    expect(hasScope(optionsToken.scopes, 'string.regexp.parser3')).toBe(false);
    const optionsIndex = matchLine.indexOf(optionsToken);
    expect(hasScope(matchLine[optionsIndex - 1].scopes, 'punctuation.section.square.begin.parser3')).toBe(true);
    expect(hasScope(matchLine[optionsIndex + 1].scopes, 'punctuation.section.square.end.parser3')).toBe(true);
    const throwLine = findLine(lines, '^throw');
    expect(hasScope(tokenExact(throwLine, '^throw').scopes, 'meta.function-call')).toBe(true);
    expect(lineHasScope(throwLine, 'string.regexp.parser3')).toBe(false);
    expect(lineHasScope(findLine(lines, '# comment'), 'string.regexp.parser3')).toBe(false);

    for (const [lineText, escape] of combinedEscapes) {
      const line = getLine(lines, lineText);
      expectRegexpEscape(tokenExact(line, escape));
      const end = line[line.length - 1];
      expect(end.text).toBe(']');
      expect(hasScope(end.scopes, 'punctuation.section.square.end.parser3')).toBe(true);
    }

    const classLine = getLine(lines, String.raw`^string.match[[\^]]]`);
    const classEscape = tokenExact(classLine, String.raw`\^]`);
    expectRegexpEscape(classEscape);
    expect(hasScope(classEscape.scopes, 'constant.other.character-class.set.regexp')).toBe(true);
    expect(
      hasScope(
        classLine[classLine.length - 1].scopes,
        'punctuation.section.square.end.parser3',
      ),
    ).toBe(true);

    const doubleBackslash = getLine(lines, String.raw`^string.match[\\^[]`);
    expectRegexpEscape(tokenExact(doubleBackslash, String.raw`\\`));
    expect(
      hasScope(tokenExact(doubleBackslash, String.raw`^[`).scopes, 'constant.character.escape.parser3'),
    ).toBe(true);

    const standaloneEscape = tokenExact(getLine(lines, String.raw`^string.match[^[]`), '^[');
    expect(hasScope(standaloneEscape.scopes, 'constant.character.escape.parser3')).toBe(true);
    expect(hasScope(standaloneEscape.scopes, 'constant.character.escape.regexp')).toBe(false);

    expect(
      hasScope(
        tokenExact(getLine(lines, String.raw`^string.match[^^@]`), '^^').scopes,
        'keyword.control.anchor.regexp',
      ),
    ).toBe(true);
    expect(
      hasScope(
        tokenExact(getLine(lines, String.raw`^string.match[^$]`), '^$').scopes,
        'keyword.control.anchor.regexp',
      ),
    ).toBe(true);

    const nextClass = getLine(lines, '@CLASS');
    expect(nextClass.every((t) => hasScope(t.scopes, 'keyword.control.directive'))).toBe(true);
    expect(lineHasScope(nextClass, 'string.regexp.parser3')).toBe(false);
  });

  it('highlights regexp groups, assertions, escapes and backreferences', () => {
    const lineText = String.raw`^string.match[(?=a)(?!b)(?<=c)(?<!d)(?:e|f)(?<name>[a-z]\p{Lu}\x41\u0041\d{2,3}?)\1\k<name>]`;
    const lines = tokenizeLines(lineText);
    const line = getLine(lines, lineText);

    expect(lineHasScope(line, 'meta.group.assertion.regexp')).toBe(true);
    expect(lineHasScope(line, 'meta.assertion.look-ahead.regexp')).toBe(true);
    expect(lineHasScope(line, 'meta.assertion.negative-look-ahead.regexp')).toBe(true);
    expect(lineHasScope(line, 'meta.assertion.look-behind.regexp')).toBe(true);
    expect(lineHasScope(line, 'meta.assertion.negative-look-behind.regexp')).toBe(true);
    expect(lineHasScope(line, 'meta.group.regexp')).toBe(true);
    expect(lineHasScope(line, 'punctuation.definition.group.no-capture.regexp')).toBe(true);
    expect(lineHasScope(line, 'variable.other.regexp')).toBe(true);
    expect(lineHasScope(line, 'keyword.other.back-reference.regexp')).toBe(true);
    expect(lineHasScope(line, 'keyword.operator.quantifier.regexp')).toBe(true);
    expect(lineHasScope(line, 'constant.other.character-class.range.regexp')).toBe(true);
    expect(lineHasScope(line, 'constant.character')).toBe(true);
    expect(hasScope(tokenExact(line, '\\p{Lu}').scopes, 'constant.character')).toBe(true);
    expect(
      line.some(
        (token) =>
          token.text.includes('\\x41') &&
          hasScope(token.scopes, 'constant.character.numeric.regexp'),
      ),
    ).toBe(true);
    expect(
      line.some(
        (token) =>
          token.text.includes('\\u0041') &&
          hasScope(token.scopes, 'constant.character.numeric.regexp'),
      ),
    ).toBe(true);
    expect(lineHasScope(line, 'keyword.control.anchor.regexp')).toBe(false);
  });

  it('keeps regexp highlighting isolated from ordinary strings, paths and following lines', () => {
    const source = [
      String.raw`^regex::create[[a-z]+][gi]`,
      String.raw`^string.match[abc;g]`,
      String.raw`^file:list[./regex][$.filter[def]]`,
      String.raw`^string.upper[pattern]`,
      String.raw`^apus/regex:create[pattern]`,
      '$text[ordinary (text) with $var]',
      '@USE',
      '/lib/pattern.p',
      '@CLASS',
      'After',
    ].join('\n');
    const lines = tokenizeLines(source);

    const pathLine = getLine(lines, '/lib/pattern.p');
    expect(hasScope(tokenExact(pathLine, '/lib/pattern.p').scopes, 'string.unquoted.path')).toBe(true);
    expect(lineHasScope(pathLine, 'string.regexp.parser3')).toBe(false);
    const createLine = getLine(lines, String.raw`^regex::create[[a-z]+][gi]`);
    expect(lineHasScope(createLine, 'constant.other.character-class.range.regexp')).toBe(true);
    expect(hasScope(tokenExact(createLine, 'gi').scopes, 'string.regexp.parser3')).toBe(false);

    const matchLine = getLine(lines, String.raw`^string.match[abc;g]`);
    expect(hasScope(tokenExact(matchLine, 'abc').scopes, 'string.regexp.parser3')).toBe(true);
    expect(hasScope(tokenExact(matchLine, 'g').scopes, 'string.regexp.parser3')).toBe(false);

    const listLine = getLine(lines, String.raw`^file:list[./regex][$.filter[def]]`);
    expect(hasScope(tokenExact(listLine, './regex').scopes, 'string.regexp.parser3')).toBe(false);
    expect(hasScope(tokenExact(listLine, 'def').scopes, 'string.regexp.parser3')).toBe(true);

    for (const ordinary of [
      String.raw`^string.upper[pattern]`,
      String.raw`^apus/regex:create[pattern]`,
      '$text[ordinary (text) with $var]',
      'After',
    ]) {
      expect(lineHasScope(getLine(lines, ordinary), 'string.regexp.parser3')).toBe(false);
    }
    expect(lineHasScope(getLine(lines, '@CLASS'), 'keyword.control.directive')).toBe(true);
  });


  it('highlights inline-flag, atomic and comment regexp groups', () => {
    const lineText = String.raw`^string.match[(?i:jpe?g)(?>x)(?#note)(?i)]`;
    const line = getLine(tokenizeLines(lineText), lineText);

    expect(lineHasScope(line, 'meta.group.regexp')).toBe(true);
    expect(lineHasScope(line, 'punctuation.definition.group.no-capture.regexp')).toBe(true);
    expect(lineHasScope(line, 'comment.block.regexp')).toBe(true);
    expect(lineHasScope(line, 'keyword.operator.quantifier.regexp')).toBe(true);
    expect(hasScope(tokenExact(line, 'jpe').scopes, 'meta.group.regexp')).toBe(true);
  });

  it('highlights multiline regexp arguments with flow branches', () => {
    const source = [
      '$lMatches[^aURL.match[',
      '    ^^',
      '    (?:([a-zA-Z0-9]+?):(?://)?)?   # 1 - protocol',
      '    ^if(!^aOptions.skipAuth.bool(false)){',
      '        (?:(\\S+?)(?::(\\S+?))?@)?   # 2 - user, 3 - password',
      '        $prefix[$i]^lower.mid($i;1)',
      '    }{',
      '        ()()',
      '    }',
      '    (?:([a-z0-9-\\.]*?@[a-z0-9-9])) # 4 - host',
      '    ^$',
      '][xi]]',
      '^taint[regex][$x]',
      '^regex::create[abc]',
      '$plain[abc]',
      '@CLASS',
      'After',
    ].join('\n');
    const lines = tokenizeLines(source);

    const anchorLine = getLine(lines, '    ^^');
    expect(hasScope(tokenExact(anchorLine, '^^').scopes, 'keyword.control.anchor.regexp')).toBe(true);
    expect(hasScope(tokenExact(anchorLine, '^^').scopes, 'string.regexp.parser3')).toBe(true);

    const protocolLine = getLine(
      lines,
      '    (?:([a-zA-Z0-9]+?):(?://)?)?   # 1 - protocol',
    );
    expect(lineHasScope(protocolLine, 'string.regexp.parser3')).toBe(true);
    expect(lineHasScope(protocolLine, 'meta.group.regexp')).toBe(true);
    expect(lineHasScope(protocolLine, 'punctuation.definition.group.no-capture.regexp')).toBe(true);
    expect(lineHasScope(protocolLine, 'keyword.operator.quantifier.regexp')).toBe(true);

    const ifLine = getLine(lines, '    ^if(!^aOptions.skipAuth.bool(false)){');
    expect(hasScope(tokenExact(ifLine, '^if').scopes, 'keyword.control.flow.parser3')).toBe(true);
    expect(lineHasScope(ifLine, 'entity.name.function.parser3')).toBe(true);

    const branchLine = getLine(
      lines,
      '        (?:(\\S+?)(?::(\\S+?))?@)?   # 2 - user, 3 - password',
    );
    expect(lineHasScope(branchLine, 'string.regexp.parser3')).toBe(true);
    expect(lineHasScope(branchLine, 'meta.group.regexp')).toBe(true);
    expect(lineHasScope(branchLine, 'constant.character')).toBe(true);
    expect(lineHasScope(branchLine, 'keyword.operator.quantifier.regexp')).toBe(true);

    const interpolationLine = getLine(lines, '        $prefix[$i]^lower.mid($i;1)');
    expect(hasScope(tokenExact(interpolationLine, '$prefix').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(interpolationLine, '$i').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(interpolationLine, '^lower.mid').scopes, 'entity.name.function.parser3')).toBe(true);

    const elseLine = getLine(lines, '        ()()');
    expect(lineHasScope(elseLine, 'meta.group.regexp')).toBe(true);
    expect(lineHasScope(elseLine, 'punctuation.definition.group.regexp')).toBe(true);

    const hostLine = getLine(
      lines,
      '    (?:([a-z0-9-\\.]*?@[a-z0-9-9])) # 4 - host',
    );
    expect(lineHasScope(hostLine, 'constant.other.character-class.set.regexp')).toBe(true);
    expect(lineHasScope(hostLine, 'constant.other.character-class.range.regexp')).toBe(true);
    expect(lineHasScope(hostLine, 'keyword.operator.quantifier.regexp')).toBe(true);

    const closeLine = getLine(lines, '][xi]]');
    expect(hasScope(tokenExact(closeLine, 'xi').scopes, 'string.regexp.parser3')).toBe(false);

    expect(lineHasScope(getLine(lines, '^taint[regex][$x]'), 'string.regexp.parser3')).toBe(false);
    expect(lineHasScope(getLine(lines, '^regex::create[abc]'), 'string.regexp.parser3')).toBe(true);
    expect(lineHasScope(getLine(lines, '$plain[abc]'), 'string.regexp.parser3')).toBe(false);

    const directive = getLine(lines, '@CLASS');
    expect(directive.every((t) => hasScope(t.scopes, 'keyword.control.directive'))).toBe(true);
    expect(lineHasScope(directive, 'string.regexp.parser3')).toBe(false);
    expect(lineHasScope(getLine(lines, 'After'), 'string.regexp.parser3')).toBe(false);
  });

  it('highlights multiline regexp groups and character classes', () => {
    const source = [
      '^string.match[',
      '  (foo',
      '   |bar)?',
      '  [a-z\\d',
      '   ^;]+',
      '][g]',
      '@CLASS',
      'After',
    ].join('\n');
    const lines = tokenizeLines(source);

    const groupStart = getLine(lines, '  (foo');
    expect(lineHasScope(groupStart, 'string.regexp.parser3')).toBe(true);
    expect(lineHasScope(groupStart, 'meta.group.regexp')).toBe(true);

    const groupMiddle = getLine(lines, '   |bar)?');
    expect(hasScope(tokenExact(groupMiddle, '|').scopes, 'keyword.operator.or.regexp')).toBe(true);
    expect(lineHasScope(groupMiddle, 'meta.group.regexp')).toBe(true);
    expect(lineHasScope(groupMiddle, 'keyword.operator.quantifier.regexp')).toBe(true);

    const classStart = getLine(lines, '  [a-z\\d');
    expect(lineHasScope(classStart, 'constant.other.character-class.set.regexp')).toBe(true);
    expect(lineHasScope(classStart, 'constant.other.character-class.range.regexp')).toBe(true);
    expect(hasScope(tokenExact(classStart, '\\d').scopes, 'constant.character')).toBe(true);

    const classEnd = getLine(lines, '   ^;]+');
    expect(hasScope(tokenExact(classEnd, '^;').scopes, 'constant.character.escape.parser3')).toBe(true);
    expect(lineHasScope(classEnd, 'constant.other.character-class.set.regexp')).toBe(true);
    expect(lineHasScope(classEnd, 'keyword.operator.quantifier.regexp')).toBe(true);

    const closeLine = getLine(lines, '][g]');
    expect(hasScope(tokenExact(closeLine, 'g').scopes, 'string.regexp.parser3')).toBe(false);

    const directive = getLine(lines, '@CLASS');
    expect(directive.every((t) => hasScope(t.scopes, 'keyword.control.directive'))).toBe(true);
    expect(lineHasScope(directive, 'string.regexp.parser3')).toBe(false);
    expect(lineHasScope(getLine(lines, 'After'), 'string.regexp.parser3')).toBe(false);
  });

  it('does not leak state after unclosed regexp groups', () => {
    const source = [
      String.raw`^string.match[^(a]`,
      String.raw`^string.match[(a]`,
      String.raw`^string.match[[a]`,
      '  b]',
      '@CLASS',
      'After',
    ].join('\n');
    const lines = tokenizeLines(source);

    for (const lineText of [
      String.raw`^string.match[^(a]`,
      String.raw`^string.match[(a]`,
    ]) {
      const line = getLine(lines, lineText);
      const last = line[line.length - 1];
      expect(last.text).toBe(']');
      expect(hasScope(last.scopes, 'punctuation.section.square.end.parser3')).toBe(true);
    }
    const continuedLine = getLine(lines, '  b]');
    const continuedLast = continuedLine[continuedLine.length - 1];
    expect(continuedLast.text).toBe(']');
    expect(hasScope(continuedLast.scopes, 'punctuation.section.square.end.parser3')).toBe(true);
    expect(lineHasScope(continuedLine, 'string.regexp.parser3')).toBe(true);
    const directive = getLine(lines, '@CLASS');
    expect(directive.every((t) => hasScope(t.scopes, 'keyword.control.directive'))).toBe(true);
    expect(lineHasScope(directive, 'string.regexp.parser3')).toBe(false);
    expect(lineHasScope(getLine(lines, 'After'), 'string.regexp.parser3')).toBe(false);
  });

  it('highlights leading-dot numeric literals and keeps unary minus as an operator', () => {
    const source = ['^eval(.5)', '^eval(-.5)', '^eval(123.45)', '^eval(0x1F)'].join('\n');
    const lines = tokenizeLines(source);

    const dotLine = getLine(lines, '^eval(.5)');
    expect(hasScope(tokenExact(dotLine, '.5').scopes, 'constant.numeric.parser3')).toBe(true);

    const negativeLine = getLine(lines, '^eval(-.5)');
    expect(
      hasScope(tokenExact(negativeLine, '-').scopes, 'keyword.operator.symbolic.parser3'),
    ).toBe(true);
    expect(
      hasScope(tokenExact(negativeLine, '.5').scopes, 'constant.numeric.parser3'),
    ).toBe(true);

    expect(
      hasScope(tokenExact(getLine(lines, '^eval(123.45)'), '123.45').scopes, 'constant.numeric.parser3'),
    ).toBe(true);
    expect(
      hasScope(tokenExact(getLine(lines, '^eval(0x1F)'), '0x1F').scopes, 'constant.numeric.parser3'),
    ).toBe(true);
  });

  it('highlights P3 code inside dynamic variable segments', () => {
    const linesSource = [
      '$add($previous_row.[$j] + 1)',
      '$delete($current_row.[^eval($j - 1)] + 1)',
      '$change($previous_row.[^eval($j - 1)])',
      '$array.($i)',
      '$hash.[$key].x',
      '$nested.[^eval($i - 1)].($j).[$k]',
      '$.accountID.field',
      '$.[$key].field',
      '@CLASS',
      'After',
    ];
    const lines = tokenizeLines(linesSource.join('\n'));

    const addLine = getLine(lines, '$add($previous_row.[$j] + 1)');
    expect(hasScope(tokenExact(addLine, '$j').scopes, 'variable.other.parser3')).toBe(true);
    expect(
      addLine.some(
        (t) => t.text.includes('$previous_row') && hasScope(t.scopes, 'variable.other.parser3'),
      ),
    ).toBe(true);
    expect(hasScope(tokenExact(addLine, '[').scopes, 'punctuation.section.square.begin.parser3')).toBe(true);
    expect(hasScope(tokenExact(addLine, ']').scopes, 'punctuation.section.square.end.parser3')).toBe(true);

    const deleteLine = getLine(lines, '$delete($current_row.[^eval($j - 1)] + 1)');
    expect(hasScope(tokenExact(deleteLine, '^eval').scopes, 'keyword.parser3')).toBe(true);
    expect(hasScope(tokenExact(deleteLine, '$j').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(deleteLine, '-').scopes, 'keyword.operator.symbolic.parser3')).toBe(true);
    expect(hasScope(tokenExact(deleteLine, '1').scopes, 'constant.numeric.parser3')).toBe(true);
    expect(deleteLine.some((t) => t.text.includes('$current_row.['))).toBe(false);

    const changeLine = getLine(lines, '$change($previous_row.[^eval($j - 1)])');
    expect(hasScope(tokenExact(changeLine, '^eval').scopes, 'keyword.parser3')).toBe(true);
    expect(hasScope(tokenExact(changeLine, '$j').scopes, 'variable.other.parser3')).toBe(true);

    const arrayLine = getLine(lines, '$array.($i)');
    expect(hasScope(tokenExact(arrayLine, '$i').scopes, 'variable.other.parser3')).toBe(true);
    expect(
      hasScope(tokenExact(arrayLine, '(').scopes, 'punctuation.section.expression.begin.parser3'),
    ).toBe(true);
    expect(
      hasScope(tokenExact(arrayLine, ')').scopes, 'punctuation.section.expression.end.parser3'),
    ).toBe(true);

    const hashLine = getLine(lines, '$hash.[$key].x');
    expect(hasScope(tokenExact(hashLine, '$key').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(hashLine, '.x').scopes, 'variable.other.parser3')).toBe(true);

    const nestedLine = getLine(lines, '$nested.[^eval($i - 1)].($j).[$k]');
    expect(hasScope(tokenExact(nestedLine, '^eval').scopes, 'keyword.parser3')).toBe(true);
    expect(hasScope(tokenExact(nestedLine, '$i').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(nestedLine, '$j').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(nestedLine, '$k').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(nestedLine, '-').scopes, 'keyword.operator.symbolic.parser3')).toBe(true);
    expect(hasScope(tokenExact(nestedLine, '1').scopes, 'constant.numeric.parser3')).toBe(true);

    expect(hasScope(tokenExact(getLine(lines, '$.accountID.field'), '$.accountID.field').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(getLine(lines, '$.[$key].field'), '$.[$key].field').scopes, 'variable.other.parser3')).toBe(true);

    expect(lineHasScope(getLine(lines, '@CLASS'), 'keyword.control.directive')).toBe(true);
    expect(lineHasScope(getLine(lines, 'After'), 'variable.other.parser3')).toBe(false);
  });


  it('highlights constructors and nested expressions after dynamic variable paths', () => {
    const linesSource = [
      '$current_row.[$j](^if($lTemp < $change){$lTemp}{$change})',
      '$result(^math:abs($n - $m))',
      '$self.a.b(^eval($x - 1))',
      '$.accountID.field($x)',
      '$.[$key](^if($x - 1))',
      '@CLASS',
      'After',
    ];
    const lines = tokenizeLines(linesSource.join('\n'));

    const ifLine = getLine(
      lines,
      '$current_row.[$j](^if($lTemp < $change){$lTemp}{$change})',
    );
    const constructorOpen = tokenExact(ifLine, '(');
    expect(hasScope(constructorOpen.scopes, 'meta.expression.parser3')).toBe(true);
    expect(
      hasScope(constructorOpen.scopes, 'punctuation.section.expression.begin.parser3'),
    ).toBe(true);
    expect(hasScope(tokenExact(ifLine, '^if').scopes, 'keyword.control.flow.parser3')).toBe(true);
    expect(hasScope(tokenExact(ifLine, '<').scopes, 'keyword.operator.symbolic.parser3')).toBe(true);
    expect(ifLine.some((t) => t.text === '$lTemp' && hasScope(t.scopes, 'variable.other.parser3'))).toBe(true);
    expect(ifLine.some((t) => t.text === '$change' && hasScope(t.scopes, 'variable.other.parser3'))).toBe(true);

    const resultLine = getLine(lines, '$result(^math:abs($n - $m))');
    expect(hasScope(tokenExact(resultLine, '^math:abs').scopes, 'entity.name.function.parser3')).toBe(true);
    expect(hasScope(tokenExact(resultLine, '$n').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(resultLine, '$m').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(resultLine, '-').scopes, 'keyword.operator.symbolic.parser3')).toBe(true);

    const selfLine = getLine(lines, '$self.a.b(^eval($x - 1))');
    expect(hasScope(tokenExact(selfLine, '(').scopes, 'meta.expression.parser3')).toBe(true);
    expect(hasScope(tokenExact(selfLine, '^eval').scopes, 'keyword.parser3')).toBe(true);
    expect(hasScope(tokenExact(selfLine, '$x').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(selfLine, '-').scopes, 'keyword.operator.symbolic.parser3')).toBe(true);
    expect(hasScope(tokenExact(selfLine, '1').scopes, 'constant.numeric.parser3')).toBe(true);

    const hashConstructorLine = getLine(lines, '$.accountID.field($x)');
    expect(hasScope(tokenExact(hashConstructorLine, '(').scopes, 'meta.expression.parser3')).toBe(true);
    expect(hasScope(tokenExact(hashConstructorLine, '$x').scopes, 'variable.other.parser3')).toBe(true);

    const dynamicKeyLine = getLine(lines, '$.[$key](^if($x - 1))');
    expect(hasScope(tokenExact(dynamicKeyLine, '(').scopes, 'meta.expression.parser3')).toBe(true);
    expect(hasScope(tokenExact(dynamicKeyLine, '^if').scopes, 'keyword.control.flow.parser3')).toBe(true);
    expect(hasScope(tokenExact(dynamicKeyLine, '$x').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(dynamicKeyLine, '-').scopes, 'keyword.operator.symbolic.parser3')).toBe(true);
    expect(hasScope(tokenExact(dynamicKeyLine, '1').scopes, 'constant.numeric.parser3')).toBe(true);

    expect(lineHasScope(getLine(lines, '@CLASS'), 'keyword.control.directive')).toBe(true);
    expect(lineHasScope(getLine(lines, 'After'), 'variable.other.parser3')).toBe(false);
  });

  it('highlights closing brackets of hash-key PUT blocks inside call arguments', () => {
    const firstSource = [
      '@create[aOptions]',
      '## aOptions.tableName',
      '  ^BASE:create[^hash::create[$aOptions]',
      '    $.tableName[^ifdef[$aOptions.tableName]{$aOptions.core.tables.accounts_exempts}]',
      '    $.allAsTable(true)',
      '  ]',
      '',
      '  ^self.addFields[',
      '    $.regionID[$.dbField[region_id] $.processor[int] $.widget[none]]',
      '    $.mcID[$.dbField[mc_id] $.processor[int] $.widget[none]]',
      '    $.isOutdated[$.dbField[is_outdated] $.processor[bool] $.label[]]',
      '  ]',
    ];
    const firstLines = tokenizeLines(firstSource.join('\n'));
    const tableLine = findLine(firstLines, '$.tableName');
    expect(
      tableLine
        .filter((t) => t.text.includes(']'))
        .every((t) => hasScope(t.scopes, 'punctuation.section.square.end.parser3')),
    ).toBe(true);
    const allAsTableLine = findLine(firstLines, '$.allAsTable(true)');
    expect(allAsTableLine.some((t) => hasScope(t.scopes, 'meta.parameter.string.parser3'))).toBe(
      true,
    );
    for (const index of [5, 11]) {
      const closing = firstLines[index]!.filter((t) => t.text.includes(']'));
      expect(closing.length).toBeGreaterThan(0);
      expect(
        closing.every((t) => hasScope(t.scopes, 'punctuation.section.square.end.parser3')),
      ).toBe(true);
    }
    const regionLine = findLine(firstLines, '$.regionID');
    expect(
      regionLine.some(
        (t) => t.text.includes('$.regionID') && hasScope(t.scopes, 'variable.other.parser3'),
      ),
    ).toBe(true);

    const secondSource = [
      '@create[aOptions]',
      '  ^self.addFields[',
      '    $.accountExemptHashKey[',
      "      $.expression[$self.accountID::text || '|' || immutable_date_to_text($self.exemptStartDate)]",
      '    ]',
      '    $.manFullname[$.expression[$p.manFullname]]',
      '    $.expired[$.expression[',
      '      case when $self.exemptFinishDate is not null',
      '      then 1',
      '      else 0',
      '      end',
      '    ]]',
      '  ]',
    ];
    const secondLines = tokenizeLines(secondSource.join('\n'));
    for (const line of secondLines.slice(1)) {
      for (const token of line.filter((t) => t.text.includes(']'))) {
        expect(
          hasScope(token.scopes, 'punctuation.section.square.end.parser3'),
          `${JSON.stringify(token)}`,
        ).toBe(true);
      }
    }
    const expiredLine = findLine(secondLines, '$.expired');
    expect(
      expiredLine.some(
        (t) => t.text.includes('$.expired') && hasScope(t.scopes, 'variable.other.parser3'),
      ),
    ).toBe(true);
    expect(
      secondLines[secondLines.length - 1]!.some((t) =>
        hasScope(t.scopes, 'punctuation.section.square.end.parser3'),
      ),
    ).toBe(true);

    const curlyLine = tokenizeLines('$.body{$x}')[0]!;
    expect(hasScope(tokenExact(curlyLine, '$.body').scopes, 'variable.other.parser3')).toBe(true);
    expect(hasScope(tokenExact(curlyLine, '$x').scopes, 'variable.other.parser3')).toBe(true);
    expect(
      hasScope(tokenExact(curlyLine, '}').scopes, 'punctuation.section.curly.end.parser3'),
    ).toBe(true);
  });

  it('maps semantic token scopes to the target palette and disables bracket colorization', () => {
    const languageConfig = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'extension', 'language-configuration.json'), 'utf8'),
    ) as { colorizedBracketPairs?: unknown };
    expect(languageConfig.colorizedBracketPairs).toEqual([]);
    const pkg = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'extension', 'package.json'), 'utf8'),
    ) as {
      contributes: {
        semanticTokenScopes?: Array<{ language: string; scopes: Record<string, string[]> }>;
      };
    };
    const scopes = pkg.contributes.semanticTokenScopes?.find((s) => s.language === 'parser3')?.scopes;
    expect(scopes).toEqual({
      class: ['entity.name.type.class.parser3'],
      method: ['entity.name.function.parser3'],
      parameter: ['variable.parameter.parser3'],
      variable: ['variable.other.parser3'],
      property: ['variable.other.parser3'],
      decorator: ['keyword.control.directive.parser3'],
      string: ['string'],
      comment: ['comment'],
      keyword: ['keyword.control.flow.parser3', 'keyword.parser3', 'keyword'],
      number: ['constant.numeric'],
      operator: ['keyword.operator'],
    });
  });

  it('does not include catalog/SQL logic in the TextMate grammar', () => {
    const raw = fs.readFileSync(grammarPath, 'utf8');
    expect(raw.toLowerCase()).not.toContain('parser3.builtin.sql');
    expect(raw.toLowerCase()).not.toContain('aesencrypt');
  });
  it('closes script and style blocks only on tag-name boundaries', () => {
    const lines = tokenizeLines(
      [
        '<script>',
        'var inside = 1;',
        '</scripture>',
        'var stillInside = 1;',
        '</script-x>',
        'var alsoInside = 1;',
        '</script >',
        'var afterScript = 1;',
        '<style>',
        '.a { color: red; }',
        '</styles>',
        '.b { color: blue; }',
        '</style-x>',
        '.c { color: lime; }',
        '</style/>',
        '.d { color: green; }',
        '<scripture>',
        'var notScript = 1;',
        '<stylesheet>',
        '.notStyle { color: black; }',
      ].join('\n'),
    );
    expect(lineHasScope(getLine(lines, 'var inside = 1;'), 'source.js')).toBe(true);
    expect(lineHasScope(getLine(lines, 'var stillInside = 1;'), 'source.js')).toBe(true);
    expect(lineHasScope(getLine(lines, 'var alsoInside = 1;'), 'source.js')).toBe(true);
    expect(lineHasScope(getLine(lines, 'var afterScript = 1;'), 'source.js')).toBe(false);
    expect(lineHasScope(getLine(lines, '.a { color: red; }'), 'source.css')).toBe(true);
    expect(lineHasScope(getLine(lines, '.b { color: blue; }'), 'source.css')).toBe(true);
    expect(lineHasScope(getLine(lines, '.c { color: lime; }'), 'source.css')).toBe(true);
    expect(lineHasScope(getLine(lines, '.d { color: green; }'), 'source.css')).toBe(false);
    expect(lineHasScope(getLine(lines, 'var notScript = 1;'), 'source.js')).toBe(false);
    expect(lineHasScope(getLine(lines, '.notStyle { color: black; }'), 'source.css')).toBe(false);

    const unclosed = tokenizeLines(
      ['<script>', 'var x = 1;', '</script', 'var y = 2;'].join('\n'),
    );
    expect(lineHasScope(getLine(unclosed, 'var y = 2;'), 'source.js')).toBe(true);

    const upper = tokenizeLines(
      [
        '<SCRIPT>',
        'var upperInside = 1;',
        '</SCRIPTURE>',
        'var upperStillInside = 1;',
        '</SCRIPT >',
        'var afterUpperScript = 1;',
        '<STYLE>',
        '.upper { color: red; }',
        '</STYLES>',
        '.upperStill { color: blue; }',
        '</STYLE/>',
        '.upperAfter { color: green; }',
      ].join('\n'),
    );
    expect(lineHasScope(getLine(upper, 'var upperInside = 1;'), 'source.js')).toBe(true);
    expect(lineHasScope(getLine(upper, 'var upperStillInside = 1;'), 'source.js')).toBe(true);
    expect(lineHasScope(getLine(upper, 'var afterUpperScript = 1;'), 'source.js')).toBe(false);
    expect(lineHasScope(getLine(upper, '.upper { color: red; }'), 'source.css')).toBe(true);
    expect(lineHasScope(getLine(upper, '.upperStill { color: blue; }'), 'source.css')).toBe(true);
    expect(lineHasScope(getLine(upper, '.upperAfter { color: green; }'), 'source.css')).toBe(false);
  });
});
