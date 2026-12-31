package apus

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

func mustDecode(t *testing.T, token string) []byte {
	t.Helper()
	raw, err := decodeToken(token)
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
	raw := mustDecode(t, mustEncrypt(t, []byte("hello"), opts))
	raw[len(raw)-1] ^= 0x01
	token := base64.RawURLEncoding.EncodeToString(raw)
	if _, _, err := decrypt(token, []byte("test-secret"), "UTF-8"); err == nil {
		t.Fatal("tampered token accepted")
	}
}

func TestHeaderValidation(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "UTF-8", sourceCharset: "UTF-8", dtype: "string", iv: fixedIV("gcm")}
	raw := mustDecode(t, mustEncrypt(t, []byte("hello"), opts))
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
		token := base64.RawURLEncoding.EncodeToString(broken)
		if _, _, err := decrypt(token, []byte("test-secret"), "UTF-8"); err == nil {
			t.Fatalf("mutation %s accepted", name)
		}
	}
	truncated := base64.RawURLEncoding.EncodeToString(raw[:len(raw)-1])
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
	opts := options{mode: "cbc", bits: 256, charset: "", sourceCharset: "UTF-8", dtype: "binary", iv: fixedIV("cbc")}
	token := mustEncrypt(t, payload, opts)
	plain, dtype, err := decrypt(token, []byte("test-secret"), "UTF-8")
	if err != nil || !bytes.Equal(plain, payload) || dtype != "binary" {
		t.Fatalf("binary roundtrip: %v %x %q", err, plain, dtype)
	}
}

func TestBinaryRejectsCharset(t *testing.T) {
	for _, charset := range []string{"WINDOWS-1251", "UTF-8", "utf-8"} {
		opts := options{mode: "gcm", bits: 256, charset: charset, sourceCharset: "UTF-8", dtype: "binary", iv: fixedIV("gcm")}
		if _, err := encrypt([]byte("x"), []byte("test-secret"), opts); err == nil {
			t.Fatalf("binary accepted explicit charset %q", charset)
		}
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

func TestNonCanonicalBase64IsAccepted(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "UTF-8", sourceCharset: "UTF-8", dtype: "string", iv: fixedIV("gcm")}
	token := mustEncrypt(t, []byte("x"), opts)
	alphabet := "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
	compact := strings.TrimRight(token, "=")
	index := strings.IndexByte(alphabet, compact[len(compact)-1])
	broken := compact[:len(compact)-1] + string(alphabet[index+1]) + "="
	plain, _, err := decrypt(broken, []byte("test-secret"), "UTF-8")
	if err != nil || string(plain) != "x" {
		t.Fatalf("non-canonical base64 rejected: %v %q", err, plain)
	}
}

func TestAESGCMNIST(t *testing.T) {
	iv := make([]byte, 12)
	vectors := []struct {
		bits int
		ct   string
		tag  string
	}{
		{128, "0388dace60b6a392f328c2b971b2fe78", "ab6e47d42cec13bdf53a67b21257bddf"},
		{192, "98e7247c07f0fe411c267e4384b0f600", "2ff58d80033927ab8ef4d4587514f0fb"},
		{256, "cea7403d4d606b6e074ec5d3baf39d18", "d0d1c8a799996bf0265b98b5d48ab919"},
	}
	for _, v := range vectors {
		key := make([]byte, v.bits/8)
		body, tag, err := gcmEncrypt(key, iv, make([]byte, 16), nil)
		if err != nil || hex.EncodeToString(body) != v.ct || hex.EncodeToString(tag) != v.tag {
			t.Fatalf("GCM %d: %x %x %v", v.bits, body, tag, err)
		}
		plain, err := gcmDecrypt(key, iv, body, tag, nil)
		if err != nil || !bytes.Equal(plain, make([]byte, 16)) {
			t.Fatalf("GCM %d decrypt: %v", v.bits, err)
		}
	}
}

func TestAESCBCNIST(t *testing.T) {
	iv, _ := hex.DecodeString("000102030405060708090a0b0c0d0e0f")
	plain, _ := hex.DecodeString("6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710")
	vectors := map[int][2]string{
		128: {"2b7e151628aed2a6abf7158809cf4f3c", "7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b273bed6b8e3c1743b7116e69e222295163ff1caa1681fac09120eca307586e1a7"},
		192: {"8e73b0f7da0e6452c810f32b809079e562f8ead2522c6b7b", "4f021db243bc633d7178183a9fa071e8b4d9ada9ad7dedf4e5e738763f69145a571b242012fb7ae07fa9baac3df102e008b0e27988598881d920a9e64f5615cd"},
		256: {"603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4", "f58c4c04d6e5f1ba779eabfb5f7bfbd69cfc4e967edb808d679f777bc6702c7d39f23369a9d9bacfa530e26304231461b2eb05e2c39be9fcda6c19078c6a9d1b"},
	}
	for bits, pair := range vectors {
		key, _ := hex.DecodeString(pair[0])
		cipher, err := cbcEncrypt(key, iv, plain)
		if err != nil || hex.EncodeToString(cipher) != pair[1] {
			t.Fatalf("CBC %d: %x %v", bits, cipher, err)
		}
		back, err := cbcDecrypt(key, iv, cipher)
		if err != nil || !bytes.Equal(back, plain) {
			t.Fatalf("CBC %d decrypt: %v", bits, err)
		}
	}
}

func TestPublicAPI(t *testing.T) {
	opts := Options{Mode: "gcm", Bits: 128, Charset: "UTF-8", SourceCharset: "UTF-8", DType: "string", IV: fixedIV("gcm")}
	token, err := AESEncrypt([]byte("hello"), []byte("test-secret"), opts)
	if err != nil {
		t.Fatalf("Encrypt: %v", err)
	}
	plain, dtype, err := AESDecrypt(token, []byte("test-secret"), "UTF-8")
	if err != nil || string(plain) != "hello" || dtype != "string" {
		t.Fatalf("Decrypt: %v %q %q", err, plain, dtype)
	}
	env, err := TokenInfo(token)
	if err != nil || env.Bits != 128 || env.Algo != algoGCM || env.Charset != "" {
		t.Fatalf("TokenInfo: %+v %v", env, err)
	}
	for bits, length := range map[int]int{128: 22, 192: 32, 256: 43} {
		key, err := GenKey(bits)
		if err != nil || len(key) != length {
			t.Fatalf("GenKey(%d): %q %v", bits, key, err)
		}
		for _, c := range key {
			if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
				t.Fatalf("GenKey(%d): invalid char %q", bits, c)
			}
		}
	}
	if _, err := GenKey(100); err == nil {
		t.Fatal("GenKey(100) accepted")
	}
}

func TestEmptyCharsetIsUTF8(t *testing.T) {
	base := options{mode: "gcm", bits: 256, charset: "UTF-8", sourceCharset: "UTF-8", dtype: "text", iv: fixedIV("gcm")}
	implicit := base
	implicit.charset = ""
	if got, want := mustEncrypt(t, []byte("Привет"), implicit), mustEncrypt(t, []byte("Привет"), base); got != want {
		t.Fatalf("empty charset token differs from UTF-8: %q vs %q", got, want)
	}
}

func TestHeaderCharsetMustBeCanonical(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "WINDOWS-1251", sourceCharset: "UTF-8", dtype: "text", iv: fixedIV("gcm")}
	raw := mustDecode(t, mustEncrypt(t, []byte("Привет"), opts))

	lower := append([]byte{}, raw...)
	copy(lower[10:22], []byte("windows-1251"))
	if _, err := TokenInfo(base64.RawURLEncoding.EncodeToString(lower)); err == nil {
		t.Fatal("lowercase header charset accepted")
	}

	utf8Opts := opts
	utf8Opts.charset = "UTF-8"
	raw = mustDecode(t, mustEncrypt(t, []byte("x"), utf8Opts))
	explicit := append([]byte{}, raw[:10]...)
	explicit = append(explicit, []byte("UTF-8")...)
	explicit = append(explicit, raw[10:]...)
	explicit[9] = 5
	if _, err := TokenInfo(base64.RawURLEncoding.EncodeToString(explicit)); err == nil {
		t.Fatal("explicit UTF-8 header charset accepted")
	}
}

func TestTokenInfoUnknownAlgoAndKDFRejected(t *testing.T) {
	opts := options{mode: "gcm", bits: 256, charset: "", sourceCharset: "UTF-8", dtype: "string", iv: fixedIV("gcm")}
	raw := mustDecode(t, mustEncrypt(t, []byte("hello"), opts))
	for name, mutation := range map[string][2]int{
		"algo": {4, 3},
		"kdf":  {5, 2},
	} {
		broken := append([]byte{}, raw...)
		broken[mutation[0]] = byte(mutation[1])
		if _, err := TokenInfo(base64.RawURLEncoding.EncodeToString(broken)); err == nil {
			t.Fatalf("TokenInfo accepted unknown %s", name)
		}
	}
}

func TestSecretBytesStrict(t *testing.T) {
	cp1251 := []byte{0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2} // "Привет" в windows-1251
	got, err := SecretBytes(cp1251, "WINDOWS-1251")
	if err != nil || string(got) != "Привет" {
		t.Fatalf("SecretBytes cp1251: %q %v", got, err)
	}
	if _, err := SecretBytes([]byte{0xff}, "UTF-8"); err == nil {
		t.Fatal("invalid UTF-8 secret accepted")
	}
	if _, err := SecretBytes([]byte{0x98}, "WINDOWS-1251"); err == nil {
		t.Fatal("unmappable cp1251 secret accepted")
	}
	opts := options{mode: "gcm", bits: 256, charset: "", sourceCharset: "WINDOWS-1251", dtype: "string", iv: fixedIV("gcm")}
	token, err := encrypt([]byte("hello"), cp1251, opts)
	if err != nil {
		t.Fatalf("cp1251 secret encrypt: %v", err)
	}
	if _, _, err := decrypt(token, cp1251, "WINDOWS-1251"); err != nil {
		t.Fatalf("cp1251 secret decrypt: %v", err)
	}
	encoded, err := EncodeSecret("Привет", "WINDOWS-1251")
	if err != nil || !bytes.Equal(encoded, []byte{0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2}) {
		t.Fatalf("EncodeSecret: %x %v", encoded, err)
	}
	if _, err := EncodeSecret("a🙂", "WINDOWS-1251"); err == nil {
		t.Fatal("EncodeSecret accepted unmappable secret")
	}
	if encoded, err := EncodeSecret("test-secret", ""); err != nil || string(encoded) != "test-secret" {
		t.Fatalf("EncodeSecret empty charset: %q %v", encoded, err)
	}
}

func TestInvalidUTF8SourceBecameQuestionMarks(t *testing.T) {
	got, err := transcode([]byte{0xe2, 0x82}, "UTF-8", "WINDOWS-1251")
	if err != nil || string(got) != "??" {
		t.Fatalf("invalid UTF-8 transcode: %q %v", got, err)
	}
}

func TestKnownEnvelope(t *testing.T) {
	token := "UDNDAQEBAQABAAwAAQIDBAUGBwgJCgsQJzY0NiSHI+ixEfbwIdZr7SIvSh5cYvdY9w=="
	plain, dtype, err := AESDecrypt(token, []byte("test-secret"), "UTF-8")
	if err != nil || string(plain) != "hello P3C" || dtype != "string" {
		t.Fatalf("known envelope: %v %q %q", err, plain, dtype)
	}
}
