import { Range } from '@parser3-apus/parser';
import type { TextEdit, WorkspaceEdit } from 'vscode-languageserver/node';
import { IndexedFile, rangeToLsp } from './project';

export interface RawEdit {
  file: IndexedFile;
  range: Range;
  newText: string;
}

function dedupeEdits(edits: RawEdit[]): RawEdit[] {
  const seen = new Set<string>();
  const out: RawEdit[] = [];
  for (const edit of edits) {
    const key = `${edit.file.path}|${edit.range.start}|${edit.range.end}|${edit.newText}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(edit);
  }
  return out;
}

export function toWorkspaceEdit(edits: RawEdit[]): WorkspaceEdit {
  const changes: Record<string, TextEdit[]> = {};
  for (const edit of dedupeEdits(edits)) {
    const uri = edit.file.uri;
    const list = changes[uri] ?? [];
    list.push({
      range: rangeToLsp(edit.file, edit.range),
      newText: edit.newText,
    });
    changes[uri] = list;
  }
  return { changes };
}
