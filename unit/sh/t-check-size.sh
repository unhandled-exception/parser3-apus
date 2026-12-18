#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

sandbox="$TMP_ROOT/check-size"
mkdir -p "$sandbox/docker"
cp "$ROOT/docker/check-size.sh" "$sandbox/docker/check-size.sh"
cat > "$sandbox/apus" <<'EOF'
#!/bin/sh
printf 'build: %s\n' "$SIZE_BUILD"
EOF
chmod +x "$sandbox/apus"

bin="$sandbox/parser3"
printf '1234' > "$bin"

arch=$(uname -m)
case $arch in
	aarch64) platform=linux/arm64 ;;
	x86_64) platform=linux/amd64 ;;
	*) platform=linux/$arch ;;
esac

cat > "$sandbox/docker/baseline.txt" <<EOF
platform: $platform
build: --strip --with-amqp --with-redis --without-debugger
parser3_bytes: 1000
EOF

assert_exit 1 env SIZE_BUILD="--strip --with-amqp --with-redis" \
	sh "$sandbox/docker/check-size.sh" "$bin"
assert_contains "$LAST_OUTPUT" "baseline build" "non-LTO mismatch still fails"

assert_exit 0 env SIZE_BUILD="--strip --lto --with-amqp --with-redis --without-debugger" \
	sh "$sandbox/docker/check-size.sh" "$bin"
assert_contains "$LAST_OUTPUT" "LTO" "LTO profile is not compared with non-LTO baseline"
assert_contains "$LAST_OUTPUT" "skipping" "LTO profile skips size gate without baseline"

cat > "$sandbox/docker/baseline-lto.txt" <<EOF
platform: $platform
build: --strip --lto --with-amqp --with-redis --without-debugger
parser3_bytes: 1000
EOF

assert_exit 0 env SIZE_BUILD="--strip --lto --with-amqp --with-redis --without-debugger" \
	sh "$sandbox/docker/check-size.sh" "$bin"
assert_contains "$LAST_OUTPUT" "baseline-lto.txt" "matching LTO baseline is used"

finish check-size
