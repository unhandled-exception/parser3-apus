#!/bin/sh
# Самодостаточный запуск тестов apus-blog:
# 1) чистая тестовая БД + схема + сиды;
# 2) PF2 unittest против реальной БД;
# 3) чистая БД + схема + сиды, httpd на свободном порту, node:test HTTP-тесты;
# 4) остановка httpd.
set -eu

APP=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$APP"

TEST_DB=${TEST_DB:-apus_blog_test}
PGPASSWORD=${PGPASSWORD:-apus_blog}
export APUS_BLOG_CONNECT="postgresql://apus_blog:${PGPASSWORD}@127.0.0.1:55432/${TEST_DB}"

db_psql() {
	PGPASSWORD="$PGPASSWORD" docker compose exec -T -e PGPASSWORD="$PGPASSWORD" \
		db psql -v ON_ERROR_STOP=1 -U apus_blog "$@"
}

ensure_test_db() {
	if ! db_psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='${TEST_DB}'" | grep -q 1; then
		PGPASSWORD="$PGPASSWORD" docker compose exec -T -e PGPASSWORD="$PGPASSWORD" \
			db createdb -U apus_blog "$TEST_DB"
	fi
}

reset_schema() {
	db_psql -d "$TEST_DB" -f - < app/sql/schema.sql
}

ensure_test_db

echo "=== Подготовка тестовой БД и сидов ==="
reset_schema
./bin/parser3 app/console/manage.p seed

echo "=== PF2 unittest: модели и ORM ==="
./bin/parser3 tests/run_models.p

echo "=== Сброс БД и сиды для HTTP-тестов ==="
reset_schema
./bin/parser3 app/console/manage.p seed
./bin/parser3 app/console/manage.p stats

PORT=$(node -e "const net=require('net');const s=net.createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});")

echo "=== Запуск httpd на порту ${PORT} ==="
./bin/parser3 -p "$PORT" -d app/public -f app/config/httpd.p > test-httpd.log 2>&1 &
SERVER_PID=$!

cleanup() {
	kill "$SERVER_PID" 2>/dev/null || true
	wait "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

node scripts/wait-for-server.mjs "http://127.0.0.1:${PORT}/"

echo "=== HTTP-интеграционные тесты ==="
BASE_URL="http://127.0.0.1:${PORT}" node --test tests/http_test.mjs
