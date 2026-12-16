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

Демо ловит `apusArgparse.exit`, печатает `$exception.comment` и выставляет
`$response:status[$exception.source]` (в CLI Parser3 статус `< 100` становится
кодом выхода). Отдельного stderr в Parser3 нет: и help, и ошибки идут в stdout.

Тесты:

```
bin/parser3 lab/argparse/run_tests.p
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

Классы: `apusArgparse` и будущие вспомогательные с префиксом `apusArgparse`.
Методы, ключи хешей-опций и значения токенов — camelCase: `addArgument[...
$.action[storeTrue] $.addHelp[...] ...]`.

Тесты: классы `TestApusArgparse...`, методы `@test...`; они используют
вендоренный ниже фреймворк и зашитые золотые строки Python 3.15.3.

## API и отличия от Python

- `addArgument` принимает позиционные имена/флаги и один или несколько
  завершающих хешей-опций (их поля объединяются; это расширение относительно
  одного `kwargs`-хеша в Python — нужно для синтаксиса примера через `;`):

  ```
  ^parser.addArgument[-v;--verbose;$.action[storeTrue];$.help[verbose output]]
  ```

  Строковые значения в P3 можно не брать в кавычки, пробелы после `;` не нужны.
- `Namespace` — обычный Parser3-хеш; Python `None` отображается в `$void`,
  `True`/`False` — в `bool`, `float` — в `double`, списки — в `array`.
  Как у любого P3-хеша, поле с именем родного метода (`count`, `keys`,
  `foreach`, ...) читается динамически: `$ns.[count]` (или задайте `$.dest`).
- `parseKnownArgs` возвращает массив `[namespace; extras]`.
- `aArgs` в `parseArgs`/`parseKnownArgs`: массив строк или хеш с числовыми
  ключами (ключи сортируются по возрастанию, ключ `0` считается именем
  программы и пропускается). Если `aArgs` не передан — берётся
  `$request:argv` без `[0]`; явный пустой массив/хеш означает «аргументов нет».
  Второй параметр — необязательный существующий namespace-хеш, который
  заполняется и возвращается.
- `dest` по умолчанию — Python-правило: `--dry-run` → `dry_run`.
- `prog` по умолчанию — `^file:basename[$request:argv.0]`, иначе пусто.
- `parseArgs`/`parseKnownArgs` ничего не печатают и не завершают процесс;
  `printHelp`/`printUsage` возвращают строку (как `format*`).
- Ошибки, `--help` и `--version` бросают единое исключение
  `^throw[apusArgparse.exit;<status>;<text>]`: `.source` — статус (`0` для
  help/version, `2` для ошибки разбора), `.comment` — полный текст, который
  вывел бы Python. `error[message]` и `exit[status;message]` бросают его же.
- Кастомный `type` — method-junction (`$obj.parsePort`): вызывается с сырой
  строкой; исключение `apusArgparse.argumentTypeError` (сообщение в `.source`
  или `.comment`) превращается в ошибку разбора, остальные исключения
  пробрасываются как есть.
- Тексты ошибок Python-совместимые, без префикса `apus/<class>: ` —
  осознанное отклонение от ADR-0008 для лаборатории.
- Формат help/usage совпадает с Python 3.15.3 на характерных случаях
  (см. золотые тесты), но не гарантирует побайтовую точность: перенос длинной
  usage-строки, difflib-подсказки `suggest_on_error` в `invalid choice` и цвета
  пока не реализованы. В description/epilog/help подставляется только
  `%(prog)s`; остальные `%(поле)s` action пока не раскрываются.
  `conflict_handler=resolve`, `fromfilePrefixChars`, `prefixChars`,
  `parseIntermixedArgs`, subparsers и группы — в роадмапе.

## Тестовый каркас

`vendor/pf2/unittest.p` — дословная копия `lib/tests/unittest.p` из
https://github.com/unhandled-exception/pf2 (ветка `master`, commit
`5176964ac16a8cdf013926ff50b72fcd184d5253`, дата снятия 2026-12-16),
лицензия в `vendor/pf2/LICENSE.md`, подробности в `vendor/pf2/UPSTREAM.md`.
Правки к `unittest.p`, если появятся, фиксируются unified diff в
`vendor/pf2/unittest.p.diff` и в `UPSTREAM.md`.

`tests/unittest_test.p` — самотест фреймворка из `ut/tests/ut_test_case_test.p`;
адаптация только одна: убрана шапка `@USE pf2/lib/tests/unittest.p`, потому что
`run_tests.p` уже загрузил вендоренный фреймворк до загрузки тестовых файлов.
Тестовые файлы в `tests/` также не содержат `@USE` на фреймворк.
