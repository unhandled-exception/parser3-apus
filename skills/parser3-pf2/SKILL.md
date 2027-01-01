---
name: parser3-pf2
description: >
  Использовать при написании, ревью и отладке кода на Parser3 с библиотекой
  PF2: соглашения классов pf*, миксины и ленивые модули, ORM
  (pfSQLTable/pfModelTable), SQL через pfSQLConnection, контроллеры, роутер,
  middleware, шаблоны .pt, документация ##, taint. Базовые правила языка
  Parser3 — в скилле parser3-apus.
metadata:
  version: "0.9.0-dev"
  updated: "2027-01-01"
---

# PF2: правила для агента

Скилл описывает только специфику PF2; базовые правила Parser3 (экранирование,
taint, locals, `$caller`, `^process`, `^try`/`^throw`, reflection и т.д.)
смотри в скилле `parser3-apus`.

Не выдумывай сигнатуры методов и классов: читай `##`-комментарии и сигнатуры в
исходниках класса перед использованием. Источники истины:

- [репозиторий PF2](https://github.com/unhandled-exception/pf2) — README,
  [документация](https://github.com/unhandled-exception/pf2/tree/master/docs)
  и исходники классов с комментариями;
- [документация Parser3](https://www.parser.ru/docs/lang/) и
  [адаптированная документация](https://github.com/Spearance/Parser-3-Documentation).

## Соглашения PF2

- `@OPTIONS locals` в новом коде добавляют в каждый класс с локальными
  переменными (включая счётчики `^for`); опция не наследуется, в наследнике
  её указывают заново. Поля объекта — через `$self.field[...]`, локальные
  переменные — `$l...`; аргументы — `a...`.
- Классы — camelCase с префиксом `pf`; файлы — snake_case; константы —
  `UPPER_CASE`; приватные поля/методы/константы — `_name`; служебные для
  метапрограммирования — `__name__`.
- Обязательные параметры идут первыми, необязательные группируются в последний
  хеш `aOptions`; если необязательный параметр один — он может быть первым.
  Кодовые аргументы получают суффикс `Code` (`aCode`, `aElseCode`).
- Комментарии к коду — `#`; `##` — документация классов и методов (см. ниже);
  `^rem{...}` — вызов метода, а не комментарий (содержимое всё равно
  разбирается); только для временного комментирования блоков.
- Конструктор `@create[aOptions]` вызывает базовый:
  `^BASE:create[$aOptions]` (или `^BASE:create[$aOptions.tableName;$aOptions]`).
- Полный хеш `aOptions` пробрасывай по цепочке вызовов и в
  `^BASE:create[$aOptions]`: каждый уровень документирует и читает свои ключи
  (`## aOptions.<key>`), а не требует, чтобы каждый вызываемый метод принимал
  весь хеш.
- `@static:method[...]` и классы с `@OPTIONS static` вызываются статически:
  `^pfAssert:isTrue[...]`, `^pfString:parseClassDef[...]`.
- Если метод возвращает одно значение, задай дефолт в `$result[...]` и
  переопредели его по условию (или используй ранний `^return[...]`), не
  разветвляя финальный `$result` через `if/else`.
- Если метод возвращает фиксированный набор полей, `$result[...]` с дефолтами
  инициализируется сразу и заполняется по стадиям. Ранний выход и выбор между
  `^return[]` и `^return[$void]` описаны в скилле `parser3-apus`.

### Форматирование классов PF2

Базовые правила отступов, вертикального ритма, комментариев этапов, длины строк
и разделителя классов описаны в скилле `parser3-apus` (раздел
«Форматирование»). PF2 добавляет к ним заголовок класса и документацию `##`:

- Порядок заголовка класса: `@CLASS` → имя класса → `##` класса → `@BASE` →
  `@OPTIONS` (со строками опций). Все строки — с первой колонки; между
  логическими частями — пустая строка.
- `##`-документация класса идёт сразу после имени класса до `@BASE` и
  `@OPTIONS`; `##` метода — сразу после сигнатуры с первой колонки, тело после
  неё сохраняет обычный отступ.
- В `.pt`-шаблонах длинные HTML-теги переносятся по атрибутам, каждый атрибут
  ставится на отдельную строку; функции шаблона подчиняются тем же правилам
  отступов и ритма.

Пример:

```parser3
@CLASS
pfExample

## Демонстрирует правила форматирования PF2.

@BASE
pfClass

@OPTIONS
locals

@create[aOptions]
## Создаёт объект.
## aOptions.name — имя объекта.
  $aOptions[^hash::create[$aOptions]]
  ^BASE:create[$aOptions]

  ^if(^aOptions.contains[name]){
    $self.name[$aOptions.name]
  }

@getName[]
## Возвращает имя объекта.
  $result[]

# Возвращаем имя только у объекта с заданным именем.
  ^if(def $self.name){
    $result[$self.name]
  }
```

### Опции без `cleanMethodArgument`

`cleanMethodArgument` — устаревший приём старого кода; в новом коде не
используй. В PF2 и приложениях этот приём ещё встречается часто, но образцом
не служит. Он опирается на `$caller`/`$$` и неявно переписывает аргументы
вызывающего. Вместо него:

- читай необязательные поля с дефолтом: `^aOptions.flag.bool(true)`,
  `^aOptions.limit.int(0)`, `^aOptions.timeout.double(5.0)`;
- если нужны методы хеша (`contains`, `foreach`, `add`), нормализуй опции в
  начале метода:

```parser3
$aOptions[^hash::create[$aOptions]]
^if(^aOptions.contains[flag]){
  ...
}
```

Отсутствующее поле хеша/`$aOptions[$void]` даёт void, поэтому `.bool(true)` и
`^aOptions.flag.bool(true)` безопасны и читаются лучше, чем ручные проверки
`contains` с `def`.

При точечной правке метода с вызовом `cleanMethodArgument` замени этот вызов в
том методе по правилам выше, но не вычищай приём по всему файлу без отдельной
задачи: на ревью это замечание, а не блокер.

## Документирование классов и методов

- `##` — doc-комментарии. В классе они идут сразу после `@CLASS` и имени
  класса (до `@BASE`/`@OPTIONS`); в методе — сразу после строки сигнатуры (см.
  «Форматирование классов PF2»). Шапка файла (имя библиотеки/модуля) и
  внутренние комментарии в коде пишутся одиночным `#`.

Пример-шаблон:

```parser3
@CLASS
pfExample

## Загружает запись по условиям выборки.

@BASE
pfClass

@OPTIONS
locals

@load[aUserID;aOptions] -> [$.id $.title] <example.not.found>
## Загружает запись по условиям выборки.
## aUserID — идентификатор записи.
## aOptions.withDetails(false) — догрузить детали.
## aOptions.orderBy[asc|desc] — направление сортировки.
## aOptions.where{SQL} — дополнительное условие.
## Возвращает хеш записи или пустое значение.
## Бросает <example.not.found>, если запись не найдена.
  ...
```

- Описание параметра начинается с его имени. Необязательные параметры
  описываются через точку от имени хеша: `aOptions.flag(false)`,
  `aOptions.usage`, вложенные `aOptions.conf.secretKey`.
- Дефолт пиши в скобках только для явного непустого скалярного значения:
  `(false)`, `(true)`, `(100)`, `(5.0)`. Если дефолта нет (поле даёт `void`/
  пусто), не пиши ни скобок, ни кавычек, ни типа: `aOptions.usage`, а не
  `aOptions.usage("")` или `aOptions.usage[string]` — для дефолтного скаляра
  `void` и строка взаимозаменяемы.
- Тип, варианты и форму указывай в квадратных или угловых скобках только когда
  они несут смысл: варианты `[all|not_found]`, `[store|count]`; форма
  `[$.name1[] $.name2[]]`, `[$.ok $.n]`; коллекция или неочевидный тип
  `[array]`, `[hash]`, `[table<tagColumn>]`, `<hash>`; множественный тип
  `[string|int|double]`. Для простых дефолтных скаляров `[string]`, `[int]`,
  `[bool]` не пиши. Не используй `[...]` как заполнитель «любое значение» —
  пиши это словами.
- Кодовые аргументы помечай фигурными скобками: `aOptions.beforeRetry{code}`.
  Хеши данных описывай через поля `aData.field` с пояснением текстом.
  Вариадические `*aArgs` описывай в тексте: что именно принимает набор.
- Возврат и исключения: `-> [shape]` и `<exception.type>` /
  `-> [] | throws: assert.fail` в строке сигнатуры. Для дефолтного скалярного
  результата и метода без результата достаточно `-> []` (не `-> [string]`).
  Тип или форму указывай, только когда они несут смысл: варианты, форма
  `[$.field[] $.other[]]`, коллекция `[hash]`/`[array]`, множественный тип
  `[response|null]`, `[string|int|double]`. Это соглашение, а не синтаксис
  Parser3: хвост после `[параметры]` компилятор воспринимает как комментарий.
  Рекомендуй аннотации для новых и изменяемых публичных методов, не требуя
  массово переписывать старый код.
- Для приватных методов `-> [...]` полезен там, где результат — хеш с полями
  (`-> [$.ok $.n]`), а не только в прозе.
- Контракт и все опции публичного метода должны быть в `##` рядом с кодом;
  README/docs — для обзора и примеров, чтобы таблицы опций не расходились с
  реализацией. Примеры вызовов и формы результата (`## result[...]`) можно
  писать прямо в `##`.

## `pfClass` и базовые хелперы

`pfClass` — базовый предок классов PF2; его методы доступны наследникам через
`^self.method[...]` (или без `self`, если наследование очевидно):

- `^self.ifdef[$value]{fallback}` — значение, если оно `def`, иначе ленивый
  fallback (код вычисляется только при необходимости);
- `^self.ifcontains[$hash;$key]{fallback}` — поле хеша или ленивый fallback;
- `^self.assert($condition)[комментарий]` — проверка с исключением
  `assert.fail`; комментарий можно передать ленивым блоком
  `^self.assert($condition){комментарий}`.
  Также `^pfAssert:isTrue[...]`, `^pfAssert:isFalse[...]`,
  `^pfAssert:fail[...]`;
- `^self.unsafe{code}{catchCode}` — выполнить код, перехватив исключения;
  `^self.alias[name;methodJunction]` и
  `^self.defProperty[name;varName;type]` — метапрограммирование;
- `^pfString:trim`, `^pfString:parseClassDef`, `^pfString:rsplit` и др. —
  статические строковые утилиты. Перед использованием сверяйся с сигнатурой и
  `##`-комментарием класса.

## Миксины и ленивые модули

- `pfMixin` подмешивает методы донора в объект через статический вызов
  `^pfMixin:mixin[$self;...]` (в `@create`): методы копируются, если в объекте
  их ещё нет; `pfHashMixin` добавляет `contains`/`foreach` для полей объекта.
- `pfChainMixin` / `pfModelChainMixin` дают ленивые цепочки модулей:
  `^self.assignModule[name;classDef;args]`, где `classDef` — это
  `path/to/package.p@ClassName::constructor`, имя файла или голое имя класса.
  Свойство `$self.name` генерируется как `@GET_<name>[]` через
  `^process[$this]{@GET_${aName}[] ...}`; `^use[$package]`,
  `^reflection:create[className;constructor;args]` и создание объекта
  происходят только при первом обращении к свойству. Повторная привязка имени
  или отсутствующий модуль бросают `model.chain.module.*`.
- Строка `classDef` разбирается `pfString:parseClassDef[$classDef]` в хеш
  с полями `className`, `constructor`, `package` и `classDef` после `trim[]`.
  По умолчанию класс берётся из имени файла, конструктор — `create`.
  Для голого имени класса `package` пуст и `^use[$package]` не вызывается,
  поэтому класс должен быть уже загружен через `@USE` или находиться в реестре;
  путь к пакету нужен, когда класс лежит в отдельном файле.
- `^reflection:create` используется для создания объектов по строковому имени
  класса/конструктора; сгенерированные `@GET_*` живут рядом с объектом.
- Модели (`pfModelModule`, `pfModelTable`) наследуют цепочку через
  `pfModelChainMixin`; корневая модель обычно `pfModelModule`, таблицы —
  `pfModelTable` (наследник `pfSQLTable`). В `@create` модели вызывай
  `^BASE:create[...]` и `^self.assignModule[...]` для соседних моделей.

## ORM: `pfSQLTable` / `pfModelTable`

Модель описывает программное представление таблицы, а не DDL. В конструкторе:

```parser3
@CLASS
clients

## Модель клиентов.

@BASE
pfModelTable

@OPTIONS
locals

@create[aOptions]
  ^BASE:create[
    ^hash::create[$aOptions]
    $.tableName[clients]
  ]

  ^self.addFields[
    $.clientID[$.dbField[client_id] $.plural[clients] $.primary(true) $.processor[uint]]
    $.title[$.default[__ Новый клиент __]]
    $.createdAt[$.dbField[created_at] $.processor[auto_now] $.skipOnUpdate(true)]
  ]

  ^self.addFields[
    $.displayTitle[$.expression[$self.title || ' #' || $self.clientID] $.groups[reports]]
  ]
```

Поля (`addFields`/`addField`): `dbField` (snake_case имя в БД), `processor`,
`plural`, `default`, `format`, `expression`/`fieldExpression` (SQL-выражение;
для `update` нужно учитывать наличие `dbField`), `groups`, `label`, `comment`,
`widget`, `primary`, `sequence`, `skipOnInsert`/`skipOnUpdate`/`skipOnSelect`.
Выборка и изменение: `all`, `one`, `new`, `modify`, `newOrModify`, `delete`,
`modifyAll`, `deleteAll`, `count`, `aggregate` — см. `##`-комментарии класса.
`select` — алиас `aggregate`, создаваемый в `@create`
([`sql_table.p`](https://github.com/unhandled-exception/pf2/blob/master/lib/sql/models/sql_table.p)). Метод
`fetch` есть у `pfUsersModel`
([`auth.p`](https://github.com/unhandled-exception/pf2/blob/master/lib/web/auth.p)) и моделей приложений, а не у `pfSQLTable`/`pfModelTable`.

В `aggregate` SQL-поля/выражения идут отдельными аргументами через `;`, а
последняя группа `[...]` — хеш опций. Поля и опции пиши по одному на строку;
группы опций (условия, `join`, `groupBy`/`orderBy`, формат результата)
разделяй пустой строкой. Опции часто передают копией с переопределением, не
мутируя исходный хеш:

```parser3
$result[^self.aggregate[
  $self.clientID as clientID;
  count(*) as orders;
  sum($self.total) as total
][
  ^hash::create[$aOptions]
  $.status[paid]
  $.[createdAt >=][$aFrom]

  $.join[
    join clients on (clients.clientID = $self.clientID)
  ]

  $.groupBy[
    $.clientID[]
  ]
  $.orderBy[
    $.orders[desc]
  ]

  $.asTable(true)
]]
```

Условия передаются полями хеша:

```parser3
$lRows[^model.all[
  $.accountID[$id]
  $.[createdAt >=][$fromDate]
  $.[period range][$.from[date] $.to[date]]
  $.[period !range][...]
  $.[status in][^A[active;blocked]]
  $.[status !in][...]
  $.[isDeleted is][null]
  $.[AND 1][
    $.regionID[$regionID]
    $.[houseID >][0]
  ]
  $.orderBy[$.createdAt[desc]]
  $.groupBy[$.month[asc]]
  $.limit(20)
  $.offset(0)
  $.asTable(true)
  $.asHashOn[accountID]
  $.selectFieldsGroups[services]
]]
```

- Ключи-операторы: `$.[field <=][value]`, `range`/`!range`, `in`/`!in` (по
  имени поля или `plural`), `is`, вложенные `OR`/`AND`/`NOT` через
  `$.[AND 1][...]`. `where`/`having`/`window`/`join` принимают SQL-код или
  выражение; `selectFields`/`selectFieldsGroups` управляют списком полей;
  `orderBy`/`groupBy` — хеш `поле -> asc|desc` или SQL-выражение.
- Незнакомые ключи в ORM-методах и опциях модели (`aOptions`,
  `aSQLOptions` модели, `addFields`, `_defaultOrderBy`, `orderBy`/`groupBy`)
  молча игнорируются; прямые `^CSQL.*` проверяют `aSQLOptions` нативными опциями
  и бросают `called with invalid option` на незнакомом ключе. Ключи данных
  ORM пиши точно по именам полей модели; `## aOptions.<name>` сверяй
  с реальными обращениями в методе: при перекрытии метода набор
  допустимых ключей может расширяться.
- `$self.TE` — table expression (алиас таблицы для SQL), элементы полей —
  `$self.fieldName`; используй их в `$.expression[...]` и сыром SQL.
- `$.expression[...]`, `$.fieldExpression[...]`, `$.where{...}`, `$.having{...}`,
  `$.orderBy{...}`, `$.groupBy{...}`, `$.selectFields{...}` и переопределения
  `@_all*` — сырой SQL: не подставляй в них пользовательские данные без
  валидации, а значения передавай хеш-условиями `$.[field op][value]`.
- Скоупы: `^addScope[name;$options]` добавляет набор условий, который затем
  вызывается как `^model.name.all[...]`; default scope применяется к выборкам.
  `asTable`, `asHashOn`, `asArray` меняют формат результата (по умолчанию —
  хеш хешей по первичному ключу).
- Сырой SQL в моделях и сервисах выполняй через `CSQL`:
  `^CSQL.void{...}`, `^CSQL.table{...}`, `^CSQL.hash{...}`,
  `^CSQL.array{...}`, `^CSQL.string{...}`, `^CSQL.int{...}`,
  `^CSQL.double{...}`, `^CSQL.transaction[READ ONLY]{...}` /
  `^CSQL.transaction{...}`, `^CSQL.connect{...}`, `^CSQL.uncached{...}`.
  Параметры в SQL подставляй только через `'^taint[$value]'`/`^taint[...]`;
  для полностью собранного запроса — `^apply-taint[sql][$query]` внутри
  `^CSQL.connect`/`^CSQL.transaction`.
  Сырой SQL обходит процессоры/ORM-проверки: проверяй типы и не подставляй
  пользовательский ввод без taint.
- SQL форматируй построчно: ключевые слова строчными буквами, каждая клауза —
  на своей строке, отступ +2 от `^CSQL.table{`, подзапрос — ещё +2. `^if`
  внутри SQL допустим:

```parser3
$lRows[^CSQL.table{
  select c.clientID,
    (select count(*)
      from orders o
      where o.clientID = c.clientID) as orders
  from clients c
  where c.active = 1
  ^if(def $aRegionID){
    and c.regionID = '^taint[$aRegionID]'
  }
}]
```

- `pfSQLConnection` добавляет диалекты, кеш в памяти, лог запросов,
  транзакции/savepoint и `safeInsert`; опции `$.force(true)`, `$.log[...]`,
  `$.limit`, `$.offset` и т.п. смотри в классе.

## Контроллеры, роутер, middleware, ответы, ошибки

- Контроллер наследует `pfController`, инициализируется через
  `@create[aOptions]` с `^BASE:create[$aOptions]`, подключает модули
  `^self.assignModule[name;classDef;args]` и middleware
  `^self.assignMiddleware[...]`; `mountTo`/`mountToWhere` — опции
  конструктора контроллера и `aArgs` у `assignModule`, а не методы.

### Методы-маршруты

- Штатный `pfRouterDefaultProcessor` ищет обработчик по имени метода: для
  пути `/admin/posts` сначала `@/admin/posts<get>` (имя HTTP-метода запроса;
  для POST — `@/admin/posts<post>`), затем `@/admin/posts`; для корня —
  `@/INDEX<get>`, `@/<get>`, `@/INDEX`, `@/`; запасной вариант: `@/DEFAULT`.
  Имя экшна и HTTP-метод приводятся к нижнему регистру (`makeActionNames` в
  [`controllers.p`](https://github.com/unhandled-exception/pf2/blob/master/lib/web/controllers.p)).
- Для статических путей `^router.assign` не нужен.
- Два метода на один URL: `@/admin/posts<get>` и `@/admin/posts<post>`.
  Суффикс `<post>` ставят там, где важно ограничить метод; GET обычно без
  суффикса.
- Параметрические методы-маршруты вида `@/posts/{slug} ~ post[aRequest]` —
  расширение базового контроллера приложения, а не функция штатного PF2.
  Приём: в `processRequest` один раз обойти `^reflection:methods[...]`,
  разобрать имя регэкспом, заменить `{var}` на `:var` и зарегистрировать
  `^router.assign[pattern;$.call[$methodName]][$.as[$alias] $.httpMethod[post]]`.
  Reverse-имя (`$.as` или `~ alias`) передавай в `^linkTo`/`^linkFor`.
- `^router.assign[pattern;target;options]` нужен для редиректов, `render::`
  и нестандартных шаблонов путей. `target` — процессор `call->method` /
  `render->template.pt` / `redirect->/path` (или `call::`, `render::`,
  `redirect::`) либо хеш `$.call[...]`, `$.render[...]`, `$.redirect[...]`.
  Опции: `$.as[...]` — имя для reverse, `$.httpMethod[post]`,
  `$.defaults[...]`, `$.where[...]`.
- `^router.where[$.id[\d+]]` задаёт регулярные ограничения переменных
  маршрута (`:var`, `*trap`); `^router.defaults[...]` — значения по
  умолчанию.

### Ссылки, редиректы, проверки, формы

- Ссылки и редиректы формируй только через `^linkTo`/`^linkFor` и
  `^redirectTo`/`^redirectFor`, без ручных URL в контроллерах и шаблонах.
- `^linkFor[action;$object;$.form[...]]` — для хеша или объекта ORM;
  `^linkTo[action;$query]` — для скалярных параметров и query-хеша.
  `makeLinkURI` выводит все ключи query, поэтому пустые поля не передавай.
  Параметрическим маршрутам задавай reverse-имя (`$.as` или `~ alias`).
- Пустой хеш, массив или объект проверяй как
  `^if(!$lPost){^self.abort(404)}`, а не `!def $lPost.id`. 404 — когда не
  найдена одна сущность; пустой список — пустое состояние, а не 404. Скаляры
  проверяй через `def` или `eq ""`.
- В контроллерах читай формы из
  `$aRequest.form`/`.tables`/`.files`/`.elements`, а не из `$form:*`:
  `pfRequest` заполняет их копиями `$form:fields`/`tables`/`files`/`elements`
  (в тестах их задают опциями конструктора).
- Действие контроллера возвращает строку/число/хеш (обёртка `pfResponse`)
  либо бросает HTTP-исключение: `^self.abort(403)` → `http.403`,
  `^redirectTo[...]`/`^self.redirectTo[...]` → `http.<status>` (302),
  `^render[template.pt;context]`/`^self.render[...]` — рендер шаблона.
  `^self.assignVar[name;value]` и `^self.assignVars[...]` задают переменные
  шаблона по умолчанию.
- `processException` ищет метод `catch<exception.type>` или `catch<*>` в
  контроллере: объявляй `@catch<http.404>[...]`,
  `@catch<csrf.invalid.token>[...]`, `@catch<*>[...]`; проверяй наличие
  динамического метода через `$self.[$name] is junction`. `@catch<type.*>` не
  wildcard: для перехвата нужен точный тип или `catch<*>`.
- Middleware реализует `processRequest`/`processResponse`; ответ можно
  обработать хуком `response<type>` / `response<*>` (постобработка
  `processResponse`). Полезно возвращать `pfResponse` с `type`, `body`,
  `headers`, `status`.

Пример контроллера:

```parser3
@CLASS
ordersController

## Контроллер заказов.

@BASE
pfController

@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]

  ^self.assignModule[ordersModel;models/orders.p@OrdersModel;$.sql[$aOptions.sql]]

  ^router.where[$.orderID[\d+]]
  ^router.assign[orders/:orderID;call->/orders/show][$.as[order]]

@/orders/show[aRequest]
## Карточка заказа.
  $lOrder[^self.ordersModel.one[$.orderID[$aRequest.orderID]]]

  ^if(!$lOrder){
    ^self.abort(404)
  }

  $result[$.order[$lOrder] $.link[^linkFor[order;$lOrder]]]

@/orders/save<post>[aRequest]
  ^self.ordersModel.modify[$aRequest.form.orderID;$.status[$aRequest.form.status]]
  ^redirectTo[order;$.orderID[$aRequest.form.orderID]]
```

В примере `models/orders.p@OrdersModel` — синтетическая заглушка приложения;
`aOptions.sql` передают в `aOptions` конструктора контроллера из конфигурации
приложения, PF2 сам его не подставляет.

## Шаблоны `.pt`

Шаблоны PF2 — не отдельный язык, а Parser-классы, которые компилируются через
`^process` в наследников `pfTemplateParserWrapper`:

- переменные контекста доступны через `@GET_DEFAULT[aVarName]` (значения
  берутся из `context` шаблона и локального контекста `render`);
- страницы обычно объявляют функции `@main`/`@body` и подключают общий layout
  через `#@base path.pt`, а общие куски — через `#@import path.pt`; функции
  наследуются от layout. `@__main__` обычно объявляет сам layout, а
  `@__init__` — инициализатор шаблона;
- поиск шаблонов (`pfTemplateStorage.find`): имя с ведущим `/` ищется
  только по `searchPath`; с `./` — только от базового каталога шаблона;
  иначе сначала от базового каталога, затем по `searchPath`. Для соседних
  шаблонов используй `./` в обеих директивах `#@base` и `#@import` (поиск
  у них общий);
- `^include[...]`/`^import[...]` вызывают другие шаблоны из кода, но
  используются редко;
- рендер из действия контроллера: `^render[path.pt;$.var[$value]]` (метод
  `pfController.render`, вызывается также как
  `^self.render[path.pt;$.var[$value]]`) или `^template.render[...]`; контекст
  шаблона отдаётся через `@GET_DEFAULT`.
- Внутри шаблона действуют обычные правила Parser3 и taint: пользовательские
  данные экранируются по языку вывода, явные `^taint[...]` (обычная форма без
  языка), `^taint[html][...]`/`^untaint[html]{...}` используй осознанно.
  `^json:string` возвращает чистый JSON: перед вставкой в HTML оборачивай
  его в `^taint[...]` или `^taint[html][...]`; для ручной сборки JSON
  используй `^taint[json]`/`^apply-taint[json]`, для JS-строк — `^taint[js]`.
  Не вставляй сырой код/шаблон без доверия: текст шаблона компилируется через
  `^process`.

## Как обычно строят приложение на PF2

1. **Точка входа/модули**: корневой контроллер наследует `pfController`,
   создаёт модули через `assignModule`, монтирует их по путям; общие настройки
   и подключение к БД передаются в `aOptions`/`exportFields`.
2. **Маршруты и действия**: действия контроллера возвращают ответ или бросают
   `http.*`; обработчики `catch<...>` превращают ошибки в ответы; middleware
   добавляет сессии/CSRF/логирование.
3. **Модели**: `pfModelTable` с полями/процессорами/`expression`, условия через
   хеши `$.[field op][value]`; сырой SQL — через `CSQL.*` и `^taint[...]`.
4. **Шаблоны**: `.pt`-функции с `@main`/`@body` (у layout — `@__main__`),
   контекст из контроллера через `render[;context]`; вёрстка использует
   taint-правила Parser3.
5. **Ошибки**: доменные типы исключений (`user.not.found`,
   `model.chain.module.not.found`, `http.404`, `csrf.*`), проброс через
   `^throw[type;source;comment]`, перехват `@catch<...>` в контроллерах.

## Шпаргалка ключевых классов

| Класс | Назначение | Ключевые методы/поля |
|---|---|---|
| `pfClass` | базовый класс | `ifdef`, `ifcontains`, `firstdef`, `assert`, `unsafe`, `alias`, `defProperty` |
| `pfMixin` / `pfHashMixin` | подмешивание методов/хеш-интерфейса | `mixin`, `contains`, `foreach` |
| `pfChainMixin` | ленивые модули | `assignModule`, `getModule`, `modules` |
| `pfModelTable` / `pfSQLTable` | ORM-таблица | `addField(s)`, `all`, `one`, `new`, `modify`, `newOrModify`, `delete`, `aggregate`/`select` |
| `pfSQLConnection` | SQL-подключение | `connect`, `transaction`, `hash`, `table`, `array`, `string`, `int`, `double`, `void`, `uncached`, `safeInsert` |
| `pfController` / `pfRouter` | MVC/маршрутизация | `assignModule`, `assignMiddleware`, `run`, `dispatch`, `render`, `abort`, `linkTo`/`linkFor`, `redirectTo`/`redirectFor`, `assignVar`; у router — `assign` (`call->`/`render->`/`redirect->`), `where`, `defaults` |
| `pfTemplate` / `pfTemplateParserWrapper` | рендер `.pt` | `render`, `getTemplate`; у wrapper — `__render__`, `__main__` |
| `pfConsoleApp` / `pfConsoleCommand` / `pfConsoleCommandWithSubcommands` | консольное приложение и команды | `assignCommand`, `run`, `process`, `assignSubcommand` |
| `pfOS` / `pfRuntime` | ОС и среда выполнения | `pfOS`: `tempFile`, `hashFile`, `absolutePath`, `walk`; `pfRuntime` (static): `compact`, `resources`, `profile` |
| `pfUsersModel` / `pfRolesModel` / `pfRolesToUsersModel` / `pfUsersPermissions` | пользователи, роли и права | `fetch`, `new`/`modify` с паролем, `makePasswordHash`, `can`/`grant`/`revoke`, `assignRoles`, `roles`/`rolesToUsers` |
| `pfAssert` / `pfString` | утилиты (static) | `isTrue`/`fail`, `trim`, `parseClassDef`, `rsplit`, `numberDecline` |
| `pfCache` | файловый кеш | `code`, `data`, `deleteKey` |
| `pfSQLSecurityCrypt` | SQL-шифрование/подписи | `encrypt`, `decrypt`, `signString`, `makeToken`, `parseAndValidateToken` |

Подробности и точные сигнатуры — в `##`-комментариях соответствующих классов
на [GitHub PF2](https://github.com/unhandled-exception/pf2).
