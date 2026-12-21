import { CstNode, CallSite, OptionEntry, ParseResult, Token } from '@parser3-apus/parser';
import { SqlDialect } from '@parser3-apus/catalog';

export interface ProjectionUnit {
  ch: string;
  /** Исходное смещение символа (для экранирования — начало экранирования). */
  srcStart?: number;
  srcEnd?: number;
  /** Дыра или пропущенный комментарий Parser3; разрывает SQL-токены/слова. */
  hole?: boolean;
}

export interface Projection {
  units: ProjectionUnit[];
  /** Смещение (в units) первой дыры; units.length, если дыры нет. */
  firstHole: number;
}

export type SqlTokenType = 'keyword' | 'string' | 'number' | 'comment' | 'operator';

export interface SqlToken {
  type: SqlTokenType;
  start: number;
  end: number;
}

const SQL_HEURISTIC_RE =
  /(?:_fields\s*\(|_groups\s*\(|\s+as\s+|\bcase\s+when\b|\bwhen\b[\s\S]*\bthen\b|(?:^|\s)distinct\s+|\(\s*select\b|(?:^|\s)(?:select|from|where)\s+|\b(?:count|sum|min|max|avg|coalesce|nullif|cast|extract|row_number|string_agg|any_value|array_agg|to_char|date_trunc|lower|upper|round|length|filter|over)\s*\()/i;
const SQL_INSERT_UPDATE_RE =
  /^INSERT\s+INTO\b|^UPDATE\s+\S+\s+SET\b|^DELETE\s+FROM\b|^CREATE\s+(TABLE|VIEW|INDEX|TRIGGER|SCHEMA|DATABASE)\b|^ALTER\s+TABLE\b|^DROP\s+(TABLE|VIEW|INDEX|TRIGGER|SCHEMA|DATABASE)\b|^TRUNCATE\s+TABLE\b|^REPLACE\s+INTO\b|^WITH\s+\S+\s+AS\s*\(/;
const SQL_SELECT_RE = /^SELECT\b/;
const SQL_FROM_RE = /\bFROM\b/i;
const SQL_COMMAND_RE =
  /^(SET|SHOW|DESCRIBE|EXPLAIN|PRAGMA|VACUUM|CLUSTER|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|GRANT|REVOKE)\b/;
const SQL_LEADING_WS_RE = /^\s+/;

function isSqlDigitChar(ch: string | undefined): boolean {
  return !!ch && ch >= '0' && ch <= '9';
}

function isSqlHexDigitChar(ch: string | undefined): boolean {
  return (
    !!ch &&
    ((ch >= '0' && ch <= '9') ||
      (ch >= 'A' && ch <= 'F') ||
      (ch >= 'a' && ch <= 'f'))
  );
}

function isSqlWhitespaceChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function isSqlIdentifierStartChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isSqlIdentifierChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 36
  );
}

const BASE_KEYWORDS = new Set(
  `
add all alter and any as asc authorization begin between bigint binary bit blob boolean both by cascade case cast char character check close collate column commit constraint create cross current current_date current_time current_timestamp cursor database date day decimal declare default delete desc distinct double drop else end escape except exists external extract false fetch float for foreign from full grant group having hour identity in index inner insert int integer intersect interval into is join key left like limit localtime localtimestamp natural nchar numeric null numeric of offset on only open or order outer precision primary procedure real references release rename replace return returns revoke right rollback row rows savepoint schema select session_user set smallint some sql start table temporary then time timestamp to transaction trigger true truncate union unique update user using values varchar varying view when where with without year month
  `.trim().split(/\s+/),
);

const MYSQL_KEYWORDS = new Set(
  `
auto_increment binary blob change database databases date_add date_format date_sub describe div dual engine enum explain float unsigned ignore index keys lock long mediumint mediumtext modify no_write_to_binlog optimize options outfile purge regexp rename replace rlike show spatial straight_join text unlock unsigned use variables varbinary tinyint tinytext zerofill insert on duplicate key update show tables fulltext match against
  `.trim().split(/\s+/),
);

const POSTGRES_KEYWORDS = new Set(
  `
analyze array ascii between binary by cascade cluster conflict conversion copy current_catalog current_role current_schema do concurrent conflict deferrable do instead ilike inherits json jsonb lateral lastval lock materialized nowait only overlaps placing returning serializable session auxiliary_vacuum skip locked tablespace temporarily text transaction truncate vacuum variadic verbatim xml
  `.trim().split(/\s+/),
);

const SQLITE_KEYWORDS = new Set(
  `
attach autoincrement conflict database detach explain fail glob if ignore like match pragma query raise regexp reindex release rename replace temp trigger vacuum virtual abort
  `.trim().split(/\s+/),
);

const ORACLE_KEYWORDS = new Set(
  `
connect prior start nocycle rownum rowid sysdate systimestamp nvl nvl2 decode dual merge minus model flashback synonym tablespace sequence varchar2 number clob blob bfile long raw
  `.trim().split(/\s+/),
);

const MSSQL_KEYWORDS = new Set(
  `
top identity go nolock holdlock xlock rowlock updlock merge output apply pivot unpivot raiserror varchar nvarchar datetime datetime2 smalldatetime uniqueidentifier bit money smallmoney
  `.trim().split(/\s+/),
);

export function keywordsForDialect(dialect: SqlDialect | undefined): Set<string> {
  const result = new Set<string>(BASE_KEYWORDS);
  if (!dialect || dialect === 'any') {
    for (const set of [MYSQL_KEYWORDS, POSTGRES_KEYWORDS, SQLITE_KEYWORDS, ORACLE_KEYWORDS, MSSQL_KEYWORDS]) {
      for (const kw of set) result.add(kw);
    }
    return result;
  }
  if (dialect === 'mysql') for (const kw of MYSQL_KEYWORDS) result.add(kw);
  if (dialect === 'postgres') for (const kw of POSTGRES_KEYWORDS) result.add(kw);
  if (dialect === 'sqlite') for (const kw of SQLITE_KEYWORDS) result.add(kw);
  if (dialect === 'oracle') for (const kw of ORACLE_KEYWORDS) result.add(kw);
  if (dialect === 'mssql') for (const kw of MSSQL_KEYWORDS) result.add(kw);
  return result;
}

function decodeEscape(text: string): string {
  if (text.length >= 4 && text.startsWith('^#') && /^[0-9A-Fa-f]{2}$/.test(text.slice(2, 4))) {
    return String.fromCharCode(parseInt(text.slice(2, 4), 16));
  }
  if (text.startsWith('^#')) return '#';
  return text.length >= 2 ? text[1] : '';
}

const MAIN_SQL_BRANCH_CALLS = new Set(['if', 'ifdef', 'switch', 'case']);
// Коллекции PF2 генерируют SQL-фрагменты через ^list.foreach[...]{...}.
const ANY_RECEIVER_SQL_BRANCH_CALLS = new Set(['foreach', 'for']);

function isSqlBranchCall(node: CstNode): boolean {
  if (node.type !== 'CallExpression' || !node.rawName) return false;
  const allowAnyReceiver = ANY_RECEIVER_SQL_BRANCH_CALLS.has(node.rawName);
  if (!allowAnyReceiver && !MAIN_SQL_BRANCH_CALLS.has(node.rawName)) return false;
  const receiverKind = (node.detail as { receiverKind?: string } | undefined)?.receiverKind;
  return allowAnyReceiver || receiverKind === 'main';
}

export interface BuildProjectionOptions {
  /** Имена переменных, строковые значения которых проецируются как SQL. */
  resultVariables?: readonly string[];
}

/**
 * Строит литеральную SQL-проекцию региона исходника. Вызовы и переменные
 * Parser3 становятся дырами; экранирования Parser3 раскрываются в символы,
 * сохраняющие исходный диапазон. Ветви SQL-выделяющих управляющих вызовов
 * разбираются как SQL с дырами-разделителями между ветвями.
 */
export function buildProjection(
  parseResult: ParseResult,
  start: number,
  end: number,
  options: BuildProjectionOptions = {},
): Projection {
  const units: ProjectionUnit[] = [];
  const addHole = () => {
    if (units.length > 0 && units[units.length - 1].hole) return;
    units.push({ ch: ' ', hole: true });
  };
  const visitToken = (token: Token): void => {
    if (token.end <= start || token.start >= end) return;
    if (token.kind === 'comment') {
      addHole();
      return;
    }
    if (token.kind === 'escape') {
      const decoded = decodeEscape(token.text);
      for (const ch of decoded) {
        units.push({ ch, srcStart: token.start, srcEnd: token.end });
      }
      return;
    }
    const from = Math.max(token.start, start);
    const to = Math.min(token.end, end);
    for (let i = from; i < to; i++) {
      units.push({
        ch: parseResult.text[i],
        srcStart: i,
        srcEnd: i + 1,
      });
    }
  };
  const visit = (node: CstNode): void => {
    if (node.end <= start || node.start >= end) return;
    const fullInside = node.start >= start && node.end <= end;
    if (fullInside && isSqlBranchCall(node)) {
      addHole();
      for (const child of node.children) {
        if (
          child.node &&
          child.node.type === 'ArgumentGroup' &&
          (child.node.detail as { syntax?: string } | undefined)?.syntax === 'curly'
        ) {
          addHole();
          for (const inner of child.node.children) {
            if (inner.node) visit(inner.node);
            else if (inner.token && inner.token.kind !== 'punctuation') visitToken(inner.token);
          }
          addHole();
        }
      }
      return;
    }
    if (fullInside && node.type === 'PutExpression') {
      const detail = node.detail as { putKind?: string } | undefined;
      if (
        node.rawName &&
        options.resultVariables?.includes(node.rawName) &&
        detail?.putKind === 'square'
      ) {
        const square = node.children
          .map((child) => child.node)
          .find((child): child is CstNode => child?.type === 'SquareConstructor');
        if (square) {
          addHole();
          for (const inner of square.children) {
            if (inner.node) visit(inner.node);
            else if (inner.token && inner.token.kind !== 'punctuation') visitToken(inner.token);
          }
          addHole();
          return;
        }
      }
      addHole();
      return;
    }
    if (
      fullInside &&
      (node.type === 'CallExpression' || node.type === 'VariableExpression')
    ) {
      addHole();
      return;
    }
    for (const child of node.children) {
      if (child.node) {
        visit(child.node);
      } else if (child.token) {
        visitToken(child.token);
      }
    }
  };
  visit(parseResult.root);
  let firstHole = units.length;
  for (let i = 0; i < units.length; i++) {
    if (units[i].hole) {
      firstHole = i;
      break;
    }
  }
  return { units, firstHole };
}

function projectionText(projection: Projection): string {
  let text = '';
  for (const unit of projection.units) {
    text += unit.hole ? ' ' : unit.ch;
  }
  return text;
}

/**
 * Отличает SQL select-list от фильтра массива/таблицы у перегруженного
 * Parser3-метода select (^list.select[k;v](условие)).
 */
export function looksLikeSqlSelectList(projection: Projection): boolean {
  const text = projectionText(projection).trim();
  if (!text) return false;
  return SQL_HEURISTIC_RE.test(text);
}

export function isHashSqlOptionEntry(entry: OptionEntry): boolean {
  return entry.valueSyntax === 'square' && (entry.entries?.length ?? 0) > 0;
}

export function callHasSqlOptionEntries(
  call: CallSite,
  optionKeys: ReadonlySet<string>,
): boolean {
  return call.arguments.some((arg) =>
    (arg.optionEntries ?? []).some(
      (entry) => optionKeys.has(entry.key) && !isHashSqlOptionEntry(entry),
    ),
  );
}

export function lexSqlProjection(projection: Projection, dialect: SqlDialect | undefined): SqlToken[] {
  const units = projection.units;
  const keywords = keywordsForDialect(dialect);
  const tokens: SqlToken[] = [];
  const push = (type: SqlTokenType, from: number, to: number): void => {
    // Делим токены по дырам Parser3, чтобы вложенные выражения Parser3 сохраняли
    // свои токены, а каждый диапазон отображался в исходные координаты.
    let runStart = -1;
    let runEnd = -1;
    const flush = (): void => {
      if (runStart >= 0 && runEnd > runStart) {
        tokens.push({ type, start: runStart, end: runEnd });
      }
      runStart = -1;
      runEnd = -1;
    };
    for (let i = from; i < to; i++) {
      const u = units[i];
      if (u.hole || u.srcStart === undefined || u.srcEnd === undefined) {
        flush();
        continue;
      }
      if (runStart < 0) {
        runStart = u.srcStart;
        runEnd = u.srcEnd;
      } else if (u.srcStart === runEnd || u.srcStart <= runEnd) {
        // Экранирования отображают несколько виртуальных символов в один исходный диапазон.
        runEnd = Math.max(runEnd, u.srcEnd);
      } else {
        flush();
        runStart = u.srcStart;
        runEnd = u.srcEnd;
      }
    }
    flush();
  };
  const skipHole = (idx: number): number => {
    while (idx < n && units[idx].hole) idx++;
    return idx;
  };
  let i = 0;
  const n = units.length;
  const chAt = (idx: number): string => (idx < n ? units[idx].ch : '');
  const holeAt = (idx: number): boolean => idx >= n || !!units[idx].hole;
  while (i < n) {
    const u = units[i];
    if (u.hole || isSqlWhitespaceChar(u.ch)) {
      i++;
      continue;
    }
    // -- строчный комментарий
    if (u.ch === '-' && chAt(i + 1) === '-' && !holeAt(i + 1)) {
      const from = i;
      i += 2;
      while (i < n) {
        if (units[i].hole) {
          i = skipHole(i);
          continue;
        }
        if (units[i].ch === '\n') break;
        i++;
      }
      push('comment', from, i);
      continue;
    }
    // /* блочный комментарий */
    if (u.ch === '/' && chAt(i + 1) === '*' && !holeAt(i + 1)) {
      const from = i;
      i += 2;
      while (i < n) {
        if (units[i].hole) {
          i = skipHole(i);
          continue;
        }
        if (units[i].ch === '*' && chAt(i + 1) === '/') {
          i += 2;
          break;
        }
        i++;
      }
      push('comment', from, i);
      continue;
    }
    // '
    if (u.ch === "'") {
      const from = i;
      i++;
      while (i < n) {
        if (units[i].hole) {
          i = skipHole(i);
          continue;
        }
        if (units[i].ch === "'") {
          if (chAt(i + 1) === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      push('string', from, i);
      continue;
    }
    // Идентификаторы в двойных/обратных кавычках и скобках MSSQL: без токена.
    if (u.ch === '"' || u.ch === '`') {
      const quote = u.ch;
      i++;
      while (i < n) {
        if (units[i].hole) {
          i = skipHole(i);
          continue;
        }
        if (units[i].ch === quote) {
          if (chAt(i + 1) === quote) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (u.ch === '[') {
      i++;
      while (i < n) {
        if (units[i].hole) {
          i = skipHole(i);
          continue;
        }
        if (units[i].ch === ']') {
          if (chAt(i + 1) === ']') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (isSqlDigitChar(u.ch)) {
      const from = i;
      if (u.ch === '0' && (chAt(i + 1) === 'x' || chAt(i + 1) === 'X')) {
        i += 2;
        while (i < n && !holeAt(i) && isSqlHexDigitChar(units[i].ch)) i++;
      } else {
        i++;
        while (i < n && !holeAt(i) && isSqlDigitChar(units[i].ch)) i++;
        if (!holeAt(i) && units[i].ch === '.' && isSqlDigitChar(chAt(i + 1))) {
          i++;
          while (i < n && !holeAt(i) && isSqlDigitChar(units[i].ch)) i++;
        }
        if (!holeAt(i) && (units[i].ch === 'e' || units[i].ch === 'E')) {
          const save = i;
          i++;
          if (!holeAt(i) && (units[i].ch === '+' || units[i].ch === '-')) i++;
          if (isSqlDigitChar(chAt(i))) {
            while (i < n && !holeAt(i) && isSqlDigitChar(units[i].ch)) i++;
          } else {
            i = save;
          }
        }
      }
      push('number', from, i);
      continue;
    }
    if (isSqlIdentifierStartChar(u.ch)) {
      const from = i;
      i++;
      while (i < n && !holeAt(i) && isSqlIdentifierChar(units[i].ch)) i++;
      let word = '';
      for (let k = from; k < i; k++) word += units[k].ch;
      if (keywords.has(word.toLowerCase())) push('keyword', from, i);
      continue;
    }
    const multi = ['::', '<=', '>=', '<>', '!=', '||', '&&', '->>', '->', '<<', '>>', '<@', '@>', ':=', '!<', '!>'].find(
      (op) => {
        if (i + op.length > n) return false;
        for (let k = 0; k < op.length; k++) {
          if (holeAt(i + k) || units[i + k].ch !== op[k]) return false;
        }
        return true;
      },
    );
    if (multi) {
      push('operator', i, i + multi.length);
      i += multi.length;
      continue;
    }
    if ('+-*/%<>=!&|~^()[],.?:;'.includes(u.ch)) {
      push('operator', i, i + 1);
      i++;
      continue;
    }
    // Любой другой символ (например, не-ASCII символ идентификатора) — символ
    // идентификатора без токена.
    i++;
  }
  return tokens;
}

const HEURISTIC_ALLOWLIST = new Set(
  [
    'void',
    'table',
    'hash',
    'array',
    'string',
    'int',
    'double',
    'file',
    'sql',
    'query',
    'exec',
    'execute',
    'select',
    'insert',
    'update',
    'delete',
    'fetch',
    'fetchone',
    'scalar',
    'raw',
  ].map((s) => s.toLowerCase()),
);

const HEURISTIC_EXCLUDED_METHODS = new Set(
  [
    'if',
    'switch',
    'case',
    'for',
    'foreach',
    'while',
    'try',
    'rem',
    'use',
    'include',
    'process',
    'cache',
    'class',
    'base',
    'auto',
    'transaction',
    'connect',
    'savepoint',
    'safeinsert',
    'uncached',
    'throw',
    'return',
    'break',
    'continue',
    'eval',
    'except',
  ].map((s) => s.toLowerCase()),
);

const HEURISTIC_DATA_CONSTRUCTORS = new Set([
  'table',
  'hash',
  'array',
  'file',
  'string',
  'date',
  'image',
  'xdoc',
  'xnode',
  'regex',
  'curl',
  'mail',
]);

export interface HeuristicMatch {
  argumentIndex: number;
  mode: 'statement' | 'expression';
}

export function matchHeuristicSql(call: CallSite, parseResult: ParseResult): HeuristicMatch | undefined {
  // Только вызовы с получателем (точка / :: / :) — никогда не операторы MAIN.
  if (call.receiverKind === 'main') return undefined;
  const methodLower = call.methodName.toLowerCase();
  if (HEURISTIC_EXCLUDED_METHODS.has(methodLower)) return undefined;
  if (call.callSyntax === 'constructor' && HEURISTIC_DATA_CONSTRUCTORS.has(methodLower)) return undefined;
  if (call.callSyntax === 'constructor' && HEURISTIC_DATA_CONSTRUCTORS.has(call.className ?? '')) return undefined;
  if (
    call.receiverKind === 'class' &&
    call.className &&
    HEURISTIC_DATA_CONSTRUCTORS.has(call.className)
  ) {
    return undefined;
  }
  if (call.callSyntax === 'main') return undefined;
  if (['create', 'append', 'push', 'insert'].includes(methodLower) && call.callSyntax === 'constructor') {
    return undefined;
  }
  // Только вызов, тело которого (аргумент 0) — code-блок.
  const argIndex = call.arguments[0]?.syntax === 'curly' ? 0 : -1;
  if (argIndex < 0) return undefined;
  const arg = call.arguments[argIndex];
  const projection = buildProjection(parseResult, arg.contentRange.start, arg.contentRange.end);
  const prefixUnits = projection.units.slice(0, projection.firstHole);
  let prefix = '';
  for (const unit of prefixUnits) {
    if (unit.hole) break;
    prefix += unit.ch;
  }
  const trimmed = prefix.replace(SQL_LEADING_WS_RE, '');
  if (!trimmed) return undefined;
  const first = trimmed[0];
  if ('^$#"\'()<'.includes(first)) return undefined;
  const upper = trimmed.toUpperCase();
  const highConfidence = SQL_INSERT_UPDATE_RE.test(upper);
  if (highConfidence) return { argumentIndex: argIndex, mode: 'statement' };
  const allow = HEURISTIC_ALLOWLIST.has(methodLower);
  if (SQL_SELECT_RE.test(upper)) {
    if (allow || SQL_FROM_RE.test(trimmed)) {
      return { argumentIndex: argIndex, mode: 'statement' };
    }
    return undefined;
  }
  if (SQL_COMMAND_RE.test(upper)) {
    if (allow) return { argumentIndex: argIndex, mode: 'statement' };
    return undefined;
  }
  return undefined;
}
