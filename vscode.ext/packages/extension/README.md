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
  `Class`, `path`) navigate to the file and class and are document links. Whole
  bare `classDef` literals (`path@Class`, `path@Class::constructor`) in `.p` and
  `.pt` code also navigate to the file and class and work as document links,
  regardless of the enclosing hash key or call: for example `$.module[...]`,
  `$.profiles[...]`, `$.metaProfiles[...]`, `^router.middleware[...]`,
  `^router.module[...]`, `^assignServiceModule[...]`,
  `^assignUtilsModule[...]` and `^assignCommand[...]`. A literal resolves its
  path like `assignModule` (relative to the current file, project
  roots/`classPath`, then a unique workspace suffix) and appears in navigation
  only when the resolved project file declares the named `@CLASS`. Comments
  (`#`, `##`), `^rem`, HTML text, dynamic fragments with `$` or `^`, and code
  inside `^process`/`^eval` are excluded; outside `assignModule`, path-only
  (`models/foo.p`) and class-only (`ClassOnly`) forms are not recognized.
  Definition goes from the path to the file and from the class name to `@CLASS`;
  `::constructor` has no definition target. Hover shows the class, file and
  class description when present; references on `@CLASS` include these literals
  and `assignModule` `classDef`s; class rename updates their class name and
  leaves the path unchanged. Lazy module properties support definition and
  references; `core` in chains
  (`$core…`, `$self.core…`, `$.core…`, `$aOptions.core…`, `^core…`) navigates
  to the `@CLASS` of the root class from the `assignModule` graph, and
  references on `core` and on the root `@CLASS` find each other filtered by the
  root class; when the root cannot be resolved, the previous
  `coreDefinitions` navigation is kept; hover on `core` shows the same type
  variants for all forms, including a fallback to global `$core` types when the
  field type is unknown; statically known property chains
  (`^Class::create[...]`,
  `^hash::create[...]`, hash literals, field assignments such as
  `$aOptions.core.tables.services_accounts`, constructor options
  `$self.blog[$aOptions.blog]` from `^BlogManager::create[$.blog[$lBlog]]`,
  including hash-variable options and `^BASE:create` forwarding, and
  unambiguous `$result[...]`/`^return[...]` method results) resolve field and
  hash-key steps; model aliases through variables
  (`$cb[$core.accounts.charges.balances]`) and method receivers that are fields
  (`^CSQL.int`) follow the same static types;
  explicit `@GET_*`/`@SET_*` properties (`$self.TE`, `$TE`) resolve
  getters/setters with references across the class hierarchy, and a
  single-segment bare receiver `^name.method` resolves as the `$self.name`
  property (PF2 modules, explicit properties with the getter result type,
  exported and regular fields) unless a parameter, local, or `foreach` variable
  with that name is in scope; literal
  `^self.addFields[...]`/`^self.addField[...]` entries define ORM fields
  (including accesses inside SQL `{...}` blocks); hash `foreach` callbacks
  (`^hash.foreach[k;v]{...}`) type `$v` from all hash values and resolve
  `$v.field` across them, with `$k`/`$v` scoped to the callback body. Hover
  shows the signature or type, leading `##` lines and the trailing
  method-header comment, and the owner or catalog origin for classes, methods,
  variables, fields, properties, modules, hash keys and foreach variables. The
  extension does not resolve dynamic `^process`/`^eval` code, generated `@GET_*`
  without a literal `assignModule`, dynamic names (`$[expr]`), types from
  arbitrary expressions or ambiguous method return values, or global variables
  such as `$request:uri`. Builtin, `apus/*` and catalog symbols have no
  definition;
  references find workspace usages.
  Scope-aware document highlights group variables and locals by method, fields
  by class, hash-key options by enclosing construction, and methods by resolved
  class or receiver.
- PF2 templates (`.pt`) are modelled as separate template classes with their
  own local variables and methods instead of sharing `MAIN`. Each template's
  `#@base` and `#@import` directives are highlighted, work as document links,
  navigate to the target file and produce dependency edges. Template methods
  resolve locally, through recursive `#@import`, the `#@base` chain and literal
  `^import[...]` calls with PF2 precedence (own methods override imported and
  base ones, later imports override earlier ones, then the base chain is
  searched); `pfTemplateParserWrapper` methods are used only when its sources
  are indexed in the workspace. Literal template paths in directives,
  `^render[...]`, `^include[...]` and `$.template[...]` (with optional
  `@function`) resolve with the approximate PF2 rules: `./path` relative to
  the template directory, `/path` through project roots/`classPath` and, as a
  fallback, ancestor directories of the template within the project, and a bare
  path relative, then roots/`classPath`/ancestors, then a unique workspace
  suffix, with no navigation on ambiguity. Context keys from the second argument
  of `render`/`include` calls, from
  `$.render[$.template[...] $.context[...]]` in `^router.assign`, from
  `assignVar`/`assignVars` calls in the enclosing controller class hierarchy,
  and from `pfController::templateDefaults` when PF2 sources are indexed
  (`CONTROLLER`, `ROOT`, `PARENT`, `REQUEST`, `linkTo`, `linkFor`,
  `redirectTo`, `redirectFor`) link non-local template reads such as `$var`,
  `$self.__LOCAL__.var` and `$self.__GLOBAL__.var` to `$.var` keys,
  `assignVar` names and default keys (including transitive flow through
  `#@base`, `#@import` and literal `^import`); definition lists every context
  source, references on a key return template usages, and renaming context
  variables is rejected so a single side is never changed alone. `CONTROLLER`,
  `ROOT` and `PARENT` resolve to the concrete render controller, its
  `assignModule` root and parent; `^CONTROLLER.method` and chains such as
  `^ROOT.account.controller.linkFor[...]` resolve through the `assignModule`
  graph to the effective method in the concrete controller hierarchy, while
  definition on link-helper calls, both bare and with a receiver
  (`^CONTROLLER.linkFor`, `^ROOT.account.crm.linkFor`), jumps to the `@CLASS`
  of the call receiver: the controller renderer or the class resolved through
  the `assignModule` chain, listing every renderer when several controllers
  render the same template. Hover and semantic tokens cover template methods,
  paths and context variables.
  A literal plain path `target` in the second argument of `^router.assign` and
  `^self.router.assign` navigates to the route method (`@/path`,
  `@/path<get>`) in the current controller and its `@BASE` hierarchy following
  `makeActionNames` (root `INDEX`/`/` variants and the `@/DEFAULT` fallback);
  definition, document link (when all found methods are in one file) and hover
  listing all candidates work on `target`. Prefixed forms
  `call::`/`render::`/`redirect::` and `call->`/`render->`/`redirect->`, hash
  forms `$.call[...]`/`$.render[...]`/`$.redirect[...]`, path variables and
  `assignModule` chains are not resolved.
  Reading the last segment of an explicit chain (`$obj.name`, `$.name`,
  `$self.name`) without a real field, property or hash key resolves to a method
  of the receiver class (taking into account `@BASE`, mixins, aliases, modules
  and `$core…`); a found field wins over a same-named method, and writing
  `$obj.name[...]` remains a property or field write. For project methods such
  reads participate in definition, references, rename, hover and code actions;
  for catalog methods definition and rename return empty results, references
  find reads, and hover uses catalog info. Template context keys `$.name` and
  variables holding a junction are not renamed with the method.
- Editing and quick fixes: Rename (`F2`) renames locals, parameters, `foreach`
  callback variables, model aliases, class fields and ORM keys,
  `@GET_*`/`@SET_*` properties (getter/setter and usages), `assignModule`
  module properties, methods together with overrides and statically resolved
  calls, and classes (`@CLASS`,
  references and `classDef`, including path-only `classDef` gaining `@NewName`,
  and standalone `classDef` literals whose path stays unchanged);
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

- LSP diagnostics are published on document open and change: parser syntax
  errors are always errors, and eight rules are configurable (source
  `parser3-apus`, `warning` by default): `undefined-local` (bare read of a
  name missing from parameters, locals, class fields and methods in a method
  with parameters or locals, or in an `@OPTIONS locals` class; templates,
  dynamic names `$[expr]`, `${…}`, `$$name`, `$obj.[$expr]`,
  `^self.[$name]`, `^process`/`^eval`, `$match`, `$exception`, `$caller`,
  `$CSQL`, `$core`, `foreach` and loop variables are skipped; classes with dynamic
  `defProperty`/`defReadProperty`/`defReadWriteProperty` are skipped), `implicit-self-field` (bare
  read of a known storage field or module in an `@OPTIONS locals` class
  resolves through `$self`; `$CSQL`, `$core` and explicit `@GET_*`/`@SET_*`
  property reads are skipped), `missing-locals` (class without `@OPTIONS locals` with `$lName`
  local assignments or `^for`), `option-key` (typo in a documented
  `## aOptions.<name>` option, in ORM data keys `new`, `modify`, `shift`,
  `modifyAll`, or in `orderBy`, `groupBy` keys of `all`, `select`, `delete`,
  `shift`, `modifyAll`, `aggregate` and `_defaultOrderBy`/`_defaultGroupBy`;
  `@GET_DEFAULT` classes are skipped), `untainted-json-html` (clean
  `^json:string`, `math:md5`,
  `math:digest`, `math:uuid` or `sql-string` output into HTML without
  `^taint[html]` or `^apply-taint[html]`; non-JSON clean functions are checked
  through local variable assignment) and `call-vs-construct` (known
  collection/string method written without `^` on a receiver with a known
  type that has that method; v1 has no quick fix: the insertion point of `^`
  in chains is nontrivial and changes expression semantics; the name list
  follows the built-in classes cheat sheet in `skills/parser3-apus/SKILL.md`),
  `method-doc-marker` (method documentation comments immediately after the
  method signature must start with `##`; a leading single `#` line is reported,
  while blank lines, indented text, `#@` directives and undocumented methods
  are skipped), and `nolint-directive` (malformed or misplaced `# nolint`
  directives: unknown or missing rule IDs, `all` in the list, and directives
  outside the allowed zones).
  A `# nolint` directive suppresses all configurable rules for its scope, and
  `# nolint: undefined-local, option-key` suppresses only the listed rules.
  Class directives go in the class header after the class name line, method
  directives go after all `##` documentation and before the first code line,
  and `main`/template directives go at the start of the file before the first
  code line. Suppressions from nested scopes are combined; parser errors and
  `nolint-directive` are never suppressed.
  Quick fixes exist for the first five rules and `method-doc-marker`: replace
  a typo with the nearest local or parameter, replace an implicit read with
  `$self`, add `@OPTIONS locals`, replace an option key with the suggestion,
  wrap clean output in `^taint[html]`, and replace `#` with `##`. Each rule
  accepts `off`, `warning` or `information`; the extension sends the settings
  to the server on startup and on change.
- The **Parser3 APUS: Lint Workspace** command (`parser3-apus.lintWorkspace`)
  runs the same diagnostics for all `.p`/`.pt` files of every workspace folder
  (respecting project index settings) and publishes them to Problems with a
  full listing in the Parser3 APUS output channel and a summary notification.
  Open documents use unsaved content, closed files are read from disk.
  Diagnostics and problem lines appear as files are checked: the server sends
  additive `parser3-apus/lintWorkspaceProgress` notifications with accumulated
  results, the extension updates the progress message (checked/total files and
  problems found) and appends new problem lines to the channel. Cancellation is
  atomic: Problems diagnostics return to the snapshot taken before the scan
  (including open documents and multi-root folders), already printed channel
  lines stay with a cancellation line showing processed/total files, and the
  success summary with its action buttons is not shown. Results for closed
  files live until the next run or file removal, and files opened after the scan
  are cleared on close. The command requires `parser3-apus.server.enabled` and
  an open workspace folder; it starts the server when enabled and reports an
  error when disabled.
- **Parser3 APUS: Lint File** (`parser3-apus.lintFile`) lints the active
  Parser3 file (including unsaved edits), clears results of previous workspace
  and other document checks, and shows only this file in Problems.
- **Parser3 APUS: Clear Lint Diagnostics**
  (`parser3-apus.clearLintDiagnostics`) clears all published diagnostics of
  Parser3 APUS, including workspace scan results; the summary notification
  after Lint Workspace also offers a clear-results action.

## Settings

| Setting | Default | Description |
|---|---|---|
| `parser3-apus.server.enabled` | `true` | Start the language server. When `false`, basic highlighting and commenting still work. |
| `parser3-apus.server.path` | `null` | Path to a standalone `parser3-apus-lsp` executable; when unset, the server runs through Node.js built into VS Code. |
| `parser3-apus.trace.server` | `off` | LSP trace level: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Enable comment-aware indent/outdent. |
| `parser3-apus.diagnostics.undefined-local` | `warning` | Diagnostic level for undefined local variables and parameters: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.implicit-self-field` | `warning` | Diagnostic level for implicit `$self` field reads in `@OPTIONS locals` classes: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.missing-locals` | `warning` | Diagnostic level for classes that use local variables without `@OPTIONS locals`: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.option-key` | `warning` | Diagnostic level for typos in documented options and ORM field keys: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.untainted-json-html` | `warning` | Diagnostic level for untainted `^json:string` output in HTML: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.call-vs-construct` | `warning` | Diagnostic level for known collection/string methods written without `^`: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.method-doc-marker` | `warning` | Diagnostic level for method documentation comments that start with a single `#` instead of `##`: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.nolint-directive` | `warning` | Diagnostic level for malformed or misplaced `# nolint` directives: `off`, `warning`, `information`. |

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
(`documentRoot`, `classPathRoots`, `include`, `exclude`, `useGitignore`). The
server rejects invalid layers as a whole and reports file and JSON Pointer
errors. It keeps the last valid snapshot and reloads the catalog without
reparsing the CST.

The `project.useGitignore` field (default `true`) excludes files covered by
`.gitignore` in the workspace folder root and nested directories from indexing
and checks, using full git rules: `!`, leading `/`, trailing `/`, `**`; a file
inside an excluded directory cannot be re-included with `!`. Ignoring is an
additional layer on top of `project.include` and `project.exclude`: `include`
does not bring an ignored file back. Ignored files do not take part in
navigation, semantic tokens or SQL contexts; automatic diagnostics for an open
ignored file are suppressed, but the Lint File command still checks it. Explicit
references (`@USE`, `^use`, `classDef`, template paths) into an ignored file
still resolve. In a multi-root workspace, `.gitignore` applies separately to
each workspace folder.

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
- **Parser3 APUS: Lint Workspace** (`parser3-apus.lintWorkspace`)
- **Parser3 APUS: Lint File** (`parser3-apus.lintFile`)
- **Parser3 APUS: Clear Lint Diagnostics** (`parser3-apus.clearLintDiagnostics`)
- Output channel: **Parser3 APUS**.

## Limitations

- No completion or unresolved-reference diagnostics in v1. Diagnostics cover
  only the eight rules above.
- The extension does not resolve dynamic paths, names or receivers,
  `^process`/`^eval` code, or runtime `^CLASS_PATH.append` mutations, and
  produces no false jumps or diagnostics for them. Template path resolution
  approximates PF2 without inferring controller `templateFolder`,
  `templatePrefix`, `mountTo` or the real `searchPath`, and context rename is
  intentionally unsupported.
- Multi-root workspace: each folder is a separate project, with one server per
  window.
- Basic highlighting does not know the catalog or SQL; semantic tokens require
  the language server.

## Building, packaging and releasing

See the [monorepo README](../../../README.md) for local commands. Extension,
server and private workspace packages move in lockstep on the independent
`code-vX.Y.Z` SemVer line (next line `0.4.0`; Apus core `vX.Y.Z` releases remain
source-only). On `apus-dev` the manifests carry the dev base `0.4.0-dev`; local
`npm run package:vsix` and `npm run package:server` stamp the artifacts with
`0.4.0-dev.YYYYMMDDHHMM.g<sha>[.dirty]` (UTC) without changing tracked files,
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
  и классу и работают как ссылки документа. Цельные голые литералы
  `classDef` (`path@Class`, `path@Class::constructor`) в коде `.p` и `.pt`
  тоже ведут к файлу и классу и работают как ссылки документа
  независимо от ключа хеша или вызова: например, `$.module[...]`,
  `$.profiles[...]`, `$.metaProfiles[...]`, `^router.middleware[...]`,
  `^router.module[...]`, `^assignServiceModule[...]`,
  `^assignUtilsModule[...]` и `^assignCommand[...]`. Путь разрешается
  по правилам `assignModule` (относительно текущего файла, корней
  проекта/`classPath`, затем уникального суффикса в workspace), и литерал
  участвует в навигации, только если разрешённый файл проекта объявляет
  указанный `@CLASS`. Комментарии (`#`, `##`), `^rem`, HTML-текст,
  динамические фрагменты с `$` или `^` и код внутри `^process`/`^eval`
  исключаются; вне `assignModule` формы без класса (`models/foo.p`) и без
  пути (`ClassOnly`) не распознаются. Definition ведёт с пути к файлу,
  а с имени класса — к `@CLASS`; у `::constructor` цели
  перехода нет. Hover показывает класс, файл и описание класса, если оно
  есть; references по `@CLASS` включают эти литералы и `classDef` из
  `assignModule`; rename класса меняет в них имя класса и не трогает
  путь. Свойства ленивых модулей поддерживают definition и references;
  `core` в цепочках (`$core…`,
  `$self.core…`, `$.core…`, `$aOptions.core…`, `^core…`) ведёт к `@CLASS`
  корневого класса по графу `assignModule`, а references с `core` и с `@CLASS`
  корня находят друг друга с фильтром по корневому классу; если корень
  не определён, сохраняется прежний переход к `coreDefinitions`; hover по `core`
  показывает одинаковые варианты типов для всех форм, включая fallback на
  глобальные типы `$core` при неизвестном типе поля; статически
  известные цепочки свойств (`^Class::create[...]`,
  `^hash::create[...]`, литералы хешей, присваивания полям вроде
  `$aOptions.core.tables.services_accounts`, опции конструктора
  `$self.blog[$aOptions.blog]` из `^BlogManager::create[$.blog[$lBlog]]`,
  включая хеш-переменные и передачу через `^BASE:create`, и однозначные
  результаты методов из `$result[...]`/`^return[...]`) раскручивают поля
  и hash-ключи
  по шагам; алиасы моделей через переменные
  (`$cb[$core.accounts.charges.balances]`) и получатели-поля
  в вызовах (`^CSQL.int`) используют те же статические типы; явные свойства
  `@GET_*`/`@SET_*` (`$self.TE`, `$TE`) ведут
  к getter/setter, а references находят использования в иерархии классов;
  односегментный bare-получатель `^name.method` разрешается как свойство
  `$self.name` (модули PF2, явные свойства с типом результата метода-геттера,
  exported- и обычные поля), если в области видимости нет параметра, локальной
  переменной или переменной `foreach` с тем же именем;
  литеральные записи `^self.addFields[...]`/`^self.addField[...]` задают
  ORM-поля (включая обращения внутри SQL-блоков `{...}`); callback-переменные
  hash-цикла `foreach` (`^hash.foreach[k;v]{...}`) выводят тип `$v` из всех
  значений hash и разрешают `$v.field` по ним, а `$k`/`$v` ограничены телом
  callback. Hover показывает сигнатуру или тип, предшествующие строки `##`
  и хвостовой комментарий заголовка метода, а также владельца или
  происхождение из каталога для классов, методов, переменных, полей, свойств,
  модулей, hash-ключей и foreach-переменных. Динамический код
  `^process`/`^eval`, сгенерированные `@GET_*` без литерального `assignModule`,
  динамические имена (`$[expr]`), типы из произвольных выражений
  и неоднозначных возвращаемых значений методов, а также глобальные
  переменные вроде `$request:uri` оно не разрешает. У встроенных,
  `apus/*` и каталожных символов
  definition пустой; references находят использования в workspace. Scope-aware
  document highlight группирует переменные и locals по методу, поля по классу,
  hash-ключи опций по объёмлющей конструкции, а методы — по resolved классу
  или получателю.
- Шаблоны PF2 (`.pt`) моделируются отдельными классами шаблонов со своими
  локальными переменными и методами, а не общим `MAIN`. Директивы `#@base` и
  `#@import` подсвечиваются, работают как ссылки документа, ведут к файлу
  шаблона и дают рёбра зависимостей. Методы шаблона разрешаются локально,
  через рекурсивные `#@import`, цепочку `#@base` и литеральные вызовы
  `^import[...]` с приоритетом PF2 (собственные методы выше импортированных и
  базовых, поздний импорт выше раннего, затем ищется цепочка `#@base`);
  методы `pfTemplateParserWrapper` используются, только если его исходники
  проиндексированы в workspace. Литеральные пути шаблонов в директивах,
  `^render[...]`, `^include[...]` и `$.template[...]` (с опциональным
  `@function`) разрешаются по приближённым правилам PF2: `./path` только
  относительно каталога шаблона, `/path` по корням проекта/`classPath` и как
  запасной вариант по каталогам-предкам шаблона внутри проекта, простой
  путь — относительно каталога шаблона, затем по корням/`classPath`/предкам,
  затем по уникальному суффиксу в workspace; при неоднозначности перехода нет.
  Ключи контекста из второго аргумента вызовов `render`/`include`, из
  `$.render[$.template[...] $.context[...]]` в `^router.assign`, из вызовов
  `assignVar`/`assignVars` в иерархии классов контроллера и из
  `pfController::templateDefaults` при проиндексированных исходниках PF2
  (`CONTROLLER`, `ROOT`, `PARENT`, `REQUEST`, `linkTo`, `linkFor`,
  `redirectTo`, `redirectFor`) связывают нелокальные чтения в шаблоне вроде
  `$var`, `$self.__LOCAL__.var` и `$self.__GLOBAL__.var` с ключами `$.var`,
  именами `assignVar` и ключами по умолчанию (включая транзитивную передачу по
  `#@base`, `#@import` и литеральному `^import`); definition показывает все
  источники контекста, references от ключа ведут к использованиям в шаблонах,
  а переименование контекстных переменных отклоняется, чтобы никогда не менять
  только одну сторону. `CONTROLLER`, `ROOT` и `PARENT` разрешаются в конкретный
  контроллер-рендерер, его корень и родителя по графу `assignModule`;
  `^CONTROLLER.method` и цепочки вроде `^ROOT.account.controller.linkFor[...]`
  раскручиваются по этому графу до эффективного метода в иерархии конкретного
  контроллера, а definition на вызовы link-хелперов, прямые и с ресивером
  (`^CONTROLLER.linkFor`, `^ROOT.account.crm.linkFor`), ведёт к `@CLASS`
  получателя вызова — контроллера-рендерера или класса из цепи `assignModule`;
  при нескольких рендерерах перечисляются все. Hover и семантические токены
  покрывают методы, пути и контекстные переменные шаблонов.
  Литеральный простой путь `target` во втором аргументе `^router.assign`
  и `^self.router.assign` ведёт к методу-маршруту (`@/path`, `@/path<get>`)
  в текущем контроллере и его `@BASE`-иерархии по правилам `makeActionNames`
  (корневые `INDEX`/`/`-варианты и запасной вариант — `@/DEFAULT`); на `target`
  работают definition, document link (если все найденные методы в одном файле)
  и hover со всеми кандидатами. Префиксные формы
  `call::`/`render::`/`redirect::` и `call->`/`render->`/`redirect->`, хеш-формы
  `$.call[...]`/`$.render[...]`/`$.redirect[...]`, переменные в пути и цепочки
  `assignModule` не разрешаются.
  Чтение последнего сегмента явной цепочки (`$obj.name`, `$.name`, `$self.name`)
  без реального поля, свойства или ключа hash разрешается в метод
  класса-получателя (с учётом `@BASE`, миксинов, алиасов, модулей и `$core…`);
  найденное поле перекрывает одноимённый метод, а запись `$obj.name[...]`
  остаётся обращением к свойству или полю. Для проектных методов такие чтения
  участвуют в definition, references, rename, hover и code actions; для
  каталожных методов definition и rename возвращают пустой результат,
  references находят вхождения таких чтений, а hover берёт сведения из
  каталога. Ключи шаблонного контекста `$.name` и переменные с junction
  не переименовываются вместе с методом.
- Редактирование и быстрые исправления: Rename (`F2`) переименовывает локальные
  переменные, параметры, callback-переменные `foreach`, алиасы моделей, поля
  классов и ORM-ключи, свойства `@GET_*`/`@SET_*` (getter/setter и использования),
  модульные свойства `assignModule`, методы вместе с override и статически
  разрешёнными вызовами,
  а также классы (`@CLASS`, ссылки и `classDef`, включая path-only `classDef`
  с добавлением `@NewName` и отдельные литералы `classDef`, у которых путь
  не меняется); недопустимые имена и конфликты в области видимости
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
- LSP публикует диагностики при открытии и изменении документа: синтаксические
  ошибки разбора всегда имеют уровень error, а восемь правил настраиваются
  (источник `parser3-apus`, по умолчанию `warning`): `undefined-local`
  (чтение имени, которого нет среди параметров, локальных переменных, полей
  и методов класса, в методе с параметрами или локальными переменными либо
  в классе с `@OPTIONS locals`; шаблоны, динамические имена `$[expr]`, `${…}`,
  `$$name`, `$obj.[$expr]`, `^self.[$name]`, `^process`/`^eval`, `$match`,
  `$exception`, `$caller`, `$CSQL`, `$core`, переменные `foreach` и циклов пропускаются; классы
  с динамическим `defProperty`/`defReadProperty`/`defReadWriteProperty` пропускаются),
  `implicit-self-field` (чтение известного поля или модуля в классе с
  `@OPTIONS locals` берётся из `$self`; `$CSQL`, `$core` и явные чтения `@GET_*`/`@SET_*` пропускаются), `missing-locals` (класс без
  `@OPTIONS locals` с присваиваниями `$lName` или `^for`), `option-key` (опечатка
  в документированной опции `## aOptions.<name>`, в ключах данных ORM `new`,
  `modify`, `shift`, `modifyAll` или в ключах `orderBy`, `groupBy` вызовов
  `all`, `select`, `delete`, `shift`, `modifyAll`, `aggregate` и
  `_defaultOrderBy`/`_defaultGroupBy`; классы с `@GET_DEFAULT` пропускаются),
  `untainted-json-html` (вывод чистого результата `^json:string`,
  `math:md5`, `math:digest`, `math:uuid` или `sql-string` в HTML без
  `^taint[html]` или `^apply-taint[html]`; чистые функции кроме JSON проверяются
  через присваивание локальной переменной) и `call-vs-construct` (метод
  коллекции или строки, записанный без `^` у получателя с известным типом,
  у которого есть такой метод; в v1 нет быстрого исправления: точка вставки
  `^` в цепочках нетривиальна и меняет семантику выражения; список имён
  следует шпаргалке встроенных классов в `skills/parser3-apus/SKILL.md`),
  `method-doc-marker` (комментарии документации метода сразу после сигнатуры
  должны начинаться с `##`; одиночный `#` в ведущем блоке даёт диагностику,
  а пустые строки, отступленный текст, директивы `#@` и недокументированные
  методы пропускаются) и `nolint-directive` (ошибочные или неуместные
  директивы `# nolint`: неизвестные или отсутствующие ID правил, `all`
  в списке и директивы вне разрешённых зон).
  Директива `# nolint` подавляет все настраиваемые правила в своей области,
  а `# nolint: undefined-local, option-key` — только перечисленные правила.
  Директива класса ставится в заголовке класса после строки с именем класса,
  директива метода — после всей `##`-документации и до первой строки кода,
  а директива `main`/шаблона — в начале файла до первой строки кода.
  Подавления из вложенных областей складываются; ошибки парсера и
  `nolint-directive` не подавляются.
  Для первых пяти правил и `method-doc-marker` есть быстрые исправления:
  заменить опечатку на ближайшую локальную переменную или параметр, заменить
  неявное чтение на `$self`, добавить `@OPTIONS locals`, заменить ключ опции на
  подсказанный, обернуть чистый вывод в `^taint[html]` и заменить `#` на `##`.
  Для каждого правила допустимы `off`, `warning` и `information`; расширение
  передаёт настройки серверу при запуске и при изменении.
- Команда **Parser3 APUS: Lint Workspace** (`parser3-apus.lintWorkspace`)
  запускает те же диагностики для всех файлов `.p`/`.pt` каждой папки
  workspace (с учётом настроек индекса проекта) и публикует их в Problems,
  полный список — в канал вывода Parser3 APUS, плюс уведомление со сводкой.
  Открытые документы проверяются с несохранёнными правками, закрытые — с
  диска. Диагностики и строки найденных проблем появляются по мере проверки
  файлов: сервер присылает аддитивные уведомления
  `parser3-apus/lintWorkspaceProgress` с накопленными результатами, расширение
  обновляет сообщение прогресса («Проверено X из Y, проблем P») и дописывает
  новые строки проблем в канал. Отмена атомарна: диагностики в Problems
  возвращаются к снимку перед сканом (включая открытые документы и multi-root
  папки), уже напечатанные строки в канале остаются с сообщением «Проверка
  отменена: обработано X из Y», а успешная сводка с кнопками не показывается.
  Результаты для закрытых файлов живут до следующего запуска или удаления
  файла, а файлы, открытые после скана, очищаются при закрытии. Команде нужны
  `parser3-apus.server.enabled` и открытая папка workspace; при включённом
  сервере она сама его запускает, при выключенном сообщает об ошибке.
- Команда **Parser3 APUS: Lint File** (`parser3-apus.lintFile`) проверяет
  активный файл Parser3 с несохранёнными правками, очищает результаты
  предыдущей проверки workspace и других документов и показывает в Problems
  только этот файл.
- Команда **Parser3 APUS: Clear Lint Diagnostics**
  (`parser3-apus.clearLintDiagnostics`) очищает все опубликованные диагностики
  Parser3 APUS, включая результаты скана workspace; в уведомлении после Lint
  Workspace также есть действие «Очистить результаты».

## Настройки

| Настройка | По умолчанию | Описание |
|---|---|---|
| `parser3-apus.server.enabled` | `true` | Запускает языковой сервер. При `false` базовая подсветка и комментирование продолжают работать. |
| `parser3-apus.server.path` | `null` | Путь к отдельному исполняемому файлу `parser3-apus-lsp`; если путь не задан, сервер запускается через Node.js, встроенный в VS Code. |
| `parser3-apus.trace.server` | `off` | Уровень трассировки LSP: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Включает comment-aware отступы (indent/outdent). |
| `parser3-apus.diagnostics.undefined-local` | `warning` | Уровень диагностики неопределённых локальных переменных и параметров: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.implicit-self-field` | `warning` | Уровень диагностики неявного чтения поля через `$self` в классах с `@OPTIONS locals`: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.missing-locals` | `warning` | Уровень диагностики классов с локальными переменными без `@OPTIONS locals`: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.option-key` | `warning` | Уровень диагностики опечаток в документированных опциях и ORM-ключах: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.untainted-json-html` | `warning` | Уровень диагностики вывода чистого результата `^json:string` в HTML: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.call-vs-construct` | `warning` | Уровень диагностики известных методов коллекций и строк без `^`: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.method-doc-marker` | `warning` | Уровень диагностики комментариев документации метода, начинающихся с одиночного `#` вместо `##`: `off`, `warning`, `information`. |
| `parser3-apus.diagnostics.nolint-directive` | `warning` | Уровень диагностики ошибочных или неуместных директив `# nolint`: `off`, `warning`, `information`. |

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
(`documentRoot`, `classPathRoots`, `include`, `exclude`, `useGitignore`).
Невалидные слои сервер отклоняет целиком и возвращает ошибки с указанием файла
и JSON Pointer. При этом он сохраняет последний валидный снимок и перезагружает
каталог без переразбора CST.

Поле `project.useGitignore` (по умолчанию `true`) исключает из индексации и
проверок файлы, покрытые `.gitignore` в корне папки workspace и во вложенных
каталогах, по полным правилам git: `!`, ведущий `/`, завершающий `/`, `**`;
файл из исключённого каталога нельзя вернуть через `!`. Игнорирование действует
поверх `project.include` и `project.exclude`: `include` не возвращает
игнорируемый файл. Игнорируемые файлы не попадают в навигацию, семантические
токены и SQL-контексты; автоматические диагностики открытого игнорируемого файла
не показываются, но команда Lint File проверяет его. Явные ссылки (`@USE`,
`^use`, `classDef`, путь шаблона) в игнорируемый файл продолжают разрешаться.
В multi-root workspace `.gitignore` действует отдельно в каждой рабочей папке.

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
- **Parser3 APUS: Lint Workspace** (`parser3-apus.lintWorkspace`)
- **Parser3 APUS: Lint File** (`parser3-apus.lintFile`)
- **Parser3 APUS: Clear Lint Diagnostics** (`parser3-apus.clearLintDiagnostics`)
- Канал вывода: **Parser3 APUS**.

## Ограничения

- В v1 нет автодополнения и диагностик неразрешённых ссылок. Диагностики
  покрывают только восемь правил выше.
- Расширение не разрешает динамические пути, имена и получатели, код
  `^process`/`^eval` и рантайм-мутации `^CLASS_PATH.append` и не показывает для
  них ложных переходов и диагностик. Разрешение путей шаблонов приближает
  PF2 без вывода `templateFolder`, `templatePrefix`, `mountTo` и реального
  `searchPath` контроллеров; rename контекстных переменных намеренно не
  поддерживается.
- Multi-root workspace: каждая папка — отдельный проект, один сервер на окно.
- Базовая подсветка не знает каталог и SQL; для семантических токенов нужен
  языковой сервер.

## Сборка, упаковка и релиз

Локальные команды описаны в [README монорепозитория](../../../README.md). Версии
расширения, сервера и приватных workspace-пакетов меняются синхронно по
независимой SemVer-линии `code-vX.Y.Z` (следующая линия `0.4.0`; релизы ядра
Apus `vX.Y.Z` остаются source-only). На `apus-dev` манифесты держат dev-базу
`0.4.0-dev`; локальные `npm run package:vsix` и `npm run package:server`
подставляют в артефакты версию `0.4.0-dev.YYYYMMDDHHMM.g<sha>[.dirty]` (UTC),
не меняя отслеживаемые файлы, а чистая релизная версия остаётся как есть. Тег
`code-vX.Y.Z` запускает release-workflow: он собирает `.vsix`
(`@vscode/vsce`) и `parser3-apus-lsp-X.Y.Z.tgz` (`npm pack`) и прикладывает их
к GitHub Release. Release notes лежат в `CHANGELOG.md`.

Публикация в Marketplace/Open VSX/npm в v1 не автоматизирована. Для ручной
публикации войдите в нужный реестр и опубликуйте собранные артефакты
(`vsce publish --packagePath …` / `npm publish parser3-apus-lsp-*.tgz`); никогда
не коммитьте токены и учётные данные.
