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

Сервер публикует диагностики при открытии и изменении документа, включая
`untitled`-буферы, и очищает их при закрытии. Синтаксические ошибки разбора
публикуются всегда с уровнем `error` и кодом ошибки парсера. Каждая диагностика
содержит код правила в `code`, источник `parser3-apus` в `source`, диапазон
проблемного токена и уровень важности. По умолчанию все правила включены на
уровне `warning`; настройки передаются
в `initializationOptions` в виде
`{ "diagnostics": { "rules": { "<rule>": "off" | "warning" | "information" } } }`
и обновляются уведомлением `workspace/didChangeConfiguration` с той же формой
`settings`.

Правила первого среза:

- `undefined-local` — чтение `$name`, которого нет среди параметров, локальных
  переменных, полей и методов класса, в методе с параметрами или локальными
  переменными либо в классе с `@OPTIONS locals`; шаблоны, динамические имена
  `$[expr]`, `${…}`, `$$name`, `$obj.[$expr]`, `^self.[$name]`,
  `^process`/`^eval`, `$match`, `$exception`, `$caller`, `$CSQL`, `$core`,
  переменные `foreach` и циклов пропускаются; классы с динамическим `defProperty`/`defReadProperty`/`defReadWriteProperty`
  пропускаются;
- `implicit-self-field` — чтение известного поля или модуля без `$self.`
  в классе с `@OPTIONS locals`, когда имя не объявлено и не присвоено раньше
  в методе; шаблоны, junction-методы, `$CSQL`, `$core` и явные чтения
  `@GET_*`/`@SET_*` пропускаются;
- `missing-locals` — класс без `@OPTIONS locals`, в методах которого есть
  присваивания `$lName` или `^for`;
- `invalid-partial-option` — `partial` по правилам upstream. В новом классе
  допустим после `locals`, `static` и `dynamic`, но не после метода, `@BASE`
  или `@USE`. В существующем классе ошибка `'partial' option should be used
  straight after @CLASS` возникает, когда перед `partial` есть другие опции
  или когда `partial` повторяется после успешного переоткрытия. Существующий
  класс без отметки `partial` даёт
  `can't append methods to '<name>' - the class wasn't marked as partial`.
  Сервер определяет, существует ли класс, по текущему файлу и индексу проекта;
- `option-key` — опечатка в ключе документированной опции `## aOptions.<name>`
  или в ключе данных ORM (`new`, `modify`, `shift`, `modifyAll`), `orderBy`,
  `groupBy`, `_defaultOrderBy`, `_defaultGroupBy` (в том числе в вызовах
  `all`, `select`, `delete`, `shift`, `modifyAll`, `aggregate`); множественное
  число (`section`/`sections`, `date`/`dates`), поля миксинов и классы
  с `@GET_DEFAULT` не считаются опечаткой;
- `untainted-json-html` — вывод чистого результата `^json:string`,
  `math:md5`, `math:digest`, `math:uuid` или `sql-string` в HTML в шаблоне
  `.pt` или в HTML-строке без `^taint[html]`/`^apply-taint[html]`; чистые
  функции кроме JSON проверяются через присваивание локальной переменной;
  обёртка `^taint[html]`/`^apply-taint[html]` подавляет диагностику;
- `call-vs-construct` — известный метод коллекции или строки, записанный без
  `^` при известном типе получателя, у которого есть такой метод; список имён
  повторяет шпаргалку встроенных классов `skills/parser3-apus/SKILL.md` и
  обновляется вручную вместе с ней. В v1 нет быстрого исправления: точка
  вставки `^` в цепочках нетривиальна и меняет семантику выражения;
- `method-doc-marker` — комментарии документации метода сразу после сигнатуры
  должны начинаться с `##`: одиночный `#` в ведущем блоке даёт диагностику на
  первом символе строки; пустые строки, отступленный `#`, директивы `#@` и
  методы без комментария после сигнатуры пропускаются; применимо к `.p` и `.pt`;
- `nolint-directive` — ошибочные или неуместные директивы `# nolint`:
  неизвестные или отсутствующие ID правил, `all` в списке и директивы вне
  разрешённых зон (заголовок класса после строки имени, ведущая зона метода
  после `##`-документации, начало файла или шаблона с неявным `main`).
  Директива `# nolint` подавляет все настраиваемые правила в своей области,
  а `# nolint: undefined-local, option-key` — только перечисленные правила;
  ошибки парсера и `nolint-directive` не подавляются.

Для правил `undefined-local`, `implicit-self-field`, `missing-locals`,
`option-key`, `untainted-json-html` и `method-doc-marker` сервер возвращает
быстрые исправления в `textDocument/codeAction`: замена опечатки на ближайшую
локальную переменную или параметр, замена неявного чтения на `$self`, добавление
`@OPTIONS locals`, замена ключа опции на подсказанный, обёртка чистого вывода
в `^taint[html]` и замена `#` на `##`.

### Проверка workspace

Запрос `parser3-apus/lintWorkspace` без параметров заранее собирает подходящие
индексные файлы `.p`/`.pt` всех workspace-проектов внутри корней workspace
с учётом `documentRoot`, `include`/`exclude`, `project.useGitignore` и
`classPath`, проверяет их в детерминированном порядке индекса теми же
правилами и настройками. Для каждого проверенного файла диагностики сразу
публикуются через `textDocument/publishDiagnostics`. Сервер рассылает
аддитивное уведомление `parser3-apus/lintWorkspaceProgress` с накопленными
`folders`, `summary` и `totalFiles` не чаще раза в ~100 мс; последнее
уведомление отправляется всегда, в том числе при отмене. Финальный ответ
сохраняет прежнюю форму и возвращает `folders` (корень папки и файлы с `uri`,
`relativePath`, `diagnostics`), `summary` (`checkedFiles`, `problemFiles`,
`problems`, `errors`, `warnings`, `informations`) и `cancelled`. Пустые списки
диагностик тоже публикуются, чтобы очистить старые результаты. Перед сканом
сервер запоминает текущие диагностики и `workspaceScan`: отмена через
`$/cancelRequest` атомарна, возвращает диагностики Problems к этому снимку
(включая открытые документы и multi-root) и восстанавливает `workspaceScan`,
а финальный ответ содержит `cancelled: true`. Результаты прошлого скана для
закрытых файлов остаются до следующего запуска или удаления из workspace;
открытие файла убирает его из снимка скана, поэтому после закрытия его
диагностики очищаются. Если файлов `.p`/`.pt` нет, возвращается пустая сводка,
а старые диагностики скана очищаются.

Запрос `parser3-apus/lintFile` с параметром `{ "uri": "..." }` очищает
результаты скана workspace и диагностики других открытых документов, затем
публикует диагностики указанного файла (включая несохранённый текст открытого
документа) и возвращает `{ uri, relativePath, diagnostics }`.
Запрос `parser3-apus/clearLintDiagnostics` без параметров очищает все
опубликованные диагностики Parser3 APUS (скан workspace и открытые документы) и
возвращает `{ "cleared": N }`.

## Файлы каталога

- пользовательский слой: `<config dir>/parser3-apus/catalog.json` (Windows —
  `%APPDATA%\parser3-apus\catalog.json`, Unix —
  `~/.config/parser3-apus/catalog.json`, переопределение через
  `PARSER3_APUS_CONFIG_DIR`);
- проектный слой: `<workspace>/.parser3-apus/catalog.json`.

Слои сливаются в порядке `builtin < user < project`. Невалидные слои сервер
отклоняет с диагностикой файла и JSON Pointer. Последний валидный снимок
сохраняется, а перезагрузка по изменениям файлов идёт без переразбора CST.

Поле `project.useGitignore` (по умолчанию `true`) включает фильтрацию по
`.gitignore` в корне workspace и во вложенных каталогах по полным правилам git
(`!`, ведущий `/`, завершающий `/`, `**`; файл из исключённого каталога нельзя
вернуть через `!`). Игнорируемые файлы не индексируются и не проверяются, явные
ссылки на них разрешаются, а открытый игнорируемый файл не получает
автоматических диагностик; `parser3-apus/lintFile` проверяет его по явному
запросу. Значение `false` выключает фильтрацию.

## Распространение

Сервер входит в VSIX расширения `parser3-apus-code` (`dist/server.js`,
`dist/builtin.json`) и запускается встроенным в VS Code Node.js; отдельный
tarball сервера не публикуется. Версии пакета `parser3-apus-lsp` и
расширения меняются синхронно по линии тегов `code-vX.Y.Z`; история изменений
общая и лежит в [`../../CHANGELOG.md`](../../CHANGELOG.md).
