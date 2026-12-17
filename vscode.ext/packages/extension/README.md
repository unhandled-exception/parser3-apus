# Parser3 APUS for VS Code

Extension ID: `unhandled-exception.parser3-apus-code` (language id `parser3`,
scope `source.parser3`). It is an independent Parser3 extension for VS Code.

## Installing

Install the `.vsix` from the GitHub Release (`code-vX.Y.Z`) via **Extensions →
… → Install from VSIX…**. The extension activates only when a Parser3 document
is opened (`onLanguage:parser3`) and starts one language server per window.

The bundled language server runs inside VS Code's built-in Node
(`process.execPath` with `ELECTRON_RUN_AS_NODE=1`), so no system Node.js is
required. For another editor or a system installation, publish/use the
standalone `parser3-apus-lsp` tarball from the release.

## Features

- Language `parser3` for `.p` and `.pt` (`.html` is not captured by default).
- Syntax highlighting for Parser3 and embedded HTML/CSS/JS, with Parser3
  insertions highlighted in tags, attributes, HTML comments, `<script>` and
  `<style>` — works without the language server and without the catalog/SQL.
- Basic regexp highlighting in known Parser3 argument contexts, without LSP:
  first argument of `^regex::create[...]` and `.match[...]` calls, second
  argument of `^file:list[...]`/`^file::list[...]`, and `$.filter[...]` inside
  it. Anchors `^^`/`^$`, character classes, groups/lookarounds, quantifiers,
  backreferences and escapes receive regexp scopes; Parser3 escapes `^;`,
  `^(`, `^[`, `^#HH` and `$var`/`^call` interpolation do not break argument
  boundaries. Multiline regexp arguments are supported, including regexp
  fragments inside `^if` (and other flow call) `{...}` branches with Parser3
  interpolation preserved. Ordinary strings, paths, `taint[regex]` and
  non-regexp arguments keep normal highlighting.
- Installed extension ships both agent skills `parser3-apus` and `parser3-pf2`
  through `contributes.chatSkills` in VS Code 1.109+ (Agent Skills). Canonical
  sources and `npx skills` instructions for other agents live in
  [skills/README.md](../../../skills/README.md).
- Standard VS Code line comments using `lineComment: { "comment": "#",
  "noIndent": true }`; `blockComment` is not declared. Toggle Line Comment puts
  `#` in column 1 on every selected line; blocks are commented line by line.
  Inline `#` comments are manual. `^rem{...}` is a call to `MAIN:rem`: its body
  is still parsed and validated, but semantically styled as `comment`.
- Comment-aware indentation: `Cmd+]`/`Cmd+[` (macOS) and `Ctrl+]`/`Ctrl+[`
  (Windows/Linux) keep `#`, `##`, and `###` markers in column 1 and adjust
  indentation after `# ` or `## ` on comment lines, while normal lines use standard
  indentation. Works on a single line or cursor as well as on a block;
  `#@...` directives and decorative rules (`#---...`, `#####...`) are left
  untouched. Disable it with `parser3-apus.indent.commentAware` (default
  `true`); `Tab`/`Shift+Tab` are not overridden.
- LSP semantic tokens (standard LSP types only, no custom theme): classes and
  methods (`class`/`method`, `declaration`, `static`, `defaultLibrary`),
  parameters, variables, properties, directives `@CLASS`/`@USE`/`@BASE`/
  `@OPTIONS`, whole call heads as one `method` token (including `^`, receiver,
  `::` and method), control and builtin calls `^if`/`^eval` as `keyword`, path
  strings for `@USE`/`^use`, and SQL context tokens (`keyword`, `string`,
  `number`, `comment`, `operator`). Semantic token scopes are mapped to the
  basic highlighting palette for themes without semantic token colors. Lexemes
  already colored by basic highlighting (ordinary comments, strings, numbers,
  operators) are not duplicated.
- Navigation v1: definition/references for classes (`^Class:…`, `@BASE`),
  methods (`^Class:method`, `^Class::method`, `^var.method` with limited local
  type tracking), `@USE`/`^use` literal paths and `^include` (ordinary call to a
  project `@include`). PF2 `pfChainMixin`/`pfModelChainMixin` lazy module chains
  (`^core.module.submodule.method[...]` and
  `^self.assignModule[name;classDef]`) resolve statically, including definitions
  on lazy module properties, literal `exportFields` and explicit `@GET_*`;
  dynamic `^process`/`^eval` code and generated `@GET_*` without literal
  `assignModule` are not resolved. Builtin/`apus/*`/catalog symbols have no
  definition; references find workspace usages. Scope-aware document highlights
  group variables/locals by method, fields by class, hash-key options by
  enclosing construction, and methods by resolved class or receiver.
- SQL contexts from the catalog: builtin `parser3.builtin.sql`,
  `parser-ru.sql-library`, `pf2.sql-connection`, `pf2.sql-orm-options`,
  `pf2.sql-orm-aggregate`, `pf2.sql-orm-select`, `pf2.sql-as-context`,
  `parser3.apply-taint-sql` and `pf2.sql-method-bodies`, plus optional custom
  `user`/`project` layers and a conservative heuristic enabled by default
  (disable in the catalog with `settings.sql.heuristic.enabled: false`).
  Model method bodies matched by `method-body` rules (PF2 `_all*`/`join*Model`
  and builder methods, or project catalog rules) are treated as SQL fragments,
  including literal SQL inside `$result[...]`/`$lQuery[...]`; custom wrappers
  can be added with project catalog rules. Nested Parser3 expressions inside
  SQL bodies keep their Parser3 tokens; SQL-emitting branches of
  `^if`/`^ifdef`/`^switch`/`^case`/`^foreach`/`^for` are tokenized as SQL with
  holes between branches, while other nested calls remain Parser3 holes;
  PL/SQL and T-SQL are not parsed.

## Settings

| Setting | Default | Description |
|---|---|---|
| `parser3-apus.server.enabled` | `true` | Start the language server. When `false`, basic highlighting and commenting still work. |
| `parser3-apus.server.path` | `null` | Path to a standalone `parser3-apus-lsp` executable; when unset, the bundled server runs via VS Code's built-in Node. |
| `parser3-apus.trace.server` | `off` | LSP trace level: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Toggle comment-aware indent/outdent. |

Semantic tokens require `editor.semanticHighlighting.enabled` to be active. Its
default `configuredByTheme` value follows the active theme; older `.tmTheme`
themes (for example, Tomorrow Night Eighties) do not enable semantic
highlighting, so set the option explicitly for Parser3:

```json
"[parser3]": {
  "editor.semanticHighlighting.enabled": true
}
```

SQL settings and catalog data are not stored in VS Code settings. They live in
the portable catalog files:

- user layer: `<config dir>/parser3-apus/catalog.json` (Windows:
  `%APPDATA%\parser3-apus\catalog.json`, Unix: `~/.config/parser3-apus/catalog.json`,
  override with `PARSER3_APUS_CONFIG_DIR`);
- project layer: `<workspace folder>/.parser3-apus/catalog.json`.

Catalog sections: `classes`, `sqlRules`, `settings.sql` (`defaultDialect`,
`heuristic.enabled`, `include`, `exclude`) and `project` (`documentRoot`,
`classPathRoots`, `include`, `exclude`). Invalid layers are rejected whole with
file + JSON Pointer errors; the server keeps the last valid snapshot and
reloads without reparsing CST.

Project `sqlRules` support three match kinds: `call`, `option` and
`method-body`. A `method-body` rule accepts `methods`, `namePattern` and
optional `resultVariables` (`$result[...]`/`$lQuery[...]` projection). For
example, a custom SQL fragment helper or wrapper can be described in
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

## Commands and output

- **Parser3 APUS: Restart Language Server** (`parser3-apus.restartServer`)
- **Parser3 APUS: Validate Catalog** (`parser3-apus.validateCatalog`)
- Output channel: **Parser3 APUS**.

## Limitations

- No variable navigation, hover, completion or unresolved-reference diagnostics
  in v1.
- Dynamic paths/names/receivers, `^process`/`^eval` code and runtime
  `^CLASS_PATH.append` mutations are not resolved and produce no false jumps or
  diagnostics.
- Multi-root workspace: each folder is a separate project, one server per
  window.
- Basic highlighting does not know the catalog or SQL; semantic tokens require
  the language server.

## Building, packaging and releasing

See the [monorepo README](../../../README.md) for local commands. Versions of the extension and
server move in lockstep on the independent `code-vX.Y.Z` SemVer line (starting
at `0.1.0`; Apus core `vX.Y.Z` releases remain source-only). Pushing a
`code-vX.Y.Z` tag runs the release workflow which builds the `.vsix`
(`@vscode/vsce`) and `parser3-apus-lsp-X.Y.Z.tgz` (`npm pack`) and attaches
them to the GitHub Release. Release notes live in `CHANGELOG.md`.

Marketplace/Open VSX/npm publication is not automated in v1. For manual
publication, log in to the respective registry and publish the built artifacts
manually (`vsce publish --packagePath …` / `npm publish parser3-apus-lsp-*.tgz`);
never commit tokens or credentials.

---

# Parser3 APUS для VS Code

ID расширения: `unhandled-exception.parser3-apus-code` (language id `parser3`,
scope `source.parser3`). Это самостоятельное расширение для Parser3 в VS Code.

## Установка

Установите `.vsix` из GitHub Release (`code-vX.Y.Z`) через **Extensions →
… → Install from VSIX…**. Расширение активируется только при открытии
документа Parser3 (`onLanguage:parser3`) и запускает один языковой сервер на
окно.

Встроенный языковой сервер работает во встроенном Node VS Code
(`process.execPath` с `ELECTRON_RUN_AS_NODE=1`), поэтому системный Node.js не
требуется. Для другого редактора или системной установки используйте
отдельный тарбол `parser3-apus-lsp` из релиза.

## Возможности

- Язык `parser3` для `.p` и `.pt` (`.html` по умолчанию не захватывается).
- Подсветка синтаксиса для Parser3 и встроенных HTML/CSS/JS: вставки Parser3
  подсвечиваются в тегах, атрибутах, HTML-комментариях, `<script>` и
  `<style>` — работает без языкового сервера и без каталога/SQL.
- Базовая подсветка regexp в известных контекстах аргументов Parser3, без
  LSP: первый аргумент вызовов `^regex::create[...]` и `.match[...]`, второй
  аргумент `^file:list[...]`/`^file::list[...]`, а также `$.filter[...]` внутри
  него. Якоря `^^`/`^$`, классы символов, группы/lookaround, квантификаторы,
  обратные ссылки и escape-последовательности получают regexp-scope-ы;
  Parser3-экранирования `^;`, `^(`, `^[`, `^#HH` и интерполяция `$var`/`^call`
  не ломают границы аргументов. Поддерживаются многострочные regexp-аргументы,
  включая regexp-фрагменты внутри веток `^if` (и других flow-вызовов) `{...}`
  с сохранением Parser3-интерполяции. Обычные строки, пути, `taint[regex]` и
  не-regexp аргументы сохраняют обычную подсветку.
- Установленное расширение поставляет оба агентских скилла `parser3-apus` и
  `parser3-pf2` через `contributes.chatSkills` в VS Code 1.109+ (Agent Skills).
  Канонические исходники и инструкции `npx skills` для других агентов — в
  [skills/README.md](../../../skills/README.md).
- Штатное строчное комментирование VS Code с `lineComment: { "comment": "#",
  "noIndent": true }`; `blockComment` не объявляется. Toggle Line Comment
  ставит `#` в колонку 0 на каждой выбранной строке; блоки комментируются
  построчно. Inline-комментарии `#` ставятся вручную. `^rem{...}` — вызов
  `MAIN:rem`: его тело по-прежнему разбирается и валидируется, но
  семантически стилизуется как `comment`.
- Comment-aware отступы: `Cmd+]`/`Cmd+[` (macOS) и `Ctrl+]`/`Ctrl+[`
  (Windows/Linux) сохраняют маркеры `#`, `##` и `###` в колонке 0 и меняют
  отступ после `# ` или `## ` в строках-комментариях, обычные строки сдвигаются
  штатно. Работает и на одной строке/курсоре, и на блоке; директивы `#@...`
  и декоративные линейки (`#---...`, `#####...`) не изменяются. Отключается
  настройкой `parser3-apus.indent.commentAware` (по умолчанию `true`);
  `Tab`/`Shift+Tab` не переопределяются.
- Семантические токены LSP (только стандартные типы LSP, своей темы нет):
  классы и методы (`class`/`method`, `declaration`, `static`,
  `defaultLibrary`), параметры, переменные, свойства, директивы
  `@CLASS`/`@USE`/`@BASE`/`@OPTIONS`, заголовок вызова целиком одним токеном
  `method` (включая `^`, получателя, `::` и метод), управляющие и встроенные
  вызовы `^if`/`^eval` как `keyword`, строки путей `@USE`/`^use` и токены
  SQL-контекстов (`keyword`, `string`, `number`, `comment`, `operator`).
  Scope семантических токенов замаплены на палитру базовой подсветки для тем
  без semantic token colors. Лексемы, уже окрашенные базовой подсветкой
  (обычные комментарии, строки, числа, операторы), не дублируются.
- Навигация v1: definition/references для классов (`^Class:…`, `@BASE`),
  методов (`^Class:method`, `^Class::method`, `^var.method` с ограниченным
  локальным трекингом типов), литеральных путей `@USE`/`^use` и `^include`
  (обычный вызов проектного `@include`). Ленивые цепочки PF2
  `pfChainMixin`/`pfModelChainMixin`
  (`^core.module.submodule.method[...]` и
  `^self.assignModule[name;classDef]`) разрешаются статически, включая
  definition на свойствах-модулях, литеральных `exportFields` и явных `@GET_*`;
  динамический код `^process`/`^eval` и сгенерированные `@GET_*` без
  литерального `assignModule` не разрешаются. У встроенных/`apus/*`/каталожных
  символов definition пустой; references ищет использования в workspace.
  Scope-aware document highlight группирует переменные/locals по методу, поля по
  классу, hash-ключи опций по объемлющей конструкции, а методы — по resolved
  классу или получателю.
- SQL-контексты из каталога: встроенные `parser3.builtin.sql`,
  `parser-ru.sql-library`, `pf2.sql-connection`, `pf2.sql-orm-options`,
  `pf2.sql-orm-aggregate`, `pf2.sql-orm-select`, `pf2.sql-as-context`,
  `parser3.apply-taint-sql` и `pf2.sql-method-bodies`, а также опциональные
  слои `user`/`project` и осторожная эвристика, включённая по умолчанию
  (отключается в каталоге через `settings.sql.heuristic.enabled: false`).
  Тела методов, сопоставленные `method-body`-правилами (PF2 `_all*`/`join*Model`
  и builder-методы, либо проектные правила каталога), считаются
  SQL-фрагментами, включая литеральный SQL внутри `$result[...]`/`$lQuery[...]`;
  кастомные обёртки добавляются проектными правилами каталога. Вложенные
  выражения Parser3 внутри SQL-тел сохраняют свои токены Parser3;
  SQL-выделяющие ветви `^if`/`^ifdef`/`^switch`/`^case`/`^foreach`/`^for`
  размечаются как SQL с дырами-разделителями между ветвями, остальные
  вложенные вызовы остаются Parser3-дырами; PL/SQL и T-SQL не разбираются.

## Настройки

| Настройка | По умолчанию | Описание |
|---|---|---|
| `parser3-apus.server.enabled` | `true` | Запускать языковой сервер. При `false` базовая подсветка и комментирование продолжают работать. |
| `parser3-apus.server.path` | `null` | Путь к отдельному исполняемому `parser3-apus-lsp`; если не задан, встроенный сервер запускается через встроенный Node VS Code. |
| `parser3-apus.trace.server` | `off` | Уровень трассировки LSP: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Включить comment-aware indent/outdent. |

Семантические токены требуют включённой настройки
`editor.semanticHighlighting.enabled`. Её значение по умолчанию
`configuredByTheme` следует активной теме; старые темы `.tmTheme` (например,
Tomorrow Night Eighties) не включают semantic highlighting, поэтому задайте
опцию явно для Parser3:

```json
"[parser3]": {
  "editor.semanticHighlighting.enabled": true
}
```

SQL-настройки и данные каталога не хранятся в настройках VS Code. Они лежат в
переносимых файлах каталога:

- пользовательский слой: `<config dir>/parser3-apus/catalog.json` (Windows:
  `%APPDATA%\parser3-apus\catalog.json`, Unix: `~/.config/parser3-apus/catalog.json`,
  переопределение через `PARSER3_APUS_CONFIG_DIR`);
- проектный слой: `<workspace folder>/.parser3-apus/catalog.json`.

Секции каталога: `classes`, `sqlRules`, `settings.sql` (`defaultDialect`,
`heuristic.enabled`, `include`, `exclude`) и `project` (`documentRoot`,
`classPathRoots`, `include`, `exclude`). Невалидные слои отклоняются целиком с
ошибками файла и JSON Pointer; сервер сохраняет последний валидный снимок и
перезагружает каталог без переразбора CST.

Проектные `sqlRules` поддерживают три вида правил: `call`, `option` и
`method-body`. Правило `method-body` принимает `methods`, `namePattern` и
необязательный `resultVariables` (проекция `$result[...]`/`$lQuery[...]`).
Например, кастомный SQL-хелпер или обёртку можно описать в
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

## Команды и вывод

- **Parser3 APUS: Restart Language Server** (`parser3-apus.restartServer`)
- **Parser3 APUS: Validate Catalog** (`parser3-apus.validateCatalog`)
- Output-канал: **Parser3 APUS**.

## Ограничения

- В v1 нет навигации по переменным, hover, автодополнения и диагностик
  неразрешённых ссылок.
- Динамические пути/имена/получатели, код `^process`/`^eval` и рантайм-мутации
  `^CLASS_PATH.append` не разрешаются и не дают ложных переходов или
  диагностик.
- Multi-root workspace: каждая папка — отдельный проект, один сервер на окно.
- Базовая подсветка не знает каталог и SQL; семантические токены требуют
  языковой сервер.

## Сборка, упаковка и релиз

Локальные команды — в [README монорепозитория](../../../README.md). Версии расширения и сервера
двигаются синхронно по независимой SemVer-линии `code-vX.Y.Z` (старт с
`0.1.0`; релизы ядра Apus `vX.Y.Z` остаются source-only). Пуш тега
`code-vX.Y.Z` запускает release-workflow, который собирает `.vsix`
(`@vscode/vsce`) и `parser3-apus-lsp-X.Y.Z.tgz` (`npm pack`) и прикладывает их
к GitHub Release. Release notes ведутся в `CHANGELOG.md`.

Публикация в Marketplace/Open VSX/npm в v1 не автоматизирована. Для ручной
публикации войдите в соответствующий реестр и опубликуйте собранные артефакты
вручную (`vsce publish --packagePath …` / `npm publish parser3-apus-lsp-*.tgz`);
никогда не коммитьте токены и учётные данные.
