# `apus/cli`: header-only C++17-библиотеки — исследование (#165)

**Дата среза:** 2026-12-16
**Ветка:** `research/header-only-cpp17` (от `9d2e6d8e`)
**Вопрос:** какие небольшие header-only C++17-библиотеки существуют для
разбора CLI-аргументов, ANSI-цветов/терминала, структурированного логирования
и JSON-форматирования; совместимы ли они со сборкой Parser3
(MSVC/MinGW/Linux GCC/Clang), и дают ли реальную выгоду по сравнению с
собственным ядром `apus/cli`.

## Ограничения репозитория

- Весь fork-owned C++ собирается как C++17: `tools/apus/build.sh` добавляет
  `-std=c++17` (`../../tools/apus/build.sh:486`), `unit/Makefile` использует
  `-std=c++17` (`../../unit/Makefile:35`), MSVC-сборка — `/std:c++17`
  (`../../unit/build-msvc.cmd:72`).
- CI проверяет Linux GCC и Clang, Windows MSVC и Windows MinGW/MSYS2
  (`.github/workflows/ci.yml:31-101`). Патч в upstream не входит; fork-классы —
  нативные классы Parser3 (`AGENTS.md`).
- Герметичная сборка: вендорные исходники лежат архивами в `lib_src/` и
  сверяются по `lib_src/SHA256SUMS` (`docs/adr/0006-hermetic-apus-build.md:51-53`).
  Даже один header-only файл требует нового архива, контрольной суммы,
  распаковки и подключения include-пути; обновление — ручной процесс из
  `lib_src/README.md`.
- В ADR 0009 тестовый фреймворк Catch2/doctest уже отклонён как лишняя
  зависимость, вес и обновления (`docs/adr/0009-apus-test-tiers.md:61-63`).
  Презумпция репозитория — минимализм и отсутствие внешних зависимостей.

**Методика.** Размеры и число строк посчитаны `wc -lc` по архивам тегов,
скачанным с GitHub Releases/tags (не по рабочему дереву). Даты релизов и
последних коммитов взяты из GitHub API на 2026-12-16. Заявленная
совместимость — из README и CI-конфигураций апстримов (первичные источники).
Локально все заголовки прошли `clang++ -std=c++17 -fsyntax-only` (Apple Clang
21, macOS); MSVC и MinGW локально не собирались — для них опора только на
CI-матрицы апстримов.

## Краткий вывод

**Вендорить библиотеку не рекомендуется ни для одной из четырёх категорий.**
Базовая линия «собственное ядро `apus/cli` без внешних зависимостей»
подтверждается:

- разбор аргументов — единственная категория, где есть небольшие зрелые
  библиотеки (`cxxopts` 60 КБ, `argparse` 86 КБ), но контракт `apus/cli`
  (тексты ошибок, help, Parser3-строки) всё равно требует своей обёртки, а
  выигрыш не перекрывает вендоринг и обновление;
- ANSI/TTY-политика — `termcolor` и `rang` дают только iostream-манипуляторы
  и `isatty`; политики `NO_COLOR`/`TERM`/явного форсирования и работы с
  `FILE*` у них нет, свой слой нужен в любом случае;
- логирование — `spdlog` слишком тяжёл (939 КБ, 104 заголовка), `plog` 86 КБ,
  но со своими макросами/аппендерами и без JSON-форматтера, `loguru` вообще
  не header-only (нужен `.cpp`);
- JSON — для JSONL-вывода нужна только сериализация известной схемы записи
  (экранирование строк и числа), а не парсер; `nlohmann/json` — 953 КБ и 25,5
  тыс. строк, `RapidJSON` — 590 КБ с релизом 2016 года, `PicoJSON` — 26 КБ, но
  заброшен с 2021 года и по умолчанию хранит числа как `double`.

| Категория | Кандидаты | Рекомендация |
|---|---|---|
| CLI-аргументы | CLI11, cxxopts, p-ranav/argparse, Lyra | писать своё; `cxxopts` — единственный разумный fallback, если контракт вырастет |
| ANSI/терминал | termcolor, rang | писать своё (политика TTY/ANSI всё равно своя) |
| Логирование | spdlog, plog, loguru | писать своё (событие + подключаемые форматтеры) |
| JSON | nlohmann/json, RapidJSON, PicoJSON | писать своё (экранирование JSONL); `nlohmann` — только если понадобится полноценный JSON-парсер |

## 1. Разбор CLI-аргументов

| Библиотека | Версия / последний коммит | Лицензия | Размер (тег) | Стандарт | Заявленная совместимость / CI |
|---|---|---|---|---|---|
| **CLI11** | v2.7.2 (2026-08-02); коммит `e0081476ab5c` (2026-11-25) | BSD-3-Clause | single-header `CLI11.hpp`: 493 427 Б, 12 655 стр.; дерево `include/CLI`: 29 файлов, 515 401 Б, 13 500 стр. | C++11+ | README: GCC 4.8+, Clang 3.4+, AppleClang 7+, MSVC 2015+; Azure CI: Linux GCC/Clang, macOS, Windows MSVC; MinGW в CI нет |
| **cxxopts** | v3.3.1 (2025-05-26); коммит `e1ba1d1adcfe` (2026-12-13) | MIT | `include/cxxopts.hpp`: 59 663 Б, 2 930 стр. | C++11 | README: GCC ≥ 4.9 или Clang ≥ 3.1, MSVC 2013 не работает; CI: Ubuntu GCC/Clang, macOS, Windows `ClangCl`; MinGW в CI нет |
| **p-ranav/argparse** | v3.2 (2025-01-25); коммит `7d093f8e1201` (2026-10-05) | MIT | `include/argparse/argparse.hpp`: 85 846 Б, 2 588 стр. | C++17 | README: GCC ≥ 8.3, Clang ≥ 7.0, MSVC ≥ 16.8; CI: Linux GCC/Clang, macOS, Windows MSVC и clang-cl; MinGW не заявлен; включает `<filesystem>` |
| **Lyra** | 1.8.0 (2026-05-31); коммит `da60100af174` (2026-07-29) | BSL-1.0 | `data/single_include/lyra/lyra.hpp`: 119 441 Б, 5 104 стр.; `include/lyra`: 30 файлов, 136 127 Б, 5 498 стр. | C++11+ | CI Azure/AppVeyor: GCC, Clang, macOS Clang, MSVC, MinGW (MSVC 2015–2022, MinGW-w64 6.3/7.3/8.1, mingw-16); но single-header версия не рекомендуется апстримом |

Источники и детали:

- **CLI11**: README прямо заявляет «header-only … single file form» и
  «no dependencies beyond C++11» ([README v2.7.2](https://github.com/CLIUtils/CLI11/blob/v2.7.2/README.md#L76-L77)),
  требования к компиляторам ([там же](https://github.com/CLIUtils/CLI11/blob/v2.7.2/README.md#L102-L103));
  single-header — ассет релиза
  ([`CLI11.hpp` 493 427 Б](https://github.com/CLIUtils/CLI11/releases/download/v2.7.2/CLI11.hpp)),
  лицензия — 3-пунктовая BSD ([LICENSE](https://github.com/CLIUtils/CLI11/blob/v2.7.2/LICENSE));
  Windows MSVC и Linux/macOS в CI ([azure-pipelines.yml](https://github.com/CLIUtils/CLI11/blob/v2.7.2/azure-pipelines.yml#L51-L91)).
  По функциональности это полный фреймворк (subcommands, конфиг-файлы,
  валидаторы, форматирование), существенно больше минимального парсера.
- **cxxopts**: «This is a header only library», требования C++11 и
  известные компиляторы ([README v3.3.1](https://github.com/jarro2783/cxxopts/blob/v3.3.1/README.md#L263-L277));
  опция `CXXOPTS_NO_REGEX` отключает `<regex>`
  ([cxxopts.hpp](https://github.com/jarro2783/cxxopts/blob/v3.3.1/include/cxxopts.hpp#L53-L66)).
  CI: Ubuntu g++-9/10/clang++, macOS, Windows `-T ClangCl`
  ([cmake.yml](https://github.com/jarro2783/cxxopts/blob/v3.3.1/.github/workflows/cmake.yml#L57-L64)).
  API — плоский набор опций/позиционных аргументов и help; subcommands в
  README/заголовке не заявлены.
- **p-ranav/argparse**: «Single header file», «Requires C++17», MIT
  ([README v3.2](https://github.com/p-ranav/argparse/blob/v3.2/README.md#L10-L16));
  таблица поддерживаемых тулчейнов
  ([там же](https://github.com/p-ranav/argparse/blob/v3.2/README.md#L1428-L1434));
  CI-матрица GCC/Clang/macOS/MSVC/clang-cl
  ([ci.yml](https://github.com/p-ranav/argparse/blob/v3.2/.github/workflows/ci.yml#L16-L60));
  включение `<filesystem>` в публичном заголовке
  ([argparse.hpp](https://github.com/p-ranav/argparse/blob/v3.2/include/argparse/argparse.hpp#L60))
  и хранение `std::filesystem::path` ([там же](https://github.com/p-ranav/argparse/blob/v3.2/include/argparse/argparse.hpp#L742-L744)).
  Поддержка MinGW не заявлена и в CI отсутствует, а использование
  `<filesystem>` в заголовке создаёт дополнительный риск на старых
  MinGW-тулчейнах, где библиотека `std::filesystem` может отсутствовать или
  требовать отдельной линковки.
- **Lyra**: header-only, C++11+, BSL-1.0
  ([README 1.8.0](https://github.com/bfgroup/Lyra/blob/1.8.0/README.adoc#L1-L17));
  в README прямо сказано про single-header: «not the preferred method»,
  «not thoroughly tested», «Support for it will not be a priority»
  ([там же](https://github.com/bfgroup/Lyra/blob/1.8.0/README.adoc#L142-L149));
  CI-тулчейны включают `gcc-16`, `clang-23`, `clang-darwin-26.0`, `msvc-14.5`,
  `mingw-16` ([azure-pipelines.yml](https://github.com/bfgroup/Lyra/blob/1.8.0/azure-pipelines.yml#L40-L45))
  и MinGW-w64 в AppVeyor ([appveyor.yml](https://github.com/bfgroup/Lyra/blob/1.8.0/appveyor.yml#L59-L73)).
  То есть либо 30 файлов, либо single-header с оговоркой «не для продакшена».

**Оценка.** Ни один вариант не даёт одновременно минимальный размер,
отсутствие оговорок и полное покрытие нужных тулчейнов. `cxxopts` — самый
компактный и простой (60 КБ, один файл, MIT, активен, C++11), но его API не
покрывает subcommands и всё равно генерирует собственные исключения/help.
`argparse` ближе к «argparse-like» контракту и C++17, но 86 КБ, зависит от
`<filesystem>` и не тестируется на MinGW. CLI11 — 493 КБ ради ненужных
конфиг-файлов/валидаторов. Lyra single-header сам апстрим не рекомендует.
Для контракта `apus/cli` (объявление опций, разбор `--opt=value`/коротких
флагов/позиционных, справка, ошибки в формате Apus) собственный парсер
меньше и предсказуемее; библиотека имела бы смысл только как готовый
GNU-совместимый движок, если контракт потребует subcommands/сложных
валидаторов.

## 2. ANSI-цвета и терминал

| Библиотека | Версия / последний коммит | Лицензия | Размер (тег) | Стандарт | Совместимость / CI |
|---|---|---|---|---|---|
| **termcolor** | v2.1.0 (2021-12-13); коммит `89f20096bef5` (2024-08-08) | BSD-3-Clause | `include/termcolor/termcolor.hpp`: 29 464 Б, 939 стр. | C++11 (по CI) | CI: Ubuntu GCC 7–10 и Clang 6–11 (`-std=c++11`), macOS, Windows MSVC и Windows MinGW |
| **rang** | v3.3 (2026-05-16); коммит `56419fe3348a` (2026-05-16) | Unlicense | `include/rang.hpp`: 15 325 Б, 502 стр. | C++11 | CI: Ubuntu, macOS, Windows (Conan/Meson/CMake, штатные компиляторы); Windows-ветка поддерживает MSYS/Cygwin PTY; MinGW-джоба в CI не выделена |

Источники и детали:

- **termcolor**: header-only, BSD-3-Clause, по умолчанию на Windows
  используется Windows API вместо ANSI, рекомендуется включать virtual terminal
  processing и `TERMCOLOR_USE_ANSI_ESCAPE_SEQUENCES`
  ([README v2.1.0](https://github.com/ikalnytskyi/termcolor/blob/v2.1.0/README.rst#L10-L33));
  «By default, Termcolor ignores any colors for non-tty streams» и есть
  манипуляторы `colorize`/`nocolorize`
  ([там же](https://github.com/ikalnytskyi/termcolor/blob/v2.1.0/README.rst#L100-L112));
  `is_atty` определяет только стандартные потоки и вызывает `isatty`/`_isatty`
  ([termcolor.hpp](https://github.com/ikalnytskyi/termcolor/blob/v2.1.0/include/termcolor/termcolor.hpp#L820-L843)).
  CI включает Windows-MinGW, Windows MSVC, Ubuntu GCC/Clang, macOS
  ([windows.yml](https://github.com/ikalnytskyi/termcolor/blob/v2.1.0/.github/workflows/windows.yml#L10-L26),
  [ubuntu.yml](https://github.com/ikalnytskyi/termcolor/blob/v2.1.0/.github/workflows/ubuntu.yml#L10-L56)).
  Релиз v2.1.0 — декабрь 2021, последний коммит — август 2024; в исходнике нет
  обработки `NO_COLOR`/`FORCE_COLOR`/`CLICOLOR`/`TERM=dumb`.
- **rang**: single header, Unlicense, зависит только от STL и системных
  `unistd.h`/`windows.h`/`io.h`
  ([README v3.3](https://github.com/agauniyal/rang/blob/v3.3/README.md#L24-L39));
  автоматически определяет tty и поддерживает `control::Auto/Off/Force`,
  `winTerm::Auto/Ansi/Native`
  ([README](https://github.com/agauniyal/rang/blob/v3.3/README.md#L54-L80));
  управление глобальное (`std::atomic<control>`) и опирается на `operator<<`
  ([rang.hpp](https://github.com/agauniyal/rang/blob/v3.3/include/rang.hpp#L110-L160));
  в Windows-ветке требует `_WIN32_WINNT >= 0x0600` и динамически проверяет
  MSYS/Cygwin PTY, включает `ENABLE_VIRTUAL_TERMINAL_PROCESSING`
  ([rang.hpp](https://github.com/agauniyal/rang/blob/v3.3/include/rang.hpp#L1-L35),
  [#L220-L325](https://github.com/agauniyal/rang/blob/v3.3/include/rang.hpp#L220-L325)).
  `NO_COLOR`/`FORCE_COLOR`/`CLICOLOR` в исходнике не обрабатываются.
  CI: Ubuntu, macOS, Windows
  ([ci.yml](https://github.com/agauniyal/rang/blob/v3.3/.github/workflows/ci.yml#L14-L79)).

**Интеграционная заметка.** Обе библиотеки — манипуляторы `std::ostream`:
распознают только `std::cout`/`std::cerr`/`std::clog` (termcolor — через
`get_standard_stream`, rang — через `rdbuf()`), тогда как текущий вывод
Parser3 идёт через `FILE*`: `VConsole` пишет `puts` + `fflush(stdout)`
(`parser3/src/types/pa_vconsole.h:47-55`). Даже если `apus/cli` будет писать
в `std::cout`, контракт цветовой политики (`NO_COLOR`, `TERM`, TTY/не-TTY,
форсирование, Windows VT) библиотеки не закрывают: termcolor умеет только
`isatty` + `colorize`, rang — глобальный `Auto/Force/Off` без env-политики.
Собственная политика + генерация SGR-последовательностей — это десятки строк,
а не библиотека; `rang` (15 КБ, Unlicense, активен) можно рассматривать лишь
как справочник/запасной вариант, но не как замену слою политики.

## 3. Структурированное логирование

| Библиотека | Версия / последний коммит | Лицензия | Размер (тег) | Стандарт | Совместимость / CI |
|---|---|---|---|---|---|
| **spdlog** | v1.17.0 (2026-01-04); коммит `c8143c8df9ba` (2026-12-12) | MIT (+ bundled fmt MIT) | `include/spdlog`: 104 файла, 939 229 Б, 26 959 стр.; из них bundled fmt — 15 файлов, 582 271 Б, 16 228 стр. | C++11 | README: Linux/BSD/Solaris/AIX, Windows MSVC 2013+/Cygwin, macOS; CI: Linux GCC 9/11/12 и Clang 12/15 (C++11/17/20), macOS, Windows MSVC (C++17/20); CMake имеет ветку MINGW/CYGWIN/MSYS, отдельной MinGW-джобы в CI нет |
| **plog** | 1.1.11 (2025-08-10); коммит `46e9ba52706b` (2026-12-06) | MIT | `include/plog`: 27 файлов, 85 693 Б, 2 702 стр. | не требует C++11 (работает и в C++17) | README: Windows/Linux/FreeBSD/macOS/Android/RTEMS/FreeRTOS, gcc/clang/msvc/mingw/mingw-w64; CI: Linux GCC 4.8–14, Clang 6/18, MSVC 2022; AppVeyor: MSVC и MinGW/MinGW-w64 |
| **loguru** | v2.2.0 (2026-09-10); коммит `ba2240d19bae` (2026-09-10) | Unlicense / public domain | `loguru.hpp` 57 974 Б + `loguru.cpp` 62 692 Б = 120 666 Б, 3 582 стр. | C++11 | Не header-only: README требует компилировать/линковать `loguru.cpp`; CI AppVeyor Ubuntu/VS2017 |

Источники и детали:

- **spdlog**: header-only версия — скопировать `include/spdlog` и
  компилировать C++11 ([README v1.17.0](https://github.com/gabime/spdlog/blob/v1.17.0/README.md#L13-L14)),
  платформы ([там же](https://github.com/gabime/spdlog/blob/v1.17.0/README.md#L24-L28));
  header-only режим включается макросом `SPDLOG_HEADER_ONLY`
  ([common.h](https://github.com/gabime/spdlog/blob/v1.17.0/include/spdlog/common.h#L28-L48));
  форматтер — виртуальный `spdlog::formatter::format` с `clone()`
  ([formatter.h](https://github.com/gabime/spdlog/blob/v1.17.0/include/spdlog/formatter.h#L10-L18));
  встроенного JSON-форматтера нет (поиск `json` по `include/spdlog` находит
  только комментарий в `common.h`), JSONL потребовал бы своего форматтера;
  header-only CMake-таргет линкует `Threads::Threads`
  ([CMakeLists.txt](https://github.com/gabime/spdlog/blob/v1.17.0/CMakeLists.txt#L219-L225)).
  CI: Linux GCC/Clang разных стандартов, macOS, Windows MSVC
  ([linux.yml](https://github.com/gabime/spdlog/blob/v1.17.0/.github/workflows/linux.yml#L18-L27),
  [windows.yml](https://github.com/gabime/spdlog/blob/v1.17.0/.github/workflows/windows.yml#L10-L50)).
  По весу (939 КБ, 104 файла) и функциональности (async, file sinks, registry,
  fmt) это избыточно для консольного логирования `apus/cli`.
- **plog**: header-only, без внешних зависимостей, заявлена поддержка
  gcc/clang/msvc/mingw/mingw-w64, встроенные форматтеры TXT/CSV/FuncMessage/
  MessageOnly ([README 1.1.11](https://github.com/SergiusTheBest/plog/blob/1.1.11/README.md#L116-L134));
  свой форматтер — класс со статическими `header()`/`format(const Record&)`
  ([там же](https://github.com/SergiusTheBest/plog/blob/1.1.11/README.md#L1158-L1174));
  макросы `LOG_XXX` могут конфликтовать и отключаются `PLOG_OMIT_LOG_DEFINES`
  ([там же](https://github.com/SergiusTheBest/plog/blob/1.1.11/README.md#L1090-L1093));
  встроенного JSON-форматтера нет; `ColorConsoleAppender` имеет собственный
  ANSI/Windows-вывод ([ColorConsoleAppender.h](https://github.com/SergiusTheBest/plog/blob/1.1.11/include/plog/Appenders/ColorConsoleAppender.h#L1-L115)).
  CI: Linux GCC 4.8–14, Clang 6/18, MSVC 2022, macOS
  ([ci.yml](https://github.com/SergiusTheBest/plog/blob/1.1.11/.github/workflows/ci.yml#L28-L55));
  MinGW/MinGW-w64 — в AppVeyor
  ([.appveyor.yml](https://github.com/SergiusTheBest/plog/blob/1.1.11/.appveyor.yml#L1-L30)).
  Это самый близкий по весу кандидат, но он приносит свои макросы, глобальный
  логгер, аппендеры и модель записи; для контракта «событие + сменный
  форматтер текста/JSONL/кастомный хук» адаптер всё равно нужен.
- **loguru**: два файла, `loguru.hpp` + `loguru.cpp` (или `#include
  <loguru.cpp>`), лицензия public domain/Unlicense
  ([README v2.2.0](https://github.com/emilk/loguru/blob/v2.2.0/README.md#L8-L24));
  формат вывода фиксированный, есть callback-хуки, но нет подключаемого
  форматтера под JSONL; не удовлетворяет требованию header-only и добавляет
  `.cpp` в сборку Parser3.

**Оценка.** `spdlog` — тяжёлый компилируемый/header-only фреймворк с bundled
fmt, не покрывающий JSONL из коробки. `plog` компактен и портируем, но его
API (макросы, `Record`, аппендеры, фиксированные форматтеры) не совпадает с
нужным контрактом; писать под него адаптер дороже, чем определить собственное
событие/логгер с виртуальным или `std::function`-форматтером. `loguru` не
header-only. Собственное ядро логирования выигрывает по контролю над текстами
и форматами, отсутствию макросов/глобального состояния и размеру.

## 4. JSON-форматирование

| Библиотека | Версия / последний коммит | Лицензия | Размер (тег) | Стандарт | Совместимость / CI |
|---|---|---|---|---|---|
| **nlohmann/json** | v3.12.0 (2025-04-11); коммит `46e8cf992739` (2026-12-15) | MIT | `single_include/nlohmann/json.hpp`: 953 436 Б, 25 526 стр.; `include/nlohmann`: 46 файлов, 953 214 Б | C++11 | README: GCC 4.8–14.2, Clang 3.4–21, Apple Clang 9.1–16; CI: Linux GCC/Clang, macOS, Windows MSVC, MinGW (x64/x86), clang-cl |
| **RapidJSON** | v1.1.0 (2016-08-25); коммит `297637bc0a0f` (2026-11-03) | MIT (+ BSD для `msinttypes`; JSON license только для исключаемого `bin/jsonchecker`) | `include/rapidjson`: 35 файлов, 590 075 Б, 15 128 стр. | C++03/C++11 | README: Visual C++ 2008/2010/2013, Cygwin GCC, Clang 3.4; CI-конфиги Travis/AppVeyor устаревшие (GCC/Clang старых версий, VS 2010–2015), свежего релиза нет с 2016 |
| **PicoJSON** | v1.3.0 (2015-02-25); коммит `111c9be5188f` (2021-01-17) | BSD-2-Clause | `picojson.h`: 26 102 Б, 1 010 стр. | C++03/C++11 | README: header-file only, без зависимостей; CI — старый `.travis.yml` с clang/gcc; последний коммит 2021 |

Источники и детали:

- **nlohmann/json**: «single header file», «vanilla C++11», без зависимостей
  ([README v3.12.0](https://github.com/nlohmann/json/blob/v3.12.0/README.md#L62));
  список известных компиляторов и оговорка про MinGW/`to_string`
  ([там же](https://github.com/nlohmann/json/blob/v3.12.0/README.md#L1144-L1173));
  CI Windows с MinGW, MSVC, clang-cl
  ([windows.yml](https://github.com/nlohmann/json/blob/v3.12.0/.github/workflows/windows.yml#L20-L130));
  полный парсер/сериализатор/SAX/DOM, но для JSONL-строки лога нужен только
  writer, а не парсер.
- **RapidJSON**: header-only, копируется `include/rapidjson`, не зависит от STL
  ([README v1.1.0](https://github.com/Tencent/rapidjson/blob/v1.1.0/README.md#L36-L40));
  заявленная совместимость — старые компиляторы
  ([там же](https://github.com/Tencent/rapidjson/blob/v1.1.0/README.md#L61-L73));
  лицензия MIT с третьесторонними компонентами
  ([license.txt](https://github.com/Tencent/rapidjson/blob/v1.1.0/license.txt));
  последний тег-релиз — 2016, хотя коммиты идут (последний — 2026-11-03);
  современная CI-матрица отсутствует.
- **PicoJSON**: header-file only, 2-clause BSD
  ([README.mkdn](https://github.com/kazuho/picojson/blob/v1.3.0/README.mkdn#L1-L17));
  по умолчанию число хранится как `double`, `int64_t` — экспериментально через
  `PICOJSON_USE_INT64` ([README.mkdn](https://github.com/kazuho/picojson/blob/v1.3.0/README.mkdn#L180-L189),
  [picojson.h](https://github.com/kazuho/picojson/blob/v1.3.0/picojson.h#L94-L136));
  объект — `std::map<std::string, value>` (ключи сортируются)
  ([picojson.h](https://github.com/kazuho/picojson/blob/v1.3.0/picojson.h#L110-L112));
  проект фактически не развивается (релиз 2015, последний коммит 2021).

**Оценка.** JSONL-логирование — это сериализация плоского/вложенного объекта
известной схемы: строки, числа, bool, null, массивы/объекты. Для этого
достаточно собственного writer'а с корректным экранированием `"` `\` и
управляющих символов (и UTF-8 pass-through), без парсера и DOM. Полные
библиотеки не дают выигрыша: `nlohmann` — почти 1 МБ заголовка ради
возможностей, которые не используются; `RapidJSON` — 590 КБ и релиз 2016;
`PicoJSON` — компактен, но заброшен, по умолчанию теряет точность целых > 2^53
и сортирует ключи через `std::map`. Если в будущем `apus/cli` понадобится
принимать/разбирать произвольный JSON (не только писать JSONL), `nlohmann/json`
— лучший кандидат по поддержке и CI, но это отдельное решение, а не
потребность текущего тикета.

## 5. Стоимость вендоринга и интеграции

Даже для одного header-only файла политика репозитория требует:

1. архива в `lib_src/` и записи в `lib_src/SHA256SUMS` (`docs/adr/0006-hermetic-apus-build.md:51-53`);
2. распаковки/подключения include-путей в `tools/apus/build.sh` и unit-сборках;
3. процедуры обновления версии и сверки суммы (`lib_src/README.md`);
4. адаптации к контрактам Apus: тексты ошибок и help, формат событий, хуки
   форматтеров, владение строками Parser3, отсутствие лишних макросов.

Для CLI-парсера это ещё и риск, что библиотека диктует формат ошибок/help и
типы значений; для цветов — что манипуляторы привязаны к `std::ostream`, а не
к `FILE*`/выводу Parser3; для логгера — глобальное состояние и собственные
макросы; для JSON — вес и ненужный парсер. Суммарно вендоринг четырёх
библиотек (или даже двух) дороже и менее предсказуем, чем собственный
небольшой слой.

## 6. Рекомендация

1. **Реализовать собственное ядро `apus/cli` без внешних header-only
   библиотек** — это подтверждает базовую линию тикета.
2. **Разбор аргументов:** собственный парсер под контракт `apus/cli`
   (опции/флаги/позиционные/`--`, ошибки и help по правилам Apus). Триггер
   пересмотра: если контракт потребует subcommands/конфиг-файлы/валидаторы в
   объёме CLI-фреймворка, рассмотреть `cxxopts` (60 КБ, MIT, C++11, один
   файл) для плоских опций; `argparse` (86 КБ, C++17) — только если нужны
   subcommands и приемлемо отсутствие MinGW в CI; CLI11 (493 КБ) — не для
   «небольших консольных скриптов»; Lyra single-header апстрим сам не
   рекомендует.
3. **ANSI/терминал:** собственная политика TTY/цвета (`isatty`/`_isatty`,
   `NO_COLOR`/`TERM`/режим форсирования, Windows VT) + минимальные SGR-коды;
   `termcolor`/`rang` не закрывают политику и работают через `std::ostream`.
4. **Логирование:** собственное событие + логгер с подключаемым интерфейсом
   форматтера (текст по умолчанию, JSONL явно, кастомный хук). `spdlog`
   избыточен, `plog` требует своей обёртки и не имеет JSON-форматтера,
   `loguru` не header-only.
5. **JSON:** собственный writer/экранирование для JSONL. `nlohmann/json`
   держать в резерве только под будущую задачу полноценного JSON-парсинга,
   не под форматирование логов.
