#!/bin/sh
# Optional local coverage for Apus C++: unit tier and the Parser adapter.
# Not a CI gate. Run via `make -C unit coverage` or `./apus test coverage`.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
cd "$ROOT"

target=${1:-unit}
[ $# -gt 0 ] && shift
html=0
for arg in "$@"; do
	case "$arg" in
		--html) html=1 ;;
		*) echo "coverage: unknown option: $arg" >&2; exit 2 ;;
	esac
done

gcov_command() {
	if command -v xcrun >/dev/null 2>&1 && xcrun --find llvm-cov >/dev/null 2>&1; then
		echo "xcrun llvm-cov gcov"
	elif command -v gcov >/dev/null 2>&1; then
		echo "gcov"
	else
		echo "coverage: neither llvm-cov nor gcov found" >&2
		exit 1
	fi
}

coverage_unit() {
	dir=unit/build-coverage
	rm -rf "$dir"
	make -C unit coverage-build BUILD=build-coverage COVERAGE_DIR=build-coverage

	if ! find "$dir" -name '*.gcno' | grep -q .; then
		echo "coverage: no .gcno files produced in $dir" >&2
		return 1
	fi

	gcov=$(gcov_command)
	echo "--- unit coverage ($gcov)"
	(
		cd unit
		for file in build-coverage/*.gcno; do
			[ -f "$file" ] || continue
			$gcov "$file"
		done > build-coverage/gcov.txt
		mv ./*.gcov build-coverage/ 2>/dev/null || true
	)
	grep -E "^File '.*(pa_apus_crypto|apus_crypto_policy|test_)" -A1 "$dir/gcov.txt" | head -30
	echo "coverage: reports in $dir"
	if [ "$html" -eq 1 ]; then
		if command -v gcovr >/dev/null 2>&1; then
			gcovr --root "$ROOT" --filter 'parser3/src/lib/pa_apus_crypto' \
				--filter 'parser3/src/classes/apus_crypto_policy' \
				--html-details "$dir/index.html"
			echo "coverage: HTML in $dir/index.html"
		else
			echo "coverage: gcovr is not installed, HTML skipped"
		fi
	fi
}

coverage_adapter() {
	echo "coverage: rebuilding Parser with --coverage; bin/parser3 is replaced"
	CFLAGS="-O0 -g --coverage" CXXFLAGS="-O0 -g --coverage" ./apus build --rebuild
	echo "coverage: running golden tests to collect adapter counters"
	rm -f parser3/tests/outputs/*.processed
	for html in parser3/tests/apus-*.html; do
		[ -f "$html" ] || continue
		name=$(basename "$html" .html)
		make -C parser3/tests -s "outputs/$name.processed" \
			PARSER_EXECUTABLE="$ROOT/bin/parser3"
	done
	make -C parser3/tests -s outputs/323.processed outputs/421.processed \
		PARSER_EXECUTABLE="$ROOT/bin/parser3"

	gcno=$(find build/parser3 -name 'apus_crypto.gcno' | head -n 1)
	if [ -z "$gcno" ]; then
		echo "coverage: apus_crypto.gcno not found; rebuild did not use --coverage" >&2
		return 1
	fi
	dir=$(dirname "$gcno")
	gcov=$(gcov_command)
	echo "--- adapter coverage ($gcov)"
	(
		cd "$dir"
		$gcov "$(basename "$gcno")"
	) > "$dir/apus_crypto.gcov.txt"
	grep -E "^File '|^Lines executed" "$dir/apus_crypto.gcov.txt" | head -20
	echo "coverage: report in $dir"
}

case "$target" in
	unit) coverage_unit ;;
	adapter) coverage_adapter ;;
	all) coverage_unit; coverage_adapter ;;
	*) echo "coverage: unknown target: $target (unit|adapter|all)" >&2; exit 2 ;;
esac
