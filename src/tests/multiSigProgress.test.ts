/**
 * Deterministic tests for multi-signature collection progress view (#342).
 */

import { Keypair } from "@stellar/stellar-sdk";
import { describe, it, expect } from "vitest";
import {
  createSigningRequest,
  addSignature,
} from "../transaction/signingCoordinator";
import {
  buildMultiSigProgressFromSigningRequest,
  buildMultiSigProgressView,
} from "../transaction/multiSigProgress";
import { renderMultiSigProgressHtml } from "../../examples/multisig-progress/src/MultiSigProgressView";
import { SorokitErrorCode } from "../shared/response";

describe("Multi-signature collection progress view (#342)", () => {
  const kp1 = Keypair.random();
  const kp2 = Keypair.random();
  const kp3 = Keypair.random();
  const pk1 = kp1.publicKey();
  const pk2 = kp2.publicKey();
  const pk3 = kp3.publicKey();

  it("shows collected, pending, and failed signers with explicit public-key metadata and ARIA progressbar state", () => {
    const res = buildMultiSigProgressView({
      requestId: "ms-1",
      signers: [
        { publicKey: pk1, weight: 1, label: "Ops" },
        { publicKey: pk2, weight: 1, label: "Finance" },
        { publicKey: pk3, weight: 1, label: "Security" },
      ],
      threshold: 2,
      collectedPublicKeys: [pk1],
      failedSigners: {
        [pk2]: { reason: "User rejected in wallet", code: "WALLET_SIGN_REJECTED" },
      },
    });

    expect(res.status).toBe("ok");
    if (res.status === "error") return;

    const view = res.data;
    expect(view.status).toBe("collecting");
    expect(view.collectedWeight).toBe(1);
    expect(view.remainingWeight).toBe(1);
    expect(view.canReachThreshold).toBe(true);
    expect(view.thresholdMet).toBe(false);
    expect(view.counts).toEqual({
      total: 3,
      collected: 1,
      pending: 1,
      failed: 1,
      skipped: 0,
    });

    // Every signer identifier is explicitly tagged as public-key data.
    for (const signer of view.signers) {
      expect(signer.identifierType).toBe("public_key");
      expect(signer.ariaLabel).toContain("public key");
    }

    expect(view.signers[0]?.status).toBe("collected");
    expect(view.signers[1]?.status).toBe("failed");
    expect(view.signers[1]?.failureReason).toBe("User rejected in wallet");
    expect(view.signers[2]?.status).toBe("pending");

    // Assistive technology attributes.
    expect(view.a11y.progressRole).toBe("progressbar");
    expect(view.a11y.ariaValueMin).toBe(0);
    expect(view.a11y.ariaValueMax).toBe(2);
    expect(view.a11y.ariaValueNow).toBe(1);
    expect(view.a11y.liveRegionPoliteness).toBe("assertive");
    expect(view.a11y.announcement).toContain("1 of 2");

    // Reference HTML renderer exposes semantic ARIA attributes and explicit "Public key" text.
    const html = renderMultiSigProgressHtml(view);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="1"');
    expect(html).toContain('aria-valuemax="2"');
    expect(html).toContain("Public key");
    expect(html).toContain('tabindex="0"');
  });

  it("represents threshold completion accurately and marks remaining unsigned signers as skipped", () => {
    const req = createSigningRequest("AAAA==", [pk1, pk2, pk3], 2);
    expect(req.status).toBe("ok");
    if (req.status === "error") return;

    addSignature(req.data, "sig-1", pk1);
    addSignature(req.data, "sig-2", pk2);

    const res = buildMultiSigProgressFromSigningRequest(req.data);
    expect(res.status).toBe("ok");
    if (res.status === "error") return;

    expect(res.data.status).toBe("threshold_met");
    expect(res.data.thresholdMet).toBe(true);
    expect(res.data.remainingWeight).toBe(0);
    expect(res.data.percentComplete).toBe(100);
    expect(res.data.counts).toEqual({
      total: 3,
      collected: 2,
      pending: 0,
      failed: 0,
      skipped: 1,
    });
    expect(res.data.signers[2]?.status).toBe("skipped");
    // Raw signature values are never exposed on the progress view.
    expect(JSON.stringify(res.data)).not.toContain("sig-1");
    expect(JSON.stringify(res.data)).not.toContain("sig-2");
  });

  it("detects blocked state when failed signers make threshold unreachable", () => {
    const res = buildMultiSigProgressView({
      signers: [
        { publicKey: pk1, weight: 2 },
        { publicKey: pk2, weight: 2 },
        { publicKey: pk3, weight: 1 },
      ],
      threshold: 3,
      collectedPublicKeys: [],
      failedSigners: {
        [pk1]: { reason: "Hardware device disconnected" },
        [pk2]: { reason: "Declined by approver" },
      },
    });

    expect(res.status).toBe("ok");
    if (res.status === "error") return;

    expect(res.data.status).toBe("blocked");
    expect(res.data.canReachThreshold).toBe(false);
    expect(res.data.a11y.liveRegionPoliteness).toBe("assertive");
    expect(res.data.statusDescription).toMatch(/Cannot reach required threshold/i);
  });

  it("represents cancellation, expiry, and executed states explicitly", () => {
    const cancelled = buildMultiSigProgressView({
      signers: [{ publicKey: pk1 }, { publicKey: pk2 }],
      threshold: 2,
      collectedPublicKeys: [pk1],
      cancelled: true,
      cancellationReason: "Initiator cancelled transfer",
    });
    expect(cancelled.status).toBe("ok");
    if (cancelled.status === "ok") {
      expect(cancelled.data.status).toBe("cancelled");
      expect(cancelled.data.canReachThreshold).toBe(false);
      expect(cancelled.data.a11y.liveRegionPoliteness).toBe("assertive");
      expect(cancelled.data.statusDescription).toContain("Initiator cancelled transfer");
      expect(cancelled.data.signers[1]?.status).toBe("skipped");
    }

    const expired = buildMultiSigProgressView({
      signers: [{ publicKey: pk1 }, { publicKey: pk2 }],
      threshold: 2,
      collectedPublicKeys: [pk1],
      expired: true,
    });
    expect(expired.status).toBe("ok");
    if (expired.status === "ok") {
      expect(expired.data.status).toBe("expired");
      expect(expired.data.a11y.liveRegionPoliteness).toBe("assertive");
    }

    const executed = buildMultiSigProgressView({
      signers: [{ publicKey: pk1 }, { publicKey: pk2 }],
      threshold: 2,
      collectedPublicKeys: [pk1, pk2],
      executed: true,
    });
    expect(executed.status).toBe("ok");
    if (executed.status === "ok") {
      expect(executed.data.status).toBe("executed");
    }
  });

  it("rejects secret seeds without echoing them and redacts accidental secrets in failure messages", () => {
    const secret = kp1.secret();

    const secretAsSigner = buildMultiSigProgressView({
      signers: [{ publicKey: secret }],
      threshold: 1,
      collectedPublicKeys: [],
    });
    expect(secretAsSigner.status).toBe("error");
    if (secretAsSigner.status === "error") {
      expect(secretAsSigner.error.code).toBe(SorokitErrorCode.INVALID_ADDRESS);
      expect(secretAsSigner.error.message).not.toContain(secret);
    }

    const withLeakedReason = buildMultiSigProgressView({
      signers: [{ publicKey: pk1 }, { publicKey: pk2 }],
      threshold: 2,
      collectedPublicKeys: [],
      failedSigners: {
        [pk1]: { reason: `Unexpected error for ${secret}` },
      },
    });
    expect(withLeakedReason.status).toBe("ok");
    if (withLeakedReason.status === "ok") {
      expect(withLeakedReason.data.signers[0]?.failureReason).not.toContain(secret);
      expect(withLeakedReason.data.signers[0]?.failureReason).toContain("[REDACTED_SECRET]");
    }
  });

  it("returns explicit validation errors for invalid thresholds or unknown signers (no success fallback)", () => {
    const badThreshold = buildMultiSigProgressView({
      signers: [{ publicKey: pk1 }],
      threshold: 5,
      collectedPublicKeys: [],
    });
    expect(badThreshold.status).toBe("error");
    expect(badThreshold.data).toBeNull();
    if (badThreshold.status === "error") {
      expect(badThreshold.error.code).toBe(SorokitErrorCode.VALIDATION);
    }

    const unknownCollected = buildMultiSigProgressView({
      signers: [{ publicKey: pk1 }],
      threshold: 1,
      collectedPublicKeys: [pk2],
    });
    expect(unknownCollected.status).toBe("error");
  });
});
