# Performance practices for the VS Code extension and LSP

This document defines how changes in `vscode.ext/` keep the extension and the embedded language server fast on large PF2 workspaces (for example `aquila2-git + pf2`). It applies to the extension host code, the LSP server, the Parser3 parser and the project index.

Hot paths are diagnostics, `textDocument/codeAction`, hover, navigation, `textDocument/documentLink`, rename, semantic tokens, workspace indexing, metadata updates, `publishDiagnostics`, and anything called from those paths.

## Before changing a hot path

1. Run the existing benchmark on the unchanged code and keep the numbers as the baseline:
   ```sh
   cd vscode.ext
   npm run benchmark:lsp
   ```
   For a real workspace, pass its roots and, if needed, the target file:
   ```sh
   BENCH_ROOTS="/path/to/aquila2-git,/path/to/pf2" \
   BENCH_TARGET="/path/to/aquila2-git/app/models/profile/auth.p" \
   npm run benchmark:lsp
   ```
2. Use the same machine, Node version and repeats for the before/after runs. Record the numbers in the PR description as a Markdown table with columns `Метрика | До (apus-dev) | После`, preceded by the environment line; include the changed path's metrics and result counts when the fix changes the result. Do not replace the table with bullet lists or prose; the extension PR format is in `vscode.ext/DEVELOPMENT.md`.
3. If the change adds a new algorithmic path, add its metric to `vscode.ext/scripts/benchmark-lsp.mjs` and to the synthetic fixture before optimizing it.

A PR that changes a hot path without before/after numbers is not ready for review.

### Эпик-исключение #786

Для сабтикетов эпика #786 baseline снимается на фиксированном commit ветки
`feature/786-vscode-epic`, указанном в тикете/PR (для #806 — `8dd050cb4`), а
не на `apus-dev`: PR сабтикета не запускает CI и платформенный stage, их
прогоняет финальный PR эпика в `apus-dev`. `benchmark:lsp` поддерживает
`BENCH_DIST_ROOT` — корень старого checkout `vscode.ext` со всеми
`packages/*/dist` (включая `packages/server/dist/parser3-apus-lsp.js`); один и
тот же скрипт запускается против старого и нового `dist`, а при отсутствии
`client-uris.js` используется identity-адаптер.

## Cost rules

Keep per-request work proportional to the changed file or diagnostic, not to the whole file, project or workspace:

- Do not call `path.resolve`, `path.relative`, `.gitignore` matching, parsing or regex compilation inside loops over files, ORM fields, options or symbols. Compute path/ignore results and compiled regexes once and cache them.
- Do not run a full project scan or a full metadata rebuild on a document edit when the edit only changes a method body, comment or ORM description. Determine the affected metadata and update only the changed file and its dependants.
- Do not call full-file `collectDiagnostics()` or build `VariableIndex` inside `textDocument/codeAction` when the client already supplied the diagnostic. Add semantic actions only when they are actually needed; do not block a diagnostic quick fix on semantic work.
- Keep local and project diagnostics separate. A local pass must not execute project rules and must not publish an incomplete diagnostic set.
- Publish diagnostics once per text version. Compare with the last published set and do not republish unchanged documents.
- Cache dynamic regular expressions by pattern and use character-code checks for single-character classes in the parser and SQL scanners. Do not share stateful `g`/`y` regular expressions without resetting `lastIndex`.
- Do not clear whole-project caches on every edit. Invalidate only the file, class or rule metadata that changed.
- Parallelise or move work to workers/WASM only after profiling shows that the remaining time is in independent CPU work that scales with cores. Do not use parallelism to hide repeated algorithmic work.

## Caches and invalidation

Every cache introduced in `vscode.ext/` has one owner, an explicit invalidation key and a test that exercises invalidation. State the owner and invalidation trigger in the PR.

Typical triggers are: opening or closing a document, editing a file, changing a class/field/mixin/ORM declaration, changing `.gitignore`, changing a catalog snapshot or `auto.p`/`CLASS_PATH`, and workspace reload. A cache whose invalidation depends on another cache must expose that dependency through the same metadata generation or invalidation helper.

## Deterministic guards instead of timing thresholds

Do not put absolute millisecond thresholds in CI: they flake across machines and remote environments. Tests must verify that the expensive work does not happen, using spies and counters:

- `codeAction` with a diagnostic from `context.diagnostics` does not call full `collectDiagnostics()` or `buildVariableIndex`;
- a method-body edit does not increase `metadataRebuilds`;
- `getFiles()`/`getOrmFieldDeclarations()` do not rescan the project on repeated calls;
- one text version produces one `publishDiagnostics` publication, and unchanged documents are not republished;
- incremental metadata results match a full rebuild for diagnostics, hover, definition, references and rename on fixtures with ORM, mixins, fields, multiple projects and config changes.

The representative synthetic fixture from `benchmark:lsp` belongs in tests as well: many files, more than 2000 ORM fields, many options and diagnostics. Small fixtures hide quadratic work and are not enough for a hot-path test.

## Review checklist

- [ ] Baseline and after numbers from `benchmark:lsp` are in the PR description as a table.
- [ ] No repeated I/O, path normalisation, regex compilation or full project scan inside a request/edit loop.
- [ ] New or changed caches have an owner, invalidation trigger and invalidation test.
- [ ] Deterministic counter/spy tests cover the new hot path.
- [ ] Parser, catalog or symbol-rule changes have a representative fixture in tests.
- [ ] The PR states whether a structural edit rebuilds only the affected project and why.
