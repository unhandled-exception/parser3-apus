# lib_src — vendored sources for bundled libraries

Большинство архивов совпадают с тем, что скачивает upstream `parser3/buildall`
с зеркала `https://www.parser.ru/off-line/download/libs/`; OpenSSL,
`gost-engine` и `libprov` добавлены Apus отдельно (см. ниже). Архивы положены
в репозиторий, чтобы сборка Apus не зависела от сети и от доступности зеркала.

`SHA256SUMS` проверяется `./apus build` перед распаковкой. Все суммы сверены
с оригинальными архивами поставщиков (GitHub Releases, download.gnome.org,
xmlsoft.org, SourceForge, GitHub) — см. таблицу ниже.

| Архив | Источник | Сверено с |
|---|---|---|
| `libatomic_ops-7.10.0.tar.gz` | parser.ru mirror | github.com/bdwgc/libatomic_ops v7.10.0 |
| `gc-8.2.12.tar.gz` | parser.ru mirror | github.com/bdwgc/bdwgc v8.2.12 |
| `pcre2-10.49.tar.gz` | parser.ru mirror | github.com/PCRE2Project/pcre2 pcre2-10.49 |
| `pcre-8.45.tar.gz` | parser.ru mirror | downloads.sourceforge.net pcre 8.45 |
| `libxml2-2.9.9.tar.gz` | parser.ru mirror | xmlsoft.org 2.9.9 |
| `libxslt-1.1.34.tar.gz` | parser.ru mirror | xmlsoft.org 1.1.34 |
| `glib-2.28.8.tar.xz` | parser.ru mirror | download.gnome.org 2.28.8 |
| `gmime-2.4.32.tar.xz` | parser.ru mirror | download.gnome.org 2.4.32 |
| `rabbitmq-c-0.17.0.tar.gz` | parser.ru mirror | github.com/alanxz/rabbitmq-c v0.17.0 |
| `hiredis-1.4.1.tar.gz` | parser.ru mirror | github.com/redis/hiredis v1.4.1 |
| `openssl-3.5.10.tar.gz` | <https://github.com/openssl/openssl/releases/download/openssl-3.5.10/openssl-3.5.10.tar.gz> | openssl-3.5.10 release asset |
| `gost-engine-3.0.5.tar.gz` | <https://github.com/gost-engine/engine/archive/refs/tags/v3.0.5.tar.gz> | tag v3.0.5 |
| `libprov-d5d381f.tar.gz` | <https://github.com/provider-corner/libprov/archive/d5d381f71c90fe0c91f861784b715b189554f1f2.tar.gz> | commit `d5d381f71c90fe0c91f861784b715b189554f1f2` |

## OpenSSL и gost-engine

OpenSSL 3.5 LTS и `gost-engine` вендорятся как отдельные компоненты (ADR 0021):

- `openssl-3.5.10.tar.gz` — исходники OpenSSL 3.5.10. Apus собирает только
  `libcrypto` (в поставку `libssl` не входит; она нужна только CMake
  `gost-engine`), с флагами `shared no-tests no-apps no-docs` из
  `tools/apus/openssl-flags.txt`. Вендорная `libcrypto.so.3` обязана сохранять
  полный экспортируемый ABI OpenSSL 3.x: её SONAME совпадает с системной, и
  она обслуживает системную `libssl.so.3`, загружаемую через `dlopen`
  (например, из `libcurl`); флаги, вырезающие символы, запрещены (ADR 0021).
- `gost-engine-3.0.5.tar.gz` — исходники `gost-engine` v3.0.5. Его CMake
  требует подкаталог `libprov`, поэтому `libprov-d5d381f.tar.gz` распаковывается
  в `libprov` распакованного дерева `engine-3.0.5` при сборке. Исходники не
  патчатся.
- Сборка идёт офлайн из этих архивов; системный OpenSSL, `libssl-dev` и
  `pkg-config` не нужны. Обновление OpenSSL — замена архива и строки в
  `SHA256SUMS` (политика CVE — в ADR 0021 и `docs/agents/release.md`).

## Обновление остальных библиотек

1. Скачать новый архив с зеркала parser.ru (или напрямую у поставщика) и
   сверить сумму с опубликованной поставщиком.
2. Положить архив в `lib_src/`, обновить `SHA256SUMS` и эту таблицу.
3. Обновить версию и флаги сборки в `tools/apus/build.sh` — они повторяют
   `parser3/buildall`.
4. Прогнать `./apus build --verify` и тесты (см. `docs/apus-script.md` и `docs/development.md`). `--verify`
   пересобирает библиотеки с нуля; контрольные суммы проверяются при каждом
   запуске сборки.

## Лицензии

Архивы распространяются под лицензиями поставщиков и в репозиторий добавляются
как исходники, а не как бинарные зависимости:

- GC / libatomic_ops — MIT-like (Boehm GC license);
- PCRE2 / PCRE — BSD-3-Clause;
- libxml2 / libxslt — MIT;
- glib / gmime — LGPL-2.1+;
- rabbitmq-c — MIT;
- hiredis — BSD-3-Clause;
- OpenSSL — Apache-2.0;
- `gost-engine` — Apache-2.0;
- `libprov` — CC0-1.0.

Полные тексты лицензий — внутри соответствующих архивов, сводка уведомлений —
в [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
