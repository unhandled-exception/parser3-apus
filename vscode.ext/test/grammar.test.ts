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

function findLine(lines: Token[][], needle: string): Token[] {
  const found = lines.find((tokens) => tokens.map((t) => t.text).join('').includes(needle));
  if (!found) throw new Error(`line not found: ${needle}`);
  return found;
}

describe('TextMate grammar', () => {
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
    expect(hasScope(scopesOf(lines, 'partial'), 'keyword.other.option')).toBe(true);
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
    expect(hasScope(scopesOf(lines, 'aes-encrypt'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'table'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'sql'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'sql'), 'entity.name.function.constructor')).toBe(false);
    expect(hasScope(scopesOf(lines, 'var.inc'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'var.++'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'var.--'), 'entity.name.function')).toBe(true);
    expect(hasScope(scopesOf(lines, 'var.inc'), 'meta.function-call')).toBe(true);

    // Переменные и присваивание конструктором; $a(...) — не вызов функции.
    expect(hasScope(scopesOf(lines, 'foo-bar'), 'variable.other.parser3')).toBe(true);
    expect(hasScope(scopesOf(lines, 'hash.[$key].x'), 'variable.other.parser3')).toBe(true);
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
      '^apus/crypto:aes-encrypt[$data]',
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
    expect(hasScope(scopesOf(lines, 'partial'), 'keyword.other.option')).toBe(true);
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
      '^apus/crypto:aes-encrypt',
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
    expect(hasScope(scopesOf(lines, 'locals'), 'keyword.other.option')).toBe(true);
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
    expect(raw.toLowerCase()).not.toContain('aes-encrypt');
  });
});
