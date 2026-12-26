import type { Position, Range } from '@parser3-apus/llm-contract';
import { docsAdapter } from './adapter';
import {
  GENERATE_DOCS_COMMAND,
  GENERATE_DOCS_TITLE,
  REGENERATE_DOCS_TITLE,
  type DocsActionDocument,
  type DocsActionHost,
  type DocsCodeAction,
  type DocsCommandArgs,
} from './docsActionHost';
import type { EditPipeline, PipelineCancellationToken } from '../pipeline';
import type {
  DisposableLike,
  LlmUiRuntime,
  StaticAction,
  StaticMessageCode,
  StaticMessageKind,
} from '../ui/types';

export type DocsFeatureRuntime = Pick<LlmUiRuntime, 'showStaticMessage'>;

export interface RegisterDocsFeatureOptions {
  readonly host: DocsActionHost;
  readonly pipeline?: EditPipeline;
  readonly runtime?: DocsFeatureRuntime;
}

export interface DocsFeature extends DisposableLike {}

function copyPosition(position: Position): Position {
  return { line: position.line, character: position.character };
}

function positionsEqual(a: Position, b: Position): boolean {
  return a.line === b.line && a.character === b.character;
}

function positionInRange(position: Position, range: Range): boolean {
  const afterOrAtStart =
    position.line > range.start.line ||
    (position.line === range.start.line && position.character >= range.start.character);
  const beforeOrAtEnd =
    position.line < range.end.line ||
    (position.line === range.end.line && position.character <= range.end.character);
  return afterOrAtStart && beforeOrAtEnd;
}

function isEmptyRange(range: Range): boolean {
  return positionsEqual(range.start, range.end);
}

function onlyAllowsRefactor(only: string | undefined): boolean {
  if (only === undefined) return true;
  return only === 'refactor' || only === 'refactor.rewrite' || only.startsWith('refactor.rewrite.');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validPositionShape(value: unknown): Position | undefined {
  if (!isPlainRecord(value)) return undefined;
  if (
    typeof value.line !== 'number' ||
    !Number.isSafeInteger(value.line) ||
    value.line < 0 ||
    typeof value.character !== 'number' ||
    !Number.isSafeInteger(value.character) ||
    value.character < 0
  ) {
    return undefined;
  }
  return { line: value.line, character: value.character };
}

function parseCommandArgs(raw: unknown): DocsCommandArgs | undefined {
  if (!isPlainRecord(raw)) return undefined;
  if (typeof raw.uri !== 'string' || raw.uri.length === 0) return undefined;
  if (
    typeof raw.version !== 'number' ||
    !Number.isSafeInteger(raw.version) ||
    raw.version < 0
  ) {
    return undefined;
  }
  const position = validPositionShape(raw.position);
  if (!position) return undefined;
  return { uri: raw.uri, position, version: raw.version };
}

function gateStatic(
  host: DocsActionHost,
  gate: ReturnType<DocsActionHost['getDocsGate']>,
): boolean {
  if (!gate.trusted) {
    host.showStaticMessage('error', 'untrusted');
    return false;
  }
  if (!gate.enabled) {
    host.showStaticMessage('warning', 'disabled', ['configure']);
    return false;
  }
  if (gate.ok) return true;
  const reason = gate.reason ?? 'llmUnavailable';
  const map: Readonly<Record<string, { readonly kind: StaticMessageKind; readonly code: StaticMessageCode; readonly actions?: readonly StaticAction[] }>> = {
    disabled: { kind: 'warning', code: 'disabled', actions: ['configure'] },
    untrusted: { kind: 'error', code: 'untrusted' },
    configError: { kind: 'error', code: 'configError' },
    modelRequired: { kind: 'warning', code: 'modelRequired' },
    llmUnavailable: { kind: 'error', code: 'llmUnavailable' },
  };
  const mapped = map[reason] ?? { kind: 'error', code: 'llmUnavailable' as const };
  if (mapped.actions) host.showStaticMessage(mapped.kind, mapped.code, mapped.actions);
  else host.showStaticMessage(mapped.kind, mapped.code);
  return false;
}

export function registerDocsFeature(options: RegisterDocsFeatureOptions): DocsFeature {
  const { host } = options;
  const disposables: DisposableLike[] = [];
  const activeControllers = new Set<AbortController>();
  let disposed = false;

  const abortActive = (): void => {
    for (const controller of [...activeControllers]) {
      activeControllers.delete(controller);
      controller.abort();
    }
  };

  const safeDispose = (disposable: DisposableLike): void => {
    try {
      disposable.dispose();
    } catch {
      // Ошибка dispose не должна ломать cleanup.
    }
  };

  const showCommandStatic = (
    kind: StaticMessageKind,
    code: StaticMessageCode,
    actions?: readonly StaticAction[],
  ): void => {
    if (disposed) return;
    try {
      if (actions) host.showStaticMessage(kind, code, actions);
      else host.showStaticMessage(kind, code);
    } catch {
      // Ошибка UI не должна ломать команду.
    }
  };

  const provide = async (
    document: DocsActionDocument,
    range: Range,
    context: { readonly only?: string },
    token?: PipelineCancellationToken,
  ): Promise<readonly DocsCodeAction[]> => {
    if (disposed) return [];
    if (document.languageId !== 'parser3') return [];
    if (!isEmptyRange(range)) return [];
    if (!onlyAllowsRefactor(context.only)) return [];
    const selections = host.getSelections();
    if (selections.length !== 1) return [];
    let gate: ReturnType<DocsActionHost['getDocsGate']>;
    try {
      gate = host.getDocsGate();
    } catch {
      return [];
    }
    if (!gate.ok) return [];
    const controller = new AbortController();
    activeControllers.add(controller);
    const tokenCleanup = token?.onCancellationRequested(() => controller.abort());
    try {
      const result = await host.probeDocsTrigger(
        {
          uri: document.uri,
          version: document.version,
          instance: document.instance,
        },
        copyPosition(range.start),
        {
          signal: controller.signal,
          ...(token ? { token } : {}),
        },
      );
      if (
        disposed ||
        controller.signal.aborted ||
        token?.isCancellationRequested === true
      ) {
        return [];
      }
      if (!result.ok || !result.available) return [];
      if (!result.triggerRanges.some((item) => positionInRange(range.start, item))) {
        return [];
      }
      const title =
        result.action === 'regenerate' ? REGENERATE_DOCS_TITLE : GENERATE_DOCS_TITLE;
      const position = copyPosition(range.start);
      return [
        {
          kind: 'refactor',
          title,
          command: {
            title,
            command: GENERATE_DOCS_COMMAND,
            arguments: [
              {
                uri: document.uri,
                position,
                version: document.version,
              },
            ],
          },
        },
      ];
    } catch {
      return [];
    } finally {
      activeControllers.delete(controller);
      tokenCleanup?.dispose();
    }
  };

  const runCommand = async (rawArgs?: unknown): Promise<void> => {
    if (disposed) return;
    let gate: ReturnType<DocsActionHost['getDocsGate']>;
    try {
      gate = host.getDocsGate();
    } catch {
      return;
    }
    if (!gateStatic(host, gate)) return;
    let uri: string;
    let position: Position;
    let version: number;
    if (rawArgs === undefined) {
      const active = host.getActiveDocument();
      if (!active || active.languageId !== 'parser3') {
        showCommandStatic('info', 'noTarget');
        return;
      }
      const selection = host.getSelection() ?? host.getSelections()[0];
      if (!selection) {
        showCommandStatic('warning', 'invalidPosition');
        return;
      }
      uri = active.uri;
      position = copyPosition(selection.start);
      version = active.version;
    } else {
      const args = parseCommandArgs(rawArgs);
      if (!args) {
        showCommandStatic('warning', 'invalidPosition');
        return;
      }
      const document = host.getOpenDocument(args.uri);
      if (!document) {
        showCommandStatic('error', 'documentNotOpen');
        return;
      }
      if (document.languageId !== 'parser3') {
        showCommandStatic('info', 'noTarget');
        return;
      }
      if (document.version !== args.version) {
        showCommandStatic('warning', 'staleVersion');
        return;
      }
      uri = args.uri;
      position = copyPosition(args.position);
      version = args.version;
    }
    try {
      await host.runEdit(
        docsAdapter,
        { uri, position },
        { expectedVersion: version },
      );
    } catch {
      // Ошибки pipeline обрабатывает T5/T4b; команда не дублирует сообщения.
    }
  };

  disposables.push(
    host.registerCodeActionProvider((document, range, context, token) =>
      provide(document, range, context, token),
    ),
  );
  disposables.push(
    host.registerCommand(GENERATE_DOCS_COMMAND, (rawArgs?: unknown) => {
      if (disposed) return undefined;
      return runCommand(rawArgs);
    }),
  );
  disposables.push(
    host.onDidChangeDocument(() => {
      if (!disposed) abortActive();
    }),
  );
  disposables.push(
    host.onDidChangeActiveEditor(() => {
      if (!disposed) abortActive();
    }),
  );

  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      abortActive();
      for (const disposable of disposables.splice(0)) safeDispose(disposable);
    },
  };
}
