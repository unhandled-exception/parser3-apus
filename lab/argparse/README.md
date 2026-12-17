# lab/argparse — Python argparse на чистом Parser3

Исследовательский эксперимент: публичный интерфейс Python `argparse` переписан
на Parser3 без C++. Эталон поведения и золотых строк help/error — Python 3.15.3.

Класс `apusArgparse` живёт в `argparse.p`; рядом — демо и тесты.

## Запуск

Собрать Parser3 и запустить демо (из корня репозитория):

```
./apus build
bin/parser3 lab/argparse/demo.p --help
bin/parser3 lab/argparse/demo.p -v --count 3 file.txt
bin/parser3 lab/argparse/demo.p --bogus file.txt
```

Демо ловит `apus.argparse.exit`, печатает `$exception.comment` и выставляет
`$response:status[$exception.source]` (в CLI Parser3 статус `< 100` становится
кодом выхода). Отдельного stderr в Parser3 нет: и help, и ошибки идут в stdout.

Тесты:

```
bin/parser3 lab/argparse/run_tests.p
```

## Публичный интерфейс

Файл `argparse.p` подключается как обычный Parser3-класс (скрипт лежит рядом):

```
@USE
argparse.p
```

### create — создание парсера

```
$parser[^apusArgparse::create[]]

$parser[^apusArgparse::create[
  $.prog[tool]
  $.description[My tool]
  $.epilog[See docs]
]]
```

| Опция | Тип | По умолчанию | Смысл |
|---|---|---|---|
| `prog` | string | `^file:basename[$request:argv.0]`, иначе пусто | имя программы в usage/help/error |
| `usage` | string | `""` (строится по действиям) | явная строка usage; `%(prog)s` подставляется |
| `description` | string | `""` | текст после usage в help |
| `epilog` | string | `""` | текст в конце help |
| `addHelp` | bool | `true` | автоматически добавить `-h`/`--help` |
| `allowAbbrev` | bool | `true` | разрешать однозначные сокращения длинных опций |

Булевы опции передаются в скобках-выражениях: `$.addHelp(false)`.

### addArgument — объявление аргумента

```
^parser.addArgument[имена/флаги; хеш-опций; ...]
```

Строковые значения можно не брать в кавычки, пробелы после `;` не нужны.
Позиционные имена/флаги идут первыми, затем хеш-опций; если завершающих
хешей несколько, их поля объединяются. Пример:

```
^parser.addArgument[-v;--verbose;
  $.action[storeTrue]
  $.help[verbose output]
]
```

Примеры объявлений:

```
# флаг
^parser.addArgument[-v;--verbose;
  $.action[storeTrue]
  $.help[verbose output]
]

# опция со значением, типом и значением по умолчанию
^parser.addArgument[-c;--count;
  $.type[int]
  $.default[1]
  $.metavar[COUNT]
  $.help[number of retries]
]

# повторяемая опция (append), счётчик (count), константы
^parser.addArgument[--tag;
  $.action[append]
  $.help[tag to add]
]
^parser.addArgument[-q;
  $.action[count]
  $.help[increase verbosity]
]
^parser.addArgument[--mode;
  $.action[storeConst]
  $.const[fast]
  $.help[run mode]
]
^parser.addArgument[--pin;
  $.action[appendConst]
  $.const[X]
  $.help[add X]
]
^parser.addArgument[--quiet;
  $.action[storeFalse]
  $.help[be quiet]
]

# позиционный обязательный аргумент
^parser.addArgument[file;
  $.help[input file]
]

# позиционный список
^parser.addArgument[files;
  $.nargs[*]
  $.help[input files]
]
```

#### Опции addArgument

| Опция | Значения | Смысл |
|---|---|---|
| `action` | `store` (по умолчанию), `storeConst`, `storeTrue`, `storeFalse`, `append`, `appendConst`, `count`, `help`, `version` | действие над Namespace |
| `nargs` | не задан (ровно 1), число, `?`, `*`, `+`, `remainder` (или `...`) | сколько значений берёт действие |
| `const` | любое значение | константа для `storeConst`, `appendConst`, `?`, `storeTrue`/`storeFalse` |
| `default` | любое значение | значение в Namespace, если аргумент не задан; строка приводится к `type` |
| `type` | `str` (по умолчанию), `int`, `double` или method-junction | преобразование сырой строки |
| `choices` | массив значений (`^A[a;b]`) | допустимые значения после `type`; отсутствие опции = пустая строка, явный `^A[]` запрещает все значения |
| `required` | bool | обязательность опции (позиционные обязательны, кроме `?`/`*`) |
| `help` | string | описание в секции help; поддерживается `%(prog)s` |
| `metavar` | string | подпись значения в usage/help (по умолчанию `DEST` у опций, `dest` у позиционных и `{a,b}` при `choices`) |
| `dest` | string | имя поля в Namespace; по умолчанию Python-правило: `--dry-run` → `dry_run` |
| `version` | string | текст для `action[version]`; `%(prog)s` подставляется |

#### Действия

| Действие | Значение в Namespace | default без явного `default` |
|---|---|---|
| `store` | переданное значение (или массив при `nargs`) | `""` |
| `storeConst` | `const` | `""` |
| `storeTrue` | `true` | `false` |
| `storeFalse` | `false` | `true` |
| `append` | массив: каждое использование добавляет значение | `""` |
| `appendConst` | массив: добавляет `const` | `""` |
| `count` | число использований опции (`-vvv` → `3`) | `""` |
| `help` | не попадает в Namespace; бросает `apus.argparse.exit` (статус 0) с help | — |
| `version` | не попадает в Namespace; бросает `apus.argparse.exit` (статус 0) с версией | — |

#### nargs

- не задан — ровно один аргумент (строка/тип);
- число N — ровно N аргументов (массив значений);
- `?` — ноль или один; для опции при отсутствии значения берётся `const`, для позиционного — `default`;
- `*` — ноль или больше (массив);
- `+` — один или больше (массив);
- `remainder` (или литерал `...`) — все оставшиеся аргументы без разбора опций (массив).

### Типы и свой type

Встроенные типы: `str` (по умолчанию), `int`, `double` (аналог Python `float`;
текст ошибки — `invalid float value`, как у Python).
Литералы проверяются по правилам Python: допускаются знак, пробелы по краям и
подчёркивания между цифрами (`1_000`, `1_000.5_0`). Ошибка:
`invalid int value: 'x'`.

Свой тип — method-junction объекта, принимающий сырую строку:

```
@CLASS PortParser

@OPTIONS
locals

@create[]

@parse[aValue]
## Проверяет порт и возвращает его числом.
  $result[]
  $lPort(^aValue.int(0))
  ^if($lPort < 1 || $lPort > 65535){
    ^throw[apus.argparse.argumentTypeError;port must be 1..65535]
  }

  $result($lPort)
```

```
$lPortParser[^PortParser::create[]]
$lParsePort[$lPortParser.parse]

^parser.addArgument[--port;
  $.type[$lParsePort]
  $.default[8080]
  $.help[listen port]
]
```

Исключение `apus.argparse.argumentTypeError` (сообщение в `.source` или
`.comment`) превращается в ошибку разбора; остальные исключения пробрасываются
как есть.

### Разбор аргументов

```
# из $request:argv без [0]
$ns[^parser.parseArgs[]]
$ns[^parser.parseArgs[^A[-v;file.txt]]]
# хеш с числовыми ключами
$ns[^parser.parseArgs[$lHash]]
# заполнить существующий хеш
$ns[^parser.parseArgs[$lArgs;$lExistingNs]]

$lKnown[^parser.parseKnownArgs[^A[-v;--unknown]]]
$lNs[$lKnown.0]
# массив лишних аргументов
$lExtras[$lKnown.1]
```

- `aArgs` — массив строк или хеш с числовыми ключами. Ключи сортируются по
  возрастанию; ключ `0` считается именем программы и пропускается. Если
  параметр не передан — берётся `$request:argv` без `[0]`. Явный пустой
  массив/хеш означает «аргументов нет».
- Второй необязательный параметр `aNamespace` — существующий хеш; он
  заполняется и возвращается.
- `Namespace` — обычный Parser3-хеш:
  - Python `None` → пустая строка `""`, `True`/`False` → `bool`, `float` → `double`,
    списки → `array`; `$void` в `argparse.p` не используется;
  - поле с именем родного метода хеша (`count`, `keys`, `foreach`, ...)
    читается динамически: `$ns.[count]` (или задайте `$.dest`);
  - `parseKnownArgs` возвращает `[namespace; extras]`.
- `parseArgs` при лишних аргументах бросает `apus.argparse.exit` со статусом 2
  (`unrecognized arguments: ...`).

Поддерживаемый синтаксис: `--opt=value`, `--opt value`, короткие кластеры
`-abc`, `-n5`, `-n=5`, `--` (всё после — позиционные), уникальные сокращения
длинных опций (`--verb` → `--verbose`) при `allowAbbrev`, отрицательные числа
`-5` как позиционные значения (если нет опций, похожих на отрицательные числа).

### Форматирование, вывод и ошибки

```
# строка "usage: ...\n"
^parser.formatUsage[]
# строка help целиком
^parser.formatHelp[]
# то же, что formatUsage (библиотечный режим — не печатает)
^parser.printUsage[]
# то же, что formatHelp
^parser.printHelp[]
```

`parseArgs`/`parseKnownArgs` ничего не печатают и не завершают процесс.
`--help`, `--version`, `error[]` и `exit[]` бросают единое исключение
`apus.argparse.exit`:

```
^throw[apus.argparse.exit;<status>;<text>]
```

- `.source` — статус (`0` для help/version, `2` для ошибки разбора);
- `.comment` — полный текст, который вывел бы Python.

```
# бросает exit(2, usage + "prog: error: boom\n")
^parser.error[boom]
# бросает exit(0) с текстом
^parser.exit[0;help text]
# бросает exit(0) с пустым текстом
^parser.exit[]
```

Типичная обработка в CLI-скрипте (как в `demo.p`):

```
^try{
  $lNamespace[^parser.parseArgs[]]
}{
  ^if($exception.type eq "apus.argparse.exit"){
    $exception.handled(true)
    $response:status[$exception.source]
    ^return[$exception.comment]
  }

  $exception.handled(true)
  ^throw[$exception]
}
```

## Итерация 1

- `^apusArgparse::create[]` / `^apusArgparse::create[$.prog[...]; ...]` — опции
  `prog`, `usage`, `description`, `epilog`, `addHelp`, `allowAbbrev`.
- `addArgument` для позиционных и опциональных аргументов; действия `store`,
  `storeConst`, `storeTrue`, `storeFalse`, `append`, `appendConst`, `count`,
  `help`, `version`.
- `nargs`: `default`, число, `?`, `*`, `+`, `remainder` (и `...`).
- Опции аргумента: `const`, `default`, `type`, `choices`, `required`, `help`,
  `metavar`, `dest`, `version`.
- Типы: `str`, `int`, `double`; кастомный `type` — method-junction.
- `--opt=value`, `--opt value`, короткие кластеры `-abc`, `-n5`, `--`,
  префиксные сокращения (`allowAbbrev`), отрицательные числа как позиционные.
- Методы `parseArgs`, `parseKnownArgs`, `formatHelp`, `formatUsage`,
  `printHelp`, `printUsage`, `error`, `exit`.

## Куда развивать

- **i2**: `apusArgparseGroup`, `apusArgparseMutexGroup`, `addArgumentGroup`,
  `addMutuallyExclusiveGroup`, `setDefaults` / `getDefault` / `setDefault`.
- **i3**: `apusArgparseSubparsers`, `addSubparsers`, `addParser`, `aliases`,
  `dest`, `required`.
- **i4**: побайтовая точность help/usage (включая перенос длинной usage-строки),
  formatter-классы, `exitOnError`, `ArgumentError`, `ArgumentTypeError`.
- **i5**: `fromfilePrefixChars`, `prefixChars`, `parseIntermixedArgs`,
  кастомные Action-классы, `BooleanOptionalAction`, `FileType`,
  `conflictHandler=resolve`.

## Стиль и имена

Стиль pf2: 2 пробела, `@OPTIONS locals`, доки `##`, параметры `aX`, локальные
`lX` (для простых переборов допустимы однобуквенные `i`, `k`; где у класса
есть `foreach`, предпочитаем его), приватные методы/поля `_camelCase`.
Комментарии `#` внутри методов — строго с первого символа строки, иначе текст
комментария попадёт в вывод метода; после `#` текст сдвигается пробелами на
уровень блока ниже так, чтобы его первая буква была на одной колонке с `$`/`^`
этого блока (то есть пробелов после `#` на один меньше отступа кода).

Классы: `apusArgparse` и будущие вспомогательные с префиксом `apusArgparse`.
Методы, ключи хешей-опций и значения токенов — camelCase: `addArgument[...
$.action[storeTrue] $.addHelp[...] ...]`.

Тесты: классы `TestApusArgparse...`, методы `@test...`; они используют
вендоренный ниже фреймворк и зашитые золотые строки Python 3.15.3.

## Отличия от Python

- `addArgument` принимает один или несколько завершающих хешей-опций (поля
  объединяются) — расширение относительно одного `kwargs`-хеша в Python, нужно
  для синтаксиса примера через `;`.
- `Namespace` — P3-хеш (см. выше); `parseKnownArgs` возвращает массив, а не
  Python-кортеж.
- `parseArgs`/`parseKnownArgs` не печатают и не завершают процесс;
  `printHelp`/`printUsage` возвращают строку. `stderr` в P3 нет.
- Ошибки/help/version — через `apus.argparse.exit` (см. выше), а не через
  `SystemExit`; `error[]`/`exit[]` — публичные методы с той же семантикой
  исключения. В первоначальном описании тикета типы назывались
  `apusArgparse.exit` / `apusArgparse.argumentTypeError`; по ходу работы они
  переименованы в `apus.argparse.*`.
- Тексты ошибок Python-совместимые, без префикса `apus/<class>: ` —
  осознанное отклонение от ADR-0008 для лаборатории.
- Формат help/usage совпадает с Python 3.15.3 на характерных случаях
  (см. золотые тесты), но не гарантирует побайтовую точность: перенос длинной
  usage-строки, difflib-подсказки `suggest_on_error` в `invalid choice` и цвета
  пока не реализованы. В description/epilog/help подставляется только
  `%(prog)s`; остальные `%(поле)s` action пока не раскрываются.
- Конфликты повторно объявленных option-string в i1 не проверяются
  (`conflictHandler=resolve` — в роадмапе i5).
- `conflict_handler=resolve`, `fromfilePrefixChars`, `prefixChars`,
  `parseIntermixedArgs`, subparsers и группы — в роадмапе.

## Лицензии

`lab/argparse` распространяется под MIT (см. `../LICENSE.md`); атрибуция
CPython/PSF и вендоренного pf2 — в `THIRD_PARTY_NOTICES.md`.

## Тестовый каркас

`vendor/pf2/unittest.p` — дословная копия `lib/tests/unittest.p` из
https://github.com/unhandled-exception/pf2 (ветка `master`, commit
`5176964ac16a8cdf013926ff50b72fcd184d5253`, дата снятия 2026-12-16).
`unittest.p` распространяется под MIT, © 2016 Олег Волчков, Алексей Марьин;
полный текст — в `vendor/pf2/LICENSE.md`, подробности — в
`vendor/pf2/UPSTREAM.md`. Правки к `unittest.p`, если появятся, фиксируются
unified diff в `vendor/pf2/unittest.p.diff` и в `UPSTREAM.md`.

`tests/unittest_test.p` — самотест фреймворка из `ut/tests/ut_test_case_test.p`;
адаптация только одна: убрана шапка `@USE pf2/lib/tests/unittest.p`, потому что
`run_tests.p` уже загрузил вендоренный фреймворк до загрузки тестовых файлов.
Тестовые файлы в `tests/` также не содержат `@USE` на фреймворк.
