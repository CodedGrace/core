# Presenting Transaction Fee Estimates with Uncertainty and Units

Displaying a bare fee number (e.g., `150` or `0.000015`) without units, network context, or uncertainty misleads users into treating a pre-submission estimate as a guaranteed final charge — or confusing Testnet stroops with Mainnet XLM.

`formatFeeEstimatePresentation` and `formatStroopsToExactXlm` standardize how UIs, dashboards (`examples/transaction-dashboard/fee-panel.ts`), and developer tools present Stellar and Soroban fees.

## Usage

```ts
import { formatFeeEstimatePresentation } from "sorokit-core";

const result = formatFeeEstimatePresentation({
  network: "mainnet",
  kind: "estimate",
  feeStroops: "250000",
  minFeeStroops: "100000",
  maxFeeStroops: "500000",
  congestionLevel: "elevated",
});

if (result.status === "ok") {
  console.log(result.data.displayPrimary);
  // "Estimated fee: 0.0250000 XLM (250000 stroops) on Stellar Mainnet"
  console.log(result.data.rangeDisplay);
  // "Estimated range: 100000–500000 stroops (0.0100000–0.0500000 XLM)"
  console.log(result.data.uncertainty);
  // { level: "moderate", badge: "Estimate · Moderate uncertainty", explanation: "..." }
}
```

## Presentation Rules

1. **Always show both units (`XLM` and `stroops`) and the network:** `displayPrimary` always formats both units (`0.0000150 XLM (150 stroops)`) and names the network (`Stellar Mainnet`, `Stellar Testnet`, `Stellar Futurenet`).
2. **Distinguish estimates from final charges:**
   - `kind: "estimate"` labels the value `"Estimated fee"` and attaches an explicit uncertainty level (`"low" | "moderate" | "high"`) explaining that final charges are determined at ledger inclusion.
   - `kind: "final_charge"` labels the value `"Final fee charged"` (`badge: "Finalized"`), strictly for transactions already confirmed in a ledger.
3. **Never fabricate zero when unavailable:** Passing `feeStroops: null` or `undefined` produces `available: false`, `stroops: null`, `xlm: null`, and `uncertainty.level: "unavailable"` (`"Estimated fee unavailable on Stellar Mainnet"`).
4. **Precision-safe handling of unusually large values:** `formatStroopsToExactXlm` uses `BigInt` division, preserving all 7 decimal places even for stroop values exceeding `Number.MAX_SAFE_INTEGER`. Any fee at or above `largeFeeWarningThresholdStroops` (default `10_000_000n` = `1.0000000 XLM`) emits an explicit `unusuallyLargeWarning`.
5. **Fail closed on malformed inputs:** Negative values, `NaN`, `Infinity`, non-integer strings, unsafe `number` values (`> Number.MAX_SAFE_INTEGER`), or inverted ranges (`minFeeStroops > maxFeeStroops`) return `SorokitErrorCode.VALIDATION` instead of falling back to `0`.

## DevTools Output

`result.data.devtoolsSummary` provides a plain JSON-serializable summary (`{ kind, available, network, networkLabel, stroops, xlm, uncertaintyLevel, unusuallyLarge, rangeStroops }`) safe for DevTools panels and structured telemetry.

## Runtime & Network Assumptions

- Pure synchronous helper with no network calls; runs in Node.js 18+ and browsers.
- Stellar protocol defines `1 XLM = 10,000,000 stroops` (7 decimal places). Pass large stroop values as `string` or `bigint` rather than JavaScript `number` to prevent precision loss.
