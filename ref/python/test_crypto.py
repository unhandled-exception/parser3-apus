import base64
import json
import os
import unittest

from apus.crypto import (
    Crypto, P3CError, aes_cbc_decrypt, aes_cbc_encrypt,
    aes_gcm_decrypt, aes_gcm_encrypt, decode_token, encode_token, hkdf_sha256,
)
import cli


class CryptoTest(unittest.TestCase):
    def setUp(self):
        self.secret = b"test-secret"
        self.crypto = Crypto()
        self.iv_gcm = bytes.fromhex("000102030405060708090a0b")
        self.iv_cbc = bytes.fromhex("000102030405060708090a0b0c0d0e0f")

    def _encrypt(self, data=b"hello", mode="gcm", bits=256, **kwargs):
        return self.crypto.aes_encrypt(
            data,
            self.secret,
            mode=mode,
            bits=bits,
            iv=self.iv_gcm if mode == "gcm" else self.iv_cbc,
            **kwargs,
        )

    def _raw(self, token):
        return bytearray(decode_token(token))

    def _token(self, raw):
        return encode_token(bytes(raw))

    def test_hkdf_rfc5869_case1(self):
        # RFC 5869, пример A.1
        ikm = bytes([0x0B] * 22)
        salt = bytes.fromhex("000102030405060708090a0b0c")
        info = bytes.fromhex("f0f1f2f3f4f5f6f7f8f9")
        expected = bytes.fromhex(
            "3cb25f25faacd57a90434f64d0362f2a"
            "2d2d0a90cf1a5a4c5db02d56ecc4c5bf"
            "34007208d5b887185865"
        )
        self.assertEqual(hkdf_sha256(ikm, salt, info, 42), expected)

    def test_roundtrip_modes_and_bits(self):
        for mode, iv in (("gcm", self.iv_gcm), ("cbc", self.iv_cbc)):
            for bits in (128, 192, 256):
                with self.subTest(mode=mode, bits=bits):
                    token = self._encrypt(mode=mode, bits=bits)
                    plain, dtype = self.crypto.aes_decrypt(token, self.secret)
                    self.assertEqual(plain, b"hello")
                    self.assertEqual(dtype, "string")

    def test_empty_plaintext(self):
        token = self._encrypt(b"")
        plain, _ = self.crypto.aes_decrypt(token, self.secret)
        self.assertEqual(plain, b"")

    def test_empty_secret(self):
        with self.assertRaises(P3CError):
            self.crypto.aes_encrypt(b"x", b"", iv=self.iv_gcm)
        with self.assertRaises(P3CError):
            self.crypto.aes_decrypt(self._encrypt(), b"")

    def test_tamper(self):
        raw = self._raw(self._encrypt())
        raw[-1] ^= 0x01
        with self.assertRaises(P3CError):
            self.crypto.aes_decrypt(self._token(raw), self.secret)

    def test_header_validation(self):
        raw = self._raw(self._encrypt())
        # Заголовок GCM UTF-8: magic 0..2, version 3, algo 4, kdf 5,
        # keybits 6..7, dtype 8, charsetlen 9, ivlen 10, taglen 23.
        mutations = {
            "magic": (0, ord("X")),
            "version": (3, 2),
            "algo": (4, 3),
            "kdf": (5, 2),
            "keybits": (6, 0),
            "dtype": (8, 9),
            "charsetlen": (9, 1),
            "ivlen": (10, 13),
            "taglen": (23, 15),
        }
        for name, (offset, value) in mutations.items():
            with self.subTest(field=name):
                broken = bytearray(raw)
                broken[offset] = value
                with self.assertRaises(P3CError):
                    self.crypto.aes_decrypt(self._token(broken), self.secret)
        with self.assertRaises(P3CError):
            self.crypto.aes_decrypt(self._token(raw[:-1]), self.secret)

    def test_charset_1251(self):
        plaintext = "Привет".encode("utf-8")
        token = self._encrypt(
            plaintext,
            charset="WINDOWS-1251",
            source_charset="UTF-8",
            dtype="text",
        )
        decoded, dtype = self.crypto.aes_decrypt(token, self.secret, source_charset="UTF-8")
        self.assertEqual(decoded, plaintext)
        self.assertEqual(dtype, "text")

    def test_binary(self):
        plaintext = b"\x00\x01\x02\xff"
        token = self._encrypt(plaintext, dtype="binary")
        decoded, dtype = self.crypto.aes_decrypt(token, self.secret)
        self.assertEqual(decoded, plaintext)
        self.assertEqual(dtype, "binary")

    def test_binary_rejects_charset(self):
        with self.assertRaises(P3CError):
            self._encrypt(b"x", charset="WINDOWS-1251", dtype="binary")

    def test_unmappable_charset_replaced(self):
        plaintext = "a🙂".encode("utf-8")
        token = self._encrypt(
            plaintext,
            charset="WINDOWS-1251",
            source_charset="UTF-8",
            dtype="text",
        )
        decoded, _ = self.crypto.aes_decrypt(token, self.secret, source_charset="UTF-8")
        self.assertEqual(decoded, "a?".encode("utf-8"))

    def test_aes_gcm_nist_kat(self):
        for bits, empty_tag, ct, tag in (
            (128, "58e2fccefa7e3061367f1d57a4e7455a", None, None),
            (192, "cd33b28ac773f74ba00ed1f312572435", None, None),
            (256, "530f8afbc74536b9a963b4f1c4cb738b", None, None),
        ):
            key = bytes(bits // 8)
            iv = bytes(12)
            with self.subTest(bits=bits, case="empty"):
                body, got = aes_gcm_encrypt(key, iv, b"")
                self.assertEqual(body, b"")
                self.assertEqual(got.hex(), empty_tag)
            with self.subTest(bits=bits, case="block"):
                body, got = aes_gcm_encrypt(key, iv, bytes(16))
                expected_ct = {
                    128: "0388dace60b6a392f328c2b971b2fe78",
                    192: "98e7247c07f0fe411c267e4384b0f600",
                    256: "cea7403d4d606b6e074ec5d3baf39d18",
                }[bits]
                expected_tag = {
                    128: "ab6e47d42cec13bdf53a67b21257bddf",
                    192: "2ff58d80033927ab8ef4d4587514f0fb",
                    256: "d0d1c8a799996bf0265b98b5d48ab919",
                }[bits]
                self.assertEqual(body.hex(), expected_ct)
                self.assertEqual(got.hex(), expected_tag)
                self.assertEqual(aes_gcm_decrypt(key, iv, body, got), bytes(16))

    def test_aes_cbc_nist_kat(self):
        iv = bytes.fromhex("000102030405060708090a0b0c0d0e0f")
        plain = bytes.fromhex(
            "6bc1bee22e409f96e93d7e117393172a"
            "ae2d8a571e03ac9c9eb76fac45af8e51"
            "30c81c46a35ce411e5fbc1191a0a52ef"
            "f69f2445df4f9b17ad2b417be66c3710"
        )
        vectors = {
            128: (
                "2b7e151628aed2a6abf7158809cf4f3c",
                "7649abac8119b246cee98e9b12e9197d"
                "5086cb9b507219ee95db113a917678b2"
                "73bed6b8e3c1743b7116e69e22229516"
                "3ff1caa1681fac09120eca307586e1a7",
            ),
            192: (
                "8e73b0f7da0e6452c810f32b809079e562f8ead2522c6b7b",
                "4f021db243bc633d7178183a9fa071e8"
                "b4d9ada9ad7dedf4e5e738763f69145a"
                "571b242012fb7ae07fa9baac3df102e0"
                "08b0e27988598881d920a9e64f5615cd",
            ),
            256: (
                "603deb1015ca71be2b73aef0857d7781"
                "1f352c073b6108d72d9810a30914dff4",
                "f58c4c04d6e5f1ba779eabfb5f7bfbd6"
                "9cfc4e967edb808d679f777bc6702c7d"
                "39f23369a9d9bacfa530e26304231461"
                "b2eb05e2c39be9fcda6c19078c6a9d1b",
            ),
        }
        for bits, (key_hex, expected_hex) in vectors.items():
            with self.subTest(bits=bits):
                key = bytes.fromhex(key_hex)
                cipher = aes_cbc_encrypt(key, iv, plain)
                self.assertEqual(cipher.hex(), expected_hex)
                self.assertEqual(aes_cbc_decrypt(key, iv, cipher), plain)

    def test_aes_genkey(self):
        for bits, length in ((128, 22), (192, 32), (256, 43)):
            key = self.crypto.aes_genkey(bits)
            self.assertEqual(len(key), length)
            self.assertRegex(key, r"^[A-Za-z0-9_-]+$")

    def test_committed_fixtures_match(self):
        path = os.path.join(os.path.dirname(__file__), "..", "fixtures", "vectors.json")
        with open(path, encoding="utf-8") as handle:
            committed = json.load(handle)
        self.assertEqual(committed, cli.fixtures())

    def test_base64_whitespace(self):
        token = self._encrypt()
        spaced = "\n ".join(token[i : i + 10] for i in range(0, len(token), 10))
        plain, _ = self.crypto.aes_decrypt(spaced, self.secret)
        self.assertEqual(plain, b"hello")

    def test_invalid_base64(self):
        with self.assertRaises(P3CError):
            self.crypto.aes_decrypt("!!!", self.secret)

    def test_noncanonical_base64_is_accepted(self):
        token = self._encrypt(b"x")
        alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        compact = token.rstrip("=")
        index = alphabet.index(compact[-1])
        broken = compact[:-1] + alphabet[index + 1]
        plain, _ = self.crypto.aes_decrypt(broken, self.secret)
        self.assertEqual(plain, b"x")

    def test_argon2id_fixture(self):
        template = (
            "$argon2id$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw"
        )
        expected = (
            "$argon2id$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw$"
            "gYJZtjEAJqjg26xdLmknq8/bB7MiWPrE9hsYuA+SkIU"
        )
        phc = self.crypto.argon2id_crypt(b"correct horse battery staple", template)
        self.assertEqual(phc, expected)
        self.assertTrue(self.crypto.argon2id_verify(b"correct horse battery staple", phc))
        self.assertFalse(self.crypto.argon2id_verify(b"wrong password", phc))

    def test_argon2id_committed_fixtures(self):
        path = os.path.join(os.path.dirname(__file__), "..", "fixtures", "argon2.json")
        with open(path, encoding="utf-8") as handle:
            cases = json.load(handle)
        for case in cases:
            phc = self.crypto.argon2id_crypt(case["password"].encode("utf-8"), case["template"])
            self.assertEqual(phc, case["phc"], case["name"])
            self.assertTrue(self.crypto.argon2id_verify(case["password"].encode("utf-8"), phc))

    def test_argon2id_errors(self):
        with self.assertRaises(P3CError):
            self.crypto.argon2id_crypt(b"")
        with self.assertRaises(P3CError):
            self.crypto.argon2id_crypt(b"x", "$argon2i$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw")
        with self.assertRaises(P3CError):
            self.crypto.argon2id_crypt(b"x", "$argon2id$v=18$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw")
        with self.assertRaises(P3CError):
            self.crypto.argon2id_crypt(b"x", "$argon2id$v=19$m=8192,t=2,p=1")
        with self.assertRaises(P3CError):
            self.crypto.argon2id_crypt(b"x", (
                "$argon2id$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw$"
                "gYJZtjEAJqjg26xdLmknq8/bB7MiWPrE9hsYuA+SkIU$"
            ))
        with self.assertRaises(P3CError):
            self.crypto.argon2id_crypt(b"\xff")
        with self.assertRaises(P3CError):
            self.crypto.argon2id_crypt(b"x", "\u00a0$argon2id$v=19$m=19456,t=2,p=1")


if __name__ == "__main__":
    unittest.main()
