# parser3-apus-lsp

Portable Parser3 APUS language server over stdio. It has no dependency on the
VS Code API or on a system VS Code installation.

## Requirements

Node.js active LTS (>= 20; see `engines` in `package.json`).

## Usage

```sh
parser3-apus-lsp                 # same as --stdio
parser3-apus-lsp --stdio         # LSP over stdio
parser3-apus-lsp --version       # print package version
parser3-apus-lsp validate-catalog [--workspace <dir>]
```

`validate-catalog` prints a text report (errors include the file and JSON
Pointer) and exits non-zero when a layer is invalid. The bundled catalog asset,
`@parser3-apus/parser` and `@parser3-apus/catalog` are compiled into a single
self-contained JS bundle in `dist/parser3-apus-lsp.js`; builtin catalog data is
in `dist/builtin.json`.

Capabilities: incremental document sync, definition, references and
`semanticTokens/full` with the standard LSP legend. Multi-root workspaces are
supported (`workspaceFolders` and `didChangeWorkspaceFolders`); every workspace
folder is an independent project.

## Catalog files

- user layer: `<config dir>/parser3-apus/catalog.json` (Windows
  `%APPDATA%\parser3-apus\catalog.json`, Unix `~/.config/parser3-apus/catalog.json`,
  override with `PARSER3_APUS_CONFIG_DIR`);
- project layer: `<workspace>/.parser3-apus/catalog.json`.

Layers merge as `builtin < user < project`. Invalid layers are rejected with
file + JSON Pointer diagnostics; the server keeps the last valid snapshot and
reloads on file changes without reparsing CST.

## Packaging and release

`npm pack` produces `parser3-apus-lsp-X.Y.Z.tgz` with the bundle and `bin`
entry `parser3-apus-lsp`. Versioning is lockstep with the VS Code extension on
the independent `code-vX.Y.Z` line. Releases are GitHub Releases only in v1;
manual npm publication can be done later with `npm publish parser3-apus-lsp-X.Y.Z.tgz`.
