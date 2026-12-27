#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

if [ ! -x "$ROOT/bin/parser3" ]; then
	echo "gost-unavailable: SKIP (bin/parser3 not built)"
	exit 77
fi

sandbox="$TMP_ROOT/gost-unavailable"
mkdir -p "$sandbox/bin/lib" "$sandbox/tests/results" "$sandbox/etc"
cp "$ROOT/bin/parser3" "$sandbox/bin/"
for lib in "$ROOT"/bin/lib/libcrypto*; do
	[ -f "$lib" ] || continue
	cp "$lib" "$sandbox/bin/lib/"
done
cp -R "$ROOT/bin/charsets" "$sandbox/bin/"
cp -R "$ROOT/parser3/etc/parser3.charsets" "$sandbox/etc/"
cp "$ROOT/parser3/tests/results/auto.p" "$sandbox/tests/results/auto.p"

cat > "$sandbox/tests/gost-unavailable.html" <<'EOF_HTML'
@main[]
$ver[${apus/crypto:versions}]
$gok[$ver.gostAvailable]
Available: ^if($gok){true}{false}
Encrypt: ^try-catch{^apus/crypto:gostEncrypt[x;secret]}
Decrypt: ^try-catch{^apus/crypto:gostDecrypt[UDNDAQMBAQABABAAAQIDBAUGBwgJCgsMDQ4PENStuDIm0MIryCrXeumMn8OwXO53xZUXKME;test-secret]}
Digest: ^try-catch{^apus/crypto:digest[streebog-256;data]}
EOF_HTML

cd "$sandbox/tests"
set +e
LAST_OUTPUT=$(
	TZ=Europe/Moscow \
	SERVER_SOFTWARE=make_test \
	PATH_TRANSLATED=gost-unavailable.html \
	PATH_INFO=/tests/gost-unavailable.html \
	SCRIPT_NAME=/tests/gost-unavailable.html \
	CGI_PARSER_CONFIG="$sandbox/tests/results/auto.p" \
	"$sandbox/bin/parser3" 2>&1
)
status=$?
set -e
[ "$status" -eq 0 ] || fail "parser3 exited $status: $LAST_OUTPUT"
assert_contains "$LAST_OUTPUT" "Available: false" "gostAvailable without provider"
assert_contains "$LAST_OUTPUT" \
	"Encrypt: Exception type: apus.crypto.backend.unavailable,
Source: gostEncrypt,
Comment: apus/crypto: GOST provider is not available" \
	"gostEncrypt without provider"
assert_contains "$LAST_OUTPUT" \
	"Decrypt: Exception type: apus.crypto.backend.unavailable,
Source: gostDecrypt,
Comment: apus/crypto: GOST provider is not available" \
	"gostDecrypt without provider"
assert_contains "$LAST_OUTPUT" \
	"Digest: Exception type: apus.crypto.backend.unavailable,
Source: digest,
Comment: apus/crypto: GOST provider is not available" \
	"streebog digest without provider"
case "$LAST_OUTPUT" in
	*"$sandbox"*|*gostprov*) fail "provider path leaked into output: $LAST_OUTPUT" ;;
esac

finish gost-unavailable
