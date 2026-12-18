APP := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))
ROOT := $(abspath $(APP)/../..)
VENDOR := $(APP)/vendor

PF2_COMMIT := 5176964ac16a8cdf013926ff50b72fcd184d5253
DRIVER_COMMIT := dc1ab594e0ccb8a536a05892e61b31ddb1a8c8e7
PF2_REPO := https://github.com/unhandled-exception/pf2.git
DRIVER_REPO := https://github.com/unhandled-exception/parser3postgresql.git

PF2_DIR ?=
PORT ?= 8080
DEBUG_PORT ?= 9229
APUS_DEBUG_TOKEN ?= local-debug-token
DATABASE ?= apus_blog
TEST_DB ?= apus_blog_test
PGPASSWORD ?= apus_blog

COMPOSE := cd "$(APP)" && PGPASSWORD="$(PGPASSWORD)" docker compose

.PHONY: deps runtime driver up db schema seed stats run debug-server test down db-reset

deps:
	@mkdir -p "$(VENDOR)"
	@if [ -n "$(PF2_DIR)" ]; then \
		if [ ! -d "$(PF2_DIR)/lib" ]; then \
			echo "deps: PF2_DIR=$(PF2_DIR) не содержит lib/" >&2; \
			exit 1; \
		fi; \
		rm -rf "$(VENDOR)/pf2"; \
		ln -s "$(PF2_DIR)" "$(VENDOR)/pf2"; \
	else \
		if [ -L "$(VENDOR)/pf2" ]; then rm -f "$(VENDOR)/pf2"; fi; \
		if [ ! -d "$(VENDOR)/pf2/.git" ]; then \
			git clone "$(PF2_REPO)" "$(VENDOR)/pf2"; \
		fi; \
		git -C "$(VENDOR)/pf2" checkout -q "$(PF2_COMMIT)"; \
	fi
	@if [ ! -d "$(VENDOR)/parser3postgresql/.git" ]; then \
		git clone "$(DRIVER_REPO)" "$(VENDOR)/parser3postgresql"; \
	fi
	@git -C "$(VENDOR)/parser3postgresql" checkout -q "$(DRIVER_COMMIT)"

driver: deps
	@sh "$(APP)/scripts/build-driver.sh" "$(ROOT)" "$(APP)"

runtime: driver
	@sh "$(APP)/scripts/ensure-runtime.sh" "$(ROOT)" "$(APP)"

up:
	@$(COMPOSE) up -d --wait db

db: up

down:
	@$(COMPOSE) down

db-reset:
	@$(COMPOSE) down -v

schema: up
	@$(COMPOSE) exec -T -e PGPASSWORD="$(PGPASSWORD)" db \
		psql -v ON_ERROR_STOP=1 -U apus_blog -d "$(DATABASE)" -f - \
		< "$(APP)/app/sql/schema.sql"

seed: runtime up
	@cd "$(APP)" && ./bin/parser3 app/console/manage.p seed

stats: runtime up
	@cd "$(APP)" && ./bin/parser3 app/console/manage.p stats

run: runtime up
	@cd "$(APP)" && ./bin/parser3 -p "$(PORT)" -d app/public -f app/config/httpd.p

debug-server: runtime up
	@cd "$(APP)" && \
		PARSER3_DEBUG_PORT="$(DEBUG_PORT)" \
		PARSER3_DEBUG_TOKEN="$${APUS_DEBUG_TOKEN:-$(APUS_DEBUG_TOKEN)}" \
		PARSER3_DEBUG_WAIT=1 \
		./bin/parser3 -p "$(PORT)" -d app/public -f app/config/httpd.p

test: runtime up
	@cd "$(APP)" && TEST_DB="$(TEST_DB)" sh tests/run.sh
