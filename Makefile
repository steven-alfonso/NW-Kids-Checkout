KIDS_CHECKIN_DB_FILE := database/kids-checkin.db

BIN_NAME := kids-checkin
BIN_PATH := ./bin/$(BIN_NAME)

ASSET_BUILD ?= 0
ASSET_SCRIPT := go run ./cmd/assets

# Go's -p (packages) and -parallel (tests within a package) both default to
# GOMAXPROCS. Pass them explicitly so a caller's GOFLAGS cannot serialize the
# gate, and so the parallelism is visible next to the target. CPUS is recursive
# so `make help` never forks a shell to count cores it does not use.
# Tests open isolated in-memory databases, so packages no longer share state.
CPUS ?= $(shell nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)
GO_TEST_PACKAGES ?= $(CPUS)
GO_TEST_PARALLEL ?= $(CPUS)

# help must be first so that it is the default.
.PHONY: help
help:
	@grep -vE '^(\.PHONY|.*:=)' Makefile | grep '^[^#[:space:]].*:' | cut -d: -f1

.PHONY: db-reset
# Drops and recreates an empty database with the current schema. For a
# development database with the Planning Center reference topology use
# `make db-init` instead.
#
# The mkdir matters: database/ is gitignored and absent on a fresh clone.
db-reset:
	mkdir -p $(dir $(KIDS_CHECKIN_DB_FILE)) && \
	rm -f $(KIDS_CHECKIN_DB_FILE) && \
	touch $(KIDS_CHECKIN_DB_FILE) && \
	set -e; sqlite3 $(KIDS_CHECKIN_DB_FILE) < db/structure.sql && \
	latest=$$(ls db/migrations/*.up.sqlite | sort | tail -1 | xargs basename | cut -d_ -f1) && \
	sqlite3 $(KIDS_CHECKIN_DB_FILE) "CREATE TABLE IF NOT EXISTS schema_migrations (version uint64, dirty bool); \
		CREATE UNIQUE INDEX IF NOT EXISTS version_unique ON schema_migrations (version); \
		INSERT INTO schema_migrations (version, dirty) VALUES ($$latest, 0);"

.PHONY: db-migrate
# The snapshot dumps raw sqlite_master text (not .schema) so db/structure.sql
# is byte-identical regardless of the sqlite3 CLI version.
#
# The mkdir matters (see db-reset): database/ is gitignored and absent on a
# fresh clone.
db-migrate:
	@mkdir -p $(dir $(KIDS_CHECKIN_DB_FILE)) && \
	tmpdb=$$(mktemp) && \
	sqlite3 $$tmpdb < db/pragmas.sqlite && \
	migrate -source file://db/migrations -database "sqlite3://$$tmpdb" up && \
	sqlite3 -batch -noheader -init /dev/null $$tmpdb "SELECT sql || ';' FROM sqlite_master WHERE type IN ('table','index') AND name NOT IN ('schema_migrations','sqlite_sequence','version_unique') AND sql IS NOT NULL;" > db/structure.sql && \
	rm -f $$tmpdb && \
	migrate -source file://db/migrations -database "sqlite3://$(KIDS_CHECKIN_DB_FILE)" up

# usage: make db-new-migration NAME=<migration name>
.PHONY: db-new-migration
db-new-migration:
	@if [ -z "$(NAME)" ]; then \
		echo "ERROR: You must provide a migration name using NAME=."; \
		exit 1; \
	fi
	@echo "Creating new migration: $(NAME)..."
	migrate create -ext sqlite -dir db/migrations $(NAME)

.PHONY: build
build:
	mkdir -pv bin && \
	if [ "$(ASSET_BUILD)" = "1" ]; then go tool godotenv $(ASSET_SCRIPT); fi && \
	go tool godotenv go build -o $(BIN_PATH) main.go

.PHONY: assets
assets:
	go tool godotenv $(ASSET_SCRIPT)

.PHONY: web
web: build
	mkdir -p $(dir $(KIDS_CHECKIN_DB_FILE)) && \
	go tool godotenv $(BIN_PATH) apiserver

.PHONY: web-lr
# All air configuration lives in .air.toml.
web-lr:
	mkdir -p $(dir $(KIDS_CHECKIN_DB_FILE)) && \
	go tool air

.PHONY: checkout-fetcher
checkout-fetcher: build
	mkdir -p $(dir $(KIDS_CHECKIN_DB_FILE)) && \
	go tool godotenv $(BIN_PATH) checkout-fetcher --use-check-windows --service

.PHONY: lint
# Runs the checked-in .golangci.yml. Install once with:
#   go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.15.0
lint:
	golangci-lint run
	golangci-lint run --build-tags dev

.PHONY: lint-js
# Runs oxlint (configuration in .oxlintrc.json) over the frontend and
# test-support JavaScript.
lint-js:
	npm run lint

.PHONY: typecheck
# Type-checks the shared frontend JavaScript against the checked-in
# tsconfig.json (JavaScript with JSDoc, no emit).
typecheck:
	npm run typecheck

.PHONY: test
# Both tag sets are run. The dev-tagged packages hold every test for the
# dev-only db-init command; without -tags dev those packages are skipped
# entirely, which is how a few hundred lines of dbinit tests went unrun.
test:
	go tool godotenv go test -p $(GO_TEST_PACKAGES) -parallel $(GO_TEST_PARALLEL) ./...
	go tool godotenv go test -p $(GO_TEST_PACKAGES) -parallel $(GO_TEST_PARALLEL) -tags dev ./...
	npm test

.PHONY: test-conformance
# Browser-level contract for the checkouts page. Runs against the current
# implementation by default; set CHECKOUTS_PAGE_NEXT to run the same spec
# against a replacement page during migration. Requires Chromium:
#   npx playwright install chromium
test-conformance:
	npm run test:conformance

.PHONY: db-init
# Builds a development database: schema, migration stamp, and the Planning
# Center reference topology. The db-init command only exists under the `dev`
# build tag and refuses to run unless ENVIRONMENT=dev, so the tag is applied
# here rather than left to the caller to remember.
#
# This replaces the old `make db-seed`, which shelled out to a checked-in bash
# script (bin/db-seed) and a committed sqlite fixture (seed/seed.db). The
# topology now lives in internal/cmd/dbinit/fixture.json and is applied through
# parameterized statements, so it can no longer drift from the schema.
#
# Use `make random-data` afterwards for per-visit check-in data.
#
# ENVIRONMENT=dev is set here so this target does not depend on .env having
# been filled in with the right value: the command refuses to run without it,
# and db-init should not be the thing that breaks when ENVIRONMENT was edited,
# emptied, or dropped. This does NOT make the target work without a .env file --
# the godotenv below exits non-zero when .env is absent, so the README's
# `cp .env.example .env` is still step one.
#
# --force is opt-in via `make db-init FORCE=1` so that rebuilding an existing
# database is possible without hand-typing the go run invocation. Only 1/true/yes
# count (case-sensitive; TRUE/True/YES take the safe non-force path) --
# `FORCE=0` must not rebuild.
db-init:
	mkdir -p $(dir $(KIDS_CHECKIN_DB_FILE)) && \
	ENVIRONMENT=dev go tool godotenv go run -tags dev . db-init \
		--db-file $(KIDS_CHECKIN_DB_FILE) $(if $(filter 1 true yes,$(FORCE)),--force,)

# Old entry point removed in favor of db-init. Fail loudly rather than
# "No rule to make target" so runbooks referencing the old name learn the new one.
.PHONY: db-seed
db-seed:
	$(error `make db-seed` was replaced by `make db-init` (schema + reference topology from fixture.json); run `make db-init` instead)

.PHONY: random-data
# The mkdir matters (see db-reset): sqlite creates a missing file but never a
# missing directory.
random-data:
	mkdir -p $(dir $(KIDS_CHECKIN_DB_FILE)) && \
	go tool godotenv go run ./cmd/randomdata --db-file $(KIDS_CHECKIN_DB_FILE)
