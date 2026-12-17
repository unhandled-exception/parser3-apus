# SQL-контексты в Parser3, parser.ru/lib/sql и PF2

Research по тикету
[#181](https://github.com/unhandled-exception/parser3-apus/issues/181) для карты
[#179](https://github.com/unhandled-exception/parser3-apus/issues/179).

## Источники и снимки

- `parser3-apus` @ `origin/apus-dev` `473c8630` (ветка исследования
  `research/sql-contexts`):
  - исходники классов Parser3: `parser3/src/classes/*.C`,
  - тесты SQL: `parser3/tests/388-sql.html`, `428-sql.html`, `429-sql.html`,
  - документация Parser 3.5.0 (PDF с parser.ru):
    `https://www.parser.ru/f/1/docs/parser3_5_0.ru.pdf` (§12.6 `connect`,
    урок 4 «Работа с БД», §11.1 литералы).
- `unhandled-exception/pf2` @ `5176964ac16a8cdf013926ff50b72fcd184d5253`
  (клонирован 2026-12-16): `lib/sql`, `lib/security/sql_security.p`,
  `lib/locks/pg_locks.p`, `lib/console/commands/{mysql,pgsql}.p`,
  `lib/web/helpers/antiflood.p`, `ut/sql`, `docs/sql/sql_table.md`.
- `unhandled-exception/pf2-secrets-app` и `pf2-project-template` (HEAD на
  2026-12-16): реальные модели/конфиги на PF2.
- `parser.ru/lib/sql`: статья и архив
  `http://www.parser.ru/lib/sql/Sql.zip` (версия 2.8, `Sql.p`, `MySql.p`,
  `PgSql.p`, `MsSql.p`, `Oracle.p`, `SQLite.p`, `SqlInfo.p`, `SqlLog.p`).
- `parser.ru/examples/sql/` — статья «О переносимости SQL запросов».
- В самом `parser3-apus` на `origin/apus-dev` SQL-вызовов в `.p`/`.pt`
  вне `parser3/tests` не найдено; `apus/*` SQL-классов пока нет.

---

## 1. Как SQL-тело устроено в Parser3

### 1.1 SQL передаётся как code-junction `{...}`, а не как строка

Все встроенные SQL-методы и коннекторные обёртки библиотек принимают SQL
первым параметром в фигурных скобках. В C++ это проверяется буквально:

```cpp
Value& statement=params.as_junction(0, "statement must be code");
...
const String& statement_string=r.process_to_string(statement);
const char* statement_cstr=statement_string.untaint_cstr(String::L_SQL, r.connection());
```

(`parser3/src/classes/table.C:1491-1522`, аналогично
`void.C:46-64`, `void/int/double/string/hash/array/file`).

В грамматике `compile.y` фигурный параметр метода — это
`store_curly_param: '{' store_curly_param_parts '}'`
(`parser3/src/main/compile.y:587-625`), а тело метода/конструктора —
`OP_CURLY_CODE__STORE_PARAM` / `OP_CURLY_CODE__CONSTRUCT`
(`compile.y:482-486`, `596-605`). То есть `{...}` — это код Parser3,
результат вычисления которого становится текстом SQL-запроса.

Следствия:

- `^table::sql{$query}` — правильный способ передать заранее собранную
  строку: код в `{...}` просто выводит `$query`. `^table::sql[$query]` — это
  уже строка/значение, а не code-junction, и метод вернёт ошибку
  «statement must be code».
- Внутри SQL-тела можно писать любые выражения Parser3; они выполняются до
  передачи текста драйверу. Поэтому SQL-подсветка обязана быть гибридной:
  внутри `{...}` не «SQL с вставками», а **код Parser3, генерирующий SQL**.
- Встроенные SQL-методы — `Method::CT_STATIC`/`CT_DYNAMIC`
  (`table.C:1759`, `hash.C:858`, `array.C:1114`, `string.C:887`,
  `double.C:136`, `int.C:136`, `void.C:82`, `file.C:1370`), поэтому
  синтаксис вызова — `^Class:method` или `^Class::method` (конструкторы
  `table/hash/array/file` — с `::`, см. также официальный список в
  `parser3_5_0.ru.pdf`, §12.6).

### 1.2 Лексика тела `{...}`: что реально специально для Parser3

В состоянии `LS_METHOD_CURLY` (`parser3/src/main/compile.y:1565-1598`)
специальными являются только:

- `$` — начало интерполяции переменной (`$x`, `${x}`, `$self.x`);
- `^` — начало вызова/экранирования;
- `;` — разделитель параметров/частей в грамматике (`store_curly_param_parts`);
- `{` и `}` — учитываются как вложенность/конец code-блока.

Дополнительно глобальный лексер до входа в state-switch:

- в первой колонке строки `#` запускает комментарий Parser3 до конца строки
  (`compile.y:983-996`);
- `^` экранирует пунктуацию `^ $ ; @ ( ) [ ] { } " :` и `^#HH` даёт
  символ с hex-кодом (`compile.y:923-981`);
- `@` в первой колонке внутри code-блока даёт `BAD_METHOD_DECL_START`
  (`compile.y:888-897`).

Практическая таблица для SQL-тела:

| В исходнике SQL-тела | Как понимает Parser3 | Что писать для SQL |
|---|---|---|
| `$var`, `${name}`, `$self.x` | интерполяция Parser3 | так и задумано; для буквального `$` — `^$` |
| `^method[...]`, `^if(...){...}`, `^taint[...]` | вызов Parser3 | так и задумано; для буквального `^` — `^^` |
| `^;` | экранированный `;` | единственный штатный способ написать `;` в SQL-тексте |
| `;` | разделитель частей code-параметра | не использовать как SQL `;` |
| `{`, `}` | вложенность/конец code-блока | для буквальных скобок — `^{`, `^}` |
| `#` в начале строки | комментарий Parser3 | для MySQL `#`-комментария — `^#` (или `--`, `/* */`) |
| `@` в начале строки | ошибка декларации метода | `^@` |
| `'...'`, `"..."` | **обычные литеральные символы** в `LS_METHOD_CURLY` (не строковые литералы Parser3) | SQL-кавычки пишутся как есть |
| `(`, `)`, `[`, `]` | обычные символы вне вложенных выражений Parser3 | SQL-скобки пишутся как есть |

Ключевой нюанс: SQL-кавычки **не являются лексической границей для Parser3**.
Внутри `'...'` или `"..."` в SQL-теле Parser3 всё равно увидит `$`, `^`, `;`
и `{`/`}`. Именно поэтому в тестах Parser3 несколько SQL-запросов в одном
теле разделяются `^;`:

```html
^void:sql{delete from pets where pet='' ^; delete from pets where pet=''}
```

(`parser3/tests/388-sql.html:44-46`), а вставка данных формы выглядит как
`'$form:date'` (`parser3_5_0.ru.pdf`, урок 4). В свою очередь вложенные
выражения Parser3 (`^if(...)`, `^for[...](...){...}`, `^taint[...]`) имеют
собственную строковую/вычислительную лексику: например, внутри `^if` или
`^taint` кавычки уже принадлежат Parser3.

### 1.3 Модель разметки SQL-тела

Тело `{...}` следует разбирать в два слоя:

1. **Лексер Parser3** строит дерево и выделяет:
   - литеральные куски текста, которые попадут в SQL;
   - Parser3-выражения (`^...`, `$...`, `${...}`), включая вложенные
     code-блоки (`^if`, `^for`, `^switch`, `^taint`, вызовы методов);
   - Parser3-экранирования (`^;`, `^$`, `^#`, `^{`, `^}`, `^^`, ...).
2. **SQL-лексер** работает только над литеральной проекцией, где
   Parser3-экранирования уже раскрыты в символы (`^;` → `;`, `^$` → `$`,
   `^{` → `{`), а Parser3-выражения представлены «дырами» (holes).
   SQL-строки/комментарии/идентификаторы анализируются уже поверх этой
   проекции, с сохранением исходных позиций для semantic tokens.

Вложенные Parser3-выражения внутри SQL-тела самодостаточны: их аргументы
разбираются как Parser3, а не как SQL. Исключение — литеральные ветви
управляющих конструкций, которые тоже выводят SQL-фрагмент:
`^if(def $lPrefix){like '$lPrefix%'}` в
`pf2/lib/console/commands/mysql.p:156` или
`^if($lIgnoreKeyCase){upper(...)}{...}` в
`pf2/lib/sql/models/generics/settings/sql_settings.p:37-40`. Это открытый
вопрос для точной подсветки (см. §9).

---

## 2. Инвентаризация реальных форм вызовов и получателей

### 2.1 Встроенные SQL-методы Parser3

Источник: `parser3/src/classes/*.C`, официальный список §12.6
`parser3_5_0.ru.pdf`, тесты `388-sql.html`, `428-sql.html`, `429-sql.html`.

| Получатель / синтаксис | Метод C++ | Тип метода | SQL-аргумент | Опции (не SQL) | Примеры |
|---|---|---|---|---|---|
| `^void:sql{query}` | `void.C:46-64`, `add_native_method` `void.C:82` | static | param 0, `{}` | `$.bind[...]` | `^void:sql{create table pets (...)}` |
| `^int:sql{query}` | `int.C:85-136` | static | param 0, `{}` | `bind`, `limit`, `offset`, `default` | `^int:sql{select 2}[$.default(0)]` |
| `^double:sql{query}` | `double.C:85-136` | static | param 0, `{}` | `bind`, `limit`, `offset`, `default` | `^double:sql{select -2}` |
| `^string:sql{query}` | `string.C:537-592`, `887` | static | param 0, `{}` | `bind`, `limit`, `offset`, `default` (код) | `^string:sql{select pet from pets}[$.limit(1)]` |
| `^hash::sql{query}` | `hash.C:328-367`, `858` | dynamic/constructor | param 0, `{}` | `bind`, `limit`, `offset`, `distinct`, `type` | `^hash::sql{$query}[$options]` |
| `^array::sql{query}` | `array.C:447-520`, `1114` | dynamic/constructor | param 0, `{}` | `bind`, `limit`, `offset`, `distinct`, `sparse`, `type` | `^array::sql{$query}[$options $.sparse(true)]` |
| `^table::sql{query}` | `table.C:1491-1522`, `1759` | dynamic/constructor | param 0, `{}` | `bind`, `limit`, `offset` | `^table::sql{select 2+2}` |
| `^file::sql{query}` | `file.C:1097-1145`, `1370` | dynamic/constructor | param 0, `{}` | `name`, `content-type`, `limit`, `offset` | `^file::sql{select aggressive,'test.txt' from pets}` |

Важно разделять:

- `^connect[строка подключения]{код}` — **не SQL-контекст**: в `[...]`
  строка соединения, в `{...}` обычный код Parser3, внутри которого могут
  быть `^void:sql{...}`, `^table::sql{...}` и т. п.
  (`parser3_5_0.ru.pdf`, §12.6; `parser3/tests/388-sql.html:31`).
- `^file.sql-string[]` (`file.C:1031-1036`, `1366`) и
  `^date.sql-string[]` (`date.C:578`) — хелперы SQL-экранирования значения,
  а не SQL-запросы. Их не нужно подсвечивать как SQL-тело.
- Динамические имена методов (`^self.CSQL.[$lResultType]{...}` в
  `pf2/lib/sql/models/sql_table.p:360`, `^self.[$sType]{$jQuery}` в
  `Sql.p:422`) синтаксически не отличимы от обычного вызова; в v1 они вне
  статического каталога.

### 2.2 `parser.ru/lib/sql` (Sql.p v2.8)

Классы: `Sql` (базовый), `MySql`, `PgSql`, `MsSql`, `Oracle`, `SQLite`,
плюс `*Comp`-совместимые обёртки.

Объект создаётся пользователем с произвольным именем
(`$oSql`, `$sql`, `$db`, `$self.CSQL` и т. д.):

```parser3
^use[MySql.p]
$oSql[^MySql::create[$SQL.connect-string; $.bDebug(1) $.sCacheDir[/../data/sql_cache]]]
```

Методы, принимающие SQL-тело (первый параметр — code-блок, далее
SQL-опции и опции кеша):

| Метод | Строка `Sql.p` | Форма вызова | Примечание |
|---|---|---|---|
| `void` | `Sql.p:103-108` | `^oSql.void{INSERT INTO info (name) VALUES ('$form:name')}` | без результата; кеш не пишется |
| `int` | `Sql.p:111-115` | `^oSql.int{select count(*) from t}` | |
| `double` | `Sql.p:118-122` | `^oSql.double{select 1.5}` | |
| `string` | `Sql.p:125-129` | `^oSql.string{select name from t limit 1}` | |
| `table` | `Sql.p:132-136` | `$t[^oSql.table{SELECT ...}[$sqlOpts][$cacheOpts]]` | |
| `hash` | `Sql.p:139-143` | `^oSql.hash{SELECT ...}[$sqlOpts]` | |
| `file` | `Sql.p:146-150` | `^oSql.file{SELECT ...}` | |
| `sql` (legacy) | `Sql.p:420-433` | `^oSql.sql[table]{SELECT ...}` | `sType` идёт отдельным квадратным параметром, SQL-тело — следующий параметр; внутри переадресация `^self.[$sType]{$jQuery}` |

Внутри самих классов библиотеки SQL-вызовы выглядят так:

- `^void:sql{START TRANSACTION}` / `{COMMIT}` / `{ROLLBACK}`
  (`MySql.p:132-155`; у `PgSql`, `MsSql`, `Oracle`, `SQLite` свои
  диалектные варианты);
- `^int:sql{SELECT last_insert_id()}[$.default{0}]` (`MySql.p:85-88`),
  `^int:sql{SELECT LASTVAL()}[$.default{0}]` (аналогично в `PgSql.p:90`);
- `^table::sql{EXPLAIN $sQuery^if(def $hSqlOptions && def $hSqlOptions.limit){ LIMIT ...}}`
  (`MySql.p:157-165`) — пример вложенного Parser3 `^if` прямо в теле;
- `^void:sql{UPDATE ...}` внутри `@setLastInsertID` (`Sql.p:170-176`).

Диалектные методы-хелперы библиотеки (`@today`, `@now`, `@year`,
`@month`, `@day`, `@ymd`, `@time`, `@dateDiff`, `@dateSub`, `@dateAdd`,
`@dateFormat`, `@lastInsertID`, `@substring`, `@upper`, `@lower`,
`@concat`, `@password`, `@leftJoin`, `@quote`) возвращают SQL-фрагменты
строками (`$result[CURDATE()]`, `$result[YEAR($sSource)]` и т. п.). Они
**не являются SQL-контекстами по форме вызова**: в исходнике библиотеки
это обычные Parser3-методы со строковыми литералами; в пользовательском
SQL-теле результат такого вызова — вложенное Parser3-выражение (`^oSql.today[]`).

### 2.3 PF2

#### 2.3.1 `pfSQLConnection` и наследники (`lib/sql/connection.p`)

Методы-обёртки над встроенными `^*:sql` (все принимают code-блок):

| Метод | Строка `connection.p` | Что внутри |
|---|---|---|
| `table` | 216-222 | `^table::sql{$lQuery}[$aSQLOptions]` |
| `hash` | 224-230 | `^hash::sql{$lQuery}[$aSQLOptions]` |
| `array` | 232-238 | `^array::sql{$lQuery}[$aSQLOptions]` |
| `file` | 240-246 | `^file::sql{$lQuery}[$aSQLOptions]` |
| `string` | 248-254 | `^string:sql{$lQuery}[$aSQLOptions]` |
| `double` | 256-262 | `^double:sql{$lQuery}[$aSQLOptions]` |
| `int` | 264-270 | `^int:sql{$lQuery}[$aSQLOptions]` |
| `void` | 272-280 | `^void:sql{$lQuery}[$aSQLOptions]` |

Пользовательские вызовы в `pf2` и примерах:

```parser3
^self.CSQL.void{INSERT INTO $lTable (a, b) VALUES (1, 1001)}
^self.sut.int{select 1}[$.limit(1) $.offset(0)]
^self._CSQL.hash{select ...}[$.type[string]]
^self.CSQL.string{select id from $self._tableName where id = '^taint[$lToken.id]' ...}
```

(`ut/sql/sql_connection_test.p:25,144,151,160,173,184,209`;
`lib/sql/models/generics/settings/sql_settings.p:37-40`;
`lib/web/helpers/antiflood.p:271-283`).

**Не являются SQL-телами**, хотя тоже принимают `{...}`:

- `connect{aCode}` (`connection.p:89-103`), `transaction{aCode}`
  (`connection.p:105-160`), `savepoint{aNameOrCode;aCode}` (`162-195`),
  `safeInsert{aInsertCode}{aExistsCode}` (`282-286`), `uncached{aCode}`
  (`77-87`): их code-блок — обычный Parser3-код, внутри которого могут
  быть SQL-вызовы (`^CSQL.transaction{ ^self.CSQL.void{...} }`, см.
  `secrets-app/app/models/messages.p:46,93,109`).
- `pfSQLSecurityCrypt.encrypt/decrypt`
  (`lib/security/sql_security.p:105-155`) — обычные Parser3-методы; внутри
  у них есть `^self.CSQL.string{ SELECT ^self._applyPattern[...] ... }`, где
  SQL-контекст задаёт именно `.string{...}`, а `^self._applyPattern` —
  вложенное Parser3-выражение, результат которого подставляется в SQL.

#### 2.3.2 ORM `pfSQLTable` (`lib/sql/models/sql_table.p`)

CRUD/выборки (`all`, `one`, `select`/`aggregate`, `count`, `union`, `new`,
`modify`, `delete`, `shift`, `modifyAll`, `deleteAll`, `get`) принимают
опции-хеши, а не целые SQL-запросы. Но внутри опций есть **SQL-фрагменты**
двух синтаксических форм: code-блок `{...}` и строковый литерал `[...]`.

| Место в PF2 | Строка/пример | Форма SQL-фрагмента | Пример |
|---|---|---|---|
| `all/one/select/aggregate/count/union` options `where` | `docs/sql/sql_table.md:372` | `$.where{...}` | `$.where{$ct.createdAt between date_sub("^_now.sql-string[]", interval 1 month) and "^_now.sql-string[]"}` |
| options `having`, `window`, `orderBy`, `groupBy`, `selectFields`, `join` | `sql_table.p:342-348,777-785` | `$.key{...}` (или `[hash]` для order/group) | `^ct.all[$.orderBy{title asc, $ct.clientID desc}]` (`sql_table.md:251`) |
| options `tail`, `selectOptions` | `sql_table.p:348`; `queue.p:73`; `secrets-app/app/models/messages.p:53,114` | `$.key[строка]` | `$.tail[for update]`, `$.selectOptions[distinct]` |
| `addField`/`addFields` → `$.expression`, `$.fieldExpression` | `sql_table.p:112-113`; `sql_table_generators.p:207-208` | `{...}` или `[...]` | `^addField[name;$.fieldExpression[au.name]]`, `$.expression[upper(au.name)]`, `$.expression{case when $createdAt >= ... end}` (`sql_table.md:410-411,428,639`) |
| `union` | `sql_table.p:372-395` | опции условий | `^ct.union[$.orderBy[...] $.limit(5)][$.orderBy[...] $.limit(5)]` |
| `@_allJoin`, `@_allWhere`, `@_allOrder`, `@_allGroup`, `@_allHaving`, `@_allWindow`, `@_allWith`, `@_allJoinFields`, `@_allFields` | `sql_table.p:612-661`; `tagging/sql_tagging.p:261-275`; `docs/sql/sql_table.md:413-417` | возвращают SQL-фрагменты через `$result[...]` | `$result[join auth_users as au on ($userID = au.id)]`, `$result[$name asc, $userID asc]` |

Важно: PF2 использует внутри SQL-фрагментов собственные макроподстановки
полей: `$createdAt`, `$userID`, `$ct.clientID`, `$self.expiredAt`,
`$usersModel.roles.isActive` — для Parser3 это обычные переменные/свойства,
которые вычисляются в имя/выражение SQL-поля. Из-за этого в `$.where{...}`
и `$.expression{...}` SQL-слова соседствуют с `$`-интерполяцией и вызовами
вроде `^self.fieldValue[...]`, `^_now.sql-string[]`.

#### 2.3.3 Прочие SQL-тела внутри PF2/примеров

- `pfSQLSettings`: `^self._CSQL.hash{select ...}` и
  `^self._CSQL.void{insert into ... values ('^taint[$lKey]', '^taint[$aValue]')}`
  (`lib/sql/models/generics/settings/sql_settings.p:37-40,64-66`).
- `pfSQLSecurityCrypt`: `^self.CSQL.string{ SELECT ... ^self._applyPattern[...] }`
  (`lib/security/sql_security.p:118-125,144-151`).
- `pfAntiFloodStorage`: `^self.CSQL.transaction{ ^self.CSQL.void{insert into ...} }`,
  `^self.CSQL.string{select ...}`, `^self.CSQL.void{update ...}`
  (`lib/web/helpers/antiflood.p:247-300`).
- Админ-консоль: `^self.CSQL.hash{show tables ^if(...){like ...}}`,
  `^self.CSQL.void{SET statement_timeout = 0}`, `^CLUSTER}`,
  `^VACUUM ANALYZE ...}` (`lib/console/commands/mysql.p:156,169`;
  `lib/console/commands/pgsql.p:334-335,365,371`).
- Генераторы моделей: большие запросы к `information_schema`,
  `pg_catalog`, `sqlite_master`, `show tables`, `describe ...`
  (`lib/sql/models/generators/sql_table_generators.p:136-141,256-265,390-402`;
  `ut/sql/testutils.p:75-100`).
- Блокировки: `^self.CSQL.int{select pg_try_advisory_lock(^self.keyToPGLiteral[$aKey])::int}[;$.force(true)]`
  (`lib/locks/pg_locks.p:23-37`). Здесь второй квадратный параметр
  `[;$.force(true)]` — это пропуск/переход к опциям, а не часть SQL.
- Внутренний SQL-билдер PF2:
  `pfSQLBuilder.insertStatement/updateStatement` собирают SQL из
  Parser3-строк (`UPDATE ... SET ... WHERE ...`, `DELETE FROM ...`
  в `sql_table.p:495,511,563,783,1280`); `pfSQLConnection` выбирает
  `$lResultType` динамически. Эти строки не находятся в SQL-code-блоке
  вызова каждый раз; часть из них — обычные `$result[...]`-литералы.

### 2.4 Самописные обёртки вроде `CSL.void{}`

`CSL.void{...}` (как и `pfSQLConnection`-подобные обёртки проектов) — это
обычный вызов метода объекта/класса с code-блоком:

```parser3
^CSL.void{UPDATE users SET name = '^taint[$name]' WHERE id = $id}
^CSL.table{SELECT * FROM users WHERE active = 1}[$.limit(20)]
```

Возможны любые имена получателя (`CSL`, `$self.db`, `core.sql`, `SQL`),
любые имена методов-обёрток (`void`, `query`, `exec`, `select`, `raw` и
т. д.). Синтаксически это неотличимо от обычного вызова Parser3, поэтому:

- если метод назван как у `lib/sql`/PF2 (`void/table/hash/array/string/int/double/file`)
  — его покрывает пресет по методу;
- если имя своё (`CSL.query`, `Db::exec` и т. д.) или нужен узкий фильтр
  по получателю — нужна проектная/пользовательская SQL-правило каталога
  либо (осторожно) эвристика по ключевому слову (§6).

### 2.5 Где SQL синтаксически не виден

- SQL, собранный в переменной и переданный как `^table::sql{$query}`:
  сама причина появления SQL — в значении `$query`, а не в литеральном
  теле; подсветка тела `{...}` всё равно нужна (там просто `$query`, SQL-
  токенов может не быть), но содержимое переменной статически не видно.
- Динамические имена методов (`^CSQL.[$type]{...}`) и динамические
  получатели (`^$obj.void{...}`) — вне статического каталога v1.
- Строковые SQL-литералы в методах-хелперах `parser.ru/lib/sql`
  (`@today`, `@lastInsertID`, ...), в `pfSQLBuilder.insertStatement` и т. п.
  — это не code-блоки вызова; для них нужны отдельные правила/метаданные
  (открытый вопрос §9).
- `^file.sql-string[]`/`^date.sql-string[]` — не SQL-тела.

---

## 3. Примеры смешения SQL и Parser3 (сводка)

Ниже — конкретные шаблоны, которые должны стать основой фикстур.

### 3.1 Встроенные SQL-методы

```parser3
^void:sql{create table pets (pet varchar(128), food varchar(128))}
```

```parser3
$news[^table::sql{
  select date, header, body
    from news
   where date='${now.year}-${now.month}-$day'
}]
```

(последний — из `parser3_5_0.ru.pdf`, урок 4; скобки `${...}` нужны
именно для отделения имени переменной от текста).

```parser3
^void:sql{insert into pets values
  ('cat', 'milk', '^taint['very']', 5),
  ('dog', 'bone', '^taint["never"]', 10)
}
```

(`parser3/tests/388-sql.html:20-29`; `^taint[as-is]` и `^taint[...]`
внутри SQL-строк).

```parser3
^void:sql{delete from pets where pet='' ^; delete from pets where pet=''}
```

(несколько операторов; `parser3/tests/388-sql.html:44-46`).

```parser3
^void:sql{INSERT INTO $lTable (a, b) VALUES (1, 1001)}
^table::sql{select * from $lTable order by a}[$.limit(2) $.offset(5)]
^string:sql{select 2+2}[$.bind[ $.name[$value] ]]
```

(`ut/sql/sql_connection_test.p:144-173,209`; `parser3/tests/388-sql.html`).

### 3.2 Вложенные Parser3-выражения в SQL-теле

```parser3
^self._CSQL.void{
  insert into $self._tableName
    (^self._CSQL.dialect.quoteIdentifier[$self._keyColumn],
     ^self._CSQL.dialect.quoteIdentifier[$self._valueColumn])
  values ('^taint[$lKey]', '^taint[$aValue]')
}
```

(`pf2/lib/sql/models/generics/settings/sql_settings.p:64`): SQL-ключевые
слова и имена таблицы/колонок смешаны с вызовами методов Parser3,
`^taint[...]`, `$self...`.

```parser3
^self.CSQL.string{
  SELECT
    ^self._applyPattern[$lSeralizer;
      $.data[$aString]
      $.key[^self.ifdef[$aOptions.cryptKey]{$self._cryptKey}]
    ]
}[][$.force(true) $.log[$lLog]]
```

(`pf2/lib/security/sql_security.p:118-125`): в SQL-теле вложенный вызов
метода со своими аргументами-хешами и code-блоками.

```parser3
^CSQL.table{show tables ^if(def $self._schema){from `^taint[$self._schema]`} like "^taint[$self._tableName]"}
```

(`pf2/lib/sql/models/generators/sql_table_generators.p:136`): `^if`
непосредственно внутри SQL-тела; у ветвей есть литеральные SQL-куски
(`from ... like ...`).

```parser3
^self.CSQL.int{
  select pg_try_advisory_lock(^self.keyToPGLiteral[$aKey])::int
}[;$.force(true)]
```

(`pf2/lib/locks/pg_locks.p:23`): PostgreSQL-каст `::int` и вложенный вызов
`^self.keyToPGLiteral[...]`; `[;$.force(true)]` — опции вызова, не SQL.

### 3.3 PF2 ORM-фрагменты

```parser3
$lMessage[^self.one[
  $.token[$aToken]
  $.tail[for update]
  $.[expiredAt >][^date::now[]]
]]
```

(`pf2-secrets-app/app/models/messages.p`): `$.tail[for update]` — SQL-
фрагмент, остальные параметры — хеш-опции Parser3.

```parser3
$_now[^date::now[]]
$clients[^ct.all[
  $.where{$ct.createdAt between date_sub("^_now.sql-string[]", interval 1 month) and "^_now.sql-string[]"}
]]
```

(`docs/sql/sql_table.md:371-372`): в code-блоке `$.where{...}` смешаны
SQL (`between`, `and`, `interval 1 month`) и Parser3 (`$ct.createdAt`,
`"^_now.sql-string[]"`).

```parser3
^ct.all[$.orderBy{title asc, $ct.clientID desc}]
^ct.aggregate[date($ct.createdAt) as dt;count(*) as cnt;$.groupBy{dt asc}]
^addField[name;$.fieldExpression[au.name]]
^addField[name;$.expression[upper(au.name)] $.fieldExpression[au.name]]
```

(`docs/sql/sql_table.md:251,497-504,410-428`).

```parser3
@_allJoin[aOptions]
  $result[join auth_users as au on ($userID = au.id)]
```

(`docs/sql/sql_table.md:413-417`, метод модели): SQL-фрагмент возвращается
строковым литералом `$result[...]`; `$userID` — макроподстановка Parser3.

### 3.4 Самописная обёртка

```parser3
^CSL.void{update messages set read_at = '^date::now[].sql-string[]' where id = $id}
```

Если `CSL` — не библиотечный класс, нужен проектный пресет/правило:
`method: "void"` на получателе `CSL` (или общий пресет по имени метода).

---

## 4. Диалекты SQL в исследованных источниках

### 4.1 Встроенный Parser3 и официальная документация

`parser3_5_0.ru.pdf`, урок 4 и §12.6: Parser3 поддерживает MySQL/MariaDB,
PostgreSQL, SQLite, Oracle, а также ODBC (MS SQL, MS Access). Драйвер
только экранирует апострофы по правилам СУБД и передаёт остальной SQL
«как есть»; диалект задаётся строкой подключения/драйвером, а не
синтаксисом метода. В тестах SQL-методов используются SQLite/MySQL/
PostgreSQL-примеры (`parser3/tests/388-sql.html`).

### 4.2 `parser.ru/lib/sql`

Классы-диалекты: `MySql.p`, `PgSql.p`, `MsSql.p`, `Oracle.p`, `SQLite.p`.
Различия видны в хелперах (это же подсказывает диалектные ключевые слова
для подсветки):

| Диалект | Кавычки идентификаторов | Дата/время | Транзакции/insert | Особенности |
|---|---|---|---|---|
| MySQL (`MySql.p`) | `` ` `` (`$sQuoteChar[\`]`) | `CURDATE()`, `NOW()`, `DATE_FORMAT(...)`, `DATE_SUB/ADD` | `START TRANSACTION`, `COMMIT`, `ROLLBACK` | `last_insert_id()`, `PASSWORD()`, `SHOW ...`, `INSERT IGNORE`, `ON DUPLICATE KEY` |
| PostgreSQL (`PgSql.p`) | `"` | `CURRENT_DATE`, `CURRENT_TIMESTAMP`, `EXTRACT(...)`, `TO_CHAR` | `BEGIN TRANSACTION`, `COMMIT TRANSACTION`, `ROLLBACK TRANSACTION` | `LASTVAL()`, `pg_try_advisory_lock(...)::int`, `ON CONFLICT DO NOTHING`, `FOR UPDATE OF ... SKIP LOCKED`, `RETURNING`, `pgcrypto` |
| SQLite (`SQLite.p`) | `` ` `` в lib/sql (в PF2 — `"` по умолчанию) | `DATE('now')`, `DATETIME('now')`, `STRFTIME(...)`, `JULIANDAY(...)` | `BEGIN TRANSACTION` | `last_insert_rowid()`, `sqlite_master`, `PRAGMA`, `INSERT OR IGNORE` |
| MS SQL (`MsSql.p`) | в lib/sql свои хелперы | `GETDATE()`, `CONVERT(...)` | `BEGIN/COMMIT/ROLLBACK TRANSACTION` | T-SQL |
| Oracle (`Oracle.p`) | в lib/sql свои хелперы | `SYSDATE`/`TO_CHAR` и т. п. | `BEGIN/COMMIT/ROLLBACK` | PL/SQL |

### 4.3 PF2

`lib/sql/connection.p:23-45` определяет диалект по `serverType`:

- `mysql`, `mysql8`, `mysql57`, `mariadb`, `mariadb10` → `pfSQLMySQLDialect`
  (`connection.p:451-486`): кавычки `` ` `` по умолчанию (или `"` при
  `ansiQuotes(true)`), `SELECT LAST_INSERT_ID()`, `INSERT IGNORE`,
  `duplicate entry`;
- `pgsql`, `postgresql` → `pfSQLPostgresDialect`
  (`connection.p:431-447`): `"`, `SELECT LASTVAL()`, `ON CONFLICT DO NOTHING`,
  `duplicate key value`;
- `sqlite` → `pfSQLSQLiteDialect` (`connection.p:489-511`): `"`,
  `SELECT LAST_INSERT_ROWID()`, `INSERT OR IGNORE`, `BEGIN ... TRANSACTION`,
  `SQL logic error`;
- иначе `pfSQLAnsiDialect` (`connection.p:382-424`): `"`,
  `START TRANSACTION`, `ROLLBACK TO SAVEPOINT`, `SAVEPOINT`, `RELEASE SAVEPOINT`.

Тесты PF2 гоняют SQLite3/MySQL 5.7/MySQL 8/PostgreSQL (`ut/sql/testutils.p`).
В реальных примерах встречаются:

- MySQL: `SHOW TABLES`, `DESCRIBE`, `AES_ENCRYPT`, `UNHEX`, `TO_BASE64`,
  `FROM_BASE64`, `DATE_FORMAT`, `IF(...)`, `LIMIT/OFFSET`, `INSERT IGNORE`;
- PostgreSQL: `::int`, `::text`, `::"char"`, `ON CONFLICT DO NOTHING`,
  `LASTVAL()`, `FOR UPDATE OF ... SKIP LOCKED`, `E'\n'`, `CONVERT_TO`,
  `ENCODE/DECODE`, `ENCRYPT/DECRYPT`, `pg_try_advisory_lock`, `ARRAY[...]`,
  `jsonb`, `information_schema`, `pg_catalog`;
- SQLite: `sqlite_master`, `PRAGMA`, `last_insert_rowid()`,
  `INSERT OR IGNORE`.

### 4.4 Что это значит для подсветки

- Базовый SQL-словарь и лексер должны быть ANSI-совместимыми; диалектные
  расширения (`` ` ``, `::`, `$1`, `ILIKE`, `ON CONFLICT`, `RETURNING`,
  `UPSERT`, `LIMIT/OFFSET`, `<@`, `&&`, `->>`, `PRAGMA`, `DESCRIBE`,
  `SHOW`, `VACUUM`, `CLUSTER`, `LAST_INSERT_ID`, `LASTVAL` и т. д.) можно
  включать как дополнительные правила, не влияя на распознавание самого
  контекста.
- Локально диалект нельзя надёжно вывести из одного вызова: он задаётся
  строкой подключения (`$CONF.connectString`, `$SQL.drivers.connect`),
  классом (`MySql::create`), `pfSQLConnection::create` или проектной
  настройкой. Поэтому SQL-правило каталога не должно требовать точного
  диалекта для срабатывания; диалект — необязательная метка/override.

---

## 5. Предлагаемая модель каталога SQL-контекстов

### 5.1 Принципы

1. **Каталог декларативен**: SQL-правила — данные (JSON/TS-структуры),
   без исполняемого кода. Уровни: `builtin < user < project`
   (как в решении #180).
2. **Два вида точных правил**:
   - `call` — SQL-тело является аргументом вызова метода (`^...method{...}`
     или `^Class::method{...}`);
   - `option` — SQL-фрагмент является значением опции-хеша внутри вызова
     (`$.where{...}`, `$.expression[...]` и т. п.).
   Отдельный `method-body` (SQL в теле `@_allJoin` и т. п.) можно добавить
   позже, не ломая схему.
3. **Только статически видимое**: литеральные имена методов/получателей,
   code-блоки и строковые литералы; динамические имена и вычисляемые
   получатели не разворачиваются (согласовано с #180).
4. **Вложенный Parser3 всегда первичен**: внутри найденного SQL-региона
   разбор идёт гибридно (§1.3); SQL-лексер не пытается переинтерпретировать
   аргументы вложенных Parser3-вызовов.
5. **Приоритет и переопределение**: точное совпадение > эвристика;
   `project` > `user` > `builtin`; при одинаковой специфичности побеждает
   более поздний слой; можно отключить правило по `id` или ограничить
   областью файлов.

### 5.2 Схема правила (предложение)

```ts
type SqlContextRule = {
  id: string;                    // стабильный id, напр. "parser3.builtin.sql"
  layer: "builtin" | "user" | "project";
  label?: string;
  enabled?: boolean;
  /** Область действия: файлы/расширения; по умолчанию все .p/.pt проекта */
  files?: string[];
  match:
    | {
        kind: "call";
        receiver: {
          kind: "class" | "object" | "any";
          /** для kind=class: имена классов: ["void","int","table",...] */
          classes?: string[];
          /** точные имена/цепочки получателя: ["CSL"], ["self","CSQL"] */
          identifiers?: string[];
          /** regex по нормализованной цепочке получателя (без $/^) */
          pattern?: string;
          excludePattern?: string;
        };
        methods: string[];     // точные имена методов, без [$var]
        callSyntax?: Array<"static" | "constructor" | "method">;
        body: {
          argumentIndex: number;        // 0-based среди аргументов вызова
          syntax: "code-block" | "string" | "either";
        };
      }
    | {
        kind: "option";
        /** вызовы, внутри option-аргументов которых ищем ключи */
        callMethods: string[];
        optionKeys: string[];
        valueSyntax: Array<"code-block" | "string">;
        /** искать ключ на любом уровне хеша опций, а не только в корне */
        nested?: boolean;
      };
  sql: {
    mode: "statement" | "expression";
    /** уточнение для expression/фрагмента */
    fragment?:
      | "where" | "having" | "window" | "order-by" | "group-by"
      | "join" | "select-fields" | "field-expression"
      | "tail" | "select-options" | "expression";
    dialect?: "any" | "mysql" | "postgres" | "sqlite" | "ansi" | "oracle" | "mssql";
    /** по умолчанию "parser3": внутри разрешены и разбираются выражения Parser3 */
    interpolation: "parser3";
    multiStatement?: boolean;
  };
  confidence?: "exact" | "convention";
};
```

Пояснения к полям:

- `argumentIndex` нужен для legacy-формы `parser.ru/lib/sql`:
  `^oSql.sql[table]{SELECT ...}` — `argumentIndex: 1` (0 — это `[table]`),
  а для `^oSql.table{SELECT ...}` — `0`.
- `receiver.identifiers`/`pattern` — для проектных обёрток (`CSL`, `self.db`,
  `core.sql`); `receiver.kind: "any"` + `methods` — для библиотечных
  пресетов, где получатель задаётся пользователем (`^oSql`, `$CSQL`).
- `valueSyntax`/`body.syntax`: строковые `[...]` тоже могут быть SQL-
  фрагментом (`$.tail[for update]`, `$.expression[upper(au.name)]`), но их
  содержимое всё равно проходит через интерполяцию Parser3 (`$lTail`,
  `$tableName`).
- `mode: "expression"` отличает фрагмент (`where`, `order by`, список
  полей, `tail`) от полного оператора: в expression-режиме допускаются
  висячие `AND/OR`, псевдонимы и функции без `SELECT`, но лексер тот же.
- `dialect` опционален; `"any"` — значение по умолчанию. Он не участвует
  в принятии решения «это SQL?», а влияет на дополнительные диалектные
  токены/правила.
- `confidence: "convention"` помечает правила, срабатывающие по имени
  метода без статического типа получателя; UI/диагностика могут показывать
  их как предположительные и разрешать проектное уточнение.

### 5.3 Встроенные пресеты

#### `parser3.builtin.sql` (exact)

Правила `call` для каждого встроенного метода:

- `receiver: { kind: "class", classes: ["void","int","double","string"] }`,
  `methods: ["sql"]`, `callSyntax: ["static"]`, `body: { argumentIndex: 0, syntax: "code-block" }`,
  `sql.mode: "statement"`, `multiStatement: true`;
- `receiver: { kind: "class", classes: ["hash","array","table"] }`,
  `methods: ["sql"]`, `callSyntax: ["constructor"]` (фактически `Class::sql`),
  `body: { argumentIndex: 0, syntax: "code-block" }`,
  `sql.mode: "statement"`, `multiStatement: true`;
- `receiver: { kind: "class", classes: ["file"] }`,
  `methods: ["sql"]`, `callSyntax: ["constructor"]`, `body` тот же.

`^connect[...]` и `^file.sql-string[]`/`^date.sql-string[]` в пресет
**не входят**.

#### `parser-ru.sql-library` (convention)

- `receiver: { kind: "any" }`, `methods: ["void","int","double","string","table","hash","file"]`,
  `callSyntax: ["method"]`, `body: { argumentIndex: 0, syntax: "code-block" }`,
  `sql.mode: "statement"`, `multiStatement: true`, `confidence: "convention"`.
- Отдельное правило для legacy:
  `receiver: { kind: "any" }`, `methods: ["sql"]`,
  `callSyntax: ["method"]`, `body: { argumentIndex: 1, syntax: "code-block" }`,
  `sql.mode: "statement"`, `confidence: "convention"`.
- Подсказки для пользователей (не как жёсткий фильтр):
  `oSql`, `sql`, `db`, `CSQL`, `self.CSQL`, `self._CSQL`.
- Риск коллизии по имени метода минимален из-за требования code-блока
  первым аргументом, но проектные правила могут исключить конкретные
  получатели (`excludePattern`) или отключить пресет.

#### `pf2.sql-connection` (convention, тот же набор методов)

- `receiver: { kind: "any" }`, `methods: ["void","int","double","string","table","hash","array","file"]`,
  `callSyntax: ["method"]`, `body: { argumentIndex: 0, syntax: "code-block" }`,
  `sql.mode: "statement"`, `multiStatement: true`, `confidence: "convention"`.
- Явно **не включает** `transaction`, `connect`, `savepoint`, `safeInsert`,
  `uncached`: их code-блоки — Parser3-код, а не SQL.
- На практике пересекается с `parser-ru.sql-library` по `void/table/...`;
  одинаковый span дедуплицируется (правила с одинаковым диапазоном не
  создают двойной подсветки).

#### `pf2.sql-orm-options` (convention, фрагменты)

- `kind: "option"`, `callMethods: ["all","one","select","aggregate","count","union","modifyAll","deleteAll"]`:
  - `optionKeys: ["where","having","window","orderBy","groupBy","selectFields","join"]`,
    `valueSyntax: ["code-block"]` (где `orderBy/groupBy` могут быть хешем —
    правилу срабатывает только на code-блок), `fragment` по ключу,
    `sql.mode: "expression"`;
  - `optionKeys: ["tail","selectOptions"]`,
    `valueSyntax: ["string"]`, `sql.mode: "expression"`, `fragment:
    "tail"`/`"select-options"`.
- `kind: "option"`, `callMethods: ["addField","addFields"]`:
  - `optionKeys: ["expression","fieldExpression"]`,
    `valueSyntax: ["code-block","string"]`, `sql.mode: "expression"`,
    `fragment: "field-expression"`.
- `nested: true` для `addFields` (опции полей вложены в хеш по имени поля,
  как в `^self.addFields[$.name[$.expression[...]]]`).
- Тела хуков `_allJoin/_allWhere/_allOrder/_allGroup/_allHaving/_allWindow/
  `_allWith/_allFields` и строки `pfSQLBuilder` в этот пресет не входят:
  у них нет стабильной границы «всё тело метода — SQL» (внутри бывают
  `^if`, `^switch`, сборка из `$self...`). Это кандидат на отдельный
  `method-body`-механизм или пользовательские правила (см. §9).

#### Замечание о `CSL.void{}` и подобных обёртках

Если обёртка называет методы как библиотека (`void/table/string/...`), она
покрывается пресетом `parser-ru.sql-library`/`pf2.sql-connection` без
дополнительной настройки. Если имя метода/получателя нестандартное,
проект добавляет правило:

```json
{
  "id": "project.csl.sql",
  "layer": "project",
  "match": {
    "kind": "call",
    "receiver": { "kind": "object", "identifiers": ["CSL"] },
    "methods": ["void", "table", "query", "exec"],
    "body": { "argumentIndex": 0, "syntax": "code-block" }
  },
  "sql": { "mode": "statement", "interpolation": "parser3", "multiStatement": true }
}
```

Другой вариант — общий проектный паттерн:
`"pattern": "^(?:self\\.)?(?:CSL|db|sql|conn)$"`.

### 5.4 Пересечения и разрешение

- Правила матчатся по AST/токенам вызова; выбирается контекст с наименьшим
  диапазоном (innermost). Вложенный SQL-вызов внутри Parser3-hole внешнего
  SQL-тела получает собственный контекст (стек контекстов).
- Точное правило (`confidence: "exact"` или совпадение по классу/явному
  получателю) подавляет эвристику на том же диапазоне.
- Если несколько правил дают один диапазон, побеждает слой
  `project > user > builtin`, затем более специфичное (класс/получатель >
  `any`). Дубликаты диапазонов объединяются.
- Отключение: `disabledRuleIds: ["pf2.sql-connection"]` или
  `enabled: false` в пользовательском/проектном слое; отключение правила не
  отключает эвристику, если она включена отдельно (и наоборот).

---

## 6. Осторожная эвристика по ключевому слову в начале тела

Эвристика нужна как fallback для **неизвестных** вызовов с code-блоком,
похожих на SQL-обёртки, когда каталог не сработал. Она должна быть
отключаемой (`sqlHeuristic.enabled: false` в настройках проекта/пользователя)
и по умолчанию предпочтительно иметь низкий приоритет/`confidence:
"heuristic"`, не перекрывая точные правила.

### 6.1 Предлагаемые безопасные границы

1. **Только вызов с code-блоком**: тело — `{...}`-аргумент (обычно param 0)
   вызова метода; не строковый литерал `[...]`, не `^connect`-строка и не
   произвольный `{...}` вне вызова.
2. **Не срабатывать на известные конструкции Parser3**: исключить
   управляющие и служебные методы/операторы (`if`, `switch`, `case`,
   `for`, `while`, `try`, `try-catch`, `rem`, `use`, `include`, `process`,
   `cache`, `class`, `BASE`, `USE`, `auto`), а также встроенные
   конструкторы/методы данных (`table::create`, `table::append`,
   `hash::create`, `array::create`, `file::create`, `string:*`,
   `void:sql` уже покрыт каталогом и т. п.). Практически: эвристика
   применяется только к вызовам с точкой/`::` (не к `^if{...}`, `^for{...}`,
   `^rem{...}`) и игнорирует методы из списка не-SQL.
3. **Тело должно начинаться с SQL-открывателя после пробелов** (без
   ведущих `^`, `$`, `#`, `"`, `'`, `(`, HTML-тега): если тело начинается
   с выражения Parser3 или комментария — не гадать (для известных обёрток
   сработает каталог, для неизвестных это неоднозначно).
4. **Консервативный набор открывателей** (регистронезависимо, по границе
   слова):
   - высокая уверенность (многословные): `INSERT INTO`, `UPDATE <ident>
     SET`, `DELETE FROM`, `CREATE TABLE|VIEW|INDEX|TRIGGER|SCHEMA|DATABASE`,
     `ALTER TABLE`, `DROP TABLE|VIEW|INDEX|TRIGGER|SCHEMA|DATABASE`,
     `TRUNCATE TABLE`, `REPLACE INTO`, `WITH <ident> AS (`;
   - `SELECT` — только если в первом литеральном фрагменте до первой
     Parser3-«дыры» есть структурный признак (`SELECT ... FROM`) **или**
     имя метода входит в SQL-подобный allowlist (`void`, `table`, `hash`,
     `array`, `string`, `int`, `double`, `file`, `sql`, `query`, `exec`,
     `execute`, `select`, `insert`, `update`, `delete`, `fetch`,
     `fetchOne`, `scalar`, `raw`);
   - `SET`, `SHOW`, `DESCRIBE`, `EXPLAIN`, `PRAGMA`, `VACUUM`, `CLUSTER`,
     `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `RELEASE`, `GRANT`,
     `REVOKE` — только при SQL-подобном имени метода (иначе слишком высок
     риск ложных срабатываний на обычном тексте).
5. **Проверять литеральный префикс до первого Parser3-hole** и не
   запускать SQL-лексер на аргументах вложенных Parser3-вызовов; не
   считать SQL-ключевые слова внутри SQL-строк/комментариев новыми
   операторами (это задача SQL-лексера).
6. **Не запускать на телах методов/деклараций без вызова** и на
   `@_allJoin`-подобных строковых литералах: они не имеют формы
   `method{...}`.

### 6.2 Где эвристика даст ложные срабатывания

- `^table::create{select}` / `^table::create[nameless]{select\tvalue ...}` —
  данные таблицы, первая ячейка которых случайно равна SQL-ключевому слову.
- `^if($x){Select an item}` / `^foreach[...]{Update ...}` / `^menu{Delete}`
  — обычный текст шаблона; исключается правилом §6.1.2.
- `^o.menu{select}` / `^process{...}` / `^rem{...}` — не SQL; `^process`
  может содержать сгенерированный Parser3-код.
- `^routerProcessor.string[]` (`pf2/lib/web/controllers.p:694,871`) —
  метод с именем `string`, но без code-блока и не SQL; правило `call`
  требует code-блок, но произвольный пользовательский
  `^my.string{SELECT ...}` может быть ложным для пресета по имени метода.
- `^CSQL.transaction{ ... }` — code-блок Parser3, не SQL; эвристика не
  должна срабатывать на `transaction` (метод в списке исключений), даже
  если внутри него встретится текст, начинающийся с `select`/`update`.
- `^connect[mysql://...]{...}` — строка подключения не SQL, тело — код.
- SQL-ключевые слова как имена колонок/таблиц/текст: `SELECT select FROM
  from_table` — SQL-лексер должен различать контекст; эвристика смотрит
  только на начало тела.
- `^table::sql{$query}` и `^CSQL.table{^if(...){...}}` — начало тела не
  SQL-ключевое слово, эвристика не поможет; это работа каталога.
- SQL-строки и комментарии, содержащие ключевые слова (`SELECT 'delete
  from x' FROM t`, `-- update ...`), не должны открывать новый SQL-контекст
  или менять режим.
- Экранирование Parser3: `^;`, `^$`, `^{`, `^}`, `^#` должны трактоваться
  как символы SQL-текста, а не как часть ключевого слова; иначе `select`
  может склеиться с соседним `^;` или `$var`.
- PostgreSQL dollar-quoted строки `$tag$...$tag$` в исходнике Parser3
  выглядят как `$tag` (переменная/параметр), если не экранированы
  `^$tag^$`; наивная эвристика/лексер могут принять `$` за интерполяцию.
- Вложенные ветви `^if(...){...}{...}` внутри SQL-тела: литеральный текст
  ветвей (`IGNORE`, `ON CONFLICT`, `LIMIT ...`) не является отдельным
  SQL-контекстом по форме вызова; расширять ли SQL-режим внутрь ветвей —
  отдельное решение (§9).

---

## 7. Примеры и фикстуры

Предлагаемый набор фикстур (можно разбить на группы `highlight/sql-*`):

| ID | Входной фрагмент | Ожидание |
|---|---|---|
| `sql-builtin-void` | `^void:sql{create table pets (pet varchar(128))}` | SQL-регион весь code-блок; пресет `parser3.builtin.sql` |
| `sql-builtin-table-vars` | `$news[^table::sql{select date, header from news where date='${now.year}-${now.month}-$day'}]` | SQL вокруг `${...}`/`$day`; выражения Parser3 внутри — Parser-слой |
| `sql-builtin-int-options` | `^int:sql{select 2}[$.limit(0) $.default(1)]` | SQL только `{...}`; опции вне SQL |
| `sql-builtin-multistmt` | `^void:sql{delete from pets where pet='' ^; delete from pets where pet=''}` | SQL-регион с `^;` как SQL `;`; два оператора |
| `sql-builtin-nested-taint` | `^void:sql{... '^taint['very']' ...}` | SQL-литералы и Parser-вызов `^taint[...]` |
| `sql-builtin-query-var` | `$query[select * from t]; $t[^table::sql{$query}]` | каталог срабатывает по `table::sql`; тело — Parser-код без SQL-литералов |
| `sql-connect-not-sql` | `^connect[$conn]{ $t[^table::sql{select 1}] }` | `[...]` URL и внешний `{...}` не SQL; внутренний `table::sql` — SQL |
| `sql-lib-method` | `$oSql[^MySql::create[$dsn]]; ^oSql.void{INSERT INTO info (name) VALUES ('$form:name')}` | SQL-блок `.void{...}`; `$form:name` — Parser |
| `sql-lib-legacy` | `^oSql.sql[table]{SELECT * FROM t}[$.limit(10)]` | SQL-блок второго аргумента; `[table]` и опции — Parser |
| `sql-lib-cache-opts` | `$t[^oSql.table{SELECT ...}[$sqlOpts][$cacheOpts]]` | SQL только в `{...}` |
| `sql-pf2-connection` | `^self.CSQL.void{UPDATE $self._tableName SET x = '^taint[$v]'}` | SQL + вложенные Parser-выражения |
| `sql-pf2-transaction` | `^CSQL.transaction{ ^self.CSQL.void{DELETE FROM t WHERE id = 1} }` | `.transaction` — Parser-код; только внутренний `.void` — SQL |
| `sql-pf2-security` | `^self.CSQL.string{ SELECT ^self._applyPattern[$p;$.data[$s] $.key[$k]] }` | SQL-слова вокруг `^self._applyPattern[...]`, аргументы внутри — Parser |
| `sql-pf2-conditional` | `^CSQL.table{show tables ^if(def $self._schema){from `^taint[$self._schema]`} like "^taint[$self._tableName]"}` | SQL-слова и `^if`-ветви; ветви — Parser-код |
| `sql-pf2-orm-where` | `^ct.all[$.where{$ct.createdAt between date_sub("^_now.sql-string[]", interval 1 month) and "^_now.sql-string[]"}]` | expression-фрагмент `between ... and ... interval`; `$ct.createdAt`, `^_now.sql-string[]` — Parser |
| `sql-pf2-orm-order` | `^ct.all[$.orderBy{title asc, $ct.clientID desc}]` | expression-фрагмент order by; хеш-вариант `$.orderBy[$.title[asc]]` — не SQL |
| `sql-pf2-orm-field` | `^addField[name;$.expression[upper(au.name)] $.fieldExpression[au.name]]` | оба строковых значения — expression-фрагменты |
| `sql-pf2-tail` | `^self.one[$.token[$t] $.tail[for update]]` | `for update` — expression/tail-фрагмент |
| `sql-pf2-advisory` | `^self.CSQL.int{select pg_try_advisory_lock(^self.keyToPGLiteral[$aKey])::int}[;$.force(true)]` | PostgreSQL `::int`, вложенный Parser-вызов; `[;$.force(true)]` — опции |
| `sql-custom-csl` | `^CSL.void{UPDATE users SET name = '^taint[$name]' WHERE id = $id}` | срабатывает проектный пресет/правило для `CSL.void` |
| `sql-custom-heuristic` | `^Db.query{SELECT id FROM users WHERE active = 1}` (без правила) | при включённой эвристике — SQL; при выключенной — нет |
| `sql-false-table-data` | `^table::create{select\tname}` | **не** SQL (фикстура против ложного срабатывания) |
| `sql-false-text` | `^if($ok){Select an item}` / `^menu{Delete}` | **не** SQL |
| `sql-false-string-method` | `^my.string{SELECT * FROM t}` | не SQL без проектного правила (коллизия имени `.string`) |
| `sql-false-transaction` | `^CSQL.transaction{ select ... }` (как текст) | `.transaction` — Parser, не SQL-контекст |
| `sql-dialect-mysql` | `^void:sql{INSERT IGNORE INTO `t` VALUES (1)}` | ANSI+MySQL токены |
| `sql-dialect-pg` | `^void:sql{VACUUM ANALYZE "^taint[$schema]"."^taint[$table]"}` | PostgreSQL-диалект; `"..."` — обычные символы SQL |
| `sql-dialect-sqlite` | `^table::sql{select name from sqlite_master where type='table'}` | SQLite-токены |
| `sql-escape-tokens` | `^void:sql{select '^$tag^$', 'a^;b', '^#hash'}` | экранирования декодируются в SQL-символы `$ ; #` |
| `sql-brace-escape` | `^void:sql{select '^{x^}'}` | `^{`/`^}` дают литеральные `{`/`}` в SQL-строке |

Ожидаемые проверки для фикстур: границы SQL-региона (start/end), типы
semantic tokens (SQL keyword/identifier/string/number/operator/comment vs
Parser expression/variable/call), отсутствие вложенных ложных SQL-регионов
в аргументах Parser-вызовов и в опциях после `}`.

---

## 8. Сводка решений для реализации

1. **Каталог**: встроенные пресеты `parser3.builtin.sql`,
   `parser-ru.sql-library`, `pf2.sql-connection`, `pf2.sql-orm-options`;
   слой `project > user > builtin`; точные правила важнее эвристики.
2. **Гибридный лексер**: Parser3 AST/лексер первичен; SQL-лексер работает
   по литеральной проекции code-блока с раскрытыми `^`-экранированиями и
   Parser-«дырами»; вложенные Parser3-вызовы не переразбираются как SQL.
3. **Ключевые получатели/методы**:
   - встроенные: `^void:sql`, `^int:sql`, `^double:sql`, `^string:sql`,
     `^hash::sql`, `^array::sql`, `^table::sql`, `^file::sql`;
   - lib/sql и PF2 connection: `.void/.int/.double/.string/.table/.hash/.
     array/.file` с code-блоком + legacy `.sql[type]{...}`;
   - PF2 ORM: options-фрагменты `where/having/window/orderBy/groupBy/
     selectFields/join/tail/selectOptions/expression/fieldExpression`.
4. **Не SQL**: `^connect[строка]{код}`, `.transaction/.connect/.savepoint/
   .safeInsert/.uncached{код}`, `^file.sql-string[]`, `^date.sql-string[]`.
5. **Диалекты**: не блокируют распознавание; ANSI-база + расширения
   MySQL/PostgreSQL/SQLite/Oracle/MSSQL; диалект — опциональная метка
   правила/проекта.
6. **Эвристика**: отключаемая, только code-блок вызова, консервативные
   SQL-открыватели, исключение управляющих/служебных/табличных методов,
   проверка литерального префикса; ложные срабатывания перечислены в §6.2.

---

## 9. Открытые вопросы

1. **Типизация получателя vs имя метода**: покрывать `lib/sql`/PF2
   connection-правилами любой объект с методами `.void/.table/...`
   (`confidence: "convention"`) или пытаться статически определить класс
   переменной (`$sql[^pfSQLConnection::create[]]`, `$oSql[^MySql::create[]]`)?
   Первое проще и покрывает самописные обёртки, но даёт возможные коллизии
   вроде `.string{...}`; второе точнее, но ограничено статическим анализом
   v1.
2. **SQL в телах методов PF2/lib/sql**: включать ли в пресет
   `@_allJoin/_allWhere/_allOrder/...` и строки `pfSQLBuilder`/`pfSQLSettings`
   (`$result[join ...]`, `$result[UPDATE ...]`), и если да — нужен ли
   отдельный вид правила `method-body` или достаточно пользовательских
   правил? Это влияет на подсветку исходников самой библиотеки/фреймворка,
   а не только пользовательского кода.
3. **Диалект**: где хранить диалект проекта (настройка workspace, вывод из
   строк подключения, `.sql`-схемы)? Нужны ли отдельные наборы
   semantic tokens для диалектов или один ANSI+расширения?
4. **Вложенные ветви Parser3 внутри SQL-тела**: распространять ли
   SQL-контекст внутрь `^if(...){...}{...}`, `^for(...){...}`, `^switch`
   и строковых аргументов, когда они выводят SQL-фрагменты (`IGNORE`,
   `from ... like ...`, `NOW()`)? Это полезно для полноты, но конфликтует
   с принципом «аргументы Parser3-вызовов — Parser3».
5. **Экранирования и source mapping**: как представлять `^;`, `^$`, `^{`,
   `^}`, `^#` в semantic tokens (один токен-экранирование vs виртуальный
   SQL-символ) и как сохранять точные колонки при декодировании.
6. **Параметры эвристики**: точный список SQL-подобных имён методов и
   стартовых конструкций; должна ли эвристика работать в TextMate-слое
   (рискованно) или только в LSP parser/semantic tokens; включена ли она
   по умолчанию и как показывать `confidence: "heuristic"`.
7. **Формат хранения пользовательских/проектных правил**: JSON-файл в
   workspace (например, `.parser3-apus/sql-contexts.json`), настройки
   VS Code или оба; схема версионирования, валидация regex, приоритет при
   конфликтах и способ отключать отдельные встроенные правила.
8. **Динамические случаи**: `^CSQL.[$type]{...}`, `^$obj.void{...}`,
   SQL в переменных `$query` — подтвердить, что v1 их не разворачивает и
   не применяет к ним эвристику по имени (только каталог, если получатель
   известен).
9. **Диалекты за пределами тестов PF2**: Oracle/MS SQL в `lib/sql` и
   ODBC-драйверы Parser3 — насколько глубоко поддерживать их словари в
   базовом пресете, учитывая, что unit-тесты PF2 покрывают
   SQLite/MySQL/PostgreSQL?
10. **Производительность и вложенность**: ограничения глубины
    SQL↔Parser3-контекстов и размера code-блоков (генераторы PF2 содержат
    большие SQL-тексты в строковых литералах); нужны ли лимиты/таймауты
    для эвристики и SQL-лексеров.
