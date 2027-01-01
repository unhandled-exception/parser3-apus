export type CallSyntax = 'static' | 'dynamic' | 'any';
export type SqlDialect = 'any' | 'mysql' | 'postgres' | 'sqlite' | 'ansi' | 'oracle' | 'mssql';
export type Origin = 'builtin' | 'apus' | 'user' | 'project';

export interface MethodParameterDefinition {
  name: string;
  optional?: boolean;
  variadic?: boolean;
}

export interface MethodOptionDefinition {
  name: string;
  description?: string;
  defaultValue?: string;
}

export interface MethodDefinition {
  name: string;
  callSyntax: CallSyntax;
  arity?: { min: number; max: number };
  aliasOf?: string;
  flags?: string[];
  signature?: string;
  parameters?: MethodParameterDefinition[];
  description?: string;
  options?: MethodOptionDefinition[];
  /** Явные 0-based индексы option-аргументов в плоском списке параметров вызова. */
  optionArgumentIndexes?: number[];
  optionsOpen?: boolean;
}

export const STATIC_FIELD_TYPES = [
  'string',
  'bool',
  'int',
  'double',
  'hash',
  'array',
  'table',
  'file',
  'void',
] as const;
export type StaticFieldType = (typeof STATIC_FIELD_TYPES)[number];

export interface StaticFieldKeyDefinition {
  name: string;
  type?: StaticFieldType;
}

export interface StaticFieldDefinition {
  name: string;
  description?: string;
  type?: StaticFieldType;
  keys?: StaticFieldKeyDefinition[];
}

export interface ClassDefinition {
  id: string;
  name: string;
  base?: string;
  methods: MethodDefinition[];
  fields?: StaticFieldDefinition[];
  fieldsOpen?: boolean;
  disabled?: boolean;
}

export interface CallReceiver {
  kind: 'class' | 'object' | 'any' | 'main';
  classes?: string[];
  identifiers?: string[];
  pattern?: string;
  excludePattern?: string;
}

export interface CallBodyGuard {
  /** 0-based индекс параметра вызова; при несовпадении вида скобок — параметр группы с этим индексом. */
  argumentIndex: number;
  values: string[];
}

export interface CallSqlMatch {
  kind: 'call';
  receiver: CallReceiver;
  methods: string[];
  callSyntax?: Array<'static' | 'constructor' | 'method' | 'main'>;
  body: {
    /** 0-based индекс параметра вызова; при несовпадении вида скобок — параметр группы с этим индексом. */
    argumentIndex: number;
    syntax: 'code-block' | 'string' | 'either' | 'square';
    guard?: CallBodyGuard;
    requireSqlLike?: boolean;
  };
}

export interface OptionSqlMatch {
  kind: 'option';
  callMethods: string[];
  optionKeys: string[];
  valueSyntax: Array<'code-block' | 'string'>;
  nested?: boolean;
}

export interface MethodBodySqlMatch {
  kind: 'method-body';
  methods?: string[];
  namePattern?: string;
  resultVariables?: string[];
}

export interface SqlRule {
  id: string;
  label?: string;
  disabled?: boolean;
  files?: string[];
  match: CallSqlMatch | OptionSqlMatch | MethodBodySqlMatch;
  sql: {
    mode: 'statement' | 'expression';
    fragment?: string;
    dialect?: SqlDialect;
    interpolation: 'parser3';
    multiStatement?: boolean;
  };
  confidence?: 'exact' | 'convention';
}

export interface SqlSettings {
  defaultDialect: SqlDialect;
  heuristic: { enabled: boolean };
  include: string[];
  exclude: string[];
}

export interface ProjectSettings {
  documentRoot?: string;
  classPathRoots?: string[];
  include: string[];
  exclude: string[];
  useGitignore: boolean;
}

/** Форма авторского слоя (без полей origin/layer). */
export interface CatalogLayer {
  schemaVersion: 1;
  classes?: Array<Omit<ClassDefinition, 'id'> & { id: string }>;
  sqlRules?: SqlRule[];
  settings?: {
    sql?: Partial<SqlSettings>;
  };
  project?: Partial<ProjectSettings>;
}

export interface NormalizedClass extends ClassDefinition {
  origin: Origin;
}

export interface NormalizedSqlRule extends SqlRule {
  origin: Origin;
}

export interface NormalizedSnapshot {
  schemaVersion: 1;
  classes: NormalizedClass[];
  classById: ReadonlyMap<string, NormalizedClass>;
  classByName: ReadonlyMap<string, NormalizedClass>;
  sqlRules: NormalizedSqlRule[];
  sqlRuleById: ReadonlyMap<string, NormalizedSqlRule>;
  settings: {
    sql: SqlSettings;
  };
  project: ProjectSettings;
  warnings: string[];
}
