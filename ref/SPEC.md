# P3C reference specification

Byte-level contract for the Python and Go reference implementations. This
file is normative and supersedes the historical `docs/plan/parser3-apus.md`
where they differ.

## Envelope

All integers are big-endian. Lengths are single bytes unless stated otherwise.

```
offset  field       size
0       magic       3      "P3C"
3       version     1      1
4       algo        1      1 = AES-GCM, 2 = AES-CBC
5       kdf         1      1 = HKDF-SHA256
6       keybits     2      128, 192 or 256
8       dtype       1      1 = String, 2 = VFile-text, 3 = VFile-binary
9       charsetlen  1      0 or 1..63
10      charset     N      ASCII, canonical uppercase name (see below)
...     ivlen       1      12 for GCM, 16 for CBC
...     iv          M      nonce/IV
...     taglen      1      16 for GCM, 32 for CBC
...     tag         K      authentication tag / HMAC
...     body        rest   ciphertext
```

`header` is the byte range from `magic` through `taglen` inclusive. `tag` is
not part of `header`.

- GCM: `AAD = header`; `tag` is the 16-byte GCM tag; `body` is ciphertext.
- CBC: `HMAC-SHA256(header | ciphertext)`; `tag` is the 32-byte HMAC; body is
  ciphertext with PKCS#7 padding.

The whole envelope (`header | tag | body`) is emitted as base64url
(`A-Za-z0-9-_`) without padding, so a token is safe in URLs, cookies and JSON.
(Parser3 additionally offers the standard alphabet with padding through
`$.format[base64]`; the references always emit base64url.) Decoders accept both
alphabets, whitespace (`SP`, `HT`, `CR`, `LF` only), and optional padding. The
unused low bits of the last character are ignored, matching the Parser3 kernel:
the tag authenticates the decoded bytes, not their spelling.

## Validation

Reject when any of these holds:

- magic != `P3C`, version != 1;
- unknown algo/kdf;
- keybits not in {128, 192, 256};
- dtype not in {1, 2, 3};
- `charsetlen > 63`, or the header is shorter than declared;
- text (`dtype` 1/2) with a non-zero charset field that is not the canonical
  uppercase supported name (`WINDOWS-1251`, `KOI8-R`, `CP866`,
  `X-MAC-CYRILLIC`), including lowercase names and explicit `UTF-8` (UTF-8 is
  stored as `charsetlen = 0`);
- binary (`dtype` 3) with `charsetlen != 0`;
- `ivlen` != 12 (GCM) / 16 (CBC);
- `taglen` != 16 (GCM) / 32 (CBC);
- extra bytes after the declared body are treated as part of the body and fail
  authentication;
- authentication failure (GCM tag or CBC HMAC);
- invalid base64.

Authentication failures are reported as a single generic error.

## Token inspection

Python `Crypto.token_info` and Go `TokenInfo` use the same strict header parser
as decrypt and therefore reject unknown `algo`/`kdf`. Parser3 `tokenInfo` is
lenient and reports unknown values as `unknown` with their numeric IDs; this
reference difference is intentional. Both references return an empty
`charset` string for `charsetlen = 0`, matching Parser3 `tokenInfo`.

## Argon2id password hashing

`argon_crypt(password, template=None)` returns a PHC string
`$argon2id$v=19$m=M,t=T,p=P$<salt>$<hash>`. `argon_verify(password, phc)`
recomputes the string and compares it with the stored one in constant time.

- No template or `$argon2id$`: defaults `m=65536` KiB (64 MiB), `t=3`, `p=4`,
  hash 32 bytes, random salt 16 bytes.
- Partial template: the given parameters and/or salt; a missing salt is random
  (16 bytes), a salt without a hash means hash length 32.
- Full PHC: parameters, salt and hash length come from the string; the hash is
  recomputed and the same full string is returned. Comparison is the caller's
  job.
- The template is trimmed at the edges (SP, HT, CR, LF only); the password is
  not trimmed, an empty password is an error, and passwords must be valid
  UTF-8 bytes (Parser3 also rejects bytes its source charset cannot map).
- Limits: `m` 16384..2097152 KiB for generation and validation, `t` 1..10,
  `p` 1..8, salt 8..64 bytes, hash 16..64 bytes (decoded lengths).
- PHC fields use standard base64 without padding and must be canonical;
  decimal parameters have no leading zeros; a full PHC does not end with `$`.
- `argon_crypt` takes a third `salt` argument in Go (pass `nil` to
  generate; Python exposes it as keyword-only `salt`); it is only used when
  the template has no salt and exists for deterministic fixtures.
- Only `argon2id` and `v=19` are accepted.

`p` may be computed sequentially by an implementation; the resulting hash is
identical to a parallel one. Shared fixtures live in `ref/fixtures/argon2.json`
(OWASP 19 MiB/2/1 and RFC 9106 SECOND 64 MiB/3/4).

## Secret and keys

`secret` is text. It is transcoded strictly from `source charset` to UTF-8
before use: invalid UTF-8 for a UTF-8 source and bytes that do not map
reversibly from the source charset are errors, as in Parser3 (#705). An empty
secret is an error.

```
IKM  = UTF-8(secret)
salt = IV/nonce
info = P3C-AES-GCM-<bits>-v1
       P3C-AES-CBC-ENC-<bits>-v1
       P3C-AES-CBC-MAC-<bits>-v1
```

GCM derives one key of `bits/8` bytes. CBC derives ENC and MAC keys of
`bits/8` bytes each. HKDF-Expand output is truncated to the requested length by
the KDF.

## Charset

`charsetlen = 0` means UTF-8 for text; for binary it is always 0. A non-zero
header charset is the canonical uppercase name (`Charset::NAME()` in Parser3),
e.g. `WINDOWS-1251`; explicit `UTF-8` and non-canonical spellings are rejected
on read. The API option `charset` accepts an empty string as UTF-8/default (as
Parser3 `$.charset[]`); for binary any non-empty `charset`, including explicit
`UTF-8`, is rejected.

Encrypt (text): transcode plaintext from `source charset` to payload charset;
store the payload charset. Decrypt (text): transcode plaintext from payload
charset to `source charset`. Binary data is never transcoded.

Reference implementations support `UTF-8`, `WINDOWS-1251`, `KOI8-R`, `CP866`
and `X-MAC-CYRILLIC`. `KOI8-U` is intentionally unsupported because the Python
and Go tables disagree at `0xAE/0xBE`. Invalid bytes in the source charset
decode to one U+FFFD (`ef bf bd` in UTF-8) per invalid byte, and characters
that cannot be encoded in the destination charset are replaced with `?`. Parser3 itself uses its
native `Charset::transcode` behaviour (`&#N;` for BMP, `%XX` per UTF-8 byte
outside BMP), so interop fixtures avoid unmappable text.

## dtype

- `1` String: the Parser3 value was a string; decrypt returns a string.
- `2` VFile-text: text file; decrypt returns a text VFile.
- `3` VFile-binary: raw bytes; decrypt returns a binary VFile.

`dtype` does not change the cryptographic processing, only the text/binary
interpretation.

## CLI

Both reference implementations expose `encrypt`, `decrypt`, `argon2` and
`fixtures` subcommands. `argon2 --password P --template T` prints the PHC
string. `--iv` is test-only; without it the IV is random. `--source-charset`
describes input text/secret, `--charset` the payload charset. `--dtype` is
`string`, `text` or `binary`.

## Fixtures

JSON fixtures contain:

```json
{
  "name": "gcm-256-string",
  "mode": "gcm",
  "bits": 256,
  "charset": "UTF-8",
  "source_charset": "UTF-8",
  "dtype": "string",
  "secret": "test-secret",
  "iv": "hex",
  "plaintext_b64": "...",
  "token": "..."
}
```

Negative fixtures add `"error": true` and carry the broken token in `token`;
`plaintext_b64` is absent.
