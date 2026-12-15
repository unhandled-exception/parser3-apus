# Гигиена секретов и открытого текста в памяти

**Статус:** accepted

**Дата:** 2026-12-11

## Контекст

Fork-классы `apus/*` держат в памяти секреты (вход HKDF, raw key), производные
ключи (PRK, `enc_key`, `mac_key`), открытый текст (`data`, результат decrypt,
padded plaintext) и пароли.

Parser3 использует process-global Boehm GC: `pa_strdup`, тела `String`/CORD и
`new(PointerFreeGC)` — это `GC_MALLOC_ATOMIC`, память при переиспользовании не
зануляется, GC по умолчанию выключен, `Request::~Request` ничего не чистит
(`include/pa_memory.h`, `main/pa_globals.C`, `main/pa_request.C`). Копии секретов
могут жить в процессе долго.

До T52 затирание было ручным: `wipe()` стоял в конце функций, а ранние
`fail()`/`throw` оставляли ключи и plaintext; `padded` в `seal()` не затирался
вообще. Новый error-путь снова мог забыть очистку.

## Модель угроз

- Защищаемся от остаточных копий секретов в куче и на стеке после выхода из
  функции: они могут попасть в core dump, swap или в переиспользованную память
  процесса.
- Не защищаемся от привилегированного чтения памяти процесса, от копий,
  которые создаёт фреймворк/GC, и от копий при return-by-value и реаллокации
  `std::string`.
- Секреты живут в памяти ограниченное время (вызов/запрос), но не зануляются на
  границе запроса.

## Non-goals

- Не чистим process-global GC-пул Parser3 и не меняем upstream `parser3/` ради
  этого.
- Не патчим vendored `cifra`.
- Не даём гарантию памяти для `ref/` (Python/Go).
- Не трогаем входные значения вызывающего и возвращённые результаты.

## Решение

- Best-effort: временные буферы, которыми владеет код Apus, затираются на
  **любом** выходе (`return`, `throw`, `fail()`) через `ScopedWipe`/
  `ScopedWipeBytes` из `pa_apus_crypto.h`.
- `wipe()`/`wipe_bytes()` пишут через `volatile`, чтобы компилятор не выбросил
  зануление; `wipe()` дополнительно очищает `std::string`.
- Классификация буферов:
  - **secret**: входной secret/raw key, производные ключи (PRK, `enc_key`,
    `mac_key`), открытый текст и padded plaintext, пароли, base64
    сгенерированного ключа, стековые копии ключевого материала;
  - **public**: IV/nonce, tag, ciphertext/envelope, заголовок P3C, имя charset,
    `key_info`.
- Secret-буфер нельзя освобождать присваиванием: сначала `wipe()`, затем
  `swap()` с новым значением.
- Входные значения вызывающего и возвращённые результаты (plaintext/файл,
  ciphertext, пароль, ключ) не затираются — ими владеет вызывающий.
- Правило обязательно для всех C++ fork-классов: `apus/crypto`,
  `apus/legacy`, будущих `apus/jwt`, `apus/gost` и новых
  шифров/режимов. Новый алгоритм или crypto backend обязан провести
  классификацию и покрыть secret-буферы guard'ами.
- Upstream `parser3/` не трогаем. `ref/` (Python/Go) вне гарантии памяти
  (managed/immutable bytes), но связан правилом T51 «данные не в ошибках».
- Vendored `cifra` не патчим.
- Для **crypto backend** «системный OpenSSL» (ADR 0014) действует та же
  best-effort модель:
  секреты, производные ключи и plaintext, которыми владеет Apus, остаются под
  `ScopedWipe`/`ScopedWipeBytes`; контексты OpenSSL (`EVP_CIPHER_CTX`,
  `EVP_KDF_CTX`, `EVP_MAC_CTX`, `EVP_MD_CTX`) освобождаются/сбрасываются на
  всех путях; явное затирание внутренних копий средствами OpenSSL — где
  доступно, но не гарантия Apus; сообщения ошибок не содержат OpenSSL error
  stack и данных.

## Остаточные риски

- GC heap: копии в атомарных блоках (`pa_strdup`, тела `String`/CORD) и копии
  фреймворка (`untaint` CORD, 128-байтовый `CORD_ec` на стеке,
  `Charset::transcode`), flat-кэш `String::Body`.
- Реаллокация/SSO `std::string`: затирается текущий буфер, не прежние.
- Return-by-value: локальные значения `hkdf_sha256`, `hmac_sha256`,
  `genpassword`, возвраты `secret_utf8`/`transcode_bytes` и временный
  `Opened` от `open()` — затирается только владелец; адаптер использует
  `open_into()`, чтобы не создавать временный `Opened`, а `cbc_no_iv_decrypt`
  отдаёт plaintext в guard через swap.
- Vendored cifra (только в `cifra`-сборке): `cf_sha256`, часть
  `cf_hmac_finish`, `cf_cbc` previous block; `cf_aes_finish`/`cf_hmac_finish`
  зачищают key schedule и HMAC state через `mem_clean`.
- **crypto backend** «системный OpenSSL» (только в OpenSSL-сборке):
  внутренние копии ключей и состояния в контекстах OpenSSL и провайдеров, их
  кэши и временные буферы Apus не контролирует и не гарантирует их затирание;
  освобождение/сброс контекстов выполняется на всех путях, явные
  cleansing-средства OpenSSL используются как best-effort.
- Core dumps, swap, `abort()`/`std::terminate` (деструкторы не выполняются).
- Входной secret и возвращённые результаты.

## Рассмотренные варианты

- Ручные `wipe()` в каждом `catch` и перед каждым `fail()`: отклонено — тот же
  класс бага, из-за которого появились дырки; новый error-путь легко забыть.
- Полная гарантия через secure allocator/zeroizing string и зануление GC-пула:
  отклонено — большой рефакторинг Parser3, вне скоупа fork-классов.
- Патчить vendored cifra: отклонено — конфликтует с обновлениями, наш скоуп —
  код Apus.
- Гарантия для Python/Go reference implementations: отклонено — managed
  memory/immutable bytes, они тестовые.

## Последствия

- `ScopedWipe`/`ScopedWipeBytes`/`wipe`/`wipe_bytes` живут в
  `pa_apus_crypto.h`; дубли `wipe()` удалены из адаптеров и ядра.
- Затираются: `padded` в `seal()`, ключи на error-путях `open()`, plaintext
  после `open()` и на ранних throw адаптеров, промежуточная строка
  `secret_utf8()`, стековый ключ `aes-genkey`, `password` и
  `RandomStream::buffer`, ключи/plaintext legacy.
- `open_into()` отдаёт plaintext через swap: без временного `Opened` в
  адаптере.
- Поведение и тексты ошибок не меняются; golden стабильны.
- Новые алгоритмы (включая Кузнечик-MGM) следуют правилу; требование добавлено
  в ADR 0010.
- Правило проверяется на code review; автоматического линтера нет.
