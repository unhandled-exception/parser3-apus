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
  coverage [unit|adapter|all]
             optional local coverage, not a CI gate; --html uses gcovr if installed
  all        unit sh golden ref lint sanitize

Default: unit sh.

Examples:
  apus test unit
  apus test unit sanitize --verbose
  apus test golden            # builds bin/parser3 if needed
  apus test coverage unit     # local coverage report
  apus test coverage unit --html
  KNOWN_FAILURES=docker/known-failures-aarch64.txt apus test golden
EOF
}

selectors=
verbose=0
coverage_target=unit
coverage_html=0
coverage_pending=0
for arg in "$@"; do
	if [ "$coverage_pending" -eq 1 ]; then
		case "$arg" in
			--html)
				coverage_html=1
				coverage_pending=0
				continue
				;;
			--verbose|-v)
				coverage_pending=0
				;;
			unit|adapter|all)
				coverage_target=$arg
				coverage_pending=0
				continue
				;;
			*)
				echo "apus test: unknown coverage target: $arg" >&2
				usage >&2
				exit 2
				;;
		esac
	fi
	case "$arg" in
		--help|-h)
			usage
			exit 0
			;;
		--verbose|-v)
			verbose=1
			;;
		--html)
			coverage_html=1
			;;
		unit|sh|golden|ref|lint|sanitize)
			case " $selectors " in
				*" $arg "*) ;;
				*) selectors="$selectors $arg" ;;
			esac
			;;
		coverage)
			case " $selectors " in
				*" coverage "*) ;;
				*) selectors="$selectors coverage" ;;
			esac
			coverage_pending=1
			;;
		all)
			for selector in unit sh golden ref lint sanitize; do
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

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/apus-test.XXXXXX") || exit 1
trap 'rm -rf "$TMP_DIR"' 0

failed=0

run() {
	name=$1
	shift
	echo "--- $name"
	log=$(mktemp "$TMP_DIR/run.XXXXXX") || return 1
	status=0
	if [ "$verbose" -eq 1 ]; then
		"$@" || status=$?
	else
		"$@" >"$log" 2>&1 || status=$?
	fi
	if [ "$status" -eq 0 ]; then
		rm -f "$log"
		return 0
	fi
	if [ "$status" -eq 77 ]; then
		rm -f "$log"
		echo "--- $name: SKIP"
		return 0
	fi
	[ "$verbose" -eq 1 ] || cat "$log"
	rm -f "$log"
	echo "--- $name: FAILED" >&2
	failed=1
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
	[ "$found" -eq 1 ] || return 77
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
		coverage)
			echo "--- coverage"
			if [ "$coverage_html" -eq 1 ]; then
				./tools/apus/coverage.sh "$coverage_target" --html || failed=1
			else
				./tools/apus/coverage.sh "$coverage_target" || failed=1
			fi
			;;
	esac
done

if [ "$failed" -ne 0 ]; then
	echo "tests: FAILED"
	exit 1
fi
echo "tests: OK"
