# lab/argparse — Python argparse на чистом Parser3

Публичный интерфейс Python `argparse` переписан на Parser3 без C++. Эталон поведения и золотых строк help/error — Python 3.15.3.

Класс `apusArgparse` живёт в `argparse.p`, демо и тесты лежат рядом.

## Запуск

Соберите Parser3 и запустите демо из корня репозитория:

```
./apus build
bin/parser3 lab/argparse/demo.p --help
bin/parser3 lab/argparse/demo.p -v --count 3 file.txt
bin/parser3 lab/argparse/demo.p --bogus file.txt
```

Демо перехватывает `apus.argparse.exit`, печатает `$exception.comment` и выставляет `$response:status[$exception.source]`: в CLI Parser3 статус `< 100` становится кодом выхода. Отдельного stderr в Parser3 нет, поэтому и help, и ошибки идут в stdout.

Запустите тесты через общий раннер `lab/*` (см. [`../README.md`](../README.md)):

```
bin/parser3 lab/run_tests.p -v 'TestApusArgparse'
```

## Публичный интерфейс

Подключите `argparse.p` как обычный Parser3-класс: скрипт лежит рядом.

```
@USE
argparse.p
```

### create — создание парсера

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
| `prog` | string | `^file:basename[$request:argv.0]`, иначе пусто | имя программы в usage/help/error |
| `usage` | string | пусто (строится по действиям) | явная строка usage; `%(prog)s` подставляется |
| `description` | string | пусто | текст после usage в help |
| `epilog` | string | пусто | текст в конце help |
| `addHelp` | bool | `true` | автоматически добавить `-h`/`--help` |
| `allowAbbrev` | bool | `true` | разрешать однозначные сокращения длинных опций |

Булевы опции передаются в скобках-выражениях: `$.addHelp(false)`.

### addArgument — объявление аргумента

```
^parser.addArgument[имена/флаги; хеш-опций; ...]
```

Строковые значения можно не брать в кавычки, пробелы после `;` не нужны. Сначала идут позиционные имена и флаги, затем хеши опций; если завершающих хешей несколько, `addArgument` объединяет их поля. Пример:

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
| `default` | любое значение | значение в Namespace, если аргумент не задан; строка приводится к `type` |
| `type` | `str` (по умолчанию), `int`, `double` или method-junction | преобразование сырой строки |
| `choices` | массив значений (`^A[a;b]`) | допустимые значения после `type`; отсутствие опции = пустая строка, явный `^A[]` запрещает все значения |
| `required` | bool | обязательность опции (позиционные обязательны, кроме `?`/`*`) |
| `help` | string | описание в секции help; поддерживается `%(prog)s` |
| `metavar` | string | подпись значения в usage/help (по умолчанию `DEST` у опций, `dest` у позиционных и `{a,b}` при `choices`) |
| `dest` | string | имя поля в Namespace; по умолчанию Python-правило: `--dry-run` → `dry_run` |
| `version` | string | текст для `action[version]`; `%(prog)s` подставляется |

#### Действия

| Действие | Значение в Namespace | default без явного `default` |
|---|---|---|
| `store` | переданное значение (или массив при `nargs`) | пусто |
| `storeConst` | `const` | пусто |
| `storeTrue` | `true` | `false` |
| `storeFalse` | `false` | `true` |
| `append` | массив: каждое использование добавляет значение | пусто |
| `appendConst` | массив: добавляет `const` | пусто |
| `count` | число использований опции (`-vvv` → `3`) | пусто |
| `help` | не попадает в Namespace; бросает `apus.argparse.exit` (статус 0) с help | — |
| `version` | не попадает в Namespace; бросает `apus.argparse.exit` (статус 0) с версией | — |

#### nargs

- не задан — ровно один аргумент (строка/тип);
- число N — ровно N аргументов (массив значений);
- `?` — ноль или один; для опции при отсутствии значения берётся `const`, для позиционного — `default`;
- `*` — ноль или больше (массив);
- `+` — один или больше (массив);
- `remainder` (или литерал `...`) — все оставшиеся аргументы без разбора опций (массив).

### Типы и свой type

Встроенные типы — `str` (по умолчанию), `int` и `double` (аналог Python `float`; текст ошибки — `invalid float value`, как у Python). Парсер проверяет литералы по правилам Python: допускаются знак, пробелы по краям и подчёркивания между цифрами (`1_000`, `1_000.5_0`). Текст ошибки: `invalid int value: 'x'`.

Свой тип — method-junction объекта, который принимает сырую строку:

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
    ^throw[apus.argparse.type.invalid;port must be 1..65535]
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

Исключение `apus.argparse.type.invalid` становится ошибкой разбора: сообщение берётся из `.comment`, а если он пуст — из `.source`. Остальные исключения парсер пробрасывает как есть.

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

- `aArgs` — массив строк или хеш с числовыми ключами. Парсер сортирует ключи по возрастанию, считает ключ `0` именем программы и пропускает его. Без параметра парсер берёт `$request:argv` без `[0]`. Явный пустой массив или хеш означает «аргументов нет».
- Второй необязательный параметр `aNamespace` — существующий хеш: парсер заполняет его и возвращает.
- `Namespace` — обычный Parser3-хеш:
  - Python `None` → пустая строка `""`, `True`/`False` → `bool`, `float` → `double`, списки → `array`; `$void` в `argparse.p` не используется;
  - поле с именем родного метода хеша (`count`, `keys`, `foreach`, …) парсер читает динамически: `$ns.[count]` (или задайте `$.dest`);
  - `parseKnownArgs` возвращает `[namespace; extras]`.
- `parseArgs` при лишних аргументах бросает `apus.argparse.exit` со статусом 2 (`unrecognized arguments: ...`).

Парсер поддерживает синтаксис: `--opt=value`, `--opt value`, короткие кластеры `-abc`, `-n5`, `-n=5`, `--` (всё после — позиционные), уникальные сокращения длинных опций (`--verb` → `--verbose`) при `allowAbbrev`, отрицательные числа `-5` как позиционные значения (если нет опций, похожих на отрицательные числа).

### Форматирование, вывод и ошибки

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

`parseArgs` и `parseKnownArgs` ничего не печатают и не завершают процесс. `--help`, `--version`, `error[]` и `exit[]` бросают одно исключение `apus.argparse.exit`:

```
^throw[apus.argparse.exit;<status>;<text>]
```

- `.source` — статус (`0` для help/version, `2` для ошибки разбора);
- `.comment` — полный текст, который вывел бы Python.

```
# бросает exit(2, usage + "prog: error: boom\n")
^parser.error[boom]
# бросает exit(0) с текстом
^parser.exit[0;help text]
# бросает exit(0) с пустым текстом
^parser.exit[]
```

CLI-скрипт обрабатывает исключение так (пример есть в `demo.p`):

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

### Типы исключений

Типы исключений `apusArgparse` закреплены в [ADR 0008](../../docs/adr/0008-apus-error-texts.md).

| Тип | Что покрывает |
|---|---|
| `apus.argparse.type.invalid` | пользовательский `type`-колбэк отверг значение; argparse превращает исключение в ошибку разбора, сообщение берётся из `.comment`, а если он пуст — из `.source` |
| `apus.argparse.exit` | управляющее исключение выхода (не ошибка): help/version, `error[]`/`exit[]`, ошибки разбора; статус в `.source`, Python-совместимый текст в `.comment` |

## Итерация 1

- `^apusArgparse::create[]` / `^apusArgparse::create[$.prog[...]; ...]` — опции `prog`, `usage`, `description`, `epilog`, `addHelp`, `allowAbbrev`.
- `addArgument` для позиционных и опциональных аргументов; действия `store`, `storeConst`, `storeTrue`, `storeFalse`, `append`, `appendConst`, `count`, `help`, `version`.
- `nargs`: `default`, число, `?`, `*`, `+`, `remainder` (и `...`).
- Опции аргумента: `const`, `default`, `type`, `choices`, `required`, `help`, `metavar`, `dest`, `version`.
- Типы: `str`, `int`, `double`; кастомный `type` — method-junction.
- `--opt=value`, `--opt value`, короткие кластеры `-abc`, `-n5`, `--`, префиксные сокращения (`allowAbbrev`), отрицательные числа как позиционные.
- Методы `parseArgs`, `parseKnownArgs`, `formatHelp`, `formatUsage`, `printHelp`, `printUsage`, `error`, `exit`.

## Куда развивать

- **i2**: `apusArgparseGroup`, `apusArgparseMutexGroup`, `addArgumentGroup`, `addMutuallyExclusiveGroup`, `setDefaults` / `getDefault` / `setDefault`.
- **i3**: `apusArgparseSubparsers`, `addSubparsers`, `addParser`, `aliases`, `dest`, `required`.
- **i4**: побайтовая точность help/usage (включая перенос длинной usage-строки), formatter-классы, `exitOnError`, `ArgumentError`, `ArgumentTypeError`.
- **i5**: `fromfilePrefixChars`, `prefixChars`, `parseIntermixedArgs`, кастомные Action-классы, `BooleanOptionalAction`, `FileType`, `conflictHandler=resolve`.

## Стиль и имена

Следуйте стилю pf2: 2 пробела, `@OPTIONS locals`, доки `##`, параметры `aX`, локальные `lX` (для простых переборов допустимы однобуквенные `i`, `k`; где у класса есть `foreach`, предпочитайте его), приватные методы и поля `_camelCase`. Пишите комментарии `#` внутри методов строго с первого символа строки, иначе текст комментария попадёт в вывод метода. После `#` сдвигайте текст пробелами на уровень блока ниже так, чтобы его первая буква стояла в одной колонке с `$`/`^` этого блока (пробелов после `#` на один меньше отступа кода).

Классы: `apusArgparse` и будущие вспомогательные с префиксом `apusArgparse`. Методы, ключи хешей-опций и значения токенов — camelCase: `addArgument[...
$.action[storeTrue] $.addHelp[...] ...]`.

Тестовые классы называются `TestApusArgparse...`, методы — `@test...`; тесты используют вендоренный ниже фреймворк и зашитые золотые строки Python 3.15.3.

## Отличия от Python

- `addArgument` принимает один или несколько завершающих хешей-опций и объединяет их поля. Это расширение относительно одного `kwargs`-хеша в Python; оно нужно для синтаксиса примера через `;`.
- `Namespace` — P3-хеш (раздел «Разбор аргументов»); `parseKnownArgs` возвращает массив, а не Python-кортеж.
- `parseArgs` и `parseKnownArgs` не печатают и не завершают процесс; `printHelp` и `printUsage` возвращают строку. `stderr` в P3 нет.
- Ошибки, help и version идут через `apus.argparse.exit` (раздел «Форматирование, вывод и ошибки»), а не через `SystemExit`; `error[]` и `exit[]` — публичные методы с той же семантикой исключения. В первоначальном описании тикета типы назывались `apusArgparse.exit` и `apusArgparse.argumentTypeError`; по ходу работы их переименовали в `apus.argparse.*`, а в #598 второй тип привели к стилю типов apus — `apus.argparse.type.invalid`.
- Тексты ошибок совместимы с Python и идут без префикса `apus/<class>: ` — из ADR 0008 лаборатория применяет только политику типов исключений.
- Формат help/usage совпадает с Python 3.15.3 на характерных случаях (см. золотые тесты), но побайтовую точность не гарантирует: перенос длинной usage-строки, difflib-подсказки `suggest_on_error` в `invalid choice` и цвета пока не реализованы. В description/epilog/help парсер подставляет только `%(prog)s`; остальные `%(поле)s` action пока не раскрываются.
- Повторное объявление option-string в парсере — ошибка времени объявления: `apus.argparse.exit` со статусом 2 и телом `argument <option-string>: conflicting option string: <option-string>`, как в CPython. Разные option-string с одним `dest` не конфликтуют; `conflictHandler=resolve` — в роадмапе i5.
- `conflict_handler=resolve`, `fromfilePrefixChars`, `prefixChars`, `parseIntermixedArgs`, subparsers и группы — в роадмапе.

## Лицензии

`lab/argparse` распространяется под MIT (см. `../LICENSE.md`); атрибуция CPython/PSF — в `THIRD_PARTY_NOTICES.md`, pf2 — в [`../THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).

## Тестовый каркас

`lab/argparse` использует общий тестовый каркас и раннер `lab/*`: `vendor/pf2` и `run_tests.p` лежат в корне `lab/`, их описывает [`../README.md`](../README.md). В `tests/` остались только тесты `apusArgparse`: они не содержат `@USE` на фреймворк, его загружает раннер.
