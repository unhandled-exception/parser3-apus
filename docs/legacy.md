# Класс `apus/legacy`

`apus/legacy` — временный мост миграции для legacy ciphertext: данных, зашифрованных до перехода на Apus утилитой `aes-tool` (`encrypt -m cbc-no-iv -s base64`) или `pgcrypto` (`encrypt(..., 'aes-cbc/pad:pkcs')`). Класс статический, в бинарник встроен и предназначен только для чтения и записи таких данных; для новых данных используйте [`apus/crypto`](crypto.md).

Не используйте `apus/legacy` для расшифровки недоверенных токенов. В AES-CBC с нулевым IV и без MAC злоумышленник может подбирать шифртекст по реакции приложения. Если ошибка «плохой padding» отличается от других ошибок, он узнаёт, правильно ли угадан последний байт блока, и так по байту восстанавливает открытый текст или подделывает шифртекст (атака padding oracle).

Краткий справочник методов в формате `operators`: [`apus_operators.txt`](apus_operators.txt), [`apus_operators.ru.txt`](apus_operators.ru.txt).

## Содержание

- [Методы](#методы)
  - [pgAESEncrypt](#pgaesencrypt)
  - [pgAESDecrypt](#pgaesdecrypt)
- [Детали](#детали)
  - [Формат и правила данных](#формат-иправила-данных)
  - [Миграция на P3C](#миграция-на-p3c)
  - [Ограничения и безопасность](#ограничения-ибезопасность)
  - [Примеры](#примеры)

## Методы

В таблицах исключений указаны `$exception.type` и `$exception.comment`; `$exception.source` равен имени вызванного метода. Собственные ошибки класса имеют типы `apus.legacy.<область>.<вид>`; некорректный base64 сохраняет тип ядра `base64.format` с контекстом в комментарии. Ошибки фреймворка Parser3 о числе и типах параметров и форме вызова в таблицы не входят.

### pgAESEncrypt

```parser3
^apus/legacy:pgAESEncrypt[data;key]
```

Метод шифрует байты как legacy ciphertext: AES-CBC с нулевым IV, PKCS#7 padding и padded base64; возвращает tainted строку.

- `data` — строка, байты которой берутся как есть, без транскодирования. Строка с `\x00` отклоняется; такие данные мигрируйте отдельным шагом.
- `key` — raw key ровно 16, 24 или 32 байта; длина выбирает AES-128/192/256. HKDF не применяется.
- Результат детерминирован: одинаковый вход даёт одинаковый шифртекст; проверки целостности нет.
- Класс предназначен только для миграции legacy-данных; для новых данных используйте [`apus/crypto`](crypto.md).
- Алиас `pg-aes-encrypt` вызывает этот же обработчик; исключения у алиаса те же, `$exception.source` равен имени вызываемого метода.

#### Исключения

| Условие | type | comment |
|---|---|---|
| Строка `data` содержит NUL | `apus.legacy.argument.invalid` | `apus/legacy: string contains \x00` |
| Длина `key` не 16, 24 или 32 байта | `apus.legacy.argument.invalid` | `apus/legacy: key must be 16, 24 or 32 bytes, got N` |
| Ошибка OpenSSL при шифровании | `apus.legacy.backend.failed` | `apus/legacy: OpenSSL cipher operation failed` |

### pgAESDecrypt

```parser3
^apus/legacy:pgAESDecrypt[data;key]
```

Метод расшифровывает legacy ciphertext из base64-токена и возвращает tainted строку с байтами как есть.

- `data` — строка с legacy ciphertext в стандартном padded base64; whitespace и переносы строк декодер допускает, посторонние символы отвергает.
- `key` — raw key ровно 16, 24 или 32 байта; длина выбирает AES-128/192/256. HKDF не применяется.
- `data`, `key` и результат — байты как есть, без транскодирования; `$.charset` не поддерживается.
- Не используйте метод для недоверенных токенов: если наружу утекает тип или текст исключения, по различию между «плохим padding» и другими ошибками можно подбирать шифртекст и расшифровывать данные (атака padding oracle). Для новых данных применяйте [`apus/crypto`](crypto.md).
- Алиас `pg-aes-decrypt` вызывает этот же обработчик; исключения у алиаса те же, `$exception.source` равен имени вызываемого метода. Сообщение о плохом padding всегда называет `pgAESDecrypt`.

#### Исключения

| Условие | type | comment |
|---|---|---|
| Некорректный base64-токен | `base64.format` | `Invalid base64 char on position N is detected in apus/legacy ciphertext`; `Unexpected '=' on position N is detected in apus/legacy ciphertext`; `Unexpected end of chars in apus/legacy ciphertext` |
| Пустой ciphertext после декодирования | `apus.legacy.argument.invalid` | `apus/legacy: ciphertext is empty` |
| Длина `key` не 16, 24 или 32 байта | `apus.legacy.argument.invalid` | `apus/legacy: key must be 16, 24 or 32 bytes, got N` |
| Длина ciphertext не кратна 16 | `apus.legacy.argument.invalid` | `apus/legacy: ciphertext length must be a non-zero multiple of 16, got N` |
| Неверный `key` или повреждённый ciphertext (плохой padding) | `apus.legacy.authentication` | `apus/legacy: pgAESDecrypt failed: bad padding (wrong key or corrupted data)` |
| В расшифрованной строке есть NUL | `apus.legacy.argument.invalid` | `apus/legacy: decoded string contains \x00` |
| Ошибка OpenSSL при расшифровке | `apus.legacy.backend.failed` | `apus/legacy: OpenSSL cipher operation failed` |

## Детали

### Формат и правила данных

- Формат: AES-CBC, **нулевой IV**, PKCS#7; результат шифрования — шифртекст в стандартном padded base64 без переносов, при расшифровке whitespace и переносы строк допускаются.
- `key` — raw key: сырые байты ровно 16, 24 или 32; длина выбирает AES-128/192/256. Это не `secret`: класс не применяет здесь HKDF.
- `data`, `key` и результат — **байты как есть**, без транскодирования (`$.charset` нет). Иначе транскодирование превратило бы байты `windows-1251`, зашифрованные утилитой, в `&#N;`.
- Вывод детерминирован и **не имеет целостности**: одинаковый текст даёт одинаковый шифртекст, подмена не обнаруживается. Используйте класс только для миграции, не для новых данных.
- Старые имена `pg-aes-encrypt` и `pg-aes-decrypt` остаются молчаливыми алиасами; сообщения `key must be…`, `ciphertext is empty` и другие не содержат имени метода, а сообщение о плохом padding всегда называет `pgAESDecrypt`.

### Миграция на P3C

```parser3
# старые данные были байтами source charset (например, windows-1251)
$plain[^apus/legacy:pgAESDecrypt[$legacy;$key]]
$token[^apus/crypto:aesEncrypt[$plain;$secret;$.charset[windows-1251]]]

# старые данные были UTF-8 байтами, source тоже UTF-8
$text[^apus/legacy:pgAESDecrypt[$legacy;$key]]
$token[^apus/crypto:aesEncrypt[$text;$secret]]
```

Если старые байты были UTF-8, а source — `windows-1251`, текст после `pgAESDecrypt` будет выглядеть как mojibake: у Parser3 нет публичного метода транскодирования произвольной строки. Поэтому такие записи мигрируют отдельным шагом (внешняя утилита или перезапись источника) и только затем шифруют через `aesEncrypt`.

### Ограничения и безопасность

- Класс не добавляет целостности и аутентификации: подмена шифртекста не обнаруживается, а одинаковый вход даёт одинаковый шифртекст.
- **Не используйте `apus/legacy` для недоверенных токенов.** В AES-CBC с нулевым IV и без MAC атакующий может подбирать шифртекст по ошибкам расшифровки. Если наружу утекает тип или текст исключения, различие между «плохим padding» и другими ошибками позволяет по байту восстанавливать открытый текст или подделывать шифртекст (атака padding oracle).
- Нулевой IV и отсутствие MAC исключают использование для новых данных; после миграции данные шифруют через [`apus/crypto`](crypto.md).
- Сообщения об ошибках не содержат `data`, `key` и расшифрованный текст.

### Примеры

```parser3
$key[0123456789abcdef]
$legacy[^apus/legacy:pgAESEncrypt[hello pgcrypto;$key]]
$plain[^apus/legacy:pgAESDecrypt[$legacy;$key]]

# алиас
$alias[^apus/legacy:pg-aes-encrypt[hello pgcrypto;$key]]
$same[^if($alias eq $legacy){same}{different}]
```
