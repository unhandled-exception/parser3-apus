# Монорепозиторий parser3-apus-code

Изолированный TypeScript-монорепозиторий редакторского инструментария Parser3
APUS. Он живёт в `vscode.ext/` вне дерева upstream `parser3/`: изменения здесь
не затрагивают upstream-патч и не запускают сборку C++.

Пользовательская документация расширения — в [`README.md`](README.md), история
изменений — в [`CHANGELOG.md`](CHANGELOG.md).

Лицензия — MIT (`LICENSE.md`). Скрипт `npm run notices:generate`
генерирует уведомления о сторонних зависимостях в `THIRD_PARTY_NOTICES.md`
пакетов `extension` и `server`; `npm run notices:drift` проверяет, что файлы не
разошлись с бандлами.

## Пакеты

| Пакет | Имя | Назначение |
|---|---|---|
| `packages/parser` | `@parser3-apus/parser` (private) | Рукописный потоковый лексер/парсер Parser3 с lossless CST, восстановлением после ошибок и слоем символов/ссылок. |
| `packages/catalog` | `@parser3-apus/catalog` (private) | JSON Schema каталога v1, детерминированный генератор builtin, слияние слоёв, валидация и watcher каталога. |
| `packages/server` | `parser3-apus-lsp` | Переносимый языковой сервер по stdio: навигация, семантические токены, SQL-контексты и CLI `validate-catalog`. |
| `packages/extension` | `parser3-apus-code` (`unhandled-exception.parser3-apus-code`) | Расширение VS Code: вклад языка, TextMate-грамматика, language configuration, comment-aware отступы и LSP-клиент. |

## Локальная разработка

Требования: Node.js активной LTS-линии (>= 20; разработка идёт на Node 22/26),
npm и Docker для интеграционных тестов.

```sh
cd vscode.ext
npm ci
npm run build
npm run check             # build + typecheck + verify bundle + Vitest + catalog и third-party notices drift-check
npm run test:integration  # Docker + xvfb + закреплённый VS Code
npm run test:all          # check + integration + упаковка и проверка VSIX
```

Для изменений, затрагивающих `core`/`catalog`, полный локальный прогон такой:

```sh
./apus test all
cd vscode.ext && npm run test:all
```

`./apus test` по-прежнему работает только с core; отдельного селектора `vscode`
нет.

Отдельные скрипты:

- `npm run benchmark:workspace` — замерить индексацию, суффиксный поиск,
  локальные запросы, open/edit/close документа, watcher-sync и `reloadAsync`
  на синтетическом workspace (после `npm run build`; число файлов задаётся
  `BENCH_FILES`, `BENCH_IGNORED`, `BENCH_SUFFIX_QUERIES`);
- `npm run catalog:generate` — перегенерировать
  `packages/catalog/src/builtin.json`:
  структура берётся из `../parser3/src/classes/*.C` и `../parser3/src/types/*.h`,
  сигнатуры, описания и опции — из `../parser3/operators.txt`,
  `../docs/operators_additions.txt` и `../docs/apus_operators.txt`;
  запасная сигнатура — из комментариев `// ^...` над `add_native_method`.
- `npm run catalog:drift` — упасть, если закоммиченный builtin-снимок
  расходится с C++-регистрациями и документацией.
- `npm run catalog:validate -- --workspace <dir>` — проверить
  пользовательский/проектные слои каталога.
- `npm run notices:generate` — перегенерировать `THIRD_PARTY_NOTICES.md` в
  `packages/extension` и `packages/server` по фактическим esbuild-бандлам.
- `npm run notices:drift` — упасть, если закоммиченные
  `THIRD_PARTY_NOTICES.md` разошлись с бандлами.
- `npm run verify:bundle` — проверить, что `packages/extension/dist/extension.js`
  остаётся самодостаточным esbuild-бандлом после typecheck (запускается в
  `check` и перед упаковкой VSIX).
- `npm run package:vsix` — собрать `.vsix` расширения в `dist-artifacts/`;
  в VSIX попадают корневые `README.md` и `CHANGELOG.md`, а не технический
  README пакета.
- `npm run package:check` — упаковать VSIX и проверить его состав и совпадение
  упакованных `README.md`/`CHANGELOG.md` с корневыми файлами.

## Оформление PR

Для сабтикетов эпика #786 PR открывается в `feature/786-vscode-epic` из
ветки `feature/<iid>-<slug>`, созданной от неё; база `code-review` и
benchmark — эта ветка, CI и platforms запускает только финальный PR эпика в
`apus-dev` (ADR 0027).

PR в `apus-dev` открывается из ветки `feature/<iid>-<slug>` по шаблону
[`.github/PULL_REQUEST_TEMPLATE.md`](../.github/PULL_REQUEST_TEMPLATE.md).
Сообщения коммитов заканчиваются ссылкой `(#<iid>)`; заголовок PR принято завершать той же ссылкой.

В теле PR указывают разделы:

- `## Что сделано` — изменения и их причина;
- `## Замеры benchmark:lsp` — для изменений горячих путей расширения;
- `## Как проверено` — выполненные проверки и чекбоксы шаблона.

Замеры `benchmark:lsp` оформляются таблицей, а не списком или связным
текстом. Перед таблицей указывают окружение; замеры «до» и «после» снимают
на одной машине, одном Node.js и с одинаковым `BENCH_REPEATS`. В таблицу
включают метрики изменённого пути и ключевые фоновые метрики; если
исправление меняет результат запроса, рядом с временем указывают результат
(например, число ссылок):

```text
Окружение: macOS arm64, Node v26.15.1, `BENCH_REPEATS=3`, синтетический workspace (152 файла), `npm run benchmark:lsp`.

| Метрика | До (`apus-dev`) | После |
| --- | ---: | ---: |
| LSP `documentLink` сразу после удаления `@OPTIONS locals` | 10,7 мс; links=0 | 102,1 мс; links=2 |
```

Чекбоксы шаблона отмечают только для выполненных шагов; неприменимые шаги
оставляют с пояснением в тексте.

## Версии и локальная упаковка

Пять пакетов (`root`, `extension`, `server`, `parser`, `catalog`) и
`package-lock.json` меняются синхронно. На `apus-dev` манифесты держат
dev-базу `0.9.0-dev`; локальный `npm run package:vsix` вычисляет версию
`0.9.0-dev.YYYYMMDDHHMM.g<shortsha>[.dirty]` по UTC и подставляет её только в
собранные артефакты: VSIX manifest и встроенный сервер. Отслеживаемые файлы не
меняются. Суффикс `.dirty` появляется при незакоммиченных изменениях в
`vscode.ext/`. Чистая релизная версия `X.Y.Z` остаётся без dev-суффикса.
Правила релиза описаны в
[`docs/adr/0017-code-and-skills-versioning.md`](../docs/adr/0017-code-and-skills-versioning.md)
и [`docs/agents/release.md`](../docs/agents/release.md). Отдельный tarball
сервера `parser3-apus-lsp` не публикуется: сервер входит в VSIX.

## Фикстуры

Общий корпус фикстур для parser-, TextMate- и semantic-тестов:
`fixtures/parser/**`, `fixtures/sql/**` (30+ SQL-контекстных случаев),
`fixtures/navigation/**` (F1–F10 из includes-project и трекинг типов),
`fixtures/highlight/**` и `fixtures/integration-workspace/**`.

## Язык документации

Пользовательская документация репозитория и комментарии/JSDoc в коде ведутся
на русском. Исключения:

- `README.md` — двуязычный фасад для Marketplace: полный русский блок,
  разделитель `---`, полный английский перевод. Русский текст — источник истины,
  английский — его перевод; технические `DEVELOPMENT.md` и README пакетов
  ведутся на русском;
- имена и идентификаторы, настройки и команды, `package.json` metadata/UI
  strings, error/log-сообщения, сгенерированный каталог и мета-документы
  агентов (`AGENTS.md`, `docs/agents/*`, кроме `docs-style.md`) остаются на
  английском;
- `LICENSE.md` — на английском.

Полное правило — в [`AGENTS.md`](../AGENTS.md) и
[`docs/agents/docs-style.md`](../docs/agents/docs-style.md).

## CI

В `.github/workflows/ci.yml` лёгкий job `changes` вычисляет области `core`,
`skills`, `vscode` и `catalog` через `git diff --name-only`; изменения workflow
включают все области. Core-job'ы запускаются только при `core`, `skills-check`
(версия, манифесты, changelog и symlink'и скиллов) — при `skills`,
`vscode-check` и `vscode-integration` — при `vscode`, `catalog-drift` — при
`catalog`. Агрегатор `ci` запускается всегда и остаётся единственным required
status check: он падает при failed/cancelled job и считает skipped успешным,
включая docs-only изменения.
