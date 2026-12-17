---
name: parser3-apus
description: >
  Использовать при написании, ревью и отладке кода на Parser3 (.p/.pt):
  правила языка, экранирование, locals, @auto, ^process, кодовые блоки,
  исключения, taint, reflection, ^use и типичные ловушки. Включает
  отключаемый раздел про расширения Apus (apus/*); для работы только с
  ванильным upstream Parser3 достаточно сказать «только ванильный Parser3».
metadata:
  version: "0.1.0"
---

# Parser3: правила для агента

Скилл описывает язык Parser3 и расширения форка Apus. При первом использовании
сообщи пользователю: «Скилл описывает Parser3 и расширения Apus. Если нужен
только ванильный (upstream) Parser3, скажи “только ванильный Parser3” — раздел
“Apus-расширения” будет игнорироваться».

Если пользователь сказал «только ванильный Parser3» (а также «без Apus» или
`upstream only`), в рамках сессии игнорируй раздел `Apus-расширения`: не
предлагай `apus/*`, префикс ошибок `apus/<class>:`, secret hygiene и
lab-специфику. Если пользователь позже явно спрашивает про `apus/*`, раздел
снова активен.

Не выдумывай сигнатуры методов и классов. Источники истины:

- [документация Parser3](https://www.parser.ru/docs/) и
  [раздел по языку](https://www.parser.ru/docs/lang/);
- [адаптированная markdown-документация](https://github.com/Spearance/Parser-3-Documentation);
- [исходники upstream Parser3](https://github.com/artlebedev/parser3);
- [репозиторий Apus](https://github.com/unhandled-exception/parser3-apus).

## Лексер и экранирование

- `@CLASS`, `@USE`, `@BASE`, `@OPTIONS`, `@method` и комментарий `#` работают
  в первой колонке. `#` после отступа — литеральный текст.
- `$` и `^` активны внутри HTML, атрибутов и HTML-комментариев.
- Внутри круглых скобок выражения `#` комментирует до конца строки или до `)`.
- `^rem{...}` — вызов метода, а не комментарий: содержимое разбирается.
- `##` — синтаксически обычный комментарий; в PF2 и приложениях на нём это
  принятый маркер doc-комментариев (подробнее — в скилле `parser3-pf2`).
- Литеральные спецсимволы экранируются `^`:
  - `^^` → `^`, `^$` → `$`, `^;` → `;`, `^[` → `[`, `^]` → `]`,
    `^@` → `@`, `^(`, `^)`, `^{`, `^}`, `^"`, `^:`;
  - `^#HH` вставляет байт: `^#0A` — LF, `^#09` — TAB; `^#00` запрещён.
- Поэтому якоря regex в коде пишутся как `^^` и `^$`:

```parser3
$lRegex[^regex::create[^^\s*(\pL)(.*?)^$]]
```

- Внутри имён переменных/методов и комментариев экранирование не работает.

## Присваивание, выражения и циклы

- `$a[...]` сохраняет значение как есть, в том числе объект/коллекцию;
  несколько значений через `;` создают массив. `$a(expr)` вызывает
  `as_expr_result()`: числовая строка становится числом, массив/хеш — длиной.
  Числовые результаты методов принимай через `(...)`, иначе получишь строку.
- `$a[^t.count[]]` сохранит результат вызова как строку; для числа пиши
  `$a(^t.count[])` или `$a(^t)`.
- Логическое значение коллекции — «не пусто», числовое — длина. `^if(!$lArr)`
  проверяет пустоту массива/хеша. Для строк не используй `!$string` и
  `if($string)`: на произвольном тексте Parser3 пытается привести строку к
  числу и падает `invalid number`. Используй `is void`, `eq ""`, `def`.
- `def $x` истинно для любого bool (даже `false`) и чисел (даже `0`), ложно для
  void, пустой строки и пустых коллекций. Различай `is void` и `!def`.
- Необязательное поле хеша даёт void; `.bool(true)`, `.int(0)`, `.double(0)`
  подставляют дефолт. Для строк проверяй `is void`/`eq ""`/`def`.
- `^if` поддерживает цепочки без `elif`:
  `^if(cond1){...}(cond2){...}{else}`; форма `^if(cond)(then)(else)` —
  выражение.
- `^switch[value]{^case[a;b]{...} ^case[DEFAULT]{...}}`: несколько значений в
  одном `^case`; `DEFAULT` срабатывает только при отсутствии совпадений, даже
  если стоит раньше; строки сравниваются как строки, числа/bool — как числа/bool.
  `^switch(true){^case(cond){...}}` — цепочка условий;
  `^switch[$x.CLASS_NAME]` — диспетчеризация по типу.
- `^break[cond]` / `^continue[cond]` — условные формы; без аргумента —
  безусловные.
- В методах используй ранние `^return[...]` вместо вложенных `if/else`;
  финальный результат оставляй в `$result[...]` или `$result(...)`, не пиши
  `^return` в конце метода, если не нужен ранний выход.
- `^eval(expr)` вычисляет выражение в `as_expr_result`; `^eval(expr)[%.2f]`
  форматирует число. Внутри `$x(expr)` лишний `^eval` не нужен.
- `^string.match[pattern][options]{replacement}{notFound}` — поиск/замена по
  regex; опции (`i`, `x`, `s`, `m`, `g`, `'`, `n`, `U`) передаются строкой во
  втором параметре. В коде замены доступна таблица `$match` с захватами
  (1-based: `$match.1`, `$match.2`). Без кода замены метод возвращает таблицу
  совпадений (или число при `n`). Якоря в шаблоне — `^^` и `^$`.

## Динамические имена и вызовы

- `$$name` — значение переменной, имя которой лежит в `$name` (работает и на
  запись: `$$name[$value]`). Пример: `$lName[$$lName]`.
- `${long.name}` и `$obj.[$expr]` — динамические части имени; `$._` в
  хеш-литерале: `$.[$key][$value]`.
- `$v.$a.$b`, `$v.[$$b].x` допустимы.
- Динамический вызов метода на объекте: `^self.[$methodName][$arg1;$arg2]`.
  Junction, полученный из reflection, вызывается как обычный метод:
  `$lForeach[...]{...}` / `^lMethod[...]`.
- `^self.[$name][...]` и `$self.[$name] is junction` применяй для методов
  своих классов; для `hash`/`array`/`table`/`hashfile`/`string`/void проверка
  `$obj.method is junction` ненадёжна — используй `^reflection:methods`/
  `^reflection:method_info`.
- `^reflection:def[class;name]` проверяет наличие класса в реестре без
  `get_class`/`@autouse`; удобно для опциональной зависимости.

## `$caller`, кодовые блоки и reflection

- `$caller` в методе — доступ к кадру вызывающего: `$caller.var`,
  `$caller.[$name]`, `$caller.self`, `$caller.CLASS_NAME`, `$caller.method`.
  Через `$caller.[$name][...]` библиотеки пишут переменные вызывающего по
  имени (так работают `foreach` и другие библиотечные хелперы).
  `$caller` — не строка: `get_string` пуст, `$CALLER[$caller]` не работает.
- Аргумент `{...}` — ленивый junction (замыкание), он хранит кадр вызывающего.
  Метод может вычислить его позже через `$aCode`; так работают `ifdef` и
  отложенные default-значения.
- Проверка кода: `$x is junction` для значения; `^reflection:is[varName;code]`
  проверяет переменную с именем `varName` в caller-кадре (это имя, не
  значение!). `^reflection:is[varName;method]` — то же для метода.
- `^reflection:create[className;constructor;args...]` создаёт объект и вызывает
  указанный метод-инициализатор; `^reflection:methods`, `^reflection:method`,
  `^reflection:fields`, `^reflection:copy`, `^reflection:mixin`,
  `^reflection:override` — introspection/метапрограммирование.

## Классы, методы, `locals`, `@auto`, static

- `@OPTIONS locals` делает присваивания в методах класса локальными, если явно
  не указано `$self.field[...]`. Пер-методный вариант:
  `@method[args][locals]` или `@method[args][locals;lHelper]`.
- Чтение необъявленной локально переменной может провалиться в поле объекта
  (`VParserMethodFrame` сначала смотрит locals, потом `self`). Поэтому поля
  объекта всегда читай и пиши явно через `$self.field`.
- `@create[...]` — конструктор, вызывается `^Class::create[...]`; в наследнике
  базовый конструктор вызывают `^BASE:create[...]`. `^BASE:method[...]` —
  вызов переопределённой реализации базового класса.
- `@OPTIONS static` делает методы класса статическими; `@static:method[...]`
  помечает статическим отдельный метод. Вызов — `^Class:method[...]`.
  Встроенные классы: `^math:abs[]`, `^file:dirname[]` — статические методы;
  `^hash::create[]`, `^file::load[...]`, `^date::now[]` — конструкторы/фабрики.
- Свойства: `@GET_name[]`, `@SET_name[aValue]`, `@GET_DEFAULT[name]`,
  `@SET_DEFAULT[name;value]`. `@GET` определяет поведение объекта как
  скаляра в контекстах `expression`/`bool`/`int`/`double`/`def`; для типизации
  возвращай `$result(...)`, а не `$result[...]`.
- `@auto[]` выполняется один раз при загрузке файла через `@USE`/`^use` (даже
  если класс не создаётся). `$self` — статический класс. Обычно `@auto` не
  наследуется; наследуется только объявленный с >1 параметром (тогда получает
  `filespec` и имя класса). Не рассчитывай на `@auto` для каждого экземпляра.
- `@USE` — подключение на этапе компиляции; `^use[path]` — вызов времени
  выполнения. Путь ищется относительно текущего файла, затем по
  `$MAIN:CLASS_PATH`. Уже загруженный файл повторно не исполняется. Опции:
  `$.replace(true)` — переопределить классы, `$.main(true)` — подтянуть
  `auto.p` по пути.

## `^process`: компиляция кода на лету

`^process{code}` компилирует и исполняет Parser-код в контексте `$self` (или
`$MAIN`); `^process[$self.CLASS]{...}` добавляет методы классу;
`^process[$obj]{...}` добавляет методы в класс объекта (класс общий для
экземпляров). Опции: `$.file[...]`, `$.lineno(...)`, `$.main[alias]`,
`$.replace(bool)`.

- Внутри шаблона `^process` спецсимволы будущего кода экранируются:
  `^^` → `^`, `^$` → `$`, `^[` → `[`, `^]` → `]`, `^;` → `;`.
- `^process` прогоняет текст через `untaint_cstr(L_PARSER_CODE)`: экранируются
  только **tainted**-фрагменты, чистые строки вставляются как код без
  изменений. Не вставляй в `^process` чистые пользовательские строки;
  `^taint[as-is][...]` — сознательный и опасный обход экранирования.
- Для метапрограммирования генерируй код с явным экранированием, например:
  `^process[$self]{@GET_x[]^#0A  ^$result(^^self.x)^#0A}`.
- Если `^process` добавляет методы в класс с `@OPTIONS locals`, сгенерированный
  код наследует это поведение.

## Исключения: `^try`, `^throw`, `$exception`

```parser3
^try{
  $result[^self.doSomething[]]
}{
  ^if($exception.type eq "sql.execute"){
    $exception.handled(true)
    $result[]
  }
}{
  $self._restoreState[]
}
```

- Третий блок `^try{try}{catch}{finally}` выполняется всегда (в том числе при
  пробросе) и восстанавливает состояние. **Его вывод дописывается к результату
  `^try`**, поэтому finally-блок должен содержать только присваивания/побочные
  эффекты и ничего не печатать.
- `$exception` — хеш с `type`, `source`, `comment`, `file`, `lineno`, `colno`.
- `$exception.handled(true)` гасит исключение; без этого оно пробрасывается
  после catch/finally. Не пиши `$exception.handled(true)` + `^throw[$exception]`
  для простого rethrow: default-поведение уже пробрасывает необработанное
  исключение. Явный `^throw[type;source;comment]` или `^throw[$.type[] ...]`
  нужен, когда бросаешь новое/изменённое исключение.
- `^throw[type;source;comment]`: второй аргумент — source, третий — comment;
  пустой source можно пропустить через `;;`.

## Taint, untaint, apply-taint и SQL

У строки есть языковые теги фрагментов. При выводе/подстановке фрагменты
преобразуются под язык контекста; чистые литералы идут как есть. По умолчанию
вывод HTML, поэтому tainted-данные экранируются для HTML.

- `^taint[lang][$value]` — пометить значение языком преобразования:
  `html`, `uri`, `xml`, `json`, `regex`, `sql`, `as-is` и т.д.
  `^taint[html][$userText]` заставит экранировать текст как HTML.
- `^untaint[lang]{code}` **не снимает экранирование**: она назначает язык
  `lang` только tainted-фрагментам внутри блока, чистые литералы не меняет.
  Например, `^untaint[html]{$exception.comment}` экранирует комментарий как
  HTML внутри `<pre>...</pre>`, не превращая теги в текст.
- `^apply-taint[lang;$text]` сразу применяет преобразование и возвращает
  чистую строку; `^apply-taint[sql][$query]` — для уже собранного SQL.
- `as-is` (`^taint[as-is][...]`, `^untaint[as-is]{...}`) — явный bypass
  экранирования для доверенных данных (JSON, шаблоны, логи). Не применяй к
  пользовательскому вводу.
- В SQL тексте значения подставляй через `'^taint[$value]'` или
  `^taint[as-is]` только для доверенных фрагментов. Для `L_SQL` нужен активный
  SQL-коннект; без него ошибка `untaint in SQL language failed - no connection
  specified`. Для собранных запросов используй `^apply-taint[sql]` (или ORM).

## Короткая шпаргалка встроенных классов

- Строки: `.left(n)`, `.right(n)`, `.mid(pos;len)`, `.pos[substr]`,
  `.trim[both;chars]`, `.replace[from;to]`, `.split[,;flags]`,
  `.match[pattern][options]{...}`, `.upper[]`, `.lower[]`, `.format[fmt]`,
  `.save[]`, `.base64[]`, `.bool(default)`, `.int(default)`, `.double(default)`.
- Массивы: `^A[...]` / `^array::create[items...]`, `^array::copy[$a]`,
  `.append[...]`, `.add[$b]`, `.join[$b]`, `.insert(n)[...]`, `.remove(i)`,
  `.mid(pos;len)`, `.select(expr)`, `.sort[...]`, `.foreach[;v]{...}[sep]`,
  `.count[]`, `.contains(i)`.
- Хеши: `^hash::create[$h]` (копия), `^hash::create[]`, `.add[$b]`,
  `.sub[$b]`, `.union[$b]`, `.intersection[$b]`, `.contains[k]`, `.delete[k]`,
  `.select[k;v](expr)`, `.array[keys|values]`, `.foreach[k;v]{...}[sep]`,
  `.count[]`. `hash.sort` мутирует хеш — сначала копия, если исходник нужен.
- Таблицы: `^table::create{col1^#09col2^#0Aval1^#09val2}` (ячейки через TAB,
  строки через LF), `^table::create[nameless]{...}` — одна колонка,
  `.menu{...}[sep]`, `.foreach[row]{...}[sep]`, `.count[]`, `.columns[]`,
  `.append{...}`, `.select(...)`.
- Дата: `^date::create[...]` (строка даты, timestamp или `y;m;d;...`),
  `^date::now[]`, `^date::today[]`, `.sql-string[]`, `.iso-string[]`,
  `.unix-timestamp[]`, `.roll[...]`.
- JSON: `^json:parse[$json]` (опции `depth`, `double`, `int`, `distinct`,
  `taint`, `object`, `array`), `^json:string[$v]` (опции `indent`, `table`,
  `date`, `skip-unknown`).
- Файлы: `^file::load[text|binary;path]`, `^file::create[text|binary;path;data]`,
  `^file::stat[path]`, `^file:dirname[path]`, `^file:basename[path]`,
  `^file::exec[...]`, `.save[...]`, `.text`, `.size`, `.md5[]`.
- Регулярки/математика: `^regex::create[pattern][flags]`,
  `^math:abs[]`, `^math:round[]`, `^math:floor[]`, `^math:ceiling[]`,
  `^math:md5[]`, `^math:uuid[]`, `^math:uuid7[]`, `^math:uid64[]`.

Подробности по всем встроенным классам — в
[документации Parser3](https://www.parser.ru/docs/lang/).

## Особенности репозитория `parser3-apus`

В форке Parser3 новые встроенные классы живут в namespace `apus/*`;
экспериментальные классы на Parser3 — в `lab/` (`apusArgparse`) и не входят в
бинарник. Подробные правила репозитория (сборка, PR, коммиты с тикетом, error
texts, secret hygiene) — в глобальном
[AGENTS.md](https://github.com/unhandled-exception/parser3-apus/blob/apus-dev/AGENTS.md).

При изменении `apus/*` или поведения Parser3, описанного в этом скилле,
обновляй скилл, поднимай `metadata.version` и добавляй запись в
`CHANGELOG.md` скилла.

## Apus-расширения

> Раздел активен, только если пользователь не включил режим «только ванильный
> Parser3» / «без Apus» / `upstream only`. Если режим включён — игнорируй весь
> раздел.

Классы форка называются `apus/<class>` и вызываются методами с `/` в имени:

- `apus/crypto`: `aes-genkey`, `aes-encrypt`, `aes-decrypt`, `argon2id-crypt`,
  `genpassword`, `openssl-version`, `p3c-info`. Пример:
  ```parser3
  ^apus/crypto:aes-genkey[]
  ^apus/crypto:aes-genkey(256)
  ^apus/crypto:aes-encrypt[$data;$secret;$.mode[cbc] $.bits(256)]
  ```
- `apus/legacy`: временный мост `pg-aes-encrypt` / `pg-aes-decrypt` для
  миграции старых данных.
- Проверка доступности Apus на конкретной сборке:
  ```parser3
  $lHasApus(^reflection:def[class;apus/crypto])
  ^if($lHasApus){ ... }
  ```

Ошибки `apus/*`:

- комментарий каждой ошибки, созданной классом (своей или переведённой из
  ядра), начинается с `apus/<class>: `; тип исключения сохраняется, источник
  сохраняется, если фреймворк не подставил туда пользовательские данные;
- ошибки самого Parser3 (`unknown charset`, `base64.format`) сохраняют свой
  тип и базовый текст: `base64.format` получает добавленный контекст,
  `unknown charset` теряет имя charset из `source`;
- числовые опции и аргументы не эхо-ятся в тексте ошибки; нечисловой ввод
  получает статическое сообщение `apus/<class>: ...`, а не `number.format`;
- ошибки arity выдаёт фреймворк (`native method of '<class>' ...`,
  `Source: <method>`), не дублируй проверки `params.count()` в методах.

Экспериментальные классы `lab/*` (например, `apusArgparse`):

- не входят в namespace `apus/`, подключаются через `@USE`, ошибки — без
  префикса `apus/<class>: ` и с текстами, совместимыми с Python-эталоном.

Secret hygiene (C++-правки форка, правило охватывает все C++-классы форка,
включая `apus/gost` и будущие шифры/режимы):

- временные копии секретов (ключи, производные ключи, plaintext, пароли,
  base64-ключи) затирай на каждом выходе через `ScopedWipe`/`ScopedWipeBytes`
  из `pa_apus_crypto.h`;
- не освобождай секретный буфер присваиванием: сначала `wipe()`, затем `swap()`;
- входы и возвращаемые результаты, принадлежащие вызывающему, не затираются;
  IV/nonce, теги, шифротекст и заголовки P3C публичны.

Подробности — в глобальном
[AGENTS.md](https://github.com/unhandled-exception/parser3-apus/blob/apus-dev/AGENTS.md).
