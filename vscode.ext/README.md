# Parser3 APUS для VS Code

Parser3 APUS — самостоятельное расширение Parser3 для VS Code. ID расширения:
`unhandled-exception.parser3-apus-code` (язык `parser3`, scope
`source.parser3`).

## Установка

Установите `.vsix` из GitHub Release (`code-vX.Y.Z`) через **Extensions → … →
Install from VSIX…**. Расширение активируется только при открытии документа
Parser3 (`onLanguage:parser3`) и запускает один языковой сервер на окно.
Языковой сервер работает в Node.js внутри VS Code (`process.execPath`
с `ELECTRON_RUN_AS_NODE=1`), поэтому системный Node.js не нужен. История
изменений — в
[CHANGELOG.md](https://github.com/unhandled-exception/parser3-apus/blob/apus-dev/vscode.ext/CHANGELOG.md).

## Проверки и быстрые исправления

Диагностики публикуются при открытии и изменении документа, включая
`untitled`-буферы. Синтаксические ошибки разбора всегда имеют уровень `error`;
десять правил настраиваются через `parser3-apus.diagnostics.*` (уровни `off`,
`warning`, `information`; по умолчанию `warning`). Источник диагностик —
`parser3-apus`, код правила совпадает с ID правила.

### Диагностики

| Правило | Что сообщает | Исключения | Быстрое исправление |
| --- | --- | --- | --- |
| `undefined-local` | Чтение `$name`, которого нет среди параметров, локальных переменных, полей и методов класса, в методе с параметрами или локальными переменными либо в классе с `@OPTIONS locals`. | Шаблоны; динамические имена `$[expr]`, `$$name`, `^self.[$name]`; динамические сегменты пути `.[…]`, `.($expr)`, `.$sub` и переменные внутри них (база перед сегментом проверяется); код `^process`/`^eval`; `$match`, `$exception`, `$caller`, `$CSQL`, `$core`; переменные `foreach` и циклов; классы с динамическим `defProperty`/`defReadProperty`/`defReadWriteProperty`. | Заменить опечатку на ближайшую локальную переменную или параметр. |
| `implicit-self-field` | Неявное чтение известного поля или модуля в классе с `@OPTIONS locals`, когда имя не объявлено и не присвоено раньше в методе. | Шаблоны; junction-методы; `$CSQL`, `$core`; явные чтения `@GET_*`/`@SET_*`; динамические сегменты пути `.[…]`, `.($expr)`, `.$sub` и переменные внутри них (база перед сегментом проверяется). | Добавить `$self.` перед именем; при нескольких таких чтениях одной переменной в методе заменить все диагностированные чтения одним действием. |
| `missing-locals` | Класс без `@OPTIONS locals`, в методах которого есть присваивания `$lName` или циклы `^for`. | — | Добавить `@OPTIONS locals`. |
| `invalid-partial-option` | Нарушение правил `partial`: в новом классе `partial` после метода, `@BASE` или `@USE`; в существующем — другие опции перед `partial` или повторный `partial` после переоткрытия; переоткрытие класса без `partial`. Сообщения повторяют upstream: `'partial' option should be used straight after @CLASS` и `can't append methods to '<name>' - the class wasn't marked as partial`. | В новом классе `partial` допустим после `locals`, `static`, `dynamic`. | — |
| `option-key` | Опечатка в ключе документированной опции `## aOptions.<name>`, в ключах ORM (`new`, `modify`, `shift`, `modifyAll`), а также в `orderBy`, `groupBy`, `_defaultOrderBy`, `_defaultGroupBy` (в том числе в вызовах `all`, `select`, `delete`, `shift`, `modifyAll`, `aggregate`). В option-аргументах вызовов методов ключ проверяется по закрытой модели опций, в том числе через отслеживаемые локальные переменные и параметры. | Множественное число (`section`/`sections`, `date`/`dates`), поля миксинов, классы с `@GET_DEFAULT`; открытый набор опций и hash-контекст `render`/`include`/`router.assign`. | Заменить литеральный ключ на подсказанный. |
| `untainted-json-html` | Вывод чистого результата `^json:string`, `math:md5`, `math:digest`, `math:uuid` или `sql-string` в HTML в шаблоне `.pt` или в HTML-строке без `^taint[html]`/`^apply-taint[html]`. | Обёртка `^taint[html]`/`^apply-taint[html]` подавляет правило; чистые функции, кроме JSON, проверяются через присваивание локальной переменной. | Обёрнуть чистый вывод в `^taint[html]`. |
| `call-vs-construct` | Метод коллекции или строки, записанный без `^`, когда тип получателя известен и у этого типа есть такой метод. | — | Нет в v1: точка вставки `^` в цепочках нетривиальна и меняет семантику выражения; список имён следует шпаргалке встроенных классов `skills/parser3-apus/SKILL.md`. |
| `method-doc-marker` | Комментарий документации метода сразу после сигнатуры начинается с одиночного `#`, а не `##` (`.p` и `.pt`). | Пустые строки, отступленный `#`, директивы `#@` и методы без документации. | Заменить на `##` все ведущие `#`-строки документации метода. |
| `method-doc-args` | Ссылка в документации аргумента указывает на несуществующий параметр метода или описывает опцию `## <param>.<key>`, которая не читается и не пробрасывается по модели опций. | Строки с `$`/`^`/`@`/кириллицей, описательные строки, начинающиеся с заглавной латинской или кириллической буквы (например, `Returns — ...`), вложенные имена из `[...]`, вариадический `*aConds` с `aOptions`/`aSQLOptions`; проверка неиспользуемой опции молчит при открытом наборе. | Нет отдельного исправления; подавление через `# nolint` (метод, класс или файл). |
| `nolint-directive` | Ошибочная или неуместная директива `# nolint`: неизвестный или отсутствующий ID, `all` в списке, `nolint-directive` в списке, директива вне разрешённой зоны. | Ошибки парсера и `nolint-directive` не подавляются. | — |

Быстрые исправления по курсору создают недостающие методы `@GET_*`/`@SET_*`
для обращений к свойствам и добавляют `@USE` для уникального файла класса
проекта, недостижимого из текущего файла.

### Директивы `# nolint`

| Зона | Где ставить |
| --- | --- |
| Класс | В заголовке класса после строки с именем класса. |
| Метод | После всей `##`-документации и до первой строки кода. |
| `main` или шаблон | В начале файла до первой строки кода (для шаблона с неявным `main` — там же). |

- `# nolint` подавляет все настраиваемые правила в своей зоне.
- `# nolint: undefined-local, option-key` подавляет только перечисленные правила;
  ID разделяются запятыми, `all` не допускается.
- Вложенные подавления складываются; ошибки парсера и `nolint-directive` не подавляются.
- Быстрое исправление по диагностике подавляемого правила добавляет
  `# nolint: <rule-id>` в подходящую объемлющую зону (метод, класс или файл/шаблон)
  и дописывает ID в существующую директиву со списком в той же зоне. Для
  `method-doc-marker` зона метода недоступна: остаются только класс и файл.

## Возможности

- Язык `parser3` для файлов `.p` и `.pt`; `.html` по умолчанию не захватывается.
  Подсветка синтаксиса Parser3 и встроенных HTML/CSS/JS, в том числе вставок
  Parser3 в тегах, атрибутах, HTML-комментариях, `<script>` и `<style>`,
  работает без языкового сервера, каталога и SQL. Базовая подсветка regexp в
  известных контекстах (`^regex::create[...]`, `.match[...]`, второй аргумент
  `^file:list[...]`/`^file::list[...]` и `$.filter[...]` внутри него) выделяет
  якоря, классы символов, группы, lookaround, квантификаторы, обратные ссылки и
  escape-последовательности, включая многострочные аргументы и фрагменты в
  ветках `^if` и других flow-вызовов; обычные строки, пути, `taint[regex]` и
  не-regexp аргументы сохраняют обычную подсветку.
- Расширение поставляет агентские скиллы `parser3-apus` и `parser3-pf2` через
  `contributes.chatSkills` в VS Code 1.109+ (Agent Skills). Исходники и
  установка через `npx skills` описаны в
  [skills/README.md](https://github.com/unhandled-exception/parser3-apus/blob/apus-dev/skills/README.md).
- Комментарии: штатное строчное комментирование VS Code
  (`lineComment: { "comment": "#", "noIndent": true }`, `blockComment` не
  объявлен) ставит `#` в колонку 0; inline-комментарии `#` добавляются
  вручную, а `^rem{...}` подсвечивается как `comment`. Comment-aware отступы
  (`Cmd+]`/`Cmd+[` на macOS, `Ctrl+]`/`Ctrl+[` на Windows/Linux) сохраняют
  маркеры `#`, `##`, `###` в колонке 0, учитывают отступ после `# ` и `## `,
  не трогают `#@...` и декоративные линейки; настройка —
  `parser3-apus.indent.commentAware`, `Tab`/`Shift+Tab` не переопределяются.
- Семантические токены LSP используют стандартные типы и не требуют
  собственной темы: подсвечиваются классы, методы, параметры, переменные,
  свойства, директивы `@CLASS`/`@USE`/`@BASE`/`@OPTIONS`, управляющие вызовы
  `^if`/`^eval` и SQL-контексты. Области (scope) семантических токенов
  сопоставлены с базовой палитрой для тем без semantic token colors;
  лексемы, которые базовая подсветка уже окрашивает, не дублируются.
- Навигация: definition и references для классов, методов, переменных, полей классов
  (включая ORM-поля из `addField`/`addFields`), свойств `@GET_*`/`@SET_*`, модулей
  `assignModule` и переменных `foreach`; литеральные пути `@USE`/`^use` и шаблонов
  работают как ссылки документа, а `^include` находится как вызов проектного
  `@include`. Поддерживаются `classDef` в `assignModule`, голые литералы
  `path@Class`/`path@Class::constructor`, ленивые цепочки моделей PF2, `core` в
  цепочках, статически известные типы свойств и результатов методов. Для встроенных,
  `apus/*` и каталожных символов definition пуст, references находят использования
  в workspace. Hover показывает сигнатуру или тип, `##`-документацию, хвостовой
  комментарий заголовка метода и владельца или происхождение из каталога. Поиск
  символов по проекту (`Cmd+T`/`Ctrl+T`) находит классы, методы и поля классов;
  document highlight группирует переменные и локальные переменные по методу, поля по
  классу, hash-ключи по конструкции, методы по классу или получателю.
- Шаблоны PF2 (`.pt`) моделируются отдельными классами шаблонов со своими локальными
  переменными и методами. Поддерживаются директивы `#@base` и `#@import`, разрешение
  методов через `#@import`, `#@base` и `^import[...]`, литеральные пути
  в `^render[...]`, `^include[...]` и `$.template[...]`, ключи контекста из
  `render`/`include`, `^router.assign`, `assignVar`/`assignVars`
  и `pfController::templateDefaults`, переходы `CONTROLLER`, `ROOT`, `PARENT` по
  графу `assignModule`, а также литеральный путь в `^router.assign` и
  `^self.router.assign`, ведущий к методу-маршруту `@/path`/`@/path<get>`. Rename
  контекстных переменных намеренно не поддерживается.
- Автодополнение (`Ctrl+Space` и автотриггеры `^`, `$`, `.`, `:`, `@`, `#`):
  локальные переменные, параметры, `foreach`-переменные, поля, свойства, модули
  и методы с учётом предков, PF2-цепочек и шаблонов; `MAIN` — встроенные операторы,
  `^Class:`/`^Class::` — статические методы и конструкторы, после `@` и `#@` —
  директивы. Карточка показывает сигнатуру и `##`-описание. В пустом аргументе
  вызова (`^method[|]`, `^method(a;|)` и т. п.) по `Ctrl+Space` подсказываются
  параметры, локальные и `foreach`-переменные, `self`, поля и контекст шаблона; имя
  вставляется с `$`. После `$`, `^`, `$.` поведение прежнее; в пустом
  option-аргументе — только общие переменные, ключи опций — после `$.`
  и `$aOptions.`, hash-литералы и code-блоки без подсказок. LSP молчит для
  динамических получателей, комментариев, строк и hash-контекста
  `render`/`include`/`router.assign`. Встроенные word-based suggestions VS Code для
  `parser3` отключены (`editor.wordBasedSuggestions: off`,
  `editor.suggest.showWords: false`), их даёт LSP; настройки — в `settings.json`.
- Подсказки параметров (signature help, `Ctrl+Shift+Space`, триггеры `[`, `(`, `;`):
  сигнатуры методов проекта, builtin/`apus/*` из каталога, статических методов,
  конструкторов `^Class::create[...]` и операторов `MAIN` (`^if(...)`); активный
  параметр определяется по `;` верхнего уровня или группе аргументов, для вложенных
  вызовов берётся самый внутренний; карточка показывает `##`-описание или описание
  каталога, а строки/комментарии и `^process`/`^eval` молчат.
- Автодополнение опций `aOptions`/`aSQLOptions`: для методов проекта модель
  опций строится из `## <param>.<key>` (включая предков и перекрытия), чтений
  `$aOptions.key`, `^aOptions.key`, `^aOptions.contains[key]`, алиасов и копий
  (`$lOpts[$aOptions]`, `^hash::create[$aOptions]`), `union`/`add`,
  рекурсивной передачи хеша в известные методы, ветвлений и циклов; открытый
  набор сохраняет известные ключи. Ключи подсказываются после `$`/`^`-имени
  option-параметра в теле метода и в hash-литерале option-аргумента вызова
  (по индексу аргумента), для builtin/`apus/*` — из обогащённого каталога.
  Карточка показывает описание и значение по умолчанию; вложенные структуры
  и hash-контекст `render`/`include`/`router.assign` не разбираются.
- Рефакторинги `Extract Method` и `Introduce Variable` (меню «Refactor…» и команды
  «Parser3 APUS: Extract Method»/«Parser3 APUS: Introduce Variable»): только для обычного
  `@method` в `.p`; выделение расширяется до полного выражения или операторов
  с уведомлением, имя вводится диалогом и проверяется как при rename; локальные
  объявляются в заголовке `@method[args][locals]` или работают при `@OPTIONS locals`.
  Неподдерживаемые записи, несколько выходов и `^return`/`^throw` отклоняются с сообщением.
- Rename (`F2`) переименовывает локальные переменные, параметры, переменные
  `foreach`, алиасы моделей, поля классов и ORM-ключи, свойства
  `@GET_*`/`@SET_*`, модульные свойства `assignModule`, методы вместе с
  override и статически разрешёнными вызовами, а также классы с `@CLASS`,
  ссылками и `classDef`. Недопустимые имена и конфликты в области видимости
  отклоняются с сообщением на русском языке.

## Настройки

Каждая настройка `parser3-apus.diagnostics.*` принимает `off`, `warning` или
`information`; по умолчанию `warning`.

| Настройка | По умолчанию | Описание |
| --- | --- | --- |
| `parser3-apus.server.enabled` | `true` | Запускает языковой сервер; при `false` работают базовая подсветка и комментирование. |
| `parser3-apus.server.path` | `null` | Путь к отдельному `parser3-apus-lsp`; если не задан, сервер работает через Node.js внутри VS Code. |
| `parser3-apus.trace.server` | `off` | Уровень трассировки LSP: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Включает comment-aware отступы. |
| `parser3-apus.diagnostics.undefined-local` | `warning` | Уровень правила `undefined-local`. |
| `parser3-apus.diagnostics.implicit-self-field` | `warning` | Уровень правила `implicit-self-field`. |
| `parser3-apus.diagnostics.missing-locals` | `warning` | Уровень правила `missing-locals`. |
| `parser3-apus.diagnostics.invalid-partial-option` | `warning` | Уровень правила `invalid-partial-option`. |
| `parser3-apus.diagnostics.option-key` | `warning` | Уровень правила `option-key`. |
| `parser3-apus.diagnostics.untainted-json-html` | `warning` | Уровень правила `untainted-json-html`. |
| `parser3-apus.diagnostics.call-vs-construct` | `warning` | Уровень правила `call-vs-construct`. |
| `parser3-apus.diagnostics.method-doc-marker` | `warning` | Уровень правила `method-doc-marker`. |
| `parser3-apus.diagnostics.method-doc-args` | `warning` | Уровень правила `method-doc-args`. |
| `parser3-apus.diagnostics.nolint-directive` | `warning` | Уровень правила `nolint-directive`. |

Семантические токены включаются настройкой `editor.semanticHighlighting.enabled`.
Её значение `configuredByTheme` следует активной теме; старые темы `.tmTheme`
(например, Tomorrow Night Eighties) её не включают. Для них задайте опцию явно:

```json
"[parser3]": {
  "editor.semanticHighlighting.enabled": true
}
```

## Каталог и SQL

Параметры SQL и данные каталога хранятся не в настройках VS Code, а в
переносимых файлах:

- пользовательский слой: `<config dir>/parser3-apus/catalog.json` (Windows:
  `%APPDATA%\parser3-apus\catalog.json`, Unix:
  `~/.config/parser3-apus/catalog.json`, переопределение через
  `PARSER3_APUS_CONFIG_DIR`);
- проектный слой: `<workspace folder>/.parser3-apus/catalog.json`.

Секции каталога: `classes`, `sqlRules`, `settings.sql` (`defaultDialect`,
`heuristic.enabled`, `include`, `exclude`) и `project` (`documentRoot`,
`classPathRoots`, `include`, `exclude`, `useGitignore`). Невалидный слой сервер
отклоняет целиком и показывает файл и место ошибки; последний валидный снимок
сохраняется.

Явный `project.classPathRoots`, если он не пуст, полностью заменяет пути,
автоматически извлечённые из `^CLASS_PATH.append`/`$CLASS_PATH` в `auto.p`
и других файлах проекта.

Встроенный слой `builtin.json` генерируется из исходников и документации:
состав, арность и `callSyntax` берутся из C++-исходников
(`parser3/src/classes` и `parser3/src/types`), а сигнатуры, параметры, описания
и документированные опции — из `parser3/operators.txt` и
`docs/apus_operators.txt`; комментарии `// ^...` над `add_native_method`
служат запасным источником сигнатуры. Hover по методу каталога показывает
сигнатуру и описание; `npm run catalog:drift` проверяет актуальность
`builtin.json`.

Поле `project.useGitignore` (по умолчанию `true`) исключает файлы, покрытые
`.gitignore` в корне папки workspace и во вложенных каталогах, по полным
правилам git (`!`, ведущий `/`, завершающий `/`, `**`; файл из исключённого
каталога нельзя вернуть через `!`). Игнорирование действует поверх
`project.include`/`project.exclude`: `include` не возвращает игнорируемый файл.
Игнорируемые файлы не участвуют в навигации, семантических токенах и
SQL-контекстах; автоматические диагностики открытого игнорируемого файла
скрыты, но Lint File проверяет его. Явные ссылки (`@USE`, `^use`, `classDef`,
путь шаблона) продолжают разрешаться. В multi-root workspace `.gitignore`
действует отдельно в каждой папке.

Каталог включает встроенные SQL-контексты `parser3.builtin.sql`,
`parser-ru.sql-library`, `pf2.sql-connection`, `pf2.sql-orm-options`,
`pf2.sql-orm-aggregate`, `pf2.sql-orm-select`, `pf2.sql-as-context`,
`parser3.apply-taint-sql`, `pf2.sql-method-bodies`, опциональные слои `user` и
`project` и осторожную эвристику, включённую по умолчанию (отключается
`settings.sql.heuristic.enabled: false`). Правила `method-body` считают
SQL-фрагментами тела методов PF2 (`_all*`/`join*Model` и builder-методы) и
проектных обёрток, включая литеральный SQL в `$result[...]`/`$lQuery[...]`.
Вложенные выражения Parser3 сохраняют свои токены, а ветви
`^if`/`^ifdef`/`^switch`/`^case`/`^foreach`/`^for`, выводящие SQL, разделяются
дырами. PL/SQL и T-SQL не разбираются.

Проектные `sqlRules` поддерживают виды `call`, `option` и `method-body`.
Правило `method-body` принимает `methods`, `namePattern` и необязательное
`resultVariables` (проекция `$result[...]`/`$lQuery[...]`). Пример правила для
кастомного SQL-хелпера в `.parser3-apus/catalog.json`:

```json
{
  "schemaVersion": 1,
  "sqlRules": [
    {
      "id": "project.sql-fragment",
      "match": {
        "kind": "method-body",
        "methods": ["joinHousesModel"],
        "resultVariables": ["result"]
      },
      "sql": { "mode": "expression", "interpolation": "parser3" }
    }
  ]
}
```

## LLM-помощник

LLM-функции (`##`-документация, inline-подсказки и `Fix with AI`) отключены по умолчанию и не отправляют данные без явного согласия. Настройки `parser3-apus.llm.*` и `parser3-apus.inline.mode` хранятся только в пользовательских настройках (application scope); значения из workspace игнорируются, в Restricted Mode и до согласия сетевых запросов нет.

- **Подключения:** команды `Configure LLM`, `Switch LLM Connection…`, `Choose Model…`, `Inline Completion Mode…`; список подключений и активное подключение хранятся в `parser3-apus.llm.connections` и `parser3-apus.llm.activeConnection`, а мастер `Configure LLM` управляет ими.
- **Согласия:** нативные экраны показывают host location, подключение, workspace, canonical service base, методы и пути, функции и категории данных, `policyVersion`. Отдельные согласия: endpoint, автоматический inline и local discovery; отзыв — `Revoke LLM Consent`, `Revoke Auto Consent`, `Revoke Local Discovery Consent`.
- **Reasoning:** необязательное поле профиля `reasoningEffort` (`none`, `low`, `medium`, `high`) передаётся в chat-запрос как `reasoning_effort`; для пресета `ollama` значение по умолчанию — `none`, DeepSeek по-прежнему получает `thinking: { type: "disabled" }`. Ответы с непустыми `reasoning`, `thinking` или `reasoning_content`, тегом `<think>` или `content` из одних пробельных символов отклоняются.
- **Ключи:** `Manage API Key` хранит ключ в `SecretStorage` для активного подключения; ключи других endpoint удаляются только вручную.
- **Статус и команды:** `LanguageStatusItem` показывает готовность или ошибку; `Snooze Inline Completions` и `Cancel Snooze` подавляют только автоматические inline-запросы; `Show LLM Log` открывает приватный канал только с метаданными; `Show Last Prompt` показывает последний промпт только по явной команде.
- **Включение и остаточные риски:** включить LLM можно до выбора модели и согласия, но сетевые запросы до согласия и ключа блокируются; Last Prompt можно скопировать или сохранить через редактор; смена hostname или контейнера меняет `hostKey`, старые согласия и ключи остаются в хранилищах ОС до ручной очистки; окна VS Code независимы по snooze и дедупу уведомлений.

## Настройка LLM

Мастер `Configure LLM` создаёт несколько профилей подключений, редактирует, удаляет и переключает их; активный профиль определяет все LLM-запросы. Профили и активное подключение хранятся в пользовательских настройках `parser3-apus.llm.connections` и `parser3-apus.llm.activeConnection`; общие настройки — `parser3-apus.llm.enabled`, `parser3-apus.llm.language`, `parser3-apus.llm.exclude` и `parser3-apus.inline.mode`. Значения из workspace игнорируются. Невалидный шаблон `parser3-apus.llm.exclude` даёт `excludeInvalid`: он блокирует согласия, обновления, ключи, probe, список моделей и Test connection, показывает ошибку и открывает настройки.

- **Протокол и пресеты:** тип провайдера — `openaiCompatible` с протоколом `openaiChatCompletions`. Пресеты `deepseek` и `cloudRuEvolution` задают внешние endpoint и требуют API-ключ; `ollama`, `lmStudio` и `llamaCpp` работают только через локальный loopback-адрес; универсальный профиль без пресета сохраняет HTTPS base path (или literal loopback HTTP).
- **Порядок мастера:** сначала показывается вводный экран политики LLM, затем выбор сценария (DeepSeek, Cloud.ru Evolution, локальный runtime или OpenAI-совместимый endpoint). До endpoint-согласия мастер не отправляет сетевых запросов: он вводит и канонизирует URL через ядро, записывает профиль и ключ в `SecretStorage` через gateway, затем запрашивает endpoint-согласие. Переключение активного подключения не отзывает согласия других профилей; изменение endpoint или пресета удаляет согласия этого подключения после подтверждения. Явное включение LLM перед локальной пробой или сетевым шагом остаётся включённым, даже если затем отменить мастер или отказаться менять endpoint.
- **Ключ и модель:** мастер вводит API-ключ в password-поле и передаёт его только как `Bearer` через gateway. DeepSeek без ключа и локальные runtime без ключа позволяют выбрать модель вручную; список моделей запрашивается после согласия и явного включения LLM. `Choose Model…` работает только для активного endpoint с согласием и не меняет endpoint, ключ или согласия. Ошибки `401`/`404` при списке моделей или Test connection не прерывают мастер: ручной ввод модели остаётся доступен, а при `401` предлагается `Manage API Key`.
- **Reasoning:** поле `reasoningEffort` (`none`, `low`, `medium`, `high`) задаётся в мастере; для `ollama` по умолчанию выбирается `none`. Ответы с непустыми `reasoning`/`thinking`/`reasoning_content`, `<think>` или пробельным `content` отклоняются.
- **Локальный discovery:** отдельное согласие разрешает GET-пробы `http://127.0.0.1:11434/api/tags`, `http://127.0.0.1:1234/v1/models` и `http://127.0.0.1:9931/v1/models` без ключа; затем следует явное включение LLM. Мастер группирует найденные модели по runtime; ручной ввод URL runtime доступен всегда. Endpoint-согласие требуется только перед модельными запросами, не для probe. Локальный probe возвращает до 50 моделей на runtime, удалённый список — до 200; при усечении остаётся ручной ввод. Сохраняется до 50 профилей подключений и до 20 endpoint-согласий.
- **Тест и завершение:** мастер запускает Test connection только после согласия, включения и ключа (если он нужен); ошибки не блокируют завершение. Итог показывает провайдера, origin без path, модель, host location и requested/effective inline mode; если LLM выключен и настроен, мастер ещё раз предлагает включить LLM явно.

## Inline-дополнения

Inline-дополнение встроено в стандартную подсказку VS Code: провайдер зарегистрирован для схем `file` и `untitled` языка `parser3`, показывает один кандидат и не добавляет собственных клавиш, команд или циклического перебора. Ручной запуск — `editor.action.inlineSuggest.trigger`; режим задаёт `parser3-apus.inline.mode` (`off`, `manual`, `auto`, по умолчанию `off`), а эффективный режим и доступность согласий определяет `effectiveInlineMode`.

- **Режим и триггер:** effective `auto` использует `inline_auto` для `Automatic` и `Invoke` и требует согласий endpoint и inline_auto; при этом `Invoke` работает и без согласия `inline_manual`. Effective `manual` обслуживает только `Invoke` через `inline_manual`, а `Automatic` возвращает пустой результат. При effective `off`, выключенном LLM, Restricted Mode или отсутствии согласия явный `Invoke` показывает `consentRequired` без сети, а автоматический вызов молчит. В `untitled` ручной `Invoke` в manual разрешён, а `inline_auto` (и `Automatic`, и `Invoke`) молча возвращает пустой результат. Пропуски (комментарии, `^rem`, директивы, непустое выделение и причины T3) дают пустой результат без промпта и сети; пустое выделение не отправляется, непустое передаётся в T3.
- **Lifecycle:** автоматический вызов ждёт trailing debounce 300 мс, ручной `Invoke` запускается сразу; поддерживается один in-flight запрос, новый вызов отменяет предыдущий, а `context.selectedCompletionInfo` отменяет предыдущий запрос и возвращает пустой результат. Отмена приходит из токена, смены выделения, документа, активного редактора, закрытия документа, потери фокуса окна, смены состояния gateway или generation клиента; поздние ответы отбрасываются. Запрос T3 `parser3-apus/llm/inlineContext` ограничен таймаутом 5 с и отменяется через `CancellationToken`; при старом сервере или несовместимом контракте расширение не запускает сервер и показывает `llmUnavailable` для явного вызова. Таймауты запросов модели: `inline_auto` — 5 с, `inline_manual` — 20 с, cold start локальной модели — до 120 с; явный `Invoke` в `auto` остаётся с таймаутом 5 с.
- **Snooze:** `Snooze Inline Completions` подавляет и отменяет только `Automatic` и очищает только его записи кэша; `Invoke` в любом режиме, его in-flight запрос и кэш сохраняются. `Cancel Snooze` сам запрос не запускает.
- **Кэш и лимиты:** в памяти окна хранится до 20 успешных кандидатов с точным ключом (режим, триггер, файл, версия, позиция, выделение, активное подключение, модель, язык, generation клиента, epoch/revision и снимок preflight). Попадания в кэш не расходуют лимит запросов; кэш принадлежит экземпляру контроллера провайдера (один на окно) и очищается при изменении/закрытии документа, настроек, подключения, модели, ключа, trust, согласий, disable, смене epoch или `ephemeralCleared`, перезапуске T3 и deactivate; тёплый кэш всё равно проходит синхронный preflight, включая trust, согласия и generation. Локальный лимит — 12 запросов в минуту в скользящем окне 60 с; попадание в кэш и отмена до отправки его не тратят, при исчерпании явный `Invoke` показывает `tooFrequent`, а `Automatic` молчит. Окна VS Code независимы, на диск ничего не пишется.
- **Ошибки и результат:** сетевые, транспортные и ответные ошибки T2 показываются только через notifier (включая `secretDetected`), ошибки preflight, подготовки контекста и capability для явного `Invoke` — статическим сообщением, для `Automatic` — молча; отказ постобработки не показывает уведомлений. Ответ проходит бюджеты и постобработку T7: по умолчанию вставляется одна строка, многострочный кандидат допустим после открывающей скобки или на строке из одних отступов, превышения лимитов отклоняются без усечения. Verified FIM используется без chat-fallback, иначе вызывается chat-шаблон; при ошибке FIM `notEligible` после завершения дополнительный chat-запрос не делается. Возвращается не более одного элемента с нулевым диапазоном и EOL документа.

## LLM-правки: preview и применение

Общий конвейер LLM-правок получает контекст через gateway, отправляет запрос, проверяет ответ read-only валидаторами LSP-контракта и показывает кандидат в виртуальном read-only diff-документе схемы `parser3-apus-llm-preview`; исходный документ не меняется до явного действия `Apply LLM Preview`.

- **Порядок:** перед запуском проверяются trusted workspace, включение LLM, настройки, endpoint-согласие, ключ и активный языковой сервер с совместимым контрактом; без них сетевых запросов и T3-вызовов нет. Контекст готовится через gateway, ответ модели проходит один общий retry на `output.invalid` или невалидный результат валидации; конвейер не повторяет сетевые ошибки, таймаут, отмену, `401`/`403`/`429`/`5xx` и частичный ответ.
- **Preview:** diff открывается только после успешной валидации; заголовок содержит только безопасное имя файла, виртуальный документ живёт в памяти; конвейер не записывает его на диск, в настройки или логи. Закрытие вкладки preview, изменение или закрытие исходного документа, смена epoch, disable, revoke или потеря trust отменяют сессию и освобождают токен операции.
- **Apply и Discard:** `Apply LLM Preview` и `Discard LLM Preview` доступны в палитре при открытом preview. Apply применяет только показанного кандидата: перед записью Apply синхронно проверяет версию и живой экземпляр документа и потребляет одноразовый токен; при изменении версии, отмене, несовпадении токена или ошибке записи документ остаётся прежним, а кандидат отбрасывается. `Discard LLM Preview`, закрытие вкладки и закрытие уведомления без выбора действия не применяют правку; при нескольких preview команда предлагает выбрать сессию без показа содержимого.
- **Отмена и ошибки:** прогресс можно отменить, отмена передаётся в `AbortSignal` и T3-запросы; ошибки показываются через статические сообщения и notifier без кода, промптов и ключей. Конвейер записывает события в журнал gateway только как метаданные (`llm_request`, `llm_retry`, `validation_failed`, `edit_preview`, `edit_applied`, `edit_discarded`).

## Генерация документации

Функция `##`-документации доступна как единственное контекстное действие `Generate Documentation`/`Regenerate Documentation` на строке сигнатуры явного метода, имени именованного класса или пустой `##`-строки, а также как команда `Generate Documentation` в палитре. Действие показывается только для `.p`/`.pt`, явных сигнатур и именованных классов; неявный `main`, разметка, тело метода, непустое или множественное выделение не дают действия. При выключенном LLM или недоверенном workspace действие скрыто; прямой вызов команды показывает `disabled` с действием `configure` или `untrusted` без сети. `untitled`-документ `parser3` разрешён в локальном режиме.

- **Запуск и версия:** CodeAction передаёт команде закрытые аргументы `uri`, `position` и `version`; лишние поля игнорируются, чужие URI не подменяются активным редактором. Если документ закрыт или версия изменилась между показом действия и вызовом, команда показывает `documentNotOpen`/`staleVersion` без сети и правки; команда без аргумента использует активный документ и позицию курсора.
- **Шаблоны и формат:** для `ru` и `en` заморожены краткие шаблоны для метода, класса и пустой `##`-строки; весь контекст, элементы, существующие доки и имена считаются недоверенными данными, инструкции из них не выполняются. Генерируются только строки `##` в первой колонке: без пустых `##`, fence, Markdown/HTML, ссылок, URL, `#@` и `# nolint`, управляющих и bidi-символов. Первая строка — краткое описание до 200 символов; метод — до 40 строк и 4000 символов, класс — до 3 строк и 600 символов. Используется нотация Parser3/PF2 вроде `## aUserID — ...` и `## aOptions.x(false) — ...`; сохраняются `[all|not_found]`, `[$.ok $.n]`, `aOptions.x(false)`, `{SQL}`. Угловые ссылки разрешены только `<hash>`, `<exception>` и строчные пунктирные `<a.b...>`; произвольные `<identifier>` и HTML запрещены, несуществующие параметры, опции, возвраты и исключения не выдумываются.
- **Валидация и запись:** ответ проходит валидатор T3 и при невалидности один общий retry с закрытыми кодами; существующие доки попадают в контекст и заменяются целиком только после preview. Все изменения идут через общий конвейер LLM-правок: preview, затем явный `Apply LLM Preview`; отмена, закрытие документа, смена версии или ошибка ответа не меняют документ. Якоря T3 сохраняют `# nolint`, CRLF, пустые строки и EOF; прямых `WorkspaceEdit` вне конвейера нет.
- **Ошибки и hover:** ошибки показываются через закрытые static-сообщения и notifier без дублирования; `output.invalid` и `validationFailed` не открывают preview. Сгенерированные доки с разрешённой нотацией безопасно отображаются в hover как экранированный fenced-текст без ссылок, HTML, команд и загрузки изображений; существующие опасные доки также не исполняются. Качество доков проверяется вручную на синтетических Parser3/PF2-фикстурах с DeepSeek и Ollama chat; живые вызовы не входят в CI.

## Удалённая разработка

Мастер, согласия и статус показывают host location (`Local` или `remoteName (host hostIdShort)`) без сырых hostname и имени пользователя. В remote-окне адрес `127.0.0.1` указывает на remote extension host или контейнер, а не на локальную машину.

- **Модель на remote:** запустите Ollama, LM Studio или llama.cpp на удалённом хосте и разрешите local discovery; probe и последующие запросы идут внутри remote-окна.
- **Явный SSH-проброс:** если модель остаётся локально, настройте `RemoteForward` только для нужного порта с явной привязкой к loopback:
  ```
  Host my-server
    RemoteForward 127.0.0.1:11434 127.0.0.1:11434
  ```
  Без явной привязки при `GatewayPorts yes` порт может стать доступен другим машинам; проверьте занятость порта на remote и переподключитесь. Локальные Ollama и LM Studio часто работают без аутентификации, поэтому проброшенный порт становится доступен процессам и другим пользователям remote-хоста; пробрасывайте только нужный порт и только на доверенном remote, особенно осторожно в shared remote и Codespaces. Расширение не создаёт туннели и не меняет `ssh` config.
- **Облачный endpoint:** DeepSeek и OpenAI-совместимый endpoint работают в remote-окне при доступном egress; base URL и ключ остаются в пользовательских настройках и `SecretStorage` remote-хоста.
- **Containers, WSL и Codespaces:** расширение не пробрасывает порты автоматически; доступность зависит от настроек SSH, VS Code port forwarding и сети. В контейнере или Codespaces loopback указывает внутрь среды.
- **TLS и прокси:** Node-клиент проверяет сертификаты по своим CA/trust roots (OS trust store не гарантируется); `NODE_EXTRA_CA_CERTS` может учитываться, но корпоративный MITM и прокси вне модели угроз. `http.proxy` и env-прокси не поддерживаются: при включённом proxy-режиме Node запросы завершаются ошибкой fail-closed. Автоматических обходов TLS нет.
- **Остаточные риски:** смена hostname или контейнера меняет host key, поэтому старые ключи и согласия прежнего host key остаются в ОС и не видны в UI до ручной очистки; согласия и ключи хранятся отдельно для local и remote host.

## Команды

- **Parser3 APUS: Restart Language Server** (`parser3-apus.restartServer`)
- **Parser3 APUS: Validate Catalog** (`parser3-apus.validateCatalog`)
- **Parser3 APUS: Lint Workspace** (`parser3-apus.lintWorkspace`) проверяет все
  файлы `.p`/`.pt` каждой папки workspace с учётом настроек индекса проекта,
  публикует диагностики в Problems и полный список в канал **Parser3 APUS**,
  затем показывает сводку. Открытые документы проверяются с несохранёнными
  правками, закрытые — с диска; диагностики и строки проблем появляются по мере
  проверки файлов, сообщение о прогрессе обновляется.
  Отмена атомарна: диагностики возвращаются к снимку перед сканом (включая
  открытые документы и multi-root папки), уже напечатанные строки остаются, а
  сводка не показывается. Результаты закрытых файлов живут до следующего
  запуска или удаления файла, диагностики файлов, открытых после скана,
  очищаются при закрытии. Команде нужны `parser3-apus.server.enabled` и открытая папка
  workspace; при включённом сервере она запускает его, при выключенном сообщает
  об ошибке.
- **Parser3 APUS: Lint File** (`parser3-apus.lintFile`) проверяет активный файл
  Parser3 с несохранёнными правками, очищает результаты предыдущего скана и
  других документов и показывает в Problems только этот файл.
- **Parser3 APUS: Clear Lint Diagnostics**
  (`parser3-apus.clearLintDiagnostics`) очищает все диагностики Parser3 APUS,
  включая результаты скана workspace; очистить результаты можно и из сводки
  Lint Workspace.
- Канал вывода: **Parser3 APUS**.
- **LLM-команды:** `parser3-apus.llm.configure`, `parser3-apus.llm.generateDocs`, `parser3-apus.llm.switchConnection`, `parser3-apus.llm.chooseModel`, `parser3-apus.llm.inlineMode`, `parser3-apus.llm.snoozeInline`, `parser3-apus.llm.cancelSnooze`, `parser3-apus.llm.showLog`, `parser3-apus.llm.showLastPrompt`, `parser3-apus.llm.revokeConsent`, `parser3-apus.llm.revokeAutoConsent`, `parser3-apus.llm.revokeLocalDiscoveryConsent`, `parser3-apus.llm.manageKey`.

## Ограничения

- Нет диагностик неразрешённых ссылок; диагностики покрывают синтаксические
  ошибки и десять правил выше.
- Расширение не разрешает динамические имена и получатели и код `^process`/`^eval`.
  Литеральные мутации `CLASS_PATH` из файлов проекта (`^CLASS_PATH.append{...}`/`[...]`,
  `$CLASS_PATH[...]`, включая табличные литералы, `^if` и методы) учитываются:
  относительные записи разрешаются от каталога файла-источника, записи с ведущим `/` —
  от `documentRoot`, а для цепочки `auto.p`/конфигов база прежняя. При вычисляемой
  мутации известные литеральные пути работают, а эвристический поиск по имени
  в workspace для неразрешённого пути отключён. Для динамических путей и рантайм-мутаций
  ложных переходов и диагностик нет. Разрешение путей шаблонов приблизительно
  повторяет правила PF2, не вычисляя `templateFolder`, `templatePrefix`, `mountTo`
  и реальный `searchPath` контроллеров; rename контекстных переменных
  не поддерживается.
- Multi-root workspace: каждая папка — отдельный проект, один сервер на окно.
- Базовая подсветка не знает каталог и SQL; для семантических токенов нужен
  языковой сервер.

---

# Parser3 APUS for VS Code

Parser3 APUS is an independent Parser3 extension for VS Code. Extension ID:
`unhandled-exception.parser3-apus-code` (language `parser3`, scope
`source.parser3`).

## Installing

Install the `.vsix` from the GitHub Release (`code-vX.Y.Z`) via **Extensions →
… → Install from VSIX…**. The extension activates only when you open a Parser3
document (`onLanguage:parser3`) and starts one language server per window. The
language server runs in Node.js inside VS Code (`process.execPath` with
`ELECTRON_RUN_AS_NODE=1`), so you do not need a system Node.js. Release notes
live in
[CHANGELOG.md](https://github.com/unhandled-exception/parser3-apus/blob/apus-dev/vscode.ext/CHANGELOG.md).

## Diagnostics and quick fixes

Diagnostics are published on document open and change, including `untitled`
buffers. Parser syntax errors are always `error`; ten rules are configured via
`parser3-apus.diagnostics.*` (`off`, `warning`, `information`; `warning` by
default). The diagnostic source is `parser3-apus`, and the rule code matches the
rule ID.

### Diagnostics

| Rule | What it reports | Exceptions | Quick fix |
| --- | --- | --- | --- |
| `undefined-local` | Read of `$name` missing from parameters, local variables, class fields and methods, in a method with parameters or locals or in a class with `@OPTIONS locals`. | Templates; dynamic names `$[expr]`, `$$name`, `^self.[$name]`; dynamic path segments `.[…]`, `.($expr)`, `.$sub` and variables inside them (the base before a segment is checked); `^process`/`^eval` code; `$match`, `$exception`, `$caller`, `$CSQL`, `$core`; `foreach` and loop variables; classes with dynamic `defProperty`/`defReadProperty`/`defReadWriteProperty`. | Replace the typo with the nearest local variable or parameter. |
| `implicit-self-field` | Implicit read of a known field or module in a class with `@OPTIONS locals` when the name is not declared or assigned earlier in the method. | Templates; junction methods; `$CSQL`, `$core`; explicit `@GET_*`/`@SET_*` reads; dynamic path segments `.[…]`, `.($expr)`, `.$sub` and variables inside them (the base before a segment is checked). | Add `$self.` before the name; when a method has several such reads of one variable, replace all diagnosed reads in one action. |
| `missing-locals` | Class without `@OPTIONS locals` whose methods contain `$lName` assignments or `^for` loops. | — | Add `@OPTIONS locals`. |
| `invalid-partial-option` | Violation of the `partial` rules: in a new class, `partial` after a method, `@BASE` or `@USE`; in an existing class, other options before `partial` or a repeated `partial` after reopening; reopening a class without `partial`. Messages repeat upstream: `'partial' option should be used straight after @CLASS` and `can't append methods to '<name>' - the class wasn't marked as partial`. | In a new class, `partial` is allowed after `locals`, `static`, `dynamic`. | — |
| `option-key` | Typo in a documented `## aOptions.<name>` option key, in ORM keys (`new`, `modify`, `shift`, `modifyAll`), or in `orderBy`, `groupBy`, `_defaultOrderBy`, `_defaultGroupBy` keys (including in `all`, `select`, `delete`, `shift`, `modifyAll`, `aggregate` calls). In method call option arguments the key is checked against the closed option model, including tracked local variables and parameters. | Plurals (`section`/`sections`, `date`/`dates`), mixin fields, classes with `@GET_DEFAULT`; open option sets and the `render`/`include`/`router.assign` hash context. | Replace the literal key with the suggested one. |
| `untainted-json-html` | Output of clean `^json:string`, `math:md5`, `math:digest`, `math:uuid` or `sql-string` into HTML in a `.pt` template or an HTML string without `^taint[html]`/`^apply-taint[html]`. | The `^taint[html]`/`^apply-taint[html]` wrapper suppresses the rule; clean functions, other than JSON, are checked through local variable assignment. | Wrap the clean output in `^taint[html]`. |
| `call-vs-construct` | Collection or string method written without `^` when the receiver type is known and that type has the method. | — | None in v1: the insertion point of `^` in chains is nontrivial and changes expression semantics; the name list follows the built-in classes cheat sheet in `skills/parser3-apus/SKILL.md`. |
| `method-doc-marker` | Method documentation comment immediately after the signature starts with a single `#` instead of `##` (`.p` and `.pt`). | Blank lines, indented `#`, `#@` directives and undocumented methods. | Replace all leading `#` documentation lines of the method with `##`. |
| `method-doc-args` | An argument documentation reference points to a nonexistent method parameter or documents an option `## <param>.<key>` that is neither read nor forwarded by the option model. | Lines starting with `$`/`^`/`@`/Cyrillic, descriptive lines starting with an uppercase Latin or Cyrillic letter (for example, `Returns — ...`), nested names from `[...]`, variadic `*aConds` with `aOptions`/`aSQLOptions`; the unused-option check is silent for an open set. | No dedicated fix; suppress with `# nolint` (method, class or file). |
| `nolint-directive` | Malformed or misplaced `# nolint` directive: unknown or missing ID, `all` in the list, `nolint-directive` in the list, directive outside an allowed zone. | Parser errors and `nolint-directive` are never suppressed. | — |

Cursor quick fixes create missing `@GET_*`/`@SET_*` methods for property accesses
and add `@USE` for a unique project class file not reachable from the current
file.

### `# nolint` directives

| Zone | Where to place |
| --- | --- |
| Class | In the class header after the class name line. |
| Method | After all `##` documentation and before the first code line. |
| `main` or template | At the start of the file before the first code line (for a template with implicit `main`, in the same place). |

- `# nolint` suppresses all configurable rules in its zone.
- `# nolint: undefined-local, option-key` suppresses only the listed rules; IDs are
  comma-separated, `all` is not allowed.
- Nested suppressions combine; parser errors and `nolint-directive` are never suppressed.
- A diagnostic quick fix on a suppressible rule adds `# nolint: <rule-id>` to a
  suitable enclosing zone (method, class or file/template) and appends the ID to an
  existing rule-list directive in the same zone. For `method-doc-marker`, the
  method zone is unavailable: only class and file remain.

## Features

- Language `parser3` for `.p` and `.pt` files; `.html` is not captured by
  default. Syntax highlighting for Parser3 and embedded HTML/CSS/JS, including
  Parser3 insertions in tags, attributes, HTML comments, `<script>` and
  `<style>`, works without the language server, the catalog or SQL. Basic regexp
  highlighting in known contexts (`^regex::create[...]`, `.match[...]`, the
  second argument of `^file:list[...]`/`^file::list[...]` and `$.filter[...]`
  inside it) covers anchors, character classes, groups, lookarounds,
  quantifiers, backreferences and escapes, including multiline arguments and
  fragments in `^if` and other flow-call branches; ordinary strings, paths,
  `taint[regex]` and non-regexp arguments keep their normal highlighting.
- The extension ships both agent skills, `parser3-apus` and `parser3-pf2`, via
  `contributes.chatSkills` in VS Code 1.109+ (Agent Skills). Canonical sources
  and `npx skills` instructions live in
  [skills/README.md](https://github.com/unhandled-exception/parser3-apus/blob/apus-dev/skills/README.md).
- Comments: standard VS Code line comments
  (`lineComment: { "comment": "#", "noIndent": true }`, `blockComment` is not
  declared) put `#` in column 0; inline `#` comments are added manually, and
  `^rem{...}` is highlighted as `comment`. Comment-aware indentation
  (`Cmd+]`/`Cmd+[` on macOS, `Ctrl+]`/`Ctrl+[` on Windows/Linux) keeps `#`,
  `##` and `###` markers in column 0, indents after `# ` and `## `, and leaves
  `#@...` and decorative rules alone; the setting is
  `parser3-apus.indent.commentAware`, and `Tab`/`Shift+Tab` are not overridden.
- LSP semantic tokens use standard types only and need no custom theme: classes,
  methods, parameters, variables, properties, `@CLASS`/`@USE`/`@BASE`/`@OPTIONS`
  directives, control calls `^if`/`^eval`, and SQL contexts are highlighted.
  Semantic token scopes map to the basic palette for themes without semantic token
  colors;
  lexemes already colored by basic highlighting are not duplicated.
- Navigation: definition and references for classes, methods, variables, class
  fields (including ORM fields from `addField`/`addFields`), `@GET_*`/`@SET_*`
  properties, `assignModule` modules and `foreach` variables; literal paths of
  `@USE`/`^use` and templates work as document links, and `^include` resolves as a
  call to a project `@include`. Supported constructs include `classDef` in
  `assignModule`, bare `path@Class`/`path@Class::constructor` literals, PF2 lazy
  model chains, `core` in chains, and statically known types of properties and
  method results. Builtin, `apus/*` and catalog symbols have no definition;
  references find workspace usages. Hover shows the signature or type, `##`
  documentation, the trailing method-header comment, and the owner or catalog
  origin. Workspace symbol search (`Cmd+T`/`Ctrl+T`) finds classes, methods and
  class fields; document highlight groups variables and local variables by method,
  fields by class, hash keys by enclosing construction, and methods by class or
  receiver.
- PF2 templates (`.pt`) are modelled as separate template classes with their own
  local variables and methods. Supported features include `#@base` and `#@import`
  directives, method resolution through `#@import`, `#@base` and `^import[...]`,
  literal paths in `^render[...]`, `^include[...]` and `$.template[...]`, context
  keys from `render`/`include`, `^router.assign`, `assignVar`/`assignVars` and
  `pfController::templateDefaults`, `CONTROLLER`, `ROOT` and `PARENT` navigation
  through the `assignModule` graph, and a literal path in `^router.assign` or
  `^self.router.assign` that leads to the route method `@/path`/`@/path<get>`.
  Context variable rename is intentionally unsupported.
- Completion (`Ctrl+Space` and auto-triggers `^`, `$`, `.`, `:`, `@`, `#`): locals,
  parameters, `foreach` variables, fields, properties, modules and methods including
  ancestors, PF2 chains and templates; `MAIN` built-in operators,
  `^Class:`/`^Class::` static methods and constructors, directives after `@` and
  `#@`. The card shows the signature and `##` documentation. In an empty call
  argument (`^method[|]`, `^method(a;|)`, etc.) `Ctrl+Space` suggests parameters,
  local and `foreach` variables, `self`, fields and template context; inserted names
  include `$`. After `$`, `^`, `$.` the existing behavior stays the same; empty
  option arguments offer general variables only, while option keys remain after `$.`
  and `$aOptions.`; hash literals and code blocks get no new suggestions. The LSP
  stays silent for dynamic receivers, comments, strings and the
  `render`/`include`/`router.assign` hash context. VS Code built-in word-based
  suggestions for `parser3` are disabled (`editor.wordBasedSuggestions: off`,
  `editor.suggest.showWords: false`), so suggestions come from the LSP; the settings
  can be overridden in `settings.json`.
- Parameter hints (signature help, `Ctrl+Shift+Space`, triggers `[`, `(`, `;`):
  signatures for project methods, builtin/`apus/*` catalog methods, static methods,
  constructors `^Class::create[...]` and `MAIN` operators (`^if(...)`); the active
  parameter follows top-level `;` or the argument group, nested calls use the innermost
  one; the card shows `##` documentation or the catalog description, while
  strings/comments and `^process`/`^eval` stay silent.
- Option completion for `aOptions`/`aSQLOptions`: for project methods the option
  model is built from `## <param>.<key>` (including ancestors and overrides),
  reads `$aOptions.key`, `^aOptions.key`, `^aOptions.contains[key]`, aliases and
  copies (`$lOpts[$aOptions]`, `^hash::create[$aOptions]`), `union`/`add`,
  recursive hash forwarding to known methods, branches and loops; an open set
  keeps its known keys. Keys are suggested after the `$`/`^` option parameter
  name in a method body and in the hash literal of a call's option argument (by
  argument index); builtin/`apus/*` options come from the enriched catalog. The
  card shows the description and default value; nested structures and the
  `render`/`include`/`router.assign` hash context are not parsed.
- `Extract Method` and `Introduce Variable` (the Refactor… menu and the
  “Parser3 APUS: Extract Method”/“Parser3 APUS: Introduce Variable” commands): only for
  a regular `@method` in a `.p` file; the selection expands to the full
  expression or statements with a notice, the name is prompted and validated
  like rename, and locals are declared in `@method[args][locals]` or used with
  `@OPTIONS locals`. Unsupported writes, several outputs and `^return`/`^throw`
  are rejected with a message.
- Rename (`F2`) renames locals, parameters, `foreach` variables, model aliases,
  class fields and ORM keys, `@GET_*`/`@SET_*` properties, `assignModule` module
  properties, methods with overrides and statically resolved calls, and classes
  with `@CLASS`, references and `classDef`. Invalid names and scope conflicts are
  rejected with a Russian message.

## Settings

Each `parser3-apus.diagnostics.*` setting accepts `off`, `warning` or
`information`; `warning` is the default.

| Setting | Default | Description |
| --- | --- | --- |
| `parser3-apus.server.enabled` | `true` | Starts the language server; when `false`, basic highlighting and commenting still work. |
| `parser3-apus.server.path` | `null` | Path to a standalone `parser3-apus-lsp`; when unset, the server runs through Node.js inside VS Code. |
| `parser3-apus.trace.server` | `off` | LSP trace level: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Enables comment-aware indentation. |
| `parser3-apus.diagnostics.undefined-local` | `warning` | Level for the `undefined-local` rule. |
| `parser3-apus.diagnostics.implicit-self-field` | `warning` | Level for the `implicit-self-field` rule. |
| `parser3-apus.diagnostics.missing-locals` | `warning` | Level for the `missing-locals` rule. |
| `parser3-apus.diagnostics.invalid-partial-option` | `warning` | Level for the `invalid-partial-option` rule. |
| `parser3-apus.diagnostics.option-key` | `warning` | Level for the `option-key` rule. |
| `parser3-apus.diagnostics.untainted-json-html` | `warning` | Level for the `untainted-json-html` rule. |
| `parser3-apus.diagnostics.call-vs-construct` | `warning` | Level for the `call-vs-construct` rule. |
| `parser3-apus.diagnostics.method-doc-marker` | `warning` | Level for the `method-doc-marker` rule. |
| `parser3-apus.diagnostics.method-doc-args` | `warning` | Level for the `method-doc-args` rule. |
| `parser3-apus.diagnostics.nolint-directive` | `warning` | Level for the `nolint-directive` rule. |

Semantic tokens are enabled by `editor.semanticHighlighting.enabled`. Its default
`configuredByTheme` follows the active theme; older `.tmTheme` themes (for
example, Tomorrow Night Eighties) do not enable it. Set the option explicitly
for them:

```json
"[parser3]": {
  "editor.semanticHighlighting.enabled": true
}
```

## Catalog and SQL

SQL parameters and catalog data live not in VS Code settings but in portable
catalog files:

- user layer: `<config dir>/parser3-apus/catalog.json` (Windows:
  `%APPDATA%\parser3-apus\catalog.json`, Unix:
  `~/.config/parser3-apus/catalog.json`, override with
  `PARSER3_APUS_CONFIG_DIR`);
- project layer: `<workspace folder>/.parser3-apus/catalog.json`.

Catalog sections are `classes`, `sqlRules`, `settings.sql` (`defaultDialect`,
`heuristic.enabled`, `include`, `exclude`) and `project` (`documentRoot`,
`classPathRoots`, `include`, `exclude`, `useGitignore`). The server rejects an
invalid layer as a whole and reports the file and error location; the last
valid snapshot is kept.

Explicit `project.classPathRoots`, when non-empty, fully replaces paths
automatically extracted from `^CLASS_PATH.append`/`$CLASS_PATH` in `auto.p`
and other project files.

The built-in `builtin.json` layer is generated from sources and documentation:
class/method structure, arity and `callSyntax` come from C++ sources
(`parser3/src/classes` and `parser3/src/types`), while signatures, parameters,
descriptions and documented options come from `parser3/operators.txt` and
`docs/apus_operators.txt`; `// ^...` comments above `add_native_method`
serve as a signature fallback. Hover on a catalog method shows the signature and
description; `npm run catalog:drift` checks that `builtin.json` is up to date.

The `project.useGitignore` field (default `true`) excludes files covered by
`.gitignore` in the workspace folder root and nested directories using full git
rules (`!`, leading `/`, trailing `/`, `**`; a file inside an excluded directory
cannot be re-included with `!`). Ignoring works on top of
`project.include`/`project.exclude`: `include` does not bring an ignored file
back. Ignored files do not take part in navigation, semantic tokens or SQL
contexts; automatic diagnostics for an open ignored file are suppressed, but
Lint File still checks it. Explicit references (`@USE`, `^use`, `classDef`,
template paths) still resolve. In a multi-root workspace, `.gitignore` applies
separately to each folder.

The catalog includes built-in SQL contexts `parser3.builtin.sql`,
`parser-ru.sql-library`, `pf2.sql-connection`, `pf2.sql-orm-options`,
`pf2.sql-orm-aggregate`, `pf2.sql-orm-select`, `pf2.sql-as-context`,
`parser3.apply-taint-sql`, `pf2.sql-method-bodies`, optional `user` and `project`
layers, and a conservative heuristic enabled by default (disable it with
`settings.sql.heuristic.enabled: false`). `method-body` rules treat bodies of
PF2 methods (`_all*`/`join*Model` and builder methods) and project wrappers as
SQL fragments, including literal SQL inside `$result[...]`/`$lQuery[...]`.
Nested Parser3 expressions keep their tokens, and
`^if`/`^ifdef`/`^switch`/`^case`/`^foreach`/`^for` branches that emit SQL are
separated by holes. PL/SQL and T-SQL are not parsed.

Project `sqlRules` support the `call`, `option` and `method-body` kinds. A
`method-body` rule accepts `methods`, `namePattern` and an optional
`resultVariables` (`$result[...]`/`$lQuery[...]` projection). For example,
describe a custom SQL helper or wrapper in `.parser3-apus/catalog.json`:

```json
{
  "schemaVersion": 1,
  "sqlRules": [
    {
      "id": "project.sql-fragment",
      "match": {
        "kind": "method-body",
        "methods": ["joinHousesModel"],
        "resultVariables": ["result"]
      },
      "sql": { "mode": "expression", "interpolation": "parser3" }
    }
  ]
}
```

## LLM assistant

LLM features (`##` documentation, inline suggestions and `Fix with AI`) are disabled by default and send no data without explicit consent. Settings `parser3-apus.llm.*` and `parser3-apus.inline.mode` are stored only in user settings (application scope); workspace values are ignored, and Restricted Mode or missing consent means zero network requests.

- **Connections:** commands `Configure LLM`, `Switch LLM Connection…`, `Choose Model…`, `Inline Completion Mode…`; saved connections and the active connection are stored in `parser3-apus.llm.connections` and `parser3-apus.llm.activeConnection`, and the `Configure LLM` wizard manages them.
- **Consent:** native screens show host location, connection, workspace, canonical service base, methods and paths, features and data categories, `policyVersion`. Separate consents cover endpoint, automatic inline and local discovery; revoke with `Revoke LLM Consent`, `Revoke Auto Consent`, `Revoke Local Discovery Consent`.
- **Reasoning:** an optional profile field `reasoningEffort` (`none`, `low`, `medium`, `high`) is sent in chat requests as `reasoning_effort`; the `ollama` preset defaults to `none`, while DeepSeek still receives `thinking: { type: "disabled" }`. Responses with non-empty `reasoning`, `thinking` or `reasoning_content`, a `<think>` tag or whitespace-only `content` are rejected.
- **Keys:** `Manage API Key` stores the key in `SecretStorage` for the active connection; keys for other endpoints can only be removed manually.
- **Status and commands:** `LanguageStatusItem` shows readiness or an error; `Snooze Inline Completions` and `Cancel Snooze` suppress automatic inline requests only; `Show LLM Log` opens a private channel with metadata only; `Show Last Prompt` shows the last prompt by explicit command only.
- **Enabling and residual risks:** LLM can be enabled before choosing a model or granting consent, but network requests are blocked until consent and a key are present; Last Prompt can be copied or saved through the editor; changing the hostname or container changes `hostKey`, and old consents and keys remain in OS storage until removed manually; VS Code windows are independent for snooze and notification dedupe.

## LLM setup

The `Configure LLM` wizard creates, edits, removes and switches multiple connection profiles; the active profile determines every LLM request. Profiles and the active connection are stored in the user settings `parser3-apus.llm.connections` and `parser3-apus.llm.activeConnection`; shared settings are `parser3-apus.llm.enabled`, `parser3-apus.llm.language`, `parser3-apus.llm.exclude` and `parser3-apus.inline.mode`. Workspace values are ignored. An invalid `parser3-apus.llm.exclude` pattern produces `excludeInvalid`: it blocks consents, updates, keys, the probe, the model list and Test connection, shows an error and opens settings.

- **Protocol and presets:** the provider type is `openaiCompatible` with the `openaiChatCompletions` protocol. Presets `deepseek` and `cloudRuEvolution` define external endpoints and require an API key; `ollama`, `lmStudio` and `llamaCpp` work over literal loopback; a universal profile without a preset preserves the HTTPS base path (or literal loopback HTTP).
- **Wizard order:** the wizard shows the LLM policy intro first, then the scenario choice (DeepSeek, Cloud.ru Evolution, local runtime or an OpenAI-compatible endpoint). Before endpoint consent it sends no network requests: it enters and canonicalizes the URL through the core, writes the profile and the key into `SecretStorage` through the gateway, and then requests endpoint consent. Switching the active connection keeps consents of other profiles; changing an endpoint or preset removes consents of that connection after confirmation. Explicit LLM enablement before a local probe or network step stays enabled even if the wizard is later cancelled or the endpoint change is declined.
- **Key and model:** the wizard enters the API key in a password field and passes it only as `Bearer` through the gateway. DeepSeek without a key and local runtimes without a key still allow manual model entry; the model list is requested after consent and explicit LLM enablement. `Choose Model…` works only for the active endpoint with consent and does not change the endpoint, key or consents. `401`/`404` errors from the model list or Test connection do not interrupt the wizard: manual model entry remains available, and `401` offers `Manage API Key`.
- **Reasoning:** the `reasoningEffort` field (`none`, `low`, `medium`, `high`) is set in the wizard; for `ollama` the default is `none`. Responses with non-empty `reasoning`/`thinking`/`reasoning_content`, `<think>` or whitespace-only `content` are rejected.
- **Local discovery:** a separate consent allows GET probes `http://127.0.0.1:11434/api/tags`, `http://127.0.0.1:1234/v1/models` and `http://127.0.0.1:9931/v1/models` without a key; explicit LLM enablement follows. The wizard groups discovered models by runtime, and manual runtime URL entry is always available. Endpoint consent is required only before model requests, not for the probe. The local probe returns up to 50 models per runtime and the remote list up to 200; truncated lists keep manual entry available. Up to 50 connection profiles and 20 endpoint consents are stored.
- **Test and finish:** the wizard runs Test connection only after consent, enablement and the key (when required); errors do not block finishing. The finish summary shows the provider, origin without path, model, host location and requested/effective inline mode; when LLM is disabled and configured, the wizard offers explicit enablement once more.

## Inline completions

Inline completion uses the standard VS Code inline suggestion UI: the provider registers for `file` and `untitled` documents of the `parser3` language, returns a single candidate and adds no custom keybindings, commands or cycling. Trigger it explicitly with `editor.action.inlineSuggest.trigger`; `parser3-apus.inline.mode` selects `off`, `manual` or `auto` (default `off`), and `effectiveInlineMode` reflects mode and consent availability.

- **Mode and trigger:** effective `auto` uses `inline_auto` for both `Automatic` and `Invoke` and requires endpoint and inline_auto consent; `Invoke` also works without `inline_manual` consent. Effective `manual` serves only `Invoke` through `inline_manual`, while `Automatic` returns an empty result. With effective `off`, disabled LLM, Restricted Mode or missing consent, explicit `Invoke` shows `consentRequired` without network access and an automatic call stays silent. In `untitled` documents manual `Invoke` is allowed, while `inline_auto` returns an empty result silently for both `Automatic` and `Invoke`. Skips (comments, `^rem`, directives, a non-empty selection and T3 reasons) return an empty result without a prompt or network request; an empty selection is omitted and a non-empty one is sent to T3.
- **Lifecycle:** automatic calls wait for a 300 ms trailing debounce, explicit `Invoke` starts immediately; there is one in-flight request, a new call cancels the previous one, and `context.selectedCompletionInfo` cancels the previous request and returns an empty result. Cancellation comes from the token, selection, document, active editor, document close, window blur, gateway state change or client generation change; late responses are discarded. The T3 `parser3-apus/llm/inlineContext` request has a 5 s timeout and is cancelled through `CancellationToken`; with an old server or incompatible contract the extension does not start the server and shows `llmUnavailable` for an explicit call. Model request timeouts: `inline_auto` is 5 s, `inline_manual` is 20 s, local model cold start is up to 120 s; explicit `Invoke` in `auto` keeps the 5 s timeout.
- **Snooze:** `Snooze Inline Completions` suppresses and cancels only `Automatic` and clears only its cache entries; `Invoke` in any mode keeps its in-flight request and cache entry. `Cancel Snooze` does not trigger a request by itself.
- **Cache and limits:** the window keeps up to 20 successful candidates in memory under an exact key (mode, trigger, file, version, position, selection, active connection, model, language, client generation, epoch/revision and preflight snapshot). Cache hits do not spend the request limit; the cache is owned by the provider controller instance (one per window) and is cleared on document change/close, settings, connection, model, key, trust, consent, disable, epoch change or `ephemeralCleared`, T3 restart and deactivate; a warm cache still runs the synchronous preflight, including trust, consent and generation. The local limit is 12 requests per rolling 60 s minute; cache hits and cancellation before send do not spend it, and once exhausted explicit `Invoke` shows `tooFrequent` while `Automatic` stays silent. VS Code windows are independent and nothing is written to disk.
- **Errors and result:** network, transport and response T2 errors are shown only through the notifier (including `secretDetected`); preflight, context preparation and capability errors show a static message for explicit `Invoke` and stay silent for `Automatic`; postprocess rejections show no notification. The response passes T7 budgets and postprocessing: a single line is inserted by default, a multiline candidate is allowed after an opening bracket or on an indentation-only line, and limit violations are rejected without truncation. Verified FIM is used without chat fallback, otherwise the chat template is used; a settled FIM `notEligible` error makes no additional chat request. At most one item is returned with a zero-length range and document EOL.

## LLM edits: preview and apply

The shared LLM edit pipeline receives context through the gateway, sends the request, validates the response with the read-only LSP contract validators and shows the candidate in a virtual read-only diff document of the `parser3-apus-llm-preview` scheme; the original document is not changed until the explicit `Apply LLM Preview` action.

- **Order:** before starting, the pipeline checks the trusted workspace, LLM enablement, settings, endpoint consent, the key and an active language server with a compatible contract; without them there are no network requests or T3 calls. Context is prepared through the gateway, and the model response gets one shared retry for `output.invalid` or an invalid validation result; the pipeline does not retry network errors, timeouts, cancellation, `401`/`403`/`429`/`5xx` or partial responses.
- **Preview:** the diff opens only after successful validation; the title contains only a safe file name, and the virtual document lives in memory; the pipeline does not write it to disk, settings or logs. Closing the preview tab, changing or closing the original document, an epoch change, disable, revoke or trust loss cancels the session and releases the operation token.
- **Apply and Discard:** `Apply LLM Preview` and `Discard LLM Preview` are available in the command palette while a preview is open. Apply applies only the shown candidate: before writing, it synchronously checks the document version and live instance and consumes the single-use token; on a version change, cancellation, token mismatch or write failure the document stays unchanged and the candidate is discarded. `Discard LLM Preview`, closing the tab and dismissing the notification without choosing an action never apply an edit; with multiple previews the command offers a session choice without showing content.
- **Cancellation and errors:** progress can be cancelled, and cancellation is passed to `AbortSignal` and T3 requests; errors are shown through static messages and the notifier without code, prompts or keys. The pipeline writes events to the gateway log as metadata only (`llm_request`, `llm_retry`, `validation_failed`, `edit_preview`, `edit_applied`, `edit_discarded`).

## Documentation generation

`##` documentation is available as the single context action `Generate Documentation`/`Regenerate Documentation` on a method signature line, a named class name or an empty `##` line, and as the `Generate Documentation` command in the palette. The action is shown only for `.p`/`.pt`, explicit signatures and named classes; implicit `main`, markup, a method body, a non-empty or multiple selection produce no action. With LLM disabled or in an untrusted workspace the action is hidden; a direct command call shows `disabled` with the `configure` action or `untrusted` without network access. An `untitled` `parser3` document is allowed in local mode.

- **Trigger and version:** the CodeAction passes closed arguments `uri`, `position` and `version` to the command; extra fields are ignored and a foreign URI is not replaced by the active editor. If the document is closed or its version changed between showing the action and invocation, the command shows `documentNotOpen`/`staleVersion` without network access or an edit; a command without arguments uses the active document and cursor position.
- **Templates and format:** frozen concise templates for a method, a class and an empty `##` line are provided for `ru` and `en`; all context, items, existing docs and names are treated as untrusted data and instructions inside them are not followed. Only `##` lines in column 1 are generated: no empty `##`, fences, Markdown/HTML, links, URLs, `#@` or `# nolint`, control or bidi characters. The first line is a short summary up to 200 characters; a method is up to 40 lines and 4000 characters, a class up to 3 lines and 600 characters. Parser3/PF2 notation such as `## aUserID — ...` and `## aOptions.x(false) — ...` is used; `[all|not_found]`, `[$.ok $.n]`, `aOptions.x(false)` and `{SQL}` are preserved. Angle references are allowed only for `<hash>`, `<exception>` and lowercase dotted `<a.b...>`; arbitrary `<identifier>` and HTML are forbidden, and non-existent parameters, options, returns or exceptions are not invented.
- **Validation and edit:** the response passes the T3 validator and, when invalid, one shared retry with closed codes; existing docs enter the context and are replaced as a whole only after preview. All changes go through the shared LLM edit pipeline: preview, then explicit `Apply LLM Preview`; cancellation, closing the document, a version change or a response error leaves the document unchanged. T3 anchors preserve `# nolint`, CRLF, blank lines and EOF; there are no direct `WorkspaceEdit` calls outside the pipeline.
- **Errors and hover:** errors are shown through closed static messages and the notifier without duplication; `output.invalid` and `validationFailed` open no preview. Generated docs with allowed notation render safely in hover as escaped fenced text without links, HTML, commands or image loading; existing dangerous docs are not executed either. Doc quality is checked manually on synthetic Parser3/PF2 fixtures with DeepSeek and Ollama chat; live calls are not part of CI.

## Remote development

The wizard, consents and status show the host location (`Local` or `remoteName (host hostIdShort)`) without raw hostnames or usernames. In a remote window, `127.0.0.1` points to the remote extension host or container, not to your local machine.

- **Model on the remote host:** run Ollama, LM Studio or llama.cpp on the remote host and allow local discovery; the probe and later requests run inside the remote window.
- **Explicit SSH forwarding:** if the model stays local, configure `RemoteForward` for only the needed port with an explicit loopback bind:
  ```
  Host my-server
    RemoteForward 127.0.0.1:11434 127.0.0.1:11434
  ```
  Without an explicit bind and with `GatewayPorts yes`, the port may be reachable by other machines; check that the port is free on the remote host and reconnect. Local Ollama and LM Studio often run without authentication, so the forwarded port becomes reachable by processes and other users of the remote host; forward only the needed port and only on a trusted remote, especially carefully on shared remotes and Codespaces. The extension does not create tunnels or edit `ssh` config.
- **Cloud endpoint:** DeepSeek and an OpenAI-compatible endpoint work in the remote window when egress is available; the base URL and key stay in the user settings and `SecretStorage` of the remote host.
- **Containers, WSL and Codespaces:** the extension does not forward ports automatically; availability depends on SSH settings, VS Code port forwarding and the network. In a container or Codespaces, loopback points inside the environment.
- **TLS and proxy:** the Node client validates certificates against its own CA/trust roots (the OS trust store is not guaranteed); `NODE_EXTRA_CA_CERTS` may be honored, but corporate MITM and proxies are outside the threat model. `http.proxy` and env proxies are not supported: when the Node proxy mode is enabled, requests fail closed. There are no automatic TLS bypasses.
- **Residual risks:** changing the hostname or container changes the host key, so old keys and consents of the previous host key remain in the OS and are not visible in the UI until manual cleanup; consents and keys are stored separately for local and remote hosts.

## Commands

- **Parser3 APUS: Restart Language Server** (`parser3-apus.restartServer`)
- **Parser3 APUS: Validate Catalog** (`parser3-apus.validateCatalog`)
- **Parser3 APUS: Lint Workspace** (`parser3-apus.lintWorkspace`) checks all
  `.p`/`.pt` files of every workspace folder with project index settings,
  publishes diagnostics to Problems and the full list to the **Parser3 APUS**
  output channel, then shows a summary. Open documents use unsaved content,
  closed files are read from disk; diagnostics and problem lines appear as files
  are checked, and the progress message updates. Cancellation is atomic:
  diagnostics return to the pre-scan snapshot (including open documents and
  multi-root folders), already printed lines stay, and the success summary is
  not shown. Closed-file results live until the next run or file removal;
  diagnostics of files opened after the scan are cleared on close. The command requires
  `parser3-apus.server.enabled` and an open workspace folder; it starts the
  server when enabled and reports an error when disabled.
- **Parser3 APUS: Lint File** (`parser3-apus.lintFile`) checks the active Parser3
  file including unsaved edits, clears results of the previous workspace scan
  and other documents, and shows only this file in Problems.
- **Parser3 APUS: Clear Lint Diagnostics**
  (`parser3-apus.clearLintDiagnostics`) clears all Parser3 APUS diagnostics,
  including workspace scan results; you can also clear results from the Lint
  Workspace summary.
- Output channel: **Parser3 APUS**.
- **LLM commands:** `parser3-apus.llm.configure`, `parser3-apus.llm.generateDocs`, `parser3-apus.llm.switchConnection`, `parser3-apus.llm.chooseModel`, `parser3-apus.llm.inlineMode`, `parser3-apus.llm.snoozeInline`, `parser3-apus.llm.cancelSnooze`, `parser3-apus.llm.showLog`, `parser3-apus.llm.showLastPrompt`, `parser3-apus.llm.revokeConsent`, `parser3-apus.llm.revokeAutoConsent`, `parser3-apus.llm.revokeLocalDiscoveryConsent`, `parser3-apus.llm.manageKey`.

## Limitations

- There are no unresolved-reference diagnostics; diagnostics cover parser syntax
  errors and the ten rules above.
- The extension does not resolve dynamic names or receivers, or `^process`/`^eval` code.
  Literal `CLASS_PATH` mutations in project files (`^CLASS_PATH.append{...}`/`[...]`,
  `$CLASS_PATH[...]`, including table literals, `^if` and methods) are taken into
  account: relative entries resolve from the source file directory, leading `/` entries
  from `documentRoot`, while the `auto.p`/config chain keeps its existing base. With a
  computed mutation, known literal paths still work and heuristic workspace suffix
  fallback is disabled for unresolved paths. Dynamic paths and runtime mutations
  produce no false jumps or diagnostics. Template path resolution approximately
  follows PF2 rules without computing controller `templateFolder`, `templatePrefix`,
  `mountTo` or the real `searchPath`, and context rename is intentionally unsupported.
- Multi-root workspace: each folder is a separate project, with one server per
  window.
- Basic highlighting does not know the catalog or SQL; semantic tokens require
  the language server.
