# Changelog — parser3-apus-lsp

Versions are kept in lockstep with the `parser3-apus-code` VS Code extension on
the independent `code-vX.Y.Z` tag line.

## [0.1.0] - 2026-12-16

### Added

- Initial portable stdio language server with multi-root workspace support,
  incremental document sync, definition/references navigation, semantic tokens,
  catalog runtime and SQL contexts.
- CLI commands `--stdio`, `--version` and `validate-catalog [--workspace <dir>]`.
- Single self-contained esbuild bundle and bundled builtin catalog asset.
