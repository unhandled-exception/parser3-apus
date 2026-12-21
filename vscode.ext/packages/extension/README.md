# parser3-apus-code: техническое описание пакета

Пакет `parser3-apus-code` (`unhandled-exception.parser3-apus-code`) — расширение
VS Code для Parser3. Пользовательская документация расширения лежит в
[`../../README.md`](../../README.md), история изменений — в
[`../../CHANGELOG.md`](../../CHANGELOG.md), команды монорепозитория и правила
релиза — в [`../../DEVELOPMENT.md`](../../DEVELOPMENT.md).

## Состав

- `package.json` — манифест расширения: язык `parser3`, грамматика, semantic
  token scopes, настройки, команды и список файлов VSIX.
- `syntaxes/parser3.json` и `language-configuration.json` — грамматика
  подсветки Parser3 со встраиванием HTML/CSS/JS и конфигурация языка.
- `src/extension.ts` — активация расширения и регистрация команд.
- `src/clientLifecycle.ts` — жизненный цикл одного `LanguageClient` на окно.
- `src/serverRuntime.ts` — запуск встроенного языкового сервера через
  `process.execPath` с `ELECTRON_RUN_AS_NODE=1` или внешнего исполняемого файла
  из настройки `parser3-apus.server.path`.
- `src/configChanges.ts` — передача изменённых настроек серверу.
- `src/indent.ts` — comment-aware indent/outdent.
- `src/workspaceLint.ts` — выполнение команд `Lint Workspace` и `Lint File`,
  отображение прогресса и результатов в Problems и канале **Parser3 APUS**.
- `scripts/build.js` — сборка esbuild-бандлов `dist/extension.js` (внешний
  `vscode`) и `dist/server.js` (CLI языкового сервера), копирование
  `builtin.json` и скиллов `parser3-apus`/`parser3-pf2` в `dist/skills/`.
- `contributes.chatSkills` в `package.json` поставляет скиллы `parser3-apus`
  и `parser3-pf2`: `scripts/build.js` копирует `skills/*/SKILL.md` в `dist/skills/`,
  откуда VSIX берёт их при установке.
- `../../test/` — модульные и документационные тесты Vitest; интеграционные
  тесты запускаются через Docker и закреплённый VS Code.

## Сборка и упаковка

`npm run build` собирает пакет и его зависимости из корня `vscode.ext`. Версия
сборки берётся из `PARSER3_APUS_VERSION`, иначе из `package.json`; версии
пакетов `extension` и `server` должны совпадать.

`npm run package:vsix` запускает `scripts/package-vsix.mjs`: после сборки он
создаёт staging-каталог, копирует туда содержимое пакета и кладёт корневые
`vscode.ext/README.md` и `vscode.ext/CHANGELOG.md` как `README.md` и
`CHANGELOG.md` упаковываемого расширения. Технический README пакета в VSIX не
попадает. Готовый `parser3-apus-code-X.Y.Z.vsix` появляется в
`vscode.ext/dist-artifacts/`.
