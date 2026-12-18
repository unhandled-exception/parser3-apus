#!/bin/sh
# Сборка postgresql-драйвера Parser3 из vendor/parser3postgresql.
# Использует pa_sql_driver.h из parser3/src/sql и Homebrew libpq.
set -eu

ROOT=${1:?usage: build-driver.sh ROOT APP}
APP=${2:?usage: build-driver.sh ROOT APP}

SRC="$APP/vendor/parser3postgresql/parser3pgsql.C"
OUT="$APP/bin/lib/libparser3postgresql.so"

[ -f "$SRC" ] || {
	echo "build-driver: не найден $SRC; выполните make deps" >&2
	exit 1
}

find_pg_config() {
	if [ -n "${PG_CONFIG:-}" ]; then
		printf '%s' "$PG_CONFIG"
	elif command -v pg_config >/dev/null 2>&1; then
		command -v pg_config
	elif [ -x /opt/homebrew/opt/libpq/bin/pg_config ]; then
		printf '%s' /opt/homebrew/opt/libpq/bin/pg_config
	elif [ -x /usr/local/opt/libpq/bin/pg_config ]; then
		printf '%s' /usr/local/opt/libpq/bin/pg_config
	else
		return 1
	fi
}

PG_CONFIG_BIN=$(find_pg_config) || {
	echo "build-driver: не найден pg_config; установите libpq (brew install libpq)" >&2
	exit 1
}
PG_INC=$("$PG_CONFIG_BIN" --includedir)
PG_LIB=$("$PG_CONFIG_BIN" --libdir)
LTDL_INC="$ROOT/parser3/src/lib/ltdl"

[ -f "$ROOT/parser3/src/sql/pa_sql_driver.h" ] || {
	echo "build-driver: не найден $ROOT/parser3/src/sql/pa_sql_driver.h" >&2
	exit 1
}
[ -f "$PG_INC/libpq-fe.h" ] || {
	echo "build-driver: не найден libpq-fe.h в $PG_INC" >&2
	exit 1
}

CXX=${CXX:-c++}
mkdir -p "$(dirname "$OUT")"

case "$(uname -s)" in
	Darwin)
		LIBTLDL_ARGS=""
		if [ -f /opt/homebrew/lib/libltdl.dylib ]; then
			LIBTLDL_ARGS="-L/opt/homebrew/lib -lltdl -Wl,-rpath,/opt/homebrew/lib"
		elif [ -f /usr/local/lib/libltdl.dylib ]; then
			LIBTLDL_ARGS="-L/usr/local/lib -lltdl -Wl,-rpath,/usr/local/lib"
		else
			LIBTLDL_ARGS="-lltdl"
		fi
		# shellcheck disable=SC2086
		"$CXX" -dynamiclib -fPIC -O2 -std=c++17 \
			-I"$ROOT/parser3/src/sql" \
			-I"$PG_INC" \
			-I"$LTDL_INC" \
			$LIBTLDL_ARGS \
			-o "$OUT" "$SRC"
		;;
	*)
		"$CXX" -shared -fPIC -O2 -std=c++17 \
			-I"$ROOT/parser3/src/sql" \
			-I"$PG_INC" \
			-I"$LTDL_INC" \
			-lltdl \
			-o "$OUT" "$SRC"
		;;
esac

echo "build-driver: собран $OUT (libpq: $PG_LIB)"
