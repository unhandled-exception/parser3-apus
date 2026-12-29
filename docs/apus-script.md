# Скрипт `apus`

`./apus` — входная точка Apus для сборки, тестов, упаковки и версии. Скрипт лежит в корне репозитория, работает из любого каталога и вызывает команды из `tools/apus/`.

Команды: `apus build`, `apus test`, `apus dist`, `apus version`, `apus help`. Внутреннее устройство сборки, упаковки и тестов описано в [`development.md`](development.md).

## Содержание

- [apus build](#apus-build)
  - [Примеры](#примеры)
  - [Опции buildall](#опции-buildall)
  - [Опции Apus](#опции-apus)
  - [Переменные окружения](#переменные-окружения)
  - [Что получается в результате](#что-получается-врезультате)
- [apus test](#apus-test)
  - [Селекторы](#селекторы)
  - [Примеры](#примеры-1)
- [apus dist](#apus-dist)
  - [Опции](#опции)
  - [Раскладка архива](#раскладка-архива)
- [apus version](#apus-version)
- [apus help](#apus-help)

## apus build

Основная команда для конечного пользователя — `apus build`. Она собирает Parser3/Apus из вендорных исходников в `lib_src/`, проверяет контрольные суммы и не ходит в сеть. Системный OpenSSL и `libssl-dev` не нужны: OpenSSL 3.5.10 и `gost-engine` v3.0.5 собираются из `lib_src/`. Для сборки обязательны компилятор C/C++, `cmake`, `make` и `perl`.

Профиля по умолчанию нет: `./apus build` без флагов делает обычную несжатую сборку без AMQP, Redis и mail. Production profile задают явно:

```sh
./apus build --strip --lto --with-amqp --with-redis
```

Сборка создаёт или обновляет копию исходников в `build/parser3/`, собирает библиотеки в `lib/<name>/` и устанавливает результат в `bin/` (или в каталог `--prefix`). Отслеживаемый каталог `parser3/` не изменяется.

### Примеры

```sh
./apus build                                            # минимальная сборка
./apus build --strip --lto --with-amqp --with-redis     # production profile
./apus build --help                                     # все опции
./apus build -j 4                                       # параллельная сборка библиотек
./apus build --prefix /opt/apus                         # установка в другой каталог
./apus build --rebuild                                  # очистить build/ и lib/, затем собрать
./apus build --print-config                             # параметры и версии без сборки
./apus build --lto                                      # LTO только для C++-кода Parser3
```

### Опции buildall

| Опция | Что делает |
|---|---|
| `--without-xml` | Не собирать и не линковать вендорные libxml2 и libxslt. |
| `--without-pcre2` | Использовать вендорный PCRE1 вместо PCRE2. |
| `--with-mailreceive` | Собрать вендорные glib и gmime. |
| `--with-system-mailreceive` | Линковать системный gmime. |
| `--with-amqp` | Собрать вендорный rabbitmq-c. |
| `--with-system-amqp` | Линковать системный rabbitmq-c. |
| `--with-redis` | Собрать вендорный hiredis. |
| `--with-system-redis` | Линковать системный hiredis. |
| `--strip` | Сжать установленный бинарник утилитой strip. |
| `--help`, `-h` | Показать справку по `apus build`. |

Намеренно не поддерживаются:

- `--with-apache` — модуль Apache не собирается;
- `--direct-download` — исходники вендорятся в `lib_src/`;
- `--with-openssl`, `--with-system-openssl` — OpenSSL вендорится и собирается всегда, флаг отвергается.

### Опции Apus

| Опция | Что делает |
|---|---|
| `-j N`, `--jobs N`, `-jN`, `--jobs=N` | Число параллельных задач для сборки вендорных библиотек. |
| `--prefix DIR`, `--prefix=DIR` | Каталог установки; по умолчанию корень репозитория; путь должен быть абсолютным. |
| `--clean` | Удалить `build/`, `lib/` и `$PREFIX/bin/lib` и не собирать. |
| `--rebuild` | Удалить `build/`, `lib/` и `$PREFIX/bin/lib`, затем собрать. |
| `--verify` | Пересобрать вендорные библиотеки с нуля (контрольные суммы проверяются всегда). |
| `--print-config` | Вывести строку `build:` и версии вендорных OpenSSL и `gost-engine`, затем выйти. |
| `--lto` | Включить LTO только для C++-сборки Parser3; вендорные библиотеки собираются без LTO, в строку версии добавляется токен `lto`. |

Остальные аргументы передаются в `parser3/configure`, например `--disable-safe-mode`. Опции, которыми управляет `apus build`, передать нельзя: `--sysconfdir`, `--datadir`, `--datarootdir`, `--libdir`, `--bindir`, `--sbindir`, `--libexecdir`, `--exec-prefix`, `--with-gc`, `--with-pcre`, `--with-xml`, `--with-mailreceive=`, `--with-amqp=`, `--with-redis=`, `--disable-shared`, `--enable-shared`, `--with-pic`, `--with-included-ltdl`.

### Переменные окружения

| Переменная | Значение |
|---|---|
| `APUS_BUILD_OPTIONS` | Флаги, добавляемые перед аргументами командной строки; явные аргументы побеждают. Встроенного профиля нет: без флагов собирается обычная несжатая сборка без AMQP, Redis и mail. |
| `PARSER_VERSION_FORK` | По умолчанию `1`: брендировать сборку как Apus (версия и авторы). |
| `PARSER_VERSION_SUFFIX`, `PARSER_AUTHOR_SUFFIX`, `PARSER_COPYRIGHT_LINE` | Явные переопределения, как в сборках на основе `buildall`. |
| `PARSER_SENDMAIL` | Команда sendmail, встроенная в Parser3. |

### Что получается в результате

- `bin/parser3`, `bin/charsets/`, `bin/auto.p.dist`;
- `bin/lib/` — на Unix `libcrypto.so.3` (macOS — `libcrypto.3.dylib`) и `gostprov.so`/`gostprov.dylib`, на Windows `libcrypto-3-x64.dll` и `gostprov.dll` рядом с `parser3.exe`;
- `build/parser3/` — рабочая копия исходников Parser3 и результаты конфигурации;
- `build/receipt.txt` — параметры последней сборки.

`--prefix` переносит весь `bin/` целиком; сборка заменяет `bin/parser3`, `bin/charsets/`, `bin/auto.p`/`bin/auto.p.dist` и `bin/lib/`, остальные файлы в `bin/` не трогает. Пользовательский `auto.p` перезапишется при следующей сборке: храните конфиг отдельно и передавайте его через `-f config`.

Подробности о hardening, LTO, Windows и Docker — в [`development.md`](development.md).

## apus test

Запускает выбранные наборы тестов. Без селекторов выполняются `unit` и `sh`; Docker для них не нужен.

```sh
./apus test [selector ...] [--verbose]
```

- `--verbose`, `-v` — показывать вывод каждой проверки.
- `--help`, `-h` — показать справку по `apus test`.
- Неизвестный селектор завершает команду с кодом 2.
- `KNOWN_FAILURES` (например, `KNOWN_FAILURES=docker/known-failures-aarch64.txt`) передаётся проверке golden-тестов.

### Селекторы

| Селектор | Что запускает |
|---|---|
| `unit` | C/C++ unit-тесты (`unit/`). |
| `sh` | Shell-тесты harness (`unit/sh/`). |
| `golden` | Golden-тесты Parser3; если `bin/parser3` нет, собирает его. |
| `ref` | Reference-реализации Python/Go в Docker. |
| `lint` | `cppcheck` и `clang-tidy`. |
| `sanitize` | Unit-тесты с ASan и UBSan. |
| `coverage [unit\|adapter\|all]` | Локальный отчёт покрытия, не CI-гейт; `--html` строит HTML и требует `gcovr`. |
| `all` | `unit`, `sh`, `golden`, `ref`, `lint`, `sanitize`. |

### Примеры

```sh
./apus test                        # unit + sh
./apus test unit                   # только C/C++ unit-тесты
./apus test golden                 # golden-тесты Parser3
./apus test unit sanitize --verbose
./apus test coverage unit          # локальный отчёт покрытия
./apus test coverage unit --html
./apus test all                    # все наборы
```

Сборка VS Code-расширения в `apus test` не входит: у `vscode.ext/` свои команды, см. [`vscode.ext/DEVELOPMENT.md`](../vscode.ext/DEVELOPMENT.md).

## apus dist

Упаковывает готовый результат сборки в релизный архив тем же скриптом, который
использует release workflow:

```sh
./apus dist [--platform PLATFORM] [--input DIR] [--output DIR] [--strip]
./apus dist --help
```

По умолчанию команда берёт `bin/` и пишет архив в `dist/`; имя файла —
`apus-<X.Y.Z>-<platform>.<ext>`, версия — SemVer из `VERSION`, платформа по
умолчанию определяется по хосту. Команда проверяет обязательные файлы
входного каталога и падает, если какого-либо из них нет; лишние файлы `bin/`
(например, `auto.p`, `parser3.log`, пользовательские скрипты) в архив не
попадают. После создания проверяются верхний каталог, обязательные файлы и
отсутствие путей вне него.

### Опции

| Опция | Что делает |
|---|---|
| `--platform NAME` | `linux-x86_64`, `macos-arm64` или `windows-ucrt64-x86_64`; по умолчанию платформа хоста. |
| `--input DIR` | Готовый каталог сборки: `bin/` для Unix или плоский каталог с `parser3.exe` и DLL для Windows. |
| `--output DIR` | Каталог для архива; по умолчанию `dist/`. |
| `--strip` | Запустить `strip` для бинарника и вендорных библиотек или DLL перед упаковкой. |
| `--help`, `-h` | Показать справку по `apus dist`. |

### Раскладка архива

Внутри — один верхний каталог `apus-<X.Y.Z>-<platform>/`:

- Unix: `parser3`, `charsets/`, `auto.p.dist`, `lib/` с `libcrypto` и
  `gostprov`, `LICENSE.md`, `THIRD_PARTY_NOTICES.md`;
- Windows: `parser3.exe`, все несистемные runtime-DLL рядом в корне,
  `charsets/`, `auto.p.dist`, `LICENSE.md`, `THIRD_PARTY_NOTICES.md` (без
  каталога `lib/`).

Для Windows входной каталог готовит `tools/windows/build.sh --lto --stage DIR`;
на Unix входной каталог — результат `./apus build` (production profile
включает `--strip`). Smoke-проверка распакованного архива выполняется
скриптом `tools/apus/dist-smoke.sh`; правила релиза и матрица платформ — в
[`agents/release.md`](agents/release.md) и [ADR 0022](adr/0022-apus-release-artifacts.md).

## apus version

```sh
./apus version
./apus -v
./apus --version
```

Печатает строку вида `apus <base>-apus-<версия>`, например `apus 3.5.2rc-apus-0.8.0-dev`. Версия собирается из `VERSION` и `parser3/configure.ac` и никогда не берётся из git, поэтому архив без `.git` даёт то же значение.

## apus help

```sh
./apus help
./apus --help
./apus -h
```

Показывает список команд. Без аргумента и при неизвестной команде скрипт выводит справку в stderr и завершается с кодом 2.
