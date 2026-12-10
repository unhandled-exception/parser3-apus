# parser3-crypto

Приватный рабочий форк [Parser3](https://www.parser.ru/) с нативным классом
`crypto`: AES-128/192/256 (GCM/CBC), P3C-конверт, HKDF-SHA256 и генерация
секретов.

Код Parser3 лежит в `parser3/`; всё остальное в корне — наш слой: сборка,
документация, тесты и reference implementations. В патч для
`artlebedev/parser3` попадает только `parser3/`.

## Статус

Экспериментальная разработка. AES-GCM и AES-CBC работают; `aes-genkey` и
Argon2id в работе. Формат проверяется независимыми реализациями на Python/Go.
Код не аудирован, в production не использовать.

## Что сделано

- Инфраструктура: Docker-стенд `linux/arm64`, GitHub Actions `linux/amd64`,
  baseline, known-failures, контроль размера.
- Production profile `--strip --with-amqp --with-redis` и fork-версионирование.
- Документация: `GLOSSARY.md`, ADR, план, PR-шаблон, обязательный code-review.
- Upstream-код вынесен в `parser3/`; тег `parser3-base` — база для патча.
- Класс `crypto`: AES-GCM и AES-CBC с P3C/HKDF готовы; `aes-genkey` — в разработке.

## Дизайн-решения

- P3C — самодостаточный конверт: алгоритм, ключевые параметры, IV, tag,
  dtype и payload charset; снаружи base64.
- `secret` — текст, ключи выводятся HKDF-SHA256; IV/nonce всегда случайный
  и хранится в конверте.
- Пользовательского AAD нет: аутентифицируется только служебный заголовок.
- Кодировка открытого текста хранится в конверте (default UTF-8).
- Расшифрованный текст помечается tainted, как `^string:base64`.
- Подробности и альтернативы — в `docs/plan` и `docs/adr/`.

## Раскладка

```
parser3/        upstream Parser3 (единственное, что уходит в upstream-патч)
docker/         сборка и тесты в Docker, baseline, known-failures
unit/           C++ unit-тесты (после T2)
ref/            reference implementations Python/Go (T21)
tools/          генерация/интеграция тест-векторов (T17)
docs/           план, ADR, внутренние документы, docs/crypto.md
.github/        GitHub Actions и PR-шаблон
VERSION         fork-версия (dev до 0.1.0)
CHANGELOG.md    история изменений форка
GLOSSARY.md     доменные термины
LICENSE.md      GPLv2 для нашего слоя
```

## Сборка

Production profile (как на проде):

```sh
./docker/build.sh
```

По умолчанию используется Linux/arm64 и
`buildall --strip --with-amqp --with-redis`. Результат — в `$HOME/parser3install`
(нативно) или в `/work/home/parser3install` внутри Docker-volume (`docker/build.sh`).

Нативно:

```sh
cd parser3
./buildall --strip --with-amqp --with-redis
```

Локальная fork-версия:

```sh
PARSER_VERSION_FORK=1 ./docker/build.sh
# 3.5.2b-crypto-dev
```

Локальные зеркала apt/Docker Hub — опционально, см. `docker/README.md`.
CI использует официальные дефолты.

## Синхронизация upstream

```sh
tools/sync-upstream.sh
```

Требует чистое рабочее дерево. Делает `git fetch upstream`, выставляет
repo-local `merge.directoryRenames=true` и выполняет
`git merge --no-ff --no-commit upstream/master` в `devel`: upstream-файлы
попадают в `parser3/`, конфликты rename/delete остаются явными. Скрипт
**не** коммитит и не пушит — результат нужно проверить, закоммитить и
запушить вручную.

Переменные: `UPSTREAM_REMOTE` (default `upstream`), `UPSTREAM_BRANCH`
(default `master`), `SYNC_TARGET` (default `devel`).

## Тесты

```sh
./docker/build.sh          # сборка + строгая проверка golden-тестов + size gate
./docker/baseline.sh       # baseline на master
```

- Golden-тесты Parser3 — в `parser3/tests`; известные падения окружения
  перечислены в `docker/known-failures-*.txt`.
- C++ unit-тесты (`unit/`) и независимые векторы появятся в T2/T17/T21.
- Контроль размера: дельта к `docker/baseline-<arch>.txt` ≤100 KB.

## Документация

- `docs/plan/parser3-crypto.md` — требования, API, формат P3C и порядок тикетов.
- `GLOSSARY.md` — доменные термины.
- `docs/adr/` — принятые решения (charset, AAD, HKDF, Argon2id).
- `docs/crypto.md` — пользовательская документация по AES-GCM/CBC.
- `UPSTREAM_PATCH.md` — что исключается из патча и как его собрать.

## CI

GitHub Actions: нативный `linux/amd64`. Windows/MSVC — отдельный тикет (T11).
Локально основной цикл — `linux/arm64` в Docker.

## Лицензии

- `parser3/` — GPLv2, см. `parser3/COPYING`.
- Vendored `cifra` (когда появится) — CC0.
- Bundled `gc`, `pcre2`, `libxml2`, `libxslt`, `rabbitmq-c`, `hiredis`
  скачиваются `buildall` при сборке, не входят в репозиторий и
  распространяются под своими лицензиями.
- Наши файлы (`docker/`, `docs/`, `unit/`, `ref/`, `tools/`) — GPLv2,
  совместимо с Parser3; полный текст — корневой `LICENSE.md`.

## Версионирование

`VERSION=dev` до первого релиза. `0.1.0` выйдет после готовности всех
`aes-*` функций; состав релиза и площадка публикации будут определены позже.
