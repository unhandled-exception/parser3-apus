#!/usr/bin/env python3
"""CLI референсной реализации P3C."""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys

from apus.crypto import (
    DTYPES,
    Crypto,
    P3CError,
    charset_codec,
    decode_token,
    encode_token,
    normalize_charset,
)

crypto = Crypto()


def _read_input(path: str) -> bytes:
    try:
        if path == "-":
            return sys.stdin.buffer.read()
        with open(path, "rb") as handle:
            return handle.read()
    except OSError as exc:
        raise P3CError(f"cannot read {path}: {exc}") from exc


def _secret_bytes(secret: str, source_charset: str) -> bytes:
    charset = normalize_charset(source_charset)
    try:
        return secret.encode(charset_codec(charset), errors="strict")
    except UnicodeEncodeError as exc:
        if charset == "UTF-8":
            raise P3CError("secret is not valid UTF-8") from exc
        raise P3CError(
            "secret cannot be converted from the source charset to UTF-8"
        ) from exc


def _write_output(path: str, data: bytes) -> None:
    try:
        if path == "-":
            sys.stdout.buffer.write(data)
        else:
            with open(path, "wb") as handle:
                handle.write(data)
    except OSError as exc:
        raise P3CError(f"cannot write {path}: {exc}") from exc


def _parse_iv(value: str | None) -> bytes | None:
    if value is None:
        return None
    try:
        return bytes.fromhex(value)
    except ValueError as exc:
        raise P3CError("--iv must be hex") from exc


def fixtures() -> list[dict]:
    secret = b"test-secret"

    def make_case(name: str, mode: str, bits: int, charset: str, dtype: str,
                  iv: str, plaintext: bytes) -> dict:
        return {
            "name": name,
            "mode": mode,
            "bits": bits,
            "charset": charset,
            "source_charset": "UTF-8",
            "dtype": dtype,
            "secret": secret.decode("ascii"),
            "iv": iv,
            "plaintext_b64": base64.b64encode(plaintext).decode("ascii"),
        }

    cases = []
    for mode, iv_hex in (("gcm", "000102030405060708090a0b"), ("cbc", "000102030405060708090a0b0c0d0e0f")):
        for bits in (128, 192, 256):
            cases.append(make_case(
                f"{mode}-{bits}-string", mode, bits, "UTF-8", "string",
                iv_hex, b"hello P3C",
            ))
    cases.append(make_case(
        "gcm-256-text-1251", "gcm", 256, "WINDOWS-1251", "text",
        "101112131415161718191a1b", "Привет".encode("utf-8"),
    ))
    cases.append(make_case(
        "cbc-256-text-1251", "cbc", 256, "WINDOWS-1251", "text",
        "101112131415161718191a1b1c1d1e1f", "Привет".encode("utf-8"),
    ))
    cases.append(make_case(
        "cbc-256-binary", "cbc", 256, "", "binary",
        "202122232425262728292a2b2c2d2e2f", b"\x00\x01\x02\xff",
    ))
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
        raw = bytearray(decode_token(base))
        raw[offset] = value
        negative(name, encode_token(bytes(raw)))

    raw = bytearray(decode_token(base))
    raw[24] ^= 1  # первый байт tag
    negative("neg-tampered-tag", encode_token(bytes(raw)))

    raw = bytearray(decode_token(base_cbc))
    raw[-1] ^= 1
    negative("neg-tampered-cbc", encode_token(bytes(raw)))

    negative("neg-truncated", encode_token(decode_token(base)[:-1]))
    negative("neg-extra-byte", encode_token(decode_token(base) + b"\x00"))
    negative("neg-invalid-base64", "!!!")

    text_1251 = next(c["token"] for c in cases if c["name"] == "gcm-256-text-1251")
    raw = bytearray(decode_token(text_1251))
    raw[10:22] = b"windows-1251"
    negative("neg-lowercase-charset", encode_token(bytes(raw)))

    raw = bytearray(decode_token(base))
    raw[9] = 5
    raw[10:10] = b"UTF-8"
    negative("neg-utf8-header-charset", encode_token(bytes(raw)))
    return cases


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="P3C reference implementation")
    sub = parser.add_subparsers(dest="command", required=True)

    enc = sub.add_parser("encrypt")
    enc.add_argument("--mode", choices=("gcm", "cbc"), default="gcm")
    enc.add_argument("--bits", type=int, choices=(128, 192, 256), default=256)
    enc.add_argument("--charset", default="")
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
                _secret_bytes(args.secret, args.source_charset),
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
                _secret_bytes(args.secret, args.source_charset),
                args.source_charset,
            )
            _write_output(args.output, data)
        elif args.command == "argon2":
            print(crypto.argon_crypt(args.password.encode("utf-8"), args.template))
        else:
            text = json.dumps(fixtures(), ensure_ascii=False, indent=2) + "\n"
            _write_output(args.out, text.encode("utf-8"))
    except P3CError as exc:
        print(f"p3c: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
