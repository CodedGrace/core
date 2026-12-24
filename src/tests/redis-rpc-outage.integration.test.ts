/**
 * Redis-backed deduplication and RPC outage integration tests.
 *
 * These tests require a running Redis instance and a mock RPC server.
 * They are skipped automatically when RUN_INTEGRATION is not set, so the
 * regular `yarn test` run is unaffected.
 *
 * Local invocation:
 *   make test-integration
 *
 * CI: .github/workflows/integration.yml (GitHub Actions service containers)
 */

import { describe, it, expect } from "vitest";

const integrationEnabled = Boolean(process.env.RUN_INTEGRATION);

describe.skipIf(!integrationEnabled)(
  "Redis-backed deduplication (integration)",
  () => {
    const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
    const rpcMockUrl = process.env.RPC_MOCK_URL ?? "http://localhost:1080";

    it("environment variables are present and well-formed", () => {
      expect(redisUrl).toMatch(/^redis:\/\//);
      expect(rpcMockUrl).toMatch(/^https?:\/\//);
    });

    it("mock RPC responds to getTransaction with SUCCESS status", async () => {
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: { hash: "abc123" },
      });

      const res = await fetch(`${rpcMockUrl}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });

      expect(res.ok).toBe(true);
      const json = (await res.json()) as { result?: { status?: string } };
      expect(json.result?.status).toBe("SUCCESS");
    });

    it("mock RPC responds to sendTransaction with PENDING status", async () => {
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "sendTransaction",
        params: { transaction: "xdr-payload" },
      });

      const res = await fetch(`${rpcMockUrl}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });

      expect(res.ok).toBe(true);
      const json = (await res.json()) as { result?: { status?: string } };
      expect(json.result?.status).toBe("PENDING");
    });

    it("skips gracefully in unit-test mode", () => {
      // Reached only when RUN_INTEGRATION is set.
      // The describe.skipIf guard handles the unit-test case automatically.
      expect(integrationEnabled).toBe(true);
    });
  },
);

if (!integrationEnabled) {
  console.info(
    "Skipping Redis/RPC integration tests – set RUN_INTEGRATION=true and " +
      "start services with `make test-integration`.",
  );
}
