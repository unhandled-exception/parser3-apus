export { buildTemplates, docsAdapter, extract } from './adapter';
export { registerDocsFeature } from './actions';
export {
  GENERATE_DOCS_COMMAND,
  GENERATE_DOCS_TITLE,
  REGENERATE_DOCS_TITLE,
} from './docsActionHost';
export type {
  DocsActionDocument,
  DocsActionHost,
  DocsCodeAction,
  DocsCodeActionContext,
  DocsCodeActionHandler,
  DocsCommandArgs,
} from './docsActionHost';
export type {
  DocsFeature,
  DocsFeatureRuntime,
  RegisterDocsFeatureOptions,
} from './actions';
