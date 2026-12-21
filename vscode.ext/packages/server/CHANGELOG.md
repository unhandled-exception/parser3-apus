# Changelog — parser3-apus-lsp

Версии идут синхронно с расширением `parser3-apus-code` для VS Code по
независимой линии тегов `code-vX.Y.Z`.

## [Unreleased]

### Исправлено

- Убраны повторные синхронные обходы дерева workspace в `findFilesBySuffix`:
  уникальные суффиксы игнорируемых файлов ищутся по индексу, построенному один
  раз при индексации.
- Индексация, `reload` и обновление открытых документов стали кооперативными
  и периодически отдают управление циклу событий, чтобы обрабатывать
  `shutdown`/`exit` и отмену.

### Добавлено

- Фильтрация по `.gitignore` в индексации и проверках через
  `project.useGitignore` (по умолчанию `true`); игнорируемый открытый файл не
  получает автоматических диагностик, `parser3-apus/lintFile` проверяет его
  явно, явные ссылки разрешаются.
- Запрос `parser3-apus/lintWorkspace` для проверки всех `.p`/`.pt` файлов
  workspace теми же правилами и настройками, с публикацией `publishDiagnostics`
  для закрытых файлов, атомарной отменой и сводкой в ответе.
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
