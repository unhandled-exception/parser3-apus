<img src="assets/logo/apus-logo-256.png" width="160" alt="Логотип Apus">

# Apus

**Apus** — экспериментальный форк [Parser3](https://www.parser.ru/). Apus
расширяет стандартную библиотеку языка новыми классами.
Первый класс — `apus/crypto`:
AES-128/192/256 (GCM/CBC), ГОСТ Кузнечик-MGM, конверт P3C, HKDF-SHA256,
генерация секретов и паролей, Argon2id, дайджесты и HMAC (`digest`).

Upstream — [репозиторий Parser3 на GitHub](https://github.com/artlebedev/parser3).
Apus развивается как совместимый форк: основан на актуальных head-версиях
upstream `master` на момент синхронизации и не меняет API существующих
классов Parser3. Новые встроенные публичные классы живут в namespace `apus/`,
чтобы не пересекаться с upstream.

Код Parser3 лежит в `parser3/`. Всё остальное в корне — наш слой: сборка,
документация, тесты и reference implementations. В патч для
`artlebedev/parser3` попадает только `parser3/`.

## Совместимость

- Существующие публичные классы Parser3 сохраняют API. Поведение меняется
  только в одном месте: в `$CLASSES`/reflection появляются новые классы.
- Новые встроенные классы Apus живут в namespace `apus/`: `apus/crypto`,
  временный `apus/legacy`, будущие `apus/jwt` и другие.
- Помимо встроенных классов `apus/*`, в `lab/` есть экспериментальные классы
  на Parser3 — сейчас `apusArgparse`. Классы из `lab/` не входят в бинарник,
  подключаются через `@USE` и не следуют namespace `apus/` (исключение для
  лаборатории, ADR 0007).
- Wire-формат P3C и HKDF info strings стабильны — новые версии читают уже
  созданные конверты.
- В upstream-коде меняется только инфраструктура: регистрация класса,
  сборка, добавление `random_secure`.
- Upstream синхронизируется через `tools/sync-upstream.sh`; upstream-классы не
  переписываются.

## Новые классы

Apus добавляет новые публичные классы и не меняет существующие классы Parser3.
Краткий справочник встроенных классов и методов в формате `operators`:
[`docs/apus_operators.txt`](docs/apus_operators.txt) (английский),
[`docs/apus_operators.ru.txt`](docs/apus_operators.ru.txt) (русский).

### Встроенные классы `apus/*`

Классы, встроенные в бинарник, живут в namespace `apus/`:

- [`apus/crypto`](docs/crypto.md) — AES-GCM/AES-CBC, ГОСТ Кузнечик-MGM
  (`gostEncrypt`, `gostDecrypt`), конверт P3C, HKDF-SHA256, `genKey`,
  `genPassword`, `digest` (дайджесты и HMAC, включая Стрибог),
  `argonCrypt`, `argonVerify`, поле `${apus/crypto:versions}` и `tokenInfo`.
- [`apus/legacy`](docs/crypto.md#временный-мост-apuslegacy) — временный мост
  `pgAESEncrypt`/`pgAESDecrypt` для миграции старых данных; будет удалён.

### Экспериментальные классы на Parser3

Экспериментальные классы на Parser3 лежат в `lab/`, не входят в бинарник и
подключаются через `@USE`:

- [`apusArgparse`](lab/argparse/README.md) — экспериментальный порт
  публичного интерфейса Python `argparse` на чистом Parser3 (без C++).
  Объявляет позиционные и опциональные аргументы, поддерживает `parseArgs`/
  `parseKnownArgs`, help/usage и `apus.argparse.exit`. Скрипт —
  `lab/argparse/argparse.p`.
- [`apusNet`](lab/net/README.md) — экспериментальный regexp-разбор URL на
  Parser3. `parseURL` возвращает схему, userinfo, host, порт, path/query/
  fragment, params и kind. Скрипт — `lab/net/net.p`.

Структуру `lab/`, общий тестовый каркас и команду запуска тестов описывает
[`lab/README.md`](lab/README.md).

Остальные изменения касаются инфраструктуры: сборка `apus build`, Docker/CI,
baseline и контроль размера.

## Статус

**Apus 0.6.0** — текущий релиз, экспериментальный. База upstream — `3.5.2rc`.
AES-GCM, AES-CBC, ГОСТ Кузнечик-MGM, `aesEncrypt`, `aesDecrypt`,
`gostEncrypt`, `gostDecrypt`, `genKey`, `genPassword`, `digest` (включая
Стрибог-256/512 и HMAC), `argonCrypt`, `argonVerify`, `tokenInfo` и поле
`${apus/crypto:versions}` работают;
временный `apus/legacy` восстановлен для миграции старых данных. Публичные
методы `apus/crypto` переименованы в camelCase (ADR 0020), старые имена
удалены без алиасов. Криптография опирается на вендорный
OpenSSL 3.5 LTS (3.5.10) и `gost-engine` v3.0.5 (ADR 0021); Argon2id
считается через OpenSSL `EVP_KDF` `ARGON2ID`, а `gostprov` загружается
лениво на первом ГОСТ-вызове. Сборка идёт офлайн из `lib_src/` и не требует
системного `libssl-dev`.
Экспериментальный класс на Parser3 `apusArgparse` (`lab/argparse/`) — порт
публичного интерфейса Python `argparse`. Формат конверта P3C проверяют
независимые реализации на Python/Go. Код не аудирован: в production не
использовать.

- Релиз по тегу содержит только исходники: бинарников нет, установка — сборка
  из checkout тега (см. «Релизы»).
- Платформы: Linux — CI `linux/amd64` и Docker-стенд `linux/arm64`; macOS —
  нативная сборка вручную; Windows — полная сборка Parser3 в MSYS2/MinGW
  (`tools/windows/build.sh`, `parser3/tests/run_tests.cmd`) и unit-тесты
  crypto core (`unit/build-msvc.cmd` / `unit/Makefile`) с вендорным OpenSSL.
- `0.6.0` не включает upstream-патч (T7) — он остаётся отдельной задачей.
- Устаревший `apus/legacy` удаляется только по явному решению владельца после
  миграции данных.

## Дизайн-решения

- P3C — самодостаточный конверт. Он хранит алгоритм, ключевые параметры, IV,
  tag, dtype и payload charset; снаружи — base64.
- `secret` — текст, из которого HKDF-SHA256 выводит ключи; IV/nonce всегда
  случайный и хранится в конверте.
- Пользовательского AAD нет. AAD — служебный заголовок; ciphertext и tag тоже
  аутентифицируются.
- Конверт хранит кодировку открытого текста (default UTF-8).
- Расшифрованный текст получает метку tainted, как и `^string:base64`.
- Подробности и альтернативы описаны в `docs/plan` и `docs/adr/`.

## Раскладка

```
parser3/        upstream Parser3 (единственное, что уходит в upstream-патч)
apus            входная точка: `apus build`, `apus test`, `apus --version`
tools/          генерация тест-векторов, линтер, синхронизация upstream, чистка веток
tools/apus/     команды `apus build`/`apus test` и их помощники
tools/windows/  полная сборка Parser3 в MSYS2/MinGW (`build.sh`, `adapt-mingw.sh`,
                `build-openssl.cmd` для MSVC unit-сборок)
lib_src/        вендорные архивы библиотек (включая OpenSSL, gost-engine, libprov)
                + SHA256SUMS и уведомления (в git)
lib/            собранные библиотеки (gitignore)
build/          распаковка, копия parser3, staging, receipt (gitignore)
bin/            результат сборки: parser3, charsets, auto.p.dist (gitignore)
docker/         сборка и тесты в Docker, baseline, known-failures
unit/           C/C++ unit-тесты и shell-тесты harness
ref/            reference implementations Python/Go (T21)
docs/           план, ADR, внутренние документы, docs/crypto.md
upstream-patches/ самостоятельные патчи для artlebedev/parser3
lab/            экспериментальные классы на Parser3 (MIT)
vscode.ext/     монорепозиторий расширения Parser3 APUS для VS Code и LSP-сервера (MIT)
skills/         скиллы агентов parser3-apus и parser3-pf2 (MIT)
.github/        GitHub Actions и PR-шаблон
VERSION         fork-версия (0.7.0-dev)
CHANGELOG.md    история изменений форка
GLOSSARY.md     доменные термины
LICENSE.md      GPLv2 для корневого слоя (исключения — lab/, vscode.ext/ и skills/ под MIT)
```

## Ветки и PR

Интеграционная ветка форка — `apus-dev`, default-ветка GitHub. `master` —
pristine-база upstream: коммиты форка туда не попадают. Любое изменение
файлов репозитория (кода, тестов, документации, CI, инфраструктуры и
релизных bump-PR) идёт только через PR из ветки `feature/<iid>-<slug>`,
созданной от актуальной `apus-dev`. Прямых push в `apus-dev` и `master` нет,
исключений для «мелочей» и для владельца тоже нет. Синхронизация upstream идёт
через PR без исключений.

На GitHub защищены обе ветки — `apus-dev` и `master`: изменения идут только
через PR, force-push и удаление запрещены. Единственный required status check —
агрегатор `ci` из `.github/workflows/ci.yml`. Обязательный approve в GitHub
не включён: владелец — единственный ревьюер, а approval и порядок «сначала
`code-simplifier`, потом `code-review`» остаются процессными требованиями из
`AGENTS.md`. Упрощения `code-simplifier` коммитятся в текущую ветку PR;
отдельный PR для них не открывается.

После merge PR ветка удаляется сразу: remote-ветка удаляется автоматически
(`delete_branch_on_merge`), локально — `tools/cleanup-branches.sh`. По
умолчанию скрипт показывает кандидатов (dry-run), `--apply` удаляет локальные
`feature/*` и `research/*`, влитые в `apus-dev`/`master` по ancestry или
patch-id (squash-merge). Скрипт не трогает `apus-dev`, `master`, текущую ветку
и ветки в других worktree, а в сеть не ходит. После удаления remote-веток
очистите tracking-ссылки через `git fetch --prune origin`. Ветки `research/*`
удаляются после merge отчёта в docs-PR или закрытия тикета как ненужного;
ветки с идущей работой не удаляются.

Ветка `devel` переименована в `apus-dev` (#125), алиаса `devel` нет. В старом
клоне переключите локальную ветку и tracking:

```sh
git fetch --prune
git branch -m devel apus-dev
git branch -u origin/apus-dev apus-dev
```

## Сборка

Профиля по умолчанию нет: `./apus build` без флагов делает обычную несжатую
сборку без AMQP, Redis и mail. Production profile (как на проде) задают явно:

```sh
./apus build --strip --with-amqp --with-redis
./apus build --help   # все ключи, паритет с parser3/buildall
```

`./apus build` собирает вендорные OpenSSL 3.5.10 и `gost-engine` v3.0.5 из
`lib_src/` (ADR 0021); системный OpenSSL и `libssl-dev` не нужны. `cmake` и
`perl` обязательны всегда, сборка идёт офлайн и проверяет `SHA256SUMS`.
Прежние флаги `--with-system-openssl` и `--with-openssl` удалены и
отвергаются. В строке версии (`bin/parser3 -h`, `$env:PARSER_VERSION`) всегда
есть токены `openssl/<ver>` и `gost-engine/<ver>`, например
`openssl/3.5.10 gost-engine/3.0.5`; они формируются из версий вендорных
архивов. Поле `${apus/crypto:versions}` возвращает runtime-версию вендорного OpenSSL, build-time версию `gost-engine` и доступность провайдера. Argon2id считается через OpenSSL `EVP_KDF` `ARGON2ID`; ГОСТ Кузнечик-MGM (Кузнечик — ГОСТ Р 34.12-2015, RFC 7801; MGM — Р 1323565.1.026-2019, RFC 9058) работает через лениво загружаемый `gostprov` из `bin/lib` (Windows — рядом с `parser3.exe`). Подробности — в [`docs/crypto.md`](docs/crypto.md) и
[ADR 0021](docs/adr/0021-vendored-openssl-gost.md).

В CI тот же набор задан явно в `.github/workflows/ci.yml` через
`APUS_BUILD_OPTIONS`; Linux-прогон один — `linux-amd64`.

Исходники bundled-библиотек лежат в `lib_src/`, их проверяют по
`lib_src/SHA256SUMS`; сеть при сборке не нужна. Библиотеки собираются в
`lib/<name>/`, Parser3 — в копии `build/parser3/`, которая обновляется
инкрементально, поэтому `parser3/` остаётся чистым. Результат сборки —
`bin/parser3`, `bin/charsets/`, `bin/auto.p.dist` и управляемый сборкой
`bin/lib/`: на Unix там лежат `libcrypto.so.3` (macOS —
`libcrypto.3.dylib`) и `gostprov.so`/`gostprov.dylib`, а RPATH бинарника
указывает на `$ORIGIN/lib` (macOS — `@loader_path/lib`). `--prefix` переносит
весь `bin/` целиком; `bin/charsets/` и `auto.p` сборка не трогает.

Ключи `buildall` (`--without-xml`, `--without-pcre2`, `--with-mailreceive`,
`--with-amqp`, `--with-redis`, `--strip` и их `--with-system-*` варианты)
работают как раньше, остальные опции уходят в `configure`. Ключи
`--with-system-openssl` и `--with-openssl` удалены: OpenSSL вендорится и
всегда собирается из `lib_src/`.
`--with-apache` и `--direct-download` намеренно не поддерживаются — см.
`docs/adr/0006-hermetic-apus-build.md`.

`--lto` включает LTO только для C++-кода Parser3; vendored-библиотеки
остаются без LTO. Поддерживаются GCC и Clang на Linux и Apple Clang на macOS;
`apus build` проверяет компиляцию и линковку и при отсутствии LTO или линкера
падает с явной ошибкой. Флаг opt-in, отражается в `build:`,
`--print-config`, `build/config-flags` и `build/receipt.txt`; без `--lto`
поведение и production profile не меняются. LTO-профиль без своего baseline
не сравнивается с обычным baseline в size gate. Сравнение вариантов:
`./tools/bench-parser3.sh --variant "o2:-O2" --variant "o2-lto:-O2;--lto"`.

На Linux `apus build` всегда добавляет hardening flags — независимо
от профиля и без отдельной опции:

- `-D_FORTIFY_SOURCE=3` (при отказе пробника — откат на `=2`) — проверка
  размеров буферов в вызовах glibc (`memcpy`, `sprintf`, `syslog`, …);
- `-fstack-protector-strong` — защитный маркер (canary) на стеке в функциях с
  локальными буферами;
- `-Wl,-z,relro,-z,now` — полный RELRO: GOT становится read-only после
  связывания.

На macOS добавляется только `-fstack-protector-strong`: остальное включают
SDK и libc++ по умолчанию, а ld64 не понимает `-z`. Vendored-библиотеки не
усиливаются. `_GLIBCXX_ASSERTIONS` не включён из-за линковочной ловушки
upstream `pa_memory.h`. Выбранный набор печатается в выводе сборки и пишется
в `build/receipt.txt` строкой `hardening:`. Подробности, замеры и обоснование —
в [ADR 0018](docs/adr/0018-hardening-flags.md) и
[`docs/research/366-hardening-flags.md`](docs/research/366-hardening-flags.md).

`cmake` нужен всегда: им собирается `gost-engine` (и `rabbitmq-c` при
`--with-amqp`). Для ручного запуска скопируйте `bin/auto.p.dist` в
`bin/auto.p` или передайте свой `-f config`.

### Windows (MSYS2/MinGW)

Полная сборка Parser3/Apus под Windows идёт в MSYS2 в окружении `MINGW64`:

```sh
pacman -S --needed base-devel mingw-w64-x86_64-gcc perl \
  mingw-w64-x86_64-pkgconf mingw-w64-x86_64-pcre2 mingw-w64-x86_64-libxml2 \
  mingw-w64-x86_64-libxslt mingw-w64-x86_64-hiredis mingw-w64-x86_64-cmake \
  diffutils
./tools/windows/build.sh
```

Скрипт собирает Boehm GC, rabbitmq-c, OpenSSL 3.5 и `gost-engine` из
`lib_src/` (пакетов `mingw-w64-x86_64-gc` и `mingw-w64-x86_64-rabbitmq-c` в
репозитории MINGW64 нет), берёт PCRE2, libxml2/libxslt и hiredis из
`/mingw64` и собирает Parser3 в копии `build/windows/parser3`. Перед
`configure` скрипт вызывает `tools/windows/adapt-mingw.sh`, который применяет
MinGW-адаптацию только к этой копии и проверяет каждый ожидаемый шаблон;
отслеживаемый `parser3/` остаётся чистым, кроме тестовых `run_tests.cmd` и
`cat-windows.sh` (ADR 0019). Бинарник —
`build/windows/parser3/src/targets/cgi/parser3.exe`; рядом с ним лежат
`libcrypto-3-x64.dll` и `gostprov.dll`, а в строке версии обязательны токены
`openssl/<ver>` и `gost-engine/<ver>`. Safe mode отключён, как в MSVC-сборке:
у Windows нет POSIX-владельцев файлов. Legacy-проекты VS2008 (`parser3.sln`,
`.vcproj`) не используются.

Тесты запускает `parser3/tests/run_tests.cmd` из MSYS2-оболочки:

```sh
cd parser3/tests
DIFF_DIR="$(cygpath -w /usr/bin)" cmd //c run_tests.cmd
```

Скрипт ищет `parser3.exe` в `build/windows/parser3/src/targets/cgi`, а
`diff.exe -b` — в `PATH` или в `DIFF_DIR`; переменные `PARSER_DIR`,
`PARSER_EXECUTABLE`, `DIFF_DIR`, `DIFF_EXECUTABLE` и `PARSER_CONFIG` можно
переопределить. Известные Windows-отличия перечисляет
`docker/known-failures-windows.txt` (системный libxml2/libxslt, часовые пояса
и исторический DST в CRT, `$status` и `$response:timeout`, поведение
`file::exec` в MSYS2); строгую проверку после `run_tests.cmd` выполняет
`KNOWN_FAILURES="$PWD/docker/known-failures-windows.txt" sh docker/check-tests.sh`
из корня репозитория. Тесты ждут часовой пояс GMT+3.

После установки `apus build` проверяет через `otool -L`/`ldd` (где они есть в
системе), что bundled-библиотеки слинкованы статически, а `libcrypto`
загружается из `bin/lib`, а не из системы. Если контракт нарушен, сборка
падает (`tools/apus/check-links.sh`).

Docker-стенд запускает тот же `apus build` под linux/arm64; профиль тоже
задают явно:

```sh
APUS_BUILD_OPTIONS='--strip --with-amqp --with-redis' ./docker/build.sh
```

`--jobs N` работает для bundled-библиотек (включая `rabbitmq-c` через
`cmake --parallel`); сам Parser3 собирается последовательно.

Нативная сборка по умолчанию брендирована как Apus; upstream-версию собирает
`PARSER_VERSION_FORK=0 ./apus build`. В Docker/CI всё наоборот: по умолчанию
собирается upstream-версия, fork-версию включает
`PARSER_VERSION_FORK=1 ./docker/build.sh` (`3.5.2rc-apus-0.7.0-dev`).

Локальные зеркала apt/Docker Hub подключаются опционально, см.
`docker/README.md`. CI использует официальные дефолты.

## Синхронизация upstream

`master` — pristine upstream. Тег `parser3-base` служит базой для будущего
upstream-патча (в него попадает только `parser3/`).

Синхронизация идёт через PR из отдельной feature-ветки от `apus-dev`:

```sh
git switch -c feature/<iid>-sync-upstream apus-dev
tools/sync-upstream.sh
```

Скрипт требует чистое рабочее дерево, делает `git fetch upstream`, выставляет
repo-local `merge.directoryRenames=true` и выполняет
`git merge --no-ff --no-commit upstream/master` в текущую feature-ветку:
upstream-файлы попадают в `parser3/`, конфликты rename/delete остаются явными.
Скрипт отказывается работать в `apus-dev`, `master` и не-feature-ветках.
Скрипт **не** коммитит и не пушит: результат проверьте, закоммитьте,
запушьте feature-ветку и откройте PR в `apus-dev`.
`parser3/ChangeLog` и `parser3/operators.*` остаются файлами upstream: история
форка ведётся в `CHANGELOG.md`, справочник классов — в
`docs/apus_operators.txt` и `docs/apus_operators.ru.txt`.

После staged merge и разрешения конфликтов просмотрите изменения upstream
и расхождения форка по чек-листу `docs/agents/upstream-sync.md`. Выводы
зафиксируйте в PR синхронизации.

Скрипт читает переменные: `UPSTREAM_REMOTE` (default `upstream`),
`UPSTREAM_BRANCH` (default `master`) и `SYNC_TARGET` (default `apus-dev` —
интеграционная ветка, куда прямой merge запрещён).

## Тесты

```sh
./apus test                # unit + sh, без Docker
./apus test unit           # C/C++ unit (unit/)
./apus test sh             # harness shell-тесты (unit/sh/)
./apus test golden         # Parser golden; соберёт bin/parser3 при необходимости
./apus test sanitize       # unit с ASan+UBSan
./apus test lint           # cppcheck + clang-tidy
./apus test ref            # Python/Go reference в Docker
./apus test coverage unit  # локальное покрытие (не CI-гейт)
./apus test all            # unit + sh + golden + ref + lint + sanitize

./docker/build.sh          # сборка + строгая проверка golden-тестов + size gate
./docker/baseline.sh       # baseline на apus-dev
```

- Golden-тесты Parser3 лежат в `parser3/tests`; известные падения окружения
  перечислены в `docker/known-failures-*.txt`.
- C/C++ unit-тесты (`unit/`) собираются напрямую, без полной сборки Parser:
  `unit/test.h` — мини-фреймворк, `unit/config/pa_config_auto.h` — тестовый
  POSIX-конфиг. Локально запускайте `make -C unit test` и
  `make -C unit check-sanitize` (ASan+UBSan); `./apus test unit` делает то же
  через общий диспетчер. Python/Go reference implementations проверяет
  отдельный CI job `reference`.
- Скрипт `unit/sh/t-unit-lists.sh` сверяет списки тестов в `unit/Makefile`,
  `unit/build-msvc.cmd` и `tools/lint-apus.sh`.
- Coverage-отчёты: `unit/build-coverage/gcov.txt` и `*.gcov`; для адаптера —
  `build/parser3/src/classes/apus_crypto.C.gcov`. Цифры покрытия зависят от
  компилятора и платформы, сравнивать их между собой нельзя. Для отчёта
  `--html` нужен `gcovr`.
- Команда `PLATFORM=linux/arm64 LINT_APUS=1 ./docker/build.sh` после сборки
  дополнительно запускает clang-tidy по `apus_crypto.C` (нужен compile DB);
  в CI то же делает job `linux/amd64`.
- Crypto golden: `parser3/tests/apus-NNN-crypto-*.html`.
- `./tools/bench-crypto.sh` собирает и запускает OpenSSL-only бенчмарк
  `apus/crypto` (информационно, без порогов). Исторический сравнительный замер
  `cifra` vs OpenSSL и методика описаны в
  [`docs/crypto-bench.md`](docs/crypto-bench.md).
- `./tools/bench-parser3.sh` собирает и сравнивает варианты Parser3 по
  времени компиляции/выполнения, CPU, wall-clock, памяти и размеру бинарника
  (информационно, без порогов). Методика, опции и базовый отчёт описаны в
  [`docs/parser3-bench.md`](docs/parser3-bench.md).
- Контроль размера: дельта к baseline ≤100 KiB. Для OpenSSL-профиля один
  набор baseline (`docker/baseline.txt` / `docker/baseline-x86_64.txt`).

### Расширение VS Code (`vscode.ext/`)

`parser3-apus-code` (ID `unhandled-exception.parser3-apus-code`) и переносимый
LSP-сервер `parser3-apus-lsp` живут в изолированном TypeScript-монорепозитории
`vscode.ext/` вне `parser3/`. Поэтому `vscode.ext/` не попадает в
upstream-патч и не запускает C++-сборку. Установку, возможности и каталог SQL
описывает [`vscode.ext/README.md`](vscode.ext/README.md), историю изменений —
[`vscode.ext/CHANGELOG.md`](vscode.ext/CHANGELOG.md), а локальную сборку,
фикстуры и CI — [`vscode.ext/DEVELOPMENT.md`](vscode.ext/DEVELOPMENT.md).

```sh
cd vscode.ext
npm ci
npm run check             # build + typecheck + verify bundle + Vitest + catalog и third-party notices drift-check
npm run test:integration  # Docker + xvfb + pinned VS Code
npm run test:all          # check + integration + упаковка и проверка VSIX
```

Перед PR выполните полный локальный прогон: `./apus test all` (если затронуты
`core`/`catalog`) и `cd vscode.ext && npm run test:all`. Селектор
`./apus test vscode` не добавляется.

## Скиллы для агентов

В репозитории есть устанавливаемые скиллы для агентов:

- [`skills/parser3-apus/SKILL.md`](skills/parser3-apus/SKILL.md) — язык
  Parser3 и отключаемый раздел `Apus-расширения` (`apus/*`, ошибки,
  secret hygiene, `lab/*`);
- [`skills/parser3-pf2/SKILL.md`](skills/parser3-pf2/SKILL.md) — специфика PF2:
  соглашения классов, миксины и ленивые модули, ORM, SQL, контроллеры,
  шаблоны и документация `##`.

Каталог, правила версионирования, подключение скиллов в проект parser3-apus
и режим «только ванильный Parser3» описаны
в [`skills/README.md`](skills/README.md). В проекте parser3-apus OpenCode находит
оба скилла автоматически через `.opencode/skills/`. В других проектах скиллы
ставятся глобально через `npx skills`:

```bash
npx skills add unhandled-exception/parser3-apus \
  --skill '*' \
  -g -a opencode
```

Для другого агента замените `opencode` в `-a` на его идентификатор. Для
Claude Code и Codex в репозитории есть плагин-манифесты
`.claude-plugin/plugin.json` и `.claude-plugin/marketplace.json`, которые
ставят оба скилла вместе.

## Документация

- `docs/plan/parser3-apus.md` — требования, API, формат P3C и порядок тикетов.
- `GLOSSARY.md` — доменные термины.
- `docs/adr/` — принятые решения (charset, AAD, HKDF, Argon2id, namespace `apus/`, camelCase публичных имён `apus/*`, тексты ошибок, гигиена секретов, уровни тестов, герметичная сборка, вендоринг OpenSSL и `gost-engine`, миграция legacy, релизы, версионирование расширения и скиллов).
- `docs/agents/release.md` — чек-лист выпуска релиза.
- `docs/agents/docs-style.md` — редакционная политика документации: скилл `ru-text`, принципы стиля, типографика, проверка текстов в `code-review` и правило двуязычных документов.
- `docs/crypto.md` — пользовательская документация по AES-GCM/CBC, ГОСТ Кузнечик-MGM, Argon2id, вендорному OpenSSL и `gostprov`, Windows и временному мосту `apus/legacy`.
- `docs/apus_operators.txt`, `docs/apus_operators.ru.txt` — справочник встроенных классов и методов форка в формате `operators` (включая временный `apus/legacy`); английская и русская версии.
- `docs/crypto-bench.md` — исторический прогон `cifra` vs OpenSSL, который привёл к переходу на OpenSSL, и методика OpenSSL-only бенчмарка.
- `docs/parser3-bench.md` — бенчмарк Parser3: методика, опции, ограничения и базовый отчёт.
- `docs/agents/upstream-patch.md` — что исключается из Apus-патча, как его собрать и как оформить самостоятельный патч для апстрима.
- `upstream-patches/README.md` — активный указатель самостоятельных патчей для `artlebedev/parser3` и история принятых или устаревших патчей с датами и ссылками на коммиты; описание активного патча лежит рядом в `upstream-patches/<name>.md` и `upstream-patches/<name>.textile` для Redmine.
- `vscode.ext/README.md` — пользовательская документация расширения Parser3 APUS для VS Code.
- `vscode.ext/CHANGELOG.md` — история изменений расширения и встроенного языкового сервера.
- `vscode.ext/DEVELOPMENT.md` — локальная сборка, фикстуры и CI монорепозитория расширения.

## CI

GitHub Actions: `changes` вычисляет области `core`/`harness`/`lint`/`skills`/
`vscode`/`catalog`/`windows` через `git diff --name-only`. Изменения
`.github/workflows/**` включают все области, docs-only не запускает тяжёлые
job'ы. Core-job'ы идут только при изменениях `core`: `unit-linux` (gcc + clang,
без Docker), `unit-macos` (macOS, `test_timer`), `linux/amd64` Docker,
`reference`, Windows `windows-msvc` / `windows-msys2` для crypto unit-тестов
(OpenSSL собирается из `lib_src/`). `harness-sh` (shell-тесты
`unit/sh/`) запускается при `core` или `harness`, `lint` (cppcheck, clang-tidy
и ASan/UBSan для Apus-кода) — при `core` или `lint`. Для `skills` запускается
`skills-check` (`unit/sh/t-skills-version.sh` и `unit/sh/t-project-skills.sh`,
без сборки Parser3), для `vscode` — `vscode-check` (`npm run check`) и
`vscode-integration` (Docker + `xvfb` + pinned VS Code), для `catalog` —
`catalog-drift`. Единственный required status check — всегда запускаемый
агрегатор `ci`: он падает при failed/cancelled job и считает skipped
успешным. CI запускается только на PR (`opened`, `synchronize`, `reopened`):
метки PR не перезапускают workflow, push в `apus-dev` не запускает CI
(PR-CI проверяет merge-коммит).

Полная Windows-сборка Parser3 вынесена в отдельный workflow
`.github/workflows/windows-full.yml` (`windows-full`), а не в always-on
часть. Workflow запускается по тегу `v*`, вручную (`workflow_dispatch`) и
на PR с Windows-спецификой: path-фильтр (`.sln`, `.vcproj`, `*.cmd`, `*.bat`,
`unit/build-msvc.cmd`, `tools/windows/`, сами workflow) или diff-скан по
`_WIN32`/`WIN32`/`_MSC_VER`/`__MINGW`. На обычных core-PR job пропускается;
в агрегаторе `ci` он учитывается как path-filtered (skipped — успех,
падение при запуске — красный PR). Локально основной цикл — `linux/arm64`
в Docker.

## Лицензии

- `parser3/` — GPLv2, см. `parser3/COPYING`.
- Bundled-библиотеки `gc`, `pcre2`, `libxml2`, `libxslt`, `glib`, `gmime`,
  `rabbitmq-c`, `hiredis`, а также OpenSSL (Apache-2.0), `gost-engine`
  (Apache-2.0) и `libprov` (CC0-1.0) лежат в `lib_src/` исходниками под
  своими лицензиями (см. `lib_src/README.md` и
  `lib_src/THIRD_PARTY_NOTICES.md`); бинарных артефактов в репозитории нет.
- `lab/` — MIT, см. `lab/LICENSE.md`; лицензия распространяется на все версии,
  включая прошлые. Сторонние компоненты и атрибуцию перечисляют
  `lab/THIRD_PARTY_NOTICES.md` и `lab/argparse/THIRD_PARTY_NOTICES.md`.
- `vscode.ext/` — MIT, см. `vscode.ext/LICENSE.md`; лицензия распространяется
  на все версии, включая ранее опубликованные `0.1.0`/`code-v0.1.0`.
  Уведомления о зависимостях, упакованных в расширение и сервер, лежат в
  `THIRD_PARTY_NOTICES.md` в `packages/extension` и `packages/server`.
- `skills/` — MIT, см. `skills/LICENSE.md`.
- `.opencode/skills/code-simplifier/` — сторонний скилл Anthropic под
  Apache-2.0, см. `.opencode/skills/code-simplifier/LICENSE`; источник и
  изменения перечислены в начале `SKILL.md`.
- Остальные наши файлы (`docker/`, `docs/`, `unit/`, `ref/`, `tools/`) —
  GPLv2, совместимо с Parser3; полный текст лежит в корневом `LICENSE.md`.
  GPL, ранее проставленный в `lab/` и `vscode.ext/`, был ошибкой; его
  исправили на MIT (ADR 0016).

## Релизы

Релизы Apus выходят только в исходниках (source-only): бинарников, архивов и
установщиков нет. Текущий релиз — `v0.6.0`.

### Checkout релиза по HTTPS

```sh
git clone --branch v0.6.0 https://github.com/unhandled-exception/parser3-apus.git
cd parser3-apus
```

### Checkout на сервер по SSH

Клонируйте весь репозиторий и переключитесь на тег релиза:

```sh
git clone git@github.com:unhandled-exception/parser3-apus.git
cd parser3-apus
git checkout v0.6.0
```

### Переключение на релизный тег

В уже склонированном репозитории:

```sh
git fetch --tags
git checkout v0.6.0
```

### Локальная сборка релиза

Production profile (Redis и AMQP; для AMQP нужен `cmake`):

```sh
./apus build --strip --with-amqp --with-redis
./apus version   # apus 3.5.2rc-apus-0.6.0
```

Без флагов получается минимальная сборка: `./apus build`.

## Версионирование

Версия форка хранится в `VERSION` в формате SemVer, тег релиза — `v<версия>`.
Строка версии собирается из `VERSION` и `parser3/configure.ac`, но не из git,
поэтому архив без `.git` даёт то же значение:

```sh
./apus version   # apus 3.5.2rc-apus-0.7.0-dev
```

- Тег `v<версия>` ставят на merge-коммит релизного PR с `VERSION = <версия>`.
  `master` — upstream-база, fork-коммиты туда не идут.
- Сразу после тега `VERSION` поднимают до следующей `-dev`-версии
  (например, `0.7.0-dev`), чтобы `apus-dev` не выдавал себя за выпущенный релиз.
- В версиях 0.x совместимость не гарантируется: ломающие изменения возможны в
  minor.
- Правила описаны в `docs/adr/0012-apus-releases.md`, чек-лист выпуска — в
  `docs/agents/release.md`.

## Авторы

Основные авторы Parser3:

- Константин Моршнев <moko@design.ru>
- Александр Петросян <paf@design.ru>

Apus:

- Олег Волчков <https://unhandled-exception.ru>

Отдельные компоненты и исторические атрибуции:

- Michael Zucchi <notzed@ximian.com> — base64
- Spencer W. Thomas — GIF

Полный список лежит в заголовках `Authors:` в исходниках `parser3/`.
