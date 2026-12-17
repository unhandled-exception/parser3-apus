# Монорепозиторий parser3-apus-code

Изолированный TypeScript-монорепозиторий редакторского инструментария Parser3
APUS. Он живёт в `vscode.ext/` вне дерева upstream `parser3/`, поэтому
изменения здесь не затрагивают upstream-патч и не запускают сборку C++.
Лицензия — MIT (`LICENSE.md`); уведомления о сторонних зависимостях
генерируются скриптом `npm run notices:generate` в `THIRD_PARTY_NOTICES.md`
пакетов `extension` и `server`, проверка дрейфа — `npm run notices:drift`.

## Пакеты

| Пакет | Имя | Назначение |
|---|---|---|
| `packages/parser` | `@parser3-apus/parser` (private) | Рукописный потоковый лексер/парсер Parser3 с lossless CST, восстановлением после ошибок и слоем символов/ссылок. |
| `packages/catalog` | `@parser3-apus/catalog` (private) | JSON Schema каталога v1, детерминированный генератор builtin, слияние слоёв, валидация и watcher каталога. |
| `packages/server` | `parser3-apus-lsp` | Переносимый языковой сервер по stdio: навигация, семантические токены, SQL-контексты и CLI `validate-catalog`. |
| `packages/extension` | `parser3-apus-code` (`unhandled-exception.parser3-apus-code`) | Расширение VS Code: вклад языка, TextMate-грамматика, language configuration, comment-aware отступы и LSP-клиент. |

## Локальная разработка

Требования: Node.js активной LTS-линии (>= 20, разработка идёт на Node 22/26),
npm и Docker для интеграционных тестов.

```sh
cd vscode.ext
npm ci
npm run build
npm run check             # build + typecheck + verify bundle + Vitest + catalog и third-party notices drift-check
npm run test:integration  # Docker + xvfb + закреплённый VS Code
npm run test:all          # check + integration + упаковка и smoke-проверка VSIX/tgz
```

Полный локальный прогон для изменений, затрагивающих `core`/`catalog`:

```sh
./apus test all
cd vscode.ext && npm run test:all
```

Селектор `./apus test` остаётся ориентированным на core; отдельного селектора
`vscode` нет.

Отдельные скрипты:

- `npm run catalog:generate` — перегенерировать
  `packages/catalog/src/builtin.json` из `../parser3/src/classes/*.C` (и
  `op.C` для `MAIN`).
- `npm run catalog:drift` — упасть, если закоммиченный builtin-снимок
  расходится с регистрациями в C++.
- `npm run catalog:validate -- --workspace <dir>` — проверить
  пользовательский/проектные слои каталога.
- `npm run notices:generate` — перегенерировать `THIRD_PARTY_NOTICES.md` в
  `packages/extension` и `packages/server` по фактическим esbuild-бандлам.
- `npm run notices:drift` — упасть, если закоммиченные
  `THIRD_PARTY_NOTICES.md` разошлись с бандлами.
- `npm run verify:bundle` — проверить, что `packages/extension/dist/extension.js`
  остаётся самодостаточным esbuild-бандлом после typecheck (запускается в
  `check` и перед упаковкой VSIX).
- `npm run package:vsix` / `npm run package:server` — собрать `.vsix` и `.tgz`
  отдельного сервера в `dist-artifacts/`.

## Фикстуры

Общий корпус фикстур для parser-, TextMate- и semantic-тестов:
`fixtures/parser/**`, `fixtures/sql/**` (30+ SQL-контекстных случаев),
`fixtures/navigation/**` (F1–F10 из includes-project и трекинг типов),
`fixtures/highlight/**` и `fixtures/integration-workspace/**`.

## Язык документации

Пользовательская документация репозитория и комментарии/JSDoc в коде ведутся
на русском. Исключения: `packages/extension/README.md` — гибридный (полный
English-блок, разделитель `---`, полный Russian-блок) как фасад для
Marketplace; имена/идентификаторы, настройки/команды, `package.json`
metadata/UI strings, error/log-сообщения, сгенерированный каталог и
мета-документы агентов (`AGENTS.md`, часть `docs/agents/*`) остаются на
английском; `LICENSE.md` — на английском. Полное правило — в
[`AGENTS.md`](../AGENTS.md).

## CI

В `.github/workflows/ci.yml` есть лёгкий job `changes`, вычисляющий области
`core`, `vscode` и `catalog` через `git diff --name-only`; изменения workflow
включают все области. Core-job'ы запускаются только при `core`; `vscode-check`
и `vscode-integration` — при `vscode`; `catalog-drift` — при `catalog`.
Всегда запускаемый агрегатор `ci` — единственный required status check: он
падает при failed/cancelled job и считает skipped успешным (включая
docs-only изменения).
