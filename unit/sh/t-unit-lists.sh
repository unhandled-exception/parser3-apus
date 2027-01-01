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
		/^[[:space:]]*(CORE_TESTS|SIMPLE_CXX_TESTS|STRING_CORE_TESTS|C_TESTS)[[:space:]]*[:+]?=/ {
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
# Извлекать пути исходников только из фактических команд компиляции:
# комментарии и прочие упоминания теста не являются сборкой.
extract_msvc_sources() {
	awk '
		{
			if (tolower($0) !~ /^[[:space:]]*(call[[:space:]]+)?cl(\.exe)?[[:space:]]/)
				next
			line = $0
			while (match(line, /unit[\\\/]test_[A-Za-z0-9_]+\.(C|c)/)) {
				source = substr(line, RSTART, RLENGTH)
				gsub(/\\/, "/", source)
				print source
				line = substr(line, RSTART + RLENGTH)
			}
		}
	'
}

msvc_sources=$(tr -d '\r' < "$msvc" | extract_msvc_sources | sort -u)
# Осознанные исключения Windows-сборки (см. комментарий в `build-msvc.cmd`).
msvc_excluded="unit/test_digest_wipe.C"

# Самопроверка разбора: комментарии и echo не считаются сборкой, команда cl — считается.
synthetic_sources=$(
	printf '%s\n' \
		'rem unit\test_comment.C' \
		'REM unit\test_comment_upper.C' \
		'@rem unit\test_atrem.C' \
		':: unit\test_colons.C' \
		'echo unit\test_echo.C' \
		'cl /c /TP unit\test_compiled.C' \
		'CL /nologo /c unit\test_compiled_upper.C' |
		extract_msvc_sources | sort -u
)
for not_built in comment comment_upper atrem colons echo; do
	case "$synthetic_sources" in
		*"unit/test_$not_built.C"*) fail "non-build line is taken as a build command: $not_built" ;;
	esac
done
for built in compiled compiled_upper; do
	printf '%s\n' "$synthetic_sources" | grep -Fx "unit/test_$built.C" >/dev/null ||
		fail "compile command source is not detected: $built"
done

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
	if ! has_line "$rel" "$msvc_sources"; then
		case " $msvc_excluded " in
			*" $rel "*) ;;
			*) fail "$rel is not listed in unit/build-msvc.cmd" ;;
		esac
	fi
	has_line "$rel" "$lint_tests" || fail "$rel is not listed in tools/lint-apus.sh"
done

# Общие вспомогательные файлы стенда должны быть перечислены во всех трёх местах.
msvc_no_cr=$(tr -d '\r' < "$msvc")
for support in unit/string_core_support.C; do
	[ -f "$ROOT/$support" ] || fail "$support is missing"
	grep -Fq "${support#unit/}" "$makefile" || fail "$support is not listed in unit/Makefile"
	msvc_support=$(printf '%s' "$support" | tr '/' '\\')
	printf '%s\n' "$msvc_no_cr" | grep -Fq "$msvc_support" || fail "$support is not listed in unit/build-msvc.cmd"
	grep -Fq "$support" "$lint" || fail "$support is not listed in tools/lint-apus.sh"
done

finish unit-lists
