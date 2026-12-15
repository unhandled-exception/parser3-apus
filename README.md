# Apus

**Apus** — экспериментальный форк [Parser3](https://www.parser.ru/), расширяет
стандартную библиотеку языка новыми классами.
Первый класс — `apus/crypto`:
AES-128/192/256 (GCM/CBC), P3C-конверт, HKDF-SHA256, генерация секретов и паролей.

Upstream — [репозиторий Parser3 на GitHub](https://github.com/artlebedev/parser3).
Apus развивается как совместимый форк: основан на актуальных head-версиях
upstream `master` на момент синхронизации и не меняет API существующих
классов Parser3. Новые публичные классы живут в namespace `apus/`, чтобы не
пересекаться с upstream.

Код Parser3 лежит в `parser3/`; всё остальное в корне — наш слой: сборка,
документация, тесты и reference implementations. В патч для
`artlebedev/parser3` попадает только `parser3/`.

## Совместимость

- Существующие публичные классы Parser3 сохраняют API. Поведение не меняется,
  кроме добавленной поддержки macOS `response-timeout` и появления нового
  класса в `$CLASSES`/reflection.
- Новые классы Apus живут в namespace `apus/`: `apus/crypto`, будущие
  `apus/jwt` и другие.
- Wire-формат P3C и HKDF info strings стабильны; уже созданные конверты
  читаются новыми версиями.
- Изменения в upstream-коде — только инфраструктурные и платформенные:
  регистрация класса, сборка, добавление `random_secure`, macOS
  `response-timeout`.
- Синхронизация с upstream — через `tools/sync-upstream.sh`, без переписывания
  upstream-классов.

## Что Apus меняет в Parser3

- добавляет класс `apus/crypto` (AES-GCM/CBC, `aes-genkey`);
- добавляет namespace `apus/` для будущих классов;
- добавляет P3C как внутренний at-rest формат;
- точечно трогает core: регистрация класса, Makefile/configure,
  добавление `random_secure`, macOS timer;
- не меняет API существующих публичных классов.

## Статус

**Apus 0.2.0** — текущий релиз, экспериментальный. База upstream — `3.5.2rc`;
AES-GCM, AES-CBC, `aes-genkey`, `genpassword` и `argon2id-crypt` работают,
временный `apus/legacy` восстановлен для миграции старых данных. Формат
конверта P3C проверяется независимыми реализациями на Python/Go. Код не
аудирован, в production не использовать.

- Публикуются только исходники по тегу: бинарников нет, установка — сборка из
  checkout тега (см. «Релизы»).
- Платформы: Linux — CI `linux/amd64` (cifra и OpenSSL) и Docker-стенд
  `linux/arm64`; macOS — нативная сборка вручную; Windows — только unit-тесты
  crypto core (`unit/build-msvc.cmd`, cifra и opt-in OpenSSL), полная сборка —
  T28.
- `0.2.0` не включает upstream-патч (T7): он остаётся отдельной задачей.
- `apus/legacy` устарел и удаляется только по явному решению владельца после
  миграции данных.

## Что сделано

- Инфраструктура: Docker-стенд `linux/arm64`, GitHub Actions `linux/amd64`,
  baseline, known-failures, контроль размера.
- Герметичная сборка `apus build`: вендорные источники в `lib_src/`,
  библиотеки в `lib/`, результат в `bin/`; `parser3/` остаётся чистым.
- Production profile `--strip --with-amqp --with-redis` и fork-версионирование.
- Документация: `GLOSSARY.md`, ADR, план, PR-шаблон, обязательный PR и code-review.
- Upstream-код вынесен в `parser3/`; тег `parser3-base` — база для патча.
- Класс `apus/crypto`: AES-GCM, AES-CBC и `aes-genkey` с P3C/HKDF готовы;
  документация — [`docs/crypto.md`](docs/crypto.md).
- Crypto backend: по умолчанию герметичная vendored `cifra`; opt-in
  `--with-system-openssl` собирает ядро через системный OpenSSL ≥ 3.0
  (динамическая `libcrypto`), `cifra` в этом режиме не используется.

## Дизайн-решения

- P3C — самодостаточный конверт: алгоритм, ключевые параметры, IV, tag,
  dtype и payload charset; снаружи base64.
- `secret` — текст, ключи выводятся HKDF-SHA256; IV/nonce всегда случайный
  и хранится в конверте.
- Пользовательского AAD нет: AAD — служебный заголовок; ciphertext и tag также аутентифицируются.
- Кодировка открытого текста хранится в конверте (default UTF-8).
- Расшифрованный текст помечается tainted, как `^string:base64`.
- Подробности и альтернативы — в `docs/plan` и `docs/adr/`.

## Раскладка

```
parser3/        upstream Parser3 (единственное, что уходит в upstream-патч)
apus            входная точка: `apus build`, `apus test`, `apus --version`
tools/          генерация тест-векторов, линтер, синхронизация upstream
tools/apus/     команды `apus build`/`apus test` и их помощники
lib_src/        вендорные архивы библиотек + SHA256SUMS (в git)
lib/            собранные библиотеки (gitignore)
build/          распаковка, копия parser3, staging, receipt (gitignore)
bin/            результат сборки: parser3, charsets, auto.p.dist (gitignore)
docker/         сборка и тесты в Docker, baseline, known-failures
unit/           C/C++ unit-тесты и shell-тесты harness
ref/            reference implementations Python/Go (T21)
docs/           план, ADR, внутренние документы, docs/crypto.md
.github/        GitHub Actions и PR-шаблон
VERSION         fork-версия (0.3.0-dev)
CHANGELOG.md    история изменений форка
GLOSSARY.md     доменные термины
LICENSE.md      GPLv2 для нашего слоя
```

## Ветки и PR

Интеграционная ветка форка — `apus-dev` (default-ветка GitHub); `master` —
pristine-база upstream, коммиты форка туда не попадают. Любое изменение
файлов репозитория — кода, тестов, документации, CI, инфраструктуры и
релизных bump-PR — идёт только через PR из ветки `feature/<iid>-<slug>`,
созданной от актуальной `apus-dev`; прямых push в `apus-dev` и `master` нет,
исключений для «мелочей» и для владельца нет. Синхронизация upstream тоже
идёт через PR, без исключения.

На GitHub обе ветки, `apus-dev` и `master`, защищены: изменения только через
PR, force-push и удаление запрещены, все job'ы из
`.github/workflows/ci.yml` обязательны. Обязательный approve в GitHub не
включён — владелец единственный ревьюер; approval и `code-review` остаются
процессными требованиями из `AGENTS.md`.

Ветка `devel` переименована в `apus-dev` (#125), алиаса `devel` нет. В старом
клоне переключите локальную ветку и tracking:

```sh
git fetch --prune
git branch -m devel apus-dev
git branch -u origin/apus-dev apus-dev
```

## Сборка

Профиля по умолчанию нет: `./apus build` без флагов — обычная несжатая сборка
без AMQP, Redis и mail. Production profile (как на проде) задаётся явно:

```sh
./apus build --strip --with-amqp --with-redis
./apus build --help   # все ключи, паритет с parser3/buildall
```

Сборка с системным OpenSSL (opt-in, OpenSSL ≥ 3.0; на Debian/Ubuntu нужен
`libssl-dev`; `pkg-config` используется для поиска flags, если установлен):

```sh
./apus build --strip --with-amqp --with-redis --with-system-openssl
```

Production profile (`--strip --with-amqp --with-redis`) при этом не меняется:
`--with-system-openssl` добавляется явно. По умолчанию используется вендорная
`cifra` — герметичная сборка из `parser3/src/lib/cifra`. В OpenSSL-режиме `cifra` не
компилируется и не линкуется, бинарник динамически зависит от системной
`libcrypto` (в Windows unit-сборках — от `libcrypto-<major>-x64.dll`), а в строке версии
появляется токен `openssl`. Флаг `--with-openssl` не поддерживается. Удаление
`cifra` — отдельное будущее решение (T69), не часть этого режима. Подробности —
[`docs/crypto.md`](docs/crypto.md) и
[ADR 0014](docs/adr/0014-system-openssl-crypto-backend.md).

В CI тот же набор задан явно в `.github/workflows/ci.yml` через
`APUS_BUILD_OPTIONS`; для OpenSSL-профиля добавлен отдельный job
`linux-amd64-openssl`.

Источники bundled-библиотек лежат в `lib_src/` и проверяются по
`lib_src/SHA256SUMS`: сеть при сборке не нужна. Библиотеки собираются в
`lib/<name>/`, Parser3 — в копии `build/parser3/`, которая обновляется
инкрементально, поэтому `parser3/` остаётся чистым. Результат — `bin/parser3`,
`bin/charsets/` и `bin/auto.p.dist`.

Ключи `buildall` (`--without-xml`, `--without-pcre2`, `--with-mailreceive`,
`--with-amqp`, `--with-redis`, `--strip` и их `--with-system-*` варианты)
работают как раньше; остальные опции уходят в `configure`. Дополнительно
`apus build` поддерживает `--with-system-openssl` (см. выше); `--with-openssl`
отвергается. `--with-apache` и `--direct-download` намеренно не поддерживаются —
см. `docs/adr/0006-hermetic-apus-build.md`.

Для AMQP нужен `cmake`; для ручного запуска скопируйте `bin/auto.p.dist` в
`bin/auto.p` или передайте свой `-f config`.

После установки `apus build` проверяет через `otool -L`/`ldd` (где они есть в
системе), что bundled-библиотеки слинкованы статически, и падает, если бинарник
подтянул системную копию (`tools/apus/check-links.sh`).

Docker-стенд (тот же `apus build`, linux/arm64); профиль тоже задаётся явно:

```sh
APUS_BUILD_OPTIONS='--strip --with-amqp --with-redis' ./docker/build.sh
```

Параллельность: `--jobs N` применяется к bundled-библиотекам (включая
`rabbitmq-c` через `cmake --parallel`); сам Parser3 собирается последовательно.

Нативная сборка по умолчанию брендирована как Apus; upstream-версию даёт
`PARSER_VERSION_FORK=0 ./apus build`. В Docker/CI наоборот: по умолчанию
upstream-версия, fork-версия включается `PARSER_VERSION_FORK=1 ./docker/build.sh`
(`3.5.2rc-apus-0.3.0-dev`).

Локальные зеркала apt/Docker Hub — опционально, см. `docker/README.md`.
CI использует официальные дефолты.

## Синхронизация upstream

Синхронизация идёт через PR из отдельной feature-ветки от `apus-dev`:

```sh
git switch -c feature/<iid>-upstream-sync apus-dev
tools/sync-upstream.sh
```

Требует чистое рабочее дерево. Делает `git fetch upstream`, выставляет
repo-local `merge.directoryRenames=true` и выполняет
`git merge --no-ff --no-commit upstream/master` в текущую feature-ветку:
upstream-файлы попадают в `parser3/`, конфликты rename/delete остаются явными.
Скрипт отказывается работать в `apus-dev`, `master` и не-feature-ветках.
Скрипт **не** коммитит и не пушит — результат нужно проверить, закоммитить,
запушить feature-ветку и открыть PR в `apus-dev`.

Переменные: `UPSTREAM_REMOTE` (default `upstream`), `UPSTREAM_BRANCH`
(default `master`), `SYNC_TARGET` (default `apus-dev` — интеграционная ветка,
в которую прямой merge запрещён).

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
./docker/baseline.sh       # baseline на master
```

- Golden-тесты Parser3 — в `parser3/tests`; известные падения окружения
  перечислены в `docker/known-failures-*.txt`.
- C/C++ unit-тесты (`unit/`) собираются напрямую, без полной сборки Parser:
  `unit/test.h` — мини-фреймворк, `unit/config/pa_config_auto.h` — тестовый
  POSIX-конфиг. Локально — `make -C unit test` и
  `make -C unit check-sanitize` (ASan+UBSan); `./apus test unit` — то же
  через общий диспетчер. Python/Go reference implementations проверяются
  отдельным CI job `reference`.
- Coverage-отчёты: `unit/build-coverage/gcov.txt` и `*.gcov`; для адаптера —
  `build/parser3/src/classes/apus_crypto.C.gcov`. Цифры зависят от компилятора
  и платформы, сравнивать их между собой нельзя. `--html` требует `gcovr`.
- `PLATFORM=linux/arm64 LINT_APUS=1 ./docker/build.sh` дополнительно
  запускает clang-tidy по `apus_crypto.C` после сборки (нужен compile DB);
  в CI это делает job `linux/amd64`.
- Crypto golden: `parser3/tests/apus-NNN-crypto-*.html`.
- Контроль размера: дельта к `docker/baseline-<arch>.txt` ≤100 KB.

## Документация

- `docs/plan/parser3-apus.md` — требования, API, формат P3C и порядок тикетов.
- `GLOSSARY.md` — доменные термины.
- `docs/adr/` — принятые решения (charset, AAD, HKDF, Argon2id, namespace `apus/`, тексты ошибок, гигиена секретов, уровни тестов, герметичная сборка, миграция legacy, релизы).
- `docs/agents/release.md` — чек-лист выпуска релиза.
- `docs/crypto.md` — пользовательская документация по AES-GCM/CBC/genkey, crypto backend (`cifra`/OpenSSL, Windows) и временному мосту `apus/legacy`.
- `UPSTREAM_PATCH.md` — что исключается из патча и как его собрать.

## CI

GitHub Actions: `unit-linux` (gcc + clang, без Docker), `harness-sh`,
`linux/amd64` и `linux-amd64-openssl` Docker, `reference`, `lint` (cppcheck,
clang-tidy и ASan/UBSan для Apus-кода) и Windows `windows-msvc` /
`windows-msys2` для crypto unit-тестов (cifra и opt-in OpenSSL). Полная
сборка Parser3 под Windows (legacy `.vcproj` и win32-зависимости) — отдельный
тикет T28.
Локально основной цикл — `linux/arm64` в Docker.

## Лицензии

- `parser3/` — GPLv2, см. `parser3/COPYING`.
- Vendored `cifra` — CC0; в OpenSSL-сборке не используется.
- Bundled `gc`, `pcre2`, `libxml2`, `libxslt`, `glib`, `gmime`,
  `rabbitmq-c`, `hiredis` лежат в `lib_src/` исходниками под своими
  лицензиями (см. `lib_src/README.md`); бинарных артефактов в репозитории нет.
- Наши файлы (`docker/`, `docs/`, `unit/`, `ref/`, `tools/`) — GPLv2,
  совместимо с Parser3; полный текст — корневой `LICENSE.md`.

## Релизы

Релизы Apus — source-only: бинарников, архивов и установщиков нет. Текущий
релиз — `v0.2.0`.

### Checkout релиза по HTTPS

```sh
git clone --branch v0.2.0 https://github.com/unhandled-exception/parser3-apus.git
cd parser3-apus
```

### Checkout на сервер по SSH

Клонируется весь репозиторий; для релиза переключаемся на тег:

```sh
git clone git@github.com:unhandled-exception/parser3-apus.git
cd parser3-apus
git checkout v0.2.0
```

### Переключение на релизный тег

В уже склонированном репозитории:

```sh
git fetch --tags
git checkout v0.2.0
```

### Локальная сборка релиза

Production profile (Redis и AMQP; для AMQP нужен `cmake`):

```sh
./apus build --strip --with-amqp --with-redis
./apus version   # apus 3.5.2rc-apus-0.2.0
```

Без флагов — минимальная сборка: `./apus build`.

## Версионирование

Версия форка — SemVer в файле `VERSION`, тег релиза — `v<версия>`. Строка
версии собирается из `VERSION` и `parser3/configure.ac` и никогда из git,
поэтому архив без `.git` даёт то же значение:

```sh
./apus version   # apus 3.5.2rc-apus-0.3.0-dev
```

- Тег `v<версия>` ставится на merge-коммит релизного PR, в котором
  `VERSION = <версия>`; `master` — upstream-база, fork-коммиты туда не идут.
- Сразу после тега `VERSION` поднимается до следующей `-dev`-версии
  (например, `0.3.0-dev`), чтобы `apus-dev` не выдавал себя за выпущенный релиз.
- 0.x: совместимость не гарантируется, ломающие изменения возможны в minor.
- Правила — `docs/adr/0012-apus-releases.md`, чек-лист выпуска —
  `docs/agents/release.md`.

## Авторы

Основные авторы Parser3:

- Константин Моршнев <moko@design.ru>
- Александр Петросян <paf@design.ru>

Apus:

- Олег Волчков <https://unhandled-exception.ru>

Отдельные компоненты и исторические атрибуции:

- Michael Zucchi <notzed@ximian.com> — base64
- Spencer W. Thomas — GIF

Полный список — в заголовках `Authors:` в исходниках `parser3/`.
