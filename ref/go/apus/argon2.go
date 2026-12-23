package apus

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

// Argon2id defaults and limits, in lockstep with ref/SPEC.md.
const (
	Argon2DefaultM       = 65536
	Argon2DefaultT       = 3
	Argon2DefaultP       = 4
	Argon2DefaultHashLen = 32
	Argon2SaltLen        = 16
	Argon2MinM           = 16384
	Argon2MaxM           = 2097152
	Argon2MinT           = 1
	Argon2MaxT           = 10
	Argon2MinP           = 1
	Argon2MaxP           = 8
	Argon2MinSaltLen     = 8
	Argon2MaxSaltLen     = 64
	Argon2MinHashLen     = 16
	Argon2MaxHashLen     = 64
)

var (
	errArgon2Algo         = errors.New("only argon2id is supported")
	errArgon2Version      = errors.New("argon2id version must be 19")
	errArgon2Format       = errors.New("invalid argon2id hash string")
	errArgon2Range        = errors.New("argon2id parameters are out of range")
	errArgon2Password     = errors.New("password must not be empty")
	errArgon2PasswordUTF8 = errors.New("password is not valid UTF-8")
	errArgon2Base64       = errors.New("invalid base64 in PHC string")
)

var argon2TemplateRE = regexp.MustCompile(
	`^\$argon2id\$v=([0-9]+)\$m=([0-9]+),t=([0-9]+),p=([0-9]+)` +
		`(?:\$([A-Za-z0-9+/]+))?(?:\$([A-Za-z0-9+/]+))?\$?$`)

type argon2Request struct {
	m, t, p uint32
	salt    []byte
	hashLen uint32
}

// phcBase64 decodes an unpadded standard-base64 PHC field and requires the
// canonical spelling, so a stored string always re-encodes to itself.
func phcBase64(text string) ([]byte, error) {
	if text == "" || strings.Contains(text, "=") || len(text)%4 == 1 {
		return nil, errArgon2Base64
	}
	raw, err := base64.StdEncoding.DecodeString(text + strings.Repeat("=", (4-len(text)%4)%4))
	if err != nil {
		return nil, errArgon2Base64
	}
	if base64.RawStdEncoding.EncodeToString(raw) != text {
		return nil, errArgon2Base64
	}
	return raw, nil
}

func phcEncode(m, t, p uint32, salt, digest []byte) string {
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		m, t, p,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(digest))
}

func canonicalUint(text string) (uint32, error) {
	if len(text) > 1 && text[0] == '0' {
		return 0, errArgon2Format
	}
	value, err := strconv.ParseUint(text, 10, 32)
	if err != nil {
		return 0, errArgon2Format
	}
	return uint32(value), nil
}

func trimASCII(text string) string {
	return strings.Trim(text, " \t\r\n")
}

func parseArgon2Template(template string) (*argon2Request, error) {
	request := &argon2Request{
		m: Argon2DefaultM, t: Argon2DefaultT, p: Argon2DefaultP,
		hashLen: Argon2DefaultHashLen,
	}
	text := trimASCII(template)
	if text == "" || text == "$argon2id$" {
		return request, nil
	}
	if !strings.HasPrefix(text, "$argon2id$") {
		return nil, errArgon2Algo
	}
	match := argon2TemplateRE.FindStringSubmatch(text)
	if match == nil {
		if strings.HasPrefix(text, "$argon2id$v=") {
			return nil, errArgon2Format
		}
		return nil, errArgon2Algo
	}
	if match[1] != "19" {
		return nil, errArgon2Version
	}
	var err error
	if request.m, err = canonicalUint(match[2]); err != nil {
		return nil, err
	}
	if request.t, err = canonicalUint(match[3]); err != nil {
		return nil, err
	}
	if request.p, err = canonicalUint(match[4]); err != nil {
		return nil, err
	}
	if strings.HasSuffix(text, "$") && match[6] != "" {
		return nil, errArgon2Format
	}
	if match[5] != "" {
		salt, err := phcBase64(match[5])
		if err != nil {
			return nil, err
		}
		if len(salt) < Argon2MinSaltLen || len(salt) > Argon2MaxSaltLen {
			return nil, errArgon2Range
		}
		request.salt = salt
	}
	if match[6] != "" {
		digest, err := phcBase64(match[6])
		if err != nil {
			return nil, err
		}
		if len(digest) < Argon2MinHashLen || len(digest) > Argon2MaxHashLen {
			return nil, errArgon2Range
		}
		request.hashLen = uint32(len(digest))
	}
	if request.m < Argon2MinM || request.m > Argon2MaxM ||
		request.t < Argon2MinT || request.t > Argon2MaxT ||
		request.p < Argon2MinP || request.p > Argon2MaxP {
		return nil, errArgon2Range
	}
	return request, nil
}

// Argon2IDCrypt hashes or re-hashes a password and returns the full PHC
// string. An explicit salt is only used when the template has none; it exists
// for deterministic reference fixtures.
// Parser3: ^apus/crypto:argon2idCrypt
func Argon2IDCrypt(password []byte, template string, salt []byte) (string, error) {
	if len(password) == 0 {
		return "", errArgon2Password
	}
	if !utf8.Valid(password) {
		return "", errArgon2PasswordUTF8
	}
	request, err := parseArgon2Template(template)
	if err != nil {
		return "", err
	}
	if request.salt != nil {
		salt = request.salt
	}
	if salt == nil {
		salt = make([]byte, Argon2SaltLen)
		if _, err := rand.Read(salt); err != nil {
			return "", err
		}
	}
	if len(salt) < Argon2MinSaltLen || len(salt) > Argon2MaxSaltLen {
		return "", errArgon2Range
	}
	digest := argon2.IDKey(password, salt, request.t, request.m, uint8(request.p), request.hashLen)
	return phcEncode(request.m, request.t, request.p, salt, digest), nil
}

// Argon2IDVerify recomputes the PHC string and compares it in constant time.
// Parser3: ^apus/crypto:argon2idVerify
func Argon2IDVerify(password []byte, phc string) bool {
	stored := trimASCII(phc)
	recomputed, err := Argon2IDCrypt(password, stored, nil)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(recomputed), []byte(stored)) == 1
}
