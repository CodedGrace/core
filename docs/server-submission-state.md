# Persisted Transaction Submission State for Server Workers (#378)

Server workers restart between submitting a Soroban transaction and observing its
inclusion in a ledger. After the restart the application must answer one question per
transaction hash: was it accepted? Guessing in either direction is unsafe — treating a
missing confirmation as success can double-submit, and treating a missing transaction as
failure can drop a payment that actually landed.

`sorokit-core` exposes a persistence-friendly state model keyed by transaction hash, plus an
idempotent `resume` step that reconciles stored state against a status provider.

## State model

| State | Meaning | Next transitions |
| --- | --- | --- |
| `prepared` | An envelope exists for the hash, but no submission attempt was recorded | `submitted`, `failed` |
| `submitted` | A submission attempt was recorded; acceptance is undetermined | `included`, `failed`, `unknown` |
| `included` | The transaction was included in a ledger (optionally with its ledger sequence) | terminal |
| `failed` | A definitive failure was recorded with the original `{ code, message }` error preserved | terminal |
| `unknown` | Acceptance is undetermined (for example after a worker restart, or a provider `TX_NOT_FOUND`) | `included`, `failed` |

Only `resume` may promote an `unknown`/`submitted` record to `included`/`failed`, and only
with evidence from the status provider. A `TX_NOT_FOUND` response keeps the record in
`unknown` with an explicit note — it is never converted into a success-shaped result.

## Tracker API

```ts
import {
  createSubmissionStateTracker,
  createHorizonSubmissionStatusProvider,
  serializeSubmissionState,
  parseSubmissionState,
} from "sorokit-core";

const tracker = createSubmissionStateTracker({
  // Implement SubmissionStateStore over your database/redis/KV backend.
  store: myDurableStore,
  // Optional: Horizon-backed provider. Horizon only reports inclusion after
  // it has indexed the ledger, so a recent submission can legitimately stay
  // `submitted`/`unknown` until indexing catches up.
  statusProvider: createHorizonSubmissionStatusProvider(horizonUrl),
});

tracker.recordPrepared({ hash, envelopeXdr }); // state: prepared, attempts: 0
tracker.recordSubmitted(hash);                  // attempts: 1, idempotent
tracker.recordIncluded(hash, ledger);           // terminal
tracker.recordFailed(hash, result.error);       // preserves { code, message }

const outcome = await tracker.resume(hash);
if (outcome.status === "ok") {
  console.log(outcome.data.record.state, outcome.data.consultedProvider);
  if (outcome.data.record.state === "unknown") {
    console.log(outcome.data.record.note); // states acceptance is undetermined
  }
} else {
  console.error(outcome.error.code, outcome.error.message); // surfaced, not swallowed
}

// Records serialize to plain JSON for durable storage.
const roundTrip = parseSubmissionState(serializeSubmissionState(tracker.get(hash)!));
```

## Behavior guarantees

- **Idempotence.** Re-recording the same transition, or re-running `resume` on a settled
  (`included`/`failed`) record, is a no-op: state, attempt counters, and timestamps stay
  stable, and the status provider is not consulted again (`consultedProvider: false`).
- **No regressions.** `recordSubmitted` never moves an `included`/`failed` record backwards.
- **Errors are preserved, not replaced.** Failures keep the original `SorokitError` code and
  message on the record; provider errors during `resume` return an error result and leave the
  stored state untouched.
- **No implicit persistence.** `createInMemorySubmissionStateStore()` exists for tests and
  single-process usage; surviving a restart requires your own `SubmissionStateStore`.
- **Secrets stay out of storage.** Records hold the hash, state, counters, timestamps, an
  optional envelope reference, and preserved `{ code, message }` error data — nothing else is
  captured automatically.
- **Explicit provider requirement.** `resume` without a configured `statusProvider` returns
  `INVALID_CONFIG` instead of guessing acceptance.

## Testing with mocked providers

Inject a mocked `SubmissionStatusProvider` to keep worker-recovery tests deterministic and
offline:

```ts
const tracker = createSubmissionStateTracker({
  store: createInMemorySubmissionStateStore(),
  statusProvider: {
    async getTransactionStatus(hash) {
      return ok({ hash, status: "success", ledger: 99 });
    },
  },
  now: () => fixedTimestamp, // deterministic createdAt/updatedAt assertions
});
```

The bundled suite covers prepared/submitted/included/failed/unknown transitions, idempotent
resume, provider-error surfacing, `not_found` handling, and malformed persisted records.

## Network and ledger assumptions

The default status provider reads Horizon REST at a configured `horizonUrl`. Horizon
inclusion data lags ledger close by an indexing delay, so `unknown` after a restart is a
legitimate, expected outcome; poll `resume` rather than assuming failure. Diagnostic state
tracking never replaces transaction-signature verification or contract authorization review.
