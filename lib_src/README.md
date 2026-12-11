# lib_src — vendored sources for bundled libraries

Версии и набор библиотек совпадают с тем, что скачивает upstream
`parser3/buildall` с зеркала `https://www.parser.ru/off-line/download/libs/`.
Архивы положены в репозиторий, чтобы сборка Apus не зависела от сети и от
доступности зеркала.

`SHA256SUMS` проверяется `./apus build` перед распаковкой. Все суммы сверены
с оригинальными архивами поставщиков (GitHub Releases, download.gnome.org,
xmlsoft.org, SourceForge) — см. таблицу ниже.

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

## Обновление

1. Скачать новый архив с зеркала parser.ru (или напрямую у поставщика) и
   сверить сумму с опубликованной поставщиком.
2. Положить архив в `lib_src/`, обновить `SHA256SUMS` и эту таблицу.
3. Обновить версию и флаги сборки в `tools/apus/build.sh` — они повторяют
   `parser3/buildall`.
4. Прогнать `./apus build --verify` и тесты (см. `README.md`). `--verify`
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
- hiredis — BSD-3-Clause.

Полные тексты лицензий — внутри соответствующих архивов.
