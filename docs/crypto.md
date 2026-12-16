# Класс `apus/crypto`: AES-GCM, AES-CBC, генерация секретов, OpenSSL и Argon2id

`apus/crypto` — статический класс Parser3 для аутентифицированного шифрования.
Динамически инстанцировать его нельзя: `^apus/crypto::create[]` и `^apus/crypto:create[]`
завершаются ошибкой, как у `math`.

Поддерживаются AES-GCM и AES-CBC с обязательной аутентификацией
(encrypt-then-MAC), генерация текстовых секретов `aes-genkey`/`genpassword`,
хеширование паролей Argon2id (`argon2id-crypt`), версия OpenSSL
(`openssl-version`) и инспектор метаданных P3C (`p3c-info`).

## OpenSSL

Ядро `pa_apus_crypto` работает с системным OpenSSL **≥ 3.0**; это
единственная криптобиблиотека Apus (см.
[ADR 0015](adr/0015-openssl-sole-crypto.md)). Вендорная реализация
удалена, флагов выбора crypto-библиотеки больше нет.

### Сборка

```sh
./apus build --strip --with-amqp --with-redis
```

- OpenSSL ≥ 3.0 — обязательная системная зависимость `configure`/`apus build`
  (headers и `libcrypto`; на Debian/Ubuntu пакет `libssl-dev`). `pkg-config`
  используется для поиска flags, если установлен; иначе применяется
  `-lcrypto`. Если OpenSSL отсутствует или слишком старый, `configure`
  завершается ошибкой — откатов и автоопределения нет.
- Production profile (`--strip --with-amqp --with-redis`) не меняется;
  crypto-флаг к нему не добавляется. Старые флаги `--with-system-openssl` и
  `--with-openssl` удалены и отвергаются с подсказкой, что OpenSSL всегда
  обязателен.
- AES-GCM, AES-CBC и legacy `cbc-no-iv`, HKDF-SHA256, HMAC-SHA256 и SHA-256
  реализованы через OpenSSL EVP/fetch API (`EVP_CIPHER_fetch`,
  `EVP_KDF_fetch`, `EVP_MAC_fetch`, `EVP_MD_fetch`, `NULL` propq). Политика
  провайдеров и `openssl.cnf` определяются OpenSSL; FIPS-специфичного кода
  нет.
- Ошибка OpenSSL/fetch — ошибка `apus/crypto` со статическим текстом
  (ADR 0008), без OpenSSL error stack.
- Случайность идёт только через OpenSSL RAND: `RAND_priv_bytes` для ключей
  `aes-genkey`, паролей `genpassword` и солей `argon2id-crypt`, `RAND_bytes`
  для IV/nonce `aes-encrypt`. Ошибка RAND —
  `apus/crypto: OpenSSL random generation failed` без OpenSSL error stack.
- CBC HMAC-тег сравнивается через `CRYPTO_memcmp`; `wipe`/`wipe_bytes`
  зачищают память через `OPENSSL_cleanse` (ADR 0013).
- Wire-формат P3C и legacy `cbc-no-iv`, KAT/golden, тексты ошибок, taint и
  контракт затирания секретов (ADR 0013) не изменились.
- В строке версии всегда есть токен `openssl` (`bin/parser3 -h`,
  `$env:PARSER_VERSION`).
- Argon2id остаётся vendored reference Argon2 с `ARGON2_NO_THREADS` и
  PHC-строкой, а не `EVP_KDF`: Argon2 KDF появился в OpenSSL только в 3.2, а
  на серверах есть Ubuntu 22.04 с OpenSSL 3.0.2 (ADR 0015, ADR 0004).

### Windows (unit-сборки)

Полная сборка Parser3 под Windows в этот раздел пока не входит (T28):
OpenSSL обязателен и для unit-сборок crypto core.

Официальных Windows-бинарников OpenSSL проект не публикует — есть только
исходники. Нужны headers, import library (`libcrypto.lib` или `crypto.lib`) и
`libcrypto-<major>-x64.dll` от OpenSSL ≥ 3.0 для x64, собранные совместимым
компилятором/CRT. Варианты поставки: vcpkg (`openssl:x64-windows`), MSYS2
(`mingw-w64-x86_64-openssl`) или сторонние сборки OpenSSL (локально
допустимы, если выполнены требования к версии и x64; в CI используются только
vcpkg и MSYS2).

MSVC (`unit\build-msvc.cmd`):

```bat
set "OPENSSL_DIR=C:\path\to\openssl"
unit\build-msvc.cmd
```

`OPENSSL_DIR` обязателен: каталог с `include\openssl\...` и
`lib\libcrypto.lib` (или `lib\crypto.lib`). DLL `libcrypto-<major>-x64.dll`
ищется в `bin\`, иначе должна быть в `PATH`. Скрипт проверяет заголовки
OpenSSL ≥ 3.0, импорт-библиотеку и имя DLL по мажорной версии заголовков,
копирует DLL в каталог тестовых `.exe` (если она в `OPENSSL_DIR\bin`), а при
отсутствии чего-либо падает с явной ошибкой. Аргументы-переключатели
(`openssl`, `OPENSSL=1`, `WITH_OPENSSL=1`) удалены.

MinGW/MSYS2 (`unit/Makefile`):

```sh
make -C unit test CC=gcc CXX=g++
```

Для пакета MSYS2 `mingw-w64-x86_64-openssl` этого достаточно: headers и import
library находятся в toolchain, DLL — в `/mingw64/bin` (в `PATH`). Если
OpenSSL установлен отдельно, задайте `OPENSSL_DIR` — каталог с `include/` и
`lib/` (в MSYS2 используйте POSIX-пути, например `/c/...`); `OPENSSL_LIBDIR`
переопределяет каталог import library, если он не `lib/`.

В обоих Windows-режимах:

- линковка обычная динамическая через import library; `LoadLibrary`/
  `GetProcAddress` не используются, fallback отсутствует;
- `libcrypto-<major>-x64.dll` должна быть рядом с тестовым `.exe` или в
  `PATH`; её отсутствие — ошибка загрузчика ОС;
- мажорная версия DLL должна совпадать с headers (для OpenSSL 3 —
  `libcrypto-3-x64.dll`); unit-тест сверяет runtime major с compile-time
  `OPENSSL_VERSION_MAJOR`;
- токен `openssl` в версии присутствует всегда.

Подробности решений — в [ADR 0015](adr/0015-openssl-sole-crypto.md),
[ADR 0006](adr/0006-hermetic-apus-build.md) (вендорные библиотеки и системный
OpenSSL) и [ADR 0013](adr/0013-secret-hygiene.md) (гигиена секретов).
Исторический сравнительный замер `cifra` vs OpenSSL и методика — в
[`docs/crypto-bench.md`](crypto-bench.md).

## Что такое AES и какие режимы поддерживаются

AES — симметричный блочный шифр: он шифрует данные блоками по 128 бит
и поддерживает ключи 128, 192 или 256 бит. Размер блока всегда 128 бит,
поэтому `$.bits` задаёт размер ключа, а не размер блока.

Сам AES шифрует только один блок и не определяет, как обрабатывать сообщение
целиком. Для этого используется режим. В Parser3 реализованы два:

- **GCM** — AEAD-режим: шифрование и аутентификация одним алгоритмом.
  Использует nonce 12 байт и tag 16 байт. Padding не нужен, длина ciphertext
  равна длине plaintext. Шифрование и проверка tag могут выполняться
  параллельно. Это режим по умолчанию.
- **CBC** — режим сцепления блоков. Требует IV 16 байт и PKCS#7 padding.
  Сам по себе CBC не аутентифицирует данные, поэтому Parser3 добавляет
  HMAC-SHA256 по `header | ciphertext` (encrypt-then-MAC). HMAC проверяется
  до расшифровки и снятия padding, чтобы не было padding oracle. CBC
  последовательный: каждый блок зависит от предыдущего.

| | GCM | CBC |
|---|---|---|
| Аутентификация | встроенная (AEAD) | HMAC-SHA256, encrypt-then-MAC |
| IV/nonce | 12 байт | 16 байт |
| Padding | нет | PKCS#7 |
| Tag | 16 байт | 32 байта |
| Что аутентифицируется | заголовок P3C как AAD | заголовок и ciphertext |
| Параллельность | есть | нет |
| Режим по умолчанию | да | нет |

В обоих режимах:

- IV/nonce генерируется OpenSSL `RAND_bytes()` и хранится в P3C-конверте;
  параметра `$.iv` нет.
- Из текстового `secret` ключи выводятся HKDF-SHA256; сам `secret`
  не является AES-ключом.
- Режим записан в конверте, поэтому `aes-decrypt` определяет его сам;
  `$.mode` есть только у `aes-encrypt`.
- Неверный secret, структурно валидная подмена заголовка (например IV),
  подмена ciphertext/tag и ошибка padding дают обезличенное
  `apus/crypto: P3C authentication failed: wrong secret or tampered envelope`. Подмена служебных байтов (`magic`,
  `version`, `algo`, `kdf`, `keybits`, `dtype`, длины) распознаётся до
  аутентификации и даёт конкретную структурную ошибку.

Не реализованы режимы ECB, CTR, CFB, OFB, XTS и асимметричные алгоритмы.
Для новых данных рекомендуется GCM; CBC поддержан для случаев, где нужен
именно CBC + HMAC.

## Методы

### `aes-encrypt`

```parser3
^apus/crypto:aes-encrypt[data;secret]
^apus/crypto:aes-encrypt[data;secret;
  $.mode[gcm|cbc]
  $.bits(128|192|256)
  $.format[base64url|base64]
  $.charset[...]
]
```

- `data` — строка или файл. Строка и текстовый файл шифруются как текст,
  бинарный файл — как binary.
- `secret` — непустая строка. Она нормализуется из `source` в UTF-8, а ключ
  выводится через HKDF-SHA256.
- `$.mode` — `gcm` (по умолчанию) или `cbc`; см. раздел о режимах выше.
- `$.bits` — размер ключа AES: `128`, `192` или `256`; по умолчанию `256`.
  Блок AES всегда 128 бит.
- `$.format` — `base64url` (по умолчанию) или `base64`. `base64url` — алфавит
  `A-Za-z0-9-_` без padding, токен безопасен в URL, cookie и JSON; `base64` —
  стандартный алфавит `+/` с padding, для обмена с внешними системами.
- `$.charset` — кодировка открытого текста внутри конверта, по умолчанию
  UTF-8; явное пустое значение также означает UTF-8 и допускается для binary-данных. Непустой `$.charset` для binary-данных запрещён. Непереводимые символы
  кодируются нативно, как в `Charset::transcode`: `&#N;` для BMP и `%XX`
  на каждый байт UTF-8 вне BMP. Строка с `\x00` не шифруется как String:
  сохраните такие данные в бинарный файл.
- IV/nonce генерируется OpenSSL `RAND_bytes()` и хранится в конверте: 12 байт для
  GCM, 16 для CBC. Параметра `$.iv` нет. Пользовательского `$.aad` тоже нет:
  AAD — служебный заголовок P3C; ciphertext и tag также аутентифицируются.
- CBC: PKCS#7 padding; HMAC-SHA256 (tag 32) по `header | ciphertext`,
  проверяется **до** расшифровки и распаковки padding; сравнение за
  постоянное время.
- Возвращает tainted токен P3C-конверта в выбранной кодировке.

Ошибки:

- неизвестный `$.mode` — `apus/crypto: mode must be gcm or cbc`;
- `$.format` не `base64url`/`base64` — `apus/crypto: only base64 or base64url format is supported`;
- нечисловой `$.bits` или вне диапазона `int` — `apus/crypto: bits must be 128, 192 or 256`;
- числовой `$.bits` не 128/192/256 — `apus/crypto: invalid P3C key size N; expected 128, 192 or 256`;
- `data` не строка/файл — `apus/crypto: data must be string or file`;
- NUL в String — `apus/crypto: string contains \x00...` (сохраните данные в бинарный файл);
- пустой `secret` — `apus/crypto: secret must not be empty`;
- неизвестный `$.charset` — `unknown charset` без имени charset в `Source`;
- неизвестная опция — `apus/crypto: called with invalid option`;
- `$.charset` вместе с binary — `apus/crypto: charset is not applicable to binary data`;
- ошибка OpenSSL RAND — `apus/crypto: OpenSSL random generation failed`.

### `aes-decrypt`

```parser3
^apus/crypto:aes-decrypt[data;secret]
^apus/crypto:aes-decrypt[data;secret;$.format[base64url|base64]]
```

- `data` — токен P3C-конверта от `aes-encrypt`.
- `secret` — тот же непустой `secret`, что при шифровании.
- `$.format` — `base64url` (по умолчанию) или `base64`; значение проверяется,
  но на чтении принимаются оба алфавита и padding, поэтому старые токены и
  копипаст из хранилища работают без флагов.
- Режим, длина ключа, IV, tag и charset берутся из конверта; `$.mode` у метода
  нет. Подмена служебных байтов распознаётся до аутентификации, подмена
  `body`/`tag` или неверный `secret` дают обезличенную ошибку.
- Возвращает tainted `String` или `VFile` того же типа, что шифровали. При
  расшифровке `String` с `\x00` отклоняется; для таких данных используйте
  binary-контейнер.

Ошибки:

- `$.format` не `base64url`/`base64` — `apus/crypto: only base64 or base64url format is supported`;
- неизвестная опция — `apus/crypto: called with invalid option`;
- битый base64 — `base64.format`: `Invalid base64 char on position N is detected in apus/crypto envelope`, `Unexpected '=' on position N is detected in apus/crypto envelope` или `Unexpected end of chars in apus/crypto envelope`;
- пустой конверт — `apus/crypto: P3C envelope is empty`;
- структурно битый конверт — `apus/crypto: bad P3C magic`, `... unsupported P3C version N; expected 1`, `... unknown P3C algorithm N`, `... unknown P3C KDF N`, `... invalid P3C key size N; expected 128, 192 or 256`, `... unknown P3C data type N`, `... invalid P3C IV length N; expected 12 for GCM or 16 for CBC`, `... invalid P3C tag length N; expected 16 for GCM or 32 for CBC`, `... truncated P3C envelope: need 1 more byte` / `... need N more bytes`;
- NUL в расшифрованном String — `apus/crypto: decoded string contains \x00`;
- неверный `secret` или подмена `header`/`body`/`tag` — `apus/crypto: P3C authentication failed: wrong secret or tampered envelope`.

### `aes-genkey`

```parser3
^apus/crypto:aes-genkey[]
^apus/crypto:aes-genkey(bits)
```

- `bits` — `128`, `192` или `256`; по умолчанию `256`.
- Возвращает clean-секрет из `bits/8` случайных байт в base64url без padding:
  128 бит — 22 символа, 192 — 32, 256 — 43.
- Секрет можно вставлять в `.p`/`auto.p`: алфавит `[A-Za-z0-9_-]`, без
  пробелов и спецсимволов Parser.

Ошибки:

- `bits` не `128`/`192`/`256`, нечисловой или вне диапазона `int` —
  `apus/crypto: bits must be 128, 192 or 256`;
- ошибка OpenSSL RAND — `apus/crypto: OpenSSL random generation failed`.

### `genpassword`

```parser3
^apus/crypto:genpassword[]
^apus/crypto:genpassword(length)
```

- `length` — 8..256; по умолчанию 20.
- Алфавит — `A-Z`, `a-z`, `0-9` и `!@#$%^*()-_=+[]{}:;,.?`; пробел, кавычки,
  backslash, `<`, `>` и `&` исключены.
- Гарантируется минимум один символ каждого класса — заглавная, строчная,
  цифра, спецсимвол; первый символ — всегда буква, чтобы пароль не выглядел
  как опция командной строки. Остальные позиции выбираются равномерно по
  всему алфавиту, затем хвост перемешивается, а первый символ остаётся
  буквой; выбор — с отбраковкой, без modulo bias, источник — OpenSSL
  `RAND_priv_bytes()`.
- `genpassword` не заменяет `aes-genkey`: там base64url-секрет для AES, здесь
  человекочитаемый пароль.
- Возвращает clean-строку.

Ошибки:

- `length` вне 8..256, нечисловая или вне диапазона `int` —
  `apus/crypto: length must be 8..256`;
- ошибка OpenSSL RAND — `apus/crypto: OpenSSL random generation failed`.

### `openssl-version`

```parser3
^apus/crypto:openssl-version[]
```

- Без аргументов, статический метод.
- Возвращает tainted `String` с runtime-версией OpenSSL из
  `OpenSSL_version(OPENSSL_VERSION)`, например `OpenSSL 3.0.2 15 Mar 2022`
  (как `^curl:version[]`).
- В строку не входят compile-time версия, пути сборки, платформа, CPU, флаги
  компилятора и списки провайдеров/алгоритмов.
- Ошибок нет.

Пример:

```parser3
$v[^apus/crypto:openssl-version[]]
$v
```

### `p3c-info`

```parser3
^apus/crypto:p3c-info[token]
```

Инспектор заголовка P3C-конверта: по base64-токену (строке или файлу) сообщает,
что внутри и каким методом расшифровывать, не требуя секрета и не расшифровывая
тело.

**Метаданные неаутентифицированы, пока не выполнен decrypt с секретом
(`aes-decrypt` или `kuz-decrypt`):** заголовок P3C лежит открыто и может быть
подменён. Используйте `p3c-info` только для отладки и маршрутизации, а для
проверки подлинности — соответствующий decrypt с секретом.

Возвращает hash:

| Поле | Значение |
|---|---|
| `version` | `1` |
| `algo` | `gcm`, `cbc`, `kuznyechik-mgm` или `unknown` |
| `algo_id` | `1`, `2`, `3` или `N` из заголовка |
| `mode` | `gcm`, `cbc`, `mgm` или `unknown` |
| `kdf` | `hkdf-sha256` или `unknown` |
| `kdf_id` | `1` или `N` из заголовка |
| `bits` | `128`, `192` или `256` |
| `dtype` | `string`, `text` или `binary` |
| `charset` | имя charset из конверта или пустая строка |
| `ivlen` | длина IV/nonce в байтах |
| `taglen` | длина tag в байтах |
| `bodylen` | длина тела конверта в байтах |
| `decrypt_method` | `aes-decrypt`, `kuz-decrypt` или `none` |

- Строковые поля (`algo`, `mode`, `kdf`, `dtype`, `charset`, `decrypt_method`)
  помечены как `L_TAINTED`, потому что пришли из недоверенного токена; числовые
  поля — clean.
- Неизвестные `algo`/`kdf` не являются ошибкой: `algo`/`mode`/`kdf` получают
  значение `unknown`, `algo_id`/`kdf_id` — фактический номер из заголовка,
  `decrypt_method` — `none`.
- Для `algo=3` (будущий `apus/gost`, Kuznyechik-MGM) возвращается
  `decrypt_method=kuz-decrypt`; для `algo=1/2` — `aes-decrypt`.
- Строчные значения `mode`/`bits`/`charset` можно передавать обратно в
  `aes-encrypt`: `$.mode[$info.mode]`, `$.bits[$info.bits]`,
  `$.charset[$info.charset]` (пустой `charset` означает UTF-8).
- `token` — base64url/base64 `String` или `VFile` (текстовый или бинарный).
  Принимаются оба алфавита, padding и whitespace.
- Тело конверта не расшифровывается и секрет не нужен.
- Документация ADR 0010: `decrypt_method` — только подсказка; подлинность
  заголовка подтверждает лишь успешный decrypt.

Ошибки:

- битый base64 — `base64.format` с контекстом `in apus/crypto envelope`;
- пустой токен — `apus/crypto: P3C envelope is empty`;
- обрезка заголовка/tag — `apus/crypto: truncated P3C envelope: ...`;
- неверные `magic`/`version`/`keybits`/`dtype`/`charset` — структурные ошибки
  ядра с префиксом `apus/crypto:`;
- неверные длины IV/tag для `algo=1/2/3` — `apus/crypto: invalid P3C IV length ...`
  / `apus/crypto: invalid P3C tag length ...` (для `algo=3` ожидается 16/16);
- неверный `bits` для `algo=3` — `apus/crypto: invalid P3C key size N; expected 256 for KUZNYECHIK-MGM`.

Пример:

```parser3
$secret[test-secret]
$token[^apus/crypto:aes-encrypt[hello P3C;$secret]]
$info[^apus/crypto:p3c-info[$token]]

$info.algo
$info.algo_id
$info.decrypt_method
$info.bodylen
```

### `argon2id-crypt`

```parser3
^apus/crypto:argon2id-crypt[password]
^apus/crypto:argon2id-crypt[password;$argon2id$]
^apus/crypto:argon2id-crypt[password;$argon2id$v=19$m=...,t=...,p=...$]
^apus/crypto:argon2id-crypt[password;$argon2id$v=19$m=...,t=...,p=...$<salt>]
^apus/crypto:argon2id-crypt[password;<полная хеш-строка>]
```

Хеширование и проверка паролей в стиле `math:crypt`. Второй аргумент —
хеш-строка Argon2id; метод возвращает её же в полном виде, а сравнение с
сохранённой делает вызывающий код. Хеш-строка самодостаточна: несёт версию,
параметры, соль и хеш — `$argon2id$v=19$m=...,t=...,p=...$<соль>$<хеш>`.
Стандартная форма такой строки известна как PHC (Password Hashing Competition);
её понимают другие реализации Argon2id, например PHP `password_verify`.

- Нет второго аргумента или он равен `$argon2id$` — дефолтные параметры и
  случайная соль.
- Неполная строка с параметрами без соли — заданные параметры и случайная соль.
- Неполная строка с солью без хеша — заданные параметры и соль, хеш 32 байта.
- Полная хеш-строка — параметры, соль и длина хеша берутся из строки, хеш
  пересчитывается, возвращается полная строка.
- Дефолт: `m=65536` КиБ (64 МиБ), `t=3`, `p=4`, хеш 32, соль 16, `v=19`.
  Это SECOND RECOMMENDED из RFC 9106; FIRST RECOMMENDED (`m=2` ГиБ, `t=1`,
  `p=4`) задаётся неполной хеш-строкой.
- `m` 16 МиБ..2 ГиБ и при генерации, и при валидации; `t` 1..10, `p` 1..8,
  соль 8..64, хеш 16..64.
- Неполная и полная строка тримятся по краям; пароль — нет, пробелы в нём значимы.
- Пароль нормализуется из `source` в UTF-8; пустой пароль — ошибка.
- Выход — clean-строка. Другие алгоритмы (`argon2i`, `argon2d`, `$2y$`) и
  `v != 19` отвергаются.
- Библиотека собрана с `ARGON2_NO_THREADS`: `p` учитывается, но обходы
  считаются последовательно. Результат совпадает с многопоточным Argon2id,
  платой за переносимость является время.

Рекомендованные профили: соль 128 бит и тег 256 бит во всех строках; дефолт —
первая строка.

| Хеш-строка (второй аргумент) | Расшифровка параметров | Источник рекомендации | Описание |
|---|---|---|---|
| `$argon2id$v=19$m=65536,t=3,p=4$` | 64 МиБ памяти, 3 итерации, 4 потока | [RFC 9106 §4](https://www.rfc-editor.org/rfc/rfc9106.html#section-4), SECOND RECOMMENDED — **дефолт класса** | Разумный выбор по умолчанию для обычного сервера: одна проверка пароля стоит ~64 МиБ и три прохода по памяти, что укладывается в доли секунды. Менять параметры без причины не нужно: они записаны в самой хеш-строке, поэтому старые записи продолжают проверяться со своими значениями даже после смены дефолта. |
| `$argon2id$v=19$m=2097152,t=1,p=4$` | 2 ГиБ памяти, 1 итерация, 4 потока | [RFC 9106 §4](https://www.rfc-editor.org/rfc/rfc9106.html#section-4), FIRST RECOMMENDED | Максимальная стоимость подбора для атакующего за счёт памяти: один вызов резервирует 2 ГиБ, поэтому подходит только выделенному серверу аутентификации с контролем одновременных проверок. Итерация одна — защита держится на объёме памяти, а не на числе проходов. |
| `$argon2id$v=19$m=47104,t=1,p=1$` | 46 МиБ памяти, 1 итерация, 1 поток | [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#argon2id) | Экономный по CPU вариант: одна итерация и 46 МиБ. `p=1` совпадает с нашей последовательной сборкой (`ARGON2_NO_THREADS`), поэтому нет ложного ожидания ускорения от потоков. Удобен при высоком потоке логинов и ограниченном CPU. |
| `$argon2id$v=19$m=19456,t=2,p=1$` | 19 МиБ памяти, 2 итерации, 1 поток | [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#argon2id), минимальная конфигурация | Минимум, который OWASP называет рекомендуемым: 19 МиБ и две итерации. Для контейнеров, маломощных инстансов и случаев, когда память важнее числа итераций. Ниже этого порога конфигурации в документированный набор не включаем. |

Во всех строках соль и хеш не указаны: соль генерируется случайной (16 байт),
хеш — 32 байта. Нижняя граница `m` (16 МиБ) не мешает ни одному профилю;
OWASP-конфигурации 12/9/7 МиБ ниже своего же минимума и не документируются.

Проверка полной хеш-строки с `m=2` ГиБ требует столько же памяти у процесса:
валидация допускает оба RFC-профиля, поэтому не проверяйте произвольные
хеш-строки из недоверенных источников без ограничения частоты запросов.

Ошибки:

- неверная хеш-строка — `apus/crypto: argon2id hash string must start with $argon2id$`;
- не `argon2id` — `apus/crypto: only argon2id is supported`;
- `v != 19` — `apus/crypto: argon2id version must be 19`;
- параметры вне лимитов — `apus/crypto: argon2id parameters are out of range: m 16384..2097152 KiB; t 1..10; p 1..8; salt 8..64; hash 16..64`;
- пустой пароль — `apus/crypto: password must not be empty`;
- пароль не UTF-8 при UTF-8 `source` — `apus/crypto: password is not valid UTF-8`;
- символ пароля не переводится в UTF-8 — `apus/crypto: password cannot be converted from the source charset to UTF-8`;
- ошибка OpenSSL RAND при генерации соли — `apus/crypto: OpenSSL random generation failed`.

## Общие правила ошибок

Адаптер добавляет префикс `apus/crypto: ` к своим сообщениям и к переведённым ошибкам ядра. Ошибки Parser3 (`unknown charset`, `base64.format`) сохраняют тип и базовый текст; `base64.format` дополняется контекстом (`in apus/crypto envelope`), `unknown charset` отдаётся без имени charset в `Source`. Числовые опции с нечисловым значением отвергаются статическим сообщением класса — `number.format` для `$.bits` и длин больше не используется.

### Данные в сообщениях об ошибках

Сообщения `apus/crypto` и `apus/legacy` не содержат `secret`, открытый текст и шифротекст/конверт: только имена полей, числа (версия, длины, позиция base64) и статические подсказки. Значения опций и аргументов не попадают в текст как есть: нечисловые строки отвергаются статическим сообщением, а числовые, но недопустимые значения могут называться (например, `invalid P3C key size 512`). `unknown charset` сохраняет тип и базовый текст без имени в `Source`. Строковые значения числовых опций и аргументов (`$.bits`, длина `aes-genkey`/`genpassword`) разбираются строго: только десятичные цифры с необязательным `-`; пробелы, `+` и hex-запись отвергаются. Числовые значения Parser3 приводятся к десятичной строке, поэтому hex-литерал `0x80` — это 128, а `128.5` отвергается. Инвариант закреплён golden `apus-008-crypto-error-privacy` и юнитом `test_errors_carry_no_data` в `unit/test_apus_crypto.C`.

## Примеры

```parser3
$secret[^apus/crypto:aes-genkey[]]

$token[^apus/crypto:aes-encrypt[hello P3C;$secret]]
$plain[^apus/crypto:aes-decrypt[$token;$secret]]
$plain

$cbc[^apus/crypto:aes-encrypt[hello P3C;$secret;$.mode[cbc]]]
^apus/crypto:aes-decrypt[$cbc;$secret]

$password[^apus/crypto:genpassword[]]
$long[^apus/crypto:genpassword(32)]
```

Пароль и его хеш-строка; сравнение делает вызывающий код:

```parser3
$password[^apus/crypto:genpassword[]]
$phc[^apus/crypto:argon2id-crypt[$password]]

^if(^apus/crypto:argon2id-crypt[$password;$phc] eq $phc){
  ok
}{
  wrong password
}
```

Два вызова `aes-encrypt` для одного текста дают разные конверты, потому что
IV каждый раз новый:

```parser3
$secret[test-secret]
$a[^apus/crypto:aes-encrypt[hello P3C;$secret]]
$b[^apus/crypto:aes-encrypt[hello P3C;$secret]]

^if($a eq $b){
  same
}{
  different
}
```

Явная кодировка и текстовый файл:

```parser3
$secret[test-secret]
$token[^apus/crypto:aes-encrypt[Привет;$secret;$.charset[windows-1251]]]
^apus/crypto:aes-decrypt[$token;$secret]

$file[^file::create[hello textfile;$.mode[text]]]
$token[^apus/crypto:aes-encrypt[$file;$secret]]
$decrypted[^apus/crypto:aes-decrypt[$token;$secret]]
$decrypted.text
```

Бинарный файл:

```parser3
$secret[test-secret]
$file[^file::create[raw bytes;$.mode[binary]]]
$token[^apus/crypto:aes-encrypt[$file;$secret]]
$decrypted[^apus/crypto:aes-decrypt[$token;$secret]]
$decrypted.size
```

Ошибки:

```parser3
$secret[test-secret]
$token[^apus/crypto:aes-encrypt[hello P3C;$secret]]

^try{
  ^apus/crypto:aes-decrypt[$token;wrong-secret]
}{
  $exception.handled(true)
  $exception.comment
}

^try{
  ^apus/crypto:aes-encrypt[x;$secret;$.bits[512]]
}{
  $exception.handled(true)
  $exception.comment
}

^try{
  ^apus/crypto:aes-encrypt[x;$secret;$.charset[unknown-charset]]
}{
  $exception.handled(true)
  $exception.comment
}

^try{
  ^apus/crypto::create[]
}{
  $exception.handled(true)
  $exception.comment
}
```

Неверный secret, подмена ciphertext/tag или структурно валидная подмена
заголовка дают обезличенное `apus/crypto: P3C authentication failed: wrong secret or tampered envelope`. Структурные
ошибки (`bad P3C magic`, `unsupported P3C version`, `unknown P3C algorithm`,
`unknown P3C KDF`, `key size`, `charset`, `data type`, длины) сообщаются
конкретно: где применимо — со значением и ожидаемым диапазоном, для magic и
charset — с указанием причины.

Для запуска примеров в CLI используйте `parser3 -f auto.p script.p`; если
пример использует `windows-1251`, charset должен быть подключён в `$CHARSETS`.

## Ограничения v1

- Шифрование выполняется in-memory; собственного лимита размера нет —
  полагайтесь на `$LIMITS` и ограничения веб-сервера.
- Секреты и открытый текст временно живут в памяти процесса: временные буферы
  затираются best-effort (`ScopedWipe`, ADR 0013), но копии в GC/фреймворке,
  core dumps и swap не гарантируются.
- Пользовательского AAD нет: AAD — служебный заголовок P3C; ciphertext и tag также аутентифицируются.
- `$.format` — `base64url` (по умолчанию) или `base64`; другие значения
  отвергаются. На чтении принимаются оба алфавита и padding.
- Класс не заменяет JWT/JWE/GOST и не является аудированным криптографическим
  модулем.
- `aes-encrypt` возвращает tainted токен (base64url или base64); `aes-decrypt` —
  tainted String или VFile.

## Формат P3C

Конверт собирается как

```
magic | version | algo | kdf | keybits | dtype |
charsetlen | charset | ivlen | iv | taglen | tag | body
```

| Поле | Размер | Значения | Назначение и правила |
|---|---:|---|---|
| `magic` | 3 | `P3C` | Идентификатор формата. При несовпадении — `bad P3C magic`. |
| `version` | 1 | `1` | Версия формата. Неизвестная версия — `unsupported P3C version N; expected 1`. |
| `algo` | 1 | `1` GCM, `2` CBC | Полный набор (шифр + режим + MAC): сейчас GCM и CBC для AES; длины IV/tag зависят от значения. Реестр и правила расширения — [ADR 0010](adr/0010-p3c-algorithm-registry.md). Другие значения — `unknown P3C algorithm N`. |
| `kdf` | 1 | `1` HKDF-SHA256 | Алгоритм вывода ключа. Другие значения — `unknown P3C KDF N`. |
| `keybits` | 2, big-endian | `128`, `192`, `256` | Размер AES-ключа. Входит в HKDF info. Другие значения — `invalid P3C key size N; expected 128, 192 or 256`. |
| `dtype` | 1 | `1` String, `2` VFile-text, `3` VFile-binary | Тип исходных данных; `aes-decrypt` восстанавливает тот же тип. Другие значения — `unknown P3C data type N`. |
| `charsetlen` | 1 | `0..63` | Длина имени charset. `0` означает UTF-8/default и обязателен для binary. |
| `charset` | `charsetlen` | `[A-Z0-9-]`, canonical | Кодировка открытого текста внутри конверта. Явный `UTF-8` канонизируется в `charsetlen=0`; для binary непустой charset запрещён. |
| `ivlen` | 1 | `12` GCM, `16` CBC | Длина IV/nonce. Должна соответствовать `algo`. |
| `iv` | `ivlen` | случайные байты | Генерируется OpenSSL `RAND_bytes()`; используется как nonce GCM или IV CBC и как salt для HKDF. |
| `taglen` | 1 | `16` GCM, `32` CBC | Длина тега аутентификации; должна соответствовать `algo` (`16` для GCM, `32` для CBC), иначе `invalid P3C tag length N; expected 16 for GCM or 32 for CBC`. |
| `tag` | `taglen` | байты | GCM: AES-GCM tag. CBC: HMAC-SHA256 по `header \| ciphertext`. |
| `body` | остаток | байты | Шифртекст. GCM: произвольная длина, включая 0. CBC: PKCS#7-padded ciphertext, длина кратна 16 и не равна 0. |

Прочитать заголовок без секрета и расшифровки позволяет
`^apus/crypto:p3c-info[token]` (см. раздел метода): метаданные
неаутентифицированы до успешного decrypt.

`header` — это `magic..taglen` включительно; `tag` и `body` в заголовок не
входят. Длина заголовка: `24 + charsetlen` для GCM и `28 + charsetlen` для
CBC. Общая длина конверта: `header + taglen + body`.

Правила расширения формата (`magic` — формат, `version` — раскладка, `algo` —
стабильный реестр полных наборов) зафиксированы в
[ADR 0010](adr/0010-p3c-algorithm-registry.md).

- GCM: AAD — `header`; tag 16 байт.
- CBC: HMAC-SHA256 по `header | ciphertext`; tag 32 байта; HMAC проверяется
  до расшифровки и снятия padding.
- Наружу конверт отдаётся по умолчанию в base64url без padding; `$.format[base64]`
  даёт стандартный алфавит с padding. При декодировании допускаются оба
  алфавита (в том числе смешанные), whitespace и padding, но не посторонние
  символы.
- Структурные ошибки полей сообщаются конкретно; подмена `body`/`tag`,
  структурно валидная подмена `header` или неверный secret дают обезличенное
  `apus/crypto: P3C authentication failed: wrong secret or tampered envelope`.

Примеры длин без charset (`charsetlen = 0`): GCM-256 String — заголовок 24,
tag 16; CBC-256 String — заголовок 28, tag 32, body 16 даже для пустого
plaintext.

Полное описание и решения по формату — в `docs/plan/parser3-apus.md` и
`docs/adr/`.

## Временный мост: `apus/legacy`

Класс `apus/legacy` читает и пишет данные, зашифрованные **до** Apus —
утилитой `aes-tool` (`encrypt -m cbc-no-iv -s base64`) или `pgcrypto`
(`encrypt(..., 'aes-cbc/pad:pkcs')`). Методы временные: после миграции класс
удаляется.

```parser3
^apus/legacy:pg-aes-encrypt[data;key]
^apus/legacy:pg-aes-decrypt[data;key]
```

- Формат: AES-CBC, **нулевой IV**, PKCS#7; конверт — только шифртекст в
  стандартном padded base64 (без переносов).
- `key` — сырые байты ровно 16, 24 или 32; длина выбирает AES-128/192/256.
  Это не `secret`: HKDF здесь не применяется.
- `data`, `key` и результат — **байты как есть**, без транскодирования
  (`$.charset` нет). Иначе байты `windows-1251`, зашифрованные утилитой,
  превратились бы в `&#N;`.
- Вывод детерминирован и **не имеет целостности**: одинаковый текст даёт
  одинаковый шифртекст, подмена не обнаруживается. Только для миграции, не
  для новых данных.

Миграция на P3C:

```parser3
# старые данные были байтами source charset (например, windows-1251)
$plain[^apus/legacy:pg-aes-decrypt[$legacy;$key]]
$token[^apus/crypto:aes-encrypt[$plain;$secret;$.charset[windows-1251]]]

# старые данные были UTF-8 байтами, source тоже UTF-8
$text[^apus/legacy:pg-aes-decrypt[$legacy;$key]]
$token[^apus/crypto:aes-encrypt[$text;$secret]]
```

Если старые байты были UTF-8, а source — `windows-1251`, текст после
`pg-aes-decrypt` будет выглядеть как mojibake: у Parser3 нет публичного метода
транскодирования произвольной строки, поэтому такие записи мигрируются
отдельным шагом (внешняя утилита или перезапись источника), и только затем
шифруются через `aes-encrypt`.

Ошибки: `apus/legacy: key must be 16, 24 or 32 bytes, got N`,
`apus/legacy: ciphertext is empty`,
`apus/legacy: ciphertext length must be a non-zero multiple of 16, got N`,
`apus/legacy: pg-aes-decrypt failed: bad padding (wrong key or corrupted data)`.
