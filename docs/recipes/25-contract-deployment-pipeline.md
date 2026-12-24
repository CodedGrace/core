# Recipe: Contract Deployment Pipeline with Environment Separation

## Problem

Teams need to validate contract artifacts and deployment configuration on every
commit, but CI must never sign or submit a live transaction. At the same time,
a real deployment needs the same checks plus wallet approval, so the checks
cannot drift between CI and the deploy job. You need:

1. A validation stage that runs in CI with **no credentials** and **no
   submission path at all**.
2. A separate deployment stage that reuses the identical checks, then builds,
   signs, and submits — but only after explicit human approval.
3. Clear network requirements for each stage, so a mainnet passphrase can never
   reach the validation stage by accident.

## Solution

Split the pipeline into two stages that share the same public validation APIs:

- **Stage 1 — build and validation (read-only).** Validate the compiled WASM
  with `validateContractWasm` and the deployment configuration with
  `validateDeployConfig`. Both checks are pure pre-flight checks: they never
  perform I/O, never require a wallet, and never produce a signed envelope.
  Stage 1 resolves its endpoints from a non-production network only.
- **Stage 2 — deployment approval.** Runs only when the deployment is approved
  (a manual CI environment protection, or an operator running the script
  locally). Stage 2 re-runs the Stage 1 checks, builds the deployment
  transaction with `buildContractDeploy`, asks the connected wallet to sign it,
  and submits the signed envelope with `submitTransaction`. Before submission
  it also runs `checkMainnetSafety` when the target network is mainnet.

`buildContractDeploy` assembles an unsigned transaction envelope; it does not
sign or submit anything. That boundary is what keeps Stage 1 safe: the same
builder function can be exercised in CI validation mode without ever producing
a submittable, signed transaction.

## Code

### Stage 1 — CI validation job (no credentials, no submission)

```ts
// scripts/validate-deployment-artifacts.ts
//
// Network requirements: NONE for the artifact checks. The configuration check
// uses endpoints from a NON-PRODUCTION network only. No wallet, no secret key,
// and no signing path is referenced anywhere in this stage.

import { readFileSync } from "fs";
import {
  resolveNetwork,
  validateContractWasm,
  validateDeployConfig,
  collectDeployConfigIssues,
  formatDeployConfigIssues,
  SorokitErrorCode,
} from "sorokit-core";

// CI pins the target network. Only testnet and futurenet are allowed here;
// the validation stage refuses to resolve mainnet.
const CI_NETWORK = process.env.DEPLOY_TARGET_NETWORK ?? "testnet";
if (CI_NETWORK === "mainnet") {
  console.error("Validation stage must target a non-production network.");
  process.exit(1);
}

const network = resolveNetwork(CI_NETWORK as "testnet" | "futurenet");
if (network.status === "error") throw new Error(network.error.message);
const { horizonUrl, rpcUrl, networkPassphrase } = network.data;

// ── 1. Artifact validation ─────────────────────────────────────────────────

const wasmPath = process.env.CONTRACT_WASM_PATH ?? "./dist/contract.wasm";
let contractCode: Buffer;
try {
  contractCode = readFileSync(wasmPath);
} catch (cause) {
  console.error(`Contract WASM could not be read from ${wasmPath}:`, cause);
  process.exit(1);
}

const wasmCheck = validateContractWasm(contractCode);
if (wasmCheck.status === "error") {
  // Every failure names the exact problem (missing magic bytes, oversized
  // module, truncated section table) and the code is TX_BUILD_FAILED.
  console.error(`[${wasmCheck.error.code}] ${wasmCheck.error.message}`);
  process.exit(1);
}
console.log(
  `WASM valid: ${wasmCheck.data.byteLength} bytes, ${wasmCheck.data.sectionCount} sections`,
);

// ── 2. Deployment configuration validation ─────────────────────────────────

// The deployer is a public key read from a CI variable. A public key is not a
// credential: it cannot sign anything. Validation only checks its shape.
const deployer = process.env.DEPLOY_DEPLOYER_PUBLIC_KEY ?? "";
const configInput = {
  rpcUrl,
  horizonUrl,
  networkConfig: network.data,
  deployer,
};

// Granular reporting for the CI step summary: one line per problem, with the
// field name, the reason, and the concrete fix.
const issues = collectDeployConfigIssues(configInput);
if (issues.length > 0) {
  console.error(formatDeployConfigIssues(issues));
}

const configCheck = validateDeployConfig(configInput);
if (configCheck.status === "error") {
  console.error(`[${configCheck.error.code}] ${configCheck.error.message}`);
  process.exit(1);
}

console.log(
  `Deployment configuration valid for ${CI_NETWORK} (passphrase: ${networkPassphrase})`,
);
```

Stage 1 never references a wallet adapter, never signs an envelope, and never
builds a submittable transaction. A missing or malformed input fails the job
with `INVALID_CONFIG` (configuration) or `TX_BUILD_FAILED` (artifact) instead
of exiting zero with a partially validated state.

### Stage 2 — deployment job (approval-gated, credentials required)

```ts
// scripts/deploy-contract.ts
//
// Network requirements: Stage 2 resolves the real target network from
// DEPLOY_TARGET_NETWORK. Credential requirements: a connected wallet adapter
// supplies the signature. The script holds no secret keys itself.

import { readFileSync } from "fs";
import {
  createSorokitClient,
  FreighterAdapter,
  resolveNetwork,
  validateContractWasm,
  validateDeployConfig,
  buildContractDeploy,
  submitTransaction,
  getTransactionStatus,
  checkMainnetSafety,
  SorokitErrorCode,
} from "sorokit-core";

const TARGET_NETWORK = process.env.DEPLOY_TARGET_NETWORK ?? "testnet";
const APPROVED = process.env.DEPLOY_APPROVAL === "approved";
if (!APPROVED) {
  console.error("Deployment requires an explicit approval record.");
  process.exit(1);
}

const network = resolveNetwork(TARGET_NETWORK as "mainnet" | "testnet" | "futurenet");
if (network.status === "error") throw new Error(network.error.message);
const { horizonUrl, rpcUrl, networkPassphrase } = network.data;

const clientResult = createSorokitClient({ network: TARGET_NETWORK });
if (clientResult.status === "error") throw new Error(clientResult.error.message);
const client = clientResult.data;

// The wallet connection is the approval boundary: a human signs here.
const adapter = new FreighterAdapter(swkInstance);
const conn = await client.wallet.connect(adapter);
if (conn.status === "error") throw new Error(conn.error.message);
const { publicKey: deployer } = conn.data;

// Re-run the exact Stage 1 checks so CI and deployment cannot drift.
const contractCode = readFileSync(process.env.CONTRACT_WASM_PATH ?? "./dist/contract.wasm");
const wasmCheck = validateContractWasm(contractCode);
if (wasmCheck.status === "error") throw new Error(wasmCheck.error.message);

const configCheck = validateDeployConfig({
  rpcUrl,
  horizonUrl,
  networkConfig: network.data,
  deployer,
});
if (configCheck.status === "error") throw new Error(configCheck.error.message);

// Build the deployment transaction. This still only assembles XDR.
const deployTx = await buildContractDeploy(contractCode, deployer, {
  rpcUrl,
  horizonUrl,
  networkConfig: network.data,
});
if (deployTx.status === "error") throw new Error(deployTx.error.message);

const signed = await client.wallet.signTransaction(adapter, {
  transactionXdr: deployTx.data.transactionXdr,
  networkPassphrase,
});
if (signed.status === "error") throw new Error(signed.error.message);

// Mainnet deployments are additionally guarded by the SDK's safety check,
// which inspects the signed envelope before anything is submitted.
const safety = checkMainnetSafety(signed.data, networkPassphrase);
if (safety.status === "error") {
  throw new Error(
    `[${SorokitErrorCode.MAINNET_SAFETY_LIMIT}] ${safety.error.message}`,
  );
}

const submitted = await submitTransaction(horizonUrl, networkPassphrase, signed.data);
if (submitted.status === "error") throw new Error(submitted.error.message);

const status = await getTransactionStatus(horizonUrl, submitted.data.hash);
if (status.status === "error") throw new Error(status.error.message);
console.log(`Deployment ledger status: ${status.data.status}`);
```

## Network and credential requirements

| Stage | Network access | Credentials | Submission |
|---|---|---|---|
| Stage 1 (validation) | Non-production endpoints only, resolved with `resolveNetwork` | Public key only — no signing material | Never |
| Stage 2 (deployment) | Target network endpoints | Wallet adapter signature | Only after approval |

## Failure behavior

- `validateContractWasm` returns `TX_BUILD_FAILED` with a message naming the
  exact artifact defect (empty buffer, missing magic bytes, unsupported
  version, section table truncation, size above the deployment limit).
- `validateDeployConfig` returns `INVALID_CONFIG` listing every configuration
  problem at once. The structured issues are available on `error.cause` as
  `{ issues: DeployConfigIssue[] }` for machine-readable reporting.
- Both validators return errors instead of throwing, so a CI script branches on
  `result.status` and exits non-zero — there is no success-shaped fallback that
  could let a broken artifact pass validation.
- `buildContractDeploy` returns errors such as `INVALID_CONFIG` (bad
  configuration), `TX_BUILD_FAILED` (bad artifact), or network failures from the
  capability preflight, before any envelope is produced.

## Testing tips

- Assert the artifact boundary with fixture buffers: a valid module built from
  the WASM header plus one custom section passes, a buffer with a corrupt
  section id fails, and an empty buffer fails.
- Assert the configuration boundary with a complete testnet configuration
  resolved by `resolveNetwork("testnet")`, then remove one field at a time and
  confirm the reported issue names that field.
- Deterministic wallet behaviour comes from `sorokit-core/testing`:
  `createMockWalletAdapter` and `createMockClient` let Stage 2 code paths be
  exercised without a browser extension, and `setupMockServer` can stub the
  Horizon/RPC endpoints so no live network is contacted.
- See `src/tests/deploy-pipeline-recipe.test.ts` for the fixture-based checks
  this recipe is validated with.
