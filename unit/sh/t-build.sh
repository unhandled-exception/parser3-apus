#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

unset APUS_BUILD_OPTIONS

openssl_version=$(for archive in "$ROOT"/lib_src/openssl-*.tar.gz; do
	name=${archive##*/}
	name=${name#openssl-}
	printf '%s' "${name%.tar.gz}"
done)
gost_engine_version=$(for archive in "$ROOT"/lib_src/gost-engine-*.tar.gz; do
	name=${archive##*/}
	name=${name#gost-engine-}
	printf '%s' "${name%.tar.gz}"
done)
expected_config() {
	printf 'build: %s\nopenssl: %s\ngost-engine: %s' "$1" "$openssl_version" "$gost_engine_version"
}

assert_exit 0 "$ROOT/apus" build --help
assert_contains "$LAST_OUTPUT" "--print-config" "build help"
assert_contains "$LAST_OUTPUT" "--lto" "lto help"
assert_contains "$LAST_OUTPUT" "Vendored OpenSSL" "openssl requirement help"
assert_contains "$LAST_OUTPUT" "cmake is required" "cmake requirement help"

assert_exit 0 "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "$(expected_config "")" "empty profile"

assert_exit 0 env APUS_BUILD_OPTIONS=--strip "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "$(expected_config "--strip")" "explicit profile"

assert_exit 0 "$ROOT/apus" build --lto --print-config
assert_eq "$LAST_OUTPUT" "$(expected_config "--lto")" "lto profile"

assert_exit 0 env APUS_BUILD_OPTIONS=--lto "$ROOT/apus" build --print-config
assert_eq "$LAST_OUTPUT" "$(expected_config "--lto")" "lto profile from env"

assert_exit 0 "$ROOT/apus" build --lto --strip --print-config
assert_eq "$LAST_OUTPUT" "$(expected_config "--strip --lto")" "lto profile order"

for flag in --with-system-openssl --with-system-openssl=/tmp \
	--with-openssl --with-openssl=/tmp; do
	assert_exit 1 "$ROOT/apus" build "$flag" --print-config
	assert_contains "$LAST_OUTPUT" "OpenSSL is vendored" "$flag rejected"
done

assert_exit 0 "$ROOT/apus" build --no-such-flag --print-config
assert_eq "$LAST_OUTPUT" "$(expected_config "")" "unknown flags are passed through"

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
