#!/usr/bin/env python3
"""P3C reference implementation (Python).

This is an independent implementation of ref/SPEC.md. It is intentionally a
small standalone script so it can be compared with the Go implementation.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import hmac
import json
import os
import struct
import sys

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

MAGIC = b"P3C"
VERSION = 1
ALGO_GCM = 1
ALGO_CBC = 2
KDF_HKDF_SHA256 = 1
DTYPE_STRING = 1
DTYPE_TEXT = 2
DTYPE_BINARY = 3

DTYPES = {"string": DTYPE_STRING, "text": DTYPE_TEXT, "binary": DTYPE_BINARY}
DTYPE_NAMES = {v: k for k, v in DTYPES.items()}

CHARSETS = {
    "UTF-8": "utf-8",
    "WINDOWS-1251": "cp1251",
    "KOI8-R": "koi8-r",
    "CP866": "cp866",
    "X-MAC-CYRILLIC": "mac_cyrillic",
}

GCM_IV_LEN = 12
CBC_IV_LEN = 16
GCM_TAG_LEN = 16
CBC_TAG_LEN = 32


class P3CError(Exception):
    pass


def charset_codec(name: str) -> str:
    key = name.upper()
    if key not in CHARSETS:
        raise P3CError(f"unknown charset: {name}")
    return CHARSETS[key]


def canonical_charset(name: str) -> str:
    key = name.upper()
    charset_codec(key)
    return key


def transcode(data: bytes, source: str, dest: str) -> bytes:
    source = canonical_charset(source)
    dest = canonical_charset(dest)
    if source == dest:
        return data
    text = data.decode(charset_codec(source), errors="replace")
    return text.encode(charset_codec(dest), errors="replace")


def hkdf(ikm: bytes, salt: bytes, info: bytes, length: int) -> bytes:
    return HKDF(
        algorithm=hashes.SHA256(), length=length, salt=salt, info=info
    ).derive(ikm)


def _key_info(algo: int, bits: int, purpose: str = "") -> bytes:
    if algo == ALGO_GCM:
        return f"P3C-AES-GCM-{bits}-v1".encode("ascii")
    return f"P3C-AES-CBC-{purpose}-{bits}-v1".encode("ascii")


def _build_header(
    algo: int,
    bits: int,
    dtype: int,
    charset: str,
    iv: bytes,
    tag_len: int,
) -> bytes:
    if dtype == DTYPE_BINARY:
        charset_bytes = b""
    else:
        charset = canonical_charset(charset)
        charset_bytes = b"" if charset == "UTF-8" else charset.encode("ascii")
    if len(charset_bytes) > 63:
        raise P3CError("charset name is too long")
    return (
        MAGIC
        + bytes([VERSION, algo, KDF_HKDF_SHA256])
        + struct.pack(">H", bits)
        + bytes([dtype, len(charset_bytes)])
        + charset_bytes
        + bytes([len(iv)])
        + iv
        + bytes([tag_len])
    )


def _decode_base64(token: str) -> bytes:
    compact = "".join(token.split())
    try:
        raw = base64.b64decode(compact, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise P3CError("invalid base64") from exc
    if base64.b64encode(raw).decode("ascii") != compact:
        raise P3CError("non-canonical base64")
    return raw


def encrypt(
    data: bytes,
    secret: bytes,
    mode: str = "gcm",
    bits: int = 256,
    charset: str = "UTF-8",
    source_charset: str = "UTF-8",
    dtype: str = "string",
    iv: bytes | None = None,
) -> str:
    if not secret:
        raise P3CError("secret must not be empty")
    if bits not in (128, 192, 256):
        raise P3CError("bits must be 128, 192 or 256")
    if mode not in ("gcm", "cbc"):
        raise P3CError("mode must be gcm or cbc")
    if dtype not in DTYPES:
        raise P3CError("dtype must be string, text or binary")

    dtype_id = DTYPES[dtype]
    secret_utf8 = transcode(secret, source_charset, "UTF-8")

    if dtype_id == DTYPE_BINARY:
        if canonical_charset(charset) != "UTF-8":
            raise P3CError("charset is not applicable to binary data")
        payload = data
    else:
        payload = transcode(data, source_charset, charset)

    algo = ALGO_GCM if mode == "gcm" else ALGO_CBC
    if iv is None:
        iv = os.urandom(GCM_IV_LEN if algo == ALGO_GCM else CBC_IV_LEN)
    expected_iv = GCM_IV_LEN if algo == ALGO_GCM else CBC_IV_LEN
    if len(iv) != expected_iv:
        raise P3CError(f"iv must be {expected_iv} bytes for {mode}")

    if algo == ALGO_GCM:
        header = _build_header(algo, bits, dtype_id, charset, iv, GCM_TAG_LEN)
        key = hkdf(secret_utf8, iv, _key_info(algo, bits), bits // 8)
        sealed = AESGCM(key).encrypt(iv, payload, header)
        body, tag = sealed[:-GCM_TAG_LEN], sealed[-GCM_TAG_LEN:]
    else:
        header = _build_header(algo, bits, dtype_id, charset, iv, CBC_TAG_LEN)
        enc_key = hkdf(secret_utf8, iv, _key_info(algo, bits, "ENC"), bits // 8)
        mac_key = hkdf(secret_utf8, iv, _key_info(algo, bits, "MAC"), bits // 8)
        padder = padding.PKCS7(128).padder()
        padded = padder.update(payload) + padder.finalize()
        encryptor = Cipher(algorithms.AES(enc_key), modes.CBC(iv)).encryptor()
        body = encryptor.update(padded) + encryptor.finalize()
        tag = hmac.new(mac_key, header + body, hashlib.sha256).digest()

    envelope = header + tag + body
    return base64.b64encode(envelope).decode("ascii")


def _read(data: bytes, pos: int, size: int, what: str) -> tuple[bytes, int]:
    if pos + size > len(data):
        raise P3CError(f"truncated {what}")
    return data[pos : pos + size], pos + size


def _parse_header(data: bytes) -> dict:
    pos = 0
    magic, pos = _read(data, pos, 3, "magic")
    if magic != MAGIC:
        raise P3CError("bad magic")
    version, pos = _read(data, pos, 1, "version")
    if version[0] != VERSION:
        raise P3CError("unsupported version")
    algo, pos = _read(data, pos, 1, "algo")
    if algo[0] not in (ALGO_GCM, ALGO_CBC):
        raise P3CError("unknown algo")
    kdf, pos = _read(data, pos, 1, "kdf")
    if kdf[0] != KDF_HKDF_SHA256:
        raise P3CError("unknown kdf")
    keybits, pos = _read(data, pos, 2, "keybits")
    bits = struct.unpack(">H", keybits)[0]
    if bits not in (128, 192, 256):
        raise P3CError("invalid keybits")
    dtype, pos = _read(data, pos, 1, "dtype")
    if dtype[0] not in DTYPE_NAMES:
        raise P3CError("unknown dtype")
    charset_len, pos = _read(data, pos, 1, "charsetlen")
    if charset_len[0] > 63:
        raise P3CError("charset name is too long")
    charset_bytes, pos = _read(data, pos, charset_len[0], "charset")
    if dtype[0] == DTYPE_BINARY and charset_len[0] != 0:
        raise P3CError("binary data must not carry a charset")
    if dtype[0] != DTYPE_BINARY and charset_len[0] != 0:
        try:
            charset = canonical_charset(charset_bytes.decode("ascii"))
        except (UnicodeDecodeError, P3CError) as exc:
            raise P3CError("unknown charset") from exc
    else:
        charset = "UTF-8"
    iv_len, pos = _read(data, pos, 1, "ivlen")
    expected_iv = GCM_IV_LEN if algo[0] == ALGO_GCM else CBC_IV_LEN
    if iv_len[0] != expected_iv:
        raise P3CError("invalid iv length")
    iv, pos = _read(data, pos, iv_len[0], "iv")
    tag_len, pos = _read(data, pos, 1, "taglen")
    expected_tag = GCM_TAG_LEN if algo[0] == ALGO_GCM else CBC_TAG_LEN
    if tag_len[0] != expected_tag:
        raise P3CError("invalid tag length")
    header = data[:pos]
    tag, pos = _read(data, pos, tag_len[0], "tag")
    return {
        "algo": algo[0],
        "bits": bits,
        "dtype": dtype[0],
        "charset": charset,
        "iv": iv,
        "tag": tag,
        "header": header,
        "body": data[pos:],
    }


def decrypt(
    token: str, secret: bytes, source_charset: str = "UTF-8"
) -> tuple[bytes, str]:
    if not secret:
        raise P3CError("secret must not be empty")
    data = _decode_base64(token)
    header = _parse_header(data)
    secret_utf8 = transcode(secret, source_charset, "UTF-8")

    try:
        if header["algo"] == ALGO_GCM:
            key = hkdf(
                secret_utf8,
                header["iv"],
                _key_info(header["algo"], header["bits"]),
                header["bits"] // 8,
            )
            payload = AESGCM(key).decrypt(
                header["iv"], header["body"] + header["tag"], header["header"]
            )
        else:
            enc_key = hkdf(
                secret_utf8,
                header["iv"],
                _key_info(header["algo"], header["bits"], "ENC"),
                header["bits"] // 8,
            )
            mac_key = hkdf(
                secret_utf8,
                header["iv"],
                _key_info(header["algo"], header["bits"], "MAC"),
                header["bits"] // 8,
            )
            expected = hmac.new(
                mac_key, header["header"] + header["body"], hashlib.sha256
            ).digest()
            if not hmac.compare_digest(expected, header["tag"]):
                raise P3CError("authentication failed")
            decryptor = Cipher(
                algorithms.AES(enc_key), modes.CBC(header["iv"])
            ).decryptor()
            padded = decryptor.update(header["body"]) + decryptor.finalize()
            unpadder = padding.PKCS7(128).unpadder()
            payload = unpadder.update(padded) + unpadder.finalize()
    except (InvalidTag, ValueError) as exc:
        raise P3CError("authentication failed") from exc

    if header["dtype"] == DTYPE_BINARY:
        return payload, "binary"
    return transcode(payload, header["charset"], source_charset), DTYPE_NAMES[
        header["dtype"]
    ]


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


def _parse_iv(value: str | None) -> bytes | None:
    if value is None:
        return None
    try:
        return bytes.fromhex(value)
    except ValueError as exc:
        raise P3CError("--iv must be hex") from exc


def _fixtures() -> list[dict]:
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
        case["token"] = encrypt(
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
        raw = bytearray(base64.b64decode(base))
        raw[offset] = value
        negative(name, base64.b64encode(bytes(raw)).decode("ascii"))

    raw = bytearray(base64.b64decode(base))
    raw[24] ^= 1  # first tag byte
    negative("neg-tampered-tag", base64.b64encode(bytes(raw)).decode("ascii"))

    raw = bytearray(base64.b64decode(base_cbc))
    raw[-1] ^= 1
    negative("neg-tampered-cbc", base64.b64encode(bytes(raw)).decode("ascii"))

    negative("neg-truncated", base64.b64encode(base64.b64decode(base)[:-1]).decode("ascii"))
    negative("neg-extra-byte", base64.b64encode(base64.b64decode(base) + b"\x00").decode("ascii"))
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

    fix = sub.add_parser("fixtures")
    fix.add_argument("--out", required=True)

    args = parser.parse_args(argv)
    try:
        if args.command == "encrypt":
            token = encrypt(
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
            data, _ = decrypt(
                token,
                args.secret.encode(charset_codec(args.source_charset), errors="replace"),
                args.source_charset,
            )
            _write_output(args.output, data)
        else:
            cases = _fixtures()
            with open(args.out, "w", encoding="utf-8") as handle:
                json.dump(cases, handle, ensure_ascii=False, indent=2)
                handle.write("\n")
    except P3CError as exc:
        print(f"p3c: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
