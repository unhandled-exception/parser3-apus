const C0_C1 = /[\u0000-\u001f\u007f-\u009f]/g;
const C0_C1_TEST = /[\u0000-\u001f\u007f-\u009f]/;
const BIDI_TEST = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const ZERO_WIDTH_TEST = /[\u200b-\u200d\u2060\ufeff]/;
const SEPARATORS_TEST = /[\u2028\u2029]/;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff]/g;
const SEPARATORS = /[\u2028\u2029]/g;

function truncateCodePoints(value: string, maxCodePoints: number): string {
  let count = 0;
  let result = '';
  for (const char of value) {
    if (count >= maxCodePoints) break;
    result += char;
    count += 1;
  }
  return result;
}

export function sanitizeUiText(text: unknown, maxCodePoints = 120): string {
  if (typeof text !== 'string') return '';
  let value = text
    .replace(C0_C1, '')
    .replace(BIDI, '')
    .replace(ZERO_WIDTH, '')
    .replace(SEPARATORS, '');
  value = value.replace(/\$\(/g, '$ (');
  value = value
    .replace(/\[/g, '［')
    .replace(/\]/g, '］')
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .replace(/`/g, 'ˋ');
  value = value.replace(/\s+/g, ' ').trim();
  return truncateCodePoints(value, maxCodePoints);
}

export function consentValue(value: unknown, maxLength = 2048): string | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > maxLength) return null;
  if (C0_C1_TEST.test(value) || BIDI_TEST.test(value) || ZERO_WIDTH_TEST.test(value) || SEPARATORS_TEST.test(value)) {
    return null;
  }
  return value;
}

export { truncateCodePoints };
