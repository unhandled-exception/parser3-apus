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

server_port="$TMP_ROOT/cookie-server.port"
python3 - "$server_port" <<'EOF_PY' &
import http.server
import socketserver
import sys

port_file=sys.argv[1]

class Handler(http.server.BaseHTTPRequestHandler):
	def do_GET(self):
		self.send_response(200)
		self.send_header("Content-Type", "text/plain")
		self.send_header("Set-Cookie", "srv_mid=A%00B; path=/")
		self.send_header("Set-Cookie", "srv_lead=%00AB; path=/")
		self.send_header("Set-Cookie", "srv_only=%00; path=/")
		self.send_header("Set-Cookie", "srv_tail=AB%00; path=/")
		self.end_headers()
		self.wfile.write(b"ok")

	def log_message(self, *args):
		pass

with socketserver.TCPServer(("127.0.0.1", 0), Handler) as server:
	with open(port_file, "w", encoding="ascii") as stream:
		stream.write(str(server.server_address[1]))
	server.serve_forever()
EOF_PY
server_pid=$!
stop_server() {
	kill "$server_pid" 2>/dev/null || true
	wait "$server_pid" 2>/dev/null || true
}
trap 'stop_server; rm -rf "$TMP_ROOT"' 0

waited=0
while [ ! -s "$server_port" ] && [ "$waited" -lt 100 ]; do
	sleep 0.05
	waited=$((waited + 1))
done
if [ ! -s "$server_port" ]; then
	fail "local Set-Cookie server did not start"
	finish unescape-nul
fi
server_url="http://127.0.0.1:$(cat "$server_port")/"

cat > "$sandbox/tests/unescape-nul.html" <<EOF_HTML
@main[]
\$request:charset[UTF-8]
\$response:charset[UTF-8]
\$mid[\$form:v_mid]
\$lead[\$form:v_lead]
\$only[\$form:v_only]
\$tail[\$form:v_tail]
\$cmid[\$cookie:req_mid]
\$clead[\$cookie:req_lead]
\$conly[\$cookie:req_only]
\$ctail[\$cookie:req_tail]
\$mmid[^mid.match[A\\x00B]]
\$mlead[^lead.match[\\x00AB]]
\$mtail[^tail.match[AB\\x00]]
\$cmmid[^cmid.match[A\\x00B]]
\$cmlead[^clead.match[\\x00AB]]
\$cmtail[^ctail.match[AB\\x00]]
uri-mid: [^mid.length[]] ^mmid.count[]
uri-lead: [^lead.length[]] ^mlead.count[]
uri-only: [^only.length[]]
uri-tail: [^tail.length[]] ^mtail.count[]
cookie-mid: [^cmid.length[]] ^cmmid.count[]
cookie-lead: [^clead.length[]] ^cmlead.count[]
cookie-only: [^conly.length[]]
cookie-tail: [^ctail.length[]] ^cmtail.count[]
\$remote[^file::load[binary;$server_url]]
set-cookie: ^json:string[\$remote.cookies]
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
assert_contains "$LAST_OUTPUT" "uri-mid: [3] 1" "form value with NUL in the middle"
assert_contains "$LAST_OUTPUT" "uri-lead: [3] 1" "form value with leading NUL"
assert_contains "$LAST_OUTPUT" "uri-only: [1]" "form value with single NUL"
assert_contains "$LAST_OUTPUT" "uri-tail: [3] 1" "form value with trailing NUL"
assert_contains "$LAST_OUTPUT" "cookie-mid: [3] 1" "cookie value with NUL in the middle"
assert_contains "$LAST_OUTPUT" "cookie-lead: [3] 1" "cookie value with leading NUL"
assert_contains "$LAST_OUTPUT" "cookie-only: [1]" "cookie value with single NUL"
assert_contains "$LAST_OUTPUT" "cookie-tail: [3] 1" "cookie value with trailing NUL"
assert_contains "$LAST_OUTPUT" '"name":"srv_mid","value":"A\u0000B"' "Set-Cookie value with NUL in the middle"
assert_contains "$LAST_OUTPUT" '"name":"srv_lead","value":"\u0000AB"' "Set-Cookie value with leading NUL"
assert_contains "$LAST_OUTPUT" '"name":"srv_only","value":"\u0000"' "Set-Cookie value with single NUL"
assert_contains "$LAST_OUTPUT" '"name":"srv_tail","value":"AB\u0000"' "Set-Cookie value with trailing NUL"

finish unescape-nul
