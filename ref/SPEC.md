# P3C reference specification

Byte-level contract for the Python and Go reference implementations. This file
must not diverge from `docs/plan/parser3-crypto.md`; if it does, fix the plan
first.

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

The whole envelope (`header | tag | body`) is encoded with standard base64
(`A-Za-z0-9+/`), padded with `=`, no line breaks. Decoders ignore ASCII
whitespace and reject other non-alphabet characters. Base64 must be canonical:
padding bits are zero and required padding is present; non-canonical encodings
are rejected.

## Validation

Reject when any of these holds:

- magic != `P3C`, version != 1;
- unknown algo/kdf;
- keybits not in {128, 192, 256};
- dtype not in {1, 2, 3};
- `charsetlen > 63`, or the header is shorter than declared;
- text (`dtype` 1/2) with unknown charset; binary (`dtype` 3) with
  `charsetlen != 0`;
- `ivlen` != 12 (GCM) / 16 (CBC);
- `taglen` != 16 (GCM) / 32 (CBC);
- extra bytes after the declared body are treated as part of the body and fail
  authentication;
- authentication failure (GCM tag or CBC HMAC);
- invalid base64.

Authentication failures are reported as a single generic error.

## Secret and keys

`secret` is text. It is transcoded from `source charset` to UTF-8 before use.
An empty secret is an error.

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
`charset` is the canonical uppercase name (`Charset::NAME()` in Parser3), e.g.
`WINDOWS-1251`. Explicit `UTF-8` is canonicalized to `charsetlen = 0`.

Encrypt (text): transcode plaintext from `source charset` to payload charset;
store the payload charset. Decrypt (text): transcode plaintext from payload
charset to `source charset`. Binary data is never transcoded.

Reference implementations support `UTF-8`, `WINDOWS-1251`, `KOI8-R`, `CP866`
and `X-MAC-CYRILLIC`. `KOI8-U` is intentionally unsupported because the Python
and Go tables disagree at `0xAE/0xBE`. Reference implementations replace
unmappable characters with `?` as a simple deterministic placeholder. Parser3
itself uses its native `Charset::transcode` behaviour (`&#N;` for BMP,
`%XX` per UTF-8 byte outside BMP), so interop fixtures avoid unmappable text.

## dtype

- `1` String: the Parser3 value was a string; decrypt returns a string.
- `2` VFile-text: text file; decrypt returns a text VFile.
- `3` VFile-binary: raw bytes; decrypt returns a binary VFile.

`dtype` does not change the cryptographic processing, only the text/binary
interpretation.

## CLI

Both reference implementations expose `encrypt`, `decrypt` and `fixtures`
subcommands. `--iv` is test-only; without it the IV is random. `--source-charset`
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
