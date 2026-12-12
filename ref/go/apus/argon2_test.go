package apus

import "testing"

func TestArgon2Fixtures(t *testing.T) {
	cases := []struct {
		name     string
		template string
		phc      string
	}{
		{
			name:     "owasp-19m-t2-p1",
			template: "$argon2id$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw",
			phc:      "$argon2id$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw$gYJZtjEAJqjg26xdLmknq8/bB7MiWPrE9hsYuA+SkIU",
		},
		{
			name:     "rfc-second-64m-t3-p4",
			template: "$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBgcICQoLDA0ODw",
			phc:      "$argon2id$v=19$m=65536,t=3,p=4$AAECAwQFBgcICQoLDA0ODw$hTsnKkTbFCHAKWJmmlXrCZTzyrOF7RxMeSU+7hm6tJ4",
		},
	}
	for _, c := range cases {
		phc, err := Argon2IDCrypt([]byte("correct horse battery staple"), c.template, nil)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if phc != c.phc {
			t.Fatalf("%s: got %s", c.name, phc)
		}
		if !Argon2IDVerify([]byte("correct horse battery staple"), phc) {
			t.Fatalf("%s: verify failed", c.name)
		}
		if Argon2IDVerify([]byte("wrong password"), phc) {
			t.Fatalf("%s: wrong password accepted", c.name)
		}
	}
}

func TestArgon2Errors(t *testing.T) {
	if _, err := Argon2IDCrypt(nil, "", nil); err == nil {
		t.Fatal("empty password accepted")
	}
	if _, err := Argon2IDCrypt([]byte{0xff}, "", nil); err == nil {
		t.Fatal("invalid UTF-8 password accepted")
	}
	if _, err := Argon2IDCrypt([]byte("x"), "\u00a0$argon2id$v=19$m=19456,t=2,p=1", nil); err == nil {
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
		if _, err := Argon2IDCrypt([]byte("x"), template, nil); err == nil {
			t.Fatalf("accepted %q", template)
		}
	}
}
