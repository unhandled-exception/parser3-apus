# Docker build/test harness

Исходники Parser3 лежат в `parser3/`; harness запускает `buildall` оттуда.
Parser3 собирается в **production profile**:

```
cd parser3 && ./buildall --strip --with-amqp --with-redis
```

`docker/build.sh` по умолчанию использует этот профиль и `linux/arm64`.
Для amd64: `PLATFORM=linux/amd64 ./docker/build.sh`.

## Переменные

| Переменная | Default | Назначение |
|---|---|---|
| `BUILDALL_OPTIONS` | `--strip --with-amqp --with-redis` | опции `buildall`; пустое значение — debug-сборка (size gate ждёт baseline с тем же `build:`) |
| `BASE_IMAGE` | `debian:bookworm-slim` | базовый образ (можно зеркало Docker Hub) |
| `APT_MIRROR` | `http://deb.debian.org` | зеркало apt: схема+хост, без пути и завершающего `/` |
| `PARSER_VERSION_FORK` | unset | `1` добавляет `-apus-$(cat VERSION)` |
| `PARSER_VERSION_SUFFIX` | unset | ручной override; если задан (включая пустой), отменяет `PARSER_VERSION_FORK` |
| `PARSER_AUTHOR_SUFFIX` | `, Oleg Volchkov <oleg@volchkov.net>` при `PARSER_VERSION_FORK=1` | build-time добавка к строке `Authors:` в `-h` |
| `PARSER_COPYRIGHT_LINE` | `Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)` при `PARSER_VERSION_FORK=1` | build-time строка copyright после Art. Lebedev Studio |
| `PLATFORM` | `linux/arm64` | платформа Docker |
| `IMAGE` | `parser3-apus-build` | имя образа |
| `WORK_VOLUME` | `parser3-apus-work` | volume с `/work`; `buildall` (`project_dir=/work`) кладёт bundled-библиотеки в `/work/lib` |
| `BASELINE_FILE` | `docker/baseline.txt` | файл baseline для `baseline.sh` |

## Локальные зеркала

Официальные значения — дефолт, в GitHub Actions они не меняются.

APT:

```sh
APT_MIRROR=http://mirror.yandex.ru ./docker/build.sh
```

Базовый образ из зеркала Docker Hub:

```sh
BASE_IMAGE=<registry>/library/debian:bookworm-slim ./docker/build.sh
```

Пул-зеркало Docker Hub настраивается в Docker Desktop → Settings → Docker Engine:

```json
{
  "registry-mirrors": ["https://<mirror>"]
}
```

Зеркала сторонние и не поддерживаются репозиторием: используйте только те,
которым доверяете, и проверяйте, что базовый образ соответствует
`debian:bookworm-slim`.

## Версия

`VERSION` в корне содержит fork-версию (`dev` до первого релиза).
`PARSER_VERSION_FORK=1` добавляет её к upstream-версии:

```sh
PARSER_VERSION_FORK=1 ./docker/build.sh
# $env:PARSER_VERSION -> 3.5.2b-apus-dev (compiled on ...)
```

CI и baseline собираются без суффикса, то есть с upstream-версией.
Явно заданный `PARSER_VERSION_SUFFIX` (включая пустой) отменяет
`PARSER_VERSION_FORK`.

`PARSER_VERSION_FORK=1` также добавляет fork-copyright и автора в `-h`.
Патч применяется только в одноразовой копии внутри контейнера; исходники
в git не меняются. `PARSER_AUTHOR_SUFFIX=` или `PARSER_COPYRIGHT_LINE=`
отключают соответствующую строку.
Релиз: `VERSION` = `0.1.0`, `CHANGELOG.md` — `[0.1.0] - YYYY-MM-DD`.

## Reference implementations

```sh
./docker/run-ref.sh
```

Собирает `docker/ref.Dockerfile` (Go 1.27.5 + Python 3.15) и гоняет
`ref/test.sh`: Go/Python unit-тесты, fixtures и interop. `GO_IMAGE` и
`PYTHON_IMAGE` можно переопределить для локальных зеркал.

## baseline

```sh
./docker/baseline.sh
PLATFORM=linux/amd64 BASELINE_FILE=docker/baseline-x86_64.txt ./docker/baseline.sh
```

Baseline пишется для production profile. `check-size.sh` проверяет, что
`build:` в baseline совпадает с текущим `BUILDALL_OPTIONS`; debug-сборка
(`BUILDALL_OPTIONS=`) пропускает size gate.
