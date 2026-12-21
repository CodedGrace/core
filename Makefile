.PHONY: test-integration test-integration-down help

## test-integration: Start Redis + mock RPC, run integration tests, then tear down.
##   Requires Docker and docker compose v2.
##   Usage: make test-integration
test-integration:
	docker compose --profile integration up -d --wait
	REDIS_URL=redis://localhost:6379 \
	  RPC_MOCK_URL=http://localhost:1080 \
	  RUN_INTEGRATION=true \
	  yarn test --reporter=verbose --testPathPattern='integration' || \
	  (docker compose --profile integration down && exit 1)
	docker compose --profile integration down

## test-integration-down: Stop and remove integration service containers.
test-integration-down:
	docker compose --profile integration down

help:
	@grep -E '^##' Makefile | sed 's/^## //'
