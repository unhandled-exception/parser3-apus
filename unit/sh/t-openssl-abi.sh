#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

fakebin="$TMP_ROOT/fakebin"
data="$TMP_ROOT/data"
libssl="$TMP_ROOT/libssl.so.3"
libcrypto="$TMP_ROOT/libcrypto.so.3"
mkdir -p "$fakebin" "$data"
: > "$libssl"
: > "$libcrypto"

cat > "$fakebin/nm" <<'FAKE'
#!/bin/sh
case "$*" in
	*"$FAKE_LIBSSL"*) cat "$FAKE_LIBSSL_DATA" ;;
	*"$FAKE_LIBCRYPTO"*) cat "$FAKE_LIBCRYPTO_DATA" ;;
	*) echo "fake nm: unexpected arguments: $*" >&2; exit 1 ;;
esac
FAKE
chmod +x "$fakebin/nm"

run_check() {
	env PATH="$fakebin:$PATH" \
		FAKE_LIBSSL="$libssl" FAKE_LIBCRYPTO="$libcrypto" \
		FAKE_LIBSSL_DATA="$data/libssl" \
		FAKE_LIBCRYPTO_DATA="$data/libcrypto" \
		sh "$ROOT/tools/apus/check-openssl-abi.sh" "$libcrypto" "$libssl"
}

# System libssl 3.0 references OpenSSL symbols from libcrypto (with their
# OPENSSL_3.0 versions) plus ordinary libc symbols; only OpenSSL versions are
# libcrypto's responsibility. Vendor definitions use @@version.
cat > "$data/libssl" <<'EOF'
                 U OCSP_RESPID_free@OPENSSL_3.0.0
                 U OPENSSL_sk_num@OPENSSL_3.0.0
                 U memcpy@GLIBC_2.14
EOF
cat > "$data/libcrypto" <<'EOF'
0000000000010000 T OCSP_RESPID_free@@OPENSSL_3.0.0
0000000000010010 T OPENSSL_sk_num@@OPENSSL_3.0.0
EOF
assert_exit 0 run_check
assert_eq "$LAST_OUTPUT" "" "successful check is silent"

cat > "$data/libcrypto" <<'EOF'
0000000000010010 T OPENSSL_sk_num@@OPENSSL_3.0.0
EOF
assert_exit 1 run_check
assert_contains "$LAST_OUTPUT" "OCSP_RESPID_free@OPENSSL_3.0.0" "missing symbol is reported"
assert_contains "$LAST_OUTPUT" "$libssl" "missing symbol names libssl"

cat > "$data/libcrypto" <<'EOF'
0000000000010000 T OCSP_RESPID_free@@OPENSSL_3.5.0
0000000000010010 T OPENSSL_sk_num@@OPENSSL_3.0.0
EOF
assert_exit 1 run_check
assert_contains "$LAST_OUTPUT" "OCSP_RESPID_free@OPENSSL_3.0.0" "symbol version mismatch is reported"

cat > "$data/libcrypto" <<'EOF'
0000000000010000 T OCSP_RESPID_free@@OPENSSL_3.0.0
0000000000010010 T OPENSSL_sk_num@@OPENSSL_3.0.0
EOF
cat > "$data/libssl" <<'EOF'
                 U memcpy@GLIBC_2.14
EOF
assert_exit 1 run_check
assert_contains "$LAST_OUTPUT" "OpenSSL symbols" "libssl without OpenSSL symbols is rejected"

finish openssl-abi
