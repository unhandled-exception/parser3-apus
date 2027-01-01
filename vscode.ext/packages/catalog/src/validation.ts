import Ajv2020, { ErrorObject } from 'ajv/dist/2020';
import { catalogSchema } from './schema';
import { CatalogLayer } from './types';

export interface ValidationError {
  file: string;
  pointer: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  value?: CatalogLayer;
  errors: ValidationError[];
}

const ajv = new Ajv2020({ allErrors: true, strict: false, validateSchema: false });
const validateFn = ajv.compile(catalogSchema as object);

function escapePointer(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function pointerFor(error: ErrorObject): string {
  let pointer = error.instancePath || '';
  if (error.keyword === 'required') {
    const missing = (error.params as { missingProperty?: string }).missingProperty;
    if (missing) pointer += '/' + escapePointer(missing);
  } else if (error.keyword === 'additionalProperties') {
    const prop = (error.params as { additionalProperty?: string }).additionalProperty;
    if (prop) pointer += '/' + escapePointer(prop);
  }
  return pointer || '/';
}

export function validateLayer(
  data: unknown,
  file = '<memory>',
): ValidationResult {
  const errors: ValidationError[] = [];
  const valid = validateFn(data);
  if (!valid && validateFn.errors) {
    for (const err of validateFn.errors) {
      errors.push({
        file,
        pointer: pointerFor(err),
        message: `${err.instancePath || '/'} ${err.message ?? 'is invalid'}`.trim(),
      });
    }
    return { ok: false, errors };
  }
  const layer = data as CatalogLayer;
  const classes = layer.classes ?? [];
  const seenClassIds = new Set<string>();
  for (let i = 0; i < classes.length; i++) {
    const cls = classes[i];
    if (seenClassIds.has(cls.id)) {
      errors.push({
        file,
        pointer: `/classes/${i}/id`,
        message: `duplicate class id '${cls.id}' in layer`,
      });
    }
    seenClassIds.add(cls.id);
    for (let j = 0; j < cls.methods.length; j++) {
      const m = cls.methods[j];
      if (m.arity && m.arity.min > m.arity.max) {
        errors.push({
          file,
          pointer: `/classes/${i}/methods/${j}/arityMin`,
          message: `arity.min ${m.arity.min} exceeds arity.max ${m.arity.max}`,
        });
      }
      const indexes = m.optionArgumentIndexes;
      if (indexes) {
        for (let k = 1; k < indexes.length; k++) {
          if (indexes[k]! <= indexes[k - 1]!) {
            errors.push({
              file,
              pointer: `/classes/${i}/methods/${j}/optionArgumentIndexes`,
              message: 'optionArgumentIndexes must be sorted ascending without duplicates',
            });
            break;
          }
        }
      }
    }
  }
  const sqlRules = layer.sqlRules ?? [];
  const seenRuleIds = new Set<string>();
  for (let i = 0; i < sqlRules.length; i++) {
    const rule = sqlRules[i];
    if (seenRuleIds.has(rule.id)) {
      errors.push({
        file,
        pointer: `/sqlRules/${i}/id`,
        message: `duplicate sql rule id '${rule.id}' in layer`,
      });
    }
    seenRuleIds.add(rule.id);
    if (rule.match.kind === 'call') {
      const { pattern, excludePattern } = rule.match.receiver;
      for (const [field, value] of [
        ['pattern', pattern],
        ['excludePattern', excludePattern],
      ] as const) {
        if (value !== undefined) {
          try {
            new RegExp(value);
          } catch (err) {
            errors.push({
              file,
              pointer: `/sqlRules/${i}/match/receiver/${field}`,
              message: `invalid regex: ${(err as Error).message}`,
            });
          }
        }
      }
    } else if (rule.match.kind === 'method-body') {
      const { methods, namePattern } = rule.match;
      if ((!methods || methods.length === 0) && !namePattern) {
        errors.push({
          file,
          pointer: `/sqlRules/${i}/match`,
          message: 'method-body rule requires methods or namePattern',
        });
      }
      if (namePattern !== undefined) {
        try {
          new RegExp(namePattern);
        } catch (err) {
          errors.push({
            file,
            pointer: `/sqlRules/${i}/match/namePattern`,
            message: `invalid regex: ${(err as Error).message}`,
          });
        }
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: layer, errors: [] };
}
