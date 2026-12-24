# Server API Example: Safe Transaction Preparation

Reference backend API handler (`#379`) that prepares an **unsigned** Stellar payment transaction for a separate client signer (browser wallet, mobile app, or hardware signer) without holding or exposing server signing keys and without treating unsigned client input as trusted authorization.

```text
Client (untrusted) ──POST params──▶ Server API (validates, builds unsigned XDR + expiry)
Client signer      ◀──unsignedXdr── Server API (zero signing keys)
Client signer      ──decodes & verifies XDR──▶ signs locally ──▶ submits signed XDR
```

## Patterns Covered

- Strict request validation before any Horizon/RPC call (addresses, decimal amount bounds, asset code/issuer rules, memo rules, optional `maxAmountStroops` & `trustedIssuers` server policies)
- Explicit rejection of forbidden secret-bearing fields (`secretKey`, `seed`, `mnemonic`, `S...` seeds) without echoing or logging sensitive values
- Explicit unsigned response envelope (`signed: false`, `unsignedXdr`, `transactionHash`, `networkPassphrase`, structured `expiry` timebounds, and `trustNotice`)
- Fail-closed verification that the built envelope has zero signatures and finite `timeBounds`
- Original SDK error preservation with structured HTTP status mapping (never returns a `200` fallback on failure)
- Client-side verification helper (`verifyUnsignedPayloadBeforeSigning`) enforcing the trust boundary before signing

## Files

| File | Purpose |
| --- | --- |
| `src/prepareTransactionApi.ts` | Request validator, framework-agnostic `handlePreparePaymentRequest` server handler, and `verifyUnsignedPayloadBeforeSigning` client verification helper |

## Documentation & Tests

- Full guide: [docs/server-transaction-preparation.md](../../docs/server-transaction-preparation.md)
- Deterministic mocked-provider tests: `src/tests/serverTransactionPreparation.test.ts`

## Typechecking

```bash
npx tsc --noEmit -p examples/server-tx-preparation/tsconfig.json
```
