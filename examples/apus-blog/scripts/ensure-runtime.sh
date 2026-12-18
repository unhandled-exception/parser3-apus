#!/bin/sh
# Раскладывает gitignored runtime в examples/apus-blog/bin:
# parser3, charsets/, lib/libparser3postgresql.so, lib/system/libpq.*.
set -eu

ROOT=${1:?usage: ensure-runtime.sh ROOT APP}
APP=${2:?usage: ensure-runtime.sh ROOT APP}

BIN="$APP/bin"
mkdir -p "$BIN/lib/system"

if [ ! -x "$ROOT/bin/parser3" ]; then
	echo "runtime: в $ROOT/bin/parser3 нет собранного Parser3; запускаю ./apus build --with-debugger..."
	( cd "$ROOT" && ./apus build --with-debugger -j "${APUS_BUILD_JOBS:-4}" )
fi

[ -x "$ROOT/bin/parser3" ] || {
	echo "runtime: не удалось собрать $ROOT/bin/parser3" >&2
	exit 1
}

# Replace the executable atomically: overwriting a signed Mach-O in place can
# make macOS kill the process with SIGKILL due to a stale code-signing cache.
cp -f "$ROOT/bin/parser3" "$BIN/parser3.tmp"
chmod +x "$BIN/parser3.tmp"
mv -f "$BIN/parser3.tmp" "$BIN/parser3"

if [ -d "$ROOT/bin/charsets" ]; then
	rm -rf "$BIN/charsets.tmp"
	cp -R "$ROOT/bin/charsets" "$BIN/charsets.tmp"
	rm -rf "$BIN/charsets"
	mv "$BIN/charsets.tmp" "$BIN/charsets"
else
	echo "runtime: не найден $ROOT/bin/charsets; пересоберите Parser3 через ./apus build --with-debugger" >&2
	exit 1
fi

if [ ! -f "$BIN/lib/libparser3postgresql.so" ]; then
	echo "runtime: не найден $BIN/lib/libparser3postgresql.so; выполните make driver" >&2
	exit 1
fi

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
	echo "runtime: не найден pg_config; установите libpq (brew install libpq)" >&2
	exit 1
}
PG_LIB=$("$PG_CONFIG_BIN" --libdir)

LIBPQ_SOURCE=""
for candidate in \
	"$PG_LIB/libpq.5.dylib" \
	"$PG_LIB/libpq.dylib" \
	"$PG_LIB/libpq.so.5" \
	"$PG_LIB/libpq.so" \
	"$PG_LIB/libpq.5.so"; do
	if [ -e "$candidate" ]; then
		LIBPQ_SOURCE=$candidate
		break
	fi
done

[ -n "$LIBPQ_SOURCE" ] || {
	echo "runtime: не найдена библиотека libpq в $PG_LIB" >&2
	exit 1
}

ln -sfn "$LIBPQ_SOURCE" "$BIN/lib/system/libpq.so"
ln -sfn "$LIBPQ_SOURCE" "$BIN/lib/system/libpq.dylib"
echo "runtime: bin готов ($BIN/parser3, libpq -> $LIBPQ_SOURCE)"
