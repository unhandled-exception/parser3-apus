# parser3-apus-lsp

Переносимый языковой сервер Parser3 APUS по stdio. Он не зависит от API VS Code
и от системной установки VS Code.

## Требования

Node.js активной LTS-линии (>= 20; см. `engines` в `package.json`).

## Использование

```sh
parser3-apus-lsp                 # то же, что --stdio
parser3-apus-lsp --stdio         # LSP по stdio
parser3-apus-lsp --version       # версия пакета
parser3-apus-lsp validate-catalog [--workspace <dir>]
```

`validate-catalog` печатает текстовый отчёт: ошибки содержат файл и JSON
Pointer. При невалидном слое команда завершается с ненулевым кодом. Встроенный
ассет каталога, `@parser3-apus/parser` и `@parser3-apus/catalog` собраны в
единый self-contained JS-бандл `dist/parser3-apus-lsp.js`; данные
builtin-каталога лежат в `dist/builtin.json`.

Сервер поддерживает инкрементальную синхронизацию документов, definition,
references, `documentHighlight`, `documentLink`, `workspace/symbol` и
`semanticTokens/full` со стандартной легендой LSP. Multi-root workspace
(`workspaceFolders` и `didChangeWorkspaceFolders`) тоже поддерживается: каждая
папка workspace — независимый проект.

## Файлы каталога

- пользовательский слой: `<config dir>/parser3-apus/catalog.json` (Windows —
  `%APPDATA%\parser3-apus\catalog.json`, Unix —
  `~/.config/parser3-apus/catalog.json`, переопределение через
  `PARSER3_APUS_CONFIG_DIR`);
- проектный слой: `<workspace>/.parser3-apus/catalog.json`.

Слои сливаются в порядке `builtin < user < project`. Невалидные слои сервер
отклоняет с диагностикой файла и JSON Pointer. Последний валидный снимок
сохраняется, а перезагрузка по изменениям файлов идёт без переразбора CST.

## Упаковка и релиз

`npm pack` создаёт `parser3-apus-lsp-X.Y.Z.tgz` с бандлом и `bin`-записью
`parser3-apus-lsp`. Версии идут синхронно с расширением VS Code по независимой
линии тегов `code-vX.Y.Z`. В v1 релизы выходят только как GitHub Releases;
ручная публикация в npm возможна позже командой
`npm publish parser3-apus-lsp-X.Y.Z.tgz`.
