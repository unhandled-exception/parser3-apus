# Hardening flags в `apus build`

**Статус:** accepted

**Дата:** 2026-12-20

## Контекст

`tools/apus/build.sh` собирает Parser3 с `-g -O2` без hardening flags.
Debian bookworm, в отличие от Ubuntu, не включает hardening по умолчанию: нет
`FORTIFY_SOURCE`, stack protector и полного RELRO; PIE и частичный RELRO даёт
тулчейн. Бинарник содержит криптографический код форка (`apus/crypto`) и
обрабатывает недоверенные входные данные (HTTP/CGI, JSON, XML через libxml2).

Исследование #366 ([`docs/research/366-hardening-flags.md`](../research/366-hardening-flags.md)):
на Linux полный набор стоит +26 392 Б (amd64) и +62 904 Б (arm64) к base
того же коммита; к записанным baseline (сняты с более старого коммита,
3 412 776 и 3 302 312 Б) — +46 776 Б (amd64) и +62 904 Б (arm64) при лимите
102 400 Б; скорость и golden-тесты не меняются;
`_GLIBCXX_ASSERTIONS` несовместим с линковочной ловушкой `new_disabled()` в
upstream `parser3/src/include/pa_memory.h`; на macOS платформа уже включает
`FORTIFY_SOURCE=2`, stack protector basic и libc++ hardening, а ld64 отвергает
`-Wl,-z,...`.

## Решение

- **Linux — по умолчанию во всех сборках `apus build`** (независимо от
  профиля, без opt-out-флага): `-D_FORTIFY_SOURCE=3` с пробником компилятора
  (`=3 → =2 → без FORTIFY` с предупреждением, без падения; пробник
  компилируется с реальными оптимизационными `CFLAGS`, при `-O0` FORTIFY
  выключается) и `-fstack-protector-strong`. Компиляционные флаги идут в
  `CFLAGS` и `CXXFLAGS` (C-файлы дерева parser3 тоже), линковочные — в
  `LDFLAGS` (`-Wl,-z,relro,-z,now`).
- **macOS** — только `-fstack-protector-strong`: это единственное усиление
  сверх платформенных дефолтов (basic → strong); остальное уже включено SDK и
  libc++, а ld64 не принимает `-z`.
- **Другие платформы** — без изменений.
- **`_GLIBCXX_ASSERTIONS` не включается** до upstream-патча, который заменит
  `new_disabled()` на abort (#384).
- **Vendored-библиотеки** (libgc, pcre2, libxml2/xslt, rabbitmq-c, hiredis) не
  усиливаются: их CFLAGS задают собственные сборочные системы, а кэш `lib/`
  переиспользуется. Остаточный риск: libxml2 разбирает недоверенный XML без
  hardening.
- **Профиль сборки не меняется**: строка `build:` прежняя (`canonical_flags()`
  не трогается); `--print-config` дополнительно печатает `openssl:` и
  `gost-engine:` (ADR 0021); выбранный набор печатается в выводе сборки и
  пишется в `build/receipt.txt` строкой `hardening:`.
- **Size gate**: baseline перезаписывается по новым бинарникам в том же PR,
  чтобы лимит 102 400 Б снова отсчитывался от бинарника с hardening.

## Рассмотренные варианты

- **Опция `--harden` (opt-in)** — отклонена: флаг, который никто не включит;
  цена укладывается в действующий лимит, регрессий нет.
- **`-D_FORTIFY_SOURCE=2` вместо 3** — отклонена как основной уровень: на
  bookworm GCC 12.2 и glibc 2.36 дают уровень 3 (+4 160 Б против +64 Б у
  `=2`), а `=2` остаётся откатом для старых тулчейнов.
- **`_GLIBCXX_ASSERTIONS`** — отклонена до upstream-патча: сборка падает на
  линковке из-за ловушки `operator new` → `new_disabled()`.
- **Усиление vendored-библиотек в этом же PR** — отложено: требует пересборки
  кэша `lib/` и отдельного замера baseline.
- **Флаги на macOS** — отклонены: ld64 не принимает GNU `-Wl,-z,...`, а
  `FORTIFY_SOURCE` и libc++ hardening уже включены SDK; из добавок имеет смысл
  только `-fstack-protector-strong`.

## Последствия

- Бинарник Parser3 на Linux защищён от переполнения буферов в вызовах glibc,
  переполнения стека и подмены GOT; на macOS усилен stack protector.
- Baseline `docker/baseline-x86_64.txt` и `docker/baseline.txt` перезаписаны с
  hardening.
- Vendored-библиотеки остаются без hardening — отдельный кандидат на
  следующий тикет.
- Если задан `--with-build-warnings`, upstream добавляет
  `-D_FORTIFY_SOURCE=2` в `CXXFLAGS` после нашего `=3`; GCC предупреждает о
  переопределении макроса, сборка не падает.
