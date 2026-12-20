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
references, `documentHighlight`, `documentLink`, `workspace/symbol`,
`semanticTokens/full` со стандартной легендой LSP и публикацию диагностик
`publishDiagnostics`. Multi-root workspace (`workspaceFolders` и
`didChangeWorkspaceFolders`) тоже поддерживается: каждая папка workspace —
независимый проект.

## Диагностики

Сервер публикует диагностики при открытии и изменении документа и очищает их
при закрытии. Каждая диагностика содержит код правила в `code`, источник
`parser3-apus` в `source`, диапазон проблемного токена и уровень важности.
По умолчанию все правила включены на уровне `warning`; настройки передаются
в `initializationOptions` в виде
`{ "diagnostics": { "rules": { "<rule>": "off" | "warning" | "information" } } }`
и обновляются уведомлением `workspace/didChangeConfiguration` с той же формой
`settings`.

Правила первого среза:

- `undefined-local` — чтение `$name`, которого нет среди параметров, локальных
  переменных, полей и методов класса; шаблоны, динамические имена `$[expr]`,
  `${…}`, `$$name`, `$obj.[$expr]`, `^self.[$name]`, `^process`/`^eval`,
  `$match`, `$exception`, `$caller`, переменные `foreach` и циклов
  пропускаются;
- `implicit-self-field` — чтение известного поля или свойства без `$self.`
  в классе с `@OPTIONS locals`, когда имя не объявлено и не присвоено раньше
  в методе; шаблоны и junction-методы пропускаются;
- `missing-locals` — класс без `@OPTIONS locals`, в методах которого есть
  присваивания `$l…` или `^for`;
- `option-key` — опечатка в ключе документированной опции `## aOptions.<name>`
  или в ключе данных ORM (`new`, `modify`, `shift`, `modifyAll`), `orderBy`,
  `groupBy`, `_defaultOrderBy`, `_defaultGroupBy`; множественное число
  (`section`/`sections`, `date`/`dates`) и поля миксинов не считаются
  опечаткой;
- `untainted-json-html` — вывод чистого результата `^json:string` в HTML
  в шаблоне `.pt` или в HTML-строке без `^taint[html]`/`^apply-taint[html]`;
  обёртка `^taint[...]`/`^apply-taint[...]` подавляет диагностику;
- `call-vs-construct` — известный метод коллекции или строки, записанный без
  `^` при известном типе получателя, у которого есть такой метод; список имён
  повторяет шпаргалку встроенных классов `skills/parser3-apus/SKILL.md` и
  обновляется вручную вместе с ней. В v1 нет быстрого исправления: точка
  вставки `^` в цепочках нетривиальна и меняет семантику выражения.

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
