import { describe, expect, it } from 'vitest';
import {
  appendWorkspaceLintProgressLines,
  createWorkspaceLintStream,
  formatWorkspaceLintCancelled,
  formatWorkspaceLintDiagnosticLines,
  formatWorkspaceLintProgress,
  formatWorkspaceLintSummary,
  WorkspaceLintDiagnostic,
  WorkspaceLintProgress,
  WorkspaceLintSummary,
} from '../packages/extension/src/workspaceLint';

function summary(partial: Partial<WorkspaceLintSummary> = {}): WorkspaceLintSummary {
  return {
    checkedFiles: 0,
    problemFiles: 0,
    problems: 0,
    errors: 0,
    warnings: 0,
    informations: 0,
    ...partial,
  };
}

function diagnostic(
  line: number,
  character: number,
  code: string,
  message: string,
): WorkspaceLintDiagnostic {
  return {
    range: {
      start: { line, character },
      end: { line, character: character + 1 },
    },
    code,
    message,
  };
}

describe('extension workspace lint formatting', () => {
  it('formats progress and cancellation counters', () => {
    const update: WorkspaceLintProgress = {
      folders: [],
      summary: summary({ checkedFiles: 2, problemFiles: 1, problems: 3, warnings: 3 }),
      totalFiles: 5,
      final: false,
    };
    expect(formatWorkspaceLintProgress(update)).toBe('Проверено 2 из 5, проблем 3');
    expect(formatWorkspaceLintCancelled(update)).toBe(
      'Проверка отменена: обработано 2 из 5',
    );
    expect(formatWorkspaceLintCancelled(undefined)).toBe(
      'Проверка отменена: обработано 0 из 0. Возможно, уже выполняется другая проверка. Дождитесь её завершения или повторите позже.',
    );
  });

  it('formats diagnostic lines in source order and summary with Russian plurals', () => {
    expect(
      formatWorkspaceLintDiagnosticLines('lib.p', [
        diagnostic(4, 2, 'b-rule', 'second'),
        diagnostic(1, 4, 'z-rule', 'same position second'),
        diagnostic(1, 4, 'a-rule', 'same position first'),
      ]),
    ).toEqual([
      'lib.p:2:5 [a-rule] same position first',
      'lib.p:2:5 [z-rule] same position second',
      'lib.p:5:3 [b-rule] second',
    ]);
    expect(
      formatWorkspaceLintSummary(
        summary({
          checkedFiles: 4,
          problemFiles: 2,
          problems: 5,
          errors: 1,
          warnings: 3,
          informations: 1,
        }),
      ),
    ).toBe(
      '5 проблем в\u00a02 файлах: 1 ошибка, 3 предупреждения, 1 информационное сообщение',
    );
  });

  it('streams only new problem lines while keeping folder headers and multi-root order', () => {
    const first = diagnostic(1, 2, 'missing-locals', 'first issue');
    const second = diagnostic(3, 0, 'option-key', 'second issue');
    const third = diagnostic(0, 4, 'undefined-local', 'root B issue');
    const stream = createWorkspaceLintStream();
    const firstUpdate: WorkspaceLintProgress = {
      folders: [
        {
          root: '/root/a',
          files: [
            { uri: 'file:///root/a/clean.p', relativePath: 'clean.p', diagnostics: [] },
            {
              uri: 'file:///root/a/bad.p',
              relativePath: 'bad.p',
              diagnostics: [second, first],
            },
          ],
        },
        { root: '/root/b', files: [] },
      ],
      summary: summary({ checkedFiles: 2, problemFiles: 1, problems: 2 }),
      totalFiles: 4,
      final: false,
    };

    expect(appendWorkspaceLintProgressLines(stream, firstUpdate)).toEqual([
      '> /root/a',
      'bad.p:2:3 [missing-locals] first issue',
      'bad.p:4:1 [option-key] second issue',
    ]);
    expect(appendWorkspaceLintProgressLines(stream, firstUpdate)).toEqual([]);

    const secondUpdate: WorkspaceLintProgress = {
      folders: [
        firstUpdate.folders[0],
        {
          root: '/root/b',
          files: [
            {
              uri: 'file:///root/b/root-b.p',
              relativePath: 'root-b.p',
              diagnostics: [third],
            },
          ],
        },
      ],
      summary: summary({ checkedFiles: 3, problemFiles: 2, problems: 3 }),
      totalFiles: 4,
      final: false,
    };
    expect(appendWorkspaceLintProgressLines(stream, secondUpdate)).toEqual([
      '> /root/b',
      'root-b.p:1:5 [undefined-local] root B issue',
    ]);
    expect(stream.printedLines).toBe(5);
  });
});
