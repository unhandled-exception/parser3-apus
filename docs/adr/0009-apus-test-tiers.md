# Apus test tiers and `./apus test`

**Статус:** accepted

**Дата:** 2026-12-11

## Контекст

До T38 корневой `unit/` покрывал только `pa_apus_crypto` и вендорную криптобиблиотеку: тесты
собирались напрямую из исходников, без полной сборки Parser. Публичный
адаптер `apus_crypto.C` проверялся только golden-тестами через `bin/parser3`.
Новые тикеты добавляют юниты для SHA-2, macOS-таймера, policy-модуля
адаптера и shell-тестов harness — без общей инфраструктуры они бы
дублировали Makefile, конфиг и запуск.

Диспетчер `apus` — точка расширения форка; команда `test` реализована здесь.
Нужно зафиксировать уровни тестов, правило «тестовый код вне `parser3/`» и
единый локальный/CI запуск.

## Решение

- Уровни тестов:
  - **core unit** — C/C++-тесты чистых библиотек (`pa_apus_crypto`,
    будущие core-модули) в корневом `unit/`, без полной сборки Parser;
  - **Adapter policy unit** (T41): чистая логика адаптера в
    `apus_crypto_policy.h` — ключи опций, `mode`/`format`, `bits`/`length`,
    charset+binary, NUL; юнит в `unit/`.
  - **harness sh** — POSIX-sh-тесты скриптов сборки и утилит в `unit/sh/` (T40);
  - **golden** — публичное поведение Parser через `parser3/tests` и
    `bin/parser3`; остаётся основным уровнем для классов;
  - **reference** — Python/Go-реализации и interop.
- Crypto core собирается только с OpenSSL: после T69 (ADR 0015) — с системным
  OpenSSL ≥ 3.0, с T8b (ADR 0021) — с вендорным OpenSSL 3.5 из `lib_src/`;
  unit-тесты не содержат ветвей старой вендорной реализации `cifra`.
- Весь тестовый код живёт **вне `parser3/`**; в upstream-патч он не входит.
- `unit/test.h` — минимальный C++17-фреймворк (`CHECK`, `CHECK_EQ`,
  `CHECK_STREQ`, `EXPECT_THROW`, `TEST_DONE`, `TEST_SKIP`) без внешних
  зависимостей. C-тесты используют обычные проверки и линкуются `cc`.
  `unit/test_framework.C` — self-test фреймворка, входит в `build-msvc.cmd`.
- `unit/config/pa_config_auto.h` — тестовый POSIX-конфиг для юнитов, которым
  нужен `pa_config_includes.h` (`pa_sha2`, `pa_os`). Это не продакшн-конфиг:
  он поддерживается вручную вместе с `parser3/configure.ac`. MSVC использует
  штатный `pa_config_fixed.h`.
- `./apus test [selector ...]`: `unit`, `sh`, `golden`, `ref`, `lint`,
  `sanitize`, `all`. Default — `unit sh`, без Docker и без сборки Parser.
  `golden` собирает `bin/parser3`, если его нет. `all` = `unit sh golden ref
  lint sanitize`; `ref` требует Docker, `golden` — собранный Parser.
- Тяжёлый профиль Argon2id `m=2` ГиБ в `unit/test_argon2.C` запускается только
  при `APUS_TEST_ARGON2_HEAVY=1`; обычный unit-прогон проверяет быстрые
  профили и парсинг/валидацию тяжёлого шаблона.
- Тест, неприменимый на платформе, печатает `SKIP` и завершается кодом 77;
  `make -C unit test` и `./apus test` трактуют 77 как skip, а не падение.
- `./apus test --verbose` стримит вывод; без него вывод команд копится в
  временный лог и печатается только при падении.
- CI: быстрый `unit-linux` (gcc + clang, без Docker), существующие
  Windows-джобы, `lint` с ASan/UBSan, docker-джоб для сборки и golden.
- Coverage не является CI-гейтом: `make -C unit coverage` или
  `./apus test coverage [unit|adapter|all] [--html]`; отчёты `gcov`/`llvm-cov`
  лежат в `unit/build-coverage/`, адаптера — в `build/parser3/src/classes/`.
  `adapter` пересобирает Parser с `--coverage` и заменяет `bin/parser3`; цифры
  зависят от компилятора и платформы.

## Рассмотренные варианты

- Вендорить Catch2/doctest: отклонено — новая зависимость, вес и обновления
  при C++17/MSVC и герметичной сборке; нужен лишь минимум макросов.
- Поднимать полный Parser в unit-тестах ради адаптера: отклонено — это уже
  golden; адаптер тестируется на чистом seam (T41), а Parser-зависимая часть
  остаётся golden.
- Оставить только `make -C unit`: отклонено — нет единой точки для sh,
  golden, reference и lint; `apus test` уже задуман как точка расширения.
- Coverage-гейт в CI: отклонено — цифры зависят от платформы и тулчейна,
  а мёртвые ветки ловятся точечно тестами и удалением дублей.

## Последствия

- Новый тест добавляется в `unit/Makefile` (`CORE_TESTS`, `SIMPLE_CXX_TESTS`,
  `C_TESTS`), `unit/build-msvc.cmd` и списки
  `tools/lint-apus.sh`; дрейф ловит `unit/sh/t-unit-lists.sh`. Платформенный
  тест печатает `SKIP` и завершается кодом 77, не валя прогон.
- Golden остаётся авторитетом для всего, что видно из Parser; юниты не
  дублируют end-to-end сценарии.
- `unit/test.h` намеренно минимален; расширять его только под реальные
  нужды тестов.
- `./apus test` — контракт для локальной разработки и CI; селекторы и
  default фиксируются здесь.
