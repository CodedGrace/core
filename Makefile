# Makefile for sorokit-core
#
# Targets
#   make test-integration   Bring up Redis + mock RPC, run integration tests,
#                           then tear down services (#454).
#   make integration-up     Start services only (useful for iterating locally).
#   make integration-down   Stop and remove service containers.

COMPOSE_FILE := docker-compose.integration.yml
COMPOSE      := docker compose -f $(COMPOSE_FILE)

# ── Integration test profile (#454) ──────────────────────────────────────────

.PHONY: integration-up
integration-up:
	$(COMPOSE) up -d
	@echo "Waiting for services to become healthy..."
	$(COMPOSE) wait redis mock-rpc 2>/dev/null || \
		(sleep 10 && echo "Services should be ready now.")

.PHONY: integration-down
integration-down:
	$(COMPOSE) down --remove-orphans

.PHONY: test-integration
test-integration: integration-up
	@echo "Running Redis + mock RPC integration tests..."
	RUN_INTEGRATION=1 npm run test:integration; \
	EXIT_CODE=$$?; \
	$(COMPOSE) down --remove-orphans; \
	exit $$EXIT_CODE

# ── Convenience wrappers for existing npm scripts ─────────────────────────────

.PHONY: test
test:
	npm run test

.PHONY: build
build:
	npm run build

.PHONY: lint
lint:
	npm run lint

.PHONY: typecheck
typecheck:
	npm run typecheck
