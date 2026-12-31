/**
 * Нечёткий поиск опечаток в идентификаторах (ключах опций и параметрах):
 * истинное unrestricted-расстояние Дамерау–Левинштейна и pg-подобные
 * триграммы из контракта #501.
 */

const LEGITIMATE_NEIGHBOR_PAIRS = new Set([
  'host\0vhost',
  'port\0post',
  'stime\0utime',
]);
const WORD_PATTERN = /[\p{L}\p{N}]+/gu;
const NUMBERED_KEY_PATTERN = /^(.*?)(\d+)$/;

function lowerByCodePoints(text: string): string {
  let result = '';
  for (const char of text) result += char.toLowerCase();
  return result;
}

function codePointLength(text: string): number {
  return [...text].length;
}

function editDistanceLower(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const rows = left.length;
  const cols = right.length;
  if (rows === 0) return cols;
  if (cols === 0) return rows;
  const max = rows + cols;
  const dp: number[][] = Array.from({ length: rows + 2 }, () =>
    Array(cols + 2).fill(0),
  );
  dp[0]![0] = max;
  for (let i = 0; i <= rows; i++) {
    dp[i + 1]![0] = max;
    dp[i + 1]![1] = i;
  }
  for (let j = 0; j <= cols; j++) {
    dp[0]![j + 1] = max;
    dp[1]![j + 1] = j;
  }
  const lastRow = new Map<string, number>();
  for (let i = 1; i <= rows; i++) {
    let lastMatchColumn = 0;
    for (let j = 1; j <= cols; j++) {
      const lastMatchRow = lastRow.get(right[j - 1]!) ?? 0;
      const previousMatchColumn = lastMatchColumn;
      let cost = 1;
      if (left[i - 1] === right[j - 1]) {
        cost = 0;
        lastMatchColumn = j;
      }
      dp[i + 1]![j + 1] = Math.min(
        dp[i]![j]! + cost,
        dp[i + 1]![j]! + 1,
        dp[i]![j + 1]! + 1,
        dp[lastMatchRow]![previousMatchColumn]! +
          (i - lastMatchRow - 1) +
          1 +
          (j - previousMatchColumn - 1),
      );
    }
    lastRow.set(left[i - 1]!, i);
  }
  return dp[rows + 1]![cols + 1]!;
}

/** Истинное unrestricted-расстояние Дамерау–Левинштейна по lower-case кодовым точкам. */
export function editDistance(a: string, b: string): number {
  return editDistanceLower(lowerByCodePoints(a), lowerByCodePoints(b));
}

function trigramsLower(lowerText: string): Map<string, number> {
  const result = new Map<string, number>();
  WORD_PATTERN.lastIndex = 0;
  const words = lowerText.match(WORD_PATTERN) ?? [];
  for (const word of words) {
    const padded = `  ${word} `;
    const chars = Array.from(padded);
    for (let index = 0; index + 3 <= chars.length; index++) {
      const trigram = chars.slice(index, index + 3).join('');
      result.set(trigram, (result.get(trigram) ?? 0) + 1);
    }
  }
  return result;
}

/** pg-подобные триграммы: слова из букв/цифр, lower, padding `"  " + word + " "`. */
export function trigrams(text: string): Map<string, number> {
  return trigramsLower(lowerByCodePoints(text));
}

function trigramSetLower(lowerText: string): Set<string> {
  return new Set(trigramsLower(lowerText).keys());
}

function jaccardSimilarity(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const trigram of left) {
    if (right.has(trigram)) intersection++;
  }
  return intersection / (left.size + right.size - intersection);
}

function similarityLower(aLower: string, bLower: string): number {
  return jaccardSimilarity(trigramSetLower(aLower), trigramSetLower(bLower));
}

/** Jaccard по множествам уникальных pg-триграмм; при пустом множестве — 0. */
export function similarity(a: string, b: string): number {
  return similarityLower(lowerByCodePoints(a), lowerByCodePoints(b));
}

function normalizedPair(left: string, right: string): string {
  return left <= right ? `${left}\0${right}` : `${right}\0${left}`;
}

function isLegitimateNeighborNormalized(key: string, candidate: string): boolean {
  if (LEGITIMATE_NEIGHBOR_PAIRS.has(normalizedPair(key, candidate))) return true;
  if (
    candidate === `${key}s` ||
    key === `${candidate}s` ||
    candidate === `${key}es` ||
    key === `${candidate}es`
  ) {
    return true;
  }
  const keyNumber = NUMBERED_KEY_PATTERN.exec(key);
  const candidateNumber = NUMBERED_KEY_PATTERN.exec(candidate);
  return !!(
    keyNumber &&
    candidateNumber &&
    keyNumber[1] === candidateNumber[1]
  );
}

/** Пара легальных соседних ключей, которую нельзя считать опечаткой. */
export function isLegitimateNeighborPair(left: string, right: string): boolean {
  return isLegitimateNeighborNormalized(
    lowerByCodePoints(left),
    lowerByCodePoints(right),
  );
}

interface RankedCandidate {
  candidate: string;
  lower: string;
  length: number;
  similarity?: number;
}

/**
 * Возвращает единственную уверенную подсказку или undefined.
 * Точное совпадение после casefold важнее нечёткого поиска; при равенстве
 * кандидатов выбор по триграммам возможен только для идентификатора и кандидатов
 * длиной от 8 символов, при сходстве лучшего кандидата не меньше 0,5 и отрыве
 * от следующего не меньше 0,15.
 */
export function suggestIdentifier(
  identifier: string,
  candidates: Iterable<string>,
): string | undefined {
  const unique = [...new Set(candidates)];
  if (unique.includes(identifier)) return undefined;
  const identifierLower = lowerByCodePoints(identifier);
  const caseMatches = unique.filter(
    (candidate) => lowerByCodePoints(candidate) === identifierLower,
  );
  if (caseMatches.length > 1) return undefined;
  if (caseMatches.length === 1) return caseMatches[0];

  const identifierLength = codePointLength(identifierLower);
  let identifierTrigrams: Set<string> | undefined;
  const identifierTrigramSet = (): Set<string> => (identifierTrigrams ??= trigramSetLower(identifierLower));
  const distanceOne: RankedCandidate[] = [];
  const distanceTwo: RankedCandidate[] = [];
  for (const candidate of unique) {
    const candidateLower = lowerByCodePoints(candidate);
    const candidateLength = codePointLength(candidateLower);
    if (identifierLength < 3 || candidateLength < 3) continue;
    if (Math.abs(identifierLength - candidateLength) > 2) continue;
    const distance = editDistanceLower(identifierLower, candidateLower);
    if (distance !== 1 && distance !== 2) continue;
    if (isLegitimateNeighborNormalized(identifierLower, candidateLower)) continue;
    if (distance === 1) {
      distanceOne.push({ candidate, lower: candidateLower, length: candidateLength });
      continue;
    }
    if (identifierLength < 8 || candidateLength < 8) continue;
    const trigramScore = jaccardSimilarity(
      identifierTrigramSet(),
      trigramSetLower(candidateLower),
    );
    if (trigramScore < 0.5) continue;
    distanceTwo.push({
      candidate,
      lower: candidateLower,
      length: candidateLength,
      similarity: trigramScore,
    });
  }
  const ranked = distanceOne.length > 0 ? distanceOne : distanceTwo;
  if (ranked.length === 0) return undefined;
  if (ranked.length === 1) return ranked[0]!.candidate;

  if (identifierLength < 8 || ranked.some((entry) => entry.length < 8)) return undefined;
  for (const entry of ranked) {
    entry.similarity ??= jaccardSimilarity(
      identifierTrigramSet(),
      trigramSetLower(entry.lower),
    );
  }
  ranked.sort((left, right) => (right.similarity ?? 0) - (left.similarity ?? 0));
  const best = ranked[0]!;
  const next = ranked[1]!;
  const bestSimilarity = best.similarity ?? 0;
  const nextSimilarity = next.similarity ?? 0;
  if (bestSimilarity < 0.5) return undefined;
  if (bestSimilarity - nextSimilarity < 0.15) return undefined;
  return best.candidate;
}

/** Подсказка для ключа опции: общий алгоритм `suggestIdentifier`. */
export function suggestOptionKey(
  key: string,
  candidates: Iterable<string>,
): string | undefined {
  return suggestIdentifier(key, candidates);
}
