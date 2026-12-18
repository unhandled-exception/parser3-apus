# Changelog — parser3-apus-code

Все заметные изменения расширения Parser3 APUS для VS Code. Версии идут
синхронно с `parser3-apus-lsp` по линии тегов `code-vX.Y.Z`.

## [Unreleased]

### Добавлено

- Отладчик Parser3 (`parser3-apus`) для VS Code: inline DAP-адаптер
  (`@vscode/debugadapter`) поверх внутреннего NDJSON-протокола движка по
  loopback TCP; работает независимо от языкового сервера.
- Конфигурации `launch` (режимы `console` и `httpd`, `program`,
  `documentRoot`, `configFile`, `logFile`, `args`, `env`, `cwd`,
  `stopOnEntry`, `httpdPort`, `httpdMode`, `runtime`) и `attach`
  (`debugPort`, `debugToken`, `runtime`), подстановка `${workspaceFolder}`,
  `${file}` и `${env:...}`, настройка `parser3-apus.debugger.path`.
- Поиск исполняемого файла `parser3` (`runtime` → настройка →
  `${workspaceFolder}/bin/parser3` → `PATH`) и preflight-проверка токена
  `debugger` с ошибкой про `--without-debugger`; вывод процесса в Debug
  Console для `launch`, остановка дочернего процесса при `Stop`/`Disconnect`
  и `terminated` при завершении.
- DAP-методы `initialize`, `launch`/`attach`, `setBreakpoints`,
  `configurationDone`, `threads`, `stackTrace`, `scopes`, `variables`,
  `continue`/`pause`/`next`/`stepIn`/`stepOut`, `disconnect` и события
  `initialized`/`stopped`/`terminated`/`output`; вкладыши `launch.json`,
  `contributes.breakpoints` и события активации отладчика.
- Vitest-тесты разрешения конфигураций, поиска бинарника и preflight, а также
  DAP-перевода адаптера с заглушкой движка.

## [0.2.0] - 2026-12-18

### Добавлено

- Rename (`F2`) в LSP: локальные переменные, параметры, callback-переменные
  `foreach`, алиасы, поля классов и ORM-ключи, свойства `@GET_*`/`@SET_*`
  (getter/setter и использования), модульные свойства `assignModule`, методы
  с override в иерархии `@BASE`/миксинов и статически разрешёнными вызовами,
  классы (`@CLASS`, ссылки, `classDef`, включая path-only с `@NewName`);
  проверка синтаксиса и конфликтов имён с русскими сообщениями.
- Quick Fix / Code Actions по курсору: «Создать `@GET_foo[]`» /
  «Создать `@SET_foo[aValue]`» по роли доступа и «Добавить `@USE`» для
  уникального файла класса проекта, недостижимого из текущего файла по графу
  `@USE`/`^use`; заголовки действий на русском.
- Hover в LSP: сигнатура или тип, `##`-документация и хвостовой комментарий
  заголовка метода, владелец или происхождение из каталога для классов,
  методов, переменных, полей, ORM-полей, свойств `@GET_`/`@SET_`, модульных
  свойств, hash-ключей, алиасов и переменных `foreach`.
- Типы `foreach` по hash: `^hash.foreach[k;v]{...}` выводит тип `$v` из всех
  статических значений hash (включая вложенные hash и `^hash::create[...]`),
  разрешает `$v.field` списком переходов, а `$k`/`$v` считает локальными
  в теле callback с учётом вложенных циклов.
- Навигация по цепочкам PF2: литералы `classDef` в `assignModule` ведут к файлу
  и классу и работают как ссылки документа (`documentLink` на весь литерал);
  модули поддерживают definition и references; поле `core` моделей ведёт
  к `pfModelChainMixin`, а корневая модель определяется по графу
  `assignModule`; статические цепочки свойств и hash-ключей вроде
  `$aOptions.core.tables.services_accounts`; алиасы моделей через переменные
  (`$b[$core.accounts.balances]`, `$cb[$core.accounts.charges.balances]`)
  раскрываются в модель, включая поля и свойства через алиас; получатели-поля
  вроде `^CSQL.int` ведут к классу и методу (`pfSQLConnection:int`); явные
  свойства `@GET_*`/`@SET_*` с references по иерархии классов; ORM-поля
  из `addFields`/`addField` (в коде и SQL-блоках `{...}`).
- Навигация по коду: definition и references для переменных и полей класса
  (параметры, `[locals;...]`, `result`, `@OPTIONS locals`, `$self.field` и
  `$field` с учётом `@BASE`; переход по получателю `^var.method[]` работает как
  по `$var`); `^self.method[]` и `^BASE:method[]`, унаследованные методы и
  методы PF2-миксинов (`assignModule`); `workspace/symbol` для классов, методов
  и полей классов.
- Scope-aware document highlight для переменных, locals/параметров, полей
  классов, hash-ключей `$.field` и методов Parser3 с учётом `resolveCall`.
- Скиллы `parser3-apus` и `parser3-pf2` поставляются в VSIX через
  `contributes.chatSkills` (доступны в VS Code 1.109+).
- Базовая подсветка регулярных выражений в аргументах `^regex::create`,
  `.match`, `^file:list`/`^file::list` (включая `$.filter`): якоря, классы,
  группы, квантификаторы, обратные ссылки и escape-последовательности;
  Parser3-экранирования и интерполяция не ломают границы аргументов.
- SQL-контексты для квадратных скобок PF2 ORM (`where`, `join`, `orderBy`,
  `groupBy`, `window`, `selectFields`), `aggregate`/`aggregateSQL`/`select`,
  `asContext[where|update|group|select]`, `^apply-taint[sql][...]` и
  SQL-ветвей `^if`/`^ifdef`/`^switch`/`^case`/`^foreach`/`^for`; в каталог
  добавлены MAIN-правила и literal/`requireSqlLike` guard-и.
- Статическая навигация по ленивым цепочкам PF2 `pfChainMixin`/`pfModelChainMixin`:
  `^self.assignModule[name;classDef]`, `^core.module.submodule.method[...]` и
  definition на свойствах-модулях.
- SQL в телах методов PF2: правила `method-body`, встроенный пресет
  `pf2.sql-method-bodies` (`_all*`, `join*Model`, builder-методы), проектные
  правила каталога и литеральные SQL-строки в `$result[...]`/`$lQuery[...]`.

### Исправлено

- Подсветка закрывающих `]`/`}` у hash-key блоков `$.field[...]`/`$.field{...}`
  внутри аргументов вызовов: вложенные блоки больше не закрывают внешнюю скобку
  раньше времени, и закрывающие скобки получают правильный scope.
- Переходы по литеральным путям `@USE`/`^use` находят файл в проекте без
  настроенного `classPath`: если обычный путь не сработал, файл ищется по
  суффиксу пути; при нескольких совпадениях показывается список выбора. Весь
  литеральный путь отображается одной ссылкой (`documentLink`).
- Подсветка вложенных выражений после динамических сегментов переменных:
  конструктор `(...)` после полного пути (`$current_row.[$j](...)`,
  `$self.a.b(...)`, `$.field(...)`, `$.[$key](...)`) открывает
  `meta.expression`; парсер отдаёт `operator` для одиночного `-`, сохраняя
  `-f`/`-d`/`-l` и слова с дефисом. `${...}` с вложенными конструкциями
  по-прежнему остаётся одним `variable.other.parser3`-токеном — ограничение
  вне этого фикса.
- Подсветка P3-кода внутри динамических сегментов переменных: `$var.[...]`
  разбирается как P3-текст, `$var.(...)` — как выражение; hash-key shorthand
  `$.field`/`$.[$key]` сохранён.
- Многострочная подсветка regexp-аргументов, включая regexp-фрагменты внутри
  веток `^if` и других flow-вызовов; Parser3-экранирования и интерполяция
  сохраняются, обычные строки и `^taint[regex]` не затронуты.
- Один `LanguageClient` на окно: устранена гонка запуска при одновременном открытии
  нескольких Parser3-документов и дублирование секций Outline в multi-root workspace.
- Базовая и semantic-подсветка hash-ключей `$.name`/`$.accountID.field`/`$.[$key]`
  целиком, включая префикс `$.`.
- Comment-aware indent/outdent сохраняет `##`/`###` doc-комментарии, не
  трогает `#@import`/`#@base` и декоративные линейки `#---...`/`#####...`,
  и работает на одной строке/курсоре.

## [0.1.0] - 2026-12-16

### Добавлено

- Первое расширение `parser3-apus-code` (`unhandled-exception.parser3-apus-code`)
  как самостоятельное расширение для Parser3 в VS Code.
- Язык `parser3` для `.p`/`.pt`, грамматика подсветки со встраиванием
  HTML/CSS/JS и вставками Parser3, `lineComment: { "comment": "#", "noIndent":
  true }`, без `blockComment`.
- Команды comment-aware indent/outdent с настройкой
  `parser3-apus.indent.commentAware`.
- Монолитная подсветка конструкций Parser3: директивы и сложные имена методов
  одним цветом, вызовы целиком одним цветом, `^if`/`^eval` как keyword,
  нейтральные скобки параметров и маппинг semantic token scopes под темы.
- Встроенный переносимый языковой сервер (`parser3-apus-lsp`) с definition,
  references, семантическими токенами, слоями каталога/SQL, командами
  `Restart Language Server` и `Validate Catalog`.
