/**
 * Vitest configuration for the Redis + mock RPC integration profile (#454).
 *
 * Runs only tests/integration/redis-rpc.test.ts.
 * Services must be up before running (docker-compose.integration.yml or CI
 * service containers).  Set RUN_INTEGRATION=1 to skip the guard inside the
 * test file.
 *
 * Usage:
 *   RUN_INTEGRATION=1 npm run test:integration
 *   make test-integration
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // Run serially — the tests share a Redis DB and care about order within
    // each describe block; parallelism would create flaky key collisions.
    threads: false,
    // Integration tests hit real (containerised) services over loopback, so
    // they need a generous timeout.
    testTimeout: 30_000,
    include: ["tests/integration/redis-rpc.test.ts"],
    // No coverage gate for the integration profile — coverage is measured
    // separately by the main vitest run (vitest.config.ts).
    coverage: { enabled: false },
  },
});
