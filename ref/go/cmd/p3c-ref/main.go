package main

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"

	apus "parser3apus/ref/apus"
)

type fixture struct {
	Name          string `json:"name"`
	Mode          string `json:"mode,omitempty"`
	Bits          int    `json:"bits,omitempty"`
	Charset       string `json:"charset"`
	SourceCharset string `json:"source_charset"`
	DTYPE         string `json:"dtype"`
	Secret        string `json:"secret"`
	IV            string `json:"iv,omitempty"`
	PlaintextB64  string `json:"plaintext_b64,omitempty"`
	Token         string `json:"token"`
	Error         bool   `json:"error,omitempty"`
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
	case "argon2":
		runArgon2(os.Args[2:])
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
	charset := fs.String("charset", "", "payload charset (empty means UTF-8)")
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
	secretBytes, err := apus.EncodeSecret(*secret, *sourceCharset)
	if err != nil {
		fail(err.Error())
	}
	data, err := readInput(*input)
	if err != nil {
		fail(err.Error())
	}
	token, err := apus.AESEncrypt(data, secretBytes, apus.Options{
		Mode: *mode, Bits: *bits, Charset: *charset,
		SourceCharset: *sourceCharset, DType: *dtype, IV: iv,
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
	secretBytes, err := apus.EncodeSecret(*secret, *sourceCharset)
	if err != nil {
		fail(err.Error())
	}
	tokenBytes, err := readInput(*input)
	if err != nil {
		fail(err.Error())
	}
	plain, _, err := apus.AESDecrypt(string(tokenBytes), secretBytes, *sourceCharset)
	if err != nil {
		fail(err.Error())
	}
	if err := writeOutput(*output, plain); err != nil {
		fail(err.Error())
	}
}

func runArgon2(args []string) {
	fs := flag.NewFlagSet("argon2", flag.ExitOnError)
	password := fs.String("password", "", "password")
	template := fs.String("template", "", "PHC template")
	_ = fs.Parse(args)
	phc, err := apus.ArgonCrypt([]byte(*password), *template, nil)
	if err != nil {
		fail(err.Error())
	}
	fmt.Println(phc)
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
		token, err := apus.AESEncrypt([]byte(plaintext), secretBytes, apus.Options{
			Mode: mode, Bits: bits, Charset: charset,
			SourceCharset: "UTF-8", DType: dtype, IV: ivBytes,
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
	add("cbc-256-text-1251", "cbc", 256, "WINDOWS-1251", "text", "101112131415161718191a1b1c1d1e1f", "Привет")
	add("cbc-256-binary", "cbc", 256, "", "binary", "202122232425262728292a2b2c2d2e2f", "\x00\x01\x02\xff")

	addNegative := func(name, token string) {
		cases = append(cases, fixture{
			Name: name, Charset: "UTF-8", SourceCharset: "UTF-8",
			DTYPE: "string", Secret: secret, Token: token, Error: true,
		})
	}
	tokenByName := func(name string) string {
		for _, item := range cases {
			if item.Name == name {
				return item.Token
			}
		}
		return ""
	}
	baseToken := tokenByName("gcm-256-string")
	baseRaw, _ := apus.DecodeToken(baseToken)
	mutate := func(name string, offset int, value byte) {
		raw := append([]byte{}, baseRaw...)
		raw[offset] = value
		addNegative(name, base64.RawURLEncoding.EncodeToString(raw))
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
	addNegative("neg-tampered-tag", base64.RawURLEncoding.EncodeToString(tamperedTag))

	cbcToken := tokenByName("cbc-256-string")
	cbcRaw, _ := apus.DecodeToken(cbcToken)
	cbcRaw[len(cbcRaw)-1] ^= 1
	addNegative("neg-tampered-cbc", base64.RawURLEncoding.EncodeToString(cbcRaw))

	addNegative("neg-truncated", base64.RawURLEncoding.EncodeToString(baseRaw[:len(baseRaw)-1]))
	addNegative("neg-extra-byte", base64.RawURLEncoding.EncodeToString(append(append([]byte{}, baseRaw...), 0)))
	addNegative("neg-invalid-base64", "!!!")

	text1251 := tokenByName("gcm-256-text-1251")
	textRaw, _ := apus.DecodeToken(text1251)
	lower := append([]byte{}, textRaw...)
	copy(lower[10:22], []byte("windows-1251"))
	addNegative("neg-lowercase-charset", base64.RawURLEncoding.EncodeToString(lower))

	utf8Header := append([]byte{}, baseRaw[:10]...)
	utf8Header = append(utf8Header, []byte("UTF-8")...)
	utf8Header = append(utf8Header, baseRaw[10:]...)
	utf8Header[9] = 5
	addNegative("neg-utf8-header-charset", base64.RawURLEncoding.EncodeToString(utf8Header))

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
