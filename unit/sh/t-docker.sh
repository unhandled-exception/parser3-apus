#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"

fakebin="$TMP_ROOT/fakebin"
log="$TMP_ROOT/docker.log"
mkdir -p "$fakebin"
cat > "$fakebin/docker" <<'FAKE'
#!/bin/sh
printf '%s\n' "$*" >> "$DOCKER_LOG"
exit 0
FAKE
chmod +x "$fakebin/docker"

run_build() {
	: > "$log"
	assert_exit 0 env PATH="$fakebin:$PATH" DOCKER_LOG="$log" \
		APUS_BUILD_OPTIONS='--strip --lto --with-amqp --with-redis' "$@" \
		"$ROOT/docker/build.sh"
	first_line=$(sed -n 1p "$log")
}

run_build
assert_contains "$first_line" "build --platform" "default build uses docker build"
case "$first_line" in
	*buildx*) fail "default build must not call buildx: $first_line" ;;
esac

run_build env DOCKER_BUILD_CACHE=gha
assert_contains "$first_line" "buildx build --platform" "gha cache uses buildx"
assert_contains "$first_line" "--cache-from=type=gha" "gha cache from"
assert_contains "$first_line" "--cache-to=type=gha,mode=max" "gha cache to"
assert_contains "$first_line" "--load" "buildx loads the image"

assert_exit 1 env PATH="$fakebin:$PATH" DOCKER_LOG="$log" \
	APUS_BUILD_OPTIONS='--strip --lto --with-amqp --with-redis' DOCKER_BUILD_CACHE=bogus \
	"$ROOT/docker/build.sh"
assert_contains "$LAST_OUTPUT" "unsupported DOCKER_BUILD_CACHE" "unsupported cache value rejected"

libdir="$TMP_ROOT/lib-cache"
: > "$log"
assert_exit 0 env PATH="$fakebin:$PATH" DOCKER_LOG="$log" WORK_LIB_DIR="$libdir" \
	sh "$ROOT/docker/run-container.sh" "$ROOT" parser3-apus-work parser3-apus-build linux/arm64
run_line=$(sed -n 1p "$log")
assert_contains "$run_line" "-v $libdir:/work/lib" "host lib dir mounted at /work/lib"
[ -d "$libdir" ] || fail "run-container creates WORK_LIB_DIR"

: > "$log"
assert_exit 0 env PATH="$fakebin:$PATH" DOCKER_LOG="$log" \
	sh "$ROOT/docker/run-container.sh" "$ROOT" parser3-apus-work parser3-apus-build linux/arm64
run_line=$(sed -n 1p "$log")
case "$run_line" in
	*:/work/lib*) fail "no WORK_LIB_DIR mount without WORK_LIB_DIR: $run_line" ;;
esac

finish docker
