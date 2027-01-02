# ADR 0027: канонические пути и presentation URI в VS Code extension

## Контекст

Клиент может открыть workspace через symlink или другой алиас пути. Сервер
канонизирует пути через `realpathSync` и использует канонический путь как
внутренний ключ индекса, анализа и дедупликации. Раньше сервер возвращал
канонические URI в ответах LSP и публиковал под ними диагностики, поэтому
symlink-вкладка получала второй редактор или чужие URI, а `workspaceScan` и
`publishedDiagnostics` смешивали два пространства URI.

## Решение

- **canonical path** остаётся внутренним ключом `ProjectIndex`,
  `WorkspaceManager`, watcher'ов и дедупликации. Для отсутствующего файла
  `canonicalPath`/`canonicalUriPath` берут `realpath` глубочайшего
  существующего предка и добавляют оставшиеся сегменты, поэтому новый файл под
  symlink-корнем сохраняет идентичность до и после сохранения.
- **presentation (client) URI** строит `ClientUriMapper` в
  `vscode.ext/packages/server/src/client-uris.ts`; владелец состояния —
  `server.ts`. Маппер работает только с инжектированными `PathCodec` и
  `FileUrlCodec`, не импортирует `fs` и не вызывает `realpathSync`. Ответы
  запросов, `WorkspaceEdit`, команды code actions/refactor, document links,
  результаты и публикации `lintWorkspace`/`lintFile` и диагностики проходят
  через маппер; локальные диагностики открытых/внешних/`untitled:` файлов
  публикуются под собственным URI запроса без маппинга.
- Для файла внутри зарегистрированного client workspace root побеждает
  клиентский корень, даже если открыта canonical-вкладка. Для внешнего файла
  выбирается canonical URI при открытой canonical-вкладке, иначе самый
  недавний по `noteOpen`/`noteChange` алиас. `request-self` возвращает URI
  запроса для файла запроса; вторичные вкладки не получают дублирующие
  project-wide правки. Внутренние symlink-файлы используют canonical-идентичность
  цели.
- Состояние маппера обновляется синхронно в `initialize`,
  `workspace/didChangeWorkspaceFolders`, `didOpen`, `didChange` и `didClose`;
  миграция presentation-ключей и overlay/диагностик выполняется FIFO-очередью
  состояния.
- `publishedDiagnostics` хранит последние нормальные снимки по presentation
  URI. `workspaceScan` хранит закрытые файлы по canonical path с primary
  presentation URI, `lastWorkspaceScan` — disk-диагностики без URI,
  `suspended` — снятую при открытии запись. Очистка всегда удаляет
  scan-структуры, а `preserveUris` подавляет только отправку `[]`/удаление
  снимка в `publishedDiagnostics`.
- Сервер использует единую FIFO-очередь `stateQueue` для мутаций состояния и
  lint-операций, parse-only `DocumentManager` без собственного debounce и
  server-owned FSM `pendingPublish` со снимками буферов открытых алиасов.
  Запросы с открытым буфером используют fresh-file seam и не ждут
  `workspaceBusy`; запросы без live-буфера при грязных метаданных ставят
  refresh-задачу и ждут её.

## Эпик-исключение #786

Сабтикеты эпика #786 разрабатываются по отдельным PR в долгоживущую ветку
`feature/786-vscode-epic`, а не в `apus-dev`: база ревью и baseline — эта
ветка (`merge-base feature/786-vscode-epic HEAD`), PR в эпик не запускает
`ci.yml` и `platforms.yml`. Финальный PR `feature/786-vscode-epic` в
`apus-dev` запускает полный CI и платформенный stage и выполняется по явной
команде владельца. Для замеров сабтикета baseline — зафиксированный commit
ветки эпика на момент планирования или PR (для #806 — `8dd050cb4`).

## Ограничения

Текстовые поля `Файл: <path>` в hover показывают canonical path и в маппинг
URI не входят. Канонизация на стороне extension/LSP-middleware не
выполняется. Независимая проектная модель для нескольких symlink-алиасов
одного canonical-файла не вводится; overlay остаётся canonical.
