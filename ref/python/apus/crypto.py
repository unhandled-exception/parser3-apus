#!/usr/bin/env python3
"""P3C reference implementation (Python).

This is an independent implementation of ref/SPEC.md. It is intentionally a
small standalone script so it can be compared with the Go implementation.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import os
import struct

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


def hkdf_sha256(ikm: bytes, salt: bytes, info: bytes, length: int) -> bytes:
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
        key = hkdf_sha256(secret_utf8, iv, _key_info(algo, bits), bits // 8)
        sealed = AESGCM(key).encrypt(iv, payload, header)
        body, tag = sealed[:-GCM_TAG_LEN], sealed[-GCM_TAG_LEN:]
    else:
        header = _build_header(algo, bits, dtype_id, charset, iv, CBC_TAG_LEN)
        enc_key = hkdf_sha256(secret_utf8, iv, _key_info(algo, bits, "ENC"), bits // 8)
        mac_key = hkdf_sha256(secret_utf8, iv, _key_info(algo, bits, "MAC"), bits // 8)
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
            key = hkdf_sha256(
                secret_utf8,
                header["iv"],
                _key_info(header["algo"], header["bits"]),
                header["bits"] // 8,
            )
            payload = AESGCM(key).decrypt(
                header["iv"], header["body"] + header["tag"], header["header"]
            )
        else:
            enc_key = hkdf_sha256(
                secret_utf8,
                header["iv"],
                _key_info(header["algo"], header["bits"], "ENC"),
                header["bits"] // 8,
            )
            mac_key = hkdf_sha256(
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




hkdf = hkdf_sha256  # backwards-compatible alias for tests/tools


from dataclasses import dataclass


@dataclass
class Envelope:
    algo: int
    bits: int
    dtype: int
    charset: str
    iv: bytes
    tag: bytes
    header: bytes
    body: bytes


def aes_gcm_encrypt(key: bytes, iv: bytes, plaintext: bytes, aad: bytes = b"") -> tuple[bytes, bytes]:
    sealed = AESGCM(key).encrypt(iv, plaintext, aad)
    return sealed[:-GCM_TAG_LEN], sealed[-GCM_TAG_LEN:]


def aes_gcm_decrypt(key: bytes, iv: bytes, body: bytes, tag: bytes, aad: bytes = b"") -> bytes:
    return AESGCM(key).decrypt(iv, body + tag, aad)


def aes_cbc_encrypt(key: bytes, iv: bytes, plaintext: bytes) -> bytes:
    encryptor = Cipher(algorithms.AES(key), modes.CBC(iv)).encryptor()
    return encryptor.update(plaintext) + encryptor.finalize()


def aes_cbc_decrypt(key: bytes, iv: bytes, body: bytes) -> bytes:
    decryptor = Cipher(algorithms.AES(key), modes.CBC(iv)).decryptor()
    return decryptor.update(body) + decryptor.finalize()


class Crypto:
    """Parser-like P3C implementation for Python.

    The instance is stateless; methods mirror ``apus-crypto:aes-*`` and can be
    used as a base for tools that need to read/write Parser3 P3C envelopes.
    """

    def aes_encrypt(self, data: bytes, secret: bytes, mode: str = "gcm", bits: int = 256,
                    charset: str = "UTF-8", source_charset: str = "UTF-8",
                    dtype: str = "string", iv: bytes | None = None) -> str:
        return encrypt(data, secret, mode=mode, bits=bits, charset=charset,
                       source_charset=source_charset, dtype=dtype, iv=iv)

    def aes_decrypt(self, token: str, secret: bytes, source_charset: str = "UTF-8") -> tuple[bytes, str]:
        return decrypt(token, secret, source_charset=source_charset)

    def aes_genkey(self, bits: int = 256) -> str:
        if bits not in (128, 192, 256):
            raise P3CError("bits must be 128, 192 or 256")
        raw = os.urandom(bits // 8)
        return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")

    def parse_envelope(self, token: str) -> Envelope:
        raw = _decode_base64(token)
        header = _parse_header(raw)
        return Envelope(**header)

    def build_header(self, algo: int, bits: int, dtype: int, charset: str,
                     iv: bytes, tag_len: int) -> bytes:
        return _build_header(algo, bits, dtype, charset, iv, tag_len)

    def build_envelope(self, header: bytes, tag: bytes, body: bytes) -> str:
        return base64.b64encode(header + tag + body).decode("ascii")

    def derive_key(self, secret: bytes, salt: bytes, info: bytes, length: int) -> bytes:
        return hkdf_sha256(secret, salt, info, length)


crypto = Crypto()
