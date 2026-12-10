package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"golang.org/x/crypto/hkdf"
	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/transform"
)

const (
	magic         = "P3C"
	version       = 1
	algoGCM       = 1
	algoCBC       = 2
	kdfHKDFSHA    = 1
	dtypeString   = 1
	dtypeText     = 2
	dtypeBinary   = 3
	gcmIVLen      = 12
	cbcIVLen      = 16
	gcmTagLen     = 16
	cbcTagLen     = 32
	maxCharsetLen = 63
)

var charsets = map[string]encoding.Encoding{
	"WINDOWS-1251": charmap.Windows1251,
	"KOI8-R":       charmap.KOI8R,
	"KOI8-U":       charmap.KOI8U,
	"CP866":        charmap.CodePage866,
}

var dtypeIDs = map[string]int{
	"string": dtypeString,
	"text":   dtypeText,
	"binary": dtypeBinary,
}

var dtypeNames = map[int]string{
	dtypeString: "string",
	dtypeText:   "text",
	dtypeBinary: "binary",
}

type options struct {
	mode          string
	bits          int
	charset       string
	sourceCharset string
	dtype         string
	iv            []byte
}

type parsedHeader struct {
	algo    int
	bits    int
	dtype   int
	charset string
	iv      []byte
	tag     []byte
	header  []byte
	body    []byte
}

type fixture struct {
	Name          string `json:"name"`
	Mode          string `json:"mode"`
	Bits          int    `json:"bits"`
	Charset       string `json:"charset"`
	SourceCharset string `json:"source_charset"`
	DTYPE         string `json:"dtype"`
	Secret        string `json:"secret"`
	IV            string `json:"iv"`
	PlaintextB64  string `json:"plaintext_b64"`
	Token         string `json:"token"`
	Error         bool   `json:"error,omitempty"`
}

func canonicalCharset(name string) (string, error) {
	key := strings.ToUpper(name)
	if key == "UTF-8" {
		return key, nil
	}
	if _, ok := charsets[key]; !ok {
		return "", fmt.Errorf("unknown charset: %s", name)
	}
	return key, nil
}

func transcode(data []byte, source, dest string) ([]byte, error) {
	source, err := canonicalCharset(source)
	if err != nil {
		return nil, err
	}
	dest, err = canonicalCharset(dest)
	if err != nil {
		return nil, err
	}
	if source == dest {
		return data, nil
	}
	utf8Data := data
	if source != "UTF-8" {
		utf8Data, _, err = transform.Bytes(charsets[source].NewDecoder(), data)
		if err != nil {
			return nil, err
		}
	}
	if dest == "UTF-8" {
		return utf8Data, nil
	}
	return encodeUTF8To(utf8Data, dest)
}

func encodeUTF8To(data []byte, dest string) ([]byte, error) {
	enc, ok := charsets[dest]
	if !ok {
		return nil, fmt.Errorf("unknown charset: %s", dest)
	}
	var out []byte
	for _, r := range string(data) {
		piece, _, err := transform.Bytes(enc.NewEncoder(), []byte(string(r)))
		if err != nil {
			out = append(out, '?')
			continue
		}
		out = append(out, piece...)
	}
	return out, nil
}

func fromUTF8String(value, charset string) ([]byte, error) {
	charset, err := canonicalCharset(charset)
	if err != nil {
		return nil, err
	}
	if charset == "UTF-8" {
		return []byte(value), nil
	}
	return encodeUTF8To([]byte(value), charset)
}

func keyInfo(algo, bits int, purpose string) string {
	if algo == algoGCM {
		return fmt.Sprintf("P3C-AES-GCM-%d-v1", bits)
	}
	return fmt.Sprintf("P3C-AES-CBC-%s-%d-v1", purpose, bits)
}

func derive(secret, salt []byte, info string, length int) ([]byte, error) {
	reader := hkdf.New(sha256.New, secret, salt, []byte(info))
	out := make([]byte, length)
	if _, err := io.ReadFull(reader, out); err != nil {
		return nil, err
	}
	return out, nil
}

func buildHeader(algo, bits, dtype int, charset string, iv []byte, tagLen int) ([]byte, error) {
	var charsetBytes []byte
	if dtype == dtypeBinary {
		charsetBytes = nil
	} else {
		canonical, err := canonicalCharset(charset)
		if err != nil {
			return nil, err
		}
		if canonical != "UTF-8" {
			charsetBytes = []byte(canonical)
		}
	}
	if len(charsetBytes) > maxCharsetLen {
		return nil, errors.New("charset name is too long")
	}
	var buf bytes.Buffer
	buf.WriteString(magic)
	buf.WriteByte(version)
	buf.WriteByte(byte(algo))
	buf.WriteByte(kdfHKDFSHA)
	_ = binary.Write(&buf, binary.BigEndian, uint16(bits))
	buf.WriteByte(byte(dtype))
	buf.WriteByte(byte(len(charsetBytes)))
	buf.Write(charsetBytes)
	buf.WriteByte(byte(len(iv)))
	buf.Write(iv)
	buf.WriteByte(byte(tagLen))
	return buf.Bytes(), nil
}

func encrypt(data, secret []byte, opts options) (string, error) {
	if len(secret) == 0 {
		return "", errors.New("secret must not be empty")
	}
	if opts.bits != 128 && opts.bits != 192 && opts.bits != 256 {
		return "", errors.New("bits must be 128, 192 or 256")
	}
	dtype, ok := dtypeIDs[opts.dtype]
	if !ok {
		return "", errors.New("dtype must be string, text or binary")
	}
	algo := algoGCM
	ivLen := gcmIVLen
	tagLen := gcmTagLen
	if opts.mode == "cbc" {
		algo = algoCBC
		ivLen = cbcIVLen
		tagLen = cbcTagLen
	} else if opts.mode != "gcm" {
		return "", errors.New("mode must be gcm or cbc")
	}
	secretUTF8, err := transcode(secret, opts.sourceCharset, "UTF-8")
	if err != nil {
		return "", err
	}
	payload := data
	if dtype == dtypeBinary {
		canonical, err := canonicalCharset(opts.charset)
		if err != nil {
			return "", err
		}
		if canonical != "UTF-8" {
			return "", errors.New("charset is not applicable to binary data")
		}
	} else {
		payload, err = transcode(data, opts.sourceCharset, opts.charset)
		if err != nil {
			return "", err
		}
	}
	iv := opts.iv
	if iv == nil {
		iv = make([]byte, ivLen)
		if _, err := rand.Read(iv); err != nil {
			return "", err
		}
	}
	if len(iv) != ivLen {
		return "", fmt.Errorf("iv must be %d bytes for %s", ivLen, opts.mode)
	}
	header, err := buildHeader(algo, opts.bits, dtype, opts.charset, iv, tagLen)
	if err != nil {
		return "", err
	}
	var body, tag []byte
	if algo == algoGCM {
		key, err := derive(secretUTF8, iv, keyInfo(algo, opts.bits, ""), opts.bits/8)
		if err != nil {
			return "", err
		}
		block, err := aes.NewCipher(key)
		if err != nil {
			return "", err
		}
		gcm, err := cipher.NewGCM(block)
		if err != nil {
			return "", err
		}
		sealed := gcm.Seal(nil, iv, payload, header)
		body = sealed[:len(sealed)-gcmTagLen]
		tag = sealed[len(sealed)-gcmTagLen:]
	} else {
		encKey, err := derive(secretUTF8, iv, keyInfo(algo, opts.bits, "ENC"), opts.bits/8)
		if err != nil {
			return "", err
		}
		macKey, err := derive(secretUTF8, iv, keyInfo(algo, opts.bits, "MAC"), opts.bits/8)
		if err != nil {
			return "", err
		}
		pad := aes.BlockSize - len(payload)%aes.BlockSize
		padded := append(append([]byte{}, payload...), bytes.Repeat([]byte{byte(pad)}, pad)...)
		block, err := aes.NewCipher(encKey)
		if err != nil {
			return "", err
		}
		body = make([]byte, len(padded))
		cipher.NewCBCEncrypter(block, iv).CryptBlocks(body, padded)
		mac := hmac.New(sha256.New, macKey)
		mac.Write(header)
		mac.Write(body)
		tag = mac.Sum(nil)
	}
	envelope := append(append(append([]byte{}, header...), tag...), body...)
	return base64.StdEncoding.EncodeToString(envelope), nil
}

func parseHeader(data []byte) (*parsedHeader, error) {
	pos := 0
	take := func(n int, what string) ([]byte, error) {
		if n < 0 || pos+n > len(data) {
			return nil, fmt.Errorf("truncated %s", what)
		}
		out := data[pos : pos+n]
		pos += n
		return out, nil
	}
	gotMagic, err := take(3, "magic")
	if err != nil {
		return nil, err
	}
	if string(gotMagic) != magic {
		return nil, errors.New("bad magic")
	}
	gotVersion, err := take(1, "version")
	if err != nil {
		return nil, err
	}
	if gotVersion[0] != version {
		return nil, errors.New("unsupported version")
	}
	gotAlgo, err := take(1, "algo")
	if err != nil {
		return nil, err
	}
	header := &parsedHeader{algo: int(gotAlgo[0])}
	if header.algo != algoGCM && header.algo != algoCBC {
		return nil, errors.New("unknown algo")
	}
	gotKDF, err := take(1, "kdf")
	if err != nil {
		return nil, err
	}
	if gotKDF[0] != kdfHKDFSHA {
		return nil, errors.New("unknown kdf")
	}
	keybits, err := take(2, "keybits")
	if err != nil {
		return nil, err
	}
	header.bits = int(binary.BigEndian.Uint16(keybits))
	if header.bits != 128 && header.bits != 192 && header.bits != 256 {
		return nil, errors.New("invalid keybits")
	}
	gotDType, err := take(1, "dtype")
	if err != nil {
		return nil, err
	}
	header.dtype = int(gotDType[0])
	if _, ok := dtypeNames[header.dtype]; !ok {
		return nil, errors.New("unknown dtype")
	}
	charsetLen, err := take(1, "charsetlen")
	if err != nil {
		return nil, err
	}
	if int(charsetLen[0]) > maxCharsetLen {
		return nil, errors.New("charset name is too long")
	}
	charsetBytes, err := take(int(charsetLen[0]), "charset")
	if err != nil {
		return nil, err
	}
	if header.dtype == dtypeBinary && len(charsetBytes) != 0 {
		return nil, errors.New("binary data must not carry a charset")
	}
	header.charset = "UTF-8"
	if len(charsetBytes) > 0 {
		canonical, err := canonicalCharset(string(charsetBytes))
		if err != nil {
			return nil, errors.New("unknown charset")
		}
		header.charset = canonical
	}
	ivLen, err := take(1, "ivlen")
	if err != nil {
		return nil, err
	}
	expectedIV := gcmIVLen
	if header.algo == algoCBC {
		expectedIV = cbcIVLen
	}
	if int(ivLen[0]) != expectedIV {
		return nil, errors.New("invalid iv length")
	}
	header.iv, err = take(expectedIV, "iv")
	if err != nil {
		return nil, err
	}
	tagLen, err := take(1, "taglen")
	if err != nil {
		return nil, err
	}
	expectedTag := gcmTagLen
	if header.algo == algoCBC {
		expectedTag = cbcTagLen
	}
	if int(tagLen[0]) != expectedTag {
		return nil, errors.New("invalid tag length")
	}
	header.header = data[:pos]
	header.tag, err = take(expectedTag, "tag")
	if err != nil {
		return nil, err
	}
	header.body = data[pos:]
	return header, nil
}

func decrypt(token string, secret []byte, sourceCharset string) ([]byte, string, error) {
	if len(secret) == 0 {
		return nil, "", errors.New("secret must not be empty")
	}
	compact := strings.Join(strings.Fields(token), "")
	data, err := base64.StdEncoding.Strict().DecodeString(compact)
	if err != nil {
		return nil, "", errors.New("invalid base64")
	}
	header, err := parseHeader(data)
	if err != nil {
		return nil, "", err
	}
	secretUTF8, err := transcode(secret, sourceCharset, "UTF-8")
	if err != nil {
		return nil, "", err
	}
	var payload []byte
	if header.algo == algoGCM {
		key, err := derive(secretUTF8, header.iv, keyInfo(header.algo, header.bits, ""), header.bits/8)
		if err != nil {
			return nil, "", err
		}
		block, err := aes.NewCipher(key)
		if err != nil {
			return nil, "", err
		}
		gcm, err := cipher.NewGCM(block)
		if err != nil {
			return nil, "", err
		}
		sealed := append(append([]byte{}, header.body...), header.tag...)
		payload, err = gcm.Open(nil, header.iv, sealed, header.header)
		if err != nil {
			return nil, "", errors.New("authentication failed")
		}
	} else {
		encKey, err := derive(secretUTF8, header.iv, keyInfo(header.algo, header.bits, "ENC"), header.bits/8)
		if err != nil {
			return nil, "", err
		}
		macKey, err := derive(secretUTF8, header.iv, keyInfo(header.algo, header.bits, "MAC"), header.bits/8)
		if err != nil {
			return nil, "", err
		}
		mac := hmac.New(sha256.New, macKey)
		mac.Write(header.header)
		mac.Write(header.body)
		if !hmac.Equal(mac.Sum(nil), header.tag) {
			return nil, "", errors.New("authentication failed")
		}
		if len(header.body) == 0 || len(header.body)%aes.BlockSize != 0 {
			return nil, "", errors.New("authentication failed")
		}
		block, err := aes.NewCipher(encKey)
		if err != nil {
			return nil, "", err
		}
		padded := make([]byte, len(header.body))
		cipher.NewCBCDecrypter(block, header.iv).CryptBlocks(padded, header.body)
		pad := int(padded[len(padded)-1])
		if pad < 1 || pad > aes.BlockSize {
			return nil, "", errors.New("authentication failed")
		}
		for _, value := range padded[len(padded)-pad:] {
			if int(value) != pad {
				return nil, "", errors.New("authentication failed")
			}
		}
		payload = padded[:len(padded)-pad]
	}
	if header.dtype == dtypeBinary {
		return payload, "binary", nil
	}
	plain, err := transcode(payload, header.charset, sourceCharset)
	if err != nil {
		return nil, "", err
	}
	return plain, dtypeNames[header.dtype], nil
}

func readInput(path string) ([]byte, error) {
	if path == "-" {
		return io.ReadAll(os.Stdin)
	}
	return os.ReadFile(path)
}

func writeOutput(path string, data []byte) error {
	if path == "-" {
		_, err := os.Stdout.Write(data)
		return err
	}
	return os.WriteFile(path, data, 0o644)
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: p3c-ref <encrypt|decrypt|fixtures> ...")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "encrypt":
		runEncrypt(os.Args[2:])
	case "decrypt":
		runDecrypt(os.Args[2:])
	case "fixtures":
		runFixtures(os.Args[2:])
	default:
		fmt.Fprintln(os.Stderr, "unknown command")
		os.Exit(2)
	}
}

func runEncrypt(args []string) {
	fs := flag.NewFlagSet("encrypt", flag.ExitOnError)
	mode := fs.String("mode", "gcm", "gcm or cbc")
	bits := fs.Int("bits", 256, "128, 192 or 256")
	charset := fs.String("charset", "UTF-8", "payload charset")
	sourceCharset := fs.String("source-charset", "UTF-8", "input charset")
	dtype := fs.String("dtype", "string", "string, text or binary")
	secret := fs.String("secret", "", "secret text")
	ivHex := fs.String("iv", "", "test-only IV in hex")
	input := fs.String("in", "-", "input file")
	output := fs.String("out", "-", "output file")
	_ = fs.Parse(args)
	if *secret == "" {
		fail("secret must not be empty")
	}
	var iv []byte
	if *ivHex != "" {
		var err error
		iv, err = hex.DecodeString(*ivHex)
		if err != nil {
			fail("--iv must be hex")
		}
	}
	secretBytes, err := fromUTF8String(*secret, *sourceCharset)
	if err != nil {
		fail(err.Error())
	}
	data, err := readInput(*input)
	if err != nil {
		fail(err.Error())
	}
	token, err := encrypt(data, secretBytes, options{
		mode: *mode, bits: *bits, charset: *charset,
		sourceCharset: *sourceCharset, dtype: *dtype, iv: iv,
	})
	if err != nil {
		fail(err.Error())
	}
	if err := writeOutput(*output, []byte(token)); err != nil {
		fail(err.Error())
	}
}

func runDecrypt(args []string) {
	fs := flag.NewFlagSet("decrypt", flag.ExitOnError)
	secret := fs.String("secret", "", "secret text")
	sourceCharset := fs.String("source-charset", "UTF-8", "output charset")
	input := fs.String("in", "-", "input token file")
	output := fs.String("out", "-", "output file")
	_ = fs.Parse(args)
	if *secret == "" {
		fail("secret must not be empty")
	}
	secretBytes, err := fromUTF8String(*secret, *sourceCharset)
	if err != nil {
		fail(err.Error())
	}
	tokenBytes, err := readInput(*input)
	if err != nil {
		fail(err.Error())
	}
	plain, _, err := decrypt(string(tokenBytes), secretBytes, *sourceCharset)
	if err != nil {
		fail(err.Error())
	}
	if err := writeOutput(*output, plain); err != nil {
		fail(err.Error())
	}
}

func runFixtures(args []string) {
	fs := flag.NewFlagSet("fixtures", flag.ExitOnError)
	output := fs.String("out", "-", "output JSON")
	_ = fs.Parse(args)
	secret := "test-secret"
	ivGCM := "000102030405060708090a0b"
	ivCBC := "000102030405060708090a0b0c0d0e0f"
	cases := []fixture{}
	add := func(name, mode string, bits int, charset, dtype, iv, plaintext string) {
		secretBytes := []byte(secret)
		ivBytes, _ := hex.DecodeString(iv)
		token, err := encrypt([]byte(plaintext), secretBytes, options{
			mode: mode, bits: bits, charset: charset,
			sourceCharset: "UTF-8", dtype: dtype, iv: ivBytes,
		})
		if err != nil {
			fail(err.Error())
		}
		cases = append(cases, fixture{
			Name: name, Mode: mode, Bits: bits, Charset: charset,
			SourceCharset: "UTF-8", DTYPE: dtype, Secret: secret, IV: iv,
			PlaintextB64: base64.StdEncoding.EncodeToString([]byte(plaintext)),
			Token:        token,
		})
	}
	for _, mode := range []string{"gcm", "cbc"} {
		iv := ivGCM
		if mode == "cbc" {
			iv = ivCBC
		}
		for _, bits := range []int{128, 192, 256} {
			add(fmt.Sprintf("%s-%d-string", mode, bits), mode, bits, "UTF-8", "string", iv, "hello P3C")
		}
	}
	add("gcm-256-text-1251", "gcm", 256, "WINDOWS-1251", "text", "101112131415161718191a1b", "Привет")
	add("cbc-256-binary", "cbc", 256, "UTF-8", "binary", "202122232425262728292a2b2c2d2e2f", "\x00\x01\x02\xff")

	addNegative := func(name, token, mode string, bits int) {
		cases = append(cases, fixture{
			Name: name, Mode: mode, Bits: bits, Charset: "UTF-8",
			SourceCharset: "UTF-8", DTYPE: "string", Secret: secret,
			Token: token, Error: true,
		})
	}
	baseToken := ""
	for _, item := range cases {
		if item.Name == "gcm-256-string" {
			baseToken = item.Token
			break
		}
	}
	baseRaw, _ := base64.StdEncoding.DecodeString(baseToken)
	mutate := func(name string, offset int, value byte) {
		raw := append([]byte{}, baseRaw...)
		raw[offset] = value
		addNegative(name, base64.StdEncoding.EncodeToString(raw), "gcm", 256)
	}
	mutate("neg-bad-magic", 0, 'X')
	mutate("neg-bad-version", 3, 2)
	mutate("neg-bad-algo", 4, 3)
	mutate("neg-bad-kdf", 5, 2)
	mutate("neg-bad-keybits", 6, 0)
	mutate("neg-bad-dtype", 8, 9)
	mutate("neg-bad-charsetlen", 9, 1)
	mutate("neg-bad-ivlen", 10, 13)
	mutate("neg-bad-taglen", 23, 15)

	tamperedTag := append([]byte{}, baseRaw...)
	tamperedTag[24] ^= 1
	addNegative("neg-tampered-tag", base64.StdEncoding.EncodeToString(tamperedTag), "gcm", 256)

	cbcToken := ""
	for _, item := range cases {
		if item.Name == "cbc-256-string" {
			cbcToken = item.Token
			break
		}
	}
	cbcRaw, _ := base64.StdEncoding.DecodeString(cbcToken)
	cbcRaw[len(cbcRaw)-1] ^= 1
	addNegative("neg-tampered-cbc", base64.StdEncoding.EncodeToString(cbcRaw), "cbc", 256)

	addNegative("neg-truncated", base64.StdEncoding.EncodeToString(baseRaw[:len(baseRaw)-1]), "gcm", 256)
	addNegative("neg-extra-byte", base64.StdEncoding.EncodeToString(append(append([]byte{}, baseRaw...), 0)), "gcm", 256)
	addNegative("neg-invalid-base64", "!!!", "gcm", 256)

	out, err := json.MarshalIndent(cases, "", "  ")
	if err != nil {
		fail(err.Error())
	}
	out = append(out, '\n')
	if err := writeOutput(*output, out); err != nil {
		fail(err.Error())
	}
}

func fail(message string) {
	fmt.Fprintf(os.Stderr, "p3c-ref: %s\n", message)
	os.Exit(1)
}
