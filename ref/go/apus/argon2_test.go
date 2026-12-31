package apus

import (
	"encoding/json"
	"os"
	"testing"
)

func TestArgon2Fixtures(t *testing.T) {
	data, err := os.ReadFile("../../fixtures/argon2.json")
	if err != nil {
		t.Fatalf("read fixtures: %v", err)
	}
	var cases []struct {
		Name     string `json:"name"`
		Password string `json:"password"`
		Template string `json:"template"`
		PHC      string `json:"phc"`
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatalf("parse fixtures: %v", err)
	}
	if len(cases) == 0 {
		t.Fatal("no argon2 fixtures")
	}
	for _, c := range cases {
		phc, err := ArgonCrypt([]byte(c.Password), c.Template, nil)
		if err != nil {
			t.Fatalf("%s: %v", c.Name, err)
		}
		if phc != c.PHC {
			t.Fatalf("%s: got %s", c.Name, phc)
		}
		if !ArgonVerify([]byte(c.Password), phc) {
			t.Fatalf("%s: verify failed", c.Name)
		}
		if ArgonVerify([]byte("wrong password"), phc) {
			t.Fatalf("%s: wrong password accepted", c.Name)
		}
	}
}

func TestArgon2Errors(t *testing.T) {
	if _, err := ArgonCrypt(nil, "", nil); err == nil {
		t.Fatal("empty password accepted")
	}
	if _, err := ArgonCrypt([]byte{0xff}, "", nil); err == nil {
		t.Fatal("invalid UTF-8 password accepted")
	}
	if _, err := ArgonCrypt([]byte("x"), "\u00a0$argon2id$v=19$m=19456,t=2,p=1", nil); err == nil {
		t.Fatal("NBSP-padded template accepted")
	}
	bad := []string{
		"$argon2i$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw",
		"$argon2id$v=18$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw",
		"$argon2id$v=19$m=8192,t=2,p=1",
		"$argon2id$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw$AAECAwQFBgc",
		"$argon2id$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw$gYJZtjEAJqjg26xdLmknq8/bB7MiWPrE9hsYuA+SkIU$",
	}
	for _, template := range bad {
		if _, err := ArgonCrypt([]byte("x"), template, nil); err == nil {
			t.Fatalf("accepted %q", template)
		}
	}
}
