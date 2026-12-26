import type { DocsTarget, Position, Range } from '@parser3-apus/llm-contract';
import type {
  DocsProbeCurrent,
  DocsProbeOptions,
  DocsProbeResult,
  EditFeatureAdapter,
  RunEditOptions,
  EditRunRequest,
  EditRunResult,
  LlmFeatureGate,
  PipelineCancellationToken,
} from '../pipeline';
import type {
  DisposableLike,
  StaticAction,
  StaticMessageCode,
  StaticMessageKind,
} from '../ui/types';

export const GENERATE_DOCS_COMMAND = 'parser3-apus.llm.generateDocs';
export const GENERATE_DOCS_TITLE = 'Generate Documentation';
export const REGENERATE_DOCS_TITLE = 'Regenerate Documentation';

export type DocsTargetKind = DocsTarget['kind'];

export interface DocsActionDocument {
  readonly uri: string;
  readonly version: number;
  readonly instance: object;
  readonly languageId: string;
}

export interface DocsCodeActionContext {
  readonly only?: string;
}

export interface DocsCommandArgs {
  readonly uri: string;
  readonly position: Position;
  readonly version: number;
}

export interface DocsCodeAction {
  readonly kind: 'refactor';
  readonly title: string;
  readonly command: {
    readonly title: string;
    readonly command: string;
    readonly arguments: readonly [DocsCommandArgs];
  };
}

export type DocsCodeActionHandler = (
  document: DocsActionDocument,
  range: Range,
  context: DocsCodeActionContext,
  token?: PipelineCancellationToken,
) => Promise<readonly DocsCodeAction[]>;

export interface DocsActionHost {
  getDocsGate(): LlmFeatureGate;
  getOpenDocument(uri: string): DocsActionDocument | undefined;
  getActiveDocument(): DocsActionDocument | undefined;
  getSelections(): readonly Range[];
  getSelection(): Range | undefined;
  probeDocsTrigger(
    current: DocsProbeCurrent,
    position: Position,
    options?: DocsProbeOptions,
  ): Promise<DocsProbeResult>;
  runEdit(
    adapter: EditFeatureAdapter,
    request: EditRunRequest,
    options?: RunEditOptions,
  ): Promise<EditRunResult>;
  registerCommand(commandId: string, handler: (...args: unknown[]) => unknown): DisposableLike;
  registerCodeActionProvider(handler: DocsCodeActionHandler): DisposableLike;
  showStaticMessage(
    kind: StaticMessageKind,
    code: StaticMessageCode,
    actions?: readonly StaticAction[],
  ): void;
  executeCommand(commandId: string, ...args: unknown[]): Promise<unknown>;
  onDidChangeDocument(listener: (uri: string) => void): DisposableLike;
  onDidChangeActiveEditor(listener: () => void): DisposableLike;
}
