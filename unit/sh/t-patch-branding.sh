#!/bin/sh
. "$(dirname "$0")/lib.sh"

make_tree() {
	dir=$1
	rm -rf "$dir"
	mkdir -p "$dir/src/targets/cgi" "$dir/src/include"
	printf 'AC_INIT(parser, 3.5.2b)\n' > "$dir/configure.ac"
	cp "$dir/configure.ac" "$dir/configure"
	: > "$dir/acsite.m4"
	: > "$dir/aclocal.m4"
	: > "$dir/Makefile.am"
	: > "$dir/Makefile.in"
	: > "$dir/src/include/pa_config_auto.h.in"
}

run_branding() {
	_tree=$1
	env PARSER_VERSION_SUFFIX=-apus-test \
		PARSER_AUTHOR_SUFFIX=", Test" \
		PARSER_COPYRIGHT_LINE="Copyright test" \
		"$ROOT/tools/apus/patch-branding.sh" "$_tree"
}

tree="$TMP_ROOT/tree"
make_tree "$tree"
cat > "$tree/src/targets/cgi/parser3.C" <<'EOF'
const char *authors = "Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>";
"Copyright (c) 2001-2026 Art. Lebedev Studio"
EOF

assert_exit 0 run_branding "$tree"
assert_contains "$(cat "$tree/configure.ac")" "3.5.2b-apus-test" "configure.ac version"
assert_contains "$(cat "$tree/configure")" "3.5.2b-apus-test" "configure version"
assert_contains "$(cat "$tree/src/targets/cgi/parser3.C")" "Petrosian <paf@design.ru>, Test" "author suffix"
assert_contains "$(cat "$tree/src/targets/cgi/parser3.C")" "Copyright test" "copyright line"

assert_exit 0 run_branding "$tree"
assert_contains "$LAST_OUTPUT" "authors already branded" "idempotent authors output"
assert_contains "$LAST_OUTPUT" "copyright already branded" "idempotent copyright output"
if grep -q -- '-apus-test-apus-test' "$tree/configure.ac"; then
	fail "version suffix applied twice"
fi
author_count=$(grep -oF "Petrosian <paf@design.ru>, Test" "$tree/src/targets/cgi/parser3.C" | wc -l | tr -d ' ')
assert_eq "$author_count" "1" "author suffix count after second run"
if [ "$(grep -c -- 'Copyright test' "$tree/src/targets/cgi/parser3.C")" -ne 1 ]; then
	fail "copyright line duplicated"
fi

# Another copyright year is still recognized: upstream bumps it every year.
other_year="$TMP_ROOT/other-year"
make_tree "$other_year"
cat > "$other_year/src/targets/cgi/parser3.C" <<'EOF'
const char *authors = "Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>";
"Copyright (c) 2001-2027 Art. Lebedev Studio"
EOF
assert_exit 0 run_branding "$other_year"
assert_contains "$(cat "$other_year/src/targets/cgi/parser3.C")" "Copyright test" "copyright with another year"

no_authors="$TMP_ROOT/no-authors"
make_tree "$no_authors"
cat > "$no_authors/src/targets/cgi/parser3.C" <<'EOF'
"Copyright (c) 2001-2026 Art. Lebedev Studio"
EOF
assert_exit 1 run_branding "$no_authors"
assert_contains "$LAST_OUTPUT" "Authors anchor" "missing Authors anchor rejected"
if grep -q "Test" "$no_authors/src/targets/cgi/parser3.C"; then
	fail "authors branded without anchor"
fi

dup_authors="$TMP_ROOT/dup-authors"
make_tree "$dup_authors"
cat > "$dup_authors/src/targets/cgi/parser3.C" <<'EOF'
const char *one = "Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>";
const char *two = "Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>";
"Copyright (c) 2001-2026 Art. Lebedev Studio"
EOF
assert_exit 1 run_branding "$dup_authors"
assert_contains "$LAST_OUTPUT" "Authors anchor" "duplicate Authors anchor rejected"

dup_copyright="$TMP_ROOT/dup-copyright"
make_tree "$dup_copyright"
cat > "$dup_copyright/src/targets/cgi/parser3.C" <<'EOF'
const char *authors = "Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>";
"Copyright (c) 2001-2026 Art. Lebedev Studio"
"Copyright (c) 2001-2026 Art. Lebedev Studio"
EOF
assert_exit 1 run_branding "$dup_copyright"
assert_contains "$LAST_OUTPUT" "Copyright anchor" "duplicate Copyright anchor rejected"

no_copyright="$TMP_ROOT/no-copyright"
make_tree "$no_copyright"
cat > "$no_copyright/src/targets/cgi/parser3.C" <<'EOF'
const char *authors = "Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>";
"Copyright Art. Lebedev Studio"
EOF
assert_exit 1 run_branding "$no_copyright"
assert_contains "$LAST_OUTPUT" "Copyright anchor" "missing Copyright anchor rejected"
if grep -q "Copyright test" "$no_copyright/src/targets/cgi/parser3.C"; then
	fail "copyright branded without anchor"
fi

finish patch-branding
