# Parser3 APUS for VS Code

Extension ID: `unhandled-exception.parser3-apus-code` (language id `parser3`,
scope `source.parser3`). It replaces the legacy `parser3-code` extension.

## Installing

Install the `.vsix` from the GitHub Release (`code-vX.Y.Z`) via **Extensions →
… → Install from VSIX…**. The extension activates only when a Parser3 document
is opened (`onLanguage:parser3`) and starts one language server per window.

The bundled language server runs inside VS Code's built-in Node
(`process.execPath` with `ELECTRON_RUN_AS_NODE=1`), so no system Node.js is
required. For another editor or a system installation, publish/use the
standalone `parser3-apus-lsp` tarball from the release.

### Migrating from `parser3-code`

There is no automatic migration. Please **uninstall `parser3-code`** to avoid
duplicate language features. The new extension shows a one-time, non-blocking
warning when it detects the old extension, with a button to open the Extensions
view; it never removes it automatically and does not depend on it.

## Features

- Language `parser3` for `.p` and `.pt` (`.html` is not captured by default).
- TextMate highlighting for Parser3 plus embedded HTML/CSS/JS, with Parser3
  insertions highlighted in tags, attributes, HTML comments, `<script>` and
  `<style>` — works without the language server and without the catalog/SQL.
- Standard VS Code line comments using `lineComment: { "comment": "#",
  "noIndent": true }`; `blockComment` is not declared. Toggle Line Comment puts
  `#` in column 1 on every selected line; blocks are commented line by line.
  Inline `#` comments are manual. `^rem{...}` is a call to `MAIN:rem`: its body
  is still parsed and validated, but semantically styled as `comment`.
- Comment-aware indentation: `Cmd+]`/`Cmd+[` (macOS) and `Ctrl+]`/`Ctrl+[`
  (Windows/Linux) keep `#` in column 1 and adjust indentation after `# ` on
  comment lines, while normal lines use standard indentation. Disable it with
  `parser3-apus.indent.commentAware` (default `true`); `Tab`/`Shift+Tab` are not
  overridden.
- LSP semantic tokens (standard LSP types only, no custom theme): catalog
  classes/methods (`class`/`method`, `declaration`, `static`, `defaultLibrary`),
  parameters, variables, properties, directives `@CLASS`/`@USE`/`@BASE`/
  `@OPTIONS`, path strings for `@USE`/`^use`, and SQL context tokens
  (`keyword`, `string`, `number`, `comment`, `operator`). Base lexemes already
  colored by TextMate (ordinary comments, strings, numbers, operators) are not
  duplicated.
- Navigation v1: definition/references for classes (`^Class:…`, `@BASE`),
  methods (`^Class:method`, `^Class::method`, `^var.method` with limited local
  type tracking), `@USE`/`^use` literal paths and `^include` (ordinary call to a
  project `@include`). Builtin/`apus/*`/catalog symbols have no definition;
  references find workspace usages.
- SQL contexts from the catalog: builtin `parser3.builtin.sql`,
  `parser-ru.sql-library`, `pf2.sql-connection`, `pf2.sql-orm-options`, plus
  optional custom `user`/`project` layers and a conservative heuristic enabled
  by default (disable in the catalog with `settings.sql.heuristic.enabled:
  false`). Nested Parser3 expressions inside SQL bodies keep their Parser3
  tokens; branches of nested `^if`/`^for`/`^switch` are Parser3 holes and are
  not SQL-tokenized in v1; PL/SQL and T-SQL are not parsed.

## Settings

| Setting | Default | Description |
|---|---|---|
| `parser3-apus.server.enabled` | `true` | Start the language server. When `false`, basic highlighting and commenting still work. |
| `parser3-apus.server.path` | `null` | Path to a standalone `parser3-apus-lsp` executable; when unset, the bundled server runs via VS Code's built-in Node. |
| `parser3-apus.trace.server` | `off` | LSP trace level: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Toggle comment-aware indent/outdent. |

SQL settings and catalog data are not stored in VS Code settings. They live in
the portable catalog files:

- user layer: `<config dir>/parser3-apus/catalog.json` (Windows:
  `%APPDATA%\parser3-apus\catalog.json`, Unix: `~/.config/parser3-apus/catalog.json`,
  override with `PARSER3_APUS_CONFIG_DIR`);
- project layer: `<workspace folder>/.parser3-apus/catalog.json`.

Catalog sections: `classes`, `sqlRules`, `settings.sql` (`defaultDialect`,
`heuristic.enabled`, `include`, `exclude`) and `project` (`documentRoot`,
`classPathRoots`, `include`, `exclude`). Invalid layers are rejected whole with
file + JSON Pointer errors; the server keeps the last valid snapshot and
reloads without reparsing CST.

## Commands and output

- **Parser3 APUS: Restart Language Server** (`parser3-apus.restartServer`)
- **Parser3 APUS: Validate Catalog** (`parser3-apus.validateCatalog`)
- Output channel: **Parser3 APUS**.

## Limitations

- No variable navigation, hover, completion or unresolved-reference diagnostics
  in v1.
- Dynamic paths/names/receivers, `^process`/`^eval` code and runtime
  `^CLASS_PATH.append` mutations are not resolved and produce no false jumps or
  diagnostics.
- Multi-root workspace: each folder is a separate project, one server per
  window.
- TextMate does not know the catalog or SQL; semantic tokens require the
  language server.

## Building, packaging and releasing

See `../../../README.md` for local commands. Versions of the extension and server
move in lockstep on the independent `code-vX.Y.Z` SemVer line (starting at
`0.1.0`; Apus core `vX.Y.Z` releases remain source-only). Pushing a `code-vX.Y.Z`
tag runs the release workflow which builds the `.vsix` (`@vscode/vsce`) and
`parser3-apus-lsp-X.Y.Z.tgz` (`npm pack`) and attaches them to the GitHub
Release. Release notes live in `CHANGELOG.md`.

Marketplace/Open VSX/npm publication is not automated in v1. For manual
publication, log in to the respective registry and publish the built artifacts
manually (`vsce publish --packagePath …` / `npm publish parser3-apus-lsp-*.tgz`);
never commit tokens or credentials.
