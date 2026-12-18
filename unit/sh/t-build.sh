#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

unset APUS_BUILD_OPTIONS

assert_exit 0 "$ROOT/apus" build --help
assert_contains "$LAST_OUTPUT" "--print-config" "build help"
assert_contains "$LAST_OUTPUT" "--lto" "lto help"
assert_contains "$LAST_OUTPUT" "--without-debugger" "debugger help"
assert_contains "$LAST_OUTPUT" "--with-debugger" "debugger help"
assert_contains "$LAST_OUTPUT" "OpenSSL >= 3.0" "openssl requirement help"

assert_exit 0 sh "$ROOT/parser3/configure" --help
assert_contains "$LAST_OUTPUT" "--with-debugger" "configure debugger help"

assert_exit 0 "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "build: " "empty profile"

assert_exit 0 env APUS_BUILD_OPTIONS="--with-debugger" "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "build: --with-debugger" "debugger opt-in via env"

assert_exit 0 "$ROOT/apus" build --with-debugger --print-config
assert_eq "$LAST_OUTPUT" "build: --with-debugger" "debugger opt-in profile"

assert_exit 0 "$ROOT/apus" build --without-debugger --print-config
assert_eq "$LAST_OUTPUT" "build: " "debugger disabled profile"

assert_exit 0 env APUS_BUILD_OPTIONS="--strip --with-amqp --with-redis --without-debugger" "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "build: --strip --with-amqp --with-redis" "explicit --without-debugger canonicalized"

assert_exit 0 env APUS_BUILD_OPTIONS="--strip --with-amqp --with-redis" "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "build: --strip --with-amqp --with-redis" "CI production profile"

assert_exit 0 "$ROOT/apus" build --without-debugger --with-debugger --print-config
assert_eq "$LAST_OUTPUT" "build: --with-debugger" "later debugger flag wins"

assert_exit 0 env APUS_BUILD_OPTIONS="--with-debugger" "$ROOT/apus" build --without-debugger --print-config
assert_eq "$LAST_OUTPUT" "build: " "explicit --without-debugger overrides env"

assert_exit 1 "$ROOT/apus" build --with-debugger=yes --print-config
assert_contains "$LAST_OUTPUT" "does not accept a value" "debugger flag value rejected"

assert_exit 0 env APUS_BUILD_OPTIONS=--strip "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "build: --strip" "explicit profile"

assert_exit 0 "$ROOT/apus" build --lto --print-config
assert_eq "$LAST_OUTPUT" "build: --lto" "lto profile"

assert_exit 0 env APUS_BUILD_OPTIONS=--lto "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "build: --lto" "lto profile from env"

assert_exit 0 "$ROOT/apus" build --lto --strip --print-config
assert_eq "$LAST_OUTPUT" "build: --strip --lto" "lto profile order"

for flag in --with-system-openssl --with-system-openssl=/tmp \
	--with-openssl --with-openssl=/tmp; do
	assert_exit 1 "$ROOT/apus" build "$flag" --print-config
	assert_contains "$LAST_OUTPUT" "OpenSSL >= 3.0 is always required" "$flag rejected"
done

assert_exit 0 "$ROOT/apus" build --no-such-flag --print-config
assert_eq "$LAST_OUTPUT" "build: " "unknown flags are passed through"

assert_exit 1 "$ROOT/apus" build --with-apache
assert_contains "$LAST_OUTPUT" "not supported" "apache rejected"

assert_exit 1 "$ROOT/apus" build --direct-download
assert_contains "$LAST_OUTPUT" "not supported" "direct download rejected"

assert_exit 1 "$ROOT/apus" build --jobs 0
assert_contains "$LAST_OUTPUT" "--jobs" "jobs rejected"

assert_exit 1 "$ROOT/apus" build --prefix relative
assert_contains "$LAST_OUTPUT" "absolute" "relative prefix rejected"

assert_exit 1 "$ROOT/apus" build --sysconfdir=/tmp
assert_contains "$LAST_OUTPUT" "managed by apus build" "managed option rejected"

fake_cxx="$TMP_ROOT/fake-cxx"
cat > "$fake_cxx" <<'EOF'
#!/bin/sh
exit 1
EOF
chmod +x "$fake_cxx"
assert_exit 1 env CXX="$fake_cxx" "$ROOT/apus" build --lto
assert_contains "$LAST_OUTPUT" "supported" "unsupported LTO compiler rejected"

finish build
