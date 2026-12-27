# Docker build/test harness

Исходники Parser3 лежат в `parser3/`; harness запускает `apus build` из корня
дерева. Встроенного профиля у `apus build` нет: production profile задаётся
явно в CI и локально:

```
APUS_BUILD_OPTIONS='--strip --with-amqp --with-redis' ./docker/build.sh
```

`apus build` собирает вендорный OpenSSL 3.5 и `gost-engine` из `lib_src/`
(ADR 0021), поэтому системный OpenSSL и `libssl-dev` не нужны; `cmake` и
`perl` обязательны всегда. Тесты проверяют токены `openssl/<ver>` и
`gost-engine/<ver>` в версии, загрузку `libcrypto` из `bin/lib` и наличие
`bin/lib/gostprov.so`. Crypto-флага у `apus build` нет.

`docker/build.sh` по умолчанию собирает под `linux/arm64`. Без
`APUS_BUILD_OPTIONS` скрипт предупреждает и собирает минимальный бинарник.
Для amd64 передайте платформу и профиль:
`PLATFORM=linux/amd64 APUS_BUILD_OPTIONS='...' ./docker/build.sh`.
В CI набор задан в `.github/workflows/ci.yml` (`env:` на job `linux-amd64`).
Бенчмарки в CI не запускаются; вручную их запускают через
`docker/run-bench.sh` и `docker/run-bench-parser3.sh`. Подробнее об OpenSSL
и Windows-контракте — [`docs/crypto.md`](../docs/crypto.md), о бенчмарке
Parser3 — [`docs/parser3-bench.md`](../docs/parser3-bench.md).

## Что происходит в контейнере

- `/src` — рабочее дерево, смонтировано **read-only**; `/work` — volume.
- В `/work` копируются `apus`, `bench`, `docker`, `lib_src`, `parser3`, `tools`,
  `.clang-tidy`, `VERSION` и (если есть) `unit`.
- Библиотеки кэшируются между прогонами в `/work/lib`; `parser3/`, `build/`,
  `bin/` и `home/` пересобираются каждый раз. В CI каталог `/work/lib`
  монтируется с хоста через `WORK_LIB_DIR` и сохраняется между прогонами
  через `actions/cache`.
- Сеть при сборке не нужна: источники библиотек лежат в `lib_src/` и
  проверяются по `lib_src/SHA256SUMS`.

## Переменные

| Переменная | Default | Назначение |
|---|---|---|
| `APUS_BUILD_OPTIONS` | нет (обязателен для осмысленного baseline) | опции `apus build`; пустое значение — минимальная сборка (size gate ждёт baseline с тем же `build:`) |
| `SKIP_SIZE_GATE` | unset | `1` отключает size gate в контейнере; выставляется `baseline.sh` на время записи baseline |
| `BASE_IMAGE` | `debian:bookworm-slim` | базовый образ (можно зеркало Docker Hub) |
| `APT_MIRROR` | `http://deb.debian.org` | зеркало apt: схема+хост, без пути и завершающего `/` |
| `PARSER_VERSION_FORK` | `0` в Docker/CI | `1` включает apus-версию (`-apus-$(cat VERSION)`) и fork-автора/copyright; в нативной сборке (`./apus build`) default — `1` |
| `PARSER_VERSION_SUFFIX` | unset | ручной override; если задан (включая пустой), отменяет `PARSER_VERSION_FORK` |
| `PARSER_AUTHOR_SUFFIX` | `, Oleg Volchkov <oleg@volchkov.net>` при `PARSER_VERSION_FORK=1` | build-time добавка к строке `Authors:` в `-h` |
| `PARSER_COPYRIGHT_LINE` | `Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)` при `PARSER_VERSION_FORK=1` | build-time строка copyright после Art. Lebedev Studio |
| `PARSER_SENDMAIL` | `/usr/sbin/sendmail -i -t -f postmaster` | sendmail-команда, вкомпилированная в Parser3 |
| `PLATFORM` | `linux/arm64` | платформа Docker |
| `IMAGE` | `parser3-apus-build` | имя образа |
| `WORK_VOLUME` | `parser3-apus-work` | volume с `/work`; включает кэш `/work/lib` |
| `WORK_LIB_DIR` | unset | каталог на хосте, который монтируется в `/work/lib` поверх volume; `run-container.sh` создаёт его при отсутствии |
| `DOCKER_BUILD_CACHE` | unset | `gha` собирает образ через `docker buildx build` с кэшем слоёв GitHub Actions (`type=gha`) и флагом `--load`; в CI включается в job `linux-amd64` |
| `REF` | `apus-dev` | git-ref исходников для `baseline.sh` |
| `BASELINE_FILE` | `docker/baseline-x86_64.txt` для amd64, `docker/baseline.txt` для arm64 | файл baseline для `baseline.sh` |

`BUILDALL_OPTIONS` больше не поддерживается: имя переменной сменилось на
`APUS_BUILD_OPTIONS` вместе с переходом на `apus build` (T36).

## Локальные зеркала

Официальные значения — дефолт, в GitHub Actions они не меняются.

APT:

```sh
APT_MIRROR=http://mirror.yandex.ru ./docker/build.sh
```

Базовый образ из зеркала Docker Hub:

```sh
BASE_IMAGE=<registry>/library/debian:bookworm-slim ./docker/build.sh
```

Пул-зеркало Docker Hub настраивается в Docker Desktop → Settings → Docker Engine:

```json
{
  "registry-mirrors": ["https://<mirror>"]
}
```

Зеркала сторонние и не поддерживаются репозиторием: используйте только те,
которым доверяете, и проверяйте, что базовый образ соответствует
`debian:bookworm-slim`.

## Версия

`VERSION` в корне содержит fork-версию (`0.7.0-dev`), база берётся из
`parser3/configure.ac`. Версия собирается только из файлов, без
`git describe`: архив без `.git` даёт ту же строку.

- Docker/CI и baseline: `PARSER_VERSION_FORK=0` → upstream-версия `3.5.2rc`.
- Нативно: `./apus build` по умолчанию `PARSER_VERSION_FORK=1` →
  `3.5.2rc-apus-0.7.0-dev`.
- Контейнер с fork-версией:

```sh
PARSER_VERSION_FORK=1 ./docker/build.sh
# $env:PARSER_VERSION -> 3.5.2rc-apus-0.7.0-dev (compiled on ...)
```

Явно заданный `PARSER_VERSION_SUFFIX` (включая пустой) отменяет
`PARSER_VERSION_FORK`.

`PARSER_VERSION_FORK=1` также добавляет fork-copyright и автора в `-h`.
Патч применяется только в копии (`build/parser3` или
контейнерная копия); исходники в git не меняются. `PARSER_AUTHOR_SUFFIX=`
или `PARSER_COPYRIGHT_LINE=` отключают соответствующую строку.
Порядок выпуска релиза — `docs/agents/release.md`.

## Reference implementations

```sh
./docker/run-ref.sh
```

Собирает `docker/ref.Dockerfile` (Go 1.27.5 + Python 3.15) и гоняет
`ref/test.sh`: Go/Python unit-тесты, fixtures и interop. `GO_IMAGE` и
`PYTHON_IMAGE` можно переопределить для локальных зеркал.

## baseline

```sh
APUS_BUILD_OPTIONS='--strip --with-amqp --with-redis' ./docker/baseline.sh
PLATFORM=linux/amd64 BASELINE_FILE=docker/baseline-x86_64.txt \
	APUS_BUILD_OPTIONS='--strip --with-amqp --with-redis' ./docker/baseline.sh
```

`APUS_BUILD_OPTIONS` обязателен: baseline без явного профиля не имеет смысла.
В CI он задан в `.github/workflows/baseline.yml` (`env:` на job).

Baseline собирает **исходники** `REF` (default `apus-dev`), а харнесс
(`apus`, `tools`, `lib_src`, `docker`) берёт из рабочего дерева. Иначе сравнение
шло бы с самим собой. `BASELINE_FILE` по умолчанию —
`docker/baseline-x86_64.txt` для amd64 и `docker/baseline.txt` для arm64. Пока
baseline пишется, size gate пропускается. Baseline пишется без fork-версии
(`PARSER_VERSION_FORK=0`).

`check-size.sh` выбирает baseline по совпадению `platform:` и `build:` с
`apus build --print-config`. Если для платформы есть baseline только другого
профиля, скрипт падает с требованием пересобрать baseline. LTO-профиль без
своего baseline пропускает size gate с предупреждением и не сравнивается с
обычным baseline. Лимит — `SIZE_DELTA_LIMIT=102400`. Пустой профиль
пропускает size gate.
