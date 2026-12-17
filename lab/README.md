# lab — экспериментальные классы на Parser3

В `lab/` лежат экспериментальные классы на чистом Parser3, которые не входят
в бинарник `parser3` и подключаются через `@USE`. Каталог распространяется под
MIT (см. [`LICENSE.md`](LICENSE.md)); атрибуция сторонних компонентов — в
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## Структура

```
lab/
├── argparse/              # apusArgparse — порт Python argparse
│   ├── argparse.p
│   ├── demo.p
│   ├── README.md
│   ├── THIRD_PARTY_NOTICES.md
│   └── tests/
│       └── argparse_test.p
├── net/                   # apusNet — regexp-разбор URL
│   ├── net.p
│   ├── README.md
│   └── tests/
│       └── net_test.p
├── vendor/pf2/            # вендоренный тестовый фреймворк pf2 (MIT)
│   ├── unittest.p
│   ├── LICENSE.md
│   ├── UPSTREAM.md
│   └── tests/
│       └── unittest_test.p
├── run_tests.p            # общий раннер тестов lab/*
├── README.md
└── THIRD_PARTY_NOTICES.md
```

## Тесты

Общий раннер `run_tests.p` — тонкая обёртка над `pfUnittestProgram`: он
подключает `vendor/pf2/unittest.p`, рекурсивно загружает все `*_test.p` под
`lab/` (включая самотест фреймворка) и поддерживает штатные опции программы.
Запуск из корня репозитория:

```
bin/parser3 lab/run_tests.p -v
bin/parser3 lab/run_tests.p -v 'TestApusArgparse'
bin/parser3 lab/run_tests.p -l
bin/parser3 lab/run_tests.p -r=12345
```

- `-v` — подробный вывод по каждому тесту;
- `-l` — список тестов без запуска;
- `-r[=seed]` — случайный порядок (с фиксированным seed);
- `[test_regex]` — позиционный фильтр по имени `path@Class.method`
  (регистронезависимый regexp).

Модульные README лежат рядом с модулями: [`argparse/README.md`](argparse/README.md)
и [`net/README.md`](net/README.md).

### Табличные тесты

Однотипные кейсы (разные входы и ожидаемые результаты) можно описывать
data-driven: массив хешей-кейсов `$.name` + входные данные + `$.expected` (или
`$.options`), а прогонять helper-методом теста (`@assertCases` /
`@assertInvalidCases` в `lab/net/tests/net_test.p`). При падении helper
добавляет в ошибку имя кейса.

- Для кейсов используется массив хешей, а не `table`: в ячейку таблицы нельзя
  положить ожидаемый хеш или вложенную таблицу `params`. Массив хешей удобно
  задавать через `;`: `^A[$.name[первый] $.url[a]; $.name[второй] $.url[b];]`;
  лишний пустой элемент после последней `;` helper-методы пропускают.
- Ожидаемую таблицу удобно собирать из заголовка `^table::create{...}` и строк
  `append[$.name[...] $.value[...] $.hasEquals[...]]` — поля хеша
  раскладываются по колонкам таблицы.
- Особые проверки (taint, побочные эффекты, динамические данные) остаются
  отдельными `@test...` методами.
- Если нужны отдельные строки отчёта на каждый кейс, можно расширить
  вендоренный `pfTestCase` (`subTest`/`addSubTest`) с фиксацией diff в
  `vendor/pf2/UPSTREAM.md`; по умолчанию это не требуется.

## Тестовый каркас

`vendor/pf2/unittest.p` — дословная копия `lib/tests/unittest.p` из
https://github.com/unhandled-exception/pf2 (ветка `master`, commit
`5176964ac16a8cdf013926ff50b72fcd184d5253`, дата снятия 2026-12-16).
`unittest.p` распространяется под MIT, © 2016 Олег Волчков, Алексей Марьин;
полный текст — в [`vendor/pf2/LICENSE.md`](vendor/pf2/LICENSE.md), подробности —
в [`vendor/pf2/UPSTREAM.md`](vendor/pf2/UPSTREAM.md). Правки к `unittest.p`,
если появятся, фиксируются unified diff в `vendor/pf2/unittest.p.diff` и в
`UPSTREAM.md`.

`vendor/pf2/tests/unittest_test.p` — адаптированная копия самотеста фреймворка
`ut/tests/ut_test_case_test.p`: убрана только шапка `@USE`, потому что
`run_tests.p` загружает вендоренный фреймворк до загрузки тестовых файлов.
Тестовые файлы модулей в `tests/` также не содержат `@USE` на фреймворк.

## Сторонние компоненты

Атрибуция pf2 unittest — в [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md);
атрибуция CPython/PSF для `lab/argparse` — в
[`argparse/THIRD_PARTY_NOTICES.md`](argparse/THIRD_PARTY_NOTICES.md).
