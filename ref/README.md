# Reference implementations

Независимые реализации контракта P3C из `ref/SPEC.md` на Python и Go.
Они проверяют формат и криптографию до C++-реализации и генерируют
known-answer fixtures.

`ref/SPEC.md` остаётся на английском как нормативный контракт. Этот README —
русское руководство для работы с референсами.

## Что проверяется

- AES-GCM 128/192/256 и AES-CBC 128/192/256 (NIST KAT);
- HKDF-SHA256 (RFC 5869);
- P3C envelope: заголовок, tag, body, известные конверты;
- round-trip, tamper, charset, dtype, base64 (base64url по умолчанию, на
  чтении оба алфавита, whitespace и padding);
- `gen_key` (длина/алфавит);
- Argon2id: PHC-строка, дефолты/лимиты, проверка пароля; общие векторы в
  `fixtures/argon2.json` (OWASP 19 МиБ/2/1 и RFC SECOND 64 МиБ/3/4) сверяются
  между Python, Go и golden `apus-009` Parser3;
- Python↔Go interop и JSON fixtures.

## Соответствие методов `apus/*`

| Референс | Parser3 |
|---|---|
| Python `encrypt`, `Crypto.aes_encrypt`; Go `AESEncrypt` | `^apus/crypto:aesEncrypt` |
| Python `decrypt`, `Crypto.aes_decrypt`; Go `AESDecrypt` | `^apus/crypto:aesDecrypt` (в Parser3 токен — строка или `VFile`) |
| Python `Crypto.gen_key`; Go `GenKey` | `^apus/crypto:genKey` |
| Python `argon_crypt`, `Crypto.argon_crypt`; Go `ArgonCrypt` | `^apus/crypto:argonCrypt` |
| Python `argon_verify`, `Crypto.argon_verify`; Go `ArgonVerify` | `^apus/crypto:argonVerify` |
| Python `Crypto.token_info`; Go `TokenInfo` | `^apus/crypto:tokenInfo` (часть: метаданные) |
| — (хеши и HMAC в референсах не реализованы) | `^apus/crypto:digest` |
| — (ГОСТ в референсах не реализован) | `^apus/crypto:gostEncrypt` |
| — (ГОСТ в референсах не реализован) | `^apus/crypto:gostDecrypt` |
| — (провайдер доступен только в Parser3) | `${apus/crypto:versions.gostAvailable}` |
| — (версии сборки Parser3) | `${apus/crypto:versions}` |

ГОСТ Кузнечик-MGM и Стрибог проверяются unit-тестами и golden-тестами
`apus-015`, `apus-016` в Parser3; референсы Python/Go покрывают AES-путь
и Argon2id.

Публичные методы референсов с прямым аналогом несут комментарий
`Parser3: ^apus/crypto:...` в исходниках Python и Go. При изменении публичного
API `apus/*` в том же PR обновляйте эти комментарии и таблицу; вспомогательные
функции (`aes_gcm_*` и т. п.) не размечаются.

## Python

Пакет `apus`, класс `Crypto` (алиас `crypto`) в `apus/crypto.py`, CLI —
`cli.py`.

```sh
cd ref/python
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

```python
from apus import Crypto

crypto = Crypto()
secret = crypto.gen_key(128)

token = crypto.aes_encrypt(
    b"hello", secret.encode(),
    mode="gcm", bits=128, charset="UTF-8", dtype="string",
)
plain, dtype = crypto.aes_decrypt(token, secret.encode())
```

CLI:

```sh
.venv/bin/python cli.py encrypt --mode gcm --bits 256 \
    --secret test-secret --in plain.bin --out token.b64
.venv/bin/python cli.py decrypt --secret test-secret \
    --in token.b64 --out plain.bin
```

`fixtures` пишет детерминированные JSON-векторы:

```sh
.venv/bin/python cli.py fixtures --out ../fixtures/vectors.json
```

Низкоуровневые helpers для тестов: `aes_gcm_encrypt`, `aes_gcm_decrypt`,
`aes_cbc_encrypt`, `aes_cbc_decrypt`, `hkdf_sha256`.

## Go

Пакет `ref/go/apus` — библиотека, CLI — `ref/go/cmd/p3c-ref`.

```go
import apus "parser3apus/ref/apus"

token, err := apus.AESEncrypt(data, secret, apus.Options{
    Mode: "gcm", Bits: 256, Charset: "UTF-8",
    SourceCharset: "UTF-8", DType: "string",
})
plain, dtype, err := apus.AESDecrypt(token, secret, "UTF-8")
```

CLI:

```sh
cd ref/go
go build -mod=vendor -o p3c-ref ./cmd/p3c-ref
./p3c-ref encrypt --mode cbc --bits 256 \
    --secret test-secret --in plain.bin --out token.b64
./p3c-ref decrypt --secret test-secret --in token.b64 --out plain.bin
```

`fixtures`:

```sh
./p3c-ref fixtures --out ../fixtures/vectors.json
```

## Docker

```sh
./docker/run-ref.sh
```

Образ запускает:

- `go test ./...` и Python `unittest`;
- сборку Go CLI;
- проверку, что Python и Go дают одинаковые fixtures;
- cross-decrypt Python→Go и Go→Python;
- negative fixtures: magic/version/algo/kdf/keybits/dtype/charsetlen/ivlen/taglen,
  truncation, extra bytes, tampered tag/CBC, invalid base64;
- полный диапазон `0x20..0xFF` для WINDOWS-1251, KOI8-R, CP866, X-MAC-CYRILLIC.

## Ограничения

- Это reference, а не production-библиотека: нет гарантий API и аудита.
- P3C wire-format и CLI-флаги должны совпадать с Parser3; при изменении
  сначала обновляется `ref/SPEC.md`.
- `TokenInfo` и `token_info` используют строгий разбор заголовка и отвергают
  неизвестные `algo`/`kdf`, тогда как Parser3 `tokenInfo` возвращает для них
  `unknown` с номерами из заголовка; при `charsetlen = 0` обе реализации
  возвращают пустую строку `charset`, как Parser3 `tokenInfo`.
- Пустая строка `charset` означает UTF-8 по умолчанию; для `binary` любой
  непустой `charset` (включая явный `UTF-8`) отвергается, как в Parser3.
- Референсы строго переводят `secret` из `source charset` в UTF-8
  и отклоняют невалидный UTF-8 и непереводимые байты, как Parser3.
- `gen_key` возвращает случайный секрет; тесты проверяют только длину и
  алфавит.
- Parser interop проверяется golden-тестами `parser3/tests/apus-*`.
