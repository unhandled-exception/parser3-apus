# Reference implementations

Independent Python and Go implementations of the AES/P3C contract in
`ref/SPEC.md`. They exist to validate the format before the Parser3 C++ code is
written and to generate known-answer fixtures.

Scope: only `aes-encrypt` / `aes-decrypt` analogues. `aes-genkey`, `genpassword`
and Argon2 are out of scope here.

## Python

```sh
cd ref/python
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

.venv/bin/python p3c.py encrypt --mode gcm --bits 256 \
    --secret test-secret --in plain.bin --out token.b64
.venv/bin/python p3c.py decrypt --secret test-secret \
    --in token.b64 --out plain.bin
```

`fixtures` writes deterministic JSON vectors:

```sh
.venv/bin/python p3c.py fixtures --out ../fixtures/vectors.json
```

## Go

```sh
cd ref/go
go build -mod=vendor -o p3c-ref .
./p3c-ref encrypt --mode cbc --bits 256 \
    --secret test-secret --in plain.bin --out token.b64
./p3c-ref decrypt --secret test-secret --in token.b64 --out plain.bin
```

## Docker

```sh
./docker/run-ref.sh
```

The image pins Go 1.27.5 and Python 3.15, builds both implementations and runs:

- token equality Python vs Go for fixed IVs;
- cross-decrypt Python→Go and Go→Python;
- JSON negative fixtures: magic/version/algo/kdf/keybits/dtype/charsetlen/ivlen/taglen, truncation, extra bytes, tampered tag/CBC, invalid base64;
- Go `go test` and Python `unittest`.
- Full-range parity (0x20..0xFF) for WINDOWS-1251, KOI8-R, CP866, X-MAC-CYRILLIC.

Local mirrors can be set with `GO_IMAGE` / `PYTHON_IMAGE` build args.

## Parser interop

Parser and C++ unit interop is tested in T17, after `^apus-crypto` exists. T21 only
proves the format is implementable and self-consistent across Python and Go.
