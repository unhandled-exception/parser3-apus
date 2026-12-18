# Parser3 APUS for VS Code

Parser3 APUS is an independent Parser3 extension for VS Code. Extension ID:
`unhandled-exception.parser3-apus-code` (language id `parser3`, scope
`source.parser3`).

## Installing

Install the `.vsix` from the GitHub Release (`code-vX.Y.Z`) via **Extensions →
… → Install from VSIX…**. The extension activates only when you open a Parser3
document (`onLanguage:parser3`) and starts one language server per window.

The bundled language server runs inside VS Code's built-in Node
(`process.execPath` with `ELECTRON_RUN_AS_NODE=1`), so you do not need a system
Node.js. For another editor or a system installation, use the standalone
`parser3-apus-lsp` tarball from the release.

## Features

- Language `parser3` for `.p` and `.pt` files (`.html` is not captured by
  default).
- Syntax highlighting for Parser3 and embedded HTML/CSS/JS. The extension
  highlights Parser3 insertions in tags, attributes, HTML comments, `<script>`
  and `<style>`. Highlighting works without the language server, the catalog or
  SQL.
- Basic regexp highlighting works in known Parser3 argument contexts without
  LSP. Regexp scopes cover anchors `^^`/`^$`, character classes, groups and
  lookarounds, quantifiers, backreferences and escapes. Parser3 escapes `^;`,
  `^(`, `^[`, `^#HH` and `$var`/`^call` interpolation do not break argument
  boundaries. The contexts are the first argument of `^regex::create[...]` and
  `.match[...]` calls, the second argument of
  `^file:list[...]`/`^file::list[...]`, and `$.filter[...]` inside that second
  argument. The extension supports multiline regexp arguments, including regexp
  fragments inside `{...}` branches of `^if` and other flow calls, with Parser3
  interpolation preserved. Ordinary strings, paths, `taint[regex]` and
  non-regexp arguments keep their normal highlighting.
- The installed extension ships both agent skills, `parser3-apus` and
  `parser3-pf2`, through `contributes.chatSkills` in VS Code 1.109+ (Agent
  Skills). Canonical sources and `npx skills` instructions for other agents live
  in [skills/README.md](../../../skills/README.md).
- The extension uses standard VS Code line comments:
  `lineComment: { "comment": "#", "noIndent": true }`; `blockComment` is not
  declared. Toggle Line Comment puts `#` in column 0 on every selected line, so
  blocks are commented line by line. Add inline `#` comments manually.
  `^rem{...}` is a call to `MAIN:rem`: its body is still parsed and validated,
  but semantic highlighting styles it as `comment`.
- Comment-aware indentation works through the `Cmd+]`/`Cmd+[` (macOS) and
  `Ctrl+]`/`Ctrl+[` (Windows/Linux) commands. It keeps `#`, `##` and `###`
  markers in column 0 and changes the indentation after `# ` or `## ` on
  comment lines; normal lines indent as usual. It works on a single line, at the
  cursor and on a block. It leaves `#@...` directives and decorative rules
  (`#---...`, `#####...`) untouched. You can disable it with
  `parser3-apus.indent.commentAware` (default `true`); `Tab`/`Shift+Tab` are not
  overridden.
- LSP semantic tokens use standard LSP types only; the extension has no custom
  theme. Tokens cover classes and methods (`class`/`method`, `declaration`,
  `static`, `defaultLibrary`), parameters, variables and properties,
  `@CLASS`/`@USE`/`@BASE`/`@OPTIONS` directives, a whole call head as one
  `method` token (including `^`, the receiver, `::` and the method), control and
  builtin calls `^if`/`^eval` as `keyword`, path strings for `@USE`/`^use`, and
  SQL context tokens (`keyword`, `string`, `number`, `comment`, `operator`).
  Semantic token scopes are mapped to the basic highlighting palette for themes
  without semantic token colors. The extension does not duplicate lexemes that
  basic highlighting already colors (ordinary comments, strings, numbers,
  operators).
- Navigation supports definition and references for classes (`^Class:…`,
  `@BASE`), methods (`^Class:method`, `^Class::method`, `^self.method`,
  `^BASE:method`, `^var.method` with limited local type tracking, inherited
  `@BASE` methods and PF2 mixins such as `assignModule`), variables and class
  fields (parameters, `[locals;...]`, `result`, `@OPTIONS locals`,
  `$self.field`, `$field`, including inherited fields along `@BASE`; the
  receiver in `^var.method` navigates as `$var`), literal `@USE`/`^use` paths
  (resolved relative to the including file, project roots/`classPath`, or a
  unique path suffix in the workspace; ambiguous suffixes show a chooser; the
  whole literal path is a document link) and `^include` (an ordinary call to a
  project `@include`). For a variable without an explicit declaration,
  definition lists every assignment; a variable or field without assignments
  has no definition. Workspace symbol
  search (`Cmd+T`/`Ctrl+T`) finds classes, methods and class fields; local
  variables stay in the document outline. PF2 model chains resolve statically:
  `assignModule` `classDef` literals (`path@Class::constructor`, `path@Class`,
  `Class`, `path`) navigate to the file and class and are document links; lazy
  module properties support definition and references; model `core` links to
  `pfModelChainMixin` and the root model derived from the `assignModule` graph;
  statically known property chains (`^Class::create[...]`,
  `^hash::create[...]`, hash literals and field assignments such as
  `$aOptions.core.tables.services_accounts`) resolve field and hash-key steps;
  model aliases through variables (`$cb[$core.accounts.charges.balances]`) and
  method receivers that are fields (`^CSQL.int`) follow the same static types;
  explicit `@GET_*`/`@SET_*` properties (`$self.TE`, `$TE`) resolve
  getters/setters with references across the class hierarchy; literal
  `^self.addFields[...]`/`^self.addField[...]` entries define ORM fields
  (including accesses inside SQL `{...}` blocks); hash `foreach` callbacks
  (`^hash.foreach[k;v]{...}`) type `$v` from all hash values and resolve
  `$v.field` across them, with `$k`/`$v` scoped to the callback body. Hover
  shows the signature or type, leading `##` lines and the trailing
  method-header comment, and the owner or catalog origin for classes, methods,
  variables, fields, properties, modules, hash keys and foreach variables. The
  extension does not resolve dynamic `^process`/`^eval` code, generated `@GET_*`
  without a literal `assignModule`, dynamic names (`$[expr]`), types from
  arbitrary expressions or method return values, or global variables such as
  `$request:uri`. Builtin, `apus/*` and catalog symbols have no definition;
  references find workspace usages.
  Scope-aware document highlights group variables and locals by method, fields
  by class, hash-key options by enclosing construction, and methods by resolved
  class or receiver.
- Editing and quick fixes: Rename (`F2`) renames locals, parameters, `foreach`
  callback variables, model aliases, class fields and ORM keys,
  `@GET_*`/`@SET_*` properties (getter/setter and usages), `assignModule`
  module properties, methods together with overrides and statically resolved
  calls, and classes (`@CLASS`,
  references and `classDef`, including path-only `classDef` gaining `@NewName`);
  invalid names and scope conflicts are rejected with a Russian message. Cursor
  quick fixes create missing `@GET_*`/`@SET_*` methods for property accesses and
  add `@USE` for a unique project class file not reachable from the current
  file.
- The extension takes SQL contexts from the catalog. The catalog includes the
  builtin contexts `parser3.builtin.sql`, `parser-ru.sql-library`,
  `pf2.sql-connection`, `pf2.sql-orm-options`, `pf2.sql-orm-aggregate`,
  `pf2.sql-orm-select`, `pf2.sql-as-context`, `parser3.apply-taint-sql` and
  `pf2.sql-method-bodies`, optional `user` and `project` layers, and a
  conservative heuristic that is enabled by default (disable it in the catalog
  with `settings.sql.heuristic.enabled: false`). The extension treats method
  bodies matched by `method-body` rules (PF2 `_all*`/`join*Model` and builder
  methods, or project catalog rules) as SQL fragments. These fragments include
  literal SQL inside `$result[...]`/`$lQuery[...]`. Project catalog rules add
  custom wrappers. Nested Parser3 expressions inside SQL bodies keep their
  Parser3 tokens. The extension tokenizes SQL-emitting branches of
  `^if`/`^ifdef`/`^switch`/`^case`/`^foreach`/`^for` as SQL with holes
  separating the branches, while other nested calls remain Parser3 holes. The
  extension does not parse PL/SQL or T-SQL.

## Debugger

The extension ships a `parser3-apus` debugger for `parser3` files. It works
independently of the language server (with `parser3-apus.server.enabled` set to
`false`), supports console scripts and the built-in `httpd` in `sequential` and
`threaded` modes, and provides line breakpoints, `continue`/`pause`, stepping,
call stack, `Locals`/`Self`/`Globals` scopes and read-only value inspection.
Watch/evaluate, `setVariable`, conditional breakpoints and log points are not
supported.

A debugger-enabled `parser3` executable is found in this order: launch/attach
`runtime`, the `parser3-apus.debugger.path` setting,
`${workspaceFolder}/bin/parser3`, or `parser3` in `PATH`. Before launch the
extension checks that the binary is executable and that its `parser3 -h` version
line contains the `debugger` token; builds without `--with-debugger` are
rejected with a clear error explaining how to enable the debugger. For
`attach`, the handshake alone is enough unless `runtime` or the setting is
explicitly configured.

Example configurations:

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "type": "parser3-apus",
      "request": "launch",
      "name": "Parser3: console",
      "mode": "console",
      "program": "${file}",
      "documentRoot": "${workspaceFolder}",
      "args": [],
      "env": {},
      "cwd": "${workspaceFolder}",
      "stopOnEntry": false
    },
    {
      "type": "parser3-apus",
      "request": "launch",
      "name": "Parser3: httpd",
      "mode": "httpd",
      "httpdPort": 8080,
      "httpdMode": "sequential",
      "documentRoot": "${workspaceFolder}",
      "configFile": "${workspaceFolder}/bin/auto.p"
    },
    {
      "type": "parser3-apus",
      "request": "attach",
      "name": "Parser3: attach httpd",
      "debugPort": 9229,
      "debugToken": "${env:APUS_DEBUG_TOKEN}"
    }
  ]
}
```

For `launch`, `program` defaults to the active `parser3` file in `console` mode,
relative paths are resolved against `cwd`, and `documentRoot` defaults to
`${workspaceFolder}` (or `cwd` outside a workspace). `args` is only used in
`console` mode; a non-empty `args` list in `httpd` mode is an error. `httpdPort`
is required in `httpd` mode (1..65535), and `httpdMode` optionally overrides
`$MAIN:HTTPD.mode`. The adapter merges `env` with the parent environment and
then adds its own debug variables, so they cannot be overridden from the launch
configuration. Process stdout/stderr and template output go to the Debug
Console; `attach` leaves output in the server terminal or log.

## Settings

| Setting | Default | Description |
|---|---|---|
| `parser3-apus.server.enabled` | `true` | Start the language server. When `false`, basic highlighting and commenting still work. |
| `parser3-apus.server.path` | `null` | Path to a standalone `parser3-apus-lsp` executable; when unset, the server runs through Node.js built into VS Code. |
| `parser3-apus.trace.server` | `off` | LSP trace level: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Enable comment-aware indent/outdent. |
| `parser3-apus.debugger.path` | `null` | Path to a debugger-enabled `parser3` executable; when unset, discovery checks `<workspace>/bin/parser3` and `PATH`. |

To use semantic tokens, enable `editor.semanticHighlighting.enabled`. Its
default value `configuredByTheme` follows the active theme; older `.tmTheme`
themes (for example, Tomorrow Night Eighties) do not enable semantic
highlighting. For such themes, set the option explicitly for Parser3:

```json
"[parser3]": {
  "editor.semanticHighlighting.enabled": true
}
```

The extension stores SQL settings and catalog data not in VS Code settings but
in portable catalog files:

- user layer: `<config dir>/parser3-apus/catalog.json` (Windows:
  `%APPDATA%\parser3-apus\catalog.json`, Unix: `~/.config/parser3-apus/catalog.json`,
  override with `PARSER3_APUS_CONFIG_DIR`);
- project layer: `<workspace folder>/.parser3-apus/catalog.json`.

The catalog has the sections `classes`, `sqlRules`, `settings.sql`
(`defaultDialect`, `heuristic.enabled`, `include`, `exclude`) and `project`
(`documentRoot`, `classPathRoots`, `include`, `exclude`). The server rejects
invalid layers as a whole and reports file and JSON Pointer errors. It keeps the
last valid snapshot and reloads the catalog without reparsing the CST.

Project `sqlRules` support three match kinds: `call`, `option` and
`method-body`. A `method-body` rule accepts `methods`, `namePattern` and an
optional `resultVariables` (`$result[...]`/`$lQuery[...]` projection). For
example, describe a custom SQL helper or wrapper in
`.parser3-apus/catalog.json`:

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

## Commands and output channel

- **Parser3 APUS: Restart Language Server** (`parser3-apus.restartServer`)
- **Parser3 APUS: Validate Catalog** (`parser3-apus.validateCatalog`)
- Output channel: **Parser3 APUS**.

## Limitations

- No completion or unresolved-reference diagnostics in v1.
- The extension does not resolve dynamic paths, names or receivers,
  `^process`/`^eval` code, or runtime `^CLASS_PATH.append` mutations, and
  produces no false jumps or diagnostics for them.
- Multi-root workspace: each folder is a separate project, with one server per
  window.
- Basic highlighting does not know the catalog or SQL; semantic tokens require
  the language server.

## Building, packaging and releasing

See the [monorepo README](../../../README.md) for local commands. Extension,
server and private workspace packages move in lockstep on the independent
`code-vX.Y.Z` SemVer line (next line `0.3.0`; Apus core `vX.Y.Z` releases remain
source-only). On `apus-dev` the manifests carry the dev base `0.3.0-dev`; local
`npm run package:vsix` and `npm run package:server` stamp the artifacts with
`0.3.0-dev.YYYYMMDDHHMM.g<sha>[.dirty]` (UTC) without changing tracked files,
while clean release versions stay as-is. A `code-vX.Y.Z` tag starts the release
workflow, which builds the `.vsix` (`@vscode/vsce`) and
`parser3-apus-lsp-X.Y.Z.tgz` (`npm pack`) and attaches both to the GitHub
Release. Release notes live in `CHANGELOG.md`.

Publishing to Marketplace/Open VSX/npm is not automated in v1. To publish
manually, sign in to the target registry and publish the built artifacts
(`vsce publish --packagePath …` / `npm publish parser3-apus-lsp-*.tgz`); never
commit tokens or credentials.

---

# Parser3 APUS для VS Code

Parser3 APUS — самостоятельное расширение Parser3 для VS Code. ID расширения:
`unhandled-exception.parser3-apus-code` (language id `parser3`, scope
`source.parser3`).

## Установка

Установите `.vsix` из GitHub Release (`code-vX.Y.Z`) через **Extensions →
… → Install from VSIX…**. Расширение активируется только при открытии документа
Parser3 (`onLanguage:parser3`) и запускает один языковой сервер на окно.

Встроенный языковой сервер работает в Node.js, встроенном в VS Code
(`process.execPath` с `ELECTRON_RUN_AS_NODE=1`), поэтому системный Node.js не
нужен. Для другого редактора или системной установки используйте отдельный
тарбол `parser3-apus-lsp` из релиза.

## Возможности

- Расширение регистрирует язык `parser3` для файлов `.p` и `.pt`; `.html` по
  умолчанию не захватывается.
- Подсветка синтаксиса Parser3 и встроенных HTML/CSS/JS. Вставки Parser3
  подсвечиваются в тегах, атрибутах, HTML-комментариях, `<script>` и `<style>`.
  Подсветка работает без языкового сервера, каталога и SQL.
- Базовая подсветка regexp работает в известных контекстах аргументов Parser3
  без LSP. Regexp-scope-ы получают якоря `^^`/`^$`, классы символов, группы и
  lookaround, квантификаторы, обратные ссылки и escape-последовательности.
  Parser3-экранирования `^;`, `^(`, `^[`, `^#HH` и интерполяция `$var`/`^call`
  не ломают границы аргументов. Контексты такие: первый аргумент вызовов
  `^regex::create[...]` и `.match[...]`, второй аргумент
  `^file:list[...]`/`^file::list[...]` и `$.filter[...]` внутри этого второго
  аргумента. Расширение поддерживает многострочные regexp-аргументы, включая
  regexp-фрагменты внутри веток `{...}` вызова `^if` и других flow-вызовов, с
  сохранением интерполяции Parser3. Обычные строки, пути, `taint[regex]` и
  не-regexp аргументы сохраняют обычную подсветку.
- Установленное расширение поставляет два агентских скилла `parser3-apus` и
  `parser3-pf2` через `contributes.chatSkills` в VS Code 1.109+ (Agent Skills).
  Канонические исходники и инструкции `npx skills` для других агентов лежат в
  [skills/README.md](../../../skills/README.md).
- Расширение использует штатное строчное комментирование VS Code:
  `lineComment: { "comment": "#", "noIndent": true }`; `blockComment` не
  объявляется. Toggle Line Comment ставит `#` в колонку 0 на каждой выбранной
  строке, поэтому блоки комментируются построчно. Inline-комментарии `#`
  добавляют вручную. `^rem{...}` — вызов `MAIN:rem`: его тело по-прежнему
  разбирается и валидируется, но семантическая подсветка выделяет его как
  `comment`.
- Comment-aware отступы работают через команды `Cmd+]`/`Cmd+[` (macOS) и
  `Ctrl+]`/`Ctrl+[` (Windows/Linux). Маркеры `#`, `##` и `###` остаются в
  колонке 0, отступ после `# ` или `## ` в строках-комментариях меняется, а
  обычные строки сдвигаются штатно. Функция работает на одной строке, на курсоре
  и на блоке. Директивы `#@...` и декоративные линейки (`#---...`, `#####...`)
  она не трогает. Отключить функцию можно настройкой
  `parser3-apus.indent.commentAware` (по умолчанию `true`); `Tab`/`Shift+Tab` не
  переопределяются.
- Семантические токены LSP используют только стандартные типы LSP; своей темы
  у расширения нет. Расширение размечает токенами классы и методы
  (`class`/`method`, `declaration`, `static`, `defaultLibrary`), параметры,
  переменные и свойства, директивы `@CLASS`/`@USE`/`@BASE`/`@OPTIONS`, заголовок
  вызова целиком одним токеном `method` (включая `^`, получателя, `::` и метод),
  управляющие и встроенные вызовы `^if`/`^eval` как `keyword`, строки путей
  `@USE`/`^use` и токены SQL-контекстов (`keyword`, `string`, `number`,
  `comment`, `operator`). Scope семантических токенов сопоставлены с палитрой
  базовой подсветки для тем без semantic token colors. Расширение не дублирует
  лексемы, которые базовая подсветка уже окрашивает (обычные комментарии,
  строки, числа, операторы).
- Навигация поддерживает definition и references для классов (`^Class:…`,
  `@BASE`), методов (`^Class:method`, `^Class::method`, `^self.method`,
  `^BASE:method`, `^var.method` с ограниченным локальным трекингом типов,
  унаследованных методов `@BASE` и PF2-миксинов вроде `assignModule`),
  переменных и полей классов (параметры, `[locals;...]`, `result`,
  `@OPTIONS locals`, `$self.field`, `$field`, включая унаследованные поля по
  `@BASE`; получатель в `^var.method` переходит как `$var`), литеральных путей
  `@USE`/`^use` (ищутся относительно включающего файла, корней проекта/`classPath`
  или по уникальному суффиксу пути в workspace; при нескольких совпадениях
  показывается список выбора; весь литеральный путь работает как ссылка
  документа) и `^include` (обычный вызов проектного `@include`). Для
  переменной без явного объявления definition показывает все присваивания;
  если присваиваний нет, definition пустой. Поиск символов по проекту
  (`Cmd+T`/`Ctrl+T`) находит классы, методы и поля классов; локальные
  переменные остаются в Outline файла. Ленивые цепочки моделей PF2
  разрешаются статически: литералы `classDef` в `assignModule`
  (`path@Class::constructor`, `path@Class`, `Class`, `path`) ведут к файлу
  и классу и работают как ссылки документа; свойства ленивых модулей
  поддерживают definition и references; поле `core` модели ведёт
  к `pfModelChainMixin`, а корневая модель определяется по графу
  `assignModule`; статически известные цепочки свойств (`^Class::create[...]`,
  `^hash::create[...]`, литералы хешей и присваивания полям вроде
  `$aOptions.core.tables.services_accounts`) раскручивают поля и hash-ключи
  по шагам; алиасы моделей через переменные
  (`$cb[$core.accounts.charges.balances]`) и получатели-поля в вызовах
  (`^CSQL.int`) используют те же статические типы; явные свойства
  `@GET_*`/`@SET_*` (`$self.TE`, `$TE`) ведут
  к getter/setter, а references находят использования в иерархии классов;
  литеральные записи `^self.addFields[...]`/`^self.addField[...]` задают
  ORM-поля (включая обращения внутри SQL-блоков `{...}`); callback-переменные
  hash-цикла `foreach` (`^hash.foreach[k;v]{...}`) выводят тип `$v` из всех
  значений hash и разрешают `$v.field` по ним, а `$k`/`$v` ограничены телом
  callback. Hover показывает сигнатуру или тип, предшествующие строки `##`
  и хвостовой комментарий заголовка метода, а также владельца или
  происхождение из каталога для классов, методов, переменных, полей, свойств,
  модулей, hash-ключей и foreach-переменных. Динамический код
  `^process`/`^eval`, сгенерированные `@GET_*` без литерального `assignModule`,
  динамические имена (`$[expr]`), типы из произвольных выражений и
  возвращаемых значений методов, а также глобальные переменные вроде
  `$request:uri` оно не разрешает. У встроенных, `apus/*` и каталожных символов
  definition пустой; references находят использования в workspace. Scope-aware
  document highlight группирует переменные и locals по методу, поля по классу,
  hash-ключи опций по объёмлющей конструкции, а методы — по resolved классу
  или получателю.
- Редактирование и быстрые исправления: Rename (`F2`) переименовывает локальные
  переменные, параметры, callback-переменные `foreach`, алиасы моделей, поля
  классов и ORM-ключи, свойства `@GET_*`/`@SET_*` (getter/setter и использования),
  модульные свойства `assignModule`, методы вместе с override и статически
  разрешёнными вызовами,
  а также классы (`@CLASS`, ссылки и `classDef`, включая path-only `classDef`
  с добавлением `@NewName`); недопустимые имена и конфликты в области видимости
  отклоняются с сообщением на русском. Quick Fix по курсору создаёт недостающие
  методы `@GET_*`/`@SET_*` для обращений к свойствам и добавляет `@USE` для
  уникального файла класса проекта, недостижимого из текущего файла.
- SQL-контексты расширение берёт из каталога. Каталог содержит встроенные
  контексты `parser3.builtin.sql`, `parser-ru.sql-library`,
  `pf2.sql-connection`, `pf2.sql-orm-options`, `pf2.sql-orm-aggregate`,
  `pf2.sql-orm-select`, `pf2.sql-as-context`, `parser3.apply-taint-sql` и
  `pf2.sql-method-bodies`, опциональные слои `user` и `project` и осторожную
  эвристику, включённую по умолчанию (её отключает
  `settings.sql.heuristic.enabled: false` в каталоге). Расширение считает
  SQL-фрагментами тела методов, которые сопоставили `method-body`-правила (PF2
  `_all*`/`join*Model` и builder-методы либо проектные правила каталога). В
  такие фрагменты входит литеральный SQL внутри `$result[...]`/`$lQuery[...]`.
  Проектные правила каталога добавляют кастомные обёртки. Вложенные выражения
  Parser3 в SQL-телах сохраняют свои токены Parser3. Ветви
  `^if`/`^ifdef`/`^switch`/`^case`/`^foreach`/`^for`, которые выводят SQL,
  расширение размечает как SQL с дырами-разделителями между ветвями, а остальные
  вложенные вызовы оставляет Parser3-дырами. PL/SQL и T-SQL расширение не
  разбирает.

## Отладчик

Расширение предоставляет отладчик `parser3-apus` для файлов `parser3`. Он
работает независимо от языкового сервера (при `parser3-apus.server.enabled` =
`false`), поддерживает консольные скрипты и встроенный `httpd` в режимах
`sequential` и `threaded`, а также построчные точки останова, `continue`/`pause`,
шаги, стек вызовов, области `Locals`/`Self`/`Globals` и просмотр значений
только для чтения. Watch/evaluate, `setVariable`, условные точки останова и log points не поддерживаются.

Исполняемый файл `parser3` с отладчиком ищется в таком порядке: launch/attach
`runtime`, настройка `parser3-apus.debugger.path`,
`${workspaceFolder}/bin/parser3` или `parser3` в `PATH`. Перед launch
расширение проверяет, что бинарник исполним, а строка версии из `parser3 -h`
содержит токен `debugger`; сборки без `--with-debugger` отклоняются с понятной
ошибкой, подсказывающей, как включить отладчик. Для `attach` достаточно
handshake, если `runtime` или настройка не заданы явно.

Примеры конфигураций:

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "type": "parser3-apus",
      "request": "launch",
      "name": "Parser3: console",
      "mode": "console",
      "program": "${file}",
      "documentRoot": "${workspaceFolder}",
      "args": [],
      "env": {},
      "cwd": "${workspaceFolder}",
      "stopOnEntry": false
    },
    {
      "type": "parser3-apus",
      "request": "launch",
      "name": "Parser3: httpd",
      "mode": "httpd",
      "httpdPort": 8080,
      "httpdMode": "sequential",
      "documentRoot": "${workspaceFolder}",
      "configFile": "${workspaceFolder}/bin/auto.p"
    },
    {
      "type": "parser3-apus",
      "request": "attach",
      "name": "Parser3: attach httpd",
      "debugPort": 9229,
      "debugToken": "${env:APUS_DEBUG_TOKEN}"
    }
  ]
}
```

Для `launch` значение `program` по умолчанию равно активному файлу `parser3` в режиме `console`, относительные пути считаются от `cwd`, а `documentRoot` по
умолчанию равен `${workspaceFolder}` (или `cwd` вне workspace). `args`
используется только в режиме `console`; непустой `args` в режиме `httpd` — это
ошибка. В режиме `httpd` обязателен `httpdPort` (1..65535), а `httpdMode`
необязательно переопределяет `$MAIN:HTTPD.mode`. Адаптер объединяет `env` с родительским окружением и затем добавляет собственные отладочные переменные,
поэтому их нельзя переопределить из конфигурации запуска. stdout/stderr
процесса и вывод шаблонов попадают в Debug Console; `attach` оставляет вывод в терминале или логе сервера.

## Настройки

| Настройка | По умолчанию | Описание |
|---|---|---|
| `parser3-apus.server.enabled` | `true` | Запускает языковой сервер. При `false` базовая подсветка и комментирование продолжают работать. |
| `parser3-apus.server.path` | `null` | Путь к отдельному исполняемому файлу `parser3-apus-lsp`; если путь не задан, сервер запускается через Node.js, встроенный в VS Code. |
| `parser3-apus.trace.server` | `off` | Уровень трассировки LSP: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Включает comment-aware отступы (indent/outdent). |
| `parser3-apus.debugger.path` | `null` | Путь к исполняемому файлу `parser3` с отладчиком; если не задан, поиск проверяет `<workspace>/bin/parser3` и `PATH`. |

Чтобы семантические токены работали, включите настройку
`editor.semanticHighlighting.enabled`. Значение по умолчанию
`configuredByTheme` следует активной теме; старые темы `.tmTheme` (например,
Tomorrow Night Eighties) не включают semantic highlighting. Для таких тем задайте
опцию явно для Parser3:

```json
"[parser3]": {
  "editor.semanticHighlighting.enabled": true
}
```

SQL-настройки и данные каталога расширение хранит не в настройках VS Code, а в
переносимых файлах каталога:

- пользовательский слой: `<config dir>/parser3-apus/catalog.json` (Windows:
  `%APPDATA%\parser3-apus\catalog.json`, Unix: `~/.config/parser3-apus/catalog.json`,
  переопределение через `PARSER3_APUS_CONFIG_DIR`);
- проектный слой: `<workspace folder>/.parser3-apus/catalog.json`.

Каталог состоит из секций `classes`, `sqlRules`, `settings.sql`
(`defaultDialect`, `heuristic.enabled`, `include`, `exclude`) и `project`
(`documentRoot`, `classPathRoots`, `include`, `exclude`). Невалидные слои сервер
отклоняет целиком и возвращает ошибки с указанием файла и JSON Pointer. При этом
он сохраняет последний валидный снимок и перезагружает каталог без переразбора
CST.

Проектные `sqlRules` поддерживают три вида правил: `call`, `option` и
`method-body`. Правило `method-body` принимает `methods`, `namePattern` и
необязательное поле `resultVariables` (проекция
`$result[...]`/`$lQuery[...]`). Например, опишите кастомный SQL-хелпер или
обёртку в `.parser3-apus/catalog.json`:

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

## Команды и канал вывода

- **Parser3 APUS: Restart Language Server** (`parser3-apus.restartServer`)
- **Parser3 APUS: Validate Catalog** (`parser3-apus.validateCatalog`)
- Канал вывода: **Parser3 APUS**.

## Ограничения

- В v1 нет автодополнения и диагностик неразрешённых ссылок.
- Расширение не разрешает динамические пути, имена и получатели, код
  `^process`/`^eval` и рантайм-мутации `^CLASS_PATH.append` и не показывает для
  них ложных переходов и диагностик.
- Multi-root workspace: каждая папка — отдельный проект, один сервер на окно.
- Базовая подсветка не знает каталог и SQL; для семантических токенов нужен
  языковой сервер.

## Сборка, упаковка и релиз

Локальные команды описаны в [README монорепозитория](../../../README.md). Версии
расширения, сервера и приватных workspace-пакетов меняются синхронно по
независимой SemVer-линии `code-vX.Y.Z` (следующая линия `0.3.0`; релизы ядра
Apus `vX.Y.Z` остаются source-only). На `apus-dev` манифесты держат dev-базу
`0.3.0-dev`; локальные `npm run package:vsix` и `npm run package:server`
подставляют в артефакты версию `0.3.0-dev.YYYYMMDDHHMM.g<sha>[.dirty]` (UTC),
не меняя отслеживаемые файлы, а чистая релизная версия остаётся как есть. Тег
`code-vX.Y.Z` запускает release-workflow: он собирает `.vsix`
(`@vscode/vsce`) и `parser3-apus-lsp-X.Y.Z.tgz` (`npm pack`) и прикладывает их
к GitHub Release. Release notes лежат в `CHANGELOG.md`.

Публикация в Marketplace/Open VSX/npm в v1 не автоматизирована. Для ручной
публикации войдите в нужный реестр и опубликуйте собранные артефакты
(`vsce publish --packagePath …` / `npm publish parser3-apus-lsp-*.tgz`); никогда
не коммитьте токены и учётные данные.
