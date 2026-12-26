# Класс `apus/crypto`

`apus/crypto` — статический класс Parser3 для аутентифицированного шифрования. Динамически инстанцировать его нельзя: `^apus/crypto::create[]` и `^apus/crypto:create[]` завершаются ошибкой, как у `math`.

Класс поддерживает AES-GCM и AES-CBC с обязательной аутентификацией (encrypt-then-MAC) и ГОСТ Кузнечик-MGM, генерирует секреты и пароли, хеширует и проверяет пароли Argon2id, считает дайджесты и HMAC, включая Стрибог-256/512, показывает заголовок конверта P3C по токену и сообщает версии OpenSSL и `gost-engine` и доступность ГОСТ-провайдера.

Краткий справочник методов в формате `operators`: [`apus_operators.txt`](apus_operators.txt), [`apus_operators.ru.txt`](apus_operators.ru.txt). Временный мост миграции legacy-данных описан в [`legacy.md`](legacy.md).

## Содержание

- [Методы](#методы)
  - [aesEncrypt](#aesencrypt)
  - [aesDecrypt](#aesdecrypt)
  - [gostEncrypt](#gostencrypt)
  - [gostDecrypt](#gostdecrypt)
  - [digest](#digest)
  - [genKey](#genkey)
  - [genPassword](#genpassword)
  - [tokenInfo](#tokeninfo)
  - [argonCrypt](#argoncrypt)
  - [argonVerify](#argonverify)
- [Поле `${apus/crypto:versions}`](#поле-apuscryptoversions)
- [Детали](#детали)
  - [Устройство шифрования](#устройство-шифрования)
  - [Argon2id](#argon2id)
  - [Формат P3C](#формат-p3c)
  - [Общие правила ошибок](#общие-правила-ошибок)
  - [OpenSSL и gostprov](#openssl-и-gostprov)
  - [Ограничения v1](#ограничения-v1)
  - [Примеры](#примеры)

## Методы

### aesEncrypt

```parser3
^apus/crypto:aesEncrypt[data;secret]
^apus/crypto:aesEncrypt[data;secret;
  $.mode[gcm|cbc]
  $.bits(128|192|256)
  $.format[base64url|base64]
  $.charset[...]
]
```

Метод шифрует строку или файл и возвращает tainted токен P3C в выбранной кодировке.

- `data` — строка или файл. Строку и текстовый файл класс шифрует как текст, бинарный файл — как binary.
- `secret` — непустая строка. Класс нормализует `secret` из `source` в UTF-8 и выводит ключ через HKDF-SHA256.
- `$.mode` — `gcm` (по умолчанию) или `cbc`; подробнее — в разделе [Устройство шифрования](#устройство-шифрования).
- `$.bits` — размер ключа AES: `128`, `192` или `256`; по умолчанию `256`. Блок AES всегда 128 бит. Значение передаётся строкой или числом; значение без строкового представления (`bool`, `hash`, `array`, `date`) отклоняется с `apus/crypto: bits must be 128, 192 or 256`.
- `$.format` — `base64url` (по умолчанию) или `base64`. `base64url` использует алфавит `A-Za-z0-9-_` без padding, поэтому токен безопасен в URL, cookie и JSON; `base64` использует стандартный алфавит `+/` с padding и подходит для обмена с внешними системами.
- `$.charset` — payload charset открытого текста внутри конверта, по умолчанию UTF-8. Явное пустое значение означает UTF-8 и допустимо для binary-данных. Для binary-данных непустой `$.charset` запрещён. Непереводимые символы класс кодирует нативно, как `Charset::transcode`: `&#N;` для BMP и `%XX` на каждый байт UTF-8 вне BMP. Строку с `\x00` нельзя шифровать как String: сохраните такие данные в бинарный файл.
- Значения опций исполняются как код Parser3; исключения из этого кода пробрасываются без изменений. `^break`, `^continue` и `^return` в значении опции запрещены, а изменение хеша опций во время выполнения значения даёт ошибку.
- OpenSSL генерирует IV/nonce через `RAND_bytes()` и хранит его в конверте: 12 байт для GCM, 16 для CBC. Параметра `$.iv` нет. Пользовательского `$.aad` тоже нет: AAD — служебный заголовок P3C; ciphertext и tag также аутентифицируются.
- В CBC класс добавляет PKCS#7 padding и HMAC-SHA256 (tag 32) по `header | ciphertext`. Класс проверяет HMAC до расшифровки и распаковки padding; сравнение идёт за постоянное время.

#### Исключения

| Условие | type | comment |
|---|---|---|
| `data` не строка и не файл | `parser.runtime` | `apus/crypto: data must be string or file` |
| Строка `data` содержит NUL | `parser.runtime` | `apus/crypto: string contains \x00; save to a binary file first` |
| Пустой `secret` | `parser.runtime` | `apus/crypto: secret must not be empty` |
| Неизвестная опция | `parser.runtime` | `apus/crypto: called with invalid option` |
| Строковый `$.mode` не `gcm` и не `cbc` | `parser.runtime` | `apus/crypto: mode must be gcm or cbc` |
| Строковый `$.format` не `base64url` и не `base64` | `parser.runtime` | `apus/crypto: only base64 or base64url format is supported` |
| `$.bits` — не строка, нечисловая строка или значение без строкового представления | `parser.runtime` | `apus/crypto: bits must be 128, 192 or 256` |
| Числовой `$.bits` не 128, 192 или 256 | `parser.runtime` | `apus/crypto: invalid P3C key size N; expected 128, 192 or 256` |
| Строковый `$.charset` — неизвестный charset | `parser.runtime` | `unknown charset` |
| Непустой `$.charset` для binary-данных | `parser.runtime` | `apus/crypto: charset is not applicable to binary data` |
| `^break`, `^continue` или `^return` в значении опции | `parser.runtime` | `apus/crypto: <skip> is not allowed in option value` (`<skip>` — `break`, `continue` или `return`) |
| Хеш опций изменён во время выполнения значения | `parser.runtime` | `apus/crypto: options hash was changed by an option value` |
| Ошибка OpenSSL RAND | `parser.runtime` | `apus/crypto: OpenSSL random generation failed` |
| Ошибка OpenSSL HKDF | `parser.runtime` | `apus/crypto: OpenSSL HKDF-SHA256 operation failed` |
| Ошибка OpenSSL шифрования | `parser.runtime` | `apus/crypto: OpenSSL cipher operation failed` |
| Ошибка OpenSSL HMAC (только CBC) | `parser.runtime` | `apus/crypto: OpenSSL HMAC-SHA256 operation failed` |
| Таймаут запроса во время выполнения или обработки опций | `parser.interrupted` | `response timeout (N s) exceeded` |

### aesDecrypt

```parser3
^apus/crypto:aesDecrypt[data;secret]
^apus/crypto:aesDecrypt[data;secret;$.format[base64url|base64]]
```

Метод расшифровывает AES-конверт P3C из токена P3C (строки или файла) и возвращает tainted `String` или `VFile` того же типа, что шифровали.

- `data` — токен P3C от `aesEncrypt`: строка или `VFile` (текстовый или бинарный); содержимое файла — base64/base64url-токен, как у `tokenInfo`. Тип результата определяет `dtype` из конверта, а не тип аргумента.
- Метод принимает только AES-конверты (`algo=1/2`); конверт `algo=3` (Кузнечик-MGM) расшифровывает `gostDecrypt`.
- `secret` — тот же непустой `secret`, что при шифровании.
- `$.format` — `base64url` (по умолчанию) или `base64`. Метод проверяет значение, но при чтении принимает оба алфавита и padding, поэтому старые токены и копипаст из хранилища работают без флагов.
- Конверт хранит режим, длину ключа, IV, tag и charset; `$.mode` у метода нет. Подмену служебных байтов класс распознаёт до аутентификации, подмена `body`/`tag` или неверный `secret` дают обезличенную ошибку.
- Значения опций исполняются как код Parser3; исключения из этого кода пробрасываются без изменений.
- При расшифровке класс отклоняет `String` с `\x00`; для таких данных используйте binary-контейнер.

#### Исключения

| Условие | type | comment |
|---|---|---|
| `data` не строка и не файл | `parser.runtime` | `apus/crypto: token must be string or file` |
| Строковый `$.format` не `base64url` и не `base64` | `parser.runtime` | `apus/crypto: only base64 or base64url format is supported` |
| Неизвестная опция, включая `$.mode`, `$.bits` и `$.charset` | `parser.runtime` | `apus/crypto: called with invalid option` |
| `^break`, `^continue` или `^return` в значении опции | `parser.runtime` | `apus/crypto: <skip> is not allowed in option value` |
| Хеш опций изменён во время выполнения значения | `parser.runtime` | `apus/crypto: options hash was changed by an option value` |
| Некорректный base64/base64url-токен | `base64.format` | `Invalid base64 char on position N is detected in apus/crypto envelope`; `Unexpected '=' on position N is detected in apus/crypto envelope`; `Unexpected end of chars in apus/crypto envelope` |
| Пустой конверт после декодирования | `parser.runtime` | `apus/crypto: P3C envelope is empty` |
| Пустой `secret` | `parser.runtime` | `apus/crypto: secret must not be empty` |
| Неизвестный алгоритм или конверт не AES (в том числе `algo=3`) | `parser.runtime` | `apus/crypto: unknown P3C algorithm N` |
| Неизвестный KDF | `parser.runtime` | `apus/crypto: unknown P3C KDF N` |
| Структурно битый конверт или обрезка токена | `parser.runtime` | см. таблицу [«Ошибки конверта P3C»](#ошибки-конверта-p3c) |
| Неверный `secret`, подмена `header`, `body` или `tag`, ошибка CBC padding | `parser.runtime` | `apus/crypto: P3C authentication failed: wrong secret or tampered envelope` |
| В конверте указан charset, неизвестный Parser3 | `parser.runtime` | `unknown charset` |
| В расшифрованном `String` есть NUL | `parser.runtime` | `apus/crypto: decoded string contains \x00` |
| Ошибка OpenSSL HKDF | `parser.runtime` | `apus/crypto: OpenSSL HKDF-SHA256 operation failed` |
| Ошибка OpenSSL шифрования | `parser.runtime` | `apus/crypto: OpenSSL cipher operation failed` |
| Ошибка OpenSSL HMAC (CBC-конверт) | `parser.runtime` | `apus/crypto: OpenSSL HMAC-SHA256 operation failed` |
| Таймаут запроса во время выполнения или обработки опций | `parser.interrupted` | `response timeout (N s) exceeded` |

### gostEncrypt

```parser3
^apus/crypto:gostEncrypt[data;secret]
^apus/crypto:gostEncrypt[data;secret;
  $.format[base64url|base64]
  $.charset[...]
]
```

Метод шифрует строку или файл алгоритмом ГОСТ Кузнечик-MGM и возвращает tainted токен P3C в выбранной кодировке.

- `data` — строка или файл; строка и текстовый файл шифруются как текст, бинарный файл — как binary. Тип входных данных записывается в `dtype` конверта, как у `aesEncrypt`.
- `secret` — непустая строка; нормализуется из `source` в UTF-8, ключ выводится через HKDF-SHA256.
- `$.format` — `base64url` (по умолчанию) или `base64`, как у `aesEncrypt`.
- `$.charset` — payload charset, по умолчанию UTF-8; для binary непустой charset запрещён. Значения опций исполняются как код; исключения из этого кода пробрасываются без изменений.
- Опций `$.mode`, `$.bits`, `$.algo`, `$.cipher` и `$.aad` нет: любая из них даёт `apus/crypto: called with invalid option`.
- IV/nonce 16 байт генерирует OpenSSL `RAND_bytes()`; старший бит обнуляется (MGM ICN), а конверт с установленным старшим битом IV отклоняется как структурная ошибка. Конверт содержит `algo=3`, `keybits=256`, `ivlen=16`, `taglen=16`; P3C-заголовок целиком передаётся как AAD, tag проверяется до записи открытого текста в результат.

#### Исключения

| Условие | type | comment |
|---|---|---|
| `data` не строка и не файл | `parser.runtime` | `apus/crypto: data must be string or file` |
| Строка `data` содержит NUL | `parser.runtime` | `apus/crypto: string contains \x00; save to a binary file first` |
| Пустой `secret` | `parser.runtime` | `apus/crypto: secret must not be empty` |
| Неизвестная опция, включая `$.mode`, `$.bits`, `$.algo`, `$.cipher` и `$.aad` | `parser.runtime` | `apus/crypto: called with invalid option` |
| Строковый `$.format` не `base64url` и не `base64` | `parser.runtime` | `apus/crypto: only base64 or base64url format is supported` |
| Строковый `$.charset` — неизвестный charset | `parser.runtime` | `unknown charset` |
| Непустой `$.charset` для binary-данных | `parser.runtime` | `apus/crypto: charset is not applicable to binary data` |
| `^break`, `^continue` или `^return` в значении опции | `parser.runtime` | `apus/crypto: <skip> is not allowed in option value` |
| Хеш опций изменён во время выполнения значения | `parser.runtime` | `apus/crypto: options hash was changed by an option value` |
| Ошибка OpenSSL RAND | `parser.runtime` | `apus/crypto: OpenSSL random generation failed` |
| Ошибка OpenSSL HKDF | `parser.runtime` | `apus/crypto: OpenSSL HKDF-SHA256 operation failed` |
| Провайдер `gostprov` недоступен | `parser.runtime` | `apus/crypto: GOST provider is not available` |
| Ошибка операции Кузнечик-MGM | `parser.runtime` | `apus/crypto: OpenSSL Kuznyechik-MGM operation failed` |
| Таймаут запроса во время выполнения или обработки опций | `parser.interrupted` | `response timeout (N s) exceeded` |

### gostDecrypt

```parser3
^apus/crypto:gostDecrypt[data;secret]
^apus/crypto:gostDecrypt[data;secret;$.format[base64url|base64]]
```

Метод расшифровывает конверт P3C с ГОСТ Кузнечик-MGM (`algo=3`) из токена P3C (строки или файла) и возвращает tainted `String` или `VFile` по `dtype` конверта.

- `data` — токен P3C (строка или `VFile` с токеном); конверт должен иметь `algo=3`. Тип результата определяет `dtype` конверта: tainted `String`, текстовый или бинарный `VFile`.
- `secret` — тот же непустой `secret`, что при шифровании.
- `$.format` — `base64url` (по умолчанию) или `base64`; проверяется так же, как у `aesDecrypt`; на чтении принимаются оба алфавита, padding и whitespace.
- Проверка заголовка и выбор алгоритма идут по таблице `algo`: длины IV/tag, допустимые `keybits` и integrity-схема заданы для каждого `algo`. Для `algo=3` ожидаются `keybits=256`, IV 16 байт и tag 16 байт; MGM tag проверяется до записи открытого текста в результат (провайдер расшифровывает в затираемый scratch-буфер), неверный secret или подмена заголовка/body/tag дают обезличенную ошибку.
- Значения опций исполняются как код Parser3; исключения из этого кода пробрасываются без изменений.
- Пустой plaintext допустим; `String` с `\x00` в результате отклоняется.

#### Исключения

| Условие | type | comment |
|---|---|---|
| `data` не строка и не файл | `parser.runtime` | `apus/crypto: token must be string or file` |
| Строковый `$.format` не `base64url` и не `base64` | `parser.runtime` | `apus/crypto: only base64 or base64url format is supported` |
| Неизвестная опция, включая `$.mode`, `$.bits` и `$.charset` | `parser.runtime` | `apus/crypto: called with invalid option` |
| `^break`, `^continue` или `^return` в значении опции | `parser.runtime` | `apus/crypto: <skip> is not allowed in option value` |
| Хеш опций изменён во время выполнения значения | `parser.runtime` | `apus/crypto: options hash was changed by an option value` |
| Некорректный base64/base64url-токен | `base64.format` | `Invalid base64 char on position N is detected in apus/crypto envelope`; `Unexpected '=' on position N is detected in apus/crypto envelope`; `Unexpected end of chars in apus/crypto envelope` |
| Пустой конверт после декодирования | `parser.runtime` | `apus/crypto: P3C envelope is empty` |
| Пустой `secret` | `parser.runtime` | `apus/crypto: secret must not be empty` |
| Неизвестный алгоритм или конверт не Кузнечик-MGM (в том числе `algo=1/2`) | `parser.runtime` | `apus/crypto: unknown P3C algorithm N` |
| Неизвестный KDF | `parser.runtime` | `apus/crypto: unknown P3C KDF N` |
| Структурно битый конверт или обрезка токена | `parser.runtime` | см. таблицу [«Ошибки конверта P3C»](#ошибки-конверта-p3c) |
| Неверный `secret` или подмена конверта | `parser.runtime` | `apus/crypto: P3C authentication failed: wrong secret or tampered envelope` |
| Провайдер `gostprov` недоступен | `parser.runtime` | `apus/crypto: GOST provider is not available` |
| В конверте указан charset, неизвестный Parser3 | `parser.runtime` | `unknown charset` |
| В расшифрованном `String` есть NUL | `parser.runtime` | `apus/crypto: decoded string contains \x00` |
| Ошибка OpenSSL HKDF | `parser.runtime` | `apus/crypto: OpenSSL HKDF-SHA256 operation failed` |
| Ошибка операции Кузнечик-MGM | `parser.runtime` | `apus/crypto: OpenSSL Kuznyechik-MGM operation failed` |
| Таймаут запроса во время выполнения или обработки опций | `parser.interrupted` | `response timeout (N s) exceeded` |

### digest

```parser3
^apus/crypto:digest[md5|sha1|sha256|sha512|streebog-256|streebog-512;
                    data;
                    $.format[hex|base64|file]
                    $.hmac[key|file]]
```

Метод считает дайджест строки или файла и возвращает его в выбранном формате; с опцией `$.hmac` он вычисляет HMAC по RFC 2104.

- `md5`, `sha1`, `sha256`, `sha512` берутся через OpenSSL `EVP_MD_fetch` с именами `MD5`, `SHA1`, `SHA256`, `SHA512`; `streebog-256` и `streebog-512` — хеш-функции ГОСТ Р 34.11-2012 (RFC 6986), они вызывают `md_gost12_256` и `md_gost12_512` из провайдера `gostprov`; провайдер загружается лениво при первом вызове Стрибога. Если провайдер отсутствует или несовместим, метод завершается ошибкой `apus/crypto: GOST provider is not available`.
- `md5` и `sha1` сохранены для паритета с `math:digest` и совместимости; для паролей, подписей и новых протоколов они криптографически слабы — используйте `sha256`, `sha512` или Стрибог.
- `data` — строка или `VFile`; байтовая семантика такая же, как у `math:digest` (`getData`): строка берётся сырыми байтами в source charset без транскодирования, файл — своим содержимым.
- `$.format` — `hex` (по умолчанию, нижний регистр), `base64` (стандартный алфавит с padding, без переносов) или `file` (бинарный `VFile`). Результат clean во всех форматах, включая `file`.
- `$.hmac` — ключ HMAC: строка или `VFile`. Пустой ключ допустим; ключ длиннее блока хеш-функции сначала хешируется по RFC 2104. Для `$.hmac` класс считает HMAC вручную по RFC 2104 поверх `EVP_MD`, полученного через `EVP_MD_fetch`: это одинаково работает с дайджестами default-провайдера OpenSSL и со Стрибогом из `gostprov` и не зависит от межпровайдерных особенностей `EVP_MAC`.
- Значения `$.format` и `$.hmac` исполняются как код; исключения из этого кода пробрасываются без изменений. `^break`, `^continue` и `^return` запрещены, изменение хеша опций во время обработки даёт ошибку.
- Неизвестные алгоритм, формат или опция отклоняются статическими сообщениями без эха пользовательского ввода. Порядок опций на результат не влияет.

**Отличия от `math:digest`.** `math:digest` поддерживает только `md5`, `sha1`, `sha256` и `sha512` и указывает отклонённые алгоритм и формат в `Source`/`Comment` (`must be ...`); при неверном типе `data` или `$.hmac` он отдаёт сообщение фреймворка (`parameter must be string or file`), а для `$.format[file]` возвращает tainted `VFile`. `apus/crypto:digest` поддерживает ещё и Стрибог, использует статические ошибки с префиксом `apus/crypto: ` без ввода пользователя и возвращает clean-результат во всех форматах. На `md5`/`sha1`/`sha256`/`sha512` байты результата и маска taint для hex/base64 совпадают с `math:digest`.

Пример:

```parser3
$token[^apus/crypto:digest[sha256;hello]]
$mac[^apus/crypto:digest[streebog-512;hello;$.hmac[key]]]
$file[^apus/crypto:digest[sha512;hello;$.format[file]]]
```

#### Исключения

| Условие | type | comment |
|---|---|---|
| Неизвестный алгоритм или первый аргумент не строка | `parser.runtime` | `apus/crypto: algorithm must be md5, sha1, sha256, sha512, streebog-256 or streebog-512` |
| `$.format` не строка, не `hex`, не `base64` и не `file` | `parser.runtime` | `apus/crypto: format must be hex, base64 or file` |
| Неизвестная опция | `parser.runtime` | `apus/crypto: called with invalid option` |
| `data` не строка и не файл | `parser.runtime` | `apus/crypto: data must be string or file` |
| `$.hmac` не строка и не файл | `parser.runtime` | `apus/crypto: hmac must be string or file` |
| `^break`, `^continue` или `^return` в значении опции | `parser.runtime` | `apus/crypto: <skip> is not allowed in option value` |
| Хеш опций изменён во время выполнения значения | `parser.runtime` | `apus/crypto: options hash was changed by an option value` |
| Провайдер `gostprov` недоступен для `streebog-*` | `parser.runtime` | `apus/crypto: GOST provider is not available` |
| Ошибка OpenSSL при дайджесте | `parser.runtime` | `apus/crypto: OpenSSL digest operation failed` |
| Ошибка OpenSSL при HMAC | `parser.runtime` | `apus/crypto: OpenSSL HMAC operation failed` |
| Таймаут запроса во время выполнения или обработки опций | `parser.interrupted` | `response timeout (N s) exceeded` |

### genKey

```parser3
^apus/crypto:genKey[]
^apus/crypto:genKey(bits)
```

Метод генерирует clean-секрет заданной длины и возвращает его в base64url без padding.

- `bits` — `128`, `192` или `256`; по умолчанию `256`.
- Секрет — `bits/8` случайных байт в base64url без padding: 128 бит — 22 символа, 192 — 32, 256 — 43.
- Вставляйте секрет в `.p`/`auto.p`: алфавит `[A-Za-z0-9_-]`, без пробелов и спецсимволов Parser.

#### Исключения

| Условие | type | comment |
|---|---|---|
| `bits` не 128, 192 или 256, нечисловой или вне диапазона `int` | `parser.runtime` | `apus/crypto: bits must be 128, 192 or 256` |
| Ошибка OpenSSL RAND | `parser.runtime` | `apus/crypto: OpenSSL random generation failed` |

### genPassword

```parser3
^apus/crypto:genPassword[]
^apus/crypto:genPassword(length)
```

Метод генерирует clean-пароль заданной длины из OpenSSL RAND и возвращает его строкой.

- `length` — 8–256; по умолчанию 20.
- Алфавит — `A-Z`, `a-z`, `0-9` и `!@#$%^*()-_=+[]{}:;,.?`; пробел, кавычки, backslash, `<`, `>` и `&` исключены.
- Метод гарантирует минимум один символ каждого класса — заглавную, строчную букву, цифру и спецсимвол — и всегда ставит букву первым символом, чтобы пароль не выглядел как опция командной строки. Остальные позиции выбираются равномерно по всему алфавиту, затем хвост перемешивается, а первый символ остаётся буквой. Выбор идёт с отбраковкой, без modulo bias; источник — OpenSSL `RAND_priv_bytes()`.
- `genPassword` не заменяет `genKey`: `genKey` даёт base64url-секрет для AES, `genPassword` — человекочитаемый пароль.

#### Исключения

| Условие | type | comment |
|---|---|---|
| `length` вне 8–256, нечисловой или вне диапазона `int` | `parser.runtime` | `apus/crypto: length must be 8..256` |
| Ошибка OpenSSL RAND | `parser.runtime` | `apus/crypto: OpenSSL random generation failed` |

### tokenInfo

```parser3
^apus/crypto:tokenInfo[token]
```

Метод показывает заголовок конверта P3C по токену P3C (строке или файлу): сообщает, что лежит внутри и каким методом расшифровывать данные, не требуя секрета и не расшифровывая тело.

**Метаданные неаутентифицированы, пока не выполнен decrypt с секретом (`aesDecrypt` или `gostDecrypt`):** заголовок P3C лежит открыто, и подменить его может любой. Используйте `tokenInfo` только для отладки и маршрутизации, а подлинность проверяйте соответствующим decrypt с секретом.

Возвращает hash:

| Поле | Значение |
|---|---|
| `version` | `1` |
| `algo` | `gcm`, `cbc`, `kuznyechik-mgm` или `unknown` |
| `algoID` | `1`, `2`, `3` или `N` из заголовка |
| `mode` | `gcm`, `cbc`, `mgm` или `unknown` |
| `kdf` | `hkdf-sha256` или `unknown` |
| `kdfID` | `1` или `N` из заголовка |
| `bits` | `128`, `192` или `256` |
| `dtype` | `string`, `text` или `binary` |
| `charset` | имя charset из конверта или пустая строка |
| `ivlen` | длина IV/nonce в байтах |
| `taglen` | длина tag в байтах |
| `bodylen` | длина тела конверта в байтах |
| `decryptMethod` | `aesDecrypt`, `gostDecrypt` или `none` |

- Строковые поля (`algo`, `mode`, `kdf`, `dtype`, `charset`, `decryptMethod`) помечены как `L_TAINTED`, потому что пришли из недоверенного токена P3C; числовые поля остаются clean.
- Класс не считает неизвестные `algo`/`kdf` ошибкой: `algo`/`mode`/`kdf` получают значение `unknown`, `algoID`/`kdfID` — фактический номер из заголовка, `decryptMethod` — `none`. Для неизвестного `algo` длины `keybits`, IV и tag не проверяются.
- Для `algo=3` (Кузнечик-MGM) метод возвращает `decryptMethod=gostDecrypt`; для `algo=1/2` — `aesDecrypt`.
- Строчные значения `mode`/`bits`/`charset` передавайте обратно в `aesEncrypt`: `$.mode[$info.mode]`, `$.bits[$info.bits]`, `$.charset[$info.charset]` (пустой `charset` означает UTF-8).
- `token` — base64url/base64 `String` или `VFile` (текстовый или бинарный). Метод принимает оба алфавита, padding и whitespace.
- Метод не расшифровывает тело конверта и не требует секрет.
- ADR 0010: `decryptMethod` — только подсказка; подлинность заголовка подтверждает лишь успешный decrypt.

Пример:

```parser3
$secret[test-secret]
$token[^apus/crypto:aesEncrypt[hello P3C;$secret]]
$info[^apus/crypto:tokenInfo[$token]]

$info.algo
$info.algoID
$info.decryptMethod
$info.bodylen
```

#### Исключения

| Условие | type | comment |
|---|---|---|
| `token` не строка и не файл | `parser.runtime` | `apus/crypto: token must be string or file` |
| Некорректный base64/base64url-токен | `base64.format` | `Invalid base64 char on position N is detected in apus/crypto envelope`; `Unexpected '=' on position N is detected in apus/crypto envelope`; `Unexpected end of chars in apus/crypto envelope` |
| Пустой токен после декодирования | `parser.runtime` | `apus/crypto: P3C envelope is empty` |
| Структурно битый конверт или обрезка токена | `parser.runtime` | см. таблицу [«Ошибки конверта P3C»](#ошибки-конверта-p3c); для неизвестного `algo` длины `keybits`, IV и tag не проверяются |

### argonCrypt

```parser3
^apus/crypto:argonCrypt[password]
^apus/crypto:argonCrypt[password;$argon2id$]
^apus/crypto:argonCrypt[password;$argon2id$v=19$m=...,t=...,p=...$]
^apus/crypto:argonCrypt[password;$argon2id$v=19$m=...,t=...,p=...$<salt>]
^apus/crypto:argonCrypt[password;<полная хеш-строка>]
```

Метод хеширует пароль в стиле `math:crypt`: второй аргумент — хеш-строка Argon2id, метод возвращает её же в полном виде. Для проверки сохранённого пароля используйте `argonVerify`. Хеш-строка самодостаточна: она несёт версию, параметры, соль пароля и хеш — `$argon2id$v=19$m=...,t=...,p=...$<соль>$<хеш>`. Стандартную форму такой строки называют PHC (Password Hashing Competition); её понимают другие реализации Argon2id, например PHP `password_verify`.

- Без второго аргумента или со значением `$argon2id$` метод берёт параметры по умолчанию и случайную соль.
- Неполная строка с параметрами без соли: метод берёт заданные параметры и случайную соль.
- Неполная строка с солью без хеша: метод берёт заданные параметры и соль, длина хеша — 32 байта.
- Полная хеш-строка: метод берёт параметры, соль и длину хеша из строки, пересчитывает хеш и возвращает полную строку.
- Параметры по умолчанию: `m=65536` КиБ (64 МиБ), `t=3`, `p=4`, хеш 32, соль 16, `v=19`. Это SECOND RECOMMENDED из RFC 9106; FIRST RECOMMENDED (`m=2` ГиБ, `t=1`, `p=4`) задаётся неполной хеш-строкой. Подробнее — в разделе [Argon2id](#argon2id).
- Метод обрезает пробелы по краям неполной и полной строки; пароль он не трогает — пробелы в пароле значимы.
- Метод нормализует пароль из `source` в UTF-8 и отклоняет пустой пароль.
- Выход — clean-строка. Другие алгоритмы (`argon2i`, `argon2d`, `$2y$`) и `v != 19` метод отвергает.
- Argon2id считается через `EVP_KDF` `ARGON2ID` с `threads=1`: `p` задаёт число полос (`lanes`), но обходы идут последовательно в одном потоке. Результат совпадает с многопоточным Argon2id.

#### Исключения

| Условие | type | comment |
|---|---|---|
| Формат PHC не распознан (в том числе строка не начинается с `$`) | `parser.runtime` | `apus/crypto: argon2id hash string must start with $argon2id$` |
| Алгоритм не `argon2id` | `parser.runtime` | `apus/crypto: only argon2id is supported` |
| `v != 19` | `parser.runtime` | `apus/crypto: argon2id version must be 19` |
| Параметры вне лимитов | `parser.runtime` | `apus/crypto: argon2id parameters are out of range: m 16384..2097152 KiB; t 1..10; p 1..8; salt 8..64; hash 16..64` |
| Пустой пароль | `parser.runtime` | `apus/crypto: password must not be empty` |
| Пароль не UTF-8 при UTF-8 `source` | `parser.runtime` | `apus/crypto: password is not valid UTF-8` |
| Символ пароля не переводится в UTF-8 | `parser.runtime` | `apus/crypto: password cannot be converted from the source charset to UTF-8` |
| Ошибка OpenSSL RAND при генерации соли | `parser.runtime` | `apus/crypto: OpenSSL random generation failed` |
| Ошибка OpenSSL Argon2id | `parser.runtime` | `apus/crypto: OpenSSL Argon2id operation failed` |
| Таймаут запроса во время выполнения | `parser.interrupted` | `response timeout (N s) exceeded` |

### argonVerify

```parser3
^apus/crypto:argonVerify[password;hash]
```

Метод проверяет пароль по сохранённой полной хеш-строке и возвращает `bool`: `true` при совпадении и `false` при неверном пароле. Вычисленный хеш сравнивается с хешем из строки за постоянное время через `CRYPTO_memcmp`, поэтому вызывающему коду не нужен `eq`.

- `hash` — только полная хеш-строка из пяти полей: `$argon2id$v=19$m=...,t=...,p=...$<соль>$<хеш>`. Неполная строка (пустая, `$argon2id$`, без соли пароля или без хеша) — исключение `apus/crypto: argon2id hash string must be complete`.
- Хеш-строка обрезается по краям (пробелы, табуляция, переводы строк), как у `argonCrypt`.
- Пароль нормализуется в UTF-8 по тем же правилам, что у `argonCrypt`; пустой пароль — исключение.
- Параметры, соль пароля и длина хеша берутся из строки; хеш заново вычисляется и затирается после сравнения (ADR 0013).

#### Исключения

| Условие | type | comment |
|---|---|---|
| Неполная хеш-строка: пустая, `$argon2id$`, без соли пароля или без хеша | `parser.runtime` | `apus/crypto: argon2id hash string must be complete` |
| Формат PHC не распознан (в том числе строка не начинается с `$`) | `parser.runtime` | `apus/crypto: argon2id hash string must start with $argon2id$` |
| Алгоритм не `argon2id` | `parser.runtime` | `apus/crypto: only argon2id is supported` |
| `v != 19` | `parser.runtime` | `apus/crypto: argon2id version must be 19` |
| Параметры вне лимитов | `parser.runtime` | `apus/crypto: argon2id parameters are out of range: m 16384..2097152 KiB; t 1..10; p 1..8; salt 8..64; hash 16..64` |
| Пустой пароль | `parser.runtime` | `apus/crypto: password must not be empty` |
| Пароль не UTF-8 при UTF-8 `source` | `parser.runtime` | `apus/crypto: password is not valid UTF-8` |
| Символ пароля не переводится в UTF-8 | `parser.runtime` | `apus/crypto: password cannot be converted from the source charset to UTF-8` |
| Ошибка OpenSSL Argon2id | `parser.runtime` | `apus/crypto: OpenSSL Argon2id operation failed` |
| Таймаут запроса во время выполнения | `parser.interrupted` | `response timeout (N s) exceeded` |

## Поле `${apus/crypto:versions}`

Статическое поле `${apus/crypto:versions}` возвращает hash с версиями и доступностью ГОСТ-провайдера. Фигурные скобки обязательны: без них `/` в имени класса читается как деление (ADR 0007).

- Каждое обращение возвращает новый hash: изменение полученного hash не влияет на следующие обращения.
- `openssl` — tainted `String` с runtime-версией вендорного OpenSSL из `OpenSSL_version(OPENSSL_VERSION)`, например `OpenSSL 3.5.10 ...`. В строку не входят compile-time версия, пути сборки, платформа, CPU, флаги компилятора и списки провайдеров/алгоритмов.
- `gostEngine` — tainted `String` с build-time версией вендорного `gost-engine` без префикса `v` (`3.0.5`). Runtime-версию провайдера прочитать нельзя: `gost-engine` v3.0.5 не реализует `OSSL_PROV_PARAM_VERSION`.
- `gostAvailable` — clean `bool`: `true`, если лениво загружен провайдер `gostprov` из каталога бинарника (`<dir>/lib/gostprov.so`/`gostprov.dylib` на Unix, `<exe dir>/gostprov.dll` на Windows) и в OpenSSL доступны `kuznyechik-mgm`, `md_gost12_256` и `md_gost12_512`; `false`, если провайдер отсутствует, не загружается или несовместим.
- Чтение поля лениво загружает провайдер. Путь провайдера в ответ и ошибки не попадает; исключений поле не бросает.

## Детали

### Устройство шифрования

AES — симметричный блочный шифр: он шифрует данные блоками по 128 бит и поддерживает ключи 128, 192 или 256 бит. Размер блока всегда 128 бит, поэтому `$.bits` задаёт размер ключа, а не размер блока.

Сам AES шифрует только один блок и не определяет обработку сообщения целиком. Для этого нужен режим. В Parser3 реализованы два режима:

- **GCM** — AEAD-режим: шифрует и аутентифицирует данные одним алгоритмом. Использует nonce 12 байт и tag 16 байт. Padding не нужен, длина ciphertext равна длине plaintext. Шифрование и проверка tag могут идти параллельно. Это режим по умолчанию.
- **CBC** — режим сцепления блоков. Требует IV 16 байт и PKCS#7 padding. CBC сам по себе не аутентифицирует данные, поэтому Parser3 добавляет HMAC-SHA256 по `header | ciphertext` (encrypt-then-MAC). Класс проверяет HMAC до расшифровки и снятия padding, чтобы не было padding oracle. CBC работает последовательно: каждый блок зависит от предыдущего.

| | GCM | CBC |
|---|---|---|
| Аутентификация | встроенная (AEAD) | HMAC-SHA256, encrypt-then-MAC |
| IV/nonce | 12 байт | 16 байт |
| Padding | нет | PKCS#7 |
| Tag | 16 байт | 32 байта |
| Что аутентифицируется | заголовок P3C как AAD | заголовок и ciphertext |
| Параллельность | есть | нет |
| Режим по умолчанию | да | нет |

В обоих режимах:

- OpenSSL генерирует IV/nonce через `RAND_bytes()` и хранит его в конверте P3C; параметра `$.iv` нет.
- Ключи из текстового `secret` выводит HKDF-SHA256; сам `secret` не служит AES-ключом.
- Конверт хранит режим, поэтому `aesDecrypt` определяет его сам; `$.mode` есть только у `aesEncrypt`.
- Неверный secret, структурно валидная подмена заголовка (например, IV), подмена ciphertext/tag и ошибка padding дают обезличенное `apus/crypto: P3C authentication failed: wrong secret or tampered envelope`. Подмену служебных байтов (`magic`, `version`, `algo`, `kdf`, `keybits`, `dtype`, длины) класс распознаёт до аутентификации и возвращает конкретную структурную ошибку.

Класс не поддерживает режимы ECB, CTR, CFB, OFB, XTS и асимметричные алгоритмы. Для новых данных рекомендуется GCM; CBC поддержан для случаев, где нужен именно CBC + HMAC.

#### ГОСТ Кузнечик-MGM

| Вариант | Нормативная основа |
|---|---|
| Кузнечик | ГОСТ Р 34.12-2015 (RFC 7801): блок 128 бит, ключ 256 бит |
| Магма | ГОСТ Р 34.12-2015 (RFC 8891): блок 64 бита, ключ 256 бит; в v1 не входит |
| MGM | Р 1323565.1.026-2019 (RFC 9058): AEAD-режим |
| Стрибог-256/512 | ГОСТ Р 34.11-2012 (RFC 6986): хеш-функция для `digest` |

Кузнечик — блочный шифр по ГОСТ Р 34.12-2015 (RFC 7801) с блоком 128 бит и ключом 256 бит. В `apus/crypto` доступен только набор **Кузнечик-MGM** (`algo=3`): AEAD-режим MGM по Р 1323565.1.026-2019 (RFC 9058), который шифрует и аутентифицирует данные одним вызовом. Параметры: IV/nonce 16 байт (MGM ICN, старший бит обнулён), tag 16 байт; AAD — заголовок P3C целиком. Ключ 256 бит выводится из `secret` через HKDF-SHA256 с info `P3C-GOST-KUZNYECHIK-MGM-256-v1` и salt = IV.

Составное имя «ГОСТ Кузнечик-MGM» означает шифр Кузнечик по ГОСТ Р 34.12-2015 в режиме MGM по Р 1323565.1.026-2019, а не то, что MGM — стандарт ГОСТ.

ГОСТ реализован через провайдер `gost-engine` v3.0.5, вендоренный вместе с OpenSSL; отдельного класса `apus/gost` нет. В v1 шифрование ГОСТ доступно только через `gostEncrypt`/`gostDecrypt`, хеширование — через `digest` с алгоритмами `streebog-256` и `streebog-512`; опций `$.algo` и `$.cipher` нет, Магма (ГОСТ Р 34.12-2015, RFC 8891) не входит. S-box Кузнечика в `gost-engine` табличный и не constant-time: для сценариев с жёстким требованием к боковым каналам нужен отдельный constant-time бюджет.

### Argon2id

Argon2id считается через OpenSSL `EVP_KDF` `ARGON2ID` из вендорного OpenSSL 3.5.10: `threads=1`, `lanes=p`, `iter=t`, `memcost=m`, `version=0x13`; вендорная reference-библиотека Argon2 удалена (ADR 0004). Поле `p` задаёт число полос (`lanes`), обходы идут последовательно в одном потоке; результат побайтно совпадает с многопоточным Argon2id.

Параметры и границы:

- `m` — от 16 МиБ (16384 КиБ) до 2 ГиБ (2097152 КиБ) и при генерации, и при валидации;
- `t` — 1–10; `p` — 1–8;
- соль — 8–64 байта, хеш — 16–64 байта (декодированные длины);
- по умолчанию: `m=65536` КиБ (64 МиБ), `t=3`, `p=4`, хеш 32, соль 16, `v=19`.

Рекомендованные профили: соль 128 бит и тег 256 бит во всех строках; дефолт — первая строка.

| Хеш-строка (второй аргумент) | Расшифровка параметров | Источник рекомендации | Описание |
|---|---|---|---|
| `$argon2id$v=19$m=65536,t=3,p=4$` | 64 МиБ памяти, 3 итерации, 4 полосы (`lanes`, последовательно) | [RFC 9106 §4](https://www.rfc-editor.org/rfc/rfc9106.html#section-4), SECOND RECOMMENDED — **дефолт класса** | Разумный выбор по умолчанию для обычного сервера: одна проверка пароля требует ~64 МиБ памяти и три прохода по ней, что укладывается в доли секунды. Меняйте параметры только при необходимости: хеш-строка хранит их сама, поэтому старые записи проверяются со своими значениями даже после смены дефолта. |
| `$argon2id$v=19$m=2097152,t=1,p=4$` | 2 ГиБ памяти, 1 итерация, 4 полосы (`lanes`, последовательно) | [RFC 9106 §4](https://www.rfc-editor.org/rfc/rfc9106.html#section-4), FIRST RECOMMENDED | Максимальная стоимость подбора для атакующего за счёт памяти: один вызов резервирует 2 ГиБ, поэтому профиль подходит только выделенному серверу аутентификации с контролем одновременных проверок. Итерация одна: защита держится на объёме памяти, а не на числе проходов. |
| `$argon2id$v=19$m=47104,t=1,p=1$` | 46 МиБ памяти, 1 итерация, 1 полоса (`lane`, последовательно) | [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#argon2id) | Экономный по CPU вариант: одна итерация и 46 МиБ. `p=1` — одна полоса (`lane`), считается последовательно, без ложного ожидания ускорения от потоков. Подходит при высоком потоке логинов и ограниченном CPU. |
| `$argon2id$v=19$m=19456,t=2,p=1$` | 19 МиБ памяти, 2 итерации, 1 полоса (`lane`, последовательно) | [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#argon2id), минимальная конфигурация | Минимум, который OWASP называет рекомендуемым: 19 МиБ и две итерации. Подходит для контейнеров, маломощных инстансов и случаев, когда память важнее числа итераций. Конфигурации ниже этого порога в документированный набор не входят. |

Во всех строках таблицы соль и хеш не указаны: метод генерирует случайную соль (16 байт) и хеш (32 байта). Нижняя граница `m` (16 МиБ) не мешает ни одному профилю; конфигурации OWASP 12/9/7 МиБ ниже минимума самого OWASP, поэтому в документацию они не входят.

Проверка полной хеш-строки с `m=2` ГиБ требует столько же памяти у процесса: валидация допускает оба RFC-профиля. Поэтому не проверяйте произвольные хеш-строки из недоверенных источников без ограничения частоты запросов.

### Формат P3C

Конверт P3C собирается в таком порядке:

```
magic | version | algo | kdf | keybits | dtype |
charsetlen | charset | ivlen | iv | taglen | tag | body
```

| Поле | Размер | Значения | Назначение и правила |
|---|---:|---|---|
| `magic` | 3 | `P3C` | Идентификатор формата. При несовпадении класс сообщает `bad P3C magic`. |
| `version` | 1 | `1` | Версия формата. Неизвестную версию класс отклоняет с `unsupported P3C version N; expected 1`. |
| `algo` | 1 | `1` GCM, `2` CBC, `3` Кузнечик-MGM | Полный набор (cipher + mode + MAC): GCM и CBC для AES, Кузнечик-MGM для ГОСТ; длины IV/tag, допустимые `keybits` и integrity-схема задаются таблицей по `algo`. Реестр и правила расширения — [ADR 0010](adr/0010-p3c-algorithm-registry.md). Другие значения дают `unknown P3C algorithm N`. |
| `kdf` | 1 | `1` HKDF-SHA256 | Алгоритм вывода ключа. Другие значения дают `unknown P3C KDF N`. |
| `keybits` | 2, big-endian | `128`, `192`, `256` | Размер ключа: у AES 128/192/256, у Кузнечика-MGM только 256. Входит в HKDF info. Другие значения дают `invalid P3C key size N; expected 128, 192 or 256` или `... expected 256 for KUZNYECHIK-MGM`. |
| `dtype` | 1 | `1` String, `2` VFile-text, `3` VFile-binary | Тип исходного значения; `aesDecrypt` восстанавливает тот же тип. Другие значения дают `unknown P3C data type N`. |
| `charsetlen` | 1 | `0..63` | Длина имени charset. `0` означает UTF-8/default и обязателен для binary. |
| `charset` | `charsetlen` | `[A-Z0-9-]`, canonical | Payload charset открытого текста внутри конверта. Явный `UTF-8` класс канонизирует в `charsetlen=0`; для binary непустой charset запрещён. |
| `ivlen` | 1 | `12` GCM, `16` CBC/Кузнечик-MGM | Длина IV/nonce. Должна соответствовать `algo`; у Кузнечика-MGM это MGM ICN 16 байт со старшим битом 0. |
| `iv` | `ivlen` | случайные байты | OpenSSL генерирует байты через `RAND_bytes()`; конверт использует их как nonce GCM, IV CBC или MGM ICN и как HKDF salt. У Кузнечика-MGM старший бит обнуляется. |
| `taglen` | 1 | `16` GCM/Кузнечик-MGM, `32` CBC | Длина тега аутентификации; должна соответствовать `algo` (`16` для GCM/Кузнечика-MGM, `32` для CBC), иначе `invalid P3C tag length N; expected 16 for GCM or 32 for CBC` или `... expected 16 for KUZNYECHIK-MGM`. |
| `tag` | `taglen` | байты | GCM: AES-GCM tag. CBC: HMAC-SHA256 по `header \| ciphertext`. Кузнечик-MGM: MGM tag по заголовку (AAD) и ciphertext. |
| `body` | остаток | байты | Шифртекст. GCM и Кузнечик-MGM: произвольная длина, включая 0. CBC: PKCS#7-padded ciphertext, длина кратна 16 и не равна 0. |

Метод `^apus/crypto:tokenInfo[token]` читает заголовок без секрета и расшифровки (см. раздел [tokenInfo](#tokeninfo)): метаданные остаются неаутентифицированными до успешного decrypt.

`header` — это `magic..taglen` включительно; `tag` и `body` в заголовок не входят. Длина заголовка: `24 + charsetlen` для GCM, `28 + charsetlen` для CBC и Кузнечика-MGM. Общая длина конверта: `header + taglen + body`.

[ADR 0010](adr/0010-p3c-algorithm-registry.md) фиксирует правила расширения формата (`magic` — формат, `version` — раскладка, `algo` — стабильный реестр полных наборов).

- GCM: AAD — `header`; tag 16 байт.
- CBC: HMAC-SHA256 по `header | ciphertext`; tag 32 байта; класс проверяет HMAC до расшифровки и снятия padding.
- Кузнечик-MGM: AAD — `header`; tag 16 байт; keybits 256; HKDF info `P3C-GOST-KUZNYECHIK-MGM-256-v1`, salt = IV; MGM tag проверяется до записи plaintext в результат.
- По умолчанию конверт кодируется в токен P3C в base64url без padding; `$.format[base64]` даёт стандартный алфавит с padding. При декодировании класс принимает оба алфавита (в том числе смешанные), whitespace и padding, но отвергает посторонние символы.
- Структурные ошибки полей класс сообщает конкретно; подмена `body`/`tag`, структурно валидная подмена `header` или неверный secret дают обезличенное `apus/crypto: P3C authentication failed: wrong secret or tampered envelope`.

Примеры длин без charset (`charsetlen = 0`): GCM-256 String — заголовок 24, tag 16; CBC-256 String — заголовок 28, tag 32, body 16 даже для пустого plaintext; Кузнечик-MGM String — заголовок 28, tag 16, body равен длине plaintext и может быть пустым.

Полное описание и решения по формату — в `docs/plan/parser3-apus.md` и `docs/adr/`.

### Общие правила ошибок

Адаптер добавляет префикс `apus/crypto: ` к своим сообщениям и к переведённым ошибкам ядра. Ошибки OpenSSL, включая ошибки загрузки/fetch и операций ГОСТ, переводятся в статический текст без OpenSSL error stack и пути к провайдеру (ADR 0008). Ошибки Parser3 (`unknown charset`, `base64.format`) сохраняют тип и базовый текст. `base64.format` получает контекст (`in apus/crypto envelope`), а `unknown charset` уходит без имени charset в `Source`. Если числовая опция получает нечисловую строку или значение без строкового представления (`bool`, `hash`, `array`, `date`), класс возвращает статическое сообщение класса; `number.format` для `$.bits` и длин больше не используется.

В таблицах методов указаны `$exception.type` и `$exception.comment`; `$exception.source` равен имени вызванного метода. В строках с `apus/crypto: <skip> is not allowed in option value` под `<skip>` понимается `break`, `continue` или `return`. Ошибки фреймворка Parser3 о числе и типах параметров и форме вызова (например, `native method of 'apus/crypto' accepts ...`) возникают до входа в класс и в таблицы не входят. Ошибки из пользовательского кода в значении опции пробрасываются как есть и в таблицах не перечислены.

Методы `aesEncrypt`, `aesDecrypt`, `gostEncrypt`, `gostDecrypt`, `digest`, `argonCrypt` и `argonVerify` уважают прерывание запроса: при таймауте возникает исключение `parser.interrupted` с комментарием `response timeout (N s) exceeded`. У методов с опциями таймаут также может сработать во время выполнения кода значения опции.

#### Ошибки конверта P3C

Эти ошибки возникают при разборе токена в `aesDecrypt`, `gostDecrypt` и `tokenInfo`. Тексты приведены без вариантов, зависящих от алгоритма; в скобках указано, где вариант применим.

| Условие | type | comment |
|---|---|---|
| Обрезка конверта в любом поле | `parser.runtime` | `apus/crypto: truncated P3C envelope: need 1 more byte`; `apus/crypto: truncated P3C envelope: need N more bytes` |
| Неверный `magic` | `parser.runtime` | `apus/crypto: bad P3C magic` |
| Неподдерживаемая версия | `parser.runtime` | `apus/crypto: unsupported P3C version N; expected 1` |
| Неверный `keybits` для известного `algo` | `parser.runtime` | `apus/crypto: invalid P3C key size N; expected 128, 192 or 256` (AES); `apus/crypto: invalid P3C key size N; expected 256 for KUZNYECHIK-MGM` (`algo=3`) |
| Неизвестный `dtype` | `parser.runtime` | `apus/crypto: unknown P3C data type N` |
| Длина имени charset больше 63 | `parser.runtime` | `apus/crypto: P3C charset name is too long` |
| Непустой charset при binary | `parser.runtime` | `apus/crypto: binary payload must not carry a charset` |
| Неверные символы имени charset | `parser.runtime` | `apus/crypto: invalid P3C charset name` |
| Явный `UTF-8` в заголовке | `parser.runtime` | `apus/crypto: non-canonical UTF-8 charset name` |
| Неверная длина IV для известного `algo` | `parser.runtime` | `apus/crypto: invalid P3C IV length N; expected 12 for GCM or 16 for CBC` (AES); `apus/crypto: invalid P3C IV length N; expected 16 for KUZNYECHIK-MGM` (`algo=3`) |
| У Кузнечик-MGM установлен старший бит MGM ICN | `parser.runtime` | `apus/crypto: invalid P3C IV: MGM ICN high bit must be zero` |
| Неверная длина tag для известного `algo` | `parser.runtime` | `apus/crypto: invalid P3C tag length N; expected 16 for GCM or 32 for CBC` (AES); `apus/crypto: invalid P3C tag length N; expected 16 for KUZNYECHIK-MGM` (`algo=3`) |

`tokenInfo` не проверяет `keybits`, длины IV и tag, если `algo` неизвестен; неизвестные `algo` и `kdf` для него не ошибка. `aesDecrypt` и `gostDecrypt` дополнительно отклоняют конверт с чужим или неизвестным `algo` (`apus/crypto: unknown P3C algorithm N`) и неизвестным `kdf` (`apus/crypto: unknown P3C KDF N`).

#### Данные в сообщениях об ошибках

Сообщения `apus/crypto` и `apus/legacy` не содержат `secret`, открытый текст, шифротекст и токен P3C: только имена полей, числа (версия, длины, позиция base64) и статические подсказки. Значения опций и аргументов не попадают в текст как есть: нечисловые строки получают статическое сообщение, а числовые, но недопустимые значения могут называться (например, `invalid P3C key size 512`). `unknown charset` сохраняет тип и базовый текст без имени в `Source`. Класс строго разбирает строковые значения числовых опций и аргументов (`$.bits`, длина `genKey`/`genPassword`): принимает только десятичные цифры с необязательным `-`; пробелы, `+` и hex-запись отвергает. Parser3 приводит числовые значения к десятичной строке, поэтому hex-литерал `0x80` означает 128, а `128.5` отклоняется. Значение без строкового представления (`bool`, `hash`, `array`, `date`) класс не приводит к числу: `$.bits` получает статическое сообщение `apus/crypto: bits must be 128, 192 or 256`. Инвариант закрепляют golden `apus-008-crypto-error-privacy`, `apus-016-crypto-digest` и юнит `test_errors_carry_no_data` в `unit/test_apus_crypto.C`.

### OpenSSL и gostprov

Ядро `pa_apus_crypto` работает с вендорным OpenSSL **3.5.10** (ветка 3.5 LTS) и `gost-engine` v3.0.5 из `lib_src/` (см. [ADR 0021](adr/0021-vendored-openssl-gost.md)). OpenSSL — единственная криптобиблиотека Apus: вендорную реализацию `cifra` удалили, а системный OpenSSL больше не ищется; флагов выбора crypto-библиотеки нет.

#### Сборка

```sh
./apus build --strip --with-amqp --with-redis
```

- `./apus build` собирает вендорные OpenSSL 3.5.10 и `gost-engine` v3.0.5 из `lib_src/` (архивы сверяются по `SHA256SUMS`); системный OpenSSL и `libssl-dev` не нужны. `cmake` и `perl` обязательны всегда. Сборка идёт офлайн; версия OpenSSL в заголовках сверяется с версией вендорного архива (`OPENSSL_VERSION_STR`), а `configure` без `OPENSSL_DIR` из `apus build` завершается ошибкой — откатов и автоопределения нет. Описание остальных флагов сборки — в [`apus-script.md`](apus-script.md).
- Production profile (`--strip --with-amqp --with-redis`) остаётся прежним, crypto-флаг в него не входит. Старые флаги `--with-system-openssl` и `--with-openssl` удалены: сборка отвергает их и подсказывает, что OpenSSL вендорится и собирается всегда.
- Runtime-раскладка на Unix: `bin/parser3` и `bin/lib/libcrypto.so.3` (macOS — `libcrypto.3.dylib`) + `bin/lib/gostprov.so` (`gostprov.dylib` на macOS); RPATH указывает на `$ORIGIN/lib` (macOS — `@loader_path/lib`). `libssl` собирается только для CMake `gost-engine` и в поставку не входит. `--prefix` переносит весь `bin/` целиком; `bin/charsets/` и `auto.p` сборка не трогает, `bin/lib/` управляется сборкой.
- AES-GCM, AES-CBC и legacy `cbc-no-iv`, ГОСТ Кузнечик-MGM, HKDF-SHA256 и HMAC-SHA256 работают через OpenSSL EVP/fetch API (`EVP_CIPHER_fetch`, `EVP_KDF_fetch`, `EVP_MAC_fetch`, `NULL` propq); имя дайджеста `SHA256` передаётся в HKDF и HMAC строкой, без отдельного `EVP_MD_fetch`. Провайдеры и `openssl.cnf` настраивает OpenSSL; FIPS-специфичного кода в Apus нет.
- ГОСТ-провайдер `gostprov` загружается лениво на первом ГОСТ-вызове или при чтении `${apus/crypto:versions}`: `OSSL_PROVIDER_set_default_search_path` указывает на каталог бинарника (`<dir>/lib` на Unix, каталог `parser3.exe` на Windows), затем вызывается `OSSL_PROVIDER_load(NULL, "gostprov")`; перед сменой пути загружается провайдер `default`. Конфигурации в `auto.p` нет. На старте Parser3 провайдер не проверяется; при недоступном или несовместимом провайдере вызовы ГОСТ дают статическую ошибку `apus/crypto: GOST provider is not available` без пути и OpenSSL error stack, а поле `gostAvailable` хеша `${apus/crypto:versions}` возвращает `false`. Отсутствие файла `libcrypto` — ошибка загрузчика ОС.
- Ошибка OpenSSL или fetch превращается в ошибку `apus/crypto` со статическим текстом (ADR 0008); OpenSSL error stack в сообщение не попадает.
- Случайные значения приходят только из OpenSSL RAND: `RAND_priv_bytes` для ключей `genKey`, паролей `genPassword` и солей `argonCrypt`, `RAND_bytes` для IV/nonce `aesEncrypt`/`gostEncrypt`. При ошибке RAND класс возвращает `apus/crypto: OpenSSL random generation failed` без OpenSSL error stack.
- Класс сравнивает CBC HMAC-тег и хеш Argon2id в `argonVerify` через `CRYPTO_memcmp`, а `wipe`/`wipe_bytes` зачищают память через `OPENSSL_cleanse` (ADR 0013).
- До и после тяжёлых криптоопераций (`aesEncrypt`, `aesDecrypt`, `gostEncrypt`, `gostDecrypt`, `argonCrypt`, `argonVerify`) класс проверяет `SKIP_INTERRUPTED`: `$response:timeout` прерывает запрос после завершения операции; Argon2id, AES и Кузнечик-MGM на прерываемые части не дробятся.
- В строке версии всегда есть токены `openssl/<ver>` и `gost-engine/<ver>` (`bin/parser3 -h`, `$env:PARSER_VERSION`), например `openssl/3.5.10 gost-engine/3.0.5`. Версии берутся из имён вендорных архивов. Поле `${apus/crypto:versions}` возвращает оба значения в полях `openssl` (runtime-строка) и `gostEngine` (build-time версия вендорного `gost-engine`, без префикса `v`): `gost-engine` v3.0.5 не отдаёт версию через `OSSL_PROV_PARAM_VERSION`, а доступность провайдера показывает поле `gostAvailable`.

#### Windows (unit-сборки)

Полная сборка Parser3 под Windows в MSYS2/MinGW и запуск `run_tests.cmd` описаны в [`docs/development.md`](development.md#windows-msys2mingw).

OpenSSL вендорится и на Windows: unit-сборки собирают его из `lib_src/` и не требуют системного OpenSSL.

MSVC (`unit\build-msvc.cmd`):

```bat
unit\build-msvc.cmd
```

По умолчанию скрипт вызывает `tools\windows\build-openssl.cmd` и собирает vendored OpenSSL в `lib\openssl` (`include\`, `lib\libcrypto.lib`, `bin\libcrypto-3-x64.dll`); нужны MSVC-окружение (`vcvars`), `nmake`, `tar` и Perl; OpenSSL собирается с `no-asm` (без NASM). Скрипт ищет DLL `libcrypto-<major>-x64.dll` в `bin\`, а если её там нет — в `PATH`, копирует её к тестовым `.exe` и проверяет мажорную версию заголовков. Аргументы-переключатели (`openssl`, `OPENSSL=1`, `WITH_OPENSSL=1`) удалены.

MinGW/MSYS2 (`unit/Makefile`):

```sh
make -C unit test CC=gcc CXX=g++
```

Makefile собирает вендорный OpenSSL в `lib/openssl` через `tools/apus/build-openssl.sh` (нужны `make`, `perl` и компилятор). На Windows DLL `libcrypto-*-x64.dll` копируется в каталог тестовых `.exe`.

В обоих Windows-режимах:

- линковка обычная динамическая через import library: `LoadLibrary`/`GetProcAddress` не используются, fallback нет;
- `libcrypto-<major>-x64.dll` должна лежать рядом с тестовым `.exe` или в `PATH`; без неё загрузчик ОС вернёт ошибку;
- мажорная версия DLL должна совпадать с заголовками (для OpenSSL 3 — `libcrypto-3-x64.dll`); unit-тест сверяет runtime major с compile-time `OPENSSL_VERSION_MAJOR` и версию с `OPENSSL_VERSION_STR`;
- токены `openssl/<ver>` и `gost-engine/<ver>` в версии присутствуют всегда;
- полная сборка `tools/windows/build.sh` кладёт `libcrypto-3-x64.dll` и `gostprov.dll` рядом с `parser3.exe`; провайдер ищется в каталоге executable (`<exe dir>/gostprov.dll`), а unit-тест `test_gost` проверяет вектор Кузнечик-MGM, когда `lib/gost` собран, и печатает `SKIP` в unit-сборке без провайдера.

Подробности решений — в [ADR 0021](adr/0021-vendored-openssl-gost.md), [ADR 0006](adr/0006-hermetic-apus-build.md) (вендорные библиотеки) и [ADR 0013](adr/0013-secret-hygiene.md) (гигиена секретов). Исторический сравнительный замер `cifra` vs OpenSSL и методика — в [`docs/crypto-bench.md`](crypto-bench.md).

### Ограничения v1

- Класс шифрует данные в памяти и не ставит собственного лимита размера — учитывайте `$LIMITS` и ограничения веб-сервера.
- Секреты и открытый текст временно живут в памяти процесса. Класс затирает временные буферы best-effort (`ScopedWipe`, ADR 0013), но не гарантирует затирание копий в GC/фреймворке, в core dumps и swap.
- Пользовательского AAD нет: AAD — служебный заголовок P3C; ciphertext и tag также аутентифицируются.
- `$.format` — `base64url` (по умолчанию) или `base64`; другие значения класс отвергает. При чтении он принимает оба алфавита и padding.
- Класс не заменяет JWT/JWE и не служит аудированным криптографическим модулем.
- `aesEncrypt` и `gostEncrypt` возвращают tainted токен (base64url или base64); `aesDecrypt` и `gostDecrypt` — tainted String или VFile.
- Для ГОСТ в v1 доступен только Кузнечик-MGM (Кузнечик — ГОСТ Р 34.12-2015; MGM — Р 1323565.1.026-2019); Магма (ГОСТ Р 34.12-2015, RFC 8891), отдельный `apus/gost`, опции `$.algo`/`$.cipher` и `kuzGenKey` не вводятся. Провайдер `gostprov` грузится только из каталога бинарника, без настройки в `auto.p`.
- S-box Кузнечика в `gost-engine` табличный; constant-time реализация — отдельный бюджет. Apus не контролирует внутренние копии ключевого материала в контекстах OpenSSL и провайдера (ADR 0013).

### Примеры

```parser3
$secret[^apus/crypto:genKey[]]

$token[^apus/crypto:aesEncrypt[hello P3C;$secret]]
$plain[^apus/crypto:aesDecrypt[$token;$secret]]
$plain

$cbc[^apus/crypto:aesEncrypt[hello P3C;$secret;$.mode[cbc]]]
^apus/crypto:aesDecrypt[$cbc;$secret]

$password[^apus/crypto:genPassword[]]
$long[^apus/crypto:genPassword(32)]
```

Метод `argonCrypt` хеширует пароль, `argonVerify` проверяет его по сохранённой строке:

```parser3
$password[^apus/crypto:genPassword[]]
$phc[^apus/crypto:argonCrypt[$password]]

^if(^apus/crypto:argonVerify[$password;$phc]){
  ok
}{
  wrong password
}
```

ГОСТ Кузнечик-MGM и версии:

```parser3
$secret[test-secret]
$gtoken[^apus/crypto:gostEncrypt[hello P3C;$secret]]
^apus/crypto:gostDecrypt[$gtoken;$secret]

$ver[${apus/crypto:versions}]
$gok[$ver.gostAvailable]
^if($gok){
  $ver.gostEngine
}
```

Два вызова `aesEncrypt` для одного текста возвращают разные токены P3C: каждый раз класс генерирует новый IV.

```parser3
$secret[test-secret]
$a[^apus/crypto:aesEncrypt[hello P3C;$secret]]
$b[^apus/crypto:aesEncrypt[hello P3C;$secret]]

^if($a eq $b){
  same
}{
  different
}
```

Шифрование с явной кодировкой и текстовым файлом:

```parser3
$secret[test-secret]
$token[^apus/crypto:aesEncrypt[Привет;$secret;$.charset[windows-1251]]]
^apus/crypto:aesDecrypt[$token;$secret]

$file[^file::create[hello textfile;$.mode[text]]]
$token[^apus/crypto:aesEncrypt[$file;$secret]]
$decrypted[^apus/crypto:aesDecrypt[$token;$secret]]
$decrypted.text
```

Шифрование бинарного файла:

```parser3
$secret[test-secret]
$file[^file::create[raw bytes;$.mode[binary]]]
$token[^apus/crypto:aesEncrypt[$file;$secret]]
$decrypted[^apus/crypto:aesDecrypt[$token;$secret]]
$decrypted.size
```

Обработка ошибок:

```parser3
$secret[test-secret]
$token[^apus/crypto:aesEncrypt[hello P3C;$secret]]

^try{
  ^apus/crypto:aesDecrypt[$token;wrong-secret]
}{
  $exception.handled(true)
  $exception.comment
}

^try{
  ^apus/crypto:aesEncrypt[x;$secret;$.bits[512]]
}{
  $exception.handled(true)
  $exception.comment
}

^try{
  ^apus/crypto:aesEncrypt[x;$secret;$.charset[unknown-charset]]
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

Неверный secret, подмена ciphertext/tag или структурно валидная подмена заголовка дают обезличенное `apus/crypto: P3C authentication failed: wrong secret or tampered envelope`. Структурные ошибки (`bad P3C magic`, `unsupported P3C version`, `unknown P3C algorithm`, `unknown P3C KDF`, `key size`, `charset`, `data type`, длины) класс сообщает конкретно: где применимо — со значением и ожидаемым диапазоном, для magic и charset — с указанием причины.

Для запуска примеров в CLI используйте `parser3 -f auto.p script.p`; если пример использует `windows-1251`, подключите charset в `$CHARSETS`.
