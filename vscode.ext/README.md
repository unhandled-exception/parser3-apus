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
четырнадцать правил настраиваются через `parser3-apus.diagnostics.*` (уровни `off`,
`warning`, `information`; по умолчанию `warning`, у `commented-code` и `unused-local` — `information`), а `parser3-apus.diagnostics.method-doc-marker-class-prefixes` — список префиксов. Источник диагностик —
`parser3-apus`, код правила совпадает с ID правила.

### Диагностики

| Правило | Что сообщает | Исключения | Быстрое исправление |
| --- | --- | --- | --- |
| `undefined-local` | Чтение `$name`, которого нет среди параметров, локальных переменных, полей и методов класса, в методе с параметрами или локальными переменными либо в классе с `@OPTIONS locals`. | Шаблоны; динамические имена `$[expr]`, `$$name`, `^self.[$name]`; динамические сегменты пути `.[…]`, `.($expr)`, `.$sub` и переменные внутри них (база перед сегментом проверяется); код `^process`/`^eval`; `$match`, `$exception`, `$caller`, `$CSQL`, `$core`; переменные `foreach` и циклов; классы с динамическим `defProperty`/`defReadProperty`/`defReadWriteProperty`. | Заменить опечатку на ближайшую локальную переменную или параметр. |
| `commented-assignment` | Чтение `$var` в методе или шаблоне, где переменная присвоена только в закомментированном коде (`# $var[...]` или `# $var(...)`), а активного присваивания нет: Parser3 подставит void. | Активное присваивание в любом месте метода или шаблона; параметры, поля, `$result`, `$self` и встроенные переменные; `##`-документация, `# nolint` и код вне локального контекста. Если правило отключено или подавлено через `# nolint`, такое чтение снова проверяет `undefined-local`. | Нет. |
| `commented-code` | Блок подряд идущих `#`-комментариев в первой колонке с кодом Parser3 (вызовы `^name[...]`, переменные `$var[...]`/`$.key[...]`/`$self.x[...]`, объявления `@method[...]` и структурные операторы или строки из скобок), если в нём не меньше одного якоря, не меньше двух code-like строк и их доля среди непустых строк блока не меньше 0,5. | `##`-документация, хвостовые и expression-комментарии, комментарии внутри `^rem`, HTML-комментарии, `#` после отступа и проза без якорей; блоки, подавленные `# nolint: commented-code` на первой или последней строке блока либо ведущей зоной nolint. | «Пометить как намеренный комментарий» вставляет `# nolint: commented-code` первой строкой блока; общих nolint-исправлений у правила нет. |
| `unreachable-code` | Код в том же блоке после безусловного `^return`, `^throw`, `^break` или `^continue`: тело метода или шаблона и каждое `{...}` (ветки `^if`/`^case`/`^try`/catch/finally) проверяются независимо; условные `^break[cond]`/`^continue[cond]` и выходы внутри аргументов, условий и вложенных конструкций не считаются безусловными, код после вложенной конструкции во внешнем блоке не помечается. | Комментарии, пробелы и директивы после выхода; вложенные блоки анализируются отдельно; `.p` и `.pt`, текст шаблона учитывается. | Нет. |
| `unused-local` | Локальная переменная, которую ни разу не читают: кандидаты — объявленные во втором списке сигнатуры (объявление остаётся кандидатом и при грязной записи) и переменные методов с `@OPTIONS locals`/`allVarsLocal` с «чистой» правой частью без `^`-вызовов, `{...}`, вложенных присваиваний и мутаций; одна диагностика на переменную в методе или шаблоне. | Обычные поля классов без locals, implicit non-local `.p` `@main`, параметры, `self`, `result`, `date`, `status`, `form`, `cookie`, `request`, `response`, `env`, `session`, `caller`, `_`/`$_`; чтения, получатели вызовов и property-записи считаются использованием; методы с `$[expr]`/`$$name`/`$(expr)`, `^process`/`^eval`, динамическими сегментами и reflection/`$caller`-чтениями по имени молчат. | Нет. |
| `implicit-self-field` | Неявное чтение известного поля или модуля в классе с `@OPTIONS locals`, когда имя не объявлено и не присвоено раньше в методе. | Шаблоны; junction-методы; `$CSQL`, `$core`; явные чтения `@GET_*`/`@SET_*`; динамические сегменты пути `.[…]`, `.($expr)`, `.$sub` и переменные внутри них (база перед сегментом проверяется). | Добавить `$self.` перед именем; при нескольких таких чтениях одной переменной в методе заменить все диагностированные чтения одним действием, а при чтениях в нескольких методах — все диагностированные чтения переменной во всём классе (для partial-класса заголовок содержит имя файла). |
| `missing-locals` | Класс без `@OPTIONS locals`, в методах которого есть присваивания `$lName` или циклы `^for`. | — | Добавить `@OPTIONS locals`. |
| `invalid-partial-option` | Нарушение правил `partial`: в новом классе `partial` после метода, `@BASE` или `@USE`; в существующем — другие опции перед `partial` или повторный `partial` после переоткрытия; переоткрытие класса без `partial`. Сообщения повторяют upstream: `'partial' option should be used straight after @CLASS` и `can't append methods to '<name>' - the class wasn't marked as partial`. | В новом классе `partial` допустим после `locals`, `static`, `dynamic`. | — |
| `option-key` | Опечатка в ключе документированной опции `## aOptions.<name>`, в ключах ORM (`new`, `modify`, `shift`, `modifyAll`), а также в `orderBy`, `groupBy`, `_defaultOrderBy`, `_defaultGroupBy` (в том числе в вызовах `all`, `select`, `delete`, `shift`, `modifyAll`, `aggregate`). В option-аргументах вызовов методов проекта ключ проверяется по фактическому контракту опций — ключам, которые целевой метод читает или пробрасывает (`aOptions`, `aSQLOptions`, другой `*Options` или параметр, документированный через `## <param>.<key>`), даже без `##`-документации; документация `##` больше не закрывает и не расширяет контракт вызова, а для встроенных методов используется закрытая модель каталога; сообщение печатает ключ, допустимые опции и подсказку с префиксом параметра-хеша (`aOptions.*`, `aSQLOptions.*`, другое `*Options.*`, `$.<key>` для встроенных методов), а `data.suggestion` и quick fix работают с голым ключом. Если ключ встречается только в закомментированном коде метода (строки `#` в первой колонке или комментарий в выражении, кроме `##`-документации и `# nolint`) и не используется активно, сообщение добавляет «; код обработки опции в методе закомментирован». Полный хеш опций можно пробрасывать по цепочке вызовов: ключи, обработанные вызывающим методом или принятые другим получателем, не считаются ошибкой; для локального хеша проверяются только локально добавленные литеральные ключи (включая property-записи `$l.key[2]`), не обработанные никем: литеральные ключи учитываются по смещению вызова только из записей до вызова. Изменения `$l` (включая property-записи) в ветвлениях и циклах, управляющие вызовы с `$l` и динамические ключи консервативно открывают набор. Нераспознаваемый или неприменимый получатель либо получатель с открытым контрактом открывает его с момента вызова (вызовы до него ещё проверяются); комментарии вокруг `$l` при передаче получателю не мешают его распознать; ключи из комментариев в option-хеше и локальном литерале не читаются, и quick fix их не редактирует. Псевдо-свойство `$hash.fields` открывает набор опций только при прямой передаче `$param.fields`/`${param.fields}` в `hash::create`/`hash::union`/`hash::add` без guard-а `^param.contains[fields]` (`[fields]`, `(fields)`, `("fields")`, `('fields')`); иначе `.fields` — обычный ключ, поэтому конструкторы и `linkFor` сохраняют закрытый контракт. Guard проверяется консервативно по всему методу: отрицание или guard в одной ветке при безусловном копировании в другой всё равно считаются guard-ом. Точное совпадение с кандидатом (включая регистр) подсказку не даёт; единственное совпадение без учёта регистра возвращает кандидат. Затем в таком порядке проверяются: одна правка по истинному расстоянию Дамерау–Левенштейна для ключей длиной от 3 символов, строгий префикс (короткая строка длиной от 3 символов, кроме множественного числа и числового суффикса) и две правки для ключей длиной от 8 символов при сходстве триграмм не ниже 0,5. Префикс подсказывается, только если он единственный; подстроки не с начала не используются. При равенстве минимальных дистанций триграммы учитываются только тогда, когда и ключ, и кандидаты длиной от 8 символов, сходство лучшего кандидата не ниже 0,5, а он опережает следующий по сходству не меньше чем на 0,15, иначе подсказки нет. | Множественное число (`section`/`sections`, `date`/`dates`), числовые суффиксы (`field1`/`field2`, `field`/`field1`), легитимные соседние пары (`stime`/`utime`, `host`/`vhost`, `port`/`post`), поля миксинов, классы с `@GET_DEFAULT`; открытый набор опций, пробрасываемые ключи и hash-контекст `render`/`include`/`router.assign`. | Заменить литеральный ключ на подсказанный; для локального хеша показывается только диагностика; quick fix не редактирует комментарии. |
| `untainted-html` | Результат `^json:string` попадает в HTML без экранирования при выводе в шаблоне `.pt` или HTML-строке вне обёртки `^taint[…]`/`^taint[html][…]`; чтения внутри динамических частей имён, round-условия управляющих вызовов, square-аргументы только у main-вызовов `^switch[...]`/`^case[...]` и содержимое `<script>`/`<style>` не считаются выводом; square-аргументы других вызовов остаются потенциальным выводом. | Правило подавляют только `^taint[$value]` (один квадратный параметр) и `^taint[html][$value]`/`^taint[html;$value]` (два квадратных параметра с `html`); `^apply-taint[html][…]`, `^untaint[html]{…}`, curly- и round-формы, `^taint[]` и другие языки (`as-is`, `js`, `json`, …) не подавляют; обычные аргументы вызовов остаются потенциальным выводом. | Обернуть вывод в `^taint[…]`. |
| `call-vs-construct` | Метод коллекции или строки, записанный без `^`, когда тип получателя известен и у этого типа есть такой метод: это присваивание полю или ключу хеша, метод не выполнится. | — | Нет в v1: точка вставки `^` в цепочках нетривиальна и меняет семантику выражения; список имён следует шпаргалке встроенных классов `skills/parser3-apus/SKILL.md`. |
| `method-doc-marker` | Одиночный `#` в ведущем непрерывном блоке комментариев после сигнатуры: по умолчанию только если в блоке уже есть `##`; для методов класса, имя которого начинается с префикса настройки `parser3-apus.diagnostics.method-doc-marker-class-prefixes` и идущей после него заглавной буквы Unicode, строгий режим ловит и чисто `#`-блок. | Пустая строка обрывает блок; отступленный `#`, директивы `#@` и `# nolint`; чисто `#`-блоки вне строгих классов. | Заменить на `##` все ведущие `#`-строки документации метода. |
| `method-doc-args` | Ссылка в документации аргумента указывает на несуществующий параметр метода или описывает опцию `## <param>.<key>`, которая не читается и не пробрасывается по модели опций; если ключ встречается только в закомментированном коде метода (строки `#` в первой колонке или комментарий в выражении, кроме `##`-документации и `# nolint`), сообщение добавляет «; код обработки опции в методе закомментирован». Для опечатки в имени параметра (включая ошибку регистра в первой букве) и в ключе закрытой опции сообщение и данные диагностики содержат подсказку, если алгоритм #675 (включая префиксное правило) нашёл единственного уверенного кандидата; кандидатами для параметра служат только объявленные параметры и `aOptions`/`aSQLOptions` у variadic-метода. Строчная латинская проза форм `word:`, `word-` и `word[]` молчит, если имя не совпадает и не близко к параметру, вложенному имени или `aOptions`/`aSQLOptions`; формы `word.opt`, `word[...]`, `word(...)` и `word —` остаются ссылками. | Строчная латинская проза в формах `word:`, `word-`, `word[]`, если имя не совпадает и не близко к параметру, вложенному имени или `aOptions`/`aSQLOptions`; строки с `$`/`^`/`@`/кириллицей, описательные строки с заглавной латинской или кириллической буквы (например, `Returns — ...`), если имя не совпадает с параметром без учёта регистра, URL-строки с URI-схемой (`https://`, `http://` и т.п.), `mailto:` или `www.`, строки с именем `result` (`## result[...]`, `## result.foo`), вложенные имена из `[...]`, вариадический `*aConds` с `aOptions`/`aSQLOptions`; проверка неиспользуемой опции молчит при открытом наборе. | «Заменить на „…“» для подсказанного параметра или ключа опции, «Удалить строку комментария» для диагностированной строки `##`; подавление через `# nolint` (метод, класс или файл). |
| `nolint-directive` | Ошибочная или неуместная директива `# nolint`: неизвестный или отсутствующий ID, `all` в списке, `nolint-directive` в списке, директива вне разрешённой зоны. | Ошибки парсера и `nolint-directive` не подавляются. | — |

Быстрые исправления по курсору создают недостающие методы `@GET_*`/`@SET_*`
для обращений к свойствам и добавляют `@USE` для уникального файла класса
проекта, недостижимого из текущего файла.

### Директивы `# nolint`

| Зона | Где ставить |
| --- | --- |
| Класс | В заголовке класса после строки с именем класса. |
| Метод | После всей `##`-документации и до первой строки кода. |
| Файл без `@CLASS` | В начале файла до первой строки кода (в том числе для `main` и шаблонов с явными методами). |

- `# nolint` подавляет все настраиваемые правила в своей зоне.
- `# nolint: undefined-local, option-key` подавляет только перечисленные правила;
  ID разделяются запятыми, `all` не допускается.
- Вложенные подавления складываются; ошибки парсера и `nolint-directive` не подавляются.
- `# nolint: commented-code` на первой или последней строке блока комментариев подавляет только этот блок (маркер разделяет блоки) и не действует как зонная директива; общих nolint-исправлений у правила нет.
- Быстрое исправление по диагностике подавляемого правила добавляет
  `# nolint: <rule-id>` в подходящую объемлющую зону (метод, класс или файл)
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
  (`Cmd+]`/`Cmd+[` на macOS, `Ctrl+]`/`Ctrl+[` на Windows/Linux — независимо
  от раскладки клавиатуры) сохраняют маркеры `#`, `##`, `###` в колонке 0,
  учитывают отступ после `# ` и `## `, не трогают `#@...` и декоративные
  линейки; настройка — `parser3-apus.indent.commentAware`,
  `Tab`/`Shift+Tab` не переопределяются. Quick Fix для Parser3
  (`Cmd+.`/`Ctrl+.`) тоже привязан скан-кодом `[Period]` и работает в любой
  раскладке; для других языков это встроенный биндинг VS Code, его можно
  переопределить в `keybindings.json` через `[Period]`.
- Семантические токены LSP используют стандартные типы и не требуют
  собственной темы: подсвечиваются классы, методы, параметры, переменные,
  свойства, директивы `@CLASS`/`@USE`/`@BASE`/`@OPTIONS`, управляющие вызовы
  `^if`/`^eval`, SQL-контексты и вызовы методов у значений статических полей
  `^Class:field[.path].method[...]`. Обращения к статическим полям
  `$Class:field`, `${Class:field}` и `$CLASS.field` остаются базовыми
  `variable`/`property` без специального `class`, `static` и `defaultLibrary`; динамические `$hash.$key[...]` и `$Class:$field` не получают `static`, а вложенные `$key` и `$field` подсвечиваются как обычные переменные.
  Области (scope) семантических токенов сопоставлены с базовой палитрой для тем
  без semantic token colors; лексемы, которые базовая подсветка уже окрашивает,
  не дублируются.
- Навигация: definition и references для классов, методов, переменных, полей классов
  (включая ORM-поля из `addField`/`addFields`), свойств `@GET_*`/`@SET_*`, модулей
  `assignModule` (в references — класс, путь по `targetPath` и имя модуля), экспортируемых полей `exportFields` (references объединяют `$self.obj.field`, `$Class:field` и объявление без дублей), переменных `foreach` и статических полей
  `$Class:field`/`${Class:field}`, `$BASE:field` и `$CLASS.field` (без definition и rename у встроенных); динамическое `$Class:$field` не разрешается как
  литеральное поле: `$Class` навигируется и переименовывается как класс, а `$field` — как переменная; в `$hash.$key[value]` запись относится к `$hash`, а `$key` остаётся чтением. Вызовы `^Class:field[.path].method[...]` разрешаются
  по типу статического поля; литеральные пути `@USE`/`^use` и шаблонов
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
  директивы; после `$Class:`, `${Class:`, `$BASE:` предлагаются статические поля
  класса, после `${Class:field.` и `${Class:field.path.` — ключи hash-поля, после
  `^Class:field[.path].` — методы типа статического поля. Карточка показывает
  сигнатуру и `##`-описание. В пустом аргументе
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
  `@GET_*`/`@SET_*`, экспортируемые поля `exportFields` (объявление `$.field`, предки и миксины; без hash-ключей и переопределений потомков), модульные свойства `assignModule`, методы вместе с
  override и статически разрешёнными вызовами, классы с `@CLASS`,
  ссылками и `classDef`, а также статические поля проекта: поле с `@GET_*`/`@SET_*`
  переименовывается как общее свойство, поле, заданное только присваиванием
  `$Class:field[...]`, переименовывается только в статических обращениях; в динамическом `$Class:$field` переименовываются класс и переменная `$field`, а само динамическое поле как литеральное поле не переименовывается.
  Недопустимые имена и конфликты в области видимости
  отклоняются с сообщением на русском языке.

## Настройки

Настройки уровней правил `parser3-apus.diagnostics.*` принимают `off`, `warning` или `information`; по умолчанию `warning`, у `commented-code` и `unused-local` — `information`.

| Настройка | По умолчанию | Описание |
| --- | --- | --- |
| `parser3-apus.server.enabled` | `true` | Запускает языковой сервер; при `false` работают базовая подсветка и комментирование. |
| `parser3-apus.server.path` | `null` | Путь к отдельному `parser3-apus-lsp`; если не задан, сервер работает через Node.js внутри VS Code. |
| `parser3-apus.trace.server` | `off` | Уровень трассировки LSP: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Включает comment-aware отступы. |
| `parser3-apus.diagnostics.undefined-local` | `warning` | Уровень правила `undefined-local`. |
| `parser3-apus.diagnostics.commented-assignment` | `warning` | Уровень правила `commented-assignment`. |
| `parser3-apus.diagnostics.commented-code` | `information` | Уровень правила `commented-code`. |
| `parser3-apus.diagnostics.unreachable-code` | `warning` | Уровень правила `unreachable-code`. |
| `parser3-apus.diagnostics.unused-local` | `information` | Уровень правила `unused-local`. |
| `parser3-apus.diagnostics.implicit-self-field` | `warning` | Уровень правила `implicit-self-field`. |
| `parser3-apus.diagnostics.missing-locals` | `warning` | Уровень правила `missing-locals`. |
| `parser3-apus.diagnostics.invalid-partial-option` | `warning` | Уровень правила `invalid-partial-option`. |
| `parser3-apus.diagnostics.option-key` | `warning` | Уровень правила `option-key`. |
| `parser3-apus.diagnostics.untainted-html` | `warning` | Уровень правила `untainted-html`. |
| `parser3-apus.diagnostics.call-vs-construct` | `warning` | Уровень правила `call-vs-construct`. |
| `parser3-apus.diagnostics.method-doc-marker` | `warning` | Уровень правила `method-doc-marker`. |
| `parser3-apus.diagnostics.method-doc-marker-class-prefixes` | `["pf", "aql", "apus"]` | Префиксы классов для строгого режима `method-doc-marker`: имя класса должно начинаться с префикса и заглавной буквы Unicode; пробелы по краям обрезаются, пустые элементы игнорируются, пустой список отключает строгий режим. |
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
состав, арность и `callSyntax` берутся из C++-исходников (`parser3/src/classes` и `parser3/src/types`), а сигнатуры,
параметры, описания и документированные опции — из `parser3/operators.txt`, `docs/operators_additions.txt` и `docs/apus_operators.txt`;
комментарии `// ^...` над `add_native_method` служат запасным источником сигнатуры.
Hover по методу каталога показывает сигнатуру и описание; `npm run catalog:drift` проверяет актуальность `builtin.json`.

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

Каталог включает встроенные SQL-контексты `parser3.builtin.sql`, `parser-ru.sql-library`,
`parser-ru.sql-library-legacy`, `pf2.sql-connection`, `pf2.sql-orm-options`, `pf2.sql-orm-options-string`,
`pf2.sql-orm-aggregate`, `pf2.sql-orm-select`, `pf2.sql-as-context`, `pf2.sql-orm-options-field-expression`,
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

## Команды

- **Parser3 APUS: Restart Language Server** (`parser3-apus.restartServer`)
- **Parser3 APUS: Validate Catalog** (`parser3-apus.validateCatalog`)
- **Parser3 APUS: Lint Workspace** (`parser3-apus.lintWorkspace`) проверяет все файлы
  `.p`/`.pt` каждой папки workspace с учётом настроек индекса проекта, публикует
  диагностики в Problems и полный список в канал **Parser3 APUS**, затем показывает
  сводку. Открытые документы проверяются с несохранёнными правками, закрытые — с диска;
  диагностики и строки проблем появляются по мере проверки файлов, сообщение
  о прогрессе обновляется, финальное уведомление приходит с `final: true`, в том
  числе при отмене. Отмена атомарна: диагностики возвращаются к снимку перед сканом
  (включая открытые документы и multi-root папки), уже напечатанные строки остаются,
  а сводка не показывается. Ранее проверенный файл после закрытия пересчитывается с диска;
  никогда не сканированный только очищает диагностики закрытых вкладок.
  В symlink-workspace результаты и диагностики используют клиентские URI вкладок и папок. Команде нужны `parser3-apus.server.enabled` и открытая папка workspace; при включённом сервере она запускает его, при выключенном сообщает об ошибке.
- **Parser3 APUS: Lint File** (`parser3-apus.lintFile`) проверяет активный файл
  с несохранёнными правками (снимает debounce-таймер и берёт свежий буфер), закрытые
  индексированные — с диска, закрытые неиндексированные возвращают `null`. Открытый
  запрос переопубликовывает каждый открытый алиас по буферу и возвращает URI запроса;
  закрытый запрос при открытых алиасах возвращает primary presentation URI, читает
  диагностики с диска и публикует их только под открытыми алиасами; полностью закрытый файл публикуется под primary URI, а `untitled:` ключуется по точному URI.
- **Parser3 APUS: Clear Lint Diagnostics**
  (`parser3-apus.clearLintDiagnostics`) очищает все диагностики Parser3 APUS,
  включая результаты скана workspace; очистить результаты можно и из сводки
  Lint Workspace.
- Канал вывода: **Parser3 APUS**.

## Ограничения

- Нет диагностик неразрешённых ссылок; диагностики покрывают синтаксические
  ошибки и четырнадцать правил выше.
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
buffers. Parser syntax errors are always `error`; fourteen rules are configured via
`parser3-apus.diagnostics.*` (`off`, `warning`, `information`; `warning` by
default; `commented-code` and `unused-local` are `information`). The diagnostic source is `parser3-apus`, and the rule code matches the
rule ID.

### Diagnostics

| Rule | What it reports | Exceptions | Quick fix |
| --- | --- | --- | --- |
| `undefined-local` | Read of `$name` missing from parameters, local variables, class fields and methods, in a method with parameters or locals or in a class with `@OPTIONS locals`. | Templates; dynamic names `$[expr]`, `$$name`, `^self.[$name]`; dynamic path segments `.[…]`, `.($expr)`, `.$sub` and variables inside them (the base before a segment is checked); `^process`/`^eval` code; `$match`, `$exception`, `$caller`, `$CSQL`, `$core`; `foreach` and loop variables; classes with dynamic `defProperty`/`defReadProperty`/`defReadWriteProperty`. | Replace the typo with the nearest local variable or parameter. |
| `commented-assignment` | Read of `$var` in a method or template where the variable is assigned only in commented code (`# $var[...]` or `# $var(...)`) and there is no active assignment: Parser3 substitutes void. | Active assignment anywhere in the method or template; parameters, fields, `$result`, `$self` and built-ins; `##` documentation, `# nolint` and code outside local scope. If the rule is off or suppressed via `# nolint`, such a read is checked by `undefined-local` again. | None. |
| `commented-code` | A block of consecutive column-1 `#` comments containing Parser3 code (calls `^name[...]`, variables `$var[...]`/`$.key[...]`/`$self.x[...]`, declarations `@method[...]` and structural operators or bracket-only lines) when it has at least one anchor, at least two code-like lines and a code-like share of at least 0.5 among non-empty block lines. | `##` documentation, trailing and expression comments, comments inside `^rem`, HTML comments, indented `#` and prose without anchors; blocks suppressed by `# nolint: commented-code` on the first or last block line or by a nolint leading zone. | Mark as intentional comment inserts `# nolint: commented-code` as the first block line; the rule has no generic nolint quick fixes. |
| `unreachable-code` | Code in the same block after an unconditional `^return`, `^throw`, `^break` or `^continue`: the method or template body and each `{...}` (branches of `^if`/`^case`/`^try`/catch/finally) are checked independently; conditional `^break[cond]`/`^continue[cond]` and exits inside arguments, conditions and nested constructs are not unconditional, and code after a nested construct in the outer block is not marked. | Comments, whitespace and directives after an exit; nested blocks are analyzed separately; `.p` and `.pt`, including template text. | None. |
| `unused-local` | A local variable that is never read: candidates are names declared in the second signature list (a declaration remains a candidate even with a dirty write) and method variables with `@OPTIONS locals`/`allVarsLocal` written with a clean right-hand side without `^` calls, `{...}`, nested writes or mutations; one diagnostic per variable per method or template. | Ordinary class fields without locals, implicit non-local `.p` `@main`, parameters, `self`, `result`, `date`, `status`, `form`, `cookie`, `request`, `response`, `env`, `session`, `caller`, `_`/`$_`; reads, call receivers and property writes count as usage; methods with `$[expr]`/`$$name`/`$(expr)`, `^process`/`^eval`, dynamic segments and by-name reflection/`$caller` reads stay silent. | None. |
| `implicit-self-field` | Implicit read of a known field or module in a class with `@OPTIONS locals` when the name is not declared or assigned earlier in the method. | Templates; junction methods; `$CSQL`, `$core`; explicit `@GET_*`/`@SET_*` reads; dynamic path segments `.[…]`, `.($expr)`, `.$sub` and variables inside them (the base before a segment is checked). | Add `$self.` before the name; when a method has several such reads of one variable, replace all diagnosed reads in one action, and when reads span multiple methods, replace all diagnosed reads of the variable across the class (the partial-class title includes the file name). |
| `missing-locals` | Class without `@OPTIONS locals` whose methods contain `$lName` assignments or `^for` loops. | — | Add `@OPTIONS locals`. |
| `invalid-partial-option` | Violation of the `partial` rules: in a new class, `partial` after a method, `@BASE` or `@USE`; in an existing class, other options before `partial` or a repeated `partial` after reopening; reopening a class without `partial`. Messages repeat upstream: `'partial' option should be used straight after @CLASS` and `can't append methods to '<name>' - the class wasn't marked as partial`. | In a new class, `partial` is allowed after `locals`, `static`, `dynamic`. | — |
| `option-key` | Typo in a documented `## aOptions.<name>` option key, in ORM keys (`new`, `modify`, `shift`, `modifyAll`), or in `orderBy`, `groupBy`, `_defaultOrderBy`, `_defaultGroupBy` keys (including in `all`, `select`, `delete`, `shift`, `modifyAll`, `aggregate` calls). In method call option arguments of project methods the key is checked against the actual option contract — keys the target method reads or forwards (`aOptions`, `aSQLOptions`, another `*Options`, or a parameter documented via `## <param>.<key>`), even without `##` documentation; `##` documentation no longer closes or extends the call contract, while built-in methods use the closed catalog model; the message prints the key, allowed options and suggestion with the option-hash parameter prefix (`aOptions.*`, `aSQLOptions.*`, other `*Options.*`, `$.<key>` for built-in methods), while `data.suggestion` and the quick fix keep the bare key. If the key occurs only in commented code of the method (column-1 `#` lines or an expression comment, excluding `##` documentation and `# nolint`) and is not used actively, the message adds a note that the option handler is commented out. A full options hash may be forwarded through a call chain: keys handled by the calling method or accepted by another recipient are not errors; for a local hash only locally added literal keys left unhandled are checked (including property writes `$l.key[2]`): at a call offset literal keys come only from writes before it. Changes to `$l` (including property writes) inside branches and loops, control-flow calls receiving `$l`, and dynamic keys conservatively open the set. An unrecognized or inapplicable recipient or a recipient with an open contract opens it from its call onward (earlier calls are still checked); comments around `$l` do not prevent recognizing the recipient; keys in option-hash and local-literal comments are ignored and never edited by the quick fix. The `$hash.fields` pseudo-property opens the option set only when `$param.fields`/`${param.fields}` is passed directly to `hash::create`/`hash::union`/`hash::add` without a `^param.contains[fields]` guard (`[fields]`, `(fields)`, `("fields")`, `('fields')`); otherwise `.fields` is an ordinary key, so constructors and `linkFor` keep a closed contract. The guard is checked conservatively across the whole method: negation or a guard in one branch still counts as a guard when another branch copies unconditionally. An exact candidate match (case included) yields no suggestion; a unique case-insensitive match returns that candidate. Then the stages run in this order: one edit by true unrestricted Damerau–Levenshtein distance for keys of at least 3 characters, a strict prefix (the shorter string of at least 3 characters, excluding plurals and numeric suffixes), and two edits for keys of at least 8 characters with trigram similarity at least 0.5. A prefix is suggested only when it is the single candidate; substrings not at the start are not used. When several keys share the minimum distance, trigrams are used only when both the key and all candidates have at least 8 characters, the best candidate reaches a similarity of at least 0.5, and it leads the next one by at least 0.15, otherwise there is none. | Plurals (`section`/`sections`, `date`/`dates`), numeric suffixes (`field1`/`field2`, `field`/`field1`), legitimate neighbor pairs (`stime`/`utime`, `host`/`vhost`, `port`/`post`), mixin fields, classes with `@GET_DEFAULT`; open option sets, forwarded keys and the `render`/`include`/`router.assign` hash context. | Replace the literal key with the suggested one; a local hash gets the diagnostic only; the quick fix never edits comments. |
| `untainted-html` | The `^json:string` result reaches HTML unescaped when output into HTML in a `.pt` template or an HTML string outside a `^taint[…]`/`^taint[html][…]` wrapper; reads inside dynamic name parts, round control-flow conditions, square arguments only of main `^switch[...]`/`^case[...]` calls, and `<script>`/`<style>` contents are not treated as output; square arguments of other calls remain potential output. | Only `^taint[$value]` (one square parameter) and `^taint[html][$value]`/`^taint[html;$value]` (two square parameters with `html`) suppress the rule; `^apply-taint[html][…]`, `^untaint[html]{…}`, curly and round forms, `^taint[]`, and other languages (`as-is`, `js`, `json`, …) do not suppress it; ordinary call arguments remain potential output. | Wrap the output in `^taint[…]`. |
| `call-vs-construct` | Collection or string method written without `^` when the receiver type is known and that type has the method: this is an assignment to a field or hash key, so the method will not run. | — | None in v1: the insertion point of `^` in chains is nontrivial and changes expression semantics; the name list follows the built-in classes cheat sheet in `skills/parser3-apus/SKILL.md`. |
| `method-doc-marker` | Single `#` in the leading contiguous comment block after the signature: by default only when the block already contains `##`; for methods of a class whose name starts with a prefix from `parser3-apus.diagnostics.method-doc-marker-class-prefixes` and an uppercase Unicode letter, strict mode also catches a pure `#` block. | A blank line ends the block; indented `#`, `#@` and `# nolint` directives; pure `#` blocks outside strict classes. | Replace all leading `#` documentation lines of the method with `##`. |
| `method-doc-args` | An argument documentation reference points to a nonexistent method parameter or documents an option `## <param>.<key>` that is neither read nor forwarded by the option model; if the key occurs only in commented code of the method (column-1 `#` lines or an expression comment, excluding `##` documentation and `# nolint`), the message adds a note that the option handler is commented out. For a typo in a parameter name (including a wrong case in the first letter) or in a closed option key, the message and diagnostic data carry a suggestion when algorithm #675 (including the prefix rule) finds a single confident candidate; parameter candidates are only declared parameters and `aOptions`/`aSQLOptions` for variadic methods. Lowercase Latin prose in `word:`, `word-` and `word[]` forms is silent when the name neither matches nor is close to a parameter, nested name or `aOptions`/`aSQLOptions`; `word.opt`, `word[...]`, `word(...)` and `word —` forms remain references. | Lowercase Latin prose in `word:`, `word-`, `word[]` forms when the name neither matches nor is close to a parameter, nested name or `aOptions`/`aSQLOptions`; lines starting with `$`/`^`/`@`/Cyrillic, descriptive lines starting with an uppercase Latin or Cyrillic letter (for example, `Returns — ...`) unless the name matches a parameter case-insensitively, URL lines with a URI scheme (`https://`, `http://`, etc.), `mailto:`, or `www.`, `result` lines (`## result[...]`, `## result.foo`), nested names from `[...]`, variadic `*aConds` with `aOptions`/`aSQLOptions`; the unused-option check is silent for an open set. | Replace the parameter or option key with the suggested value, delete the diagnosed `##` comment line, or suppress with `# nolint` (method, class or file). |
| `nolint-directive` | Malformed or misplaced `# nolint` directive: unknown or missing ID, `all` in the list, `nolint-directive` in the list, directive outside an allowed zone. | Parser errors and `nolint-directive` are never suppressed. | — |

Cursor quick fixes create missing `@GET_*`/`@SET_*` methods for property accesses
and add `@USE` for a unique project class file not reachable from the current
file.

### `# nolint` directives

| Zone | Where to place |
| --- | --- |
| Class | In the class header after the class name line. |
| Method | After all `##` documentation and before the first code line. |
| File without `@CLASS` | At the start of the file before the first code line (including `main` and templates with explicit methods). |

- `# nolint` suppresses all configurable rules in its zone.
- `# nolint: undefined-local, option-key` suppresses only the listed rules; IDs are
  comma-separated, `all` is not allowed.
- Nested suppressions combine; parser errors and `nolint-directive` are never suppressed.
- `# nolint: commented-code` on the first or last line of a comment block suppresses only that block (the marker splits blocks) and does not act as a zone directive; the rule has no generic nolint quick fixes.
- A diagnostic quick fix on a suppressible rule adds `# nolint: <rule-id>` to a
  suitable enclosing zone (method, class or file) and appends the ID to an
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
  (`Cmd+]`/`Cmd+[` on macOS, `Ctrl+]`/`Ctrl+[` on Windows/Linux, regardless
  of keyboard layout) keeps `#`, `##` and `###` markers in column 0, indents
  after `# ` and `## `, and leaves `#@...` and decorative rules alone; the
  setting is `parser3-apus.indent.commentAware`, and `Tab`/`Shift+Tab` are not
  overridden. The Parser3 Quick Fix shortcut (`Cmd+.`/`Ctrl+.`) also uses the
  `[Period]` scan code and works in any layout; for other languages VS Code's
  built-in binding is unchanged and can be overridden in `keybindings.json`
  with `[Period]`.
- LSP semantic tokens use standard types only and need no custom theme: classes,
  methods, parameters, variables, properties, `@CLASS`/`@USE`/`@BASE`/`@OPTIONS`
  directives, control calls `^if`/`^eval`, SQL contexts and method calls on static
  field values `^Class:field[.path].method[...]` are highlighted. Static field
  accesses `$Class:field`, `${Class:field}` and `$CLASS.field` stay plain
  `variable`/`property` without special `class`, `static` or `defaultLibrary`; dynamic `$hash.$key[...]` and `$Class:$field` get no `static`, and the nested `$key` and `$field` are highlighted as ordinary variables.
  Semantic token scopes map to the basic palette for themes without semantic token
  colors; lexemes already colored by basic highlighting are not duplicated.
- Navigation: definition and references for classes, methods, variables, class
  fields (including ORM fields from `addField`/`addFields`), `@GET_*`/`@SET_*`
  properties, `assignModule` modules (references cover class, path by `targetPath` and module name), `exportFields` exported fields (references merge `$self.obj.field`, `$Class:field` and declaration without duplicates), `foreach` variables, static fields
  `$Class:field`/`${Class:field}`, `$BASE:field` and `$CLASS.field` (builtin fields have no definition or rename); dynamic `$Class:$field` is not resolved as a literal field:
  `$Class` navigates and renames as a class, `$field` as a variable, and in `$hash.$key[value]` the write belongs to `$hash` while `$key` stays a read. Literal paths of
  `@USE`/`^use` and templates work as document links, and `^include` resolves as a
  call to a project `@include`. Supported constructs include `classDef` in
  `assignModule`, bare `path@Class`/`path@Class::constructor` literals, PF2 lazy
  model chains, `core` in chains, and statically known types of properties and
  method results; calls `^Class:field[.path].method[...]` resolve through the
  static field type. Builtin, `apus/*` and catalog symbols have no definition;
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
  `#@`; after `$Class:`, `${Class:`, `$BASE:` static class fields are suggested,
  after `${Class:field.` and `${Class:field.path.` — hash keys, after `^Class:field[.path].` — methods of
  the static field type. The card shows the signature and `##`
  documentation. In an empty call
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
  class fields and ORM keys, `@GET_*`/`@SET_*` properties, `exportFields` exported fields (declaration `$.field`, ancestors and mixins; no hash keys or descendant overrides), `assignModule` module
  properties, methods with overrides and statically resolved calls, classes
  with `@CLASS`, references, `classDef` and project static fields (`@GET_*`/`@SET_*`
  — as a shared property, `$Class:field[...]` assignment-only — in static uses
  only). In dynamic `$Class:$field` the class and the `$field` variable are renamed, while the dynamic field itself is not renamed as a literal field. Invalid names and scope conflicts are
  rejected with a Russian message.

## Settings

Rule level settings under `parser3-apus.diagnostics.*` accept `off`, `warning` or `information`; `warning` is the default, while `commented-code` and `unused-local` are `information`.

| Setting | Default | Description |
| --- | --- | --- |
| `parser3-apus.server.enabled` | `true` | Starts the language server; when `false`, basic highlighting and commenting still work. |
| `parser3-apus.server.path` | `null` | Path to a standalone `parser3-apus-lsp`; when unset, the server runs through Node.js inside VS Code. |
| `parser3-apus.trace.server` | `off` | LSP trace level: `off`, `messages`, `verbose`. |
| `parser3-apus.indent.commentAware` | `true` | Enables comment-aware indentation. |
| `parser3-apus.diagnostics.undefined-local` | `warning` | Level for the `undefined-local` rule. |
| `parser3-apus.diagnostics.commented-assignment` | `warning` | Level for the `commented-assignment` rule. |
| `parser3-apus.diagnostics.commented-code` | `information` | Level for the `commented-code` rule. |
| `parser3-apus.diagnostics.unreachable-code` | `warning` | Level for the `unreachable-code` rule. |
| `parser3-apus.diagnostics.unused-local` | `information` | Level for the `unused-local` rule. |
| `parser3-apus.diagnostics.implicit-self-field` | `warning` | Level for the `implicit-self-field` rule. |
| `parser3-apus.diagnostics.missing-locals` | `warning` | Level for the `missing-locals` rule. |
| `parser3-apus.diagnostics.invalid-partial-option` | `warning` | Level for the `invalid-partial-option` rule. |
| `parser3-apus.diagnostics.option-key` | `warning` | Level for the `option-key` rule. |
| `parser3-apus.diagnostics.untainted-html` | `warning` | Level for the `untainted-html` rule. |
| `parser3-apus.diagnostics.call-vs-construct` | `warning` | Level for the `call-vs-construct` rule. |
| `parser3-apus.diagnostics.method-doc-marker` | `warning` | Level for the `method-doc-marker` rule. |
| `parser3-apus.diagnostics.method-doc-marker-class-prefixes` | `["pf", "aql", "apus"]` | Class name prefixes for strict `method-doc-marker` mode: the class name must start with a prefix plus an uppercase Unicode letter; surrounding whitespace is trimmed, empty values are ignored, an empty list disables strict mode. |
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
class/method structure, arity and `callSyntax` come from C++ sources (`parser3/src/classes` and
`parser3/src/types`), while signatures, parameters, descriptions and documented options come from
`parser3/operators.txt`, `docs/operators_additions.txt` and `docs/apus_operators.txt`; `// ^...` comments above `add_native_method` serve as a
signature fallback. Hover on a catalog method shows the signature and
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

The catalog includes built-in SQL contexts `parser3.builtin.sql`, `parser-ru.sql-library`,
`parser-ru.sql-library-legacy`, `pf2.sql-connection`, `pf2.sql-orm-options`, `pf2.sql-orm-options-string`,
`pf2.sql-orm-aggregate`, `pf2.sql-orm-select`, `pf2.sql-as-context`, `pf2.sql-orm-options-field-expression`,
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

## Commands

- **Parser3 APUS: Restart Language Server** (`parser3-apus.restartServer`)
- **Parser3 APUS: Validate Catalog** (`parser3-apus.validateCatalog`)
- **Parser3 APUS: Lint Workspace** (`parser3-apus.lintWorkspace`) checks all `.p`/`.pt`
  files of every workspace folder with project index settings, publishes diagnostics
  to Problems and the full list to the **Parser3 APUS** output channel, then shows a
  summary. Open documents use unsaved content, closed files are read from disk;
  diagnostics and problem lines appear as files are checked, and the progress
  message updates, including `final: true` on cancellation. Cancellation is atomic:
  diagnostics return to the pre-scan snapshot (including open documents and
  multi-root folders), already printed lines stay, and the success summary is not
  shown. A previously scanned file is recalculated from disk on close; a
  never-scanned one only clears closed-tab diagnostics. In symlink workspaces results and diagnostics use client URIs of tabs and folders. The command requires `parser3-apus.server.enabled` and an open workspace folder; it starts the server when enabled and reports an error when disabled.
- **Parser3 APUS: Lint File** (`parser3-apus.lintFile`) checks the active file including unsaved
  edits (cancels the pending debounce timer and reads the fresh buffer), reads closed
  indexed files from disk and returns `null` for closed unindexed ones. An open request
  republishes each open alias from its buffer and returns the request URI; a closed
  request with open aliases returns the primary presentation URI, reads diagnostics from disk and publishes them only under the open aliases; a fully closed file is published under the primary URI, and `untitled:` is keyed by the exact URI.
- **Parser3 APUS: Clear Lint Diagnostics**
  (`parser3-apus.clearLintDiagnostics`) clears all Parser3 APUS diagnostics,
  including workspace scan results; you can also clear results from the Lint
  Workspace summary.
- Output channel: **Parser3 APUS**.

## Limitations

- There are no unresolved-reference diagnostics; diagnostics cover parser syntax
  errors and the fourteen rules above.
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
