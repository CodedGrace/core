/**
 * Tests for issue #293 — stable frontend error presentation mapping.
 *
 * Covers:
 *  - presentError returns a PresentedError with the original error retained
 *  - Wallet errors: WALLET_SIGN_REJECTED → dismiss, WALLET_NOT_CONNECTED → retry_wallet
 *  - Network errors: NETWORK_ERROR, SERVICE_UNAVAILABLE, RATE_LIMITED → retryable
 *  - Contract errors: CONTRACT_INVOKE_FAILED → fix_input, non-retryable
 *  - Validation errors: INVALID_ADDRESS, INVALID_CONFIG → fix_input / contact_support
 *  - retryAfterMs is forwarded from recovery.retryAfterMs when present
 *  - recovery.retryable from the original error overrides the action-inferred value
 *  - presentResult returns null for ok results
 *  - presentResult maps error results correctly
 *  - Category-level defaults apply when no per-code override exists
 *  - originalError is never undefined — errors are never suppressed
 *  - detail is present on representative codes, absent where not relevant
 */

import { describe, it, expect } from "vitest";
import { presentError, presentResult } from "../shared/errorPresentation";
import { SorokitErrorCode, SorokitErrorCategory, err, ok } from "../shared/response";
import type { SorokitError } from "../shared/response";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeError(
  code: SorokitErrorCode,
  overrides: Partial<SorokitError> = {},
): SorokitError {
  return {
    code,
    message: `Test error: ${code}`,
    category: SorokitErrorCategory.UNKNOWN,
    recovery: { retryable: false, action: "inspect and retry" },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Core contract: originalError is always retained
// ---------------------------------------------------------------------------

describe("presentError — originalError is always retained (#293)", () => {
  it("retains the original SorokitError verbatim", () => {
    const error = makeError(SorokitErrorCode.NETWORK_ERROR);
    const p = presentError(error);
    expect(p.originalError).toBe(error);
  });

  it("never returns undefined for originalError", () => {
    for (const code of [
      SorokitErrorCode.WALLET_NOT_FOUND,
      SorokitErrorCode.ACCOUNT_NOT_FOUND,
      SorokitErrorCode.CONTRACT_INVOKE_FAILED,
      SorokitErrorCode.INTERNAL,
      SorokitErrorCode.UNKNOWN,
    ]) {
      const p = presentError(makeError(code));
      expect(p.originalError).toBeDefined();
    }
  });
});

// ---------------------------------------------------------------------------
// Wallet errors
// ---------------------------------------------------------------------------

describe("presentError — wallet errors (#293)", () => {
  it("WALLET_SIGN_REJECTED → action=dismiss, severity=info, retryable=false", () => {
    const p = presentError(makeError(SorokitErrorCode.WALLET_SIGN_REJECTED));
    expect(p.action).toBe("dismiss");
    expect(p.severity).toBe("info");
    expect(p.retryable).toBe(false);
    expect(p.userMessage).toMatch(/rejected/i);
  });

  it("WALLET_NOT_CONNECTED → action=retry_wallet, retryable=true", () => {
    const p = presentError(makeError(SorokitErrorCode.WALLET_NOT_CONNECTED));
    expect(p.action).toBe("retry_wallet");
    expect(p.retryable).toBe(true);
  });

  it("WALLET_NOT_FOUND → action=retry_wallet, severity=error, detail includes install hint", () => {
    const p = presentError(makeError(SorokitErrorCode.WALLET_NOT_FOUND));
    expect(p.action).toBe("retry_wallet");
    expect(p.severity).toBe("error");
    expect(p.detail).toMatch(/install|freighter/i);
  });

  it("WALLET_CONNECT_FAILED → action=retry_wallet", () => {
    const p = presentError(makeError(SorokitErrorCode.WALLET_CONNECT_FAILED));
    expect(p.action).toBe("retry_wallet");
    expect(p.retryable).toBe(true);
  });

  it("WALLET_SIGN_FAILED → action=retry_wallet", () => {
    const p = presentError(makeError(SorokitErrorCode.WALLET_SIGN_FAILED));
    expect(p.action).toBe("retry_wallet");
  });
});

// ---------------------------------------------------------------------------
// Network errors
// ---------------------------------------------------------------------------

describe("presentError — network errors (#293)", () => {
  it("NETWORK_ERROR → retryable=true, action=retry, severity=warning", () => {
    const p = presentError(makeError(SorokitErrorCode.NETWORK_ERROR));
    expect(p.retryable).toBe(true);
    expect(p.action).toBe("retry");
    expect(p.severity).toBe("warning");
  });

  it("SERVICE_UNAVAILABLE → retryable=true, action=retry", () => {
    const p = presentError(makeError(SorokitErrorCode.SERVICE_UNAVAILABLE));
    expect(p.retryable).toBe(true);
    expect(p.action).toBe("retry");
  });

  it("RATE_LIMITED → retryable=true, action=retry", () => {
    const p = presentError(makeError(SorokitErrorCode.RATE_LIMITED));
    expect(p.retryable).toBe(true);
    expect(p.action).toBe("retry");
  });

  it("OPERATION_TIMEOUT → retryable=true, action=retry, severity=warning", () => {
    const p = presentError(makeError(SorokitErrorCode.OPERATION_TIMEOUT));
    expect(p.retryable).toBe(true);
    expect(p.action).toBe("retry");
    expect(p.severity).toBe("warning");
    expect(p.userMessage).toMatch(/timed out/i);
  });

  it("forwards retryAfterMs from recovery guidance", () => {
    const error = makeError(SorokitErrorCode.RATE_LIMITED, {
      recovery: { retryable: true, action: "retry after delay", retryAfterMs: 2_000 },
    });
    const p = presentError(error);
    expect(p.retryAfterMs).toBe(2_000);
  });

  it("retryAfterMs is undefined when not present in recovery", () => {
    const p = presentError(makeError(SorokitErrorCode.NETWORK_ERROR));
    expect(p.retryAfterMs).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Contract errors
// ---------------------------------------------------------------------------

describe("presentError — contract errors (#293)", () => {
  it("CONTRACT_INVOKE_FAILED → action=fix_input, retryable=false", () => {
    const p = presentError(makeError(SorokitErrorCode.CONTRACT_INVOKE_FAILED));
    expect(p.action).toBe("fix_input");
    expect(p.retryable).toBe(false);
  });

  it("CONTRACT_SIMULATE_FAILED → action=fix_input", () => {
    const p = presentError(makeError(SorokitErrorCode.CONTRACT_SIMULATE_FAILED));
    expect(p.action).toBe("fix_input");
  });

  it("SOROBAN_SIMULATION_FAILED → action=retry, retryable=true", () => {
    const p = presentError(makeError(SorokitErrorCode.SOROBAN_SIMULATION_FAILED));
    expect(p.action).toBe("retry");
    expect(p.retryable).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Validation errors
// ---------------------------------------------------------------------------

describe("presentError — validation errors (#293)", () => {
  it("INVALID_ADDRESS → action=fix_input, severity=error", () => {
    const p = presentError(makeError(SorokitErrorCode.INVALID_ADDRESS));
    expect(p.action).toBe("fix_input");
    expect(p.severity).toBe("error");
    expect(p.detail).toMatch(/G-address|56 char/i);
  });

  it("INVALID_CONFIG → action=contact_support, severity=fatal", () => {
    const p = presentError(makeError(SorokitErrorCode.INVALID_CONFIG));
    expect(p.action).toBe("contact_support");
    expect(p.severity).toBe("fatal");
    expect(p.retryable).toBe(false);
  });

  it("MAINNET_SAFETY_LIMIT → action=fix_input", () => {
    const p = presentError(makeError(SorokitErrorCode.MAINNET_SAFETY_LIMIT));
    expect(p.action).toBe("fix_input");
  });
});

// ---------------------------------------------------------------------------
// Account errors
// ---------------------------------------------------------------------------

describe("presentError — account errors (#293)", () => {
  it("ACCOUNT_NOT_FOUND → action=fix_input, retryable=false", () => {
    const p = presentError(makeError(SorokitErrorCode.ACCOUNT_NOT_FOUND));
    expect(p.action).toBe("fix_input");
    expect(p.retryable).toBe(false);
  });

  it("ACCOUNT_FETCH_FAILED → action=retry, retryable=true", () => {
    const p = presentError(makeError(SorokitErrorCode.ACCOUNT_FETCH_FAILED));
    expect(p.action).toBe("retry");
    expect(p.retryable).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Transaction errors
// ---------------------------------------------------------------------------

describe("presentError — transaction errors (#293)", () => {
  it("TX_SUBMIT_FAILED → action=retry, severity=error", () => {
    const p = presentError(makeError(SorokitErrorCode.TX_SUBMIT_FAILED));
    expect(p.action).toBe("retry");
    expect(p.severity).toBe("error");
  });

  it("TX_BUILD_FAILED → action=fix_input", () => {
    const p = presentError(makeError(SorokitErrorCode.TX_BUILD_FAILED));
    expect(p.action).toBe("fix_input");
  });

  it("TX_SEQUENCE_CONFLICT → action=retry, retryable=true", () => {
    const p = presentError(makeError(SorokitErrorCode.TX_SEQUENCE_CONFLICT));
    expect(p.action).toBe("retry");
    expect(p.retryable).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// recovery.retryable overrides action-inferred retryable
// ---------------------------------------------------------------------------

describe("presentError — recovery.retryable takes precedence (#293)", () => {
  it("recovery.retryable=false overrides retry action", () => {
    const error = makeError(SorokitErrorCode.NETWORK_ERROR, {
      recovery: { retryable: false, action: "do not retry" },
    });
    const p = presentError(error);
    // Despite action=retry, the error says not retryable
    expect(p.retryable).toBe(false);
  });

  it("recovery.retryable=true overrides dismiss action", () => {
    const error = makeError(SorokitErrorCode.WALLET_SIGN_REJECTED, {
      recovery: { retryable: true, action: "retry" },
    });
    const p = presentError(error);
    expect(p.retryable).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Category-level defaults
// ---------------------------------------------------------------------------

describe("presentError — category-level defaults (#293)", () => {
  it("unknown code with WALLET category defaults to retry_wallet", () => {
    const error: SorokitError = {
      code: "SOME_FUTURE_WALLET_CODE" as SorokitErrorCode,
      message: "future wallet error",
      category: SorokitErrorCategory.WALLET,
      recovery: { retryable: true, action: "reconnect" },
    };
    const p = presentError(error);
    expect(p.action).toBe("retry_wallet");
    expect(p.retryable).toBe(true);
  });

  it("unknown code with NETWORK category defaults to retry", () => {
    const error: SorokitError = {
      code: "SOME_FUTURE_NETWORK_CODE" as SorokitErrorCode,
      message: "future network error",
      category: SorokitErrorCategory.NETWORK,
      recovery: { retryable: true, action: "retry" },
    };
    const p = presentError(error);
    expect(p.action).toBe("retry");
    expect(p.severity).toBe("warning");
  });

  it("unknown code with CONTRACT category defaults to fix_input", () => {
    const error: SorokitError = {
      code: "SOME_FUTURE_CONTRACT_CODE" as SorokitErrorCode,
      message: "future contract error",
      category: SorokitErrorCategory.CONTRACT,
      recovery: { retryable: false, action: "fix" },
    };
    const p = presentError(error);
    expect(p.action).toBe("fix_input");
  });

  it("completely unknown category defaults to contact_support / fatal", () => {
    const error: SorokitError = {
      code: SorokitErrorCode.UNKNOWN,
      message: "unknown",
      category: SorokitErrorCategory.UNKNOWN,
      recovery: { retryable: false, action: "none" },
    };
    const p = presentError(error);
    expect(p.action).toBe("contact_support");
    expect(p.severity).toBe("fatal");
  });
});

// ---------------------------------------------------------------------------
// presentResult
// ---------------------------------------------------------------------------

describe("presentResult (#293)", () => {
  it("returns null for an ok result", () => {
    const result = ok({ balance: "100" });
    expect(presentResult(result)).toBeNull();
  });

  it("returns a PresentedError for an error result", () => {
    const result = err(SorokitErrorCode.NETWORK_ERROR, "fetch failed");
    const p = presentResult(result);
    expect(p).not.toBeNull();
    expect(p!.action).toBe("retry");
    expect(p!.originalError.code).toBe(SorokitErrorCode.NETWORK_ERROR);
  });

  it("retains the original error from the result", () => {
    const result = err(SorokitErrorCode.ACCOUNT_NOT_FOUND, "not found");
    const p = presentResult(result)!;
    expect(p.originalError).toBe(result.error);
  });
});
