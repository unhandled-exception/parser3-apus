import { STATIC_FIELD_TYPES } from './types';

export const DIALECTS = ['any', 'mysql', 'postgres', 'sqlite', 'ansi', 'oracle', 'mssql'] as const;
export const CALL_SYNTAXES = ['static', 'dynamic', 'any'] as const;
export const SQL_FRAGMENTS = [
  'where',
  'having',
  'window',
  'order-by',
  'group-by',
  'join',
  'select-fields',
  'field-expression',
  'tail',
  'select-options',
  'expression',
] as const;

const stringArray = { type: 'array', items: { type: 'string' } } as const;

export const catalogSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://parser3-apus.local/schema/catalog-v1.json',
  title: 'parser3-apus catalog layer v1',
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion'],
  properties: {
    schemaVersion: { const: 1 },
    classes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'methods'],
        properties: {
          id: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1 },
          base: { type: 'string', minLength: 1 },
          disabled: { type: 'boolean' },
          fieldsOpen: { type: 'boolean' },
          fields: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name'],
              properties: {
                name: { type: 'string', minLength: 1 },
                description: { type: 'string', minLength: 1 },
                type: { enum: STATIC_FIELD_TYPES },
                keys: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['name'],
                    properties: {
                      name: { type: 'string', minLength: 1 },
                      type: { enum: STATIC_FIELD_TYPES },
                    },
                  },
                },
              },
            },
          },
          methods: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'callSyntax'],
              properties: {
                name: { type: 'string', minLength: 1 },
                callSyntax: { enum: CALL_SYNTAXES },
                arity: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['min', 'max'],
                  properties: {
                    min: { type: 'integer', minimum: 0 },
                    max: { type: 'integer', minimum: 0 },
                  },
                },
                aliasOf: { type: 'string', minLength: 1 },
                flags: { type: 'array', items: { type: 'string', minLength: 1 } },
                signature: { type: 'string', minLength: 1 },
                parameters: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['name'],
                    properties: {
                      name: { type: 'string', minLength: 1 },
                      optional: { type: 'boolean' },
                      variadic: { type: 'boolean' },
                    },
                  },
                },
                description: { type: 'string', minLength: 1 },
                options: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['name'],
                    properties: {
                      name: { type: 'string', minLength: 1 },
                      description: { type: 'string', minLength: 1 },
                      defaultValue: { type: 'string', minLength: 1 },
                    },
                  },
                },
                optionArgumentIndexes: {
                  type: 'array',
                  minItems: 1,
                  uniqueItems: true,
                  items: { type: 'integer', minimum: 0 },
                },
                optionsOpen: { type: 'boolean' },
              },
            },
          },
        },
      },
    },
    sqlRules: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'match', 'sql'],
        properties: {
          id: { type: 'string', minLength: 1 },
          label: { type: 'string' },
          disabled: { type: 'boolean' },
          files: stringArray,
          match: {
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                required: ['kind', 'receiver', 'methods', 'body'],
                properties: {
                  kind: { const: 'call' },
                  receiver: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['kind'],
                    properties: {
                      kind: { enum: ['class', 'object', 'any', 'main'] },
                      classes: stringArray,
                      identifiers: stringArray,
                      pattern: { type: 'string' },
                      excludePattern: { type: 'string' },
                    },
                  },
                  methods: stringArray,
                  callSyntax: {
                    type: 'array',
                    items: { enum: ['static', 'constructor', 'method', 'main'] },
                  },
                  body: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['argumentIndex', 'syntax'],
                    properties: {
                      argumentIndex: { type: 'integer', minimum: 0 },
                      syntax: { enum: ['code-block', 'string', 'either', 'square'] },
                      guard: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['argumentIndex', 'values'],
                        properties: {
                          argumentIndex: { type: 'integer', minimum: 0 },
                          values: {
                            type: 'array',
                            items: { type: 'string', minLength: 1 },
                            minItems: 1,
                          },
                        },
                      },
                      requireSqlLike: { type: 'boolean' },
                    },
                  },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                required: ['kind', 'callMethods', 'optionKeys', 'valueSyntax'],
                properties: {
                  kind: { const: 'option' },
                  callMethods: stringArray,
                  optionKeys: stringArray,
                  valueSyntax: {
                    type: 'array',
                    items: { enum: ['code-block', 'string'] },
                  },
                  nested: { type: 'boolean' },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                required: ['kind'],
                properties: {
                  kind: { const: 'method-body' },
                  methods: stringArray,
                  namePattern: { type: 'string' },
                  resultVariables: stringArray,
                },
              },
            ],
          },
          sql: {
            type: 'object',
            additionalProperties: false,
            required: ['mode', 'interpolation'],
            properties: {
              mode: { enum: ['statement', 'expression'] },
              fragment: { enum: SQL_FRAGMENTS },
              dialect: { enum: DIALECTS },
              interpolation: { const: 'parser3' },
              multiStatement: { type: 'boolean' },
            },
          },
          confidence: { enum: ['exact', 'convention'] },
        },
      },
    },
    settings: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sql: {
          type: 'object',
          additionalProperties: false,
          properties: {
            defaultDialect: { enum: DIALECTS },
            heuristic: {
              type: 'object',
              additionalProperties: false,
              required: ['enabled'],
              properties: { enabled: { type: 'boolean' } },
            },
            include: stringArray,
            exclude: stringArray,
          },
        },
      },
    },
    project: {
      type: 'object',
      additionalProperties: false,
      properties: {
        documentRoot: { type: 'string' },
        classPathRoots: stringArray,
        include: stringArray,
        exclude: stringArray,
        useGitignore: { type: 'boolean' },
      },
    },
  },
} as const;
