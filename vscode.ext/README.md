# parser3-apus-code monorepo

Isolated TypeScript monorepo for the Parser3 APUS editor tooling. It lives in
`vscode.ext/` outside the upstream `parser3/` tree, so changes here never touch
the upstream patch and never trigger C++ builds.

## Packages

| Package | Name | Purpose |
|---|---|---|
| `packages/parser` | `@parser3-apus/parser` (private) | Hand-written streaming Parser3 lexer/parser with lossless CST, error recovery and a symbol/reference layer. |
| `packages/catalog` | `@parser3-apus/catalog` (private) | Versioned catalog schema v1, deterministic builtin generator, layer merging, validation and catalog watcher. |
| `packages/server` | `parser3-apus-lsp` | Portable stdio language server: navigation, semantic tokens, SQL contexts and `validate-catalog` CLI. |
| `packages/extension` | `parser3-apus-code` (`unhandled-exception.parser3-apus-code`) | VS Code extension: language contribution, TextMate grammar, language configuration, comment-aware indentation and LSP client. |

## Local development

Requirements: Node.js active LTS (>= 20, development uses Node 22/26), npm and
Docker for integration tests.

```sh
cd vscode.ext
npm ci
npm run build
npm run check             # tsc + Vitest unit/fixture/grammar + catalog drift-check
npm run test:integration  # Docker + xvfb + pinned VS Code integration tests
npm run test:all          # check + integration + VSIX/tgz packaging and smoke checks
```

A full local run for changes touching `core`/`catalog` is:

```sh
./apus test all
cd vscode.ext && npm run test:all
```

The `./apus test` selector stays core-oriented; there is no `vscode` selector.

Individual scripts:

- `npm run catalog:generate` — regenerate `packages/catalog/src/builtin.json`
  from `../parser3/src/classes/*.C` (and `op.C` for `MAIN`).
- `npm run catalog:drift` — fail if the committed builtin snapshot differs from
  the C++ registrations.
- `npm run catalog:validate -- --workspace <dir>` — validate user/project
  catalog layers.
- `npm run package:vsix` / `npm run package:server` — build `.vsix` and the
  standalone server `.tgz` into `dist-artifacts/`.

## Fixtures

Shared fixture corpus used by parser, TextMate and semantic tests:
`fixtures/parser/**`, `fixtures/sql/**` (30+ SQL context cases), `fixtures/navigation/**`
(includes-project F1–F10 and type tracking), `fixtures/highlight/**` and
`fixtures/integration-workspace/**`.

## CI

`.github/workflows/ci.yml` has a lightweight `changes` job that computes the
`core`, `vscode` and `catalog` areas with `git diff --name-only`; workflow
changes enable all areas. Core jobs run only for `core`; `vscode-check` and
`vscode-integration` for `vscode`; `catalog-drift` for `catalog`. The always
running `ci` aggregator is the single required status check: it fails on any
failed/cancelled job and treats skipped jobs as success (including docs-only
changes).
