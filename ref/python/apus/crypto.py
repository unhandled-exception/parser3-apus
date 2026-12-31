#!/usr/bin/env python3
"""Референсная реализация P3C на Python.

Независимая реализация контракта ref/SPEC.md. Используется для проверки
формата, генерации векторов и как основа для работы с Parser3 P3C.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import os
import re
import struct
from dataclasses import dataclass

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id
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


def normalize_charset(name: str) -> str:
    """Пустой charset означает UTF-8 по умолчанию, как $.charset[] в Parser3."""
    return "UTF-8" if name == "" else canonical_charset(name)


def _decode_utf8_replace(data: bytes) -> str:
    """Декодирует UTF-8 как range в Go: один U+FFFD на невалидный байт."""
    out: list[str] = []
    index = 0
    size = len(data)
    while index < size:
        byte = data[index]
        if byte < 0x80:
            out.append(chr(byte))
            index += 1
            continue
        if 0xC2 <= byte <= 0xDF:
            need = 2
        elif 0xE0 <= byte <= 0xEF:
            need = 3
        elif 0xF0 <= byte <= 0xF4:
            need = 4
        else:
            out.append("\ufffd")
            index += 1
            continue
        if index + need <= size:
            try:
                out.append(data[index : index + need].decode("utf-8"))
                index += need
                continue
            except UnicodeDecodeError:
                pass
        out.append("\ufffd")
        index += 1
    return "".join(out)


def transcode(data: bytes, source: str, dest: str) -> bytes:
    source = normalize_charset(source)
    dest = normalize_charset(dest)
    if source == dest:
        return data
    if source == "UTF-8":
        text = _decode_utf8_replace(data)
    else:
        text = data.decode(charset_codec(source), errors="replace")
    return text.encode(charset_codec(dest), errors="replace")


def secret_utf8(secret: bytes, source_charset: str) -> bytes:
    """Строго переводит secret из source charset в UTF-8.

    Невалидный UTF-8 при UTF-8 source и байты, не проходящие обратный
    перевод, — ошибка, как в адаптере Parser3 (#705).
    """
    source = normalize_charset(source_charset)
    if source == "UTF-8":
        try:
            secret.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise P3CError("secret is not valid UTF-8") from exc
        return secret
    try:
        text = secret.decode(charset_codec(source), errors="strict")
        back = text.encode(charset_codec(source), errors="strict")
    except (UnicodeDecodeError, UnicodeEncodeError) as exc:
        raise P3CError(
            "secret cannot be converted from the source charset to UTF-8"
        ) from exc
    if back != secret:
        raise P3CError(
            "secret cannot be converted from the source charset to UTF-8"
        )
    return text.encode("utf-8")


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
        charset = normalize_charset(charset)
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


_ASCII_SPACES = " \t\r\n"


def encode_token(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_token(token: str) -> bytes:
    """Both alphabets, ASCII whitespace and optional padding are accepted.

    The kernel decoder ignores the unused low bits of the last character, so
    the reference does too; the tag authenticates the bytes, not the spelling.
    """
    compact = "".join(ch for ch in token if ch not in _ASCII_SPACES)
    compact = compact.translate(str.maketrans("-_", "+/"))
    if len(compact) % 4 == 1:
        raise P3CError("unexpected end of base64")
    compact += "=" * (-len(compact) % 4)
    try:
        return base64.b64decode(compact, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise P3CError("invalid base64") from exc


# Parser3: ^apus/crypto:aesEncrypt
def encrypt(
    data: bytes,
    secret: bytes,
    mode: str = "gcm",
    bits: int = 256,
    charset: str = "",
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
    secret_key = secret_utf8(secret, source_charset)

    if dtype_id == DTYPE_BINARY:
        if charset != "":
            raise P3CError("charset is not applicable to binary data")
        payload = data
        header_charset = ""
    else:
        payload_charset = normalize_charset(charset)
        payload = transcode(data, source_charset, payload_charset)
        header_charset = payload_charset

    algo = ALGO_GCM if mode == "gcm" else ALGO_CBC
    iv_len = GCM_IV_LEN if algo == ALGO_GCM else CBC_IV_LEN
    tag_len = GCM_TAG_LEN if algo == ALGO_GCM else CBC_TAG_LEN
    if iv is None:
        iv = os.urandom(iv_len)
    if len(iv) != iv_len:
        raise P3CError(f"iv must be {iv_len} bytes for {mode}")
    header = _build_header(algo, bits, dtype_id, header_charset, iv, tag_len)

    if algo == ALGO_GCM:
        key = hkdf_sha256(secret_key, iv, _key_info(algo, bits), bits // 8)
        sealed = AESGCM(key).encrypt(iv, payload, header)
        body, tag = sealed[:-GCM_TAG_LEN], sealed[-GCM_TAG_LEN:]
    else:
        enc_key = hkdf_sha256(secret_key, iv, _key_info(algo, bits, "ENC"), bits // 8)
        mac_key = hkdf_sha256(secret_key, iv, _key_info(algo, bits, "MAC"), bits // 8)
        padder = padding.PKCS7(128).padder()
        padded = padder.update(payload) + padder.finalize()
        encryptor = Cipher(algorithms.AES(enc_key), modes.CBC(iv)).encryptor()
        body = encryptor.update(padded) + encryptor.finalize()
        tag = hmac.new(mac_key, header + body, hashlib.sha256).digest()

    envelope = header + tag + body
    return encode_token(envelope)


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
    charset = ""
    if dtype[0] != DTYPE_BINARY and charset_len[0] != 0:
        try:
            charset = charset_bytes.decode("ascii")
        except UnicodeDecodeError as exc:
            raise P3CError("invalid P3C charset name") from exc
        if any(not (("A" <= ch <= "Z") or ("0" <= ch <= "9") or ch == "-")
               for ch in charset):
            raise P3CError("invalid P3C charset name")
        if charset == "UTF-8":
            raise P3CError("non-canonical UTF-8 charset name")
        if charset not in CHARSETS:
            raise P3CError("unknown charset")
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


# Parser3: ^apus/crypto:aesDecrypt
# В Parser3 токен можно передать строкой или VFile.
def decrypt(
    token: str, secret: bytes, source_charset: str = "UTF-8"
) -> tuple[bytes, str]:
    if not secret:
        raise P3CError("secret must not be empty")
    data = decode_token(token)
    header = _parse_header(data)
    secret_key = secret_utf8(secret, source_charset)

    try:
        if header["algo"] == ALGO_GCM:
            key = hkdf_sha256(
                secret_key,
                header["iv"],
                _key_info(header["algo"], header["bits"]),
                header["bits"] // 8,
            )
            payload = AESGCM(key).decrypt(
                header["iv"], header["body"] + header["tag"], header["header"]
            )
        else:
            enc_key = hkdf_sha256(
                secret_key,
                header["iv"],
                _key_info(header["algo"], header["bits"], "ENC"),
                header["bits"] // 8,
            )
            mac_key = hkdf_sha256(
                secret_key,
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


# --- Argon2id (PHC string) -------------------------------------------------

ARGON2_DEFAULT_M = 65536
ARGON2_DEFAULT_T = 3
ARGON2_DEFAULT_P = 4
ARGON2_DEFAULT_HASH_LEN = 32
ARGON2_SALT_LEN = 16
ARGON2_MIN_M = 16384
ARGON2_MAX_M = 2097152
ARGON2_MIN_T, ARGON2_MAX_T = 1, 10
ARGON2_MIN_P, ARGON2_MAX_P = 1, 8
ARGON2_MIN_SALT_LEN, ARGON2_MAX_SALT_LEN = 8, 64
ARGON2_MIN_HASH_LEN, ARGON2_MAX_HASH_LEN = 16, 64

_ARGON2_RE = re.compile(
    r"^\$argon2id\$v=(?P<v>[0-9]+)\$m=(?P<m>[0-9]+),t=(?P<t>[0-9]+),p=(?P<p>[0-9]+)"
    r"(?:\$(?P<salt>[A-Za-z0-9+/]+))?(?:\$(?P<hash>[A-Za-z0-9+/]+))?\$?$"
)


def _phc_b64(text: str) -> bytes:
    if not text or "=" in text:
        raise P3CError("invalid base64 in PHC string")
    try:
        raw = base64.b64decode(text + "=" * (-len(text) % 4), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise P3CError("invalid base64 in PHC string") from exc
    if base64.b64encode(raw).decode("ascii").rstrip("=") != text:
        raise P3CError("invalid base64 in PHC string")
    return raw


def _phc_encode(m: int, t: int, p: int, salt: bytes, digest: bytes) -> str:
    def enc(value: bytes) -> str:
        return base64.b64encode(value).decode("ascii").rstrip("=")

    return f"$argon2id$v=19$m={m},t={t},p={p}${enc(salt)}${enc(digest)}"


def _trim_ascii(text: str) -> str:
    return text.strip(" \t\r\n")


def _parse_argon2(template: str | None) -> dict:
    request = {
        "m": ARGON2_DEFAULT_M,
        "t": ARGON2_DEFAULT_T,
        "p": ARGON2_DEFAULT_P,
        "salt": None,
        "hash_len": ARGON2_DEFAULT_HASH_LEN,
    }
    text = _trim_ascii(template or "")
    if text in ("", "$argon2id$"):
        return request
    if not text.startswith("$argon2id$"):
        raise P3CError("only argon2id is supported")
    match = _ARGON2_RE.match(text)
    if not match:
        if text.startswith("$argon2id$v="):
            raise P3CError("invalid argon2id hash string")
        raise P3CError("only argon2id is supported")
    if match.group("v") != "19":
        raise P3CError("argon2id version must be 19")
    for key in ("m", "t", "p"):
        value = match.group(key)
        if len(value) > 10 or (len(value) > 1 and value[0] == "0"):
            raise P3CError("invalid argon2id hash string")
        try:
            request[key] = int(value)
        except ValueError as exc:
            raise P3CError("invalid argon2id hash string") from exc
    salt = match.group("salt")
    digest = match.group("hash")
    if text.endswith("$") and digest:
        raise P3CError("invalid argon2id hash string")
    if salt:
        request["salt"] = _phc_b64(salt)
        if not ARGON2_MIN_SALT_LEN <= len(request["salt"]) <= ARGON2_MAX_SALT_LEN:
            raise P3CError("argon2id parameters are out of range")
    if digest:
        decoded = _phc_b64(digest)
        request["hash_len"] = len(decoded)
        if not ARGON2_MIN_HASH_LEN <= request["hash_len"] <= ARGON2_MAX_HASH_LEN:
            raise P3CError("argon2id parameters are out of range")
    if not (
        ARGON2_MIN_M <= request["m"] <= ARGON2_MAX_M
        and ARGON2_MIN_T <= request["t"] <= ARGON2_MAX_T
        and ARGON2_MIN_P <= request["p"] <= ARGON2_MAX_P
    ):
        raise P3CError("argon2id parameters are out of range")
    return request


# Parser3: ^apus/crypto:argonCrypt
def argon_crypt(password: bytes, template: str | None = None, *,
                   salt: bytes | None = None) -> str:
    """Hash or re-hash an Argon2id password, returning the full PHC string."""
    if not password:
        raise P3CError("password must not be empty")
    try:
        password.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise P3CError("password is not valid UTF-8") from exc
    request = _parse_argon2(template)
    salt = request["salt"] if request["salt"] is not None else salt
    if salt is None:
        salt = os.urandom(ARGON2_SALT_LEN)
    if not ARGON2_MIN_SALT_LEN <= len(salt) <= ARGON2_MAX_SALT_LEN:
        raise P3CError("argon2id parameters are out of range")
    kdf = Argon2id(
        salt=salt,
        length=request["hash_len"],
        iterations=request["t"],
        lanes=request["p"],
        memory_cost=request["m"],
    )
    digest = kdf.derive(password)
    return _phc_encode(request["m"], request["t"], request["p"], salt, digest)


# Parser3: ^apus/crypto:argonVerify
def argon_verify(password: bytes, phc: str) -> bool:
    """Recompute the PHC string and compare it with the stored one."""
    stored = _trim_ascii(phc or "")
    try:
        recomputed = argon_crypt(password, stored)
    except P3CError:
        return False
    return hmac.compare_digest(recomputed, stored)


class Crypto:
    """P3C-реализация в стиле Parser для Python.

    Экземпляр не хранит состояние; методы повторяют ``apus/crypto:aesEncrypt``,
    ``aesDecrypt``, ``genKey`` и другие методы Parser3.
    """

    # Parser3: ^apus/crypto:aesEncrypt
    def aes_encrypt(self, data: bytes, secret: bytes, mode: str = "gcm", bits: int = 256,
                    charset: str = "", source_charset: str = "UTF-8",
                    dtype: str = "string", iv: bytes | None = None) -> str:
        return encrypt(data, secret, mode=mode, bits=bits, charset=charset,
                       source_charset=source_charset, dtype=dtype, iv=iv)

    # Parser3: ^apus/crypto:aesDecrypt
    # В Parser3 токен можно передать строкой или VFile.
    def aes_decrypt(self, token: str, secret: bytes, source_charset: str = "UTF-8") -> tuple[bytes, str]:
        return decrypt(token, secret, source_charset=source_charset)

    # Parser3: ^apus/crypto:genKey
    def gen_key(self, bits: int = 256) -> str:
        if bits not in (128, 192, 256):
            raise P3CError("bits must be 128, 192 or 256")
        raw = os.urandom(bits // 8)
        return encode_token(raw)

    # Parser3: ^apus/crypto:tokenInfo
    def token_info(self, token: str) -> Envelope:
        raw = decode_token(token)
        header = _parse_header(raw)
        return Envelope(**header)

    # Parser3: ^apus/crypto:argonCrypt
    def argon_crypt(self, password: bytes, template: str | None = None,
                       *, salt: bytes | None = None) -> str:
        return argon_crypt(password, template, salt=salt)

    # Parser3: ^apus/crypto:argonVerify
    def argon_verify(self, password: bytes, phc: str) -> bool:
        return argon_verify(password, phc)


crypto = Crypto()
