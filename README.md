<img src="assets/logo/apus-logo-256.png" width="160" alt="Логотип Apus">

# Apus

**Apus** — форк [Parser3](https://www.parser.ru/) с расширенной стандартной библиотекой, инструментами разработки и сборкой через скрипт `./apus`. В форке есть встроенные классы `apus/*`, классы на Parser3 в `lab/`, расширение VS Code с LSP-сервером и агентские скиллы. Форк совместим с upstream: существующие публичные классы Parser3 сохраняют API, а новые встроенные классы живут в namespace `apus/`. Код Parser3 лежит в `parser3/`, в патч для [artlebedev/parser3](https://github.com/artlebedev/parser3) попадает только `parser3/`. История изменений — в [`CHANGELOG.md`](CHANGELOG.md). Криптографический код Apus не проходил внешнего аудита.

Сборка, тесты, упаковка и версия доступны через скрипт `./apus` — единую входную точку Apus: команды `build`, `test`, `dist`, `version` и `help` описаны в [`docs/apus-script.md`](docs/apus-script.md).

## Возможности

### Встроенные классы `apus/*`

| Класс | Что делает | Документация |
|---|---|---|
| `apus/crypto` | Аутентифицированное шифрование AES-GCM и AES-CBC, ГОСТ Кузнечик-MGM, конверт P3C, HKDF-SHA256, дайджесты и HMAC, включая Стрибог-256/512, Argon2id, генерация секретов и паролей, `tokenInfo`, поле `${apus/crypto:versions}` | [`docs/crypto.md`](docs/crypto.md) |
| `apus/legacy` | Временный мост миграции legacy ciphertext: `pgAESEncrypt` и `pgAESDecrypt` для данных `aes-tool` и `pgcrypto` | [`docs/legacy.md`](docs/legacy.md) |

Справочники в формате `operators`: [`docs/apus_operators.ru.txt`](docs/apus_operators.ru.txt), [`docs/apus_operators.txt`](docs/apus_operators.txt) — классы и методы форка Apus; [`docs/operators_additions.ru.txt`](docs/operators_additions.ru.txt), [`docs/operators_additions.txt`](docs/operators_additions.txt) — уточнения, закрытые наборы опций и добавления встроенных классов.

### Правки в классах ядра Parser3

Форк точечно расширяет встроенные классы Parser3, не меняя существующий API. Такие правки входят в Apus-патч и предлагаются upstream отдельными патчами (см. [`upstream-patches/README.md`](upstream-patches/README.md)).

| Класс | Что изменено | Документация |
|---|---|---|
| `string` | Добавлены `startswith`, `endswith`, `removeprefix` и `removesuffix` — проверка и удаление префикса/суффикса строки; `startswith`/`endswith` поддерживают массив вариантов | [`docs/operators_additions.ru.txt`](docs/operators_additions.ru.txt), [`docs/operators_additions.txt`](docs/operators_additions.txt) |

### Классы на Parser3

Классы, написанные на самом Parser3, лежат в `lab/` — `apusArgparse` и `apusNet`. Они не входят в бинарник и подключаются через `@USE`. Описание, структура и запуск тестов — в [`lab/README.md`](lab/README.md).

### Расширение VS Code

Расширение `parser3-apus-code` и переносимый LSP-сервер `parser3-apus-lsp` лежат в папке [`vscode.ext/`](vscode.ext/); установка и возможности — в [`vscode.ext/README.md`](vscode.ext/README.md).

- подсветка синтаксиса Parser3 и семантические токены;
- диагностики с быстрыми исправлениями и директивы `# nolint`;
- навигация, hover, автодополнение, подсказки параметров, rename и рефакторинги;
- поддержка шаблонов PF2, каталог классов и SQL-контексты.

### Скиллы для агентов

В папке [`skills/`](skills/) лежат два переносимых скилла для агентов; установка и версионирование — в [`skills/README.md`](skills/README.md).

- [`parser3-apus`](skills/parser3-apus/SKILL.md) — правила языка Parser3, исключения, taint, reflection и расширения `apus/*`;
- [`parser3-pf2`](skills/parser3-pf2/SKILL.md) — соглашения PF2, ORM, SQL, контроллеры, шаблоны и документация `##`.

## Быстрый старт

Скачайте готовый архив для своей платформы со страницы релизов:
<https://github.com/unhandled-exception/parser3-apus/releases>. Имя файла —
`apus-<X.Y.Z>-<platform>.<ext>`. В архиве лежат бинарник, `charsets/`,
`auto.p.dist`, runtime-библиотеки, `LICENSE.md` и `THIRD_PARTY_NOTICES.md`.
Контрольные суммы архивов — в `SHA256SUMS` на странице релиза.

- Linux x86_64: `apus-0.7.1-linux-x86_64.tar.gz`; требуется glibc ≥
  2.34 и GLIBCXX ≥ 3.4.21 (архив собран на Debian 12).
- Windows x86_64: `apus-0.7.1-windows-ucrt64-x86_64.zip`; требуется Windows
  10+.

Релизная публикация для macOS arm64 временно приостановлена.

Linux:

```sh
tar -xzf apus-0.7.1-linux-x86_64.tar.gz
cd apus-0.7.1-linux-x86_64
./parser3 -h
```

Windows: распакуйте zip и запустите `parser3.exe`.

Проверка на российских дистрибутивах Linux идёт в #605; в документации
указаны измеренные минимумы glibc и `GLIBCXX`, а «поддерживается» пишется
только для проверенных ОС.

### Сборка из исходников

Сборка из исходников — документированная альтернатива релизному архиву.
Новый чекаут релиза:

```sh
git clone --branch v0.7.1 https://github.com/unhandled-exception/parser3-apus.git
cd parser3-apus
./apus build --strip --lto --with-amqp --with-redis
./apus version
```

Новый чекаут текущего `apus-dev`:

```sh
git clone https://github.com/unhandled-exception/parser3-apus.git
cd parser3-apus
git checkout apus-dev
./apus build --strip --lto --with-amqp --with-redis
./apus version
```

Для сборки нужны компилятор C/C++, `cmake`, `make` и `perl`; исходники вендорных библиотек лежат в `lib_src/`, сеть при сборке не нужна.

## Сборка

```sh
./apus build                                            # минимальная сборка
./apus build --strip --lto --with-amqp --with-redis     # production profile
./apus build --help                                     # все опции
```

Скрипт собирает Parser3/Apus из вендорных исходников, включая OpenSSL 3.5.10 и `gost-engine` v3.0.5; системный OpenSSL и `libssl-dev` не нужны. Полное описание опций и переменных окружения — в [`docs/apus-script.md`](docs/apus-script.md).

## Обновление релиза

Скачайте архив нового релиза со страницы релизов и распакуйте его в новый
каталог; пользовательский `auto.p` и другие файлы конфигурации храните
отдельно от архива.

Обновление существующего чекаута из исходников до релиза:

```sh
git fetch --tags
git checkout v0.7.1
./apus build --strip --lto --with-amqp --with-redis
./apus version
```

Обновление существующего чекаута до текущего `apus-dev`:

```sh
git fetch origin
git checkout apus-dev
git pull --ff-only
./apus build --strip --lto --with-amqp --with-redis
./apus version
```

## Документация

- [`CHANGELOG.md`](CHANGELOG.md) — история изменений Apus.
- [`docs/crypto.md`](docs/crypto.md) — класс `apus/crypto`.
- [`docs/legacy.md`](docs/legacy.md) — класс `apus/legacy`.
- [`docs/apus-script.md`](docs/apus-script.md) — скрипт `apus`: сборка, тесты, упаковка, версия.
- [`docs/apus_operators.ru.txt`](docs/apus_operators.ru.txt), [`docs/apus_operators.txt`](docs/apus_operators.txt) — справочник классов и методов форка Apus.
- [`docs/operators_additions.ru.txt`](docs/operators_additions.ru.txt), [`docs/operators_additions.txt`](docs/operators_additions.txt) — уточнения, закрытые наборы опций и добавления встроенных классов Parser3.
- [`docs/development.md`](docs/development.md) — разработка: ветки и PR, сборка, тесты, CI, релизы.
- [`vscode.ext/README.md`](vscode.ext/README.md) — расширение VS Code и LSP-сервер.
- [`skills/README.md`](skills/README.md) — скиллы для агентов.
- [`lab/README.md`](lab/README.md) — классы на Parser3.
- [`docs/adr/`](docs/adr/) — принятые архитектурные решения.
- [`GLOSSARY.md`](GLOSSARY.md) — доменные термины.
- [`docs/crypto-bench.md`](docs/crypto-bench.md), [`docs/parser3-bench.md`](docs/parser3-bench.md) — бенчмарки.
- [`upstream-patches/README.md`](upstream-patches/README.md) — самостоятельные патчи для upstream.
- [`docs/agents/docs-style.md`](docs/agents/docs-style.md) — редакционная политика документации.

## Состав репозитория

```
parser3/        upstream Parser3 (единственное, что уходит в upstream-патч)
apus            входная точка: `apus build`, `apus test`, `apus dist`, `apus --version`
tools/          сборка, тесты, линтер, синхронизация upstream, чистка веток
lib_src/        вендорные архивы библиотек, SHA256SUMS и уведомления
lib/, build/, bin/, dist/  локальные артефакты сборки и упаковки (gitignore)
docker/         сборка и тесты в Docker, baseline, known-failures
unit/           C/C++ unit-тесты и shell-тесты harness
ref/            reference implementations Python/Go формата P3C
docs/           документация классов, скрипта apus, разработки, ADR и план
upstream-patches/ самостоятельные патчи для artlebedev/parser3
lab/            классы на Parser3 (MIT)
vscode.ext/     расширение Parser3 APUS для VS Code и LSP-сервер (MIT)
skills/         скиллы агентов parser3-apus и parser3-pf2 (MIT)
VERSION         версия форка
CHANGELOG.md    история изменений форка
GLOSSARY.md     доменные термины
```

## Лицензии

- `parser3/` — GPLv2, см. `parser3/COPYING`.
- Вендорные библиотеки в `lib_src/` (включая OpenSSL и `gost-engine`) распространяются под своими лицензиями, см. `lib_src/README.md` и `lib_src/THIRD_PARTY_NOTICES.md`.
- `lab/` — MIT, см. `lab/LICENSE.md` и `lab/THIRD_PARTY_NOTICES.md`.
- `vscode.ext/` — MIT, см. `vscode.ext/LICENSE.md`; уведомления о зависимостях лежат в `vscode.ext/packages/extension/THIRD_PARTY_NOTICES.md` и `vscode.ext/packages/server/THIRD_PARTY_NOTICES.md`.
- `skills/` — MIT, см. `skills/LICENSE.md`.
- `.opencode/skills/code-simplifier/` — сторонний скилл Anthropic под Apache-2.0, см. его `LICENSE`.
- Остальные файлы репозитория (`docker/`, `docs/`, `unit/`, `ref/`, `tools/`) — GPLv2, полный текст в `LICENSE.md`. В релизных архивах лежат `LICENSE.md` и `THIRD_PARTY_NOTICES.md`. Подробнее — [ADR 0016](docs/adr/0016-mixed-licensing.md).

## Авторы

Основные авторы Parser3: Константин Моршнев и Александр Петросян. Apus: Олег Волчков. Отдельные компоненты и исторические атрибуции перечислены в заголовках `Authors:` исходников `parser3/` и в `lib_src/THIRD_PARTY_NOTICES.md`.
