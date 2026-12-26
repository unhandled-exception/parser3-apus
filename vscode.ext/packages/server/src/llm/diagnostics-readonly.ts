import { ParseResult, Range as ParserRange, positionToOffset } from '@parser3-apus/parser';
import { Diagnostic } from 'vscode-languageserver/node';
import {
  DEFAULT_DIAGNOSTIC_RULES,
  DiagnosticRuleSettings,
  LOCAL_DIAGNOSTIC_RULE_IDS,
  collectDiagnostics,
  localDiagnosticRuleSettings,
} from '../diagnostics';
import { IndexedFile, ProjectIndex } from '../project';
import { withRequestReadOnly } from '../request-scope';
import type { FixDiagnosticRef } from '@parser3-apus/llm-contract';
import { FIX_RULE_IDS, PARSER_SYNTAX_CODES } from '@parser3-apus/llm-contract';
import { LlmRequestBase, rangesOverlap } from './shared';

export interface BaselineDiagnostic {
  code: string;
  message: string;
  range: ParserRange;
  isParseError: boolean;
}

export interface BaselineDiagnostics {
  parseErrors: BaselineDiagnostic[];
  ruleDiagnostics: BaselineDiagnostic[];
}

export const ALL_WARNING_RULES: DiagnosticRuleSettings = (() => {
  const settings = { ...DEFAULT_DIAGNOSTIC_RULES };
  for (const key of Object.keys(settings) as Array<keyof DiagnosticRuleSettings>) {
    settings[key] = 'warning';
  }
  return settings;
})();

function toOffsetRange(text: string, range: Diagnostic['range']): ParserRange {
  return {
    start: positionToOffset(text, range.start),
    end: positionToOffset(text, range.end),
  };
}

export function collectBaselineDiagnostics(
  req: Pick<LlmRequestBase, 'catalog' | 'isCancelled'> | undefined,
  file: IndexedFile,
  project: ProjectIndex | undefined,
  text: string,
  parsed: ParseResult,
): BaselineDiagnostics {
  const parseErrors: BaselineDiagnostic[] = parsed.errors.map((error) => ({
    code: error.code,
    message: error.message,
    range: { start: error.start, end: error.end },
    isParseError: true,
  }));
  const rules = project
    ? ALL_WARNING_RULES
    : localDiagnosticRuleSettings(ALL_WARNING_RULES);
  const run = (): Diagnostic[] =>
    collectDiagnostics({
      file,
      ...(project ? { project } : {}),
      rules,
    });
  const diagnostics = project ? project.runReadOnly(run) : withRequestReadOnly(run);
  const ruleDiagnostics: BaselineDiagnostic[] = [];
  for (const diagnostic of diagnostics) {
    const code = typeof diagnostic.code === 'string' ? diagnostic.code : String(diagnostic.code);
    if (PARSER_SYNTAX_CODES.includes(code)) continue;
    ruleDiagnostics.push({
      code,
      message: diagnostic.message,
      range: toOffsetRange(text, diagnostic.range),
      isParseError: false,
    });
  }
  return { parseErrors, ruleDiagnostics };
}

export function isFixRuleCode(code: string): boolean {
  return FIX_RULE_IDS.includes(code);
}

export function isParserSyntaxCode(code: string): boolean {
  return PARSER_SYNTAX_CODES.includes(code);
}

export function isAllowlistedFixCode(code: string): boolean {
  return isFixRuleCode(code) || isParserSyntaxCode(code);
}

export function findBaselineDiagnosticAt(
  diagnostics: BaselineDiagnostics,
  code: string,
  range: ParserRange,
): BaselineDiagnostic | undefined {
  const pool = isParserSyntaxCode(code)
    ? diagnostics.parseErrors
    : diagnostics.ruleDiagnostics;
  return pool.find(
    (candidate) => candidate.code === code && rangesOverlap(candidate.range, range),
  );
}

export function allLocalRuleIds(): ReadonlySet<string> {
  return LOCAL_DIAGNOSTIC_RULE_IDS as ReadonlySet<string>;
}
