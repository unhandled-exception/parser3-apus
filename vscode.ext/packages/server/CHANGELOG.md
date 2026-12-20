# Changelog — parser3-apus-lsp

Версии идут синхронно с расширением `parser3-apus-code` для VS Code по
независимой линии тегов `code-vX.Y.Z`.

## [Unreleased]

### Добавлено

- Слой диагностик `publishDiagnostics` и шесть правил: `undefined-local`,
  `implicit-self-field`, `missing-locals`, `option-key`,
  `untainted-json-html` и `call-vs-construct`; настройки правил
  (`off`/`warning`/`information`) через `initializationOptions` и
  `workspace/didChangeConfiguration`.

## [0.1.0] - 2026-12-16

### Добавлено

- Первый переносимый языковой сервер по stdio с поддержкой multi-root
  workspace, инкрементальной синхронизации документов, навигации
  definition/references, семантических токенов, runtime каталога и
  SQL-контекстов.
- Монолитные semantic-токены: заголовок вызова `^...` одним `method`,
  управляющие и встроенные вызовы `^if`/`^eval` как `keyword`, объявление
  метода `@method` одним токеном.
- CLI-команды `--stdio`, `--version` и `validate-catalog [--workspace <dir>]`.
- Единый self-contained esbuild-бандл и встроенный ассет builtin-каталога.
