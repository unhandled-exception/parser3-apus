#!/bin/sh
# Run Apus test suites. Local default: unit + harness shell tests, no Docker.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
cd "$ROOT"

usage() {
	cat <<'EOF'
Usage: apus test [selector ...] [--verbose]

Selectors:
  unit       C/C++ unit tests (unit/)
  sh         shell tests of the harness (unit/sh/)
  golden     Parser golden tests (uses bin/parser3; builds it if missing)
  ref        Python/Go reference implementations (Docker)
  lint       cppcheck + clang-tidy
  sanitize   unit tests with ASan+UBSan
  all        unit sh lint sanitize

Default: unit sh.
EOF
}

selectors=
verbose=0
for arg in "$@"; do
	case "$arg" in
		--help|-h)
			usage
			exit 0
			;;
		--verbose|-v)
			verbose=1
			;;
		unit|sh|golden|ref|lint|sanitize)
			case " $selectors " in
				*" $arg "*) ;;
				*) selectors="$selectors $arg" ;;
			esac
			;;
		all)
			for selector in unit sh lint sanitize; do
				case " $selectors " in
					*" $selector "*) ;;
					*) selectors="$selectors $selector" ;;
				esac
			done
			;;
		*)
			echo "apus test: unknown selector: $arg" >&2
			usage >&2
			exit 2
			;;
	esac
done
[ -n "$selectors" ] || selectors=" unit sh"

[ "$verbose" -eq 1 ] && set -x

failed=0

run() {
	name=$1
	shift
	echo "--- $name"
	if ! "$@"; then
		echo "--- $name: FAILED" >&2
		failed=1
	fi
}

run_unit() {
	make -C unit test
}

run_sanitize() {
	make -C unit check-sanitize
}

run_sh() {
	found=0
	for test in unit/sh/t-*.sh; do
		[ -f "$test" ] || continue
		found=1
		run "sh: $test" sh "$test"
	done
	if [ "$found" -eq 0 ]; then
		echo "--- sh: SKIP (no unit/sh/t-*.sh)"
	fi
}

run_golden() {
	if [ ! -x bin/parser3 ]; then
		echo "--- golden: bin/parser3 is missing, building"
		./apus build
	fi
	make -C parser3/tests -s -k tests PARSER_EXECUTABLE="$ROOT/bin/parser3"
	docker/check-tests.sh
}

run_ref() {
	PLATFORM=${PLATFORM:-linux/arm64} docker/run-ref.sh
}

run_lint() {
	./tools/lint-apus.sh
}

for selector in $selectors; do
	case "$selector" in
		unit) run unit run_unit ;;
		sh) run sh run_sh ;;
		golden) run golden run_golden ;;
		ref) run ref run_ref ;;
		lint) run lint run_lint ;;
		sanitize) run sanitize run_sanitize ;;
	esac
done

if [ "$failed" -ne 0 ]; then
	echo "tests: FAILED"
	exit 1
fi
echo "tests: OK"
