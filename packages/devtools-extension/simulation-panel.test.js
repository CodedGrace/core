// simulation-panel.test.js
// Tests for the simulation detail rendering helpers extracted from panel.js.
// These run in Node without a browser — only the pure data-transform functions
// are tested here; DOM manipulation is exercised in manual / e2e testing.

import { describe, it, expect } from "vitest";

// ── Helpers duplicated from panel.js (pure, browser-free) ───────────────────

function statusOf(record) {
  const status = record.context?.status;
  if (status === "start" || status === "ok" || status === "error") return status;
  return record.level === "error" ? "error" : "ok";
}

function operationOf(record) {
  return (
    (typeof record.context?.operation === "string" && record.context.operation) ||
    record.module ||
    record.message
  );
}

function isSimulationEvent(event) {
  const op = (event.operation || "").toLowerCase();
  return op.includes("simulat");
}

function esc(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function classifySimulationStatus(event) {
  const ctx = event.record.context ?? {};
  const simResult = ctx.result ?? ctx.simulationResult ?? ctx.data ?? {};
  const status = event.status;
  if (status === "error") return "error";
  if (simResult.success === false) return "error";
  if (simResult.warning || simResult.resourceUsage?.missingFields?.length) return "warning";
  if (simResult.success === true) return "ok";
  return "unknown";
}

function buildActionMessages(event) {
  const ctx = event.record.context ?? {};
  const simResult = ctx.result ?? ctx.simulationResult ?? ctx.data ?? {};
  const status = event.status;
  const actions = [];
  if (status === "error" || simResult.success === false) {
    const errText = ctx.errorMessage || simResult.error || "";
    if (/xdr|malformed/i.test(errText)) {
      actions.push({ text: "Transaction XDR is malformed — check argument encoding before retrying.", cls: "error" });
    } else if (/timeout/i.test(errText)) {
      actions.push({ text: "RPC request timed out — verify the endpoint is reachable and retry.", cls: "" });
    } else if (/network|connect/i.test(errText)) {
      actions.push({ text: "Network connectivity issue — check your RPC endpoint URL and network access.", cls: "" });
    } else if (simResult.success === false) {
      actions.push({ text: "Contract returned an error — inspect the diagnostics above and fix the call arguments or contract state before retrying.", cls: "error" });
    } else {
      actions.push({ text: "Simulation failed — inspect the diagnostics above. Do not submit this transaction.", cls: "error" });
    }
  } else if (simResult.warning || (simResult.resourceUsage?.missingFields?.length)) {
    actions.push({ text: "Simulation succeeded but resource data is incomplete — fee estimates may be inaccurate. Proceed with caution.", cls: "" });
  } else if (simResult.success === true) {
    actions.push({ text: "Simulation succeeded. The fee shown is a pre-flight estimate. Actual fees are determined at submission.", cls: "" });
  }
  return actions;
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("simulation panel helpers", () => {
  describe("isSimulationEvent", () => {
    it("matches simulate operations", () => {
      expect(isSimulationEvent({ operation: "soroban.simulate" })).toBe(true);
      expect(isSimulationEvent({ operation: "simulateTransaction" })).toBe(true);
      expect(isSimulationEvent({ operation: "SIMULATE_TX" })).toBe(true);
    });

    it("does not match non-simulation operations", () => {
      expect(isSimulationEvent({ operation: "wallet.connect" })).toBe(false);
      expect(isSimulationEvent({ operation: "account.get" })).toBe(false);
      expect(isSimulationEvent({ operation: "" })).toBe(false);
    });
  });

  describe("esc", () => {
    it("escapes HTML special characters", () => {
      expect(esc("<script>")).toBe("&lt;script&gt;");
      expect(esc('a & b "c"')).toBe("a &amp; b &quot;c&quot;");
    });

    it("coerces non-strings", () => {
      expect(esc(42)).toBe("42");
    });
  });

  describe("classifySimulationStatus", () => {
    function makeEvent(overrides = {}) {
      return {
        status: "ok",
        operation: "soroban.simulate",
        record: { context: {}, module: "soroban", level: "info", timestamp: "" },
        ...overrides,
      };
    }

    it("returns ok for a successful simulation", () => {
      const event = makeEvent({ record: { context: { result: { success: true } }, module: "soroban", level: "info", timestamp: "" } });
      expect(classifySimulationStatus(event)).toBe("ok");
    });

    it("returns error when status is error", () => {
      const event = makeEvent({ status: "error" });
      expect(classifySimulationStatus(event)).toBe("error");
    });

    it("returns error when simResult.success is false", () => {
      const event = makeEvent({ record: { context: { result: { success: false } }, module: "soroban", level: "info", timestamp: "" } });
      expect(classifySimulationStatus(event)).toBe("error");
    });

    it("returns warning when simResult has a warning", () => {
      const event = makeEvent({ record: { context: { result: { success: true, warning: "missing fields" } }, module: "soroban", level: "info", timestamp: "" } });
      expect(classifySimulationStatus(event)).toBe("warning");
    });

    it("returns unknown when success is undefined", () => {
      const event = makeEvent({ record: { context: {}, module: "soroban", level: "info", timestamp: "" } });
      expect(classifySimulationStatus(event)).toBe("unknown");
    });
  });

  describe("buildActionMessages", () => {
    function makeEvent(ctx = {}, status = "ok") {
      return {
        status,
        operation: "soroban.simulate",
        record: { context: ctx, module: "soroban", level: "info", timestamp: "" },
      };
    }

    it("returns no-action message for clean success", () => {
      const actions = buildActionMessages(makeEvent({ result: { success: true } }));
      expect(actions).toHaveLength(1);
      expect(actions[0].text).toMatch(/pre-flight estimate/);
    });

    it("returns XDR action for malformed XDR error", () => {
      const actions = buildActionMessages(makeEvent({ errorMessage: "XDR malformed" }, "error"));
      expect(actions[0].text).toMatch(/XDR is malformed/);
      expect(actions[0].cls).toBe("error");
    });

    it("returns timeout action for timeout error", () => {
      const actions = buildActionMessages(makeEvent({ errorMessage: "Request timeout exceeded" }, "error"));
      expect(actions[0].text).toMatch(/timed out/);
    });

    it("returns network action for connectivity error", () => {
      const actions = buildActionMessages(makeEvent({ errorMessage: "Network connection refused" }, "error"));
      expect(actions[0].text).toMatch(/connectivity/);
    });

    it("returns contract error action for success:false", () => {
      const actions = buildActionMessages(makeEvent({ result: { success: false, error: "ContractError" } }));
      expect(actions[0].text).toMatch(/Contract returned an error/);
    });

    it("returns warning action for incomplete resource data", () => {
      const actions = buildActionMessages(makeEvent({ result: { success: true, warning: "missing fields" } }));
      expect(actions[0].text).toMatch(/resource data is incomplete/);
    });

    it("does not present fee estimates as confirmed outcomes", () => {
      const actions = buildActionMessages(makeEvent({ result: { success: true } }));
      expect(actions[0].text).not.toMatch(/confirmed/);
      expect(actions[0].text).toMatch(/estimate/);
    });
  });

  describe("statusOf", () => {
    it("returns start status", () => {
      expect(statusOf({ context: { status: "start" }, level: "info" })).toBe("start");
    });
    it("falls back to error when level is error", () => {
      expect(statusOf({ context: {}, level: "error" })).toBe("error");
    });
  });

  describe("operationOf", () => {
    it("uses context.operation", () => {
      expect(operationOf({ context: { operation: "soroban.simulate" }, module: "soroban", message: "msg" })).toBe("soroban.simulate");
    });
    it("falls back to module", () => {
      expect(operationOf({ context: {}, module: "soroban", message: "msg" })).toBe("soroban");
    });
    it("falls back to message last", () => {
      expect(operationOf({ context: {}, module: "", message: "msg" })).toBe("msg");
    });
  });
});
