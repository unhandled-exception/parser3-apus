#!/bin/sh
# Build Parser3 variants and compare their benchmark numbers.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$ROOT"
LC_ALL=C
export LC_ALL

usage() {
	cat <<'EOF'
Usage: tools/bench-parser3.sh [options]

Builds Parser3 variants via ./apus build and measures them on fixed
fixtures (by default bench/parser3). Without --variant/--binary the
default matrix is:
  o2:-O2
  o3:-O3

Options:
  --variant NAME:CXXFLAGS[;BUILD_ARGS]
                      build a variant with CXXFLAGS; words after ';' are
                      passed to apus build (repeatable)
  --binary NAME:PATH  benchmark an existing parser3 binary instead of
                      building it (repeatable)
  --fixtures DIR      fixture directory (default: bench/parser3)
  --scenario NAME     measure only the named scenario (repeatable);
                      default: compile, runtime and every other
                      <name>.html in the fixtures directory
  --repeats N         timed samples per scenario (default: 3)
  --warmup N          warmup samples per scenario (default: 1)
  --help, -h          show this help

Output columns:
  variant, scenario, metric_ms_median, metric_ms_spread,
  wall_ms_median, wall_ms_spread, cpu_ms_median, cpu_ms_spread,
  rss_kb_median, rss_kb_spread, binary_bytes

metric_ms is the internal time reported by the fixture: compile time
for scenario 'compile' and execution time for other scenarios. spread
is max - min over timed samples. Additional BENCH name=value lines are
aggregated into the 'named metrics' table: variant, scenario, metric,
value_median, value_spread.

Environment:
  CC, CXX             compiler commands; CXXFLAGS is set per variant
  APUS_BUILD_OPTIONS  ignored for benchmark builds; pass extra arguments
                      explicitly via --variant "NAME:CXXFLAGS;ARGS"
EOF
}

usage_error() {
	echo "bench-parser3: $*" >&2
	usage >&2
	exit 2
}

die() {
	echo "bench-parser3: $*" >&2
	exit 1
}

for arg in "$@"; do
	case "$arg" in
		--help|-h)
			usage
			exit 0
			;;
	esac
done

TMP_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/apus-parser3-bench.XXXXXX") || exit 1
orig_bin="$TMP_ROOT/orig-parser3"
had_orig=0
build_started=0

cleanup() {
	status=$?
	trap - 0
	if [ "$had_orig" -eq 1 ]; then
		# Restore the saved binary even if the build failed after partially
		# replacing bin/parser3.
		cp -p "$orig_bin" "$ROOT/bin/parser3" 2>/dev/null || true
	elif [ "$build_started" -eq 1 ]; then
		rm -f "$ROOT/bin/parser3"
	fi
	rm -rf "$TMP_ROOT"
	exit "$status"
}
trap cleanup 0

variants_file="$TMP_ROOT/variants"
: > "$variants_file"

validate_variant_name() {
	case "$1" in
		''|*[!A-Za-z0-9_.-]*)
			usage_error "invalid variant name '$1': use [A-Za-z0-9_.-]"
			;;
	esac
}

add_entry() {
	# name kind path cxxflags build_args
	_name=$1
	_kind=$2
	_path=$3
	_cxxflags=$4
	_build_args=$5
	validate_variant_name "$_name"
	if awk -F '|' -v n="$_name" '$1 == n { found = 1 } END { exit !found }' "$variants_file"; then
		usage_error "duplicate variant name: $_name"
	fi
	printf '%s|%s|%s|%s|%s\n' "$_name" "$_kind" "$_path" "$_cxxflags" "$_build_args" >> "$variants_file"
}

add_variant_spec() {
	_spec=$1
	case "$_spec" in
		*:*)
			_name=${_spec%%:*}
			_rest=${_spec#*:}
			;;
		*)
			usage_error "--variant expects NAME:CXXFLAGS[;BUILD_ARGS]: $_spec"
			;;
	esac
	case "$_rest" in
		*';'*)
			_cxxflags=${_rest%%;*}
			_build_args=${_rest#*;}
			;;
		*)
			_cxxflags=$_rest
			_build_args=
			;;
	esac
	add_entry "$_name" build "" "$_cxxflags" "$_build_args"
}

add_binary_spec() {
	_spec=$1
	case "$_spec" in
		*:*)
			_name=${_spec%%:*}
			_path=${_spec#*:}
			;;
		*)
			usage_error "--binary expects NAME:PATH: $_spec"
			;;
	esac
	[ -n "$_path" ] || usage_error "--binary expects NAME:PATH: $_spec"
	add_entry "$_name" binary "$_path" "" ""
}

fixtures="$ROOT/bench/parser3"
scenario_list=
repeats=3
warmup=1
variants_given=0
binaries_given=0

add_scenario() {
	_scenario=$1
	case "$_scenario" in
		''|*[!A-Za-z0-9_.-]*)
			usage_error "invalid scenario name '$_scenario': use [A-Za-z0-9_.-]"
			;;
	esac
	case " $scenario_list " in
		*" $_scenario "*)
			usage_error "duplicate scenario name: $_scenario"
			;;
	esac
	scenario_list="$scenario_list $_scenario"
}

while [ $# -gt 0 ]; do
	arg=$1
	case "$arg" in
		--help|-h)
			usage
			exit 0
			;;
		--variant)
			[ $# -ge 2 ] || usage_error "--variant requires a value"
			add_variant_spec "$2"
			variants_given=1
			shift 2
			;;
		--variant=*)
			add_variant_spec "${arg#--variant=}"
			variants_given=1
			shift
			;;
		--binary)
			[ $# -ge 2 ] || usage_error "--binary requires a value"
			add_binary_spec "$2"
			binaries_given=1
			shift 2
			;;
		--binary=*)
			add_binary_spec "${arg#--binary=}"
			binaries_given=1
			shift
			;;
		--fixtures)
			[ $# -ge 2 ] || usage_error "--fixtures requires a value"
			fixtures=$2
			shift 2
			;;
		--fixtures=*)
			fixtures=${arg#--fixtures=}
			shift
			;;
		--scenario)
			[ $# -ge 2 ] || usage_error "--scenario requires a value"
			add_scenario "$2"
			shift 2
			;;
		--scenario=*)
			add_scenario "${arg#--scenario=}"
			shift
			;;
		--repeats|--repeats=*)
			if [ "$arg" = --repeats ]; then
				[ $# -ge 2 ] || usage_error "--repeats requires a value"
				val=$2
				shift 2
			else
				val=${arg#--repeats=}
				shift
			fi
			case "$val" in
				''|*[!0-9]*)
					usage_error "--repeats must be a positive integer: $val"
					;;
			esac
			[ "$val" -gt 0 ] || usage_error "--repeats must be a positive integer: $val"
			repeats=$val
			;;
		--warmup|--warmup=*)
			if [ "$arg" = --warmup ]; then
				[ $# -ge 2 ] || usage_error "--warmup requires a value"
				val=$2
				shift 2
			else
				val=${arg#--warmup=}
				shift
			fi
			case "$val" in
				''|*[!0-9]*)
					usage_error "--warmup must be a non-negative integer: $val"
					;;
			esac
			warmup=$val
			;;
		*)
			usage_error "unknown option: $arg"
			;;
	esac
done

if [ "$variants_given" -eq 0 ] && [ "$binaries_given" -eq 0 ]; then
	add_variant_spec "o2:-O2"
	add_variant_spec "o3:-O3"
fi

[ -d "$fixtures" ] || die "fixtures directory not found: $fixtures"
[ -f "$fixtures/auto.p" ] || die "fixtures directory '$fixtures' is missing auto.p"
for scenario in compile runtime; do
	[ -f "$fixtures/$scenario.html" ] || die "fixtures directory '$fixtures' is missing $scenario.html"
done
if [ -z "$scenario_list" ]; then
	add_scenario compile
	add_scenario runtime
	for path in "$fixtures"/*.html; do
		[ -f "$path" ] || continue
		_scenario=${path##*/}
		_scenario=${_scenario%.html}
		case "$_scenario" in
			compile|runtime) continue ;;
		esac
		add_scenario "$_scenario"
	done
else
	for scenario in $scenario_list; do
		[ -f "$fixtures/$scenario.html" ] || die "fixtures directory '$fixtures' has no scenario '$scenario'"
	done
fi
scenarios=${scenario_list# }
fixtures=$(CDPATH= cd -- "$fixtures" && pwd)

ready_file="$TMP_ROOT/variants.ready"
: > "$ready_file"
while IFS='|' read -r name kind payload cxxflags build_args; do
	[ -n "$name" ] || continue
	if [ "$kind" = binary ]; then
		[ -f "$payload" ] && [ -x "$payload" ] || die "binary for variant '$name' is not executable: $payload"
		# Snapshot external binaries before any variant build overwrites
		# bin/parser3; keep runtime libraries next to the snapshot so
		# @loader_path/lib ($ORIGIN/lib) resolves for --binary too.
		_src=$payload
		_dir="$TMP_ROOT/binary-$name"
		mkdir -p "$_dir" || die "cannot create snapshot directory for variant '$name'"
		_payload="$_dir/parser3"
		cp "$_src" "$_payload" || die "cannot copy binary for variant '$name': $_src"
		if [ -d "$(dirname "$_src")/lib" ]; then
			cp -R "$(dirname "$_src")/lib" "$_dir/lib" || die "cannot copy runtime libraries for variant '$name'"
		fi
		payload=$_payload
	fi
	printf '%s|%s|%s|%s|%s\n' "$name" "$kind" "$payload" "$cxxflags" "$build_args" >> "$ready_file"
done < "$variants_file"
variants_file="$ready_file"

if [ -f "$ROOT/bin/parser3" ]; then
	cp -p "$ROOT/bin/parser3" "$orig_bin" || die "cannot save current bin/parser3"
	had_orig=1
fi

runner_src="$TMP_ROOT/bench_runner.c"
runner_bin="$TMP_ROOT/bench_runner"
cat > "$runner_src" <<'EOF'
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

int main(int argc, char **argv) {
	if (argc < 4) {
		fprintf(stderr, "usage: runner stdout stderr program [args...]\n");
		return 2;
	}

	struct timespec started, finished;
	if (clock_gettime(CLOCK_MONOTONIC, &started) != 0) {
		perror("clock_gettime");
		return 2;
	}

	pid_t pid = fork();
	if (pid < 0) {
		perror("fork");
		return 2;
	}
	if (pid == 0) {
		int out = open(argv[1], O_WRONLY | O_CREAT | O_TRUNC, 0600);
		int err = open(argv[2], O_WRONLY | O_CREAT | O_TRUNC, 0600);
		if (out < 0 || err < 0) {
			fprintf(stderr, "cannot open output files: %s\n", strerror(errno));
			_exit(126);
		}
		if (dup2(out, STDOUT_FILENO) < 0 || dup2(err, STDERR_FILENO) < 0) {
			fprintf(stderr, "cannot redirect output: %s\n", strerror(errno));
			_exit(126);
		}
		close(out);
		close(err);
		execvp(argv[3], &argv[3]);
		fprintf(stderr, "cannot execute %s: %s\n", argv[3], strerror(errno));
		_exit(127);
	}

	int status = 0;
	struct rusage usage;
	if (wait4(pid, &status, 0, &usage) < 0) {
		perror("wait4");
		return 2;
	}
	if (clock_gettime(CLOCK_MONOTONIC, &finished) != 0) {
		perror("clock_gettime");
		return 2;
	}

	long long wall_us =
		(long long)(finished.tv_sec - started.tv_sec) * 1000000LL +
		(finished.tv_nsec - started.tv_nsec) / 1000LL;
	long long cpu_us =
		(long long)(usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) * 1000000LL +
		usage.ru_utime.tv_usec + usage.ru_stime.tv_usec;
	long long rss_kb = usage.ru_maxrss;
#ifdef __APPLE__
	rss_kb /= 1024;
#endif
	int exit_code;
	if (WIFEXITED(status))
		exit_code = WEXITSTATUS(status);
	else if (WIFSIGNALED(status))
		exit_code = 128 + WTERMSIG(status);
	else
		exit_code = 125;

	printf("%d %lld %lld %lld\n", exit_code, wall_us, cpu_us, rss_kb);
	return 0;
}
EOF

cc_cmd=${CC:-cc}
set -f
# shellcheck disable=SC2086
if ! $cc_cmd -O2 "$runner_src" -o "$runner_bin" >"$TMP_ROOT/runner-build.log" 2>&1; then
	set +f
	cat "$TMP_ROOT/runner-build.log" >&2
	die "cannot build timing helper with $cc_cmd"
fi
set +f

compiler_cmd=${CXX:-c++}
compiler=$("$compiler_cmd" --version 2>/dev/null | sed -n '1p' || true)
[ -n "$compiler" ] || compiler=$compiler_cmd
host=$(uname -srm 2>/dev/null || printf unknown)

run_build() {
	_rb_cxxflags=$1
	_rb_build_args=$2
	_rb_log=$3
	set -f
	# shellcheck disable=SC2086
	set -- $_rb_build_args
	set +f
	APUS_BUILD_OPTIONS=
	CXXFLAGS=$_rb_cxxflags
	export APUS_BUILD_OPTIONS CXXFLAGS
	"$ROOT/apus" build "$@" >"$_rb_log" 2>&1
}

run_one() {
	_ro_name=$1
	_ro_bin=$2
	_ro_scenario=$3
	_ro_out="$TMP_ROOT/out-$_ro_name-${_ro_scenario}"
	_ro_err="$TMP_ROOT/err-$_ro_name-${_ro_scenario}"
	rm -f "$_ro_out" "$_ro_err"
	TZ=Europe/Moscow \
	SERVER_SOFTWARE=bench \
	PATH_TRANSLATED="$fixtures/$_ro_scenario.html" \
	PATH_INFO="/bench/parser3/${_ro_scenario}.html" \
	SCRIPT_NAME="/bench/parser3/${_ro_scenario}.html" \
	CGI_PARSER_CONFIG="$fixtures/auto.p" \
	"$runner_bin" "$_ro_out" "$_ro_err" "$_ro_bin"
}

echo "=== Parser3 benchmark ==="
echo "host: $host"
echo "compiler: $compiler"
echo "fixtures: $fixtures"
echo "scenarios: $scenarios"
echo "repeats: $repeats"
echo "warmup: $warmup"
variants_list=$(awk -F '|' '{ printf "%s%s", sep, $1; sep=" " }' "$variants_file")
echo "variants: $variants_list"

results="$TMP_ROOT/results.tsv"
metrics_results="$TMP_ROOT/metrics.tsv"
: > "$results"
: > "$metrics_results"

while IFS='|' read -r name kind payload cxxflags build_args; do
	[ -n "$name" ] || continue
	if [ "$kind" = build ]; then
		echo "--- building $name (CXXFLAGS=$cxxflags${build_args:+ args=$build_args})" >&2
		build_log="$TMP_ROOT/build-$name.log"
		build_started=1
		if ! ( run_build "$cxxflags" "$build_args" "$build_log" ); then
			cat "$build_log" >&2
			die "build failed for variant '$name'"
		fi
		[ -x "$ROOT/bin/parser3" ] || die "apus build did not produce bin/parser3 for variant '$name'"
		bin_dir="$TMP_ROOT/build-$name"
		mkdir -p "$bin_dir" || die "cannot create binary directory for variant '$name'"
		bin="$bin_dir/parser3"
		cp "$ROOT/bin/parser3" "$bin" || die "cannot save binary for variant '$name'"
		if [ -d "$ROOT/bin/lib" ]; then
			cp -R "$ROOT/bin/lib" "$bin_dir/lib" || die "cannot copy runtime libraries for variant '$name'"
		fi
	else
		bin=$payload
	fi
	[ -x "$bin" ] || die "binary for variant '$name' is not executable: $bin"
	bin_bytes=$(wc -c < "$bin" | tr -d ' ')

	for scenario in $scenarios; do
		echo "--- measuring $name / $scenario" >&2
		sample=0
		total_samples=$((warmup + repeats))
		while [ "$sample" -lt "$total_samples" ]; do
			out_file="$TMP_ROOT/out-$name-$scenario"
			err_file="$TMP_ROOT/err-$name-$scenario"
			if ! run_line=$(run_one "$name" "$bin" "$scenario"); then
				die "timing runner failed for '$name/$scenario'"
			fi
			# run_line: exit_code wall_us cpu_us rss_kb
			set -- $run_line
			if [ $# -ne 4 ]; then
				die "unexpected timing runner output for '$name/$scenario': $run_line"
			fi
			child_status=$1
			wall_us=$2
			cpu_us=$3
			rss_kb=$4
			if [ "$child_status" -ne 0 ]; then
				cat "$err_file" >&2
				die "fixture '$scenario' failed for variant '$name' with exit code $child_status"
			fi
			metrics_sample="$TMP_ROOT/metrics-$name-$scenario.tsv"
			metric_s_file="$TMP_ROOT/metric-s-$name-$scenario.txt"
			: > "$metrics_sample"
			: > "$metric_s_file"
			if ! awk -v out="$metrics_sample" -v msout="$metric_s_file" -v v="$name" -v s="$scenario" '
				/^[[:space:]]*BENCH([[:space:]]|$)/ {
					if (NF < 2) {
						print "empty BENCH line";
						exit 2;
					}
					for (i = 2; i <= NF; i++) {
						if ($i !~ /^[A-Za-z_][A-Za-z0-9_]*=/) {
							print "invalid BENCH metric " $i;
							exit 2;
						}
						key = $i;
						sub(/=.*/, "", key);
						value = $i;
						sub(/^[^=]*=/, "", value);
						if (value !~ /^[0-9]+([.][0-9]+)?([eE][+-]?[0-9]+)?$/) {
							print "invalid BENCH metric " key "=" value;
							exit 2;
						}
						if (key in seen) {
							print "duplicate BENCH metric " key;
							exit 2;
						}
						seen[key] = 1;
						if (key == "metric_s")
							printf "%s\n", value > msout;
						else
							printf "%s\t%s\t%s\t%s\n", v, s, key, value > out;
					}
				}
			' "$out_file" >"$TMP_ROOT/metrics-parse.log" 2>&1; then
				cat "$TMP_ROOT/metrics-parse.log" >&2
				die "fixture '$scenario' produced invalid BENCH metric for variant '$name'"
			fi
			metric_s=$(cat "$metric_s_file")
			if [ -z "$metric_s" ]; then
				cat "$out_file" >&2
				[ ! -s "$err_file" ] || cat "$err_file" >&2
				die "fixture '$scenario' produced no BENCH metric_s for variant '$name'"
			fi
			if [ "$sample" -ge "$warmup" ]; then
				awk -v v="$name" -v s="$scenario" \
					-v m="$metric_s" -v w="$wall_us" \
					-v c="$cpu_us" -v r="$rss_kb" -v b="$bin_bytes" \
					'BEGIN { printf "%s\t%s\t%.3f\t%.3f\t%.3f\t%s\t%s\n", v, s, m * 1000, w / 1000, c / 1000, r, b }' \
					>> "$results"
				if [ -s "$metrics_sample" ]; then
					cat "$metrics_sample" >> "$metrics_results"
				fi
			fi
			sample=$((sample + 1))
		done
	done
done < "$variants_file"

if [ -s "$metrics_results" ]; then
	if ! awk -F '\t' -v repeats="$repeats" '
		{ count[$1 SUBSEP $2 SUBSEP $3]++ }
		END {
			bad = 0;
			for (key in count)
				if (count[key] != repeats) {
					print "named metric appears in " count[key] " of " repeats " samples" > "/dev/stderr";
					bad = 1;
				}
			exit bad;
		}
	' "$metrics_results"; then
		die "named metrics differ between repeats"
	fi
fi

awk -F '\t' '
function sort_values(a, n,    i, j, t) {
	for (i = 1; i < n; i++)
		for (j = 1; j <= n - i; j++)
			if (a[j] + 0 > a[j + 1] + 0) {
				t = a[j];
				a[j] = a[j + 1];
				a[j + 1] = t;
			}
}
function median(a, n) {
	if (n % 2 == 1)
		return a[(n + 1) / 2] + 0;
	return (a[n / 2] + 0 + a[n / 2 + 1] + 0) / 2;
}
function spread(a, n) {
	return (a[n] + 0) - (a[1] + 0);
}
{
	key = $1 SUBSEP $2;
	if (!(key in seen)) {
		seen[key] = 1;
		order[++nk] = key;
		variant[key] = $1;
		scenario[key] = $2;
		binary[key] = $7;
	}
	idx[key]++;
	metric[key] = metric[key] " " $3;
	wall[key] = wall[key] " " $4;
	cpu[key] = cpu[key] " " $5;
	rss[key] = rss[key] " " $6;
}
END {
	print "variant\tscenario\tmetric_ms_median\tmetric_ms_spread\twall_ms_median\twall_ms_spread\tcpu_ms_median\tcpu_ms_spread\trss_kb_median\trss_kb_spread\tbinary_bytes";
	for (k = 1; k <= nk; k++) {
		key = order[k];
		nm = split(metric[key], am, " "); sort_values(am, nm);
		nw = split(wall[key], aw, " "); sort_values(aw, nw);
		nc = split(cpu[key], ac, " "); sort_values(ac, nc);
		nr = split(rss[key], ar, " "); sort_values(ar, nr);
		printf "%s\t%s\t%.3f\t%.3f\t%.3f\t%.3f\t%.3f\t%.3f\t%.0f\t%.0f\t%s\n",
			variant[key], scenario[key],
			median(am, nm), spread(am, nm),
			median(aw, nw), spread(aw, nw),
			median(ac, nc), spread(ac, nc),
			median(ar, nr), spread(ar, nr), binary[key];
	}
}
' "$results"

if [ -s "$metrics_results" ]; then
	echo
	echo "=== named metrics ==="
	awk -F '\t' '
function sort_values(a, n,    i, j, t) {
	for (i = 1; i < n; i++)
		for (j = 1; j <= n - i; j++)
			if (a[j] + 0 > a[j + 1] + 0) {
				t = a[j];
				a[j] = a[j + 1];
				a[j + 1] = t;
			}
}
function median(a, n) {
	if (n % 2 == 1)
		return a[(n + 1) / 2] + 0;
	return (a[n / 2] + 0 + a[n / 2 + 1] + 0) / 2;
}
function spread(a, n) {
	return (a[n] + 0) - (a[1] + 0);
}
{
	key = $1 SUBSEP $2 SUBSEP $3;
	if (!(key in seen)) {
		seen[key] = 1;
		order[++nk] = key;
		variant[key] = $1;
		scenario[key] = $2;
		metric[key] = $3;
	}
	values[key] = values[key] " " $4;
}
END {
	print "variant\tscenario\tmetric\tvalue_median\tvalue_spread";
	for (k = 1; k <= nk; k++) {
		key = order[k];
		n = split(values[key], a, " ");
		sort_values(a, n);
		printf "%s\t%s\t%s\t%.6f\t%.6f\n",
			variant[key], scenario[key], metric[key],
			median(a, n), spread(a, n);
	}
}
' "$metrics_results"
fi
