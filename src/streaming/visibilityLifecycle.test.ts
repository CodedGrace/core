import { describe, expect, it, vi } from "vitest";
import {
  createVisibilityAwareStream,
  createVisibilityLifecycle,
  readVisibilityState,
  resolveVisibilityTarget,
} from "./visibilityLifecycle";
import type { VisibilityListenerTarget } from "./visibilityLifecycle";
import { SorokitErrorCode } from "../shared/response";

/** Document-like target that records listener registration and dispatches events. */
class FakeVisibilityTarget implements VisibilityListenerTarget {
  visibilityState: string = "visible";
  readonly listeners = new Set<() => void>();
  addEventListenerCalls = 0;
  removeEventListenerCalls = 0;

  addEventListener(type: "visibilitychange", listener: () => void): void {
    if (type !== "visibilitychange") return;
    this.addEventListenerCalls += 1;
    this.listeners.add(listener);
  }

  removeEventListener(type: "visibilitychange", listener: () => void): void {
    if (type !== "visibilitychange") return;
    this.removeEventListenerCalls += 1;
    this.listeners.delete(listener);
  }

  dispatch(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

describe("createVisibilityLifecycle", () => {
  it("registers exactly one listener and pauses/resumes once per transition", () => {
    const target = new FakeVisibilityTarget();
    const onHidden = vi.fn();
    const onVisible = vi.fn();

    const result = createVisibilityLifecycle({ target, onHidden, onVisible });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const handle = result.data;

    expect(target.addEventListenerCalls).toBe(1);
    expect(handle.listening).toBe(true);
    expect(handle.paused).toBe(false);

    target.visibilityState = "hidden";
    target.dispatch();
    target.dispatch(); // duplicate hidden event must not re-pause
    expect(handle.paused).toBe(true);
    expect(onHidden).toHaveBeenCalledTimes(1);

    target.visibilityState = "visible";
    target.dispatch();
    target.dispatch(); // duplicate visible event must not re-resume
    expect(handle.paused).toBe(false);
    expect(onVisible).toHaveBeenCalledTimes(1);
  });

  it("never duplicates listeners across repeated visibility changes", () => {
    const target = new FakeVisibilityTarget();
    const result = createVisibilityLifecycle({ target });
    expect(result.status).toBe("ok");

    for (let toggle = 0; toggle < 10; toggle += 1) {
      target.visibilityState = toggle % 2 === 0 ? "hidden" : "visible";
      target.dispatch();
    }

    expect(target.addEventListenerCalls).toBe(1);
    expect(target.listeners.size).toBe(1);
  });

  it("releases the listener on stop and ignores later dispatches", () => {
    const target = new FakeVisibilityTarget();
    const onHidden = vi.fn();
    const result = createVisibilityLifecycle({ target, onHidden });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const handle = result.data;

    handle.stop();
    handle.stop(); // idempotent teardown

    expect(target.listeners.size).toBe(0);
    expect(target.removeEventListenerCalls).toBe(1);
    expect(handle.listening).toBe(false);

    target.visibilityState = "hidden";
    target.dispatch();
    expect(handle.paused).toBe(false);
    expect(onHidden).not.toHaveBeenCalled();
  });

  it("captures callback failures instead of letting them escape the DOM dispatch", () => {
    const target = new FakeVisibilityTarget();
    const failure = new Error("pause failed");
    const result = createVisibilityLifecycle({
      target,
      onHidden: () => {
        throw failure;
      },
      onVisible: () => {
        throw failure;
      },
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const handle = result.data;

    target.visibilityState = "hidden";
    target.dispatch();
    expect(handle.paused).toBe(true);
    expect(handle.lastError()).toBe(failure);

    target.visibilityState = "visible";
    target.dispatch();
    expect(handle.paused).toBe(false);
    expect(handle.lastError()).toBe(failure);
  });

  it("returns an error result when no document target exists", () => {
    // The vitest suite runs in a Node environment, so there is no page
    // document to resolve — the boundary case for SSR and non-browser hosts.
    expect(resolveVisibilityTarget()).toBeUndefined();

    const result = createVisibilityLifecycle({ onHidden: () => undefined });

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.data).toBeNull();
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
    expect(result.error.category.toString()).toBe("validation");
    expect(result.error.message).toContain("Document-like target");
  });

  it("rejects non-function callbacks with an invalid-config error", () => {
    const invalid = { onHidden: "not a function" } as unknown as {
      onHidden: () => void;
      target: VisibilityListenerTarget;
    };
    const result = createVisibilityLifecycle({
      target: new FakeVisibilityTarget(),
      onHidden: invalid.onHidden,
    });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
  });
});

describe("createVisibilityAwareStream", () => {
  it("pauses and resumes the wrapped start callback without duplicate subscriptions", () => {
    const target = new FakeVisibilityTarget();
    const signals: AbortSignal[] = [];
    const start = vi.fn((signal: AbortSignal) => {
      signals.push(signal);
    });

    const result = createVisibilityAwareStream({ target, start });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const stream = result.data;

    // autoStart ran the loop once; the single visibility listener is attached.
    expect(stream.startCount).toBe(1);
    expect(stream.running).toBe(true);
    expect(target.addEventListenerCalls).toBe(1);

    target.visibilityState = "hidden";
    target.dispatch();
    target.dispatch(); // repeated hidden events must not abort twice or restart
    expect(stream.paused).toBe(true);
    expect(stream.running).toBe(false);
    expect(stream.startCount).toBe(1);
    expect(signals[0]?.aborted).toBe(true);

    target.visibilityState = "visible";
    target.dispatch();
    target.dispatch(); // repeated visible events must not spawn a second loop
    expect(stream.paused).toBe(false);
    expect(stream.running).toBe(true);
    expect(stream.startCount).toBe(2);
    expect(signals[1]).toBeDefined();
    expect(signals[1]).not.toBe(signals[0]);
    expect(signals[1]?.aborted).toBe(false);

    // A full pause/resume cycle across many toggles still yields exactly one
    // live start invocation per resume and one registered listener.
    for (let toggle = 0; toggle < 6; toggle += 1) {
      target.visibilityState = toggle % 2 === 0 ? "hidden" : "visible";
      target.dispatch();
    }
    expect(stream.startCount).toBe(5);
    expect(target.addEventListenerCalls).toBe(1);
    expect(target.listeners.size).toBe(1);
  });

  it("exposes manual pause/resume and aborts the active signal on dispose", () => {
    const target = new FakeVisibilityTarget();
    const signals: AbortSignal[] = [];
    const result = createVisibilityAwareStream({
      target,
      autoStart: false,
      start: (signal) => {
        signals.push(signal);
      },
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const stream = result.data;

    expect(stream.running).toBe(false);
    stream.resume(); // no-op while never started
    expect(stream.startCount).toBe(0);

    stream.start();
    stream.start(); // restart aborts the previous run instead of stacking loops
    expect(stream.startCount).toBe(2);
    expect(signals[0]?.aborted).toBe(true);

    stream.pause();
    stream.pause(); // idempotent
    expect(stream.running).toBe(false);
    expect(signals[1]?.aborted).toBe(true);

    stream.resume();
    expect(stream.startCount).toBe(3);

    stream.dispose();
    stream.dispose(); // idempotent
    expect(stream.disposed).toBe(true);
    expect(stream.running).toBe(false);
    expect(signals[2]?.aborted).toBe(true);
    expect(target.listeners.size).toBe(0);

    target.visibilityState = "hidden";
    target.dispatch();
    expect(stream.startCount).toBe(3);
  });

  it("captures synchronous start failures on the handle", () => {
    const target = new FakeVisibilityTarget();
    const failure = new Error("start exploded");
    const result = createVisibilityAwareStream({
      target,
      start: () => {
        throw failure;
      },
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const stream = result.data;

    expect(stream.startCount).toBe(1);
    expect(stream.running).toBe(false);
    expect(stream.lastStartError()).toBe(failure);
  });

  it("captures asynchronous start rejections instead of leaving them unhandled", async () => {
    const target = new FakeVisibilityTarget();
    const failure = new Error("async start failed");
    const result = createVisibilityAwareStream({
      target,
      start: () => Promise.reject(failure),
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const stream = result.data;

    await Promise.resolve();
    await Promise.resolve();
    expect(stream.lastStartError()).toBe(failure);
    expect(stream.running).toBe(false);
  });

  it("returns an error result without a usable document target", () => {
    const result = createVisibilityAwareStream({
      start: () => undefined,
    });

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.data).toBeNull();
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
  });

  it("returns an error result when start is missing", () => {
    const result = createVisibilityAwareStream({
      target: new FakeVisibilityTarget(),
      start: undefined as unknown as (signal: AbortSignal) => void,
    });

    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe(SorokitErrorCode.INVALID_CONFIG);
  });
});

describe("readVisibilityState", () => {
  it("falls back to hidden when visibilityState is absent", () => {
    const target = new FakeVisibilityTarget();
    expect(readVisibilityState(target)).toBe("visible");

    delete (target as { visibilityState?: string }).visibilityState;
    expect(readVisibilityState(target)).toBe("visible");

    (target as { hidden?: boolean }).hidden = true;
    expect(readVisibilityState(target)).toBe("hidden");
  });
});
