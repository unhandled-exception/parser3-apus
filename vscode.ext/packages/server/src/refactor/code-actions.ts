import { positionToOffset } from '@parser3-apus/parser';
import {
  CodeAction,
  CodeActionKind,
} from 'vscode-languageserver/node';
import {
  IndexedFile,
  ProjectIndex,
  TextRangeLocation,
} from '../project';
import { CancellationCheck } from '../util';
import { findMethodBodyForSelection } from './syntax';

export const EXTRACT_METHOD_COMMAND = 'parser3-apus.extractMethod';
export const INTRODUCE_VARIABLE_COMMAND = 'parser3-apus.introduceVariable';

function refactorAction(
  title: string,
  command: string,
  file: IndexedFile,
  range: TextRangeLocation['range'],
): CodeAction {
  return {
    title,
    kind: CodeActionKind.RefactorExtract,
    command: {
      title,
      command,
      arguments: [{ uri: file.uri, range }],
    },
  };
}

export function getRefactorCodeActionsForFile(
  project: ProjectIndex,
  file: IndexedFile,
  range: TextRangeLocation['range'],
  isCancelled?: CancellationCheck,
): CodeAction[] {
  if (isCancelled?.()) return [];
  const selection = {
    start: positionToOffset(file.text, range.start),
    end: positionToOffset(file.text, range.end),
  };
  if (selection.end <= selection.start) return [];
  const body = findMethodBodyForSelection(file, selection);
  if ('error' in body) return [];
  if (
    project.isDynamicOffset(file, selection.start) ||
    project.isDynamicOffset(file, selection.end)
  ) {
    return [];
  }
  return [
    refactorAction('Extract Method', EXTRACT_METHOD_COMMAND, file, range),
    refactorAction('Introduce Variable', INTRODUCE_VARIABLE_COMMAND, file, range),
  ];
}
