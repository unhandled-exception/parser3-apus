import * as fs from 'fs';
import * as path from 'path';
import { findBalanced } from './balanced';
import { CURATED_OPTION_ARGUMENT_INDEXES } from './curated-options';
import {
  DocsLookup,
  DocumentedMethodMetadata,
  extractCommentSignatures,
  parseOperatorDocsFiles,
  parseOperatorStaticFieldsFiles,
  shouldPreferSignatureSource,
} from './doc-metadata';
import {
  CatalogLayer,
  CallSyntax,
  MethodDefinition,
  SqlRule,
  StaticFieldDefinition,
} from './types';

const KNOWN_NUMERIC_MACROS: Record<string, number> = {
  MAX_REDIS_COMMAND_PARAMS: 10000,
  MAX_CREATE_PARAMS: 10000,
};

const KNOWN_STRING_MACROS: Record<string, string> = {
  VARRAY_TYPE: 'array',
  MAIN_CLASS_NAME: 'MAIN',
};

interface RawClass {
  sourceFile: string;
  varName: string;
  cppName: string;
  methodedExpr: string | null;
  baseVar: string | null;
  methods: Array<{
    nameExpr: string;
    callType: string;
    minExpr: string;
    maxExpr: string;
    options?: string;
  }>;
}

function stripPreprocessorLines(source: string): string {
  const lines = source.split('\n');
  let out = '';
  let skipping = false;
  for (const line of lines) {
    if (skipping) {
      if (!line.endsWith('\\')) skipping = false;
      continue;
    }
    if (/^\s*#/.test(line)) {
      if (line.endsWith('\\')) skipping = true;
      continue;
    }
    out += line + '\n';
  }
  return out;
}

function stripComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i++;
      while (i < source.length) {
        const c = source[i];
        out += c;
        i++;
        if (c === '\\' && i < source.length) {
          out += source[i];
          i++;
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

interface MacroDef {
  name: string;
  params?: string[] | undefined;
  body: string;
}

function parseDefineLines(source: string): MacroDef[] {
  const defs: MacroDef[] = [];
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /^\s*#\s*define\s+([A-Za-z_]\w*)(?:\(([^)]*)\))?\s+(.*)$/.exec(line);
    if (!m) continue;
    let body = m[3];
    while (body.endsWith('\\')) {
      body = body.slice(0, -1);
      i++;
      if (i >= lines.length) break;
      body += '\n' + lines[i];
    }
    const name = m[1];
    const params = m[2] !== undefined ? m[2].split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    defs.push({ name, params, body: body.trim() });
  }
  return defs;
}

function expandMacros(source: string, macros: Map<string, MacroDef>): string {
  let text = source;
  const names = [...macros.values()].filter((m) => m.params).map((m) => m.name);
  if (names.length === 0) return text;
  const pattern = new RegExp(`\\b(${names.join('|')})\\s*\\(([^()]*)\\)`, 'g');
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    text = text.replace(pattern, (whole, name: string, argText: string) => {
      const macro = macros.get(name);
      if (!macro || !macro.params) return whole;
      const args = splitTopLevelCommas(argText).map((s) => s.trim());
      if (args.length !== macro.params.length) return whole;
      let body = macro.body;
      // Сначала склейка токенов: `##param` -> args[param].
      macro.params.forEach((p, idx) => {
        const arg = args[idx];
        const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        body = body.replace(new RegExp(`##\\s*${esc}\\b`, 'g'), arg);
        body = body.replace(new RegExp(`\\b${esc}\\s*##`, 'g'), arg);
      });
      // Стрингификация.
      macro.params.forEach((p, idx) => {
        const arg = args[idx];
        const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        body = body.replace(new RegExp(`#\\s*${esc}\\b`, 'g'), JSON.stringify(arg));
      });
      // Обычная подстановка.
      macro.params.forEach((p, idx) => {
        const arg = args[idx];
        const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        body = body.replace(new RegExp(`\\b${esc}\\b`, 'g'), arg);
      });
      changed = true;
      return body;
    });
    if (!changed) break;
  }
  return text;
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function evalStringExpr(expr: string, macros: Map<string, string>): string {
  let text = expr.trim();
  // Подставляем строковые значения макросов вместо идентификаторов.
  text = text.replace(/\b([A-Za-z_]\w*)\b/g, (m, id: string) => macros.get(id) ?? m);
  // Тернарный оператор вроде aname?aname:"xnode": берём последний строковый литерал.
  const literals = [...text.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) =>
    m[1].replace(/\\(.)/g, '$1'),
  );
  if (literals.length > 0) return literals.join('');
  // Символьные литералы вроде '\n' для имён классов/методов не ожидаются.
  const ident = /^[A-Za-z_]\w*$/.exec(text);
  if (ident && macros.has(ident[0])) return macros.get(ident[0])!;
  return text.replace(/^"+|"+$/g, '');
}

function evalNumber(expr: string, macros: Map<string, number>): number {
  let text = expr.trim();
  text = text.replace(/\b([A-Za-z_]\w*)\b/g, (m) => {
    if (macros.has(m)) return String(macros.get(m));
    if (KNOWN_NUMERIC_MACROS[m] !== undefined) return String(KNOWN_NUMERIC_MACROS[m]);
    return '10000';
  });
  let i = 0;
  const skip = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };
  const parseExpr = (): number => {
    let value = parseTerm();
    for (;;) {
      skip();
      if (text[i] === '+') {
        i++;
        value += parseTerm();
      } else if (text[i] === '-') {
        i++;
        value -= parseTerm();
      } else break;
    }
    return value;
  };
  const parseTerm = (): number => {
    let value = parseFactor();
    for (;;) {
      skip();
      if (text[i] === '*') {
        i++;
        value *= parseFactor();
      } else if (text[i] === '/') {
        i++;
        value = Math.trunc(value / parseFactor());
      } else break;
    }
    return value;
  };
  const parseFactor = (): number => {
    skip();
    if (text[i] === '(') {
      i++;
      const v = parseExpr();
      skip();
      if (text[i] === ')') i++;
      return v;
    }
    if (text[i] === '-') {
      i++;
      return -parseFactor();
    }
    const m = /^\d+(?:\.\d+)?/.exec(text.slice(i));
    if (!m) {
      i++;
      return 0;
    }
    i += m[0].length;
    return Math.trunc(Number(m[0]));
  };
  const result = parseExpr();
  return Number.isFinite(result) ? result : 0;
}

function stringMacros(defs: MacroDef[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(KNOWN_STRING_MACROS)) map.set(k, JSON.stringify(v));
  for (const def of defs) {
    if (def.params) continue;
    const body = def.body.trim();
    if (/^(?:"(?:\\.|[^"\\])*"\s*)+$/.test(body)) map.set(def.name, body);
  }
  return map;
}

function numberMacros(defs: MacroDef[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const def of defs) {
    if (def.params) continue;
    if (/^[0-9\s+\-*/()]+$/.test(def.body.trim())) {
      map.set(def.name, evalNumber(def.body.trim(), new Map()));
    }
  }
  return map;
}

export interface GeneratedCatalog {
  layer: CatalogLayer;
  meta: {
    parser3Version: string;
    apusVersion: string;
    generatedBy: string;
  };
}

function readVersion(root: string): { parser3Version: string; apusVersion: string } {
  let apusVersion = '';
  try {
    apusVersion = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
  } catch {
    apusVersion = 'unknown';
  }
  let parser3Version = '';
  try {
    const configure = fs.readFileSync(path.join(root, 'parser3', 'configure.ac'), 'utf8');
    const m = /AC_INIT\([^,]+,\s*([^,)\s]+)/.exec(configure);
    parser3Version = m ? m[1] : 'unknown';
  } catch {
    parser3Version = 'unknown';
  }
  return { parser3Version, apusVersion };
}

const PF2_ORM_CALL_METHODS = [
  'all',
  'one',
  'select',
  'aggregate',
  'aggregateSQL',
  'allSQL',
  'count',
  'union',
  'modifyAll',
  'deleteAll',
];

export const SQL_PRESETS: SqlRule[] = [
  {
    id: 'parser3.builtin.sql',
    label: 'Parser3 built-in sql methods',
    match: {
      kind: 'call',
      receiver: {
        kind: 'class',
        classes: ['void', 'int', 'double', 'string', 'hash', 'array', 'table', 'file'],
      },
      methods: ['sql'],
      callSyntax: ['static', 'constructor'],
      body: { argumentIndex: 0, syntax: 'code-block' },
    },
    sql: { mode: 'statement', interpolation: 'parser3', multiStatement: true },
    confidence: 'exact',
  },
  {
    id: 'parser-ru.sql-library',
    label: 'parser.ru/lib/sql object methods',
    match: {
      kind: 'call',
      receiver: { kind: 'any' },
      methods: ['void', 'int', 'double', 'string', 'table', 'hash', 'file'],
      callSyntax: ['method'],
      body: { argumentIndex: 0, syntax: 'code-block' },
    },
    sql: { mode: 'statement', interpolation: 'parser3', multiStatement: true },
    confidence: 'convention',
  },
  {
    id: 'parser-ru.sql-library-legacy',
    label: 'parser.ru/lib/sql legacy .sql[type]{...}',
    match: {
      kind: 'call',
      receiver: { kind: 'any' },
      methods: ['sql'],
      callSyntax: ['method'],
      body: { argumentIndex: 1, syntax: 'code-block' },
    },
    sql: { mode: 'statement', interpolation: 'parser3' },
    confidence: 'convention',
  },
  {
    id: 'pf2.sql-connection',
    label: 'PF2 SQL connection methods',
    match: {
      kind: 'call',
      receiver: { kind: 'any' },
      methods: ['void', 'int', 'double', 'string', 'table', 'hash', 'array', 'file'],
      callSyntax: ['method'],
      body: { argumentIndex: 0, syntax: 'code-block' },
    },
    sql: { mode: 'statement', interpolation: 'parser3', multiStatement: true },
    confidence: 'convention',
  },
  {
    id: 'pf2.sql-orm-options',
    label: 'PF2 ORM hash option SQL fragments',
    match: {
      kind: 'option',
      callMethods: PF2_ORM_CALL_METHODS,
      optionKeys: ['where', 'having', 'window', 'orderBy', 'groupBy', 'selectFields', 'join'],
      valueSyntax: ['code-block', 'string'],
    },
    sql: { mode: 'expression', interpolation: 'parser3', fragment: 'where' },
    confidence: 'convention',
  },
  {
    id: 'pf2.sql-orm-options-string',
    label: 'PF2 ORM string SQL fragments',
    match: {
      kind: 'option',
      callMethods: PF2_ORM_CALL_METHODS,
      optionKeys: ['tail', 'selectOptions'],
      valueSyntax: ['string'],
    },
    sql: { mode: 'expression', interpolation: 'parser3', fragment: 'tail' },
    confidence: 'convention',
  },
  {
    id: 'pf2.sql-orm-aggregate',
    label: 'PF2 ORM aggregate/aggregateSQL select-list',
    match: {
      kind: 'call',
      receiver: { kind: 'any' },
      methods: ['aggregate', 'aggregateSQL'],
      callSyntax: ['method'],
      body: { argumentIndex: 0, syntax: 'square' },
    },
    sql: { mode: 'expression', interpolation: 'parser3', fragment: 'select-fields' },
    confidence: 'convention',
  },
  {
    id: 'pf2.sql-orm-select',
    label: 'PF2 ORM select alias select-list',
    match: {
      kind: 'call',
      receiver: { kind: 'any' },
      methods: ['select'],
      callSyntax: ['method'],
      body: { argumentIndex: 0, syntax: 'square', requireSqlLike: true },
    },
    sql: { mode: 'expression', interpolation: 'parser3', fragment: 'select-fields' },
    confidence: 'convention',
  },
  {
    id: 'pf2.sql-as-context',
    label: 'PF2 asContext SQL fragments',
    match: {
      kind: 'call',
      receiver: { kind: 'object', identifiers: ['self'] },
      methods: ['asContext'],
      callSyntax: ['method'],
      body: {
        argumentIndex: 1,
        syntax: 'code-block',
        guard: { argumentIndex: 0, values: ['where', 'update', 'group', 'select'] },
      },
    },
    sql: { mode: 'expression', interpolation: 'parser3', fragment: 'expression' },
    confidence: 'convention',
  },
  {
    id: 'parser3.apply-taint-sql',
    label: 'Parser3 ^apply-taint[sql][...] SQL body',
    match: {
      kind: 'call',
      receiver: { kind: 'main' },
      methods: ['apply-taint'],
      callSyntax: ['main'],
      body: {
        argumentIndex: 1,
        syntax: 'square',
        guard: { argumentIndex: 0, values: ['sql'] },
      },
    },
    sql: { mode: 'statement', interpolation: 'parser3', multiStatement: true },
    confidence: 'exact',
  },
  {
    id: 'pf2.sql-orm-options-field-expression',
    label: 'PF2 ORM field expressions',
    match: {
      kind: 'option',
      callMethods: ['addField', 'addFields'],
      optionKeys: ['expression', 'fieldExpression'],
      valueSyntax: ['code-block', 'string'],
      nested: true,
    },
    sql: { mode: 'expression', interpolation: 'parser3', fragment: 'field-expression' },
    confidence: 'convention',
  },
  {
    id: 'pf2.sql-method-bodies',
    label: 'PF2 model SQL fragment methods',
    match: {
      kind: 'method-body',
      namePattern:
        '^(?:_all[A-Z][A-Za-z0-9_]*|join[A-Z][A-Za-z0-9_]*Model|_selectExpression|insertStatement|updateStatement)$',
      resultVariables: ['result', 'lQuery'],
    },
    sql: { mode: 'expression', interpolation: 'parser3', fragment: 'expression' },
    confidence: 'convention',
  },
];

const EXPLICIT_ALIASES: Record<string, Record<string, string>> = {
  table: { set: 'create' },
};

export interface GenerateBuiltinOptions {
  includeDocumentation?: boolean;
}

export function generateBuiltinCatalog(
  root: string,
  options: GenerateBuiltinOptions = {},
): GeneratedCatalog {
  const classesDir = path.join(root, 'parser3', 'src', 'classes');
  const typesDir = path.join(root, 'parser3', 'src', 'types');
  const files = [
    ...fs.readdirSync(classesDir).filter((f) => f.endsWith('.C')).sort().map((f) => path.join(classesDir, f)),
    ...fs.readdirSync(typesDir).filter((f) => f.endsWith('.h')).sort().map((f) => path.join(typesDir, f)),
  ];

  const globalStringMacros = new Map<string, string>();
  const globalNumericMacros = new Map<string, number>();
  const globalMacroDefs = new Map<string, MacroDef>();
  const sourceByFile = new Map<string, { raw: string; stripped: string; defs: MacroDef[] }>();

  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    const stripped = stripComments(raw);
    const defs = parseDefineLines(stripped);
    for (const def of defs) {
      globalMacroDefs.set(def.name, def);
    }
    for (const [k, v] of stringMacros(defs)) globalStringMacros.set(k, v);
    for (const [k, v] of numberMacros(defs)) globalNumericMacros.set(k, v);
    sourceByFile.set(file, { raw, stripped, defs });
  }

  // Первый проход: DECLARE_CLASS_VAR и регистрации конструкторов.
  const rawClasses: RawClass[] = [];
  const varToCpp = new Map<string, string>();
  const varToFile = new Map<string, string>();
  for (const [file, data] of sourceByFile) {
    if (!file.endsWith('.C')) continue;
    const source = data.stripped;
    for (const m of source.matchAll(/DECLARE_CLASS_VAR\s*\(\s*(\w+)\s*,\s*new\s+(\w+)\s*\)/g)) {
      varToCpp.set(m[1], m[2]);
      varToFile.set(m[1], file);
    }
  }

  const registeredCppClasses = new Set(varToCpp.values());
  const buildRawClass = (
    file: string,
    cppClass: string,
    methodedExpr: string,
    braceOpen: number,
    source: string,
    localDefs: Map<string, MacroDef>,
  ): RawClass | undefined => {
    const braceClose = findBalanced(source, braceOpen);
    if (braceClose < 0) return undefined;
    const bodyRaw = stripPreprocessorLines(source.slice(braceOpen + 1, braceClose));
    const body = expandMacros(
      bodyRaw.replace(/\b([A-Za-z_]\w*)\b/g, (id) => globalStringMacros.get(id) ?? id),
      localDefs,
    );
    const methods: RawClass['methods'] = [];
    let searchIndex = 0;
    while (true) {
      const idx = body.indexOf('add_native_method', searchIndex);
      if (idx < 0) break;
      const open = body.indexOf('(', idx);
      if (open < 0) break;
      const close = findBalanced(body, open);
      if (close < 0) break;
      searchIndex = close + 1;
      const args = splitTopLevelCommas(body.slice(open + 1, close)).map((s) => s.trim());
      if (args.length < 5) continue;
      const callType = /CT_(STATIC|DYNAMIC|ANY)/.exec(args[1])?.[1]?.toLowerCase() ?? 'any';
      methods.push({
        nameExpr: args[0],
        callType,
        minExpr: args[3],
        maxExpr: args[4],
        options: args[5],
      });
    }
    let varName = '';
    for (const [v, cpp] of varToCpp) {
      if (cpp === cppClass) {
        varName = v;
        break;
      }
    }
    let baseVar: string | null = null;
    const baseMatch = /set_base\s*\(\s*(\w+)\s*\)/.exec(body);
    if (baseMatch) baseVar = baseMatch[1];
    if (methodedExpr.includes('MAIN_CLASS_NAME')) {
      return {
        sourceFile: file,
        varName: 'MAIN',
        cppName: cppClass,
        methodedExpr: '"MAIN"',
        baseVar,
        methods,
      };
    }
    return {
      sourceFile: file,
      varName,
      cppName: cppClass,
      methodedExpr,
      baseVar,
      methods,
    };
  };

  for (const [file, data] of sourceByFile) {
    if (!file.endsWith('.C')) continue;
    const source = data.stripped;
    const localDefs = new Map(globalMacroDefs);
    for (const d of data.defs) localDefs.set(d.name, d);
    const seenCppClasses = new Set<string>();
    const findBraceAfter = (parenOpen: number): number => {
      const parenClose = findBalanced(source, parenOpen);
      if (parenClose < 0) return -1;
      return source.indexOf('{', parenClose);
    };
    // Внеклассовые конструкторы (Methoded/VClass и конструкторы наследников).
    const ctorRegex = /(\w+)::(\w+)\s*\([^)]*\)\s*:\s*([A-Za-z_]\w*)\s*\(/g;
    for (const m of source.matchAll(ctorRegex)) {
      const cppClass = m[1];
      const baseCall = m[3];
      if (m[2] !== cppClass) continue;
      if (
        baseCall !== 'Methoded' &&
        baseCall !== 'VClass' &&
        !registeredCppClasses.has(baseCall)
      ) {
        continue;
      }
      const parenOpen = source.indexOf('(', m.index! + m[0].length - 1);
      const parenClose = findBalanced(source, parenOpen);
      if (parenClose < 0) continue;
      const methodedExpr = source.slice(parenOpen + 1, parenClose).trim();
      const braceOpen = findBraceAfter(parenOpen);
      if (braceOpen < 0) continue;
      const raw = buildRawClass(file, cppClass, methodedExpr, braceOpen, source, localDefs);
      if (raw) {
        seenCppClasses.add(cppClass);
        rawClasses.push(raw);
      }
    }
    // Inline-конструкторы, объявленные в теле класса, например
    // `MForm(): Methoded("form") {}`.
    const inlineCtorRegex = /(^|[^:])\b([A-Za-z_]\w*)\s*\(\s*\)\s*:\s*(Methoded|VClass)\s*\(/gm;
    for (const m of source.matchAll(inlineCtorRegex)) {
      const cppClass = m[2];
      if (!registeredCppClasses.has(cppClass) || seenCppClasses.has(cppClass)) continue;
      const parenOpen = source.indexOf('(', m.index! + m[0].length - 1);
      const parenClose = findBalanced(source, parenOpen);
      if (parenClose < 0) continue;
      const methodedExpr = source.slice(parenOpen + 1, parenClose).trim();
      const braceOpen = findBraceAfter(parenOpen);
      if (braceOpen < 0) continue;
      const raw = buildRawClass(file, cppClass, methodedExpr, braceOpen, source, localDefs);
      if (raw) {
        seenCppClasses.add(cppClass);
        rawClasses.push(raw);
      }
    }
  }

  // Разрешаем имена классов.
  const resolveClassName = (rc: RawClass): string => {
    let name = '';
    if (rc.varName === 'MAIN') name = 'MAIN';
    else if (rc.methodedExpr) {
      const expr = rc.methodedExpr;
      if (expr.includes('?')) {
        // Условный аргумент конструктора (например, xnode): берём последний строковый литерал.
        name = evalStringExpr(expr, globalStringMacros);
      } else if (/^[A-Za-z_]\w*$/.test(expr) && globalStringMacros.has(expr)) {
        name = evalStringExpr(globalStringMacros.get(expr)!, globalStringMacros);
      } else {
        name = evalStringExpr(expr, globalStringMacros);
        if (!name || name === expr) {
          const textLiterals = [...expr.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => m[1]);
          if (textLiterals.length > 0) name = textLiterals.join('');
        }
      }
    }
    if (!name || name === rc.methodedExpr) {
      name = rc.varName || rc.cppName;
    }
    if (name.startsWith('aname')) name = rc.varName || 'xnode';
    if (name.includes('/') === false && name.startsWith('apus_')) {
      name = 'apus/' + name.slice('apus_'.length).replace(/_/g, '-');
    } else if (name.includes('/') === false && rc.varName.startsWith('apus_')) {
      name = 'apus/' + rc.varName.slice('apus_'.length).replace(/_/g, '-');
    }
    return name;
  };

  const classByVar = new Map<string, string>();
  const records: Array<{ name: string; rc: RawClass }> = [];
  for (const rc of rawClasses) {
    const name = resolveClassName(rc);
    if (rc.varName && rc.varName !== 'MAIN') classByVar.set(rc.varName, name);
    records.push({ name, rc });
  }

  const classMap = new Map<
    string,
    {
      id: string;
      name: string;
      base?: string;
      methods: MethodDefinition[];
      fields?: StaticFieldDefinition[];
      fieldsOpen?: boolean;
    }
  >();
  for (const { name, rc } of records) {
    let methods: MethodDefinition[] = [];
    for (const m of rc.methods) {
      const methodName = evalStringExpr(m.nameExpr, globalStringMacros).trim();
      if (!methodName) continue;
      const min = evalNumber(m.minExpr, globalNumericMacros);
      const max = evalNumber(m.maxExpr, globalNumericMacros);
      const flags: string[] = [];
      if (m.options && /CO_WITHOUT_FRAME/.test(m.options)) flags.push('withoutFrame');
      const def: MethodDefinition = {
        name: methodName,
        callSyntax: m.callType as CallSyntax,
        arity: { min, max },
        ...(flags.length ? { flags } : {}),
      };
      methods.push(def);
    }
    // Убираем дубли по имени метода (предпочитаем первую регистрацию).
    const seen = new Set<string>();
    methods = methods.filter((m) => {
      if (seen.has(m.name)) return false;
      seen.add(m.name);
      return true;
    });
    methods.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    // Разрешение базового класса.
    let base: string | undefined;
    if (rc.baseVar) {
      const stripped = rc.baseVar.replace(/_class$/, '');
      base = classByVar.get(stripped) ?? classByVar.get(rc.baseVar);
    }
    const existing = classMap.get(name);
    if (existing) {
      // Объединяем методы, если у класса несколько конструкторов (редко).
      const byName = new Map(existing.methods.map((m) => [m.name, m]));
      for (const m of methods) if (!byName.has(m.name)) existing.methods.push(m);
      existing.methods.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } else {
      classMap.set(name, {
        id: `class.${name}`,
        name,
        ...(base ? { base } : {}),
        methods,
      });
    }
  }

  // Применяем явные алиасы с проверкой цели.
  for (const [className, aliases] of Object.entries(EXPLICIT_ALIASES)) {
    const cls = classMap.get(className);
    if (!cls) throw new Error(`alias source class not found: ${className}`);
    for (const [methodName, aliasOf] of Object.entries(aliases)) {
      const method = cls.methods.find((m) => m.name === methodName);
      if (!method) throw new Error(`alias source method not found: ${className}:${methodName}`);
      if (!cls.methods.some((m) => m.name === aliasOf)) {
        throw new Error(`alias target not found: ${className}:${aliasOf}`);
      }
      method.aliasOf = aliasOf;
    }
  }

  // Явные индексы option-аргументов для встроенных перегрузок и групповых форм.
  // В синтетических деревьях часть классов может отсутствовать — применяем,
  // только если класс и метод есть в разобранном каталоге.
  for (const [className, methods] of Object.entries(CURATED_OPTION_ARGUMENT_INDEXES)) {
    const cls = classMap.get(className);
    if (!cls) continue;
    for (const [methodName, indexes] of Object.entries(methods)) {
      const method = cls.methods.find((entry) => entry.name === methodName);
      if (!method) continue;
      method.optionArgumentIndexes = [...indexes];
    }
  }

  const readOptional = (relative: string): string => {
    try {
      return fs.readFileSync(path.join(root, relative), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw err;
    }
  };
  const docInputs =
    options.includeDocumentation !== false
      ? [
          {
            text: readOptional(path.join('parser3', 'operators.txt')),
            source: 'prose' as const,
          },
          {
            text: readOptional(path.join('docs', 'operators_additions.txt')),
            source: 'addition' as const,
          },
          {
            text: readOptional(path.join('docs', 'apus_operators.txt')),
            source: 'addition' as const,
          },
        ]
      : [];
  const docFiles = docInputs.map((input) => input.text);
  const staticFieldsMetadata = parseOperatorStaticFieldsFiles(docFiles);
  for (const className of staticFieldsMetadata.keys()) {
    if (!classMap.has(className)) {
      classMap.set(className, {
        id: `class.${className}`,
        name: className,
        methods: [],
        fields: [],
        fieldsOpen: false,
      });
    }
  }
  const dynamicStaticFields: Record<string, string[]> = {
    cookie: ['name'],
    env: ['variable'],
    form: ['field'],
    response: ['field'],
  };
  for (const [className, metadata] of staticFieldsMetadata) {
    const cls = classMap.get(className);
    if (!cls) continue;
    const dynamic = new Set(metadata.fieldsOpen ? (dynamicStaticFields[className] ?? []) : []);
    const fields: StaticFieldDefinition[] = metadata.fields
      .filter((field) => !dynamic.has(field.name))
      .map((field) => ({
        name: field.name,
        ...(field.description ? { description: field.description } : {}),
        ...(field.type ? { type: field.type } : {}),
        ...(field.keys && field.keys.length > 0
          ? {
              keys: [...field.keys].sort((a, b) =>
                a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
              ),
            }
          : {}),
      }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    if (fields.length > 0) cls.fields = fields;
    if (metadata.fieldsOpen) cls.fieldsOpen = true;
  }
  const knownClasses = new Set(classMap.keys());
  const lookup: DocsLookup = {
    knownClasses,
    hasMethod: (className, methodName) =>
      classMap.get(className)?.methods.some((method) => method.name === methodName) === true,
  };
  const findMethod = (key: string): MethodDefinition | undefined => {
    const [className, methodName] = key.split('\0');
    if (!className || !methodName) return undefined;
    return classMap.get(className)?.methods.find((entry) => entry.name === methodName);
  };
  const applySignature = (
    method: MethodDefinition,
    metadata: DocumentedMethodMetadata,
    replace = false,
  ): void => {
    if (!metadata.signature || (method.signature && !replace)) return;
    method.signature = metadata.signature;
    if (metadata.parameters) method.parameters = metadata.parameters;
  };
  const applyDocumentationMetadata = (
    key: string,
    metadata: DocumentedMethodMetadata,
  ): void => {
    const method = findMethod(key);
    if (!method) return;
    applySignature(method, metadata);
    if (metadata.description && !method.description) method.description = metadata.description;
    if (metadata.options && !method.options) method.options = metadata.options;
    if (metadata.optionsOpen !== undefined) method.optionsOpen = metadata.optionsOpen;
  };
  const compareKeys = ([a]: [string, unknown], [b]: [string, unknown]): number =>
    a < b ? -1 : a > b ? 1 : 0;
  if (options.includeDocumentation !== false) {
    const docMetadata = parseOperatorDocsFiles(docInputs, lookup);
    const commentMetadata = new Map<string, DocumentedMethodMetadata>();
    for (const [file, data] of sourceByFile) {
      if (!file.endsWith('.C')) continue;
      for (const [key, metadata] of extractCommentSignatures(data.raw, lookup)) {
        if (!commentMetadata.has(key)) commentMetadata.set(key, metadata);
      }
    }
    const applyMetadata = (
      metadataByKey: Map<string, DocumentedMethodMetadata>,
      apply: (key: string, metadata: DocumentedMethodMetadata) => void,
    ): void => {
      for (const [key, metadata] of [...metadataByKey].sort(compareKeys)) {
        apply(key, metadata);
      }
    };
    applyMetadata(docMetadata, applyDocumentationMetadata);
    applyMetadata(commentMetadata, (key, metadata) => {
      const method = findMethod(key);
      if (!method || !metadata.signature) return;
      const doc = docMetadata.get(key);
      const candidateSource = metadata.signatureSource ?? 'comment';
      if (
        method.signature &&
        !shouldPreferSignatureSource(doc?.signatureSource, doc?.optionsOnly === true, candidateSource)
      ) {
        return;
      }
      applySignature(method, metadata, true);
    });
  }
  for (const cls of classMap.values()) {
    for (const method of cls.methods) {
      if (method.optionsOpen === undefined) method.optionsOpen = true;
    }
  }

  const classes = [...classMap.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const versions = readVersion(root);
  return {
    layer: {
      schemaVersion: 1,
      classes,
      sqlRules: SQL_PRESETS,
      settings: {
        sql: {
          defaultDialect: 'any',
          heuristic: { enabled: true },
          include: [],
          exclude: [],
        },
      },
      project: {
        classPathRoots: [],
        include: [],
        exclude: [],
      },
    },
    meta: {
      ...versions,
      generatedBy: 'vscode.ext/packages/catalog/src/generate.ts',
    },
  };
}

export function generateBuiltinSource(root: string): string {
  const generated = generateBuiltinCatalog(root);
  return JSON.stringify(generated.layer, null, 2) + '\n';
}

export function generateBuiltinMeta(root: string): string {
  const generated = generateBuiltinCatalog(root);
  return JSON.stringify(generated.meta, null, 2) + '\n';
}
