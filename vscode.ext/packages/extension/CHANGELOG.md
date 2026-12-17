# Changelog — parser3-apus-code

Все заметные изменения расширения Parser3 APUS для VS Code. Версии идут
синхронно с `parser3-apus-lsp` по линии тегов `code-vX.Y.Z`.

## [0.1.0] - 2026-12-16

### Добавлено

- Первое расширение `parser3-apus-code` (`unhandled-exception.parser3-apus-code`)
  как самостоятельное расширение для Parser3 в VS Code; при установленном
  `parser3-code` показывается однократное предупреждение о возможном
  дублировании возможностей.
- Язык `parser3` для `.p`/`.pt`, TextMate-грамматика со встраиванием
  HTML/CSS/JS и вставками Parser3, `lineComment: { "comment": "#", "noIndent":
  true }`, без `blockComment`.
- Команды comment-aware indent/outdent с настройкой
  `parser3-apus.indent.commentAware`.
- Встроенный переносимый языковой сервер (`parser3-apus-lsp`) с definition,
  references, семантическими токенами, слоями каталога/SQL, командами
  `Restart Language Server` и `Validate Catalog`.
