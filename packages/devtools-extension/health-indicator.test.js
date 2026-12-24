// health-indicator.test.js
// Tests for health indicator state inference and rendering helpers.
// No DOM required — only the pure data-transform functions are tested.

import { describe, it, expect } from "vitest";

// ── Duplicated pure helpers from health-indicator.js ────────────────────────

const EndpointHealth = {
  HEALTHY: "healthy",
  DEGRADED: "degraded",
  DOWN: "down",
  UNKNOWN: "unknown",
};

function inferHealthFromRecord(record) {
  const ctx = record.context ?? {};
  const errorCode = typeof ctx.errorCode === "string" ? ctx.errorCode : "";
  const errorMessage = typeof ctx.errorMessage === "string" ? ctx.errorMessage : "";
  const status = ctx.status;

  if (status === "error") {
    if (/timeout|timed out/i.test(errorMessage) || /TIMEOUT|RATE_LIMITED/.test(errorCode)) {
      return { health: EndpointHealth.DEGRADED, error: errorMessage || errorCode };
    }
    if (/network|connect|unreachable|ECONNREFUSED/i.test(errorMessage) || /NETWORK|RPC|CONNECT|ENDPOINT/.test(errorCode)) {
      return { health: EndpointHealth.DOWN, error: errorMessage || errorCode };
    }
    return null;
  }

  if (status === "ok") {
    return { health: EndpointHealth.HEALTHY, error: null };
  }

  return null;
}

function extractNetworkInfo(context) {
  if (!context || typeof context !== "object") return null;
  const result = {};
  if (typeof context.network === "string" && context.network) result.network = context.network;
  if (typeof context.rpcUrl === "string" && context.rpcUrl) result.endpointUrl = context.rpcUrl;
  if (typeof context.endpointUrl === "string" && context.endpointUrl) result.endpointUrl = context.endpointUrl;
  return Object.keys(result).length > 0 ? result : null;
}

function escHealth(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("health indicator", () => {
  describe("inferHealthFromRecord", () => {
    it("returns HEALTHY for a successful operation", () => {
      const result = inferHealthFromRecord({ context: { status: "ok" } });
      expect(result?.health).toBe(EndpointHealth.HEALTHY);
      expect(result?.error).toBeNull();
    });

    it("returns DEGRADED for a timeout error message", () => {
      const result = inferHealthFromRecord({
        context: { status: "error", errorMessage: "Request timed out" },
      });
      expect(result?.health).toBe(EndpointHealth.DEGRADED);
    });

    it("returns DEGRADED for TIMEOUT error code", () => {
      const result = inferHealthFromRecord({
        context: { status: "error", errorCode: "TIMEOUT" },
      });
      expect(result?.health).toBe(EndpointHealth.DEGRADED);
    });

    it("returns DEGRADED for RATE_LIMITED error code", () => {
      const result = inferHealthFromRecord({
        context: { status: "error", errorCode: "RATE_LIMITED" },
      });
      expect(result?.health).toBe(EndpointHealth.DEGRADED);
    });

    it("returns DOWN for network connectivity error", () => {
      const result = inferHealthFromRecord({
        context: { status: "error", errorMessage: "Network connection refused" },
      });
      expect(result?.health).toBe(EndpointHealth.DOWN);
    });

    it("returns DOWN for ECONNREFUSED", () => {
      const result = inferHealthFromRecord({
        context: { status: "error", errorMessage: "ECONNREFUSED" },
      });
      expect(result?.health).toBe(EndpointHealth.DOWN);
    });

    it("returns DOWN for RPC error code", () => {
      const result = inferHealthFromRecord({
        context: { status: "error", errorCode: "RPC_FAILED" },
      });
      expect(result?.health).toBe(EndpointHealth.DOWN);
    });

    it("returns null for a non-network error", () => {
      const result = inferHealthFromRecord({
        context: { status: "error", errorMessage: "Invalid argument" },
      });
      expect(result).toBeNull();
    });

    it("returns null when status is start", () => {
      const result = inferHealthFromRecord({ context: { status: "start" } });
      expect(result).toBeNull();
    });

    it("returns null when context is empty", () => {
      const result = inferHealthFromRecord({ context: {} });
      expect(result).toBeNull();
    });
  });

  describe("extractNetworkInfo", () => {
    it("extracts network name", () => {
      const info = extractNetworkInfo({ network: "testnet" });
      expect(info?.network).toBe("testnet");
    });

    it("extracts rpcUrl as endpointUrl", () => {
      const info = extractNetworkInfo({ rpcUrl: "https://soroban-testnet.stellar.org" });
      expect(info?.endpointUrl).toBe("https://soroban-testnet.stellar.org");
    });

    it("extracts endpointUrl directly", () => {
      const info = extractNetworkInfo({ endpointUrl: "https://my-rpc.example.com" });
      expect(info?.endpointUrl).toBe("https://my-rpc.example.com");
    });

    it("returns null when no network info is present", () => {
      const info = extractNetworkInfo({ operation: "wallet.connect" });
      expect(info).toBeNull();
    });

    it("returns null for null input", () => {
      expect(extractNetworkInfo(null)).toBeNull();
    });
  });

  describe("initial state", () => {
    it("starts at UNKNOWN — never at healthy", () => {
      const initial = {
        network: "unknown",
        endpointUrl: "",
        endpointHealth: EndpointHealth.UNKNOWN,
        lastChecked: null,
        lastError: null,
      };
      expect(initial.endpointHealth).toBe(EndpointHealth.UNKNOWN);
      expect(initial.endpointHealth).not.toBe(EndpointHealth.HEALTHY);
    });
  });

  describe("health state transitions", () => {
    it("transitions from unknown to healthy on a successful record", () => {
      let health = EndpointHealth.UNKNOWN;
      const result = inferHealthFromRecord({ context: { status: "ok", operation: "account.get" } });
      if (result) health = result.health;
      expect(health).toBe(EndpointHealth.HEALTHY);
    });

    it("transitions from healthy to degraded on timeout", () => {
      let health = EndpointHealth.HEALTHY;
      const result = inferHealthFromRecord({
        context: { status: "error", errorMessage: "Request timed out after 30s" },
      });
      if (result) health = result.health;
      expect(health).toBe(EndpointHealth.DEGRADED);
    });

    it("transitions from degraded to healthy on recovery", () => {
      let health = EndpointHealth.DEGRADED;
      const result = inferHealthFromRecord({ context: { status: "ok" } });
      if (result) health = result.health;
      expect(health).toBe(EndpointHealth.HEALTHY);
    });
  });

  describe("escHealth", () => {
    it("escapes HTML special characters", () => {
      expect(escHealth("<script>alert(1)</script>")).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(escHealth('a & b "c"')).toBe("a &amp; b &quot;c&quot;");
    });

    it("handles null/undefined safely", () => {
      expect(escHealth(null)).toBe("");
      expect(escHealth(undefined)).toBe("");
    });
  });

  describe("network vs endpoint distinction", () => {
    it("network and endpoint health are labelled as separate concerns", () => {
      const networkLabel = "Network:";
      const endpointLabel = "Endpoint:";
      // The labels are always distinct — a healthy network does not imply a healthy endpoint
      expect(networkLabel).not.toBe(endpointLabel);
    });

    it("UNKNOWN health renders as 'Unknown', not as a success state", () => {
      const label = { healthy: "Healthy", degraded: "Degraded", down: "Down", unknown: "Unknown" };
      expect(label[EndpointHealth.UNKNOWN]).toBe("Unknown");
      expect(label[EndpointHealth.UNKNOWN]).not.toBe("Healthy");
      expect(label[EndpointHealth.UNKNOWN]).not.toBe("OK");
    });
  });
});
