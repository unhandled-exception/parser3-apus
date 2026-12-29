# Вендоринг OpenSSL 3.5 LTS и gost-engine

**Статус:** accepted

**Дата:** 2026-12-25

**Заменяет:** [ADR 0015](0015-openssl-sole-crypto.md)

**Изменено 2026-12-25 (#551):** методы `versions`, `gostAvailable` и `opensslVersion` удалены: версии и доступность провайдера отдаёт статическое поле `${apus/crypto:versions}` с полями `openssl`, `gostEngine` и `gostAvailable`; чтение поля лениво загружает провайдер. Инспектор `p3cInfo` переименован в `tokenInfo`.

**Дополнение 2026-12-29 (#671):** вендорная `libcrypto.so.3` собирается с
`shared no-tests no-apps no-docs`, то есть с полным экспортируемым ABI
OpenSSL 3.x; флаги, вырезающие символы или функциональность, запрещены.
Компактный набор с `no-ocsp` и другими `no-*` ломал системную
`libssl.so.3`, которую через `dlopen` загружает системный `libcurl`: она
делит SONAME `libcrypto.so.3` с вендорной и при загрузке получает её вместо
системной (`undefined symbol: OCSP_RESPID_free, version OPENSSL_3.0`).
`no-asm` остаётся только в MSVC-помощнике; раскладка `bin/lib` и `gostprov`
не меняются. Совместимость ABI проверяет `tools/apus/check-openssl-abi.sh`.

**Дополнение 2026-12-25 (T8c, #520):** ГОСТ Кузнечик-MGM (Кузнечик —
ГОСТ Р 34.12-2015, RFC 7801; MGM — Р 1323565.1.026-2019, RFC 9058) добавлен
в `apus/crypto` через `gostprov`; провайдер загружается лениво на первом
ГОСТ-вызове, путь в v1 — только от каталога бинарника (`OSSL_PROVIDER_set_default_search_path`
+ `OSSL_PROVIDER_load(NULL, "gostprov")`; `<dir>/lib` на Unix, каталог
`parser3.exe` на Windows), `default` загружается перед сменой пути. При
недоступном или несовместимом провайдере — статическая ошибка
`apus/crypto: GOST provider is not available` без пути и OpenSSL error stack.
Поле `gostAvailable` хеша `${apus/crypto:versions}` возвращает `false`, если
провайдер недоступен или несовместим; поля `openssl` (runtime) и `gostEngine`
(build-time версия вендорного `gost-engine` без `v`: v3.0.5 не реализует
`OSSL_PROV_PARAM_VERSION`) — tainted-поля hash. Метод `opensslVersion`
удалён.

## Контекст

ADR 0015 оставил OpenSSL обязательной системной зависимостью. Для T8 этого
недостаточно: нужен ГОСТ-провайдер (`gost-engine`), а будущие JWT/JWS/JWE
должны опираться на предсказуемый OpenSSL, одинаковый в CI, Docker и на
хостах. Системные версии различаются (Ubuntu 22.04 несёт 3.0.2, где нет
Argon2 KDF и других нужных функций), а сборка с системным `libssl-dev`
зависит от пакетов хоста и ломает офлайновую герметичность ADR 0006.

`gost-engine` v3.0.5 поставляется отдельным репозиторием с сабмодулем
`libprov` (CC0) и собирается CMake. Исходники поставщиков менять нельзя:
обновление OpenSSL должно быть заменой версии upstream-архива.

## Решение

- **Вендоринг.** В `lib_src/` лежат `openssl-3.5.10.tar.gz`,
  `gost-engine-3.0.5.tar.gz` и `libprov-d5d381f.tar.gz` (commit
  `d5d381f71c90fe0c91f861784b715b189554f1f2`). Суммы проверяются по
  `lib_src/SHA256SUMS`; версии, URL и лицензии описаны в
  `lib_src/README.md`, уведомления — в `lib_src/THIRD_PARTY_NOTICES.md`.
  Исходники не патчатся; `libprov` распаковывается в подкаталог `libprov`
  распакованного дерева `engine-3.0.5` при сборке.
- **Лицензии.** OpenSSL и `gost-engine` распространяются под Apache-2.0,
  `libprov` — под CC0-1.0. Это отдельные вендоренные компоненты, а не смена
  лицензии дерева: границы и уведомления дополнены в ADR 0016.
- **Сборка OpenSSL.** `./apus build` собирает OpenSSL из архива с
  `shared no-tests no-apps no-docs` (полный ABI, ниже); в поставку входит
  только `libcrypto`. `libssl` собирается только потому, что её
  требует `find_package(OpenSSL)` у CMake `gost-engine`, и в `bin/lib` не
  копируется. Системный OpenSSL, `pkg-config` и `libssl-dev` не
  используются; `cmake` и `perl` обязательны всегда. Старые флаги
  `--with-openssl` и `--with-system-openssl` отвергаются с подсказкой.
- **Windows и `no-asm`.** MSVC-помощник `tools/windows/build-openssl.cmd`
  собирает OpenSSL с тем же набором алгоритмов и флагов из
  `tools/apus/openssl-flags.txt`, но добавляет `no-asm`: в MSVC unit-сборке
  нет NASM, ассемблерные оптимизации там не нужны. Это ограничение сборочной
  площадки, а не отдельный профиль алгоритмов; MinGW-сборка использует общий
  набор без `no-asm`.
- **Сборка gost-engine.** CMake запускается с `OPENSSL_ROOT_DIR` на вендорный
  OpenSSL, `OPENSSL_ENGINES_DIR` (требуется CMake-проектом, даже при
  выключенном engine), `-DGOST_BUILD_ENGINE=OFF` и
  `-DGOST_BUILD_PROVIDER=ON`; собирается цель `gost_prov`. Без
  `no-apps` OpenSSL CLI не создаётся, поэтому `OPENSSL_PROGRAM-NOTFOUND` в
  выводе CMake ожидаем; сборке и загрузке провайдера CLI не нужен.
- **Набор флагов OpenSSL.**

  ```
  shared no-tests no-apps no-docs
  ```

  Вендорная `libcrypto.so.3` сохраняет полный экспортируемый ABI OpenSSL 3.x.
  Её SONAME совпадает с системной `libcrypto.so.3`, поэтому она должна
  экспортировать все OpenSSL-символы, которые запрашивают системные
  библиотеки, загружаемые в процесс через `dlopen` (прежде всего системная
  `libssl.so.3` из `libcurl`).
  Флаги, вырезающие символы или функциональность (`no-ocsp`, `no-srp`,
  `no-dtls`, `no-engine`, `no-legacy`, `no-*` алгоритмов и т. п.), запрещены.
  Включены EC-семейство целиком, потоки и thread-pool, secure-memory,
  DSO/module (нужны для загрузки `gostprov`), `argon2` и `blake2` (Argon2id,
  T8e), AES, SHA-2/HMAC/HKDF, RAND и полный набор TLS/OCSP/engine API.
  Флаг `no-deprecated` не применяется отдельно: на gost-engine v3.0.5 он
  ломает сборку, `EC_KEY` и `NID_grasshopper_ctr` недоступны.
- **Спайк T8b (Linux/arm64, Debian 12, gcc 12).** Сборка OpenSSL заняла
  около 36 с, `gost_prov` — около 3 с. После `strip`:

  | Сборка | `libcrypto` | `libssl` | `gostprov` |
  |---|---:|---:|---:|
  | только `no-tests no-apps no-docs` | 5 845 224 Б | 1 069 376 Б | 864 632 Б |
  | компактный набор | 4 139 384 Б | 675 224 Б | 864 632 Б |

  `gostprov.so` загружается через `OSSL_PROVIDER_load`,
  `EVP_CIPHER_fetch(NULL, "kuznyechik-mgm", NULL)` возвращает шифр с ключом
  32 байта и IV 16 байт, шифрование и тег работают. Из 11 C-тестов
  gost-engine 10 проходят; `test_pkcs12_rfc9337-with-provider` падает с
  `cipher has no object identifier` и на минимальном наборе флагов тоже
  (особенность OpenSSL 3.5.10 с провайдерным шифром, не следствие
  компактного набора). `no-deprecated` подтверждённо ломает сборку. Спайк
  сравнивал компактный набор; компактный набор отклонён дополнением #671,
  в текущем наборе только `shared no-tests no-apps no-docs`.
- **Раскладка.** Unix: `bin/parser3`, `bin/lib/libcrypto.so.3` (macOS —
  `libcrypto.3.dylib`) и `bin/lib/gostprov.so` (macOS — `gostprov.dylib`);
  RPATH бинарника — `$ORIGIN/lib` (`@loader_path/lib` на macOS), install
  name macOS-библиотеки — `@rpath/libcrypto.3.dylib`, RPATH провайдера —
  `@loader_path`/`$ORIGIN`. Windows: `bin/libcrypto-3-x64.dll` и
  `bin/gostprov.dll` рядом с `parser3.exe`. `--prefix` переносит весь `bin/`
  целиком; `bin/charsets/` и `auto.p` сборка не трогает, `bin/lib/`
  управляется сборкой. `tools/apus/check-links.sh` проверяет, что `libcrypto`
  динамически загружается из `bin/lib`, а не из системы (на macOS — ещё
  `@loader_path/lib` и install name).
- **Версии в строке версии.** `tools/apus/build.sh` берёт версии из имён
  вендорных архивов (`openssl-<ver>.tar.gz`, `gost-engine-<ver>.tar.gz`) и
  передаёт `APUS_OPENSSL_VERSION` и `APUS_GOST_ENGINE_VERSION`. `configure.ac`
  объявляет их макросами и на этапе настройки сверяет
  `OPENSSL_VERSION_STR` из `<openssl/opensslv.h>` с вендорной версией
  (C++ `static_assert`, работает без запуска). `pa_version.h` формирует
  токены `openssl/<ver>` и `gost-engine/<ver>` (без префикса `v`), например
  `openssl/3.5.10 gost-engine/3.0.5`; они компиляционные и присутствуют
  всегда. Доступность ГОСТ-провайдера и версии отдаёт статическое поле
  `${apus/crypto:versions}`: `openssl` (runtime) и `gostEngine` (build-time
  `3.0.5`) — tainted-поля hash, `gostAvailable` — clean `bool`; метод
  `opensslVersion` удалён. `--print-config` и `build/receipt.txt`
  фиксируют `openssl:` и `gost-engine:`.
- **CVE-политика.** Apus сам отслеживает security-релизы OpenSSL 3.5 LTS:
  обновляет архив в `lib_src/`, пересчитывает `SHA256SUMS`, дополняет
  `lib_src/README.md` и уведомления, пересобирает и прогоняет тесты,
  выпускает патч-релиз по ADR 0012. Порядок закреплён в
  `docs/agents/release.md`. Аналогично обновляется `gost-engine` при
  security-релизе. Вендоринг заодно открывает доступ к публичной
  криптографии OpenSSL для будущих JWT/JWS/JWE.
- **Инструменты.** `unit/Makefile`, `tools/lint-apus.sh`,
  `tools/bench-crypto.sh`, `tools/windows/build.sh`,
  `unit/build-msvc.cmd`, `tools/windows/build-openssl.cmd`, Docker/CI и
  `docker/run-in-container.sh` переведены на вендорный OpenSSL; системный
  `libssl-dev` не нужен. Общий сборщик OpenSSL для Unix-инструментов —
  `tools/apus/build-openssl.sh` (флаги и штамп версии — в
  `tools/apus/openssl-flags.txt`).
- **Границы T8b.** Публичные ГОСТ-методы (T8c) и `digest` (T8d) не входили
  в T8b; существующие AES, legacy, `tokenInfo`, Argon2id и golden остаются
  зелёными. T8c (#520) добавляет ГОСТ Кузнечик-MGM в `apus/crypto` и
  `${apus/crypto:versions}`; T8d (`digest`/Стрибог) остаётся отдельным
  тикетом. T8e (#523) переводит Argon2id на `EVP_KDF` `ARGON2ID` из этого
  OpenSSL и удаляет вендорный reference Argon2 (дополнение ADR 0004).

## Рассмотренные варианты

- **Оставить системный OpenSSL и ставить `gost-engine` отдельно.** Отклонено:
  версии OpenSSL на хостах различаются, сборка перестаёт быть герметичной и
  офлайновой, а ГОСТ-провайдер требует точной ABI и CMake-сборки.
- **Вендорить только `libcrypto` без `gost-engine`.** Отклонено: T8c/T8d
  требуют ГОСТ-провайдер, а его CMake-сборка заодно проверяет совместимость
  с вендорным OpenSSL.
- **Патчить `gost-engine` или OpenSSL под сборку.** Отклонено: обновление
  версии должно быть заменой архива; все требования CMake закрываются
  параметрами и раскладкой `libprov`.
- **Статическая `libcrypto`.** Отклонено: `gost-engine` — отдельный модуль
  провайдера, а поставка с `bin/lib` и RPATH проще и проверяемее.
- **Включить `no-deprecated` ради размера.** Отклонено: спайк показал, что
  gost-engine v3.0.5 не собирается без deprecated API.
- **Убрать `no-engine` и/или `no-legacy` на всякий случай (спайк T8b).**
  В спайке оставлены выключенными: он подтвердил сборку провайдера, загрузку
  и 10 из 11 тестов gost-engine; включение вернуло бы неиспользуемый код в
  размер. Дополнение #671 отклонило весь компактный набор, поэтому в текущем
  наборе оба флага не применяются.
- **Компактный набор флагов `no-*` ради размера.** Отклонён (#671): SONAME
  вендорной `libcrypto.so.3` совпадает с системной, поэтому она подменяет её
  для системных библиотек, загружаемых через `dlopen`; из-за вырезанных
  `no-ocsp` символов системная `libssl.so.3` из `libcurl` падает при загрузке.
  Цена полного ABI — около 1,7 МБ `libcrypto` после `strip` (таблица спайка).

## Последствия

- Репозиторий растёт примерно на 55 МБ архивами (в основном
  `openssl-3.5.10.tar.gz`); сборка OpenSSL добавляет около 40 с при холодном
  кэше `lib/openssl`.
- `libssl` и `gost-engine` engine-режим не поставляются; в поставке только
  `libcrypto` и `gostprov`.
- Вендорная `libcrypto.so.3` сохраняет полный экспортируемый ABI OpenSSL 3.x
  и совместима с системными библиотеками, рассчитанными на
  `libssl.so.3`/`libcrypto.so.3`; после `strip` `libcrypto` занимает около
  5,8 МБ.
- Обновление OpenSSL 3.5 LTS — замена архива и `SHA256SUMS`, затем `./apus
  build --verify` и тесты; security-обновления выходят патч-релизом Apus.
- Уведомления о лицензиях и границы смешанного лицензирования описаны в
  `lib_src/THIRD_PARTY_NOTICES.md` и ADR 0016.
- ADR 0015 переведён в статус superseded; ADR 0006 дополнен: герметичность
  снова включает OpenSSL.
