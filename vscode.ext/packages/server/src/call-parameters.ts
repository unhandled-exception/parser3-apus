import { CallSite, Range } from '@parser3-apus/parser';

/** Диапазоны всех параметров вызова, включая пустые. */
export function callParameterRanges(call: CallSite): Range[] {
  return call.parameters.map((parameter) => parameter.range);
}

/** Диапазоны непустых параметров вызова. */
export function nonEmptyCallParameterRanges(call: CallSite): Range[] {
  return call.parameters
    .filter((parameter) => parameter.range.end > parameter.range.start)
    .map((parameter) => parameter.range);
}
