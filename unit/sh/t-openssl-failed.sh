#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

if [ ! -x "$ROOT/bin/parser3" ]; then
	echo "openssl-failed: SKIP (bin/parser3 not built)"
	exit 77
fi

sandbox="$TMP_ROOT/openssl-failed"
mkdir -p "$sandbox/bin/lib" "$sandbox/tests/results" "$sandbox/etc"
cp "$ROOT/bin/parser3" "$sandbox/bin/"
for lib in "$ROOT"/bin/lib/*; do
	[ -f "$lib" ] || continue
	cp "$lib" "$sandbox/bin/lib/"
done
cp -R "$ROOT/bin/charsets" "$sandbox/bin/"
cp -R "$ROOT/parser3/etc/parser3.charsets" "$sandbox/etc/"
cp "$ROOT/parser3/tests/results/auto.p" "$sandbox/tests/results/auto.p"

# default_properties делает fetch алгоритмов OpenSSL неуспешным, чтобы
# публичные методы классов получили сбой бэкенда без поломки вендорной сборки.
cat > "$sandbox/openssl.cnf" <<'EOF_CNF'
openssl_conf = openssl_init
[openssl_init]
alg_section = evp_sect
[evp_sect]
default_properties = fips=yes
EOF_CNF

cat > "$sandbox/tests/openssl-failed.html" <<'EOF_HTML'
@main[]
Encrypt: ^try-catch{^apus/crypto:aesEncrypt[x;secret]}
Decrypt: ^try-catch{^apus/crypto:aesDecrypt[UDNDAQEBAQABAAwWhBx6RbWFfcDk68AQGLBzWacme2pY_XdTn8C2f-8;secret]}
Digest: ^try-catch{^apus/crypto:digest[sha256;data]}
Argon: ^try-catch{^apus/crypto:argonCrypt[password]}
LegacyEncrypt: ^try-catch{^apus/legacy:pgAESEncrypt[x;0123456789abcdef]}
LegacyDecrypt: ^try-catch{^apus/legacy:pgAESDecrypt[AAAAAAAAAAAAAAAAAAAAAA==;0123456789abcdef]}
EOF_HTML

cd "$sandbox/tests"
set +e
LAST_OUTPUT=$(
	TZ=Europe/Moscow \
	OPENSSL_CONF="$sandbox/openssl.cnf" \
	SERVER_SOFTWARE=make_test \
	PATH_TRANSLATED=openssl-failed.html \
	PATH_INFO=/tests/openssl-failed.html \
	SCRIPT_NAME=/tests/openssl-failed.html \
	CGI_PARSER_CONFIG="$sandbox/tests/results/auto.p" \
	"$sandbox/bin/parser3" 2>&1
)
status=$?
set -e
[ "$status" -eq 0 ] || fail "parser3 exited $status: $LAST_OUTPUT"
assert_contains "$LAST_OUTPUT" \
	"Encrypt: Exception type: apus.crypto.backend.failed,
Source: aesEncrypt," \
	"aesEncrypt backend failure type"
assert_contains "$LAST_OUTPUT" \
	"Decrypt: Exception type: apus.crypto.backend.failed,
Source: aesDecrypt," \
	"aesDecrypt backend failure type"
assert_contains "$LAST_OUTPUT" \
	"Digest: Exception type: apus.crypto.backend.failed,
Source: digest," \
	"digest backend failure type"
assert_contains "$LAST_OUTPUT" \
	"Argon: Exception type: apus.crypto.backend.failed,
Source: argonCrypt," \
	"argonCrypt backend failure type"
assert_contains "$LAST_OUTPUT" \
	"LegacyEncrypt: Exception type: apus.legacy.backend.failed,
Source: pgAESEncrypt," \
	"pgAESEncrypt backend failure type"
assert_contains "$LAST_OUTPUT" \
	"LegacyDecrypt: Exception type: apus.legacy.backend.failed,
Source: pgAESDecrypt," \
	"pgAESDecrypt backend failure type"

finish openssl-failed
