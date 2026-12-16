# Changelog — parser3-apus-code

All notable changes to the Parser3 APUS VS Code extension. Versions are kept in
lockstep with `parser3-apus-lsp` on the `code-vX.Y.Z` tag line.

## [0.1.0] - 2026-12-16

### Added

- Initial `parser3-apus-code` extension (`unhandled-exception.parser3-apus-code`)
  replacing the legacy `parser3-code` extension, with a one-time warning when the
  old extension is installed.
- Language `parser3` for `.p`/`.pt`, TextMate grammar with HTML/CSS/JS
  embedding and Parser3 insertions, `lineComment: { "comment": "#", "noIndent":
  true }`, no `blockComment`.
- Comment-aware indent/outdent commands with `parser3-apus.indent.commentAware`.
- Bundled portable language server (`parser3-apus-lsp`) with definition,
  references, semantic tokens, catalog/SQL layers, `Restart Language Server` and
  `Validate Catalog` commands.
