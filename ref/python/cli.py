#!/usr/bin/env python3
"""CLI референсной реализации P3C."""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys

from apus.crypto import (
    CBC_IV_LEN,
    CBC_TAG_LEN,
    CHARSETS,
    DTYPES,
    GCM_IV_LEN,
    GCM_TAG_LEN,
    Crypto,
    P3CError,
    charset_codec,
)

crypto = Crypto()


def _read_input(path: str) -> bytes:
    if path == "-":
        return sys.stdin.buffer.read()
    with open(path, "rb") as handle:
        return handle.read()


def _write_output(path: str, data: bytes) -> None:
    if path == "-":
        sys.stdout.buffer.write(data)
    else:
        with open(path, "wb") as handle:
            handle.write(data)


def _decode_token(token: str) -> bytes:
    compact = "".join(token.split()).translate(str.maketrans("-_", "+/"))
    compact += "=" * (-len(compact) % 4)
    return base64.b64decode(compact)


def _encode_token(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _parse_iv(value: str | None) -> bytes | None:
    if value is None:
        return None
    try:
        return bytes.fromhex(value)
    except ValueError as exc:
        raise P3CError("--iv must be hex") from exc


def fixtures() -> list[dict]:
    secret = b"test-secret"
    cases = []
    for mode, iv_hex in (("gcm", "000102030405060708090a0b"), ("cbc", "000102030405060708090a0b0c0d0e0f")):
        for bits in (128, 192, 256):
            cases.append(
                {
                    "name": f"{mode}-{bits}-string",
                    "mode": mode,
                    "bits": bits,
                    "charset": "UTF-8",
                    "source_charset": "UTF-8",
                    "dtype": "string",
                    "secret": secret.decode("ascii"),
                    "iv": iv_hex,
                    "plaintext_b64": base64.b64encode(b"hello P3C").decode("ascii"),
                }
            )
    cases.append(
        {
            "name": "gcm-256-text-1251",
            "mode": "gcm",
            "bits": 256,
            "charset": "WINDOWS-1251",
            "source_charset": "UTF-8",
            "dtype": "text",
            "secret": secret.decode("ascii"),
            "iv": "101112131415161718191a1b",
            "plaintext_b64": base64.b64encode("Привет".encode("utf-8")).decode("ascii"),
        }
    )
    cases.append(
        {
            "name": "cbc-256-text-1251",
            "mode": "cbc",
            "bits": 256,
            "charset": "WINDOWS-1251",
            "source_charset": "UTF-8",
            "dtype": "text",
            "secret": secret.decode("ascii"),
            "iv": "101112131415161718191a1b1c1d1e1f",
            "plaintext_b64": base64.b64encode("Привет".encode("utf-8")).decode("ascii"),
        }
    )
    cases.append(
        {
            "name": "cbc-256-binary",
            "mode": "cbc",
            "bits": 256,
            "charset": "UTF-8",
            "source_charset": "UTF-8",
            "dtype": "binary",
            "secret": secret.decode("ascii"),
            "iv": "202122232425262728292a2b2c2d2e2f",
            "plaintext_b64": base64.b64encode(b"\x00\x01\x02\xff").decode("ascii"),
        }
    )
    for case in cases:
        plaintext = base64.b64decode(case["plaintext_b64"])
        case["token"] = crypto.aes_encrypt(
            plaintext,
            case["secret"].encode("ascii"),
            mode=case["mode"],
            bits=case["bits"],
            charset=case["charset"],
            source_charset=case["source_charset"],
            dtype=case["dtype"],
            iv=bytes.fromhex(case["iv"]),
        )

    base = next(c["token"] for c in cases if c["name"] == "gcm-256-string")
    base_cbc = next(c["token"] for c in cases if c["name"] == "cbc-256-string")

    def negative(name: str, token: str) -> None:
        cases.append(
            {
                "name": name,
                "charset": "UTF-8",
                "source_charset": "UTF-8",
                "dtype": "string",
                "secret": secret.decode("ascii"),
                "token": token,
                "error": True,
            }
        )

    mutations = [
        ("neg-bad-magic", 0, ord("X")),
        ("neg-bad-version", 3, 2),
        ("neg-bad-algo", 4, 3),
        ("neg-bad-kdf", 5, 2),
        ("neg-bad-keybits", 6, 0),
        ("neg-bad-dtype", 8, 9),
        ("neg-bad-charsetlen", 9, 1),
        ("neg-bad-ivlen", 10, 13),
        ("neg-bad-taglen", 23, 15),
    ]
    for name, offset, value in mutations:
        raw = bytearray(_decode_token(base))
        raw[offset] = value
        negative(name, _encode_token(bytes(raw)))

    raw = bytearray(_decode_token(base))
    raw[24] ^= 1  # первый байт tag
    negative("neg-tampered-tag", _encode_token(bytes(raw)))

    raw = bytearray(_decode_token(base_cbc))
    raw[-1] ^= 1
    negative("neg-tampered-cbc", _encode_token(bytes(raw)))

    negative("neg-truncated", _encode_token(_decode_token(base)[:-1]))
    negative("neg-extra-byte", _encode_token(_decode_token(base) + b"\x00"))
    negative("neg-invalid-base64", "!!!")
    return cases


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="P3C reference implementation")
    sub = parser.add_subparsers(dest="command", required=True)

    enc = sub.add_parser("encrypt")
    enc.add_argument("--mode", choices=("gcm", "cbc"), default="gcm")
    enc.add_argument("--bits", type=int, choices=(128, 192, 256), default=256)
    enc.add_argument("--charset", default="UTF-8")
    enc.add_argument("--source-charset", default="UTF-8")
    enc.add_argument("--dtype", choices=tuple(DTYPES), default="string")
    enc.add_argument("--secret", required=True)
    enc.add_argument("--iv")
    enc.add_argument("--in", dest="input", default="-")
    enc.add_argument("--out", dest="output", default="-")

    dec = sub.add_parser("decrypt")
    dec.add_argument("--secret", required=True)
    dec.add_argument("--source-charset", default="UTF-8")
    dec.add_argument("--in", dest="input", default="-")
    dec.add_argument("--out", dest="output", default="-")

    arg = sub.add_parser("argon2")
    arg.add_argument("--password", required=True)
    arg.add_argument("--template", default="")

    fix = sub.add_parser("fixtures")
    fix.add_argument("--out", required=True)

    args = parser.parse_args(argv)
    try:
        if args.command == "encrypt":
            token = crypto.aes_encrypt(
                _read_input(args.input),
                args.secret.encode(charset_codec(args.source_charset), errors="replace"),
                mode=args.mode,
                bits=args.bits,
                charset=args.charset,
                source_charset=args.source_charset,
                dtype=args.dtype,
                iv=_parse_iv(args.iv),
            )
            _write_output(args.output, token.encode("ascii"))
        elif args.command == "decrypt":
            try:
                token = _read_input(args.input).decode("ascii")
            except UnicodeDecodeError as exc:
                raise P3CError("invalid base64") from exc
            data, _ = crypto.aes_decrypt(
                token,
                args.secret.encode(charset_codec(args.source_charset), errors="replace"),
                args.source_charset,
            )
            _write_output(args.output, data)
        elif args.command == "argon2":
            print(crypto.argon2id_crypt(args.password.encode("utf-8"), args.template))
        else:
            cases = fixtures()
            with open(args.out, "w", encoding="utf-8") as handle:
                json.dump(cases, handle, ensure_ascii=False, indent=2)
                handle.write("\n")
    except P3CError as exc:
        print(f"p3c: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
