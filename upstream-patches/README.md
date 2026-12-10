# Standalone upstream patches

Патчи в этой папке не входят в Apus-патч и предназначены для отправки в
`artlebedev/parser3`.

## `0001-sha2-strict-aliasing.patch`

**Проблема.** В `src/lib/md5/pa_sha2.c` блоки сообщения читались через
приведение `uint8_t*`/`sha2_byte*` к `uint32_t*`/`uint64_t*` и разыменование.
На GCC 12 при `-O2`/`-O3` это нарушает strict aliasing и может давать неверный
SHA-256. Дополнительно такое приведение небезопасно по выравниванию.

Симптом из issue:

```text
-O0/-O1: a665a45920422f9d417e4867efdc4fb8a04a1f3fff1fa07e998e86f7f7a27ae3  OK
-O2/-O3: efdcce5d5ad09b62ecc544c926b51e64a9e6a25f9aa1585f0442b05e7b2f12d7  WRONG
```

**Что меняет патч.**

- `pa_SHA256_Transform` и `pa_SHA512_Transform` принимают `const sha2_byte*`
  вместо `const sha2_word32*`/`sha2_word64*`.
- Первые 16 слов блока загружаются в локальные `W256[16]`/`W512[16]` через
  `memcpy`; endianness-преобразование выполняется после загрузки.
- `Final`/`Last` пишут digest, bitcount и длину через `memcpy`, без кастов
  `sha2_word64*` на байтовые буферы.
- Исправлены оба пути transform: обычный и `SHA2_UNROLL_TRANSFORM`.
- SHA-384 использует общий код SHA-512 и получает то же исправление.

**Что не меняет.**

- Wire-формат, публичный API, имена функций и вывод хешей не меняются.
- Big-endian логика сохраняется: слова загружаются как host words, затем
  разворачиваются только на little-endian, как и раньше.

**Проверка.**

Патч добавляет golden `tests/476.html` + `tests/results/476.processed`:

- `^math:digest[sha256;123]` = `a665a459...`
- HMAC-SHA-256(key `pwd`, `123`) = `1b449a93...`
- SHA-512(`123`) = `3c9909af...`
- Дополнительно проверены длины на границах padding и оба варианта transform.

`tests/476.html` использует upstream-нумерацию, а не `apus-*`; при конфликте
номера upstream тест можно перенумеровать.

**Применение.**

```sh
git am /path/to/0001-sha2-strict-aliasing.patch
```

Патч содержит `src/lib/md5/pa_sha2.c`, upstream-golden `tests/476.*` и
`ChangeLog`; без Apus-путей, Docker и инфраструктуры.
