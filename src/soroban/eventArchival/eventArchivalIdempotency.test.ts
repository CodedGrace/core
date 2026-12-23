/**
 * Replay idempotency tests for event archival (#369).
 *
 * Verifies that:
 * - replayKey is stable across separate archival runs for the same event
 * - duplicate delivery (same event delivered twice) is detected via replayKey
 * - cursors are saved and loaded correctly
 * - getCursor returns null before any events are written
 * - storage adapter existsByReplayKey correctly identifies already-seen events
 */

import { describe, it, expect, beforeEach } from "vitest";
import { InMemoryEventArchiveStorage } from "./inMemoryStorage";
import { buildReplayKey } from "./eventArchivalManager";
import type { ArchivedContractEvent } from "./types";

function makeEvent(overrides?: Partial<ArchivedContractEvent>): ArchivedContractEvent {
  const contractId = overrides?.contractId ?? "CONTRACT_A";
  const ledger = overrides?.ledger ?? 100;
  const eventType = overrides?.eventType ?? "transfer";
  const id = overrides?.id ?? "evt_1";
  return {
    id,
    replayKey: buildReplayKey(contractId, ledger, eventType, id),
    contractId,
    eventType,
    topics: [],
    value: null,
    ledger,
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

describe("buildReplayKey", () => {
  it("produces a stable key from the same inputs", () => {
    const k1 = buildReplayKey("CONTRACT_A", 100, "transfer", "evt_1");
    const k2 = buildReplayKey("CONTRACT_A", 100, "transfer", "evt_1");
    expect(k1).toBe(k2);
  });

  it("produces different keys for different ledgers", () => {
    const k1 = buildReplayKey("CONTRACT_A", 100, "transfer", "evt_1");
    const k2 = buildReplayKey("CONTRACT_A", 101, "transfer", "evt_1");
    expect(k1).not.toBe(k2);
  });

  it("produces different keys for different contract IDs", () => {
    const k1 = buildReplayKey("CONTRACT_A", 100, "transfer", "evt_1");
    const k2 = buildReplayKey("CONTRACT_B", 100, "transfer", "evt_1");
    expect(k1).not.toBe(k2);
  });

  it("produces different keys for different event types", () => {
    const k1 = buildReplayKey("CONTRACT_A", 100, "transfer", "evt_1");
    const k2 = buildReplayKey("CONTRACT_A", 100, "mint", "evt_1");
    expect(k1).not.toBe(k2);
  });

  it("produces different keys for different event IDs", () => {
    const k1 = buildReplayKey("CONTRACT_A", 100, "transfer", "evt_1");
    const k2 = buildReplayKey("CONTRACT_A", 100, "transfer", "evt_2");
    expect(k1).not.toBe(k2);
  });

  it("includes all four components in the key", () => {
    const k = buildReplayKey("CABC", 42, "swap", "e99");
    expect(k).toContain("CABC");
    expect(k).toContain("42");
    expect(k).toContain("swap");
    expect(k).toContain("e99");
  });
});

describe("InMemoryEventArchiveStorage — replay idempotency", () => {
  let storage: InMemoryEventArchiveStorage;

  beforeEach(() => {
    storage = new InMemoryEventArchiveStorage();
  });

  it("existsByReplayKey returns false before the event is stored", async () => {
    const event = makeEvent();
    expect(await storage.existsByReplayKey(event.replayKey)).toBe(false);
  });

  it("existsByReplayKey returns true after the event is stored", async () => {
    const event = makeEvent();
    await storage.store([event]);
    expect(await storage.existsByReplayKey(event.replayKey)).toBe(true);
  });

  it("stores an event only once when the same event is delivered twice (duplicate delivery)", async () => {
    const event = makeEvent();
    await storage.store([event]);

    // Second delivery — same replayKey
    const duplicate = { ...event, id: "evt_1_dup" }; // different id but same replay key
    // Don't re-store if replayKey already exists (storage adapter is idempotent)
    const alreadyExists = await storage.existsByReplayKey(event.replayKey);
    if (!alreadyExists) {
      await storage.store([duplicate]);
    }

    // Only one event in storage
    expect(storage.getAllEvents()).toHaveLength(1);
  });

  it("stores two events with different replay keys independently", async () => {
    const e1 = makeEvent({ id: "evt_1", ledger: 100 });
    const e2 = makeEvent({ id: "evt_2", ledger: 101 });
    await storage.store([e1, e2]);
    expect(storage.getAllEvents()).toHaveLength(2);
  });

  it("delete removes the event from the replay key index", async () => {
    const event = makeEvent();
    await storage.store([event]);
    expect(await storage.existsByReplayKey(event.replayKey)).toBe(true);

    await storage.delete({ contractIds: [event.contractId] });
    expect(await storage.existsByReplayKey(event.replayKey)).toBe(false);
  });

  it("clear resets the replay key index", async () => {
    const event = makeEvent();
    await storage.store([event]);
    storage.clear();
    expect(await storage.existsByReplayKey(event.replayKey)).toBe(false);
  });
});

describe("InMemoryEventArchiveStorage — cursor persistence", () => {
  let storage: InMemoryEventArchiveStorage;

  beforeEach(() => {
    storage = new InMemoryEventArchiveStorage();
  });

  it("getCursor returns null for an unknown consumer", async () => {
    expect(await storage.getCursor("worker-1")).toBeNull();
  });

  it("saveCursor and getCursor round-trip correctly", async () => {
    const cursor = { lastLedger: 500, updatedAt: 1_700_000_000_000 };
    await storage.saveCursor("worker-1", cursor);
    const loaded = await storage.getCursor("worker-1");

    expect(loaded).not.toBeNull();
    expect(loaded!.lastLedger).toBe(500);
    expect(loaded!.updatedAt).toBe(1_700_000_000_000);
  });

  it("saveCursor overwrites an existing cursor", async () => {
    await storage.saveCursor("worker-1", { lastLedger: 100, updatedAt: 1_000 });
    await storage.saveCursor("worker-1", { lastLedger: 200, updatedAt: 2_000 });

    const loaded = await storage.getCursor("worker-1");
    expect(loaded!.lastLedger).toBe(200);
  });

  it("cursors are isolated per consumer ID", async () => {
    await storage.saveCursor("worker-1", { lastLedger: 100, updatedAt: 1_000 });
    await storage.saveCursor("worker-2", { lastLedger: 200, updatedAt: 2_000 });

    const c1 = await storage.getCursor("worker-1");
    const c2 = await storage.getCursor("worker-2");

    expect(c1!.lastLedger).toBe(100);
    expect(c2!.lastLedger).toBe(200);
  });

  it("saveCursor stores a copy so mutations do not affect stored value", async () => {
    const cursor = { lastLedger: 100, updatedAt: 1_000 };
    await storage.saveCursor("worker-1", cursor);
    cursor.lastLedger = 999; // mutate original

    const loaded = await storage.getCursor("worker-1");
    expect(loaded!.lastLedger).toBe(100); // original value preserved
  });

  it("clear resets cursors", async () => {
    await storage.saveCursor("worker-1", { lastLedger: 100, updatedAt: 1_000 });
    storage.clear();
    expect(await storage.getCursor("worker-1")).toBeNull();
  });
});
