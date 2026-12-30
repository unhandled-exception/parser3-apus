import {
  CatalogLayer,
  ClassDefinition,
  NormalizedClass,
  NormalizedSnapshot,
  NormalizedSqlRule,
  Origin,
  ProjectSettings,
  SqlRule,
  SqlSettings,
} from './types';

function originFor(origin: Origin, name: string): Origin {
  if (origin === 'builtin' && name.startsWith('apus/')) return 'apus';
  return origin;
}

function freezeClass(cls: NormalizedClass): NormalizedClass {
  for (const m of cls.methods) {
    Object.freeze(m.arity);
    if (m.flags) Object.freeze(m.flags);
    if (m.parameters) {
      for (const parameter of m.parameters) Object.freeze(parameter);
      Object.freeze(m.parameters);
    }
    if (m.options) {
      for (const option of m.options) Object.freeze(option);
      Object.freeze(m.options);
    }
    Object.freeze(m);
  }
  Object.freeze(cls.methods);
  if (cls.fields) {
    for (const field of cls.fields) {
      if (field.keys) {
        for (const key of field.keys) Object.freeze(key);
        Object.freeze(field.keys);
      }
      Object.freeze(field);
    }
    Object.freeze(cls.fields);
  }
  return Object.freeze(cls);
}

function freezeRule(rule: NormalizedSqlRule): NormalizedSqlRule {
  if (rule.files) Object.freeze(rule.files);
  Object.freeze(rule.sql);
  switch (rule.match.kind) {
    case 'call':
      Object.freeze(rule.match.receiver.classes);
      Object.freeze(rule.match.receiver.identifiers);
      Object.freeze(rule.match.receiver);
      Object.freeze(rule.match.methods);
      Object.freeze(rule.match.callSyntax);
      if (rule.match.body.guard) {
        Object.freeze(rule.match.body.guard.values);
        Object.freeze(rule.match.body.guard);
      }
      Object.freeze(rule.match.body);
      break;
    case 'option':
      Object.freeze(rule.match.callMethods);
      Object.freeze(rule.match.optionKeys);
      Object.freeze(rule.match.valueSyntax);
      break;
    case 'method-body':
      Object.freeze(rule.match.methods);
      Object.freeze(rule.match.resultVariables);
      break;
  }
  Object.freeze(rule.match);
  return Object.freeze(rule);
}

export interface LayerInput {
  origin: 'builtin' | 'user' | 'project';
  layer: CatalogLayer;
}

export function mergeLayers(layers: LayerInput[], warnings: string[] = []): NormalizedSnapshot {
  const classMap = new Map<string, NormalizedClass>();
  const ruleMap = new Map<string, NormalizedSqlRule>();

  const sqlSettings: SqlSettings = {
    defaultDialect: 'any',
    heuristic: { enabled: true },
    include: [],
    exclude: [],
  };
  const projectSettings: ProjectSettings = {
    classPathRoots: [],
    include: [],
    exclude: [],
    useGitignore: true,
  };

  for (const { origin, layer } of layers) {
    for (const cls of layer.classes ?? []) {
      const normalized: NormalizedClass = {
        ...cls,
        methods: cls.methods.map((m) => ({
          ...m,
          ...(m.parameters
            ? { parameters: m.parameters.map((parameter) => ({ ...parameter })) }
            : {}),
          ...(m.options ? { options: m.options.map((option) => ({ ...option })) } : {}),
        })),
        ...(cls.fields
          ? {
              fields: cls.fields.map((field) => ({
                ...field,
                ...(field.keys
                  ? { keys: field.keys.map((key) => ({ ...key })) }
                  : {}),
              })),
            }
          : {}),
        origin: originFor(origin, cls.name),
      };
      const existingByName = [...classMap.values()].find((c) => c.name === cls.name && c.id !== cls.id);
      if (existingByName) {
        warnings.push(`class name '${cls.name}' is defined by multiple ids`);
      }
      classMap.set(cls.id, freezeClass(normalized));
    }
    for (const rule of layer.sqlRules ?? []) {
      const normalized: NormalizedSqlRule = {
        ...rule,
        origin,
      };
      ruleMap.set(rule.id, normalized);
    }
    const sql = layer.settings?.sql;
    if (sql) {
      if (sql.defaultDialect !== undefined) sqlSettings.defaultDialect = sql.defaultDialect;
      if (sql.heuristic?.enabled !== undefined) sqlSettings.heuristic.enabled = sql.heuristic.enabled;
      if (sql.include !== undefined) sqlSettings.include = [...sql.include];
      if (sql.exclude !== undefined) sqlSettings.exclude = [...sql.exclude];
    }
    const project = layer.project;
    if (project) {
      if (project.documentRoot !== undefined) projectSettings.documentRoot = project.documentRoot;
      if (project.classPathRoots !== undefined) projectSettings.classPathRoots = [...project.classPathRoots];
      if (project.include !== undefined) projectSettings.include = [...project.include];
      if (project.exclude !== undefined) projectSettings.exclude = [...project.exclude];
      if (project.useGitignore !== undefined) projectSettings.useGitignore = project.useGitignore;
    }
  }

  const classes = [...classMap.values()].sort((a, b) => {
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  // Записи адресуются стабильным id: disabled одного id — tombstone только для
  // этой записи и никогда не меняет другой id правила.
  for (const [id, rule] of ruleMap) ruleMap.set(id, freezeRule(rule));
  const sqlRules = [...ruleMap.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const classByName = new Map<string, NormalizedClass>();
  for (const cls of classes) {
    if (cls.disabled === true) continue;
    if (!classByName.has(cls.name)) classByName.set(cls.name, cls);
  }
  Object.freeze(sqlSettings.heuristic);
  Object.freeze(sqlSettings.include);
  Object.freeze(sqlSettings.exclude);
  Object.freeze(sqlSettings);
  if (projectSettings.classPathRoots) Object.freeze(projectSettings.classPathRoots);
  if (projectSettings.include) Object.freeze(projectSettings.include);
  if (projectSettings.exclude) Object.freeze(projectSettings.exclude);
  Object.freeze(projectSettings);
  Object.freeze(classes);
  Object.freeze(sqlRules);
  const classById = new Map<string, NormalizedClass>(classMap);
  const sqlRuleById = new Map<string, NormalizedSqlRule>(ruleMap);
  const snapshot: NormalizedSnapshot = {
    schemaVersion: 1,
    classes,
    classById,
    classByName,
    sqlRules,
    sqlRuleById,
    settings: { sql: sqlSettings },
    project: projectSettings,
    warnings: [...warnings],
  };
  return Object.freeze(snapshot);
}

export function isRuleActive(rule: SqlRule): boolean {
  return rule.disabled !== true;
}

export function findClass(snapshot: NormalizedSnapshot, name: string): NormalizedClass | undefined {
  const cls = snapshot.classByName.get(name);
  return cls && cls.disabled !== true ? cls : undefined;
}

export function findMethod(
  snapshot: NormalizedSnapshot,
  className: string,
  methodName: string,
): { cls: NormalizedClass; method: ClassDefinition['methods'][number] } | undefined {
  let cls = snapshot.classByName.get(className);
  const visited = new Set<string>();
  while (cls && !visited.has(cls.name)) {
    visited.add(cls.name);
    const method = cls.methods.find((m) => m.name === methodName);
    if (method) return { cls, method };
    cls = cls.base ? snapshot.classByName.get(cls.base) : undefined;
  }
  return undefined;
}
