# OpenSSL обязателен, `cifra` удалена

**Статус:** superseded (заменён [ADR 0021](0021-vendored-openssl-gost.md))

**Дата:** 2026-12-15

**Дополнение от 2026-12-25 (T8b, ADR 0021):** OpenSSL 3.5 LTS и `gost-engine`
вендорятся в `lib_src/` и собираются `apus build` офлайн; системный OpenSSL и
`libssl-dev` больше не нужны. Решение ниже сохранено как история.

**Дополнение от 2026-12-25 (T8e, #523):** Argon2id переведён на `EVP_KDF`
`ARGON2ID` из вендорного OpenSSL 3.5.10 (ADR 0021); вендорный reference
Argon2 `parser3/src/lib/argon2` удалён. Решение «Argon2 остаётся vendored
навсегда» ниже сохранено как история (см. дополнение [ADR 0004](0004-argon2id-defaults.md)).

## Контекст

В ADR 0014 системный OpenSSL был opt-in альтернативой вендорной `cifra`.
Бенчмарк T68 и проверка на проде (T64–T68) подтвердили, что OpenSSL
существенно быстрее и стабильнее на прод-нагрузке и устраивает по текстам
ошибок. Держать две реализации примитивов в одном продукте больше не нужно:
это удваивает тестовую матрицу, сборку, документацию и риск расхождения
поведения.

При этом на серверах ещё есть Ubuntu 22.04 LTS с OpenSSL 3.0.2. Argon2 KDF
появился в OpenSSL только в 3.2, поэтому переход на OpenSSL не отменяет
необходимость vendored реализации Argon2id.

## Решение

- **OpenSSL ≥ 3.0 — обязательная системная зависимость.** `configure` и
  `apus build` всегда ищут system OpenSSL (через `pkg-config`, иначе
  `-lcrypto`) и проверяют линковкой ≥ 3.0; при отсутствии или старой версии —
  жёсткая ошибка. Флаги `--with-system-openssl` и `--with-openssl` удалены;
  при передаче старого флага `apus build`/`configure` выдаёт понятную ошибку,
  что OpenSSL всегда обязателен и флаг больше не нужен. Production profile
  остаётся `--strip --with-amqp --with-redis` без crypto-флага.
- **`cifra` удаляется полностью**: исходники, обёртка, тесты, ветки
  autotools/Makefile, CI, baseline и отдельный бенчмарк-профиль. Шов
  (`pa_apus_crypto_backend.h`, `namespace backend`) убирается: остаются
  `pa_apus_crypto.C` (формат P3C, genpassword, base64url) и
  `pa_apus_crypto_openssl.C` (тонкие обёртки OpenSSL); это организация файлов,
  а не выбор реализации. Возможный будущий переход на LibreSSL — вопрос
  сборки и совместимого API, отдельный слой в коде для этого не держится.
- **Токен `openssl` в версии остаётся видимым всегда** (`pa_version.h`,
  `PARSER_VERSION_WITH_FEATURES`), чтобы факт сборки с OpenSSL был виден в
  `bin/parser3 -h`.
- **Argon2 остаётся vendored PHC-реализацией навсегда.** В
  `parser3/src/lib/argon2` остаётся reference Argon2 `20190702` с
  `ARGON2_NO_THREADS`, а разбор и сборка PHC-строки — в
  `apus_crypto_policy`. На `EVP_KDF` Argon2 даже в OpenSSL ≥ 3.2 не
  переключаемся: одна детерминированная реализация и одинаковый результат на
  Ubuntu 22.04 (3.0.2) и новых хостах. Условий сборки «OpenSSL старый/новый»
  нет.
- **Windows**: OpenSSL обязателен и в unit-сборках MSVC/MinGW (без
  `cifra`-веток и переключателей `OPENSSL=1`/`WITH_OPENSSL=1`/аргумента
  `openssl`), и как предусловие полной сборки в T28. MSVC требует
  `OPENSSL_DIR` (headers, import library, `libcrypto-<major>-x64.dll`),
  MSYS2 использует `mingw-w64-x86_64-openssl`.
- **Версия OpenSSL в Parser3 (T71).** Публичный статический метод
  `^apus/crypto:openssl-version[]` без аргументов возвращает runtime-строку
  `OpenSSL_version(OPENSSL_VERSION)` (например,
  `OpenSSL 3.0.2 15 Mar 2022`) как tainted `String` — `new VString(...)`, как
  `curl:version`. Метод не возвращает compile-time строку, пути сборки,
  платформу, CPU и флаги компилятора: это лишнее раскрытие хоста.
- **Возможности OpenSSL API (для будущих тикетов).**
  - Версии: `OpenSSL_version(OPENSSL_VERSION)` (полная runtime-строка),
    `OpenSSL_version(OPENSSL_VERSION_STRING)` (только версия),
    `OpenSSL_version_num()`, `OPENSSL_version_major/minor/patch()`;
    compile-time — `OPENSSL_VERSION_TEXT`, `OPENSSL_VERSION_MAJOR/MINOR/PATCH`.
    Диагностические строки: `OPENSSL_CFLAGS`, `OPENSSL_BUILT_ON`,
    `OPENSSL_PLATFORM`, `OPENSSL_CPU_INFO`, каталоги и `OPENSSL_info()`.
  - Фич-листа одной функцией нет. Провайдеры перечисляются через
    `OSSL_PROVIDER_available()` / `OSSL_PROVIDER_get0_name()`, алгоритмы — через
    `EVP_KDF/MAC/CIPHER/MD_do_all_provided()` (и аналогичные для KEYMGMT,
    SIGNATURE и т.д.). Это объёмный вывод с деталями конфигурации хоста, поэтому
    отдельный публичный метод сейчас не вводится (T69/T71).
  - Уже используемые/доступные примитивы: AES-GCM/CBC и AES-KW через
    `EVP_CIPHER_fetch`; HKDF, PBKDF2, scrypt (и Argon2 в ≥ 3.2) через
    `EVP_KDF_fetch`; HMAC и SHA-2 через `EVP_MAC_fetch`/`EVP_MD_fetch`;
    `RAND_priv_bytes`/`RAND_bytes`; `CRYPTO_memcmp`; `OPENSSL_cleanse`;
    асимметрика и подписи — `EVP_DigestSign`/`EVP_DigestVerify`, разбор
    ключей PEM/DER, X.509.
  - Будущие тикеты (T8, T9, T10, T28) при реализации обязаны сначала
    проверить, покрывает ли OpenSSL нужное, и не тащить стороннюю библиотеку
    вместо доступной функции OpenSSL. Конкретные заметки добавлены в эти
    тикеты.
- **CI/baseline/бенчмарк.** Linux CI схлопывается в один job с production
  profile; Windows — один OpenSSL-прогон. Baseline остаётся один набор
  (`docker/baseline.txt`, `docker/baseline-x86_64.txt`) с `REF=apus-dev` и
  `build:` без crypto-флага. `docs/crypto-bench.md` сохраняет сравнительную
  таблицу `cifra` vs OpenSSL как исторический результат (с врезкой, что именно
  это сравнение стало причиной перехода); запускаемая часть
  (`unit/bench_apus_crypto.C`, `tools/bench-crypto.sh`, `docker/run-bench.sh`,
  информационный CI-шаг) становится OpenSSL-only с той же матрицей.

## Рассмотренные варианты

- **Оставить `cifra` или `--with-system-openssl` как opt-in.** Отклонено:
  прод подтвердил OpenSSL; две реализации дороже в поддержке и тестах.
- **Вендорить OpenSSL в `lib_src/`.** Отклонено: размер, тяжёлая сборка и
  постоянные security-обновления; системный OpenSSL уже есть на хостах.
- **Перейти на OpenSSL Argon2 при ≥ 3.2, а на 3.0 оставить vendored.**
  Отклонено: две ветки поведения и разный код на Ubuntu 22.04 и новых хостах;
  Argon2 не зависит от версии OpenSSL.
- **Оставить шов `namespace backend` под будущий LibreSSL.** Отклонено: шов
  без второй реализации — лишняя сущность; LibreSSL при необходимости решается
  на уровне сборки/совместимого API.
- **Публичный метод со списком провайдеров/алгоритмов.** Отклонено на сейчас:
  нет отдельной «фичи»-функции, вывод объёмный и раскрывает конфигурацию
  хоста; вопрос вернётся при реальной задаче.

## Последствия

- Сборка требует системных headers и `libcrypto` OpenSSL ≥ 3.0 (`libssl-dev`
  на Debian/Ubuntu); герметичность ADR 0006 относится к bundled-библиотекам
  из `lib_src/`, но больше не включает OpenSSL.
- В версии всегда присутствует токен `openssl`; `--with-system-openssl` и
  `--with-openssl` отвергаются с подсказкой.
- `pa_apus_crypto_backend.h`, `cifra` и `test_cifra_primitives.C` удалены;
  KAT, golden, wire-формат P3C/legacy, тексты ошибок ADR 0008 и гигиена
  секретов ADR 0013 не изменились.
- Argon2id остаётся vendored и собирается с `ARGON2_NO_THREADS`; ADR 0004
  дополнен причиной LTS.
- Baseline пересчитан под единственный OpenSSL-профиль; сравнительный
  бенчмарк сохранён как исторический документ, запускаемый бенчмарк —
  OpenSSL-only.
- Отдельные тикеты: T71 — `^apus/crypto:openssl-version[]`; T72 — замены
  `random_secure`/`equal_constant_time`/`wipe` на OpenSSL RAND,
  `CRYPTO_memcmp`, `OPENSSL_cleanse`.
