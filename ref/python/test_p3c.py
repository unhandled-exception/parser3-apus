import base64
import unittest

import p3c


class P3CTest(unittest.TestCase):
    def setUp(self):
        self.secret = b"test-secret"
        self.iv_gcm = bytes.fromhex("000102030405060708090a0b")
        self.iv_cbc = bytes.fromhex("000102030405060708090a0b0c0d0e0f")

    def _encrypt(self, data=b"hello", mode="gcm", bits=256, **kwargs):
        return p3c.encrypt(
            data,
            self.secret,
            mode=mode,
            bits=bits,
            iv=self.iv_gcm if mode == "gcm" else self.iv_cbc,
            **kwargs,
        )

    def _raw(self, token):
        return bytearray(base64.b64decode(token))

    def _token(self, raw):
        return base64.b64encode(bytes(raw)).decode("ascii")

    def test_hkdf_rfc5869_case1(self):
        # RFC 5869 A.1
        ikm = bytes([0x0B] * 22)
        salt = bytes.fromhex("000102030405060708090a0b0c")
        info = bytes.fromhex("f0f1f2f3f4f5f6f7f8f9")
        expected = bytes.fromhex(
            "3cb25f25faacd57a90434f64d0362f2a"
            "2d2d0a90cf1a5a4c5db02d56ecc4c5bf"
            "34007208d5b887185865"
        )
        self.assertEqual(p3c.hkdf(ikm, salt, info, 42), expected)

    def test_roundtrip_modes_and_bits(self):
        for mode, iv in (("gcm", self.iv_gcm), ("cbc", self.iv_cbc)):
            for bits in (128, 192, 256):
                with self.subTest(mode=mode, bits=bits):
                    token = self._encrypt(mode=mode, bits=bits)
                    plain, dtype = p3c.decrypt(token, self.secret)
                    self.assertEqual(plain, b"hello")
                    self.assertEqual(dtype, "string")

    def test_empty_plaintext(self):
        token = self._encrypt(b"")
        plain, _ = p3c.decrypt(token, self.secret)
        self.assertEqual(plain, b"")

    def test_empty_secret(self):
        with self.assertRaises(p3c.P3CError):
            p3c.encrypt(b"x", b"", iv=self.iv_gcm)
        with self.assertRaises(p3c.P3CError):
            p3c.decrypt(self._encrypt(), b"")

    def test_tamper(self):
        raw = self._raw(self._encrypt())
        raw[-1] ^= 0x01
        with self.assertRaises(p3c.P3CError):
            p3c.decrypt(self._token(raw), self.secret)

    def test_header_validation(self):
        raw = self._raw(self._encrypt())
        # GCM UTF-8 header: magic 0..2, version 3, algo 4, kdf 5,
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
                with self.assertRaises(p3c.P3CError):
                    p3c.decrypt(self._token(broken), self.secret)
        with self.assertRaises(p3c.P3CError):
            p3c.decrypt(self._token(raw[:-1]), self.secret)

    def test_charset_1251(self):
        plaintext = "Привет".encode("utf-8")
        token = self._encrypt(
            plaintext,
            charset="WINDOWS-1251",
            source_charset="UTF-8",
            dtype="text",
        )
        decoded, dtype = p3c.decrypt(token, self.secret, source_charset="UTF-8")
        self.assertEqual(decoded, plaintext)
        self.assertEqual(dtype, "text")

    def test_binary(self):
        plaintext = b"\x00\x01\x02\xff"
        token = self._encrypt(plaintext, dtype="binary")
        decoded, dtype = p3c.decrypt(token, self.secret)
        self.assertEqual(decoded, plaintext)
        self.assertEqual(dtype, "binary")

    def test_binary_rejects_charset(self):
        with self.assertRaises(p3c.P3CError):
            self._encrypt(b"x", charset="WINDOWS-1251", dtype="binary")

    def test_unmappable_charset_replaced(self):
        plaintext = "a🙂".encode("utf-8")
        token = self._encrypt(
            plaintext,
            charset="WINDOWS-1251",
            source_charset="UTF-8",
            dtype="text",
        )
        decoded, _ = p3c.decrypt(token, self.secret, source_charset="UTF-8")
        self.assertEqual(decoded, "a?".encode("utf-8"))

    def test_committed_fixtures_match(self):
        import json
        import os

        path = os.path.join(os.path.dirname(__file__), "..", "fixtures", "vectors.json")
        with open(path, encoding="utf-8") as handle:
            committed = json.load(handle)
        self.assertEqual(committed, p3c._fixtures())

    def test_base64_whitespace(self):
        token = self._encrypt()
        spaced = "\n ".join(token[i : i + 10] for i in range(0, len(token), 10))
        plain, _ = p3c.decrypt(spaced, self.secret)
        self.assertEqual(plain, b"hello")

    def test_invalid_base64(self):
        with self.assertRaises(p3c.P3CError):
            p3c.decrypt("!!!", self.secret)

    def test_noncanonical_base64(self):
        token = self._encrypt(b"x")
        alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        compact = token.rstrip("=")
        index = alphabet.index(compact[-1])
        broken = compact[:-1] + alphabet[index + 1] + "="
        self.assertEqual(base64.b64decode(broken), base64.b64decode(token))
        with self.assertRaises(p3c.P3CError):
            p3c.decrypt(broken, self.secret)


if __name__ == "__main__":
    unittest.main()
