#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

version=$(tr -d '\r\n' < VERSION)
base=$(apus_upstream_version)

make_unix_input() {
	dir=$1
	rm -rf "$dir"
	mkdir -p "$dir/charsets" "$dir/lib"
	printf '#!/bin/sh\nexit 0\n' > "$dir/parser3"
	chmod +x "$dir/parser3"
	printf 'charset\n' > "$dir/charsets/koi8-r.cfg"
	printf 'config\n' > "$dir/auto.p.dist"
	printf 'crypto\n' > "$dir/lib/libcrypto.so.3"
	printf 'gost\n' > "$dir/lib/gostprov.so"
	printf 'noise\n' > "$dir/parser3.log"
}

make_macos_input() {
	dir=$1
	rm -rf "$dir"
	mkdir -p "$dir/charsets" "$dir/lib"
	printf '#!/bin/sh\nexit 0\n' > "$dir/parser3"
	chmod +x "$dir/parser3"
	printf 'charset\n' > "$dir/charsets/koi8-r.cfg"
	printf 'config\n' > "$dir/auto.p.dist"
	printf 'crypto\n' > "$dir/lib/libcrypto.3.dylib"
	printf 'gost\n' > "$dir/lib/gostprov.dylib"
}

make_windows_input() {
	dir=$1
	rm -rf "$dir"
	mkdir -p "$dir/charsets" "$dir/lib"
	printf 'exe\n' > "$dir/parser3.exe"
	printf 'charset\n' > "$dir/charsets/windows-1251.cfg"
	printf 'config\n' > "$dir/auto.p.dist"
	printf 'dll\n' > "$dir/libcrypto-3-x64.dll"
	printf 'dll\n' > "$dir/gostprov.dll"
	printf 'dll\n' > "$dir/libpcre2-8-0.dll"
	printf 'dll\n' > "$dir/libxml2-2.dll"
	printf 'dll\n' > "$dir/libxslt-1.dll"
	printf 'dll\n' > "$dir/libhiredis-1.dll"
	printf 'dll\n' > "$dir/libgcc_s_seh-1.dll"
	printf 'dll\n' > "$dir/libstdc++-6.dll"
	printf 'dll\n' > "$dir/libwinpthread-1.dll"
	printf 'dll\n' > "$dir/libexslt-0.dll"
	printf 'noise\n' > "$dir/parser3.log"
}

assert_exit 0 "$ROOT/apus" help
assert_contains "$LAST_OUTPUT" "dist" "apus help lists dist"

assert_exit 0 "$ROOT/apus" dist --help
assert_contains "$LAST_OUTPUT" "--platform" "dist help platform"
assert_contains "$LAST_OUTPUT" "--input" "dist help input"
assert_contains "$LAST_OUTPUT" "--output" "dist help output"
assert_contains "$LAST_OUTPUT" "--strip" "dist help strip"

linux_input="$TMP_ROOT/linux-bin"
linux_out="$TMP_ROOT/linux-dist"
make_unix_input "$linux_input"
assert_exit 0 "$ROOT/apus" dist --platform linux-x86_64 --input "$linux_input" --output "$linux_out"
linux_archive="$linux_out/apus-$version-linux-x86_64.tar.gz"
[ -f "$linux_archive" ] || fail "linux archive was not created at $linux_archive"
assert_contains "$LAST_OUTPUT" "$linux_archive" "linux archive path printed"
listing=$(tar -tzf "$linux_archive")
top="apus-$version-linux-x86_64"
assert_contains "$listing" "$top/parser3" "linux archive parser3"
assert_contains "$listing" "$top/charsets/koi8-r.cfg" "linux archive charsets"
assert_contains "$listing" "$top/auto.p.dist" "linux archive auto.p.dist"
assert_contains "$listing" "$top/lib/libcrypto.so.3" "linux archive libcrypto"
assert_contains "$listing" "$top/lib/gostprov.so" "linux archive gostprov"
assert_contains "$listing" "$top/LICENSE.md" "linux archive license"
assert_contains "$listing" "$top/THIRD_PARTY_NOTICES.md" "linux archive notices"
case "$listing" in
	*parser3.log*) fail "linux archive must not include extra bin files" ;;
	*lab/*) fail "linux archive must not include lab" ;;
esac

missing_input="$TMP_ROOT/linux-missing"
make_unix_input "$missing_input"
rm -f "$missing_input/lib/gostprov.so"
assert_exit 1 "$ROOT/apus" dist --platform linux-x86_64 --input "$missing_input" --output "$TMP_ROOT/out-missing"
assert_contains "$LAST_OUTPUT" "gostprov" "missing vendored library rejected"

mac_input="$TMP_ROOT/macos-bin"
mac_out="$TMP_ROOT/macos-dist"
make_macos_input "$mac_input"
assert_exit 0 "$ROOT/apus" dist --platform macos-arm64 --input "$mac_input" --output "$mac_out"
mac_archive="$mac_out/apus-$version-macos-arm64.tar.gz"
[ -f "$mac_archive" ] || fail "macos archive was not created at $mac_archive"
mac_listing=$(tar -tzf "$mac_archive")
mac_top="apus-$version-macos-arm64"
assert_contains "$mac_listing" "$mac_top/parser3" "macos archive parser3"
assert_contains "$mac_listing" "$mac_top/lib/libcrypto.3.dylib" "macos archive libcrypto"
assert_contains "$mac_listing" "$mac_top/lib/gostprov.dylib" "macos archive gostprov"
assert_contains "$mac_listing" "$mac_top/charsets/koi8-r.cfg" "macos archive charsets"
assert_contains "$mac_listing" "$mac_top/auto.p.dist" "macos archive auto.p.dist"
assert_contains "$mac_listing" "$mac_top/LICENSE.md" "macos archive license"
assert_contains "$mac_listing" "$mac_top/THIRD_PARTY_NOTICES.md" "macos archive notices"

mac_missing="$TMP_ROOT/macos-missing"
make_macos_input "$mac_missing"
rm -f "$mac_missing/lib/gostprov.dylib"
assert_exit 1 "$ROOT/apus" dist --platform macos-arm64 --input "$mac_missing" --output "$TMP_ROOT/macos-missing-out"
assert_contains "$LAST_OUTPUT" "gostprov.dylib" "macos missing dylib rejected"

assert_exit 1 "$ROOT/apus" dist --platform linux-x86_64 --input "$TMP_ROOT/no-such-bin" --output "$TMP_ROOT/out-no-input"
assert_contains "$LAST_OUTPUT" "input" "missing input rejected"

assert_exit 2 "$ROOT/apus" dist --platform unknown-platform --input "$linux_input" --output "$TMP_ROOT/out-bad-platform"
assert_contains "$LAST_OUTPUT" "platform" "unknown platform rejected"

fake_strip_bin="$TMP_ROOT/fakebin"
strip_log="$TMP_ROOT/strip.log"
mkdir -p "$fake_strip_bin"
cat > "$fake_strip_bin/strip" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$STRIP_LOG"
EOF
chmod +x "$fake_strip_bin/strip"
: > "$strip_log"
assert_exit 0 env PATH="$fake_strip_bin:$PATH" STRIP_LOG="$strip_log" \
	"$ROOT/apus" dist --platform linux-x86_64 --input "$linux_input" \
	--output "$TMP_ROOT/strip-dist" --strip
strip_output=$(cat "$strip_log")
assert_contains "$strip_output" "parser3" "strip binary"
assert_contains "$strip_output" "libcrypto.so.3" "strip libcrypto"
assert_contains "$strip_output" "gostprov.so" "strip gostprov"

missing_win="$TMP_ROOT/win-missing"
make_windows_input "$missing_win"
rm -f "$missing_win/libgcc_s_seh-1.dll"
assert_exit 1 "$ROOT/apus" dist --platform windows-ucrt64-x86_64 \
	--input "$missing_win" --output "$TMP_ROOT/win-missing-out"
assert_contains "$LAST_OUTPUT" "libgcc_s_seh-1.dll" "missing Windows DLL rejected"

assert_exit 0 sh "$ROOT/tools/windows/build.sh" --help
assert_contains "$LAST_OUTPUT" "--lto" "windows build help lto"
assert_contains "$LAST_OUTPUT" "--stage" "windows build help stage"

for bad_stage in / "$ROOT" "$ROOT/" "$ROOT/parser3" "$ROOT/build" "$ROOT/build/windows"; do
	assert_exit 1 sh "$ROOT/tools/windows/build.sh" --stage "$bad_stage"
	assert_contains "$LAST_OUTPUT" "--stage" "unsafe stage rejected: $bad_stage"
done

if command -v zip >/dev/null 2>&1 && command -v unzip >/dev/null 2>&1; then
	win_input="$TMP_ROOT/win-bin"
	win_out="$TMP_ROOT/win-dist"
	make_windows_input "$win_input"
	assert_exit 0 "$ROOT/apus" dist --platform windows-ucrt64-x86_64 --input "$win_input" --output "$win_out"
	win_archive="$win_out/apus-$version-windows-ucrt64-x86_64.zip"
	[ -f "$win_archive" ] || fail "windows archive was not created at $win_archive"
	win_listing=$(unzip -Z1 "$win_archive")
	win_top="apus-$version-windows-ucrt64-x86_64"
	assert_contains "$win_listing" "$win_top/parser3.exe" "windows archive exe"
	assert_contains "$win_listing" "$win_top/charsets/windows-1251.cfg" "windows archive charsets"
	assert_contains "$win_listing" "$win_top/auto.p.dist" "windows archive auto.p.dist"
	assert_contains "$win_listing" "$win_top/libcrypto-3-x64.dll" "windows archive libcrypto"
	assert_contains "$win_listing" "$win_top/gostprov.dll" "windows archive gostprov"
	assert_contains "$win_listing" "$win_top/libexslt-0.dll" "windows archive extra DLL"
	assert_contains "$win_listing" "$win_top/LICENSE.md" "windows archive license"
	assert_contains "$win_listing" "$win_top/THIRD_PARTY_NOTICES.md" "windows archive notices"
	case "$win_listing" in
		*parser3.log*|*"/lib/"*) fail "windows archive must not include extra files or lib/" ;;
	esac
	# MSYS2 unzip -Z1 prints CRLF; the archive checks must strip the CR.
	crlf_bin="$TMP_ROOT/crlfbin"
	crlf_raw="$TMP_ROOT/crlf-unzip.out"
	real_unzip=$(command -v unzip)
	mkdir -p "$crlf_bin"
	cat > "$crlf_bin/unzip" <<EOF
#!/bin/sh
if [ "\${1-}" = "-Z1" ]; then
	"$real_unzip" "\$@" > "$crlf_raw"
	status=\$?
	if [ "\$status" -ne 0 ]; then
		rm -f "$crlf_raw"
		exit "\$status"
	fi
	awk '{ printf "%s\r\n", \$0 }' "$crlf_raw"
	rm -f "$crlf_raw"
else
	exec "$real_unzip" "\$@"
fi
EOF
	chmod +x "$crlf_bin/unzip"
	assert_exit 0 env PATH="$crlf_bin:$PATH" "$ROOT/apus" dist \
		--platform windows-ucrt64-x86_64 --input "$win_input" \
		--output "$TMP_ROOT/win-crlf-dist"
else
	echo "dist: zip/unzip not found, Windows archive checks skipped" >&2
fi

# The smoke helper runs the extracted binary and checks version, charsets,
# minimal script and the vendored crypto provider.
make_smoke_parser() {
	dir=$1
	version_line=$2
	cat > "$dir/parser3" <<EOF
#!/bin/sh
case "\${1-}" in
	-h)
		echo "$version_line"
		exit 0
		;;
esac
if grep -q 'curl:version' "\$1" 2>/dev/null; then
	if [ "\${FAKE_CURL_FAIL-}" = 1 ]; then
		echo "failed to load curl library: undefined symbol" >&2
		exit 1
	fi
	if [ "\${FAKE_CURL_NO_OPENSSL-}" = 1 ]; then
		echo "libcurl/8.0.0 GnuTLS/3.8"
	else
		echo "libcurl/8.0.0 OpenSSL/3.0.0"
	fi
elif grep -q gostAvailable "\$1" 2>/dev/null; then
	echo gost-ok
else
	echo ok
fi
EOF
	chmod +x "$dir/parser3"
}

smoke_input="$TMP_ROOT/smoke-bin"
make_unix_input "$smoke_input"
make_smoke_parser "$smoke_input" \
	"Parser/$base-apus-$version (compiled on test) safe-mode xml mail lto openssl/3.5.10 gost-engine/3.0.5"
smoke_out="$TMP_ROOT/smoke-dist"
assert_exit 0 "$ROOT/apus" dist --platform linux-x86_64 --input "$smoke_input" --output "$smoke_out"
smoke_archive="$smoke_out/apus-$version-linux-x86_64.tar.gz"
assert_exit 0 sh "$ROOT/tools/apus/dist-smoke.sh" --platform linux-x86_64 --archive "$smoke_archive"
assert_contains "$LAST_OUTPUT" "smoke: OK" "smoke success"
assert_exit 1 env FAKE_CURL_FAIL=1 sh "$ROOT/tools/apus/dist-smoke.sh" --platform linux-x86_64 --archive "$smoke_archive"
assert_contains "$LAST_OUTPUT" "curl smoke" "smoke curl failure rejected"
assert_exit 1 env FAKE_CURL_NO_OPENSSL=1 sh "$ROOT/tools/apus/dist-smoke.sh" --platform linux-x86_64 --archive "$smoke_archive"
assert_contains "$LAST_OUTPUT" "without OpenSSL" "smoke non-OpenSSL libcurl rejected"

# Release archives are built with --lto, so the lto feature token is required.
no_lto_input="$TMP_ROOT/smoke-no-lto-bin"
make_unix_input "$no_lto_input"
make_smoke_parser "$no_lto_input" \
	"Parser/$base-apus-$version (compiled on test) safe-mode xml openssl/3.5.10 gost-engine/3.0.5"
no_lto_out="$TMP_ROOT/smoke-no-lto-dist"
assert_exit 0 "$ROOT/apus" dist --platform linux-x86_64 --input "$no_lto_input" --output "$no_lto_out"
no_lto_archive="$no_lto_out/apus-$version-linux-x86_64.tar.gz"
assert_exit 1 sh "$ROOT/tools/apus/dist-smoke.sh" --platform linux-x86_64 --archive "$no_lto_archive"
assert_contains "$LAST_OUTPUT" "lto" "smoke missing lto token rejected"

# A missing required file makes the smoke check fail.
broken="$TMP_ROOT/broken.tar.gz"
mkdir -p "$TMP_ROOT/broken-src/$top/charsets" "$TMP_ROOT/broken-src/$top/lib"
cp "$smoke_input/parser3" "$TMP_ROOT/broken-src/$top/parser3"
printf 'x\n' > "$TMP_ROOT/broken-src/$top/auto.p.dist"
printf 'x\n' > "$TMP_ROOT/broken-src/$top/LICENSE.md"
printf 'x\n' > "$TMP_ROOT/broken-src/$top/THIRD_PARTY_NOTICES.md"
printf 'x\n' > "$TMP_ROOT/broken-src/$top/lib/libcrypto.so.3"
printf 'x\n' > "$TMP_ROOT/broken-src/$top/lib/gostprov.so"
tar -C "$TMP_ROOT/broken-src" -czf "$broken" "$top"
assert_exit 1 sh "$ROOT/tools/apus/dist-smoke.sh" --platform linux-x86_64 --archive "$broken"
assert_contains "$LAST_OUTPUT" "charsets" "smoke missing charsets rejected"

finish dist
