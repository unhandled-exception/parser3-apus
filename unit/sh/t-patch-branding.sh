#!/bin/sh
. "$(dirname "$0")/lib.sh"

tree="$TMP_ROOT/tree"
mkdir -p "$tree/src/targets/cgi" "$tree/src/include"
printf 'AC_INIT(parser, 3.5.2b)\n' > "$tree/configure.ac"
cp "$tree/configure.ac" "$tree/configure"
: > "$tree/acsite.m4"
: > "$tree/aclocal.m4"
: > "$tree/Makefile.am"
: > "$tree/Makefile.in"
: > "$tree/src/include/pa_config_auto.h.in"
cat > "$tree/src/targets/cgi/parser3.C" <<'EOF'
const char *authors = "Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>";
"Copyright (c) 2001-2026 Art. Lebedev Studio"
EOF

run_branding() {
	env PARSER_VERSION_SUFFIX=-apus-test \
		PARSER_AUTHOR_SUFFIX=", Test" \
		PARSER_COPYRIGHT_LINE="Copyright test" \
		"$ROOT/tools/apus/patch-branding.sh" "$tree"
}

assert_exit 0 run_branding
assert_contains "$(cat "$tree/configure.ac")" "3.5.2b-apus-test" "configure.ac version"
assert_contains "$(cat "$tree/configure")" "3.5.2b-apus-test" "configure version"
assert_contains "$(cat "$tree/src/targets/cgi/parser3.C")" "Petrosian <paf@design.ru>, Test" "author suffix"
assert_contains "$(cat "$tree/src/targets/cgi/parser3.C")" "Copyright test" "copyright line"

assert_exit 0 run_branding
assert_contains "$LAST_OUTPUT" "already branded" "idempotent output"
if grep -q -- '-apus-test-apus-test' "$tree/configure.ac"; then
	fail "version suffix applied twice"
fi
if [ "$(grep -c -- 'Copyright test' "$tree/src/targets/cgi/parser3.C")" -ne 1 ]; then
	fail "copyright line duplicated"
fi

finish patch-branding
