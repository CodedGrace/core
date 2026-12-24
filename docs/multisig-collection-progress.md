# Multi-Signature Collection Progress Presentation

When a Stellar or Soroban multi-signature operation waits on multiple approvers, showing a generic `"pending"` spinner hides who has already signed, how much weight remains, whether a signer rejected or failed, and whether the operation is still reachable or cancelled.

`buildMultiSigProgressView` and `buildMultiSigProgressFromSigningRequest` produce a structured, assistive-technology-ready progress model without exposing secrets or raw signature bytes.

## Usage

```ts
import {
  createSigningRequest,
  addSignature,
  buildMultiSigProgressFromSigningRequest,
} from "sorokit-core";

const created = createSigningRequest(unsignedXdr, [signerA, signerB, signerC], 2);
if (created.status === "error") throw new Error(created.error.message);

addSignature(created.data, sigA, signerA);

const progress = buildMultiSigProgressFromSigningRequest(created.data, {
  requestId: "treasury-tx-42",
  signerLabels: {
    [signerA]: "Operations Lead",
    [signerB]: "Treasury CFO",
    [signerC]: "Security Officer",
  },
  failedSigners: {
    [signerB]: { reason: "Hardware wallet rejected signing request", code: "WALLET_SIGN_REJECTED" },
  },
});

if (progress.status === "ok") {
  console.log(progress.data.status); // "collecting" (signerC can still meet threshold 2)
  console.log(progress.data.a11y.announcement);
}
```

## Collection States

| Status | Meaning | Live-Region Politeness |
|---|---|---|
| `"collecting"` | Still awaiting signers; remaining pending weight can satisfy `threshold`. | `"polite"` (or `"assertive"` if any signer failed) |
| `"threshold_met"` | Collected weight meets or exceeds `threshold`; ready to submit. | `"polite"` |
| `"executed"` | Transaction has been assembled and executed. | `"polite"` |
| `"blocked"` | Enough signers failed that `collectedWeight + pendingWeight < threshold`. | `"assertive"` |
| `"cancelled"` | Operation was explicitly cancelled before completion. | `"assertive"` |
| `"expired"` | Signing window expired before threshold completion. | `"assertive"` |

## Accessibility & Security Guarantees

- **Explicit public-key identification:** Every signer entry carries `identifierType: "public_key"` alongside `publicKey` and `displayPublicKey` (`GABCD...WXYZ`), and the reference HTML renderer labels each entry `"Public key"` so users never mistake identifiers for private keys.
- **Secret protection:** Secret seeds (`S...`) passed as signer identifiers are rejected with `SorokitErrorCode.INVALID_ADDRESS` without echoing the secret. Accidental `S...` patterns inside failure or cancellation messages are automatically redacted to `[REDACTED_SECRET]`. Raw signature bytes are omitted from the presentation model.
- **Assistive technology support:** `view.a11y` exposes `role="region"`, `role="progressbar"` (`ariaValueMin`, `ariaValueMax`, `ariaValueNow`, `ariaValueText`), `liveRegionPoliteness`, and a complete `announcement` sentence. Every signer row exposes a self-contained `ariaLabel` and non-color `statusLabel`.
- **Fail-closed validation:** Missing signers, duplicate signers, out-of-range thresholds, or unknown collected/failed signer keys return `SorokitResult` errors rather than success-shaped fallbacks.

## Reference Renderer

See [`examples/multisig-progress/src/MultiSigProgressView.ts`](../examples/multisig-progress/src/MultiSigProgressView.ts) for an HTML renderer using semantic markup and keyboard-focusable signer rows.

## Runtime Assumptions

- Pure synchronous presentation helper with no network calls; runs in Node.js 18+ and browsers.
- Cryptographic signature verification remains the responsibility of `MultiSigContractExecution` or `verifyTransactionSignatures`; this module strictly formats collection progress and accessibility state.
