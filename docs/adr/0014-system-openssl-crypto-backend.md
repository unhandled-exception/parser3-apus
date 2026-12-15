# Системный OpenSSL как опциональный crypto backend

**Статус:** accepted

**Дата:** 2026-12-15

## Контекст

Ядро `pa_apus_crypto` использует вендорный `cifra`. В `cifra` по умолчанию
включена защита от cache side-channel (`CF_CACHE_SIDE_CHANNEL_PROTECTION=1`):
`sub_word()` обходит S-box через `select_u8x4()` для каждого байта. На проде
это заметно медленнее Go `crypto/aes` и Postgres/pgcrypto, которые используют
OpenSSL и аппаратные AES-NI/VAES/ARMv8 crypto.

При этом `cifra` — компактная герметичная зависимость без внешних требований,
а ADR 0006 закрепляет герметичную сборку из `lib_src/`. OpenSSL — крупная
библиотека с собственным циклом обновлений; вендоринг в `lib_src/` раздул бы
репозиторий и сборку. На linux-хостах прода OpenSSL уже есть (его использует
Postgres), поэтому системная линковка даёт тот же движок без вендоринга.
Windows-бинарников OpenSSL проект официально не публикует: есть только
исходники и сторонние сборки, поэтому Windows-контракт нужно описать отдельно.

## Решение

- Вводятся два взаимоисключающих **crypto backend** (термин в `GLOSSARY.md`):
  - `cifra` — по умолчанию; текущая герметичная сборка, поведение не меняется;
  - системный OpenSSL — только явный opt-in `--with-system-openssl`.
- `--with-system-openssl` — полноценная опция `apus build` (`--help`, разбор,
  `canonical_flags`, `--print-config`, `receipt.txt`, `build:`-строка baseline)
  и `AC_ARG_WITH(system-openssl)` в `parser3/configure.ac`. Требуется OpenSSL
  ≥ 3.0; линковка динамическая, `-lcrypto`. Если флаг передан, а OpenSSL
  отсутствует или слишком старый, `configure` завершается ошибкой — тихого
  отката на `cifra` нет. Без флага OpenSSL не ищется. Автоопределения нет.
- Вендоринга OpenSSL нет. Флаг `--with-openssl` (и `--with-openssl=*`) явно
  отвергается с подсказкой использовать `--with-system-openssl`.
- В OpenSSL-сборке `cifra` не компилируется и не линкуется вообще: AES-GCM,
  AES-CBC и legacy `cbc-no-iv`, HKDF-SHA256, HMAC-SHA256 и SHA-256 реализуются
  через OpenSSL EVP и provider-aware fetch-API (`EVP_CIPHER_fetch`,
  `EVP_KDF_fetch`, `EVP_MAC_fetch`, `EVP_MD_fetch`, `NULL` propq), чтобы
  уважать `openssl.cnf` и политику провайдеров. FIPS-специфичного кода нет.
- Ошибка OpenSSL/fetch в собранной с флагом программе — ошибка `apus/crypto`
  (статический текст по ADR 0008, без данных и OpenSSL error stack), без
  runtime-fallback на `cifra`.
- Инварианты для обоих backend'ов: wire-format P3C и legacy `cbc-no-iv`,
  KAT/golden, тексты ошибок, taint и контракт затирания секретов (ADR 0013) не
  меняются. В OpenSSL-режиме наши secret-буферы по-прежнему под `ScopedWipe`;
  контексты OpenSSL освобождаются/сбрасываются на всех путях, внутренние копии
  ключей и остаточные риски фиксируются в ADR 0013.
- Версия: при `WITH_OPENSSL` в `pa_version.h`/`PARSER_VERSION_WITH_FEATURES`
  добавляется токен ` openssl` (по образцу `amqp`/`redis`); в `cifra`-сборке
  строка версии не меняется.
- Production profile (`--strip --with-amqp --with-redis`) не меняется:
  `--with-system-openssl` добавляется в боевую команду сборки и отдельный
  CI-прогон; `cifra`-прогон остаётся. `docker/Dockerfile` для OpenSSL-прогона
  ставит `libssl-dev`.
- Size-gate: для профиля `--with-system-openssl` вводится отдельный baseline с
  тем же лимитом +100 KiB; `cifra`-baseline не ослабляется.
- Windows: официальных бинарников OpenSSL нет, есть исходники и сторонние
  сборки. В этой серии Windows unit-сборки MSVC/MinGW получают opt-in режим
  (`OPENSSL=1`/`WITH_OPENSSL=1`, `OPENSSL_DIR` с headers и import library);
  `WITH_OPENSSL` включает токен `openssl`; в рантайме требуется
  `libcrypto-<major>-x64.dll` рядом с `.exe`/в `PATH`, мажорная версия DLL
  должна совпадать с headers. Только обычная динамическая линковка с import
  library, без `LoadLibrary`/`GetProcAddress` и без fallback на `cifra`;
  отсутствие DLL — ошибка загрузчика ОС. CI использует MSYS2-пакет для MinGW и
  vcpkg для MSVC; сторонние installer'ы (например, Shining Light Productions)
  в CI не используются. `cifra` остаётся дефолтом Windows до отдельного
  решения об удалении. Полная Windows-сборка Parser3 (T28) переиспользует эту
  конфигурацию.
- Критерий успеха эксперимента: зелёные unit/KAT/golden в обоих режимах,
  байт-в-байт совпадение с эталоном; бенчмарк ядра `cifra` vs OpenSSL на
  матрице GCM/CBC/legacy × 128/256 бит × граничные размеры (0/1/15/16/17/63 B)
  и 64 B/1 KiB/16 KiB/1 MiB × seal/open, медианы `ns/op` и `MB/s`; паритет с
  Go/Postgres на прод-нагрузке. Бенчмарк не является блокирующим CI-гейтом.
- Удаление `cifra` целиком — отдельное решение/ADR после успешной проверки
  OpenSSL в проде (T69), не часть текущего цикла. Тогда OpenSSL станет
  обязательным/единственным backend'ом, в том числе на Windows, и способ
  поставки Windows headers/DLL будет решаться отдельно.

## Рассмотренные варианты

- **Вендорить OpenSSL в `lib_src/` и собирать статически (`--with-openssl`).**
  Отклонено: архив ~50+ MB, тяжёлая сборка, постоянные security-обновления и
  рост репозитория; на Windows всё равно нет официальных бинарников.
- **Сразу сделать OpenSSL единственным/обязательным backend'ом.** Отклонено:
  ломает герметичную сборку по умолчанию и Windows-путь до подтверждения
  выигрыша; сначала opt-in эксперимент.
- **Оставить OpenSSL только для AES, а HKDF/HMAC/SHA-256 на `cifra`.**
  Отклонено: выбран полный отказ от `cifra` в OpenSSL-сборке, иначе два
  backend'а смешиваются в одном бинаре и затрудняется будущее удаление `cifra`.
- **Автоопределение OpenSSL в `configure`.** Отклонено: сборка должна быть
  детерминированной; выбор backend'а — явный флаг.
- **Другие библиотеки (mbed TLS, BearSSL, AWS-LC и т.п.).** Отклонено на этапе
  выбора: новая зависимость и обновления; системный OpenSSL уже есть на
  прод-хостах (Postgres) и даёт те же аппаратные ядра. Компактные варианты
  остаются возможны отдельным решением, если понадобится герметичная
  альтернатива.
- **Отключить `CF_CACHE_SIDE_CHANNEL_PROTECTION` у `cifra`.** Отклонено: table
  lookup открывает cache-timing side channel; ускорять нужно аппаратным
  backend'ом, а не ослаблением защиты.
- **`LoadLibrary`/`GetProcAddress` для Windows-DLL.** Отклонено: сложный
  ABI/таблица символов и ошибки вместо обычной линковки; достаточно import
  library и стандартной зависимости загрузчика.

## Последствия

- Сборка с `--with-system-openssl` требует `libssl-dev`/headers при сборке и
  совместимый `libcrypto` в рантайме; сборка без флага остаётся герметичной и
  самодостаточной (`cifra`).
- `README`/`docs/crypto.md`/`docker/README.md` описывают флаг, требования,
  версию `openssl`, Windows `OPENSSL_DIR`/DLL и отсутствие fallback.
- CI получает отдельный OpenSSL-прогон и baseline; основной `cifra`-прогон и
  его baseline сохраняются.
- В OpenSSL-сборке версия содержит токен `openssl`; в `cifra`-сборке строка
  версии прежняя.
- Появляется бенчмарк `cifra` vs OpenSSL; решение об удалении `cifra`
  принимается отдельно после прод-валидации.
- ADR 0006 дополнен opt-in исключением для системного OpenSSL; ADR 0013 —
  гигиеной контекстов OpenSSL.
