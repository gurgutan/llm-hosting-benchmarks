LIVE_SMOKE_BASE_URL ?= http://127.0.0.1:8080
COMPOSE := docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml

.DEFAULT_GOAL := help

ifneq ($(filter version,$(MAKECMDGOALS)),)
VERSION_PART := $(word 2,$(MAKECMDGOALS))
ifneq ($(MAKECMDGOALS),version $(VERSION_PART))
$(error Usage: make version patch|minor|major)
endif
ifeq ($(filter $(VERSION_PART),patch minor major),)
$(error Usage: make version patch|minor|major)
endif
.PHONY: $(VERSION_PART)
$(VERSION_PART): version

endif

.PHONY: backend-check backend-dev check down frontend-check frontend-dev frontend-e2e frontend-install help live-smoke openapi up version

help:
	@printf '%s\n' 'make backend-check    Run Python quality checks'
	@printf '%s\n' 'make backend-dev      Run Django + Lamb ASGI on port 8000'
	@printf '%s\n' 'make frontend-install Install locked frontend dependencies'
	@printf '%s\n' 'make frontend-check   Run TypeScript and frontend tests'
	@printf '%s\n' 'make frontend-e2e     Run browser acceptance tests'
	@printf '%s\n' 'make frontend-dev     Run Vite on port 5173'
	@printf '%s\n' 'make openapi          Refresh frontend types from the documented OpenAPI artifact'
	@printf '%s\n' 'make live-smoke       Check aggregate-only metrics through local API'
	@printf '%s\n' 'make up               Build and run the POC on port 8080'
	@printf '%s\n' 'make down             Stop the POC containers'
	@printf '%s\n' 'make check            Run all available checks'
	@printf '%s\n' 'make version patch    Bump version, sync lock/OpenAPI, commit and tag'

version:
	bump-my-version bump --dry-run --verbose $(VERSION_PART)
	bump-my-version bump $(VERSION_PART)

backend-check:
	UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend ruff check .
	UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend ty check
	UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend pytest

backend-dev:
	UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend uvicorn vui.asgi:application --reload --host 127.0.0.1 --port 8000

frontend-install:
	npm --prefix frontend ci

frontend-check:
	npm --prefix frontend run check

frontend-dev:
	npm --prefix frontend run dev

frontend-e2e:
	npm --prefix frontend run test:e2e

openapi:
	npm --prefix frontend run generate:api

live-smoke:
	VUI_LIVE_TEST_URL=$(LIVE_SMOKE_BASE_URL) UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend pytest tests/integration/test_live_api.py -q -rs

up:
	$(COMPOSE) up --build -d

down:
	$(COMPOSE) down

check: backend-check frontend-check
