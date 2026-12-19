#!/bin/sh
. "$(dirname "$0")/lib.sh"

# Каждый исходник unit-теста должен быть указан во всех трёх местах:
# unit/Makefile (имена тестовых бинарников), unit/build-msvc.cmd (пути
# исходников), tools/lint-apus.sh (TEST_SOURCES для C++-тестов,
# CPPCHECK_C_FILES для C).

makefile="$ROOT/unit/Makefile"
msvc="$ROOT/unit/build-msvc.cmd"
lint="$ROOT/tools/lint-apus.sh"

make_tests=$(
	awk '
		/^[[:space:]]*#/ { next }
		/^[[:space:]]*(CORE_TESTS|SIMPLE_CXX_TESTS|ARGON2_TESTS|C_TESTS)[[:space:]]*[:+]?=/ {
			line = $0
			sub(/^[^=]*=/, "", line)
			while (line ~ /\\$/) {
				sub(/\\$/, "", line)
				if (getline nextline <= 0)
					break
				line = line " " nextline
			}
			print line
		}
	' "$makefile"
)

# Разобрать многострочную переменную shell вида NAME="...": по строке на элемент.
shell_var() {
	awk -v name="$2" '
		index($0, name "=\"") == 1 {
			line = $0
			sub("^" name "=\"", "", line)
			active = 1
		}
		active {
			if (started)
				line = $0
			else
				started = 1
			if (sub(/"$/, "", line)) {
				print line
				exit
			}
			print line
		}
	' "$1"
}

lint_tests=$(
	shell_var "$lint" TEST_SOURCES
	shell_var "$lint" CPPCHECK_C_FILES
)
msvc_sources=$(tr '\\' '/' < "$msvc")

has_word() {
	printf '%s\n' "$2" | grep -Eq "(^|[[:space:]])$1([[:space:]]|$)"
}

has_line() {
	printf '%s\n' "$2" | grep -Fx "$1" >/dev/null
}

for source in "$ROOT"/unit/test_*.C "$ROOT"/unit/test_*.c; do
	[ -f "$source" ] || continue
	base=$(basename "$source")
	rel="unit/$base"
	stem=${base%.*}
	has_word "$stem" "$make_tests" || fail "$rel is not listed in unit/Makefile"
	printf '%s\n' "$msvc_sources" | grep -F "$rel" >/dev/null || fail "$rel is not listed in unit/build-msvc.cmd"
	has_line "$rel" "$lint_tests" || fail "$rel is not listed in tools/lint-apus.sh"
done

finish unit-lists
