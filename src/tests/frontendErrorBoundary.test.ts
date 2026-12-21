/**
 * Frontend error boundary tests (issue #323).
 *
 * Verifies correct classification of wallet, network, and contract errors
 * and that no error path discards SorokitResult.error.
 *
 * No network calls are made.
 */

import { describe, it, expect } from "vitest";
import {
  err,
  ok,
  SorokitErrorCode,
  SorokitErrorCategory,
  type SorokitError,
  type SorokitResult,
} from "../shared/response";

// ── Minimal reproduction of the mapping function from the guide ───────────────

interface UserFacingError {
  title: string;
  detail: string;
  retryable: boolean;
}

function toUserFacingError(error: SorokitError): UserFacingError {
  if (error.code === SorokitErrorCode.WALLET_SIGN_REJECTED) {
    return { title: "Signing cancelled", detail: "You declined the request.", retryable: false };
  }
  if (error.code === SorokitErrorCode.WALLET_NOT_CONNECTED) {
    return { title: "Wallet not connected", detail: "Connect a wallet first.", retryable: false };
  }
  switch (error.category) {
    case SorokitErrorCategory.NETWORK:
      return { title: "Network unavailable", detail: error.message, retryable: error.recovery?.retryable ?? true };
    case SorokitErrorCategory.CONTRACT:
      return { title: "Contract call failed", detail: error.message, retryable: false };
    case SorokitErrorCategory.TIMEOUT:
      return { title: "Request timed out", detail: error.message, retryable: false };
    case SorokitErrorCategory.VALIDATION:
      return { title: "Invalid input", detail: error.message, retryable: false };
    default:
      return { title: "Something went wrong", detail: error.message, retryable: error.recovery?.retryable ?? false };
  }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("Frontend error boundary", () => {
  describe("Wallet rejection", () => {
    it("maps WALLET_SIGN_REJECTED to a non-retryable user message", () => {
      const result = err<string>(SorokitErrorCode.WALLET_SIGN_REJECTED, "User dismissed prompt");
      expect(result.status).toBe("error");
      const ui = toUserFacingError(result.error!);
      expect(ui.title).toBe("Signing cancelled");
      expect(ui.retryable).toBe(false);
    });

    it("maps WALLET_NOT_CONNECTED to a non-retryable user message", () => {
      const result = err<void>(SorokitErrorCode.WALLET_NOT_CONNECTED, "No wallet active");
      const ui = toUserFacingError(result.error!);
      expect(ui.title).toBe("Wallet not connected");
      expect(ui.retryable).toBe(false);
    });

    it("does not discard the error field on wallet failure", () => {
      const result = err<string>(SorokitErrorCode.WALLET_SIGN_REJECTED, "dismissed");
      // Simulate the correct branch in a view handler.
      let errorSeen: SorokitError | null = null;
      if (result.status === "error") {
        errorSeen = result.error;
      }
      expect(errorSeen).not.toBeNull();
      expect(errorSeen!.code).toBe(SorokitErrorCode.WALLET_SIGN_REJECTED);
    });
  });

  describe("Offline RPC / network errors", () => {
    it("maps NETWORK_ERROR category to a retryable user message", () => {
      const result = err<unknown>(SorokitErrorCode.NETWORK_ERROR, "Connection refused");
      const ui = toUserFacingError(result.error!);
      expect(ui.title).toBe("Network unavailable");
      expect(ui.retryable).toBe(true);
    });

    it("maps SERVICE_UNAVAILABLE to network category", () => {
      const result = err<unknown>(SorokitErrorCode.SERVICE_UNAVAILABLE, "503 from RPC");
      expect(result.error!.category).toBe(SorokitErrorCategory.NETWORK);
    });

    it("does not discard error on network failure", () => {
      const result = err<unknown>(SorokitErrorCode.NETWORK_ERROR, "unreachable");
      const errors: SorokitError[] = [];
      if (result.status === "error") errors.push(result.error);
      expect(errors.length).toBe(1);
      expect(errors[0].category).toBe(SorokitErrorCategory.NETWORK);
    });
  });

  describe("Contract failure", () => {
    it("maps SOROBAN_SIMULATION_FAILED to contract category", () => {
      const result = err<unknown>(
        SorokitErrorCode.SOROBAN_SIMULATION_FAILED,
        "Insufficient balance",
      );
      expect(result.error!.category).toBe(SorokitErrorCategory.CONTRACT);
      const ui = toUserFacingError(result.error!);
      expect(ui.title).toBe("Contract call failed");
      expect(ui.retryable).toBe(false);
    });

    it("maps CONTRACT_INVOKE_FAILED to contract category", () => {
      const result = err<unknown>(
        SorokitErrorCode.CONTRACT_INVOKE_FAILED,
        "trap: integer overflow",
      );
      expect(result.error!.category).toBe(SorokitErrorCategory.CONTRACT);
    });

    it("preserves error.message for contract failures", () => {
      const msg = "Contract trap: host function failure";
      const result = err<unknown>(SorokitErrorCode.CONTRACT_INVOKE_FAILED, msg);
      const ui = toUserFacingError(result.error!);
      expect(ui.detail).toBe(msg);
    });
  });

  describe("Async view boundary pattern", () => {
    type BoundaryState<T> = {
      status: "idle" | "loading" | "ok" | "error";
      data: T | null;
      error: UserFacingError | null;
    };

    async function withBoundary<T>(
      operation: () => Promise<SorokitResult<T>>,
      setState: (s: BoundaryState<T>) => void,
    ): Promise<void> {
      setState({ status: "loading", data: null, error: null });
      const result = await operation();
      if (result.status === "error") {
        setState({ status: "error", data: null, error: toUserFacingError(result.error) });
        return;
      }
      setState({ status: "ok", data: result.data, error: null });
    }

    it("sets loading then ok on success", async () => {
      const states: Array<BoundaryState<number>> = [];
      await withBoundary(async () => ok(42), (s) => states.push(s));
      expect(states[0].status).toBe("loading");
      expect(states[1].status).toBe("ok");
      expect(states[1].data).toBe(42);
    });

    it("sets loading then error on failure, error field is not null", async () => {
      const states: Array<BoundaryState<number>> = [];
      await withBoundary(
        async () => err<number>(SorokitErrorCode.NETWORK_ERROR, "offline"),
        (s) => states.push(s),
      );
      expect(states[0].status).toBe("loading");
      expect(states[1].status).toBe("error");
      expect(states[1].error).not.toBeNull();
      expect(states[1].data).toBeNull();
    });
  });
});
