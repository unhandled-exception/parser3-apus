# Hermetic Apus build via `apus build`

**Статус:** accepted

**Дата:** 2026-12-11

**Дополнение 2026-12-25 (T8b, ADR 0021):** герметичность снова включает
OpenSSL: OpenSSL 3.5.10 и `gost-engine` v3.0.5 вендорятся в `lib_src/` и
собираются `apus build` офлайн; системный OpenSSL и `libssl-dev` не нужны,
`cmake` обязателен всегда. `--with-openssl` и `--with-system-openssl`
отвергаются.

**Дополнение 2026-12-15 (T69, ADR 0015):** герметичность относится к
bundled-библиотекам из `lib_src/` и исходникам Parser3, но больше не включает
OpenSSL: системный OpenSSL ≥ 3.0 стал обязательной зависимостью сборки и
рантайма. `--with-system-openssl` и `--with-openssl` удалены; отсутствие
OpenSSL — ошибка configure без откатов. `cifra` удалена (ранее, T62/ADR 0014,
она была герметичным backend'ом по умолчанию).
## Контекст

`parser3/buildall` — upstream-скрипт: скачивает архивы bundled-библиотек с
`parser.ru` во время сборки, распаковывает их в `src/` от `project_dir`,
ставит библиотеки в `lib/`, `gnome/`, `gmime/`, собирает Parser3 прямо в дереве
исходников и устанавливает в `$HOME/parser3install`.

Для форка это неудобно сразу по пяти причинам: сборка требует сети и
доступности зеркала; корень проекта заполняется каталогами `gnome/`, `gmime/`,
`src/`; `parser3/` грязнится (`Makefile`, `config.status`, объектники);
результат уходит в `$HOME`, а не в проект; CI и разработчик входят разными
путями (контейнер против `tools/build-native.sh`). `tools/build-native.sh` уже
обходил часть проблемы копией во временный каталог, но оставался обёрткой над
`buildall` и дублировал логику брендинга из `docker/run-in-container.sh`.

Out-of-tree сборка Parser3 не поддерживается upstream: Makefile'ы используют
builddir-относительные пути (`-I../types`, `-I$(top_builddir)/src/include`),
`-I$(top_srcdir)` не используется вовсе, а правило `compile.tab.C` вызывает
bison с относительным путём. Значит для чистой сборки нужна копия дерева.

## Решение

- `./apus build` заменяет `buildall` в процессе сборки Apus и собирает
  вендорные OpenSSL 3.5 и `gost-engine` из `lib_src/` (ADR 0021), а также
  bundled-библиотеки ниже; точка входа — корневой диспетчер `apus` и команда
  `tools/apus/build.sh`. `parser3/buildall` остаётся нетронутым эталоном для
  сверки.
- Префикс установки — ключ `apus build`, а не опция `configure`: принимаются
  `--prefix DIR` и `--prefix=DIR`, путь обязан быть абсолютным, без `/` в
  корне и без `.`/`..`. Опции путей и библиотек, которые задаёт сама сборка
  (`--prefix`, `--exec-prefix`, `--bindir`, `--sbindir`, `--libexecdir`,
  `--sysconfdir`, `--datadir`, `--datarootdir`, `--libdir`, `--with-gc`,
  `--with-pcre`, `--with-xml`, `--with-mailreceive=`, `--with-amqp=`,
  `--with-redis=`, `--disable-shared`, `--enable-shared`, `--with-pic`,
  `--with-included-ltdl`) отклоняются с ошибкой
  `is managed by apus build and cannot be passed through`.
- Дефолтного профиля нет. Набор флагов — часть командной строки (или
  `APUS_BUILD_OPTIONS`); CI задаёт production profile явно в
  `.github/workflows/ci.yml` и `baseline.yml`. `./apus build` без флагов даёт
  обычную несжатую сборку без AMQP/Redis/mail.
- Источники bundled-библиотек вендорятся в `lib_src/` и проверяются по
  `lib_src/SHA256SUMS`; сеть при сборке не нужна. Суммы сверены с архивами
  поставщиков (см. `lib_src/README.md`). OpenSSL и `gost-engine` вендорятся по ADR 0021.
- Библиотеки собираются в `lib/<name>/` по единой раскладке; Parser3 — в
  `build/parser3/` (копия через tar, mtime сохраняются, поэтому сборка
  инкрементальная).
- Установка идёт в `build/stage` через `DESTDIR` и копируется в `bin/`; в
  дереве не появляется `include/pa_sql_driver.h`.
- Брендинг применяет `tools/apus/patch-branding.sh` к копии, после патча
  выполняется `touch`-нормализация — иначе `make` перегенерирует `configure`
  из непропатченного `configure.ac` и версия откатится.
- Docker-харнесс вызывает тот же `apus build`; baseline собирает исходники
  `REF`, а харнесс (`apus`, `tools`, `lib_src`, `docker`) берёт из рабочего
  дерева.

## Отступления от `buildall`

1. Apache-модуль не собирается (`--with-apache` — ошибка), поэтому
   `--disable-shared` передаётся всегда.
2. Нет скачивания во время сборки (`--direct-download` — ошибка).
3. Раскладка `lib/<name>` вместо `lib/gc` + `gnome/` + `gmime/`; сборка в
   `build/parser3/`; `parser3/` не грязнится; `src/` в корне не появляется.
4. Нет `$HOME/parser3install`; `include/pa_sql_driver.h` не устанавливается.
5. Нативная сборка по умолчанию брендирована как Apus
   (`PARSER_VERSION_FORK=1`); Docker/CI собирают upstream-версию
   (`PARSER_VERSION_FORK=0`).
6. `BUILDALL_OPTIONS` переименована в `APUS_BUILD_OPTIONS`.

## Рассмотренные варианты

- **Обёртка над `buildall` с подсунутыми `lib/`.** `buildall` ищет
  библиотеки в собственной раскладке (`gnome/`, `gmime/`), при несовпадении
  скачивает заново, собирает в дереве и ставит в `$HOME`. Правки свелись бы к
  патчу upstream-скрипта, который попадает в upstream-патч.
- **Скачивание с зеркала + локальный кэш.** Не воспроизводимо и зависит от
  доступности `parser.ru`; офлайновая сборка в CI невозможна.
- **Out-of-tree (`../configure` из каталога сборки).** Не поддерживается
  upstream (см. контекст).
- **Submodules/subtree для библиотек.** Тянут историю, не дают checksum-
  контроля и офлайна; архивы проще и проверяемее.

## Последствия

- Репозиторий растёт примерно на 76 МБ архивов: около 21 МБ bundled-библиотек
  и около 55 МБ вендорных OpenSSL, `gost-engine` и `libprov` (ADR 0021).
  Обновление библиотеки — это новый архив, `SHA256SUMS` и версия/флаги в
  `tools/apus/build.sh`; сборка дополнительно собирает вендорные OpenSSL и
  `gost-engine` (ADR 0021).
- У сборки один вход для разработчика, Docker и CI; `tools/build-native.sh`
  удалён.
- Baseline продолжает сравнивать upstream-исходники: fork-харнесс
  версионируется отдельно от `REF`.
- Windows-брендинг (`src/include/pa_version.h` жёстко задаёт версию для MSVC)
  остаётся известным ограничением до T28.
