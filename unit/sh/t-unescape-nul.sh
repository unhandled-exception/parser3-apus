#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

if [ ! -x "$ROOT/bin/parser3" ]; then
	echo "unescape-nul: SKIP (bin/parser3 not built)"
	exit 77
fi

sandbox="$TMP_ROOT/unescape-nul"
mkdir -p "$sandbox/bin/lib" "$sandbox/tests/results" "$sandbox/etc"
cp "$ROOT/bin/parser3" "$sandbox/bin/"
for lib in "$ROOT"/bin/lib/*; do
	[ -f "$lib" ] || continue
	cp "$lib" "$sandbox/bin/lib/"
done
cp -R "$ROOT/bin/charsets" "$sandbox/bin/"
cp -R "$ROOT/parser3/etc/parser3.charsets" "$sandbox/etc/"
cp "$ROOT/parser3/tests/results/auto.p" "$sandbox/tests/results/auto.p"

cat > "$sandbox/tests/unescape-nul.html" <<'EOF_HTML'
@main[]
$request:charset[UTF-8]
$response:charset[UTF-8]
$mid[$form:v_mid]
$lead[$form:v_lead]
$only[$form:v_only]
$tail[$form:v_tail]
$cmid[$cookie:req_mid]
$clead[$cookie:req_lead]
$conly[$cookie:req_only]
$ctail[$cookie:req_tail]
uri-mid: [^mid.length[]]
uri-lead: [^lead.length[]]
uri-only: [^only.length[]]
uri-tail: [^tail.length[]]
cookie-mid: [^cmid.length[]]
cookie-lead: [^clead.length[]]
cookie-only: [^conly.length[]]
cookie-tail: [^ctail.length[]]
EOF_HTML

cd "$sandbox/tests"
set +e
LAST_OUTPUT=$(
	env -i \
		TZ=Europe/Moscow \
		SERVER_SOFTWARE=make_test \
		GATEWAY_INTERFACE=CGI/1.1 \
		REQUEST_METHOD=GET \
		PATH_TRANSLATED=unescape-nul.html \
		PATH_INFO=/tests/unescape-nul.html \
		SCRIPT_NAME=/tests/unescape-nul.html \
		CGI_PARSER_CONFIG="$sandbox/tests/results/auto.p" \
		QUERY_STRING='v_mid=A%00B&v_lead=%00AB&v_only=%00&v_tail=AB%00' \
		HTTP_COOKIE='req_mid=A%00B; req_lead=%00AB; req_only=%00; req_tail=AB%00' \
		"$sandbox/bin/parser3" 2>&1
)
status=$?
set -e
[ "$status" -eq 0 ] || fail "parser3 exited $status: $LAST_OUTPUT"
assert_contains "$LAST_OUTPUT" "uri-mid: [3]" "form value with NUL in the middle"
assert_contains "$LAST_OUTPUT" "uri-lead: [3]" "form value with leading NUL"
assert_contains "$LAST_OUTPUT" "uri-only: [1]" "form value with single NUL"
assert_contains "$LAST_OUTPUT" "uri-tail: [3]" "form value with trailing NUL"
assert_contains "$LAST_OUTPUT" "cookie-mid: [3]" "cookie value with NUL in the middle"
assert_contains "$LAST_OUTPUT" "cookie-lead: [3]" "cookie value with leading NUL"
assert_contains "$LAST_OUTPUT" "cookie-only: [1]" "cookie value with single NUL"
assert_contains "$LAST_OUTPUT" "cookie-tail: [3]" "cookie value with trailing NUL"

finish unescape-nul
