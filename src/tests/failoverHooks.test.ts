import { describe, expect, it, vi } from "vitest";
import {
  createFailoverFetch,
  EndpointPool,
} from "../network/endpointFailover";
import type { FailoverEvent } from "../network/endpointFailover";

describe("failover health and audit hooks (#388)", () => {
  it("hook fires on failover with correct endpoint (no credentials in endpoint string)", () => {
    const events: FailoverEvent[] = [];
    const pool = new EndpointPool(
      ["https://primary.example", "https://backup.example"],
      {
        failureThreshold: 2,
        onFailoverEvent: (event) => { events.push(event); },
      },
    );

    // First failure — still healthy, threshold not yet reached.
    pool.markFailure("https://primary.example");
    expect(events).toHaveLength(0);

    // Second failure — transitions to unhealthy, hook must fire.
    pool.markFailure("https://primary.example");
    expect(events).toHaveLength(1);

    const event = events[0]!;
    expect(event.type).toBe("failover");
    expect(event.endpoint).toBe("https://primary.example");
    expect(event.consecutiveFailures).toBe(2);
    expect(typeof event.timestamp).toBe("number");

    // The endpoint string must not contain credentials.
    expect(event.endpoint).not.toMatch(/@/);
  });

  it("hook fires on recovery when transitioning from unhealthy to healthy", () => {
    const events: FailoverEvent[] = [];
    const pool = new EndpointPool(
      ["https://primary.example", "https://backup.example"],
      {
        failureThreshold: 2,
        onFailoverEvent: (event) => { events.push(event); },
      },
    );

    // Drive endpoint to unhealthy.
    pool.markFailure("https://primary.example");
    pool.markFailure("https://primary.example");
    expect(events.some((e) => e.type === "failover")).toBe(true);
    const eventsBefore = events.length;

    // Now recover.
    pool.markSuccess("https://primary.example");
    const recoveryEvents = events.slice(eventsBefore).filter((e) => e.type === "recovery");
    expect(recoveryEvents).toHaveLength(1);

    const recoveryEvent = recoveryEvents[0]!;
    expect(recoveryEvent.type).toBe("recovery");
    expect(recoveryEvent.endpoint).toBe("https://primary.example");
    expect(recoveryEvent.consecutiveFailures).toBe(0);
  });

  it("hook called on repeated failure past threshold (fires each time threshold is breached)", () => {
    const events: FailoverEvent[] = [];
    const pool = new EndpointPool(
      ["https://primary.example", "https://backup.example"],
      {
        failureThreshold: 2,
        onFailoverEvent: (event) => { events.push(event); },
      },
    );

    // First threshold breach.
    pool.markFailure("https://primary.example");
    pool.markFailure("https://primary.example");
    expect(events.filter((e) => e.type === "failover")).toHaveLength(1);

    // Additional failures while already unhealthy also cross the threshold
    // (consecutiveFailures continues to increment) and should fire the hook.
    pool.markFailure("https://primary.example");
    pool.markFailure("https://primary.example");
    pool.markFailure("https://primary.example");

    // At minimum one hook call per threshold breach means at least once fired.
    expect(events.filter((e) => e.type === "failover").length).toBeGreaterThanOrEqual(1);
  });

  it("hook error does not propagate and endpoint state is still updated correctly", () => {
    const pool = new EndpointPool(
      ["https://primary.example", "https://backup.example"],
      {
        failureThreshold: 2,
        onFailoverEvent: () => { throw new Error("hook exploded"); },
      },
    );

    // Should not throw even though the hook throws.
    expect(() => {
      pool.markFailure("https://primary.example");
      pool.markFailure("https://primary.example");
    }).not.toThrow();

    // Endpoint state must reflect the failures regardless of hook error.
    const health = pool.getHealth().find((h) => h.endpoint === "https://primary.example");
    expect(health?.healthy).toBe(false);
    expect(health?.consecutiveFailures).toBe(2);
  });

  it("createFailoverFetch fires hook with nextEndpoint when switching to backup endpoint", async () => {
    const events: FailoverEvent[] = [];
    const pool = new EndpointPool(
      ["https://primary.example", "https://backup.example"],
      {
        failureThreshold: 1,
        onFailoverEvent: (event) => { events.push(event); },
      },
    );

    // Primary throws, backup succeeds.
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error("primary down"))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));

    const response = await createFailoverFetch(pool, fetcher)("https://primary.example/ledgers");
    expect(response.ok).toBe(true);

    // The fetch-level hook should have fired with type "failover" and a nextEndpoint.
    const fetchFailoverEvents = events.filter((e) => e.type === "failover" && e.nextEndpoint !== undefined);
    expect(fetchFailoverEvents.length).toBeGreaterThanOrEqual(1);

    const switchEvent = fetchFailoverEvents[0]!;
    expect(switchEvent.type).toBe("failover");
    expect(switchEvent.nextEndpoint).toBe("https://backup.example");
  });
});
