package apus

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"crypto/hkdf"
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
	"WINDOWS-1251":   charmap.Windows1251,
	"KOI8-R":         charmap.KOI8R,
	"CP866":          charmap.CodePage866,
	"X-MAC-CYRILLIC": charmap.MacintoshCyrillic,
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

func validBits(bits int) bool {
	return bits == 128 || bits == 192 || bits == 256
}

func canonicalCharset(name string) (string, error) {
	key := strings.ToUpper(name)
	if key != "UTF-8" {
		if _, ok := charsets[key]; !ok {
			return "", fmt.Errorf("unknown charset: %s", name)
		}
	}
	return key, nil
}

func newAESGCM(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func normalizeCharset(name string) (string, error) {
	if name == "" {
		return "UTF-8", nil
	}
	return canonicalCharset(name)
}

func transcode(data []byte, source, dest string) ([]byte, error) {
	source, err := normalizeCharset(source)
	if err != nil {
		return nil, err
	}
	dest, err = normalizeCharset(dest)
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

func encodeUTF8(data []byte, dest string, replace bool) ([]byte, error) {
	enc, ok := charsets[dest]
	if !ok {
		return nil, fmt.Errorf("unknown charset: %s", dest)
	}
	var out []byte
	for _, r := range string(data) {
		piece, _, err := transform.Bytes(enc.NewEncoder(), []byte(string(r)))
		if err != nil {
			if replace {
				out = append(out, '?')
				continue
			}
			return nil, err
		}
		out = append(out, piece...)
	}
	return out, nil
}

func encodeUTF8Strict(data []byte, dest string) ([]byte, error) {
	return encodeUTF8(data, dest, false)
}

func secretUTF8(secret []byte, sourceCharset string) ([]byte, error) {
	source, err := normalizeCharset(sourceCharset)
	if err != nil {
		return nil, err
	}
	if source == "UTF-8" {
		if !utf8.Valid(secret) {
			return nil, errors.New("secret is not valid UTF-8")
		}
		return secret, nil
	}
	utf8Data, _, err := transform.Bytes(charsets[source].NewDecoder(), secret)
	if err != nil {
		return nil, errors.New("secret cannot be converted from the source charset to UTF-8")
	}
	back, err := encodeUTF8Strict(utf8Data, source)
	if err != nil || !bytes.Equal(back, secret) {
		return nil, errors.New("secret cannot be converted from the source charset to UTF-8")
	}
	return utf8Data, nil
}

func encodeUTF8To(data []byte, dest string) ([]byte, error) {
	return encodeUTF8(data, dest, true)
}

func keyInfo(algo, bits int, purpose string) string {
	if algo == algoGCM {
		return fmt.Sprintf("P3C-AES-GCM-%d-v1", bits)
	}
	return fmt.Sprintf("P3C-AES-CBC-%s-%d-v1", purpose, bits)
}

func derive(secret, salt []byte, info string, length int) ([]byte, error) {
	return hkdf.Key(sha256.New, secret, salt, info, length)
}

func buildHeader(algo, bits, dtype int, charset string, iv []byte, tagLen int) ([]byte, error) {
	var charsetBytes []byte
	if dtype != dtypeBinary {
		canonical, err := normalizeCharset(charset)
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
	if !validBits(opts.bits) {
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
	secretKey, err := secretUTF8(secret, opts.sourceCharset)
	if err != nil {
		return "", err
	}
	payload := data
	if dtype == dtypeBinary {
		if opts.charset != "" {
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
		key, err := derive(secretKey, iv, keyInfo(algo, opts.bits, ""), opts.bits/8)
		if err != nil {
			return "", err
		}
		gcm, err := newAESGCM(key)
		if err != nil {
			return "", err
		}
		sealed := gcm.Seal(nil, iv, payload, header)
		body = sealed[:len(sealed)-gcmTagLen]
		tag = sealed[len(sealed)-gcmTagLen:]
	} else {
		encKey, err := derive(secretKey, iv, keyInfo(algo, opts.bits, "ENC"), opts.bits/8)
		if err != nil {
			return "", err
		}
		macKey, err := derive(secretKey, iv, keyInfo(algo, opts.bits, "MAC"), opts.bits/8)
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
	return BuildEnvelope(header, tag, body), nil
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
	if !validBits(header.bits) {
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
	header.charset = ""
	if len(charsetBytes) > 0 {
		for _, b := range charsetBytes {
			if !((b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '-') {
				return nil, errors.New("invalid P3C charset name")
			}
		}
		charset := string(charsetBytes)
		if charset == "UTF-8" {
			return nil, errors.New("non-canonical UTF-8 charset name")
		}
		if _, ok := charsets[charset]; !ok {
			return nil, errors.New("unknown charset")
		}
		header.charset = charset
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

// DecodeToken decodes an envelope token with the reference's loose rules.
func DecodeToken(token string) ([]byte, error) {
	return decodeToken(token)
}

// decodeToken accepts both alphabets, ASCII whitespace and optional padding.
// Trailing bits of the last character are ignored, as the Parser kernel does.
func decodeToken(token string) ([]byte, error) {
	compact := strings.Map(func(r rune) rune {
		switch r {
		case '-':
			return '+'
		case '_':
			return '/'
		case ' ', '\t', '\r', '\n':
			return -1
		}
		return r
	}, token)
	if len(compact)%4 == 1 {
		return nil, errors.New("invalid base64")
	}
	return base64.StdEncoding.DecodeString(compact + strings.Repeat("=", (4-len(compact)%4)%4))
}

func decrypt(token string, secret []byte, sourceCharset string) ([]byte, string, error) {
	if len(secret) == 0 {
		return nil, "", errors.New("secret must not be empty")
	}
	data, err := decodeToken(token)
	if err != nil {
		return nil, "", errors.New("invalid base64")
	}
	header, err := parseHeader(data)
	if err != nil {
		return nil, "", err
	}
	secretKey, err := secretUTF8(secret, sourceCharset)
	if err != nil {
		return nil, "", err
	}
	var payload []byte
	if header.algo == algoGCM {
		key, err := derive(secretKey, header.iv, keyInfo(header.algo, header.bits, ""), header.bits/8)
		if err != nil {
			return nil, "", err
		}
		gcm, err := newAESGCM(key)
		if err != nil {
			return nil, "", err
		}
		sealed := append(append([]byte{}, header.body...), header.tag...)
		payload, err = gcm.Open(nil, header.iv, sealed, header.header)
		if err != nil {
			return nil, "", errors.New("authentication failed")
		}
	} else {
		encKey, err := derive(secretKey, header.iv, keyInfo(header.algo, header.bits, "ENC"), header.bits/8)
		if err != nil {
			return nil, "", err
		}
		macKey, err := derive(secretKey, header.iv, keyInfo(header.algo, header.bits, "MAC"), header.bits/8)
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

// Options повторяет параметры Parser3 aesEncrypt.
type Options struct {
	Mode          string
	Bits          int
	Charset       string
	SourceCharset string
	DType         string
	IV            []byte
}

// Envelope — разобранный P3C-конверт без расшифровки.
type Envelope struct {
	Algo    int
	Bits    int
	DType   int
	Charset string
	IV      []byte
	Tag     []byte
	Header  []byte
	Body    []byte
}

// AESEncrypt собирает P3C-конверт и возвращает base64-токен.
// Parser3: ^apus/crypto:aesEncrypt
func AESEncrypt(data, secret []byte, opts Options) (string, error) {
	return encrypt(data, secret, options{
		mode: opts.Mode, bits: opts.Bits, charset: opts.Charset,
		sourceCharset: opts.SourceCharset, dtype: opts.DType, iv: opts.IV,
	})
}

// AESDecrypt разбирает, проверяет и расшифровывает P3C-токен.
// Parser3: ^apus/crypto:aesDecrypt
// В Parser3 токен можно передать строкой или VFile.
func AESDecrypt(token string, secret []byte, sourceCharset string) ([]byte, string, error) {
	return decrypt(token, secret, sourceCharset)
}

// SecretBytes строго нормализует байты secret из sourceCharset в UTF-8:
// невалидный UTF-8 при UTF-8 source и непереводимые байты — ошибка.
func SecretBytes(secret []byte, sourceCharset string) ([]byte, error) {
	return secretUTF8(secret, sourceCharset)
}

// EncodeSecret строго кодирует UTF-8-строку CLI в байты sourceCharset, чтобы
// передать её secret с тем же SourceCharset в AESEncrypt/AESDecrypt.
func EncodeSecret(value, sourceCharset string) ([]byte, error) {
	charset, err := normalizeCharset(sourceCharset)
	if err != nil {
		return nil, err
	}
	if !utf8.ValidString(value) {
		return nil, errors.New("secret is not valid UTF-8")
	}
	if charset == "UTF-8" {
		return []byte(value), nil
	}
	out, err := encodeUTF8Strict([]byte(value), charset)
	if err != nil {
		return nil, errors.New("secret cannot be converted from the source charset to UTF-8")
	}
	return out, nil
}

// GenKey возвращает clean base64url-секрет длины bits.
// Parser3: ^apus/crypto:genKey
func GenKey(bits int) (string, error) {
	if !validBits(bits) {
		return "", errors.New("bits must be 128, 192 or 256")
	}
	raw := make([]byte, bits/8)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

// TokenInfo разбирает base64 P3C-токен без расшифровки.
// Parser3: ^apus/crypto:tokenInfo
func TokenInfo(token string) (*Envelope, error) {
	raw, err := decodeToken(token)
	if err != nil {
		return nil, errors.New("invalid base64")
	}
	header, err := parseHeader(raw)
	if err != nil {
		return nil, err
	}
	return &Envelope{
		Algo: header.algo, Bits: header.bits, DType: header.dtype,
		Charset: header.charset, IV: header.iv, Tag: header.tag,
		Header: header.header, Body: header.body,
	}, nil
}

// BuildEnvelope склеивает header, tag и body и кодирует в base64.
func BuildEnvelope(header, tag, body []byte) string {
	return base64.RawURLEncoding.EncodeToString(bytes.Join([][]byte{header, tag, body}, nil))
}

// gcmEncrypt — низкоуровневый AES-GCM для NIST KAT.
func gcmEncrypt(key, iv, plain, aad []byte) ([]byte, []byte, error) {
	gcm, err := newAESGCM(key)
	if err != nil {
		return nil, nil, err
	}
	sealed := gcm.Seal(nil, iv, plain, aad)
	return sealed[:len(sealed)-gcmTagLen], sealed[len(sealed)-gcmTagLen:], nil
}

// gcmDecrypt — низкоуровневый AES-GCM для NIST KAT.
func gcmDecrypt(key, iv, body, tag, aad []byte) ([]byte, error) {
	gcm, err := newAESGCM(key)
	if err != nil {
		return nil, err
	}
	return gcm.Open(nil, iv, append(append([]byte{}, body...), tag...), aad)
}

// cbcEncrypt — низкоуровневый AES-CBC без padding для NIST KAT.
func cbcEncrypt(key, iv, plain []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	out := make([]byte, len(plain))
	cipher.NewCBCEncrypter(block, iv).CryptBlocks(out, plain)
	return out, nil
}

// cbcDecrypt — низкоуровневый AES-CBC без padding.
func cbcDecrypt(key, iv, body []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	out := make([]byte, len(body))
	cipher.NewCBCDecrypter(block, iv).CryptBlocks(out, body)
	return out, nil
}
