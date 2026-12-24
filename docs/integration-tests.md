# Integration Tests

Integration tests exercise Redis-backed deduplication and RPC outage paths
against real service containers. The regular `yarn test` run skips them
automatically; they activate only when `RUN_INTEGRATION=true` is set.

## Running locally

Requires Docker and Docker Compose v2.

```bash
make test-integration
```

This command:

1. Starts Redis (`redis:7-alpine`) and a MockServer RPC sidecar via the
   `integration` Docker Compose profile and waits for health checks.
2. Runs only tests whose paths include `integration`.
3. Tears down the containers when the run finishes (pass or fail).

To leave the containers running for iterative development:

```bash
docker compose --profile integration up -d --wait
REDIS_URL=redis://localhost:6379 RPC_MOCK_URL=http://localhost:1080 \
  RUN_INTEGRATION=true yarn test --testPathPattern='integration'

# When finished:
make test-integration-down
```

## CI

The `.github/workflows/integration.yml` workflow runs automatically on every
push and pull request to `main` or `develop` using GitHub Actions service
containers. No Docker socket or compose file is needed in CI.

## Skipping

Any environment without `RUN_INTEGRATION=true` skips the suite and prints:

```
Skipping Redis/RPC integration tests – set RUN_INTEGRATION=true and start services with `make test-integration`.
```

## Mock RPC expectations

Recorded responses live in `tests/fixtures/mock-rpc-expectations.json`.
Add new method stubs there and reload MockServer (or restart the profile) to
pick them up without restarting the entire test run.
