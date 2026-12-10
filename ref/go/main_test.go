package main

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"strings"
	"testing"
)

func fixedIV(mode string) []byte {
	if mode == "cbc" {
		value, _ := hex.DecodeString("000102030405060708090a0b0c0d0e0f")
		return value
	}
	value, _ := hex.DecodeString("000102030405060708090a0b")
	return value
}

func mustEncrypt(t *testing.T, data []byte, opts options) string {
	t.Helper()
	token, err := encrypt(data, []byte("test-secret"), opts)
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}
	return token
}

func decodeToken(t *testing.T, token string) []byte {
	t.Helper()
	raw, err := base64.StdEncoding.DecodeString(token)
	if err != nil {
		t.Fatalf("decode token: %v", err)
	}
	return raw
}

func TestHKDFRFC5869Case1(t *testing.T) {
	ikm := bytes.Repeat([]byte{0x0b}, 22)
	salt, _ := hex.DecodeString("000102030405060708090a0b0c")
	info, _ := hex.DecodeString("f0f1f2f3f4f5f6f7f8f9")
	expected, _ := hex.DecodeString(
		"3cb25f25faacd57a90434f64d0362f2a" +
			"2d2d0a90cf1a5a4c5db02d56ecc4c5bf" +
			"34007208d5b887185865",
	)
	got, err := derive(ikm, salt, string(info), 42)
	if err != nil {
		t.Fatalf("derive: %v", err)
	}
	if !bytes.Equal(got, expected) {
		t.Fatalf("HKDF mismatch: %x", got)
	}
}

func TestRoundtripModesAndBits(t *testing.T) {
	for _, mode := range []string{"gcm", "cbc"} {
		for _, bits := range []int{128, 192, 256} {
			opts := options{
				mode: mode, bits: bits, charset: "UTF-8",
				sourceCharset: "UTF-8", dtype: "string", iv: fixedIV(mode),
			}
			token := mustEncrypt(t, []byte("hello"), opts)
			plain, dtype, err := decrypt(token, []byte("test-secret"), "UTF-8")
			if err != nil {
				t.Fatalf("%s/%d decrypt: %v", mode, bits, err)
			}
			if string(plain) != "hello" || dtype != "string" {
				t.Fatalf("%s/%d unexpected result %q %q", mode, bits, plain, dtype)
			}
		}
	}
}

func TestEmptyPlaintext(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "UTF-8", sourceCharset: "UTF-8", dtype: "string", iv: fixedIV("gcm")}
	token := mustEncrypt(t, nil, opts)
	plain, _, err := decrypt(token, []byte("test-secret"), "UTF-8")
	if err != nil || len(plain) != 0 {
		t.Fatalf("empty plaintext: %v %x", err, plain)
	}
}

func TestEmptySecret(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "UTF-8", sourceCharset: "UTF-8", dtype: "string", iv: fixedIV("gcm")}
	if _, err := encrypt([]byte("x"), nil, opts); err == nil {
		t.Fatal("encrypt accepted empty secret")
	}
	token := mustEncrypt(t, []byte("x"), opts)
	if _, _, err := decrypt(token, nil, "UTF-8"); err == nil {
		t.Fatal("decrypt accepted empty secret")
	}
}

func TestTamper(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "UTF-8", sourceCharset: "UTF-8", dtype: "string", iv: fixedIV("gcm")}
	raw := decodeToken(t, mustEncrypt(t, []byte("hello"), opts))
	raw[len(raw)-1] ^= 0x01
	token := base64.StdEncoding.EncodeToString(raw)
	if _, _, err := decrypt(token, []byte("test-secret"), "UTF-8"); err == nil {
		t.Fatal("tampered token accepted")
	}
}

func TestHeaderValidation(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "UTF-8", sourceCharset: "UTF-8", dtype: "string", iv: fixedIV("gcm")}
	raw := decodeToken(t, mustEncrypt(t, []byte("hello"), opts))
	mutations := map[string][2]int{
		"magic":      {0, 'X'},
		"version":    {3, 2},
		"algo":       {4, 3},
		"kdf":        {5, 2},
		"keybits":    {6, 0},
		"dtype":      {8, 9},
		"charsetlen": {9, 1},
		"ivlen":      {10, 13},
		"taglen":     {23, 15},
	}
	for name, mutation := range mutations {
		broken := append([]byte{}, raw...)
		broken[mutation[0]] = byte(mutation[1])
		token := base64.StdEncoding.EncodeToString(broken)
		if _, _, err := decrypt(token, []byte("test-secret"), "UTF-8"); err == nil {
			t.Fatalf("mutation %s accepted", name)
		}
	}
	truncated := base64.StdEncoding.EncodeToString(raw[:len(raw)-1])
	if _, _, err := decrypt(truncated, []byte("test-secret"), "UTF-8"); err == nil {
		t.Fatal("truncated token accepted")
	}
}

func TestCharset1251(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "WINDOWS-1251", sourceCharset: "UTF-8", dtype: "text", iv: fixedIV("gcm")}
	token := mustEncrypt(t, []byte("Привет"), opts)
	plain, dtype, err := decrypt(token, []byte("test-secret"), "UTF-8")
	if err != nil || string(plain) != "Привет" || dtype != "text" {
		t.Fatalf("charset roundtrip: %v %q %q", err, plain, dtype)
	}
}

func TestBinary(t *testing.T) {
	payload := []byte{0x00, 0x01, 0x02, 0xff}
	opts := options{mode: "cbc", bits: 256, charset: "UTF-8", sourceCharset: "UTF-8", dtype: "binary", iv: fixedIV("cbc")}
	token := mustEncrypt(t, payload, opts)
	plain, dtype, err := decrypt(token, []byte("test-secret"), "UTF-8")
	if err != nil || !bytes.Equal(plain, payload) || dtype != "binary" {
		t.Fatalf("binary roundtrip: %v %x %q", err, plain, dtype)
	}
}

func TestBinaryRejectsCharset(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "WINDOWS-1251", sourceCharset: "UTF-8", dtype: "binary", iv: fixedIV("gcm")}
	if _, err := encrypt([]byte("x"), []byte("test-secret"), opts); err == nil {
		t.Fatal("binary accepted a non-UTF-8 charset")
	}
}

func TestUnmappableCharsetReplaced(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "WINDOWS-1251", sourceCharset: "UTF-8", dtype: "text", iv: fixedIV("gcm")}
	token := mustEncrypt(t, []byte("a🙂"), opts)
	plain, _, err := decrypt(token, []byte("test-secret"), "UTF-8")
	if err != nil {
		t.Fatalf("decrypt: %v", err)
	}
	if string(plain) != "a?" {
		t.Fatalf("expected a?, got %q", plain)
	}
}

func TestBase64Whitespace(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "UTF-8", sourceCharset: "UTF-8", dtype: "string", iv: fixedIV("gcm")}
	token := mustEncrypt(t, []byte("hello"), opts)
	spaced := ""
	for i := 0; i < len(token); i += 10 {
		end := i + 10
		if end > len(token) {
			end = len(token)
		}
		spaced += token[i:end] + "\n "
	}
	plain, _, err := decrypt(spaced, []byte("test-secret"), "UTF-8")
	if err != nil || string(plain) != "hello" {
		t.Fatalf("whitespace decode: %v %q", err, plain)
	}
}

func TestInvalidBase64(t *testing.T) {
	if _, _, err := decrypt("!!!", []byte("test-secret"), "UTF-8"); err == nil {
		t.Fatal("invalid base64 accepted")
	}
}

func TestNonCanonicalBase64(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "UTF-8", sourceCharset: "UTF-8", dtype: "string", iv: fixedIV("gcm")}
	token := mustEncrypt(t, []byte("x"), opts)
	alphabet := "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
	compact := strings.TrimRight(token, "=")
	index := strings.IndexByte(alphabet, compact[len(compact)-1])
	broken := compact[:len(compact)-1] + string(alphabet[index+1]) + "="
	if _, _, err := decrypt(broken, []byte("test-secret"), "UTF-8"); err == nil {
		t.Fatal("non-canonical base64 accepted")
	}
}
