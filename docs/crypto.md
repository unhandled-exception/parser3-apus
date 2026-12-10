# Класс `crypto`: AES-GCM

`crypto` — статический класс Parser3 для аутентифицированного шифрования.
Динамически инстанцировать его нельзя: `^crypto::create[]` и `^crypto:create[]`
завершаются ошибкой, как у `math`.

Текущая реализация покрывает AES-GCM. CBC и `aes-genkey` появятся в
следующих задачах; API для них уже зафиксирован в `docs/plan/parser3-crypto.md`.

## API

```
^crypto:aes-encrypt[data; secret;
    $.mode[gcm]
    $.bits(128|192|256)
    $.format[base64]
    $.charset[...]
]

^crypto:aes-decrypt[data; secret;
    $.format[base64]
]
```

- `data` — строка или файл. Строка и текстовый файл шифруются как текст,
  бинарный файл — как binary.
- `secret` — непустая строка. Она нормализуется из `source` в UTF-8, а ключ
  выводится через HKDF-SHA256.
- `$.mode` — только `gcm`.
- `$.bits` — `128`, `192` или `256`; по умолчанию `256`.
- `$.format` — только `base64`; это же значение по умолчанию.
- `$.charset` — кодировка открытого текста внутри конверта, по умолчанию
  UTF-8. Для binary-данных параметр запрещён. Непереводимые символы
  кодируются нативно, как в `Charset::transcode`: `&#N;` для BMP и `%XX`
  на каждый байт UTF-8 вне BMP. Строка с `\x00` не шифруется как String:
  сохраните такие данные в бинарный файл. При расшифровке `String` с `\x00`
  также отклоняется; для таких данных используйте binary-контейнер.
- IV генерируется `random_secure()` и хранится в конверте; параметра `$.iv`
  нет. Пользовательского `$.aad` тоже нет: аутентифицируется служебный
  заголовок P3C.
- `aes-decrypt` берёт режим, длину ключа, IV и charset из конверта.

Результат `aes-decrypt` помечен как tainted: строка экранируется в HTML-выводе,
а файл нельзя считать доверенным.

## Примеры

```parser3
$secret[test-secret]

$token[^crypto:aes-encrypt[hello P3C;$secret]]
$plain[^crypto:aes-decrypt[$token;$secret]]
$plain
```

Два вызова `aes-encrypt` для одного текста дают разные конверты, потому что
IV каждый раз новый:

```parser3
$secret[test-secret]
$a[^crypto:aes-encrypt[hello P3C;$secret]]
$b[^crypto:aes-encrypt[hello P3C;$secret]]
^if($a eq $b){same}{different}
```

Явная кодировка и текстовый файл:

```parser3
$secret[test-secret]
$token[^crypto:aes-encrypt[Привет;$secret;$.charset[windows-1251]]]
^crypto:aes-decrypt[$token;$secret]

$file[^file::create[hello textfile;$.mode[text]]]
$token[^crypto:aes-encrypt[$file;$secret]]
$decrypted[^crypto:aes-decrypt[$token;$secret]]
$decrypted.text
```

Бинарный файл:

```parser3
$secret[test-secret]
$file[^file::create[raw bytes;$.mode[binary]]]
$token[^crypto:aes-encrypt[$file;$secret]]
$decrypted[^crypto:aes-decrypt[$token;$secret]]
$decrypted.size
```

Ошибки:

```parser3
$secret[test-secret]
$token[^crypto:aes-encrypt[hello P3C;$secret]]
^try-catch{^crypto:aes-decrypt[$token;wrong-secret]}
^try-catch{^crypto:aes-encrypt[x;$secret;$.bits[512]]}
^try-catch{^crypto:aes-encrypt[x;$secret;$.charset[unknown-charset]]}
^try-catch{^crypto::create[]}
```

Неверный secret, подмена заголовка, ciphertext или tag дают обезличенное
`crypto: authentication failed`. Структурные ошибки (`bad magic`,
`unsupported version`, `unknown algo`, `unknown kdf`, `keybits`, `charset`,
`dtype`, длины) сообщаются конкретно.

## Формат P3C

Конверт собирается как

```
magic "P3C" | version | algo | kdf | keybits (BE) | dtype |
charsetlen | charset | ivlen | iv | taglen | tag | body
```

- `charsetlen = 0` означает UTF-8.
- GCM: AAD — заголовок до `taglen` включительно; tag 16 байт.
- Наружу конверт отдаётся в base64 без переносов строк; при декодировании
  допускается whitespace, но не посторонние символы.

Полное описание и решения по формату — в `docs/plan/parser3-crypto.md` и
`docs/adr/`.
