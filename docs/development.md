# Разработка Apus

Документ описывает технические детали репозитория: ветки и PR, сборку, синхронизацию с upstream, тесты, CI, версионирование и релизы. Команды скрипта `apus` для пользователя — в [`apus-script.md`](apus-script.md), правила документации — в [`agents/docs-style.md`](agents/docs-style.md).

## Содержание

- [Ветки и PR](#ветки-иpr)
- [Сборка](#сборка)
  - [Отчёт сборки](#отчёт-сборки)
  - [Windows (MSYS2/UCRT64)](#windows-msys2ucrt64)
  - [Docker](#docker)
  - [Проверка линковки и брендирования](#проверка-линковки-ибрендирования)
- [Синхронизация upstream](#синхронизация-upstream)
- [Тесты](#тесты)
- [Расширение VS Code и скиллы](#расширение-vs-code-искиллы)
- [CI](#ci)
- [Версионирование и релизы](#версионирование-ирелизы)
- [Самостоятельные upstream-патчи](#самостоятельные-upstream-патчи)

## Ветки и PR

Интеграционная ветка форка — `apus-dev`, default-ветка GitHub. `master` — pristine-база upstream: коммиты форка туда не попадают. Любое изменение файлов репозитория (кода, тестов, документации, CI, инфраструктуры и релизных bump-PR) идёт только через PR из ветки `feature/<iid>-<slug>`, созданной от актуальной `apus-dev`. Прямых push в `apus-dev` и `master` нет, исключений для «мелочей» и для владельца тоже нет. Синхронизация upstream идёт через PR без исключений.

На GitHub защищены обе ветки — `apus-dev` и `master`: изменения идут только через PR, force-push и удаление запрещены. Единственный required status check — агрегатор `ci` из `.github/workflows/ci.yml`; workflow запускает Linux и быстрые проверки по областям. Платформенная стадия в `.github/workflows/platforms.yml` (Windows и `unit-macos`; отмена `unit-macos` из-за нехватки раннеров не блокирует стадию) запускается один раз на финальном HEAD перед merge и остаётся процессным гейтом, а не required check. Обязательный approve в GitHub не включён: владелец — единственный ревьюер, а approval и порядок «сначала `code-simplifier`, потом `code-review`» остаются процессными требованиями из `AGENTS.md`. Упрощения `code-simplifier` коммитятся в текущую ветку PR; отдельный PR для них не открывается. Раунды `code-review` идут локально без push; ветка пушится один раз, когда кандидат готов.

После merge PR ветка удаляется сразу: remote-ветка удаляется автоматически (`delete_branch_on_merge`), локально — `tools/cleanup-branches.sh`. По умолчанию скрипт показывает кандидатов (dry-run), `--apply` удаляет локальные `feature/*` и `research/*`, влитые в `apus-dev`/`master` по ancestry или patch-id (squash-merge). Скрипт не трогает `apus-dev`, `master`, текущую ветку и ветки в других worktree, а в сеть не ходит. После удаления remote-веток очистите tracking-ссылки через `git fetch --prune origin`. Ветки `research/*` удаляются после merge отчёта в docs-PR или закрытия тикета как ненужного; ветки с идущей работой не удаляются.

Ветка `devel` переименована в `apus-dev` (#125), алиаса `devel` нет. В старом клоне переключите локальную ветку и tracking:

```sh
git fetch --prune
git branch -m devel apus-dev
git branch -u origin/apus-dev apus-dev
```

## Сборка

Команды и полный список опций `apus build` — в [`apus-script.md`](apus-script.md). Ниже — устройство сборки и детали, которые нужны при изменении harness.

В CI тот же набор задан явно в `.github/workflows/ci.yml` через `APUS_BUILD_OPTIONS`; Linux-прогон один — `linux-amd64`.

Исходники bundled-библиотек лежат в `lib_src/`, их проверяют по `lib_src/SHA256SUMS`; сеть при сборке не нужна. Библиотеки собираются в `lib/<name>/`, Parser3 — в копии `build/parser3/`, которая обновляется инкрементально, поэтому `parser3/` остаётся чистым. Результат сборки — `bin/parser3`, `bin/charsets/`, `bin/auto.p.dist` и управляемый сборкой `bin/lib/`: на Unix там лежат `libcrypto.so.3` (macOS — `libcrypto.3.dylib`) и `gostprov.so`/`gostprov.dylib`, а RPATH бинарника указывает на `$ORIGIN/lib` (macOS — `@loader_path/lib`). `--prefix` переносит весь `bin/` целиком; сборка заменяет `bin/parser3`, `bin/charsets/`, `bin/auto.p`/`bin/auto.p.dist` и `bin/lib/`, остальные файлы в `bin/` не трогает.

Ключи `buildall` (`--without-xml`, `--without-pcre2`, `--with-mailreceive`, `--with-amqp`, `--with-redis`, `--strip` и их `--with-system-*` варианты) работают как раньше, остальные опции уходят в `configure`. Ключи `--with-system-openssl` и `--with-openssl` удалены: OpenSSL вендорится и всегда собирается из `lib_src/`. `--with-apache` и `--direct-download` намеренно не поддерживаются — см. [`adr/0006-hermetic-apus-build.md`](adr/0006-hermetic-apus-build.md).

`--lto` включает LTO только для C++-кода Parser3; vendored-библиотеки остаются без LTO. Поддерживаются GCC и Clang на Linux и Apple Clang на macOS; `apus build` проверяет компиляцию и линковку и при отсутствии LTO или линкера падает с явной ошибкой. Флаг входит в production profile и отражается в `build:`, `--print-config`, `build/config-flags` и `build/receipt.txt`; при сборке с `--lto` в строку версии (`parser3 -h`, `$env:PARSER_VERSION`) добавляется токен `lto` перед `openssl/<ver>` (`configure` получает `APUS_LTO=1`), без флага токена нет. Size gate сравнивает сборку только с baseline с тем же `build:`. Сравнение вариантов: `./tools/bench-parser3.sh --variant "o2:-O2" --variant "o2-lto:-O2;--lto"`.

На Linux `apus build` всегда добавляет hardening flags — независимо от профиля и без отдельной опции:

- `-D_FORTIFY_SOURCE=3` (при отказе пробника — откат на `=2`) — проверка размеров буферов в вызовах glibc (`memcpy`, `sprintf`, `syslog`, …);
- `-fstack-protector-strong` — защитный маркер (canary) на стеке в функциях с локальными буферами;
- `-Wl,-z,relro,-z,now` — полный RELRO: GOT становится read-only после связывания.

На macOS добавляется только `-fstack-protector-strong`: остальное включают SDK и libc++ по умолчанию, а ld64 не понимает `-z`. Vendored-библиотеки не усиливаются. `_GLIBCXX_ASSERTIONS` не включён (окончательно, ADR 0018): ловушка upstream `pa_memory.h` намеренная, а криптоадаптеры форка сознательно используют `std::string` со стандартным аллокатором (ADR 0013); форк не применяет локальный `PA_CHECK_REGULAR_ALLOC_UNAVAILABLE` и не переводит криптоадаптеры, политику `apus_crypto_policy` и криптоядро на `String`/`gc_allocator<char>` (#644, #662). Выбранный набор печатается в выводе сборки и пишется в `build/receipt.txt` строкой `hardening:`. Подробности, замеры и обоснование — в [ADR 0018](adr/0018-hardening-flags.md) и [`research/366-hardening-flags.md`](research/366-hardening-flags.md).

`cmake` нужен всегда: им собирается `gost-engine` (и `rabbitmq-c` при `--with-amqp`). Для ручного запуска скопируйте `bin/auto.p.dist` в `bin/auto.p` или передайте свой `-f config`.

### Отчёт сборки

После сборки `apus build` пишет `build/receipt.txt`. Файл фиксирует версию (`version`), канонические флаги сборки (`build`), версии вендорных `openssl` и `gost-engine`, флаги `lto` (если включён), сводку `hardening`, число задач `jobs`, `prefix`, `uname`, первую строку версии компилятора `cc` и список `sources` из `lib_src/SHA256SUMS`. Строка `build:` совпадает с выводом `apus build --print-config` и используется в `docker/baseline*.txt`. Вендорные библиотеки собираются из `lib_src/`, их архивы сверяются по `SHA256SUMS`; состав и версии библиотек закреплены в `lib_src/README.md` и `lib_src/THIRD_PARTY_NOTICES.md`.

### Windows (MSYS2/UCRT64)

Полная сборка Parser3/Apus под Windows идёт в MSYS2 в окружении `UCRT64`:

```sh
pacman -S --needed base-devel mingw-w64-ucrt-x86_64-gcc perl \
  mingw-w64-ucrt-x86_64-pkgconf mingw-w64-ucrt-x86_64-pcre2 mingw-w64-ucrt-x86_64-libxml2 \
  mingw-w64-ucrt-x86_64-libxslt mingw-w64-ucrt-x86_64-hiredis mingw-w64-ucrt-x86_64-cmake \
  diffutils
./tools/windows/build.sh
```

Скрипт собирает Boehm GC, rabbitmq-c, OpenSSL 3.5 и `gost-engine` из `lib_src/` (пакетов `mingw-w64-ucrt-x86_64-gc` и `mingw-w64-ucrt-x86_64-rabbitmq-c` в репозитории UCRT64 нет), берёт PCRE2, libxml2/libxslt и hiredis из `/ucrt64` и собирает Parser3 в копии `build/windows/parser3`. Перед `configure` скрипт вызывает `tools/windows/adapt-mingw.sh`, который применяет MinGW-адаптацию только к этой копии и проверяет каждый ожидаемый шаблон; отслеживаемый `parser3/` остаётся чистым, кроме тестовых `run_tests.cmd` и `cat-windows.sh` (ADR 0019). Бинарник — `build/windows/parser3/src/targets/cgi/parser3.exe`; рядом с ним лежат `libcrypto-3-x64.dll` и `gostprov.dll`, а в строке версии обязательны токены `openssl/<ver>` и `gost-engine/<ver>`. Safe mode отключён, как в MSVC-сборке: у Windows нет POSIX-владельцев файлов. Legacy-проекты VS2008 (`parser3.sln`, `.vcproj`) не используются.

Флаг `--lto` включает LTO только для C++-кода Parser3 той же пробой компиляции, линковки и запуска, что и `apus build` (общий `tools/apus/lto.sh`): GCC получает `-flto=auto -fno-fat-lto-objects`, Clang — `-flto`, те же флаги уходят в линковку; вендорные библиотеки остаются без LTO. Флаг `--stage DIR` после сборки раскладывает входные файлы для `apus dist`: `parser3.exe`, вендорные `libcrypto` и `gostprov`, несистемные runtime-DLL из `/ucrt64/bin` (включая транзитивные зависимости), `charsets/` и `auto.p.dist`; release workflow вызывает `tools/windows/build.sh --lto --stage build/release-input`, затем `./apus dist --strip` очищает бинарник и DLL при упаковке.

Тесты запускает `parser3/tests/run_tests.cmd` из MSYS2-оболочки:

```sh
cd parser3/tests
DIFF_DIR="$(cygpath -w /usr/bin)" cmd //c run_tests.cmd
```

Скрипт ищет `parser3.exe` в `build/windows/parser3/src/targets/cgi`, а `diff.exe -b` — в `PATH` или в `DIFF_DIR`; переменные `PARSER_DIR`, `PARSER_EXECUTABLE`, `DIFF_DIR`, `DIFF_EXECUTABLE` и `PARSER_CONFIG` можно переопределить. Известные Windows-отличия перечисляет `docker/known-failures-windows.txt` (системный libxml2/libxslt, часовые пояса и исторический DST в CRT, `$status` и `$response:timeout`, поведение `file::exec` в MSYS2); строгую проверку после `run_tests.cmd` выполняет `KNOWN_FAILURES="$PWD/docker/known-failures-windows.txt" sh docker/check-tests.sh` из корня репозитория. Тесты ждут часовой пояс GMT+3.

### Docker

Docker-стенд запускает тот же `apus build` под linux/arm64; профиль тоже задают явно:

```sh
APUS_BUILD_OPTIONS='--strip --lto --with-amqp --with-redis' ./docker/build.sh
```

`--jobs N` работает для bundled-библиотек (включая `rabbitmq-c` через `cmake --parallel`); сам Parser3 собирается последовательно.

Локальные зеркала apt/Docker Hub подключаются опционально, см. [`../docker/README.md`](../docker/README.md). CI использует официальные дефолты.

### Проверка линковки и брендирования

После установки `apus build` проверяет через `otool -L`/`ldd` (где они есть в системе), что bundled-библиотеки слинкованы статически, а `libcrypto` загружается из `bin/lib`, а не из системы. Если контракт нарушен, сборка падает (`tools/apus/check-links.sh`). На Linux `tools/apus/check-openssl-abi.sh` дополнительно сверяет, что вендорная `libcrypto.so.3` экспортирует все OpenSSL-символы, которых требует системная `libssl.so.3`; проверка входит в CI и Docker-сборку, а Linux-вариант release smoke загружает системный `libcurl` с OpenSSL через `^curl:version[]`.

Нативная сборка по умолчанию брендирована как Apus; upstream-версию собирает `PARSER_VERSION_FORK=0 ./apus build`. В Docker и CI по умолчанию собирается upstream-версия; fork-версию включает `PARSER_VERSION_FORK=1 ./docker/build.sh` (`3.5.2rc-apus-0.8.0-dev`).

## Синхронизация upstream

`master` — pristine upstream. Тег `parser3-base` служит базой для будущего upstream-патча (в него попадает только `parser3/`).

Синхронизация идёт через PR из отдельной feature-ветки от `apus-dev`:

```sh
git switch -c feature/<iid>-sync-upstream apus-dev
tools/sync-upstream.sh
```

Скрипт требует чистое рабочее дерево, делает `git fetch upstream`, выставляет repo-local `merge.directoryRenames=true` и выполняет `git merge --no-ff --no-commit upstream/master` в текущую feature-ветку: upstream-файлы попадают в `parser3/`, конфликты rename/delete остаются явными. Скрипт отказывается работать в `apus-dev`, `master` и не-feature-ветках. Скрипт **не** коммитит и **не** пушит: результат проверьте, закоммитьте, запушьте feature-ветку и откройте PR в `apus-dev`. `parser3/ChangeLog` и `parser3/operators.*` остаются файлами upstream: история форка ведётся в `CHANGELOG.md`. Справочник классов форка лежит в `docs/apus_operators.*`, а уточнения, закрытые наборы опций и добавления для встроенных классов — в `docs/operators_additions.*`.

После staged merge и разрешения конфликтов просмотрите изменения upstream и расхождения форка по чек-листу [`agents/upstream-sync.md`](agents/upstream-sync.md). Выводы зафиксируйте в PR синхронизации.

Скрипт читает переменные: `UPSTREAM_REMOTE` (default `upstream`), `UPSTREAM_BRANCH` (default `master`) и `SYNC_TARGET` (default `apus-dev` — интеграционная ветка, куда прямой merge запрещён).

## Тесты

Команды и селекторы `apus test` — в [`apus-script.md`](apus-script.md). Устройство и дополнительные детали:

```sh
APUS_BUILD_OPTIONS='--strip --lto --with-amqp --with-redis' ./docker/build.sh
APUS_BUILD_OPTIONS='--strip --lto --with-amqp --with-redis' ./docker/baseline.sh
```

- Golden-тесты Parser3 лежат в `parser3/tests`; известные падения окружения перечислены в `docker/known-failures-*.txt` (для macOS arm64 — `docker/known-failures-arm64.txt`).
- C/C++ unit-тесты (`unit/`) собираются напрямую, без полной сборки Parser: `unit/test.h` — мини-фреймворк, `unit/config/pa_config_auto.h` — тестовый конфиг для POSIX и MSVC. Локально запускайте `make -C unit test` (или `./apus test unit`) и `make -C unit check-sanitize` (или `./apus test sanitize`, ASan+UBSan); TSan-прогон для кэшей и ленивой инициализации — `make -C unit check-tsan` (локально, не в CI). Python/Go reference implementations проверяет отдельный CI job `reference`.
- Тяжёлый профиль Argon2id `m=2` ГиБ в `unit/test_argon2.C` запускается только при `APUS_TEST_ARGON2_HEAVY=1`; обычный `make -C unit test` проверяет быстрые профили и парсинг/валидацию тяжёлого шаблона.
- Скрипт `unit/sh/t-unit-lists.sh` сверяет списки тестов в `unit/Makefile`, `unit/build-msvc.cmd` и `tools/lint-apus.sh`.
- Coverage-отчёты: `unit/build-coverage/gcov.txt` и `*.gcov`; для адаптера — `build/parser3/src/classes/apus_crypto.C.gcov`. Цифры покрытия зависят от компилятора и платформы, сравнивать их между собой нельзя. Для отчёта `--html` нужен `gcovr`.
- Команда `PLATFORM=linux/arm64 LINT_APUS=1 ./docker/build.sh` после сборки дополнительно запускает clang-tidy по `apus_*.C`, включая `apus_crypto.C` и `apus_legacy.C` (нужен compile DB); в CI то же делает job `linux/amd64`.
- Crypto golden: `parser3/tests/apus-NNN-crypto-*.html`.
- `./tools/bench-crypto.sh` собирает и запускает OpenSSL-only бенчмарк `apus/crypto` (информационно, без порогов). Исторический сравнительный замер `cifra` vs OpenSSL и методика описаны в [`crypto-bench.md`](crypto-bench.md).
- `./tools/bench-parser3.sh` собирает и сравнивает варианты Parser3 по времени компиляции/выполнения, CPU, wall-clock, памяти и размеру бинарника (информационно, без порогов). Методика, опции и базовый отчёт описаны в [`parser3-bench.md`](parser3-bench.md).
- `./tools/diff-parser3.py` прогоняет детерминированный синтетический корпус через два бинарника `parser3` (`base` и `current`), сравнивает stdout/stderr/код возврата и taint-пробы, проверяет вывод security-oracle и сохраняет минимальные репро при расхождениях. Это обязательный локальный шаг перед приёмкой оптимизационного среза; в CI harness не входит. Запуск, опции и формат результата описаны в [`parser3-diff.md`](parser3-diff.md).
- Контроль размера: дельта к baseline ≤100 KiB. Для production profile по одному набору baseline на платформу: `docker/baseline.txt` (arm64) и `docker/baseline-x86_64.txt` (amd64).

## Расширение VS Code и скиллы

Расширение VS Code и LSP-сервер живут в `vscode.ext/` и описаны в [`../vscode.ext/README.md`](../vscode.ext/README.md); локальная сборка, фикстуры и CI — в [`../vscode.ext/DEVELOPMENT.md`](../vscode.ext/DEVELOPMENT.md).

```sh
cd vscode.ext
npm ci
npm run check             # build + typecheck + verify bundle + Vitest + catalog и third-party notices drift-check
npm run test:integration  # Docker + xvfb + pinned VS Code
npm run test:all          # check + integration + упаковка и проверка VSIX
```

Скиллы для агентов лежат в `skills/`; установка, версионирование и источники истины описаны в [`../skills/README.md`](../skills/README.md). Тесты скиллов: `sh unit/sh/t-skills-version.sh && sh unit/sh/t-project-skills.sh`.

Перед финальным push выполните локальный набор проверок для затронутых областей: для `core` — `./apus test unit` и `PLATFORM=linux/arm64 LINT_APUS=1 ./docker/build.sh` (если Docker запущен; его отсутствие не блокирует push), для `vscode.ext/` — `cd vscode.ext && npm run test:all`, для `catalog` — `cd vscode.ext && npm ci && npm run build -w @parser3-apus/catalog && npm run catalog:drift`. Промежуточные раунды ревью идут локально без push, поэтому полный локальный прогон нужен один раз на финальном кандидате; `ru-check` обязателен в `code-review`.

## CI

GitHub Actions: `changes` в `.github/workflows/ci.yml` вычисляет области `core`/`harness`/`lint`/`skills`/`vscode`/`catalog` через `git diff --name-only`. Изменения `.github/workflows/**` включают области `core`, `harness`, `lint`, `skills`, `vscode` и `catalog`. Правки только в `docs/` и README не включают тяжёлые области; изменения `parser3/`, `lib_src/`, `docker/`, `tools/apus/`, `unit/` (кроме `unit/sh/`), `ref/`, `apus` и `VERSION` включают `core` и запускают тяжёлые job’ы. Core-job’ы идут только при изменениях `core`: `unit-linux` (gcc + clang, без Docker), `linux/amd64` Docker, `reference`, `lint` (cppcheck и clang-tidy; ASan/UBSan для Apus-кода — только при `core`). `harness-sh` (shell-тесты `unit/sh/`) запускается при `core` или `harness`. Для `skills` запускается `skills-check` (`unit/sh/t-skills-version.sh` и `unit/sh/t-project-skills.sh`, без сборки Parser3), для `vscode` — `vscode-check` (`npm run check`) и `vscode-integration` (Docker + `xvfb` + pinned VS Code), для `catalog` — `catalog-drift`. Единственный required status check — всегда запускаемый агрегатор `ci`: он падает при failed/cancelled job и считает skipped успешным. CI запускается только на PR (`opened`, `synchronize`, `reopened`): метки PR не перезапускают workflow, push в `apus-dev` не запускает CI (PR-CI проверяет merge-коммит).

В `linux-amd64` образ собирается через buildx с кэшем слоёв GitHub Actions (`DOCKER_BUILD_CACHE=gha`), а собранные вендорные библиотеки кэшируются через `actions/cache`: каталог `.cache/linux-amd64-lib` монтируется в контейнер как `/work/lib` (`WORK_LIB_DIR`), ключ включает `lib_src/**`, `tools/apus/**`, `docker/Dockerfile`, `docker/build.sh`, `docker/run-container.sh`, `docker/run-in-container.sh` и хеш флагов `APUS_BUILD_OPTIONS`. При промахе кэша библиотеки собираются заново; кэш сохраняется только после успешного прогона job’а.

Платформенная стадия — отдельный workflow `.github/workflows/platforms.yml` с триггером `workflow_dispatch`: его job `changes` сравнивает HEAD с default-веткой (`apus-dev`) и вычисляет области `core` и `windows`. При `core` запускаются `unit-macos` (macOS, `test_timer`) и Windows crypto unit-тесты `windows-msvc` и `windows-msys2` (OpenSSL собирается из `lib_src/`), при `windows` — полная Windows-сборка `windows-full`. Если GitHub отменил `unit-macos` из-за нехватки macOS-раннеров (job не стартовал), агрегатор печатает предупреждение и не считает это блокером; `failure` реальных тестов по-прежнему блокирует стадию. Агрегатор `platforms` падает при failed/cancelled job (кроме отмены `unit-macos` из-за нехватки macOS-раннеров) и считает skipped успешным. Стадию запускают один раз на финальном HEAD перед merge: `gh workflow run platforms.yml --ref feature/<iid>-<slug>`; Linux-прогон при этом повторно не запускается, а промежуточные push не запускают платформенные job’ы. Windows-область включают Windows-пути из path-фильтра (`.sln`, `.vcproj`, `*.cmd`, `*.bat`, `unit/build-msvc.cmd`, `tools/windows/`, `docker/known-failures-windows.txt`, `.gitattributes`, workflow `platforms.yml` и `windows-full.yml`) и diff-скан по `_WIN32`/`WIN32`/`_MSC_VER`/`__MINGW`; правка `ci.yml` без Windows-путей `windows-full` не запускает.

Полная Windows-сборка Parser3 лежит в отдельном workflow `.github/workflows/windows-full.yml` (`windows-full`): он вызывается из `platforms.yml` при Windows-путях, запускается по тегу `v*` и вручную через `workflow_dispatch`. В агрегаторе `platforms` он учитывается как path-filtered (skipped — успех, падение при запуске — красный PR). Локально основной цикл — `linux/arm64` в Docker.

Релизные архивы собирает отдельный workflow `.github/workflows/apus-release.yml`: он запускается по `push` тега `v*` и вручную через `workflow_dispatch`. Он не входит в PR CI: по тегу два параллельных job’а собирают архивы для `linux-x86_64` (Docker, `debian:bookworm-slim`) и `windows-ucrt64-x86_64` (MSYS2/UCRT64), прогоняют тесты и smoke-проверку распакованных архивов, затем job `checksums` формирует `SHA256SUMS`. По тегу `v*` job `publish` создаёт GitHub Release с двумя архивами и `SHA256SUMS`; на `workflow_dispatch` публикация не выполняется. Сборка `macos-arm64` (нативный `macos-latest`, `MACOSX_DEPLOYMENT_TARGET=13.0`) временно исключена из релиза и пайплайнов; возврат macOS в релиз — отдельным PR по решению владельца; перед каждым релизом владелец решает, пытаться ли выпускать macOS. Если macOS включена в релиз, её сборка не блокирует релиз Linux и Windows. Подробности — в [`agents/release.md`](agents/release.md) и [ADR 0022](adr/0022-apus-release-artifacts.md).

Правки только документации не требуют полных CI-проверок; локальный набор проверок описан в [`agents/docs-style.md`](agents/docs-style.md), раздел «Проверки правок документации».

## Версионирование и релизы

Релизы Apus включают готовые архивы для `linux-x86_64` и
`windows-ucrt64-x86_64`; релизная публикация для macOS arm64 временно
приостановлена. Перед каждым релизом спросить владельца, пытаться ли выпускать
версию для macOS; без явного решения macOS в релиз не входит, а невозможность
сборки macOS не блокирует релиз Linux и Windows; установка — скачать архив,
распаковать и запустить `parser3`. Сборка из исходников остаётся документированной альтернативой.
Правила и обоснование описаны в [ADR 0022](adr/0022-apus-release-artifacts.md)
(ADR 0012 сохранён как superseded), чек-лист выпуска лежит в [`agents/release.md`](agents/release.md).
Merge, тег и GitHub Release выполняются только по явной команде владельца.

Локальная упаковка готового `bin/` — `./apus dist`; тот же скрипт
`tools/apus/dist.sh` вызывает release workflow. Имя архива —
`apus-<X.Y.Z>-<platform>.<ext>`, версия берётся из `VERSION` как SemVer, а не
из полной строки версии. Внутри — один верхний каталог
`apus-<X.Y.Z>-<platform>/` с бинарником, `charsets/`, `auto.p.dist`,
runtime-библиотеками, `LICENSE.md` и `THIRD_PARTY_NOTICES.md`; исходники,
`lab/`, документация и тесты не входят.

Linux-архив требует glibc ≥ 2.34 и GLIBCXX ≥ 3.4.21:
минимумы сняты `readelf --version-info` с собранного архива. Архив собран на
Debian 12; проверка на российских дистрибутивах и формулировки о поддержке
ведутся в #605, «поддерживается» пишется только для проверенных ОС.
Сборка macOS для архива рассчитана на macOS 13+ (arm64), Windows-архив — на Windows 10+
x86_64 с UCRT в составе ОС.
Smoke-проверка распакованного архива проверяет `parser3 -h` с ожидаемой строкой
версии, минимальный скрипт Parser3, `charsets/` и загрузку вендорных
`libcrypto` и `gostprov` (`tools/apus/dist-smoke.sh`).

Версия форка хранится в `VERSION` в формате SemVer, тег релиза — `v<версия>`. Строка версии собирается из `VERSION` и `parser3/configure.ac`, но не из git, поэтому архив без `.git` даёт то же значение:

```sh
./apus version   # apus <base>-apus-<версия>
```

- Тег `v<версия>` ставят на merge-коммит релизного PR с `VERSION = <версия>`. `master` — upstream-база, fork-коммиты туда не идут.
- Сразу после тега `VERSION` поднимают до следующей `-dev`-версии (например, `0.8.0-dev`), чтобы `apus-dev` не выдавал себя за выпущенный релиз.
- В версиях 0.x совместимость не гарантируется: ломающие изменения возможны в minor.
- Команды установки и обновления релиза из исходников в README (`git clone --branch vX.Y.Z`, `git checkout vX.Y.Z`) обновляет релизный PR; установка из архива и обновление существующего чекаута описаны в README.

### Процедура выпуска

Полный чек-лист — в [`agents/release.md`](agents/release.md); ниже — порядок действий.

1. Релизный PR из `feature/<iid>-release-<X.Y.Z>` в `apus-dev`: `VERSION` = `X.Y.Z`, секция `[X.Y.Z] - <дата>` и ссылки сравнения в `CHANGELOG.md` (`[Не выпущено]` создаёт первый после релиза PR с изменением), тег `vX.Y.Z` в блоках сборки из исходников и обновления релиза README, `vscode.ext/packages/catalog/src/builtin-meta.json` генератором каталога (`cd vscode.ext && npm ci && npm run build -w @parser3-apus/catalog && npm run catalog:generate`), строка тикета в `docs/plan/parser3-apus.md`. До merge проверяют `./apus version` = `<base>-apus-X.Y.Z`, `./apus test`, `unit/sh/t-release.sh`, `code-review` и CI PR.
2. После merge ставят annotated-тег `vX.Y.Z` на merge-коммит и пушат его. Тег запускает workflow `apus-release`: он собирает и проверяет архивы Linux и Windows, после успеха всех собираемых платформ создаёт GitHub Release с release notes из `CHANGELOG.md`, блоком «Установка» и ассетами (два архива и `SHA256SUMS`); macOS включается в релиз только по решению владельца, а её сборка не блокирует релиз. `windows-full` также запускается по тегу как независимая проверка Windows. Дождитесь зелёного `apus-release` и появления Release.
3. Проверочная сборка без публикации запускается через `workflow_dispatch` workflow `apus-release`; Release при этом не создаётся.
4. Отдельный bump-PR поднимает `VERSION` до следующей `-dev`-версии по SemVer, обновляет примеры текущей dev-версии в `docs/development.md`, `docs/apus-script.md` и `docker/README.md`, `vscode.ext/packages/catalog/src/builtin-meta.json` генератором каталога (`cd vscode.ext && npm ci && npm run build -w @parser3-apus/catalog && npm run catalog:generate`), помечает строку релиза в `docs/plan` как `done` и закрывает issue релиза. Релизные примеры с тегом не трогают.

## Самостоятельные upstream-патчи

Небольшие независимые исправления для pristine upstream живут в `upstream-patches/` и не входят в Apus-патч. Активный указатель, история и правила оформления — в [`../upstream-patches/README.md`](../upstream-patches/README.md) и [`agents/upstream-patch.md`](agents/upstream-patch.md).
