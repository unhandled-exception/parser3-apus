import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { damerauLevenshtein } from '../packages/server/src';
import {
  editDistance,
  isLegitimateNeighborPair,
  similarity,
  suggestIdentifier,
  suggestOptionKey,
  trigrams,
} from '../packages/server/src/typo-suggest';

// Канонические векторы синхронизированы с контрактом `apus/string` (#501).
function trigramCounts(text: string): Record<string, number> {
  return Object.fromEntries(trigrams(text));
}

describe('typo-suggest edit distance', () => {
  it('matches canonical true unrestricted Damerau-Levenshtein vectors', () => {
    expect(editDistance('', '')).toBe(0);
    expect(editDistance('abc', '')).toBe(3);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('limit', 'limit')).toBe(0);
    expect(editDistance('Limit', 'limit')).toBe(0);
    expect(editDistance('limit', 'limt')).toBe(1);
    expect(editDistance('limit', 'limitt')).toBe(1);
    expect(editDistance('limit', 'lomit')).toBe(1);
    expect(editDistance('limit', 'limti')).toBe(1);
    expect(editDistance('limit', 'limti')).toBe(editDistance('limti', 'limit'));
    expect(editDistance('CA', 'ABC')).toBe(2);
    expect(editDistance('ABC', 'CA')).toBe(2);
    expect(damerauLevenshtein('CA', 'ABC')).toBe(3);
    expect(editDistance('one-line', 'one_line')).toBe(1);
    expect(editDistance('a-b', 'ab')).toBe(1);
    expect(editDistance('Привет', 'привет')).toBe(0);
    expect(editDistance('ёж', 'еж')).toBe(1);
    expect(editDistance('😀a', '😀b')).toBe(1);
  });
});

describe('typo-suggest pg trigrams', () => {
  it('builds padded word trigrams with counts and similarity', () => {
    expect(trigramCounts('Hello world')).toEqual({
      '  h': 1,
      ' he': 1,
      hel: 1,
      ell: 1,
      llo: 1,
      'lo ': 1,
      '  w': 1,
      ' wo': 1,
      wor: 1,
      orl: 1,
      rld: 1,
      'ld ': 1,
    });
    expect(trigramCounts('Hello hello')).toEqual({
      '  h': 2,
      ' he': 2,
      hel: 2,
      ell: 2,
      llo: 2,
      'lo ': 2,
    });
    expect(trigramCounts('a')).toEqual({ '  a': 1, ' a ': 1 });
    expect(trigramCounts('ab')).toEqual({ '  a': 1, ' ab': 1, 'ab ': 1 });
    expect(trigramCounts('---')).toEqual({});
    expect(trigramCounts('')).toEqual({});
    expect(trigramCounts('Привет-мир')).toMatchObject({ '  п': 1, при: 1, вет: 1 });
    expect(trigrams('Привет-мир').has('т м')).toBe(false);

    expect(similarity('hello', 'hello')).toBe(1);
    expect(similarity('hello', 'Hello')).toBe(1);
    expect(similarity('hello', 'hallo')).toBeCloseTo(1 / 3, 10);
    expect(similarity('hallo', 'hello')).toBeCloseTo(1 / 3, 10);
    expect(similarity('ab', 'ad')).toBeCloseTo(1 / 5, 10);
    expect(similarity('hello', 'world')).toBe(0);
    expect(similarity('---', '...')).toBe(0);
    expect(similarity('', 'hello')).toBe(0);
  });
});

describe('typo-suggest candidate ranking', () => {
  it('prefers unique casefold match and rejects ambiguous casefold matches', () => {
    expect(suggestOptionKey('Limit', ['limit'])).toBe('limit');
    expect(suggestOptionKey('Limit', ['limit', 'LIMIT'])).toBeUndefined();
    expect(suggestOptionKey('limit', ['limit', 'limt'])).toBeUndefined();
  });

  it('suggests single edits and transpositions for keys of length at least 3', () => {
    expect(suggestOptionKey('limit', ['limt'])).toBe('limt');
    expect(suggestOptionKey('limit', ['limitt'])).toBe('limitt');
    expect(suggestOptionKey('limit', ['lomit'])).toBe('lomit');
    expect(suggestOptionKey('limit', ['limti'])).toBe('limti');
    expect(suggestOptionKey('ab', ['ac'])).toBeUndefined();
    expect(suggestOptionKey('ab', ['abc'])).toBeUndefined();
    expect(suggestOptionKey('abc', ['abd'])).toBe('abd');
  });

  it('skips legitimate neighbor keys and numeric suffixes', () => {
    for (const [left, right] of [
      ['section', 'sections'],
      ['date', 'dates'],
      ['box', 'boxes'],
      ['field1', 'field2'],
      ['field1', 'field12'],
      ['stime', 'utime'],
      ['host', 'vhost'],
      ['port', 'post'],
    ] as const) {
      expect(suggestOptionKey(left, [right])).toBeUndefined();
      expect(suggestOptionKey(right, [left])).toBeUndefined();
    }
    expect(editDistance('one-line', 'one_line')).toBe(1);
  });

  it('accepts distance 2 only for long keys with similarity at least 0.5', () => {
    expect(suggestOptionKey('abcdefgh', ['abcdefxy'])).toBe('abcdefxy');
    expect(suggestOptionKey('abcdefgh', ['abQdeRgh'])).toBeUndefined();
    expect(suggestOptionKey('abcdefg', ['abcdexy'])).toBeUndefined();
  });

  it('requires a confident trigram margin for tied long candidates', () => {
    expect(
      suggestOptionKey('abcdefgh', ['abcdefghZ', 'Zbcdefgh']),
    ).toBe('abcdefghZ');
    expect(
      suggestOptionKey('abcdefgh', ['abcdefgX', 'abXdefgh']),
    ).toBeUndefined();
    expect(
      suggestOptionKey('abcdefg', ['abcdefX', 'Xbcdefg']),
    ).toBeUndefined();
    expect(
      suggestOptionKey('abcdefghijklmn', [
        'abcdefghijklXY',
        'XbcdefghijklmY',
      ]),
    ).toBe('abcdefghijklXY');
    expect(
      suggestOptionKey('abcdefghijklmn', [
        'abcdefXYijklmn',
        'XbcdefghijklmY',
      ]),
    ).toBeUndefined();
    expect(
      suggestOptionKey('abcdefgh', ['abcdefghZ', 'abcdefg']),
    ).toBeUndefined();
  });

  it('prefers distance one over distance two even when the latter has better trigrams', () => {
    expect(
      suggestOptionKey('abcdefghijklmn', [
        'abcdefghijklXY',
        'abcdefghijklmX',
      ]),
    ).toBe('abcdefghijklmX');
  });

  it('offers generic identifier suggestions with the same ranking rules', () => {
    expect(suggestIdentifier('aOp', ['aOP'])).toBe('aOP');
    expect(suggestIdentifier('aCnds', ['aConds'])).toBe('aConds');
    expect(suggestIdentifier('aCodns', ['aConds'])).toBe('aConds');
    expect(suggestIdentifier('ab', ['ac'])).toBeUndefined();
    expect(suggestIdentifier('section', ['sections'])).toBeUndefined();
    expect(suggestIdentifier('abcdefgh', ['abcdefgX', 'abXdefgh'])).toBeUndefined();
  });

  it('never suggests a valid key among its own candidate set', () => {
    const builtin = JSON.parse(
      fs.readFileSync(
        path.join(__dirname, '..', 'packages', 'catalog', 'src', 'builtin.json'),
        'utf8',
      ),
    ) as {
      classes: Array<{
        name: string;
        methods?: Array<{ name: string; options?: Array<{ name: string }> }>;
      }>;
    };
    let eligiblePairs = 0;
    for (const cls of builtin.classes) {
      for (const method of cls.methods ?? []) {
        const keys = (method.options ?? []).map((option) => option.name);
        if (keys.length === 0) continue;
        for (const key of keys) {
          expect(
            suggestOptionKey(key, keys),
            `${cls.name}:${method.name} ${key}`,
          ).toBeUndefined();
        }
        for (const left of keys) {
          for (const right of keys) {
            if (left === right) continue;
            const label = `${cls.name}:${method.name} ${left} -> ${right}`;
            const distance = editDistance(left, right);
            const leftLength = Array.from(left).length;
            const rightLength = Array.from(right).length;
            const eligible =
              (distance === 1 && leftLength >= 3 && rightLength >= 3) ||
              (distance === 2 &&
                leftLength >= 8 &&
                rightLength >= 8 &&
                similarity(left, right) >= 0.5);
            if (eligible) {
              eligiblePairs++;
              expect(isLegitimateNeighborPair(left, right), label).toBe(true);
            }
            expect(suggestOptionKey(left, [right]), label).toBeUndefined();
          }
        }
      }
    }
    expect(eligiblePairs).toBeGreaterThan(0);
  });
});
