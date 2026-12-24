# Checkpoint-Safe Horizon Pagination Example

Reference implementation of a restartable, duplicate-safe Horizon pagination runner for batch jobs (`#381`).

## Patterns Covered

- Durable cursor persistence **after** downstream processing (`CheckpointStore`)
- Duplicate-safe (idempotent) record processing across crash/restart replays (`IdempotencyStore`)
- Explicit `"asc"` / `"desc"` ordering validation so restarts cannot silently reverse direction
- Bounded iteration (`maxPages`, `limit` `1..200`, non-advancing cursor guard)
- Explicit error propagation without success-shaped fallbacks
- Clear documentation that Horizon paginated endpoints do **not** provide a point-in-time snapshot guarantee

## Files

| File | Purpose |
| --- | --- |
| `src/checkpointPaginator.ts` | `CheckpointStore`, `IdempotencyStore`, in-memory reference stores, and `runCheckpointedPagination` |

## Documentation & Tests

- Full guide: [docs/horizon-checkpoint-pagination.md](../../docs/horizon-checkpoint-pagination.md)
- Deterministic mocked-provider tests: `src/tests/horizonCheckpointPagination.test.ts`

## Typechecking

```bash
npx tsc --noEmit -p examples/horizon-checkpoint-pagination/tsconfig.json
```
